// Edge function: demo-tryon
// Public endpoint for the /demo/$brand page.
// No user auth required. Accepts garment IDs + inline base64 photos.
// Processes in background, stores result in widget_jobs so the client can poll.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

async function urlToBase64(url: string): Promise<{ data: string; mimeType: string }> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Failed to fetch image (${r.status})`);
  const buf = await r.arrayBuffer();
  const mimeType = (r.headers.get("content-type") || "image/jpeg").split(";")[0];
  const bytes = new Uint8Array(buf);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK)
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  return { data: btoa(bin), mimeType };
}

// deno-lint-ignore no-explicit-any
declare const EdgeRuntime: any;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: corsHeaders });

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const GOOGLE_API_KEY = Deno.env.get("GOOGLE_API_KEY");

    if (!GOOGLE_API_KEY) {
      return new Response(JSON.stringify({ error: "GOOGLE_API_KEY not configured." }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE);

    const body = await req.json();
    const {
      brandId,
      garmentIds,   // string[]
      selfie,       // { data: base64, mimeType }
      bodyPhoto,    // { data: base64, mimeType }
    } = body;

    if (!brandId) throw new Error("Missing brandId");
    if (!garmentIds?.length) throw new Error("Missing garmentIds");
    if (!selfie?.data || !selfie?.mimeType) throw new Error("Missing selfie");
    if (!bodyPhoto?.data || !bodyPhoto?.mimeType) throw new Error("Missing bodyPhoto");

    // Verify brand exists and is active
    const { data: brand, error: brandErr } = await admin
      .from("brands")
      .select("id, name, active")
      .eq("id", brandId)
      .single();

    if (brandErr || !brand?.active) {
      return new Response(JSON.stringify({ error: "Brand not found or inactive." }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Load garments
    const { data: garments, error: gErr } = await admin
      .from("garments")
      .select("id, name, category, image_url")
      .in("id", garmentIds)
      .eq("brand_id", brandId);

    if (gErr || !garments?.length) throw new Error("Could not load garments");

    // Preserve order requested by client
    const orderedGarments = garmentIds
      .map((id: string) => garments.find((g: { id: string }) => g.id === id))
      .filter(Boolean);

    const jobId = crypto.randomUUID();

    const work = (async () => {
      try {
        // Fetch all garment images in parallel
        const garmentImgs = await Promise.all(orderedGarments.map((g: { image_url: string }) => urlToBase64(g.image_url)));

        const OUTERWEAR = /jacket|coat|hoodie|blazer|cardigan|parka|anorak|windbreaker|bomber|trench/i;
        const HOOD = /hoodie|hooded|hood/i;
        const TOP = /\bt.?shirt\b|tshirt|\btee\b|shirt|polo|blouse|sweater|jumper|knit/i;
        const OUTERWEAR_CATS = ["outerwear", "jacket", "coat"];
        const TOP_CATS = ["tops", "shirts", "tees", "polos", "knitwear"];

        const hasOuterwear = orderedGarments.some((g: { name: string; category?: string }) =>
          OUTERWEAR_CATS.some((c) => g.category?.toLowerCase().includes(c)) || OUTERWEAR.test(g.name)
        );
        const hasHoodedItem = orderedGarments.some((g: { name: string }) => HOOD.test(g.name));

        const zipperRule = hasOuterwear
          ? `ZIPPER / BUTTONS: The outerwear MUST be shown FULLY CLOSED — zipper zipped all the way to the top collar, or all buttons fully fastened. An open or partially open front is never acceptable.`
          : "";

        const hoodRule = hasHoodedItem
          ? `HOOD: The hood must hang down the back — NOT worn over the head. It drapes flat against the back naturally.`
          : "";

        const garmentNameList = orderedGarments
          .map((g: { name: string; category?: string }, i: number) =>
            `${i + 1}. "${g.name}"${g.category ? ` (${g.category})` : ""}`)
          .join("\n");

        // ── Multi-turn conversation ──
        // Turn 1 (user): garment images only → ask Gemini to study the clothing
        // Turn 1 (model): fake acknowledgement that clothing is memorised
        // Turn 2 (user): customer selfie + body → ask Gemini to generate try-on
        //
        // This creates a hard separation so Gemini never treats the product-photo
        // models as person candidates for the output.

        const turn1Text = `You are assisting with a virtual clothing try-on for a retail app.

I am going to show you ${orderedGarments.length} retail product photo(s) from the brand "${brand.name}". Your job in this step is to study and memorise ONLY the clothing items shown.

These are professional retail catalogue shots with paid models or mannequins. The models are completely irrelevant — treat them as invisible coat hangers. Only the clothing matters.

Clothing items to memorise:
${garmentNameList}

For each item, extract and remember every single detail:

STRUCTURE & SILHOUETTE:
• Exact garment type — is it a hoodie (has an attached hood hanging at the back), crewneck (no hood), zip-up, pullover, jacket, etc.? Be precise.
• If the garment has a HOOD: it is a critical structural feature. The hood is attached at the back neckline and hangs down the back when not worn. Memorise it as part of the garment.
• Cut and silhouette: oversized, slim, boxy, cropped, etc.
• Exact hem length and sleeve length
• Neckline type: crew, v-neck, turtleneck, hoodie opening, etc.
• All pockets, panels, seams, and construction details

COLOUR & FABRIC:
• Exact colour(s) — primary colour and any secondary colours, panels, or contrast details
• Fabric texture: fleece, cotton jersey, denim, nylon, etc.

LOGOS & TEXT — CRITICAL:
• This garment is from the brand "${brand.name}". Any logo or embroidered/printed text on the garment that references the brand should be reproduced as "${brand.name}".
• Identify every logo, wordmark, graphic, or embroidered text on the garment
• Note exact position (e.g. left chest, centre chest, back, sleeve)
• Note exact size relative to the garment
• If text is small or partially obscured in the photo, use the brand name "${brand.name}" to infer the correct spelling — do NOT invent or guess different words
• Reproduce all text with 100% accuracy — exact font weight, case, and character spacing

HARDWARE:
• All zippers (position, pull shape, metal finish), buttons, drawstrings, eyelets
${hoodRule ? `\nHOOD RULE (mandatory): ${hoodRule}` : ""}${zipperRule ? `\nCLOSURE RULE (mandatory): ${zipperRule}` : ""}

DO NOT memorise anything about the models wearing the clothes — not their face, skin, hair, or body.`;

        const turn1ModelReply = `Understood. I have carefully studied the clothing item(s) and memorised all details:
- Garment type, silhouette, and structural features (including any hood or closure)
- Exact colours and fabric texture
- All logos and text, cross-referenced with the brand name "${brand.name}" for accuracy
- All hardware, seams, and construction details
I have completely disregarded the models — they are invisible. Ready for the customer photos.`;

        const turn2Text = `Now I will show you the actual customer.

FIRST IMAGE: Customer's SELFIE — their face reference.
SECOND IMAGE: Customer's FULL-BODY PHOTO — this is the BASE IMAGE you will edit.

Your task is NOT to generate a new person. Your task is to take the SECOND IMAGE (the customer's full-body photo) and EDIT IT so the clothing on their body is swapped for the memorised garment(s). Everything else in the second image must remain pixel-identical or as close to identical as possible.

ABSOLUTE IDENTITY LOCK — this is the single most important rule and overrides every other consideration:

FACE — must be IDENTICAL to the customer's selfie and full-body photo:
• Same exact face shape, jawline, cheekbones, chin, forehead
• Same exact eyes: shape, size, colour, spacing, eyelids, eyebrows
• Same exact nose: shape, width, length, bridge, nostrils, tip
• Same exact mouth and lips: shape, fullness, width, resting expression
• Same exact ears, hairline, hair colour, hair style, hair length, hair texture
• Same exact skin tone, skin texture, freckles, moles, scars, blemishes, wrinkles, pores
• Same exact facial hair (if any) — beard, stubble, moustache — identical density, shape, length
• Same exact age — do NOT make them look younger or older
• Zero beautification: no smoothing, no airbrushing, no symmetry correction, no teeth whitening, no eye enlargement, no jaw slimming, no nose narrowing, no skin clearing, no make-up added or removed
• Same exact facial expression as the full-body photo

BODY — must be IDENTICAL to the customer's full-body photo:
• Same exact height and proportions
• Same exact weight and body fat distribution — do NOT slim, tone, or muscle them up; do NOT add weight
• Same exact body shape and silhouette — shoulders, chest, waist, hips, stomach, thighs, calves, arms, hands, feet
• Same exact posture, stance, and pose as the full-body photo
• Same exact skin tone across all visible skin (neck, hands, ankles, etc.)
• Same exact tattoos, scars, birthmarks anywhere on the body
• Do NOT change limb length, neck length, or head-to-body ratio

ONLY CHANGE: the clothing covering the body is replaced by the memorised garment(s). Anything outside the clothing area (face, hair, hands, exposed skin, background, lighting, camera angle, framing, pose) must remain as in the original full-body photo.

If you cannot preserve the customer's exact face and body, return no image rather than returning an altered person.

GARMENT RULES:
• Reproduce every memorised detail with 100% accuracy
• Logos and text: exact spelling, sharp and readable — especially the "${brand.name}" brand mark
• If the garment has a hood: it MUST be visible hanging down the back of the garment
• Garment must drape naturally on the customer's real body shape — the garment conforms to the body, the body does NOT conform to the garment

OUTPUT:
• Single full-body photo at the same framing, crop, angle, and background as the customer's full-body photo
• Same lighting as the original full-body photo
• Photorealistic — looks like the same photo, just with different clothes`;

        const contents = [
          {
            role: "user",
            parts: [
              { text: turn1Text },
              ...garmentImgs.map((img: { mimeType: string; data: string }) => ({
                inlineData: { mimeType: img.mimeType, data: img.data },
              })),
            ],
          },
          {
            role: "model",
            parts: [{ text: turn1ModelReply }],
          },
          {
            role: "user",
            parts: [
              { text: turn2Text },
              { inlineData: { mimeType: selfie.mimeType, data: selfie.data } },
              { inlineData: { mimeType: bodyPhoto.mimeType, data: bodyPhoto.data } },
            ],
          },
        ];

        const geminiResp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent?key=${GOOGLE_API_KEY}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents,
              generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
            }),
          }
        );

        if (!geminiResp.ok) {
          const txt = await geminiResp.text();
          if (geminiResp.status === 429) throw new Error("Rate limit hit — please try again shortly.");
          throw new Error(`AI error (${geminiResp.status}): ${txt.slice(0, 200)}`);
        }

        const geminiJson = await geminiResp.json();
        const responseParts = geminiJson.candidates?.[0]?.content?.parts ?? [];
        const imagePart = responseParts.find((p: { inlineData?: unknown }) => p.inlineData);
        if (!imagePart?.inlineData) {
          const textPart = responseParts.find((p: { text?: string }) => p.text);
          throw new Error(`No image returned. ${textPart?.text?.slice(0, 200) ?? "Try again."}`);
        }

        const { data: b64, mimeType: mime } = imagePart.inlineData;
        const ext = mime.split("/")[1]?.split(";")[0] || "png";
        const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const path = `${brand.id}/${jobId}.${ext}`;

        const { error: upErr } = await admin.storage
          .from("widget-results")
          .upload(path, bin, { contentType: mime, upsert: true });
        if (upErr) throw new Error(`Upload failed: ${upErr.message}`);

        const { data: pub } = admin.storage.from("widget-results").getPublicUrl(path);

        await admin.from("widget_jobs").upsert({
          id: jobId,
          brand_id: brand.id,
          status: "done",
          result_url: pub.publicUrl,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Unknown error";
        console.error("demo-tryon error:", msg);
        await admin.from("widget_jobs").upsert({ id: jobId, brand_id: brand.id, status: "error", error: msg });
      }
    })();

    if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) {
      EdgeRuntime.waitUntil(work);
    } else {
      void work;
    }

    return new Response(JSON.stringify({ jobId, status: "processing" }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Unknown error";
    return new Response(JSON.stringify({ error: msg }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
