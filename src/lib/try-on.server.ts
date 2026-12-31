/**
 * Virtual try-on without a database: photo and garment in, finished image out.
 * Nothing is stored. Needs GOOGLE_API_KEY in the server environment.
 */
const MODEL = "gemini-3.1-flash-image";
const MAX_BODY_BYTES = 12_000_000;
const TIMEOUT_MS = 120_000;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

type InlineImage = { data: string; mimeType: string };

class TryOnError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function readImage(value: unknown, label: string): InlineImage {
  const image = value as Partial<InlineImage> | null | undefined;
  if (typeof image?.data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data))
    throw new TryOnError(`Missing ${label}.`, 400);
  if (!image.mimeType || !IMAGE_TYPES.includes(image.mimeType))
    throw new TryOnError(`The ${label} must be a JPEG, PNG or WebP image.`, 400);
  return { data: image.data, mimeType: image.mimeType };
}

const readText = (value: unknown) =>
  typeof value === "string"
    ? value
        .replace(/[^\p{L}\p{N} &'().,/-]/gu, " ")
        .trim()
        .slice(0, 100)
    : "";

function buildPrompt(name: string, category: string): string {
  const label = [name && `"${name}"`, category].filter(Boolean).join(", ");
  const rules = [
    /hood/i.test(name) && "- The hood hangs down the back. It is not worn over the head.",
    /jacket|coat|hoodie|blazer|cardigan|parka|anorak|windbreaker|bomber|trench/i.test(name) &&
      "- If the garment has a front zip or buttons, show it closed. If it is a pullover, do not add a zip or buttons.",
  ].filter(Boolean);

  return `You are a photorealistic virtual try-on engine for a retail shopping app.

TASK: EDIT the CUSTOMER PHOTO so the customer is wearing the GARMENT${label ? ` (${label})` : ""}. This is a localised clothing edit, not a new photo.

KEEP IDENTICAL TO THE CUSTOMER PHOTO:
- Face, hair, skin tone, age and expression. No smoothing, slimming or beautifying.
- Body shape, weight and proportions.
- Pose, hands, framing, crop, camera angle, background and lighting. If the photo is cropped at the waist, keep that crop; do not invent legs.
- Any clothing the garment does not replace.

GARMENT:
- Take ONLY the clothing from the garment image. It may be a flat-lay, on a mannequin or on a model. Ignore that model completely: none of their face, body, skin or pose may appear.
- Reproduce exact colour, fabric, cut, length, logos, lettering, hardware and stitching. Do not add branding that is not there.
- Replace whatever the customer wears on that part of the body, with natural drape and shadows that match the photo's light.
${rules.join("\n")}

OUTPUT: one photorealistic image with the same framing and aspect ratio as the customer photo.`;
}

/** Only pages on this site, or on a store listed in TRYON_ALLOWED_ORIGINS, may use the endpoint. */
function isAllowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const extra = (process.env.TRYON_ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim());
  if (extra.includes(origin)) return true;
  try {
    // Compare hosts: behind a proxy the server may see http where the browser sees https.
    return new URL(origin).host === (request.headers.get("host") ?? new URL(request.url).host);
  } catch {
    return false;
  }
}

function reply(request: Request, body: unknown, status = 200): Response {
  const headers: Record<string, string> = { "Cache-Control": "no-store", Vary: "Origin" };
  if (isAllowedOrigin(request)) {
    headers["Access-Control-Allow-Origin"] = request.headers.get("origin")!;
    headers["Access-Control-Allow-Headers"] = "content-type";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
  }
  return body === null
    ? new Response(null, { status: 204, headers })
    : Response.json(body, { status, headers });
}

export const handlePreflight = (request: Request) => reply(request, null);

export async function handleTryOn(request: Request): Promise<Response> {
  try {
    if (!isAllowedOrigin(request)) throw new TryOnError("This site can't use the try-on.", 403);
    const key = process.env.GOOGLE_API_KEY;
    if (!key) throw new TryOnError("Try-on isn't set up yet: GOOGLE_API_KEY is missing.", 503);

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) throw new TryOnError("That photo is too large.", 413);
    let body: Record<string, unknown>;
    try {
      body = Object(JSON.parse(raw));
    } catch {
      throw new TryOnError("Invalid request.", 400);
    }
    const photo = readImage(body.bodyPhoto, "photo");
    const garment = readImage(body.garmentImage, "garment image");
    const prompt = buildPrompt(readText(body.garmentName), readText(body.garmentCategory));

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { text: "GARMENT (clothing reference only):" },
                { inlineData: garment },
                { text: "CUSTOMER PHOTO (edit this image):" },
                { inlineData: photo },
              ],
            },
          ],
          generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
        }),
      },
    );
    if (!response.ok) {
      console.error("try-on: AI error", response.status, (await response.text()).slice(0, 500));
      throw response.status === 429
        ? new TryOnError("The try-on is busy or out of AI credit. Try again shortly.", 429)
        : new TryOnError("The AI service couldn't make this preview. Try again.", 502);
    }

    const result = (await response.json()) as {
      candidates?: { content?: { parts?: { inlineData?: InlineImage; thought?: boolean }[] } }[];
    };
    const image = result.candidates?.[0]?.content?.parts?.find(
      (part) => part.inlineData && !part.thought,
    )?.inlineData;
    if (!image) throw new TryOnError("No preview came back. Try a different photo.", 502);
    return reply(request, { image: `data:${image.mimeType};base64,${image.data}` });
  } catch (error) {
    if (error instanceof TryOnError) return reply(request, { error: error.message }, error.status);
    console.error("try-on failed", error);
    return reply(request, { error: "Something went wrong. Try again." }, 500);
  }
}
