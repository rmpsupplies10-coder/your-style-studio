// Edge function: generate-tryon
// Uses Google Gemini 2.5 Flash Image (free via AI Studio) for virtual try-on.
// Required Supabase secret: GOOGLE_API_KEY  →  https://aistudio.google.com/apikey
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

async function urlToBase64(url: string): Promise<{ data: string; mimeType: string }> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Failed to fetch image (${r.status})`);
  const buf = await r.arrayBuffer();
  const mimeType = (r.headers.get("content-type") || "image/jpeg").split(";")[0];
  const bytes = new Uint8Array(buf);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  }
  return { data: btoa(bin), mimeType };
}

// deno-lint-ignore no-explicit-any
declare const EdgeRuntime: any;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_PUBLISHABLE_KEY = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY")!;
    const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const GOOGLE_API_KEY = Deno.env.get("GOOGLE_API_KEY");

    if (!GOOGLE_API_KEY) {
      return new Response(
        JSON.stringify({ error: "GOOGLE_API_KEY not configured. Add it as a Supabase secret." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { global: { headers: { Authorization: authHeader } } });
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE);

    const { data: userData } = await supabase.auth.getUser();
    const user = userData?.user;
    if (!user) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const body = await req.json();
    // Accept either garmentIds (array) or garmentId (single, legacy)
    const garmentIds: string[] = Array.isArray(body.garmentIds)
      ? body.garmentIds.filter((x: unknown) => typeof x === "string")
      : body.garmentId ? [body.garmentId] : [];
    if (garmentIds.length === 0) throw new Error("Pick at least one garment.");
    if (garmentIds.length > 5) throw new Error("Pick at most 5 garments.");

    const { data: photos } = await supabase.from("user_photos").select("*").eq("user_id", user.id);
    const selfie = photos?.find((p: { kind: string }) => p.kind === "selfie");
    const bodyPhoto = photos?.find((p: { kind: string }) => p.kind === "body");
    if (!selfie || !bodyPhoto) throw new Error("Please upload both a selfie and a full-body photo first.");

    const { data: garments } = await supabase.from("garments").select("*").in("id", garmentIds);
    if (!garments || garments.length === 0) throw new Error("Garments not found");
    const orderedGarments = garmentIds
      .map((id) => garments.find((g: { id: string }) => g.id === id))
      .filter(Boolean) as Array<{ id: string; name: string; category: string | null; image_url: string }>;

    // Insert job row up-front so the client can poll
    const { data: tryOnRow, error: insErr } = await supabase
      .from("try_ons")
      .insert({
        user_id: user.id,
        garment_id: orderedGarments[0].id,
        status: "processing",
      })
      .select()
      .single();
    if (insErr || !tryOnRow) throw new Error(insErr?.message || "Insert failed");

    const jobId: string = tryOnRow.id;

    // Background work — runs after the response is sent
    const work = (async () => {
      try {
        const [selfieSigned, bodySigned] = await Promise.all([
          admin.storage.from("photos").createSignedUrl(selfie.storage_path, 3600),
          admin.storage.from("photos").createSignedUrl(bodyPhoto.storage_path, 3600),
        ]);
        if (!selfieSigned.data?.signedUrl || !bodySigned.data?.signedUrl) throw new Error("Could not access photos.");

        // Fetch all images as base64 in parallel
        const [selfieImg, bodyImg, ...garmentImgs] = await Promise.all([
          urlToBase64(selfieSigned.data.signedUrl),
          urlToBase64(bodySigned.data.signedUrl),
          ...orderedGarments.map((g) => urlToBase64(g.image_url)),
        ]);

        // Detect outerwear and hoods
        const OUTERWEAR_NAMES = /jacket|coat|hoodie|blazer|cardigan|parka|anorak|windbreaker|bomber|overcoat|trench/i;
        const HOOD_NAMES = /hoodie|hooded|hood/i;
        const OUTERWEAR_CATS = ["outerwear", "jacket", "coat"];

        const hasOuterwear = orderedGarments.some((g) =>
          OUTERWEAR_CATS.some((c) => g.category?.toLowerCase().includes(c)) || OUTERWEAR_NAMES.test(g.name)
        );
        const hasHoodedItem = orderedGarments.some((g) => HOOD_NAMES.test(g.name));

        const zipperRule = hasOuterwear
          ? `CLOSURE: Outerwear MUST be fully closed — zipper all the way up or all buttons fastened. Never show an open front.`
          : "";
        const hoodRule = hasHoodedItem
          ? `HOOD: Must hang down the back naturally — never worn up over the head.`
          : "";

        const garmentNameList = orderedGarments
          .map((g, i) => `${i + 1}. "${g.name}"${g.category ? ` (${g.category})` : ""}`)
          .join("\n");

        // ── Multi-turn conversation ──
        // Turn 1 (user): garment images only → Gemini studies clothing, ignores models
        // Turn 1 (model): acknowledges clothing memorised, models ignored
        // Turn 2 (user): customer selfie + body → generate try-on
        // This hard-separates "clothing reference" from "person to dress"

        const turn1Text = `You are assisting with a virtual clothing try-on for a retail app.

I am going to show you ${orderedGarments.length} retail product photo(s). Study and memorise ONLY the clothing items shown.

These are professional retail catalogue shots. The models or mannequins are irrelevant — treat them as invisible coat hangers. Only the clothing matters.

Clothing items to memorise:
${garmentNameList}

For each item, extract and memorise every detail:

STRUCTURE & SILHOUETTE:
• Exact garment type — is it a hoodie (has a hood), crewneck (no hood), zip-up, pullover, jacket, etc.? Be precise.
• If the garment has a HOOD: this is a critical structural feature. Memorise the hood as part of the garment — it hangs down the back.
• Cut: oversized, slim, boxy, cropped, etc.
• Exact hem length and sleeve length
• Neckline: crew, v-neck, hoodie, etc.
• All pockets, panels, and seams

COLOUR & FABRIC:
• Exact colour(s) and any colour-blocking or panels
• Fabric: fleece, jersey, denim, nylon, etc.

LOGOS & TEXT (highest priority — reproduce with 100% accuracy):
• Every logo, wordmark, embroidery, print, or graphic on the garment
• Exact position (left chest, centre back, sleeve, etc.)
• Exact text spelling — read carefully, every letter
• Font weight, capitalisation, and character spacing
• If text is small or hard to read, describe your best accurate reading — never invent different words

HARDWARE:
• Zippers (position, pull shape, metal finish), buttons, drawstrings, eyelets, rivets
${hoodRule ? `\nHOOD RULE: ${hoodRule}` : ""}${zipperRule ? `\nCLOSURE RULE: ${zipperRule}` : ""}

Do NOT memorise anything about the people wearing the clothes.`;

        const turn1ModelReply = `Understood. I have carefully studied the clothing item(s) and memorised all details:
- Garment type and structure (including any hood, pockets, or closures)
- Exact colours and fabric texture
- All logos and text with exact spelling and position
- All hardware and construction details
I have completely ignored the models — they are invisible. Ready for the customer photos.`;

        const turn2Text = `Now I will show you the actual customer.

FIRST IMAGE: Customer's SELFIE — their face. Copy this face exactly.
SECOND IMAGE: Customer's FULL-BODY PHOTO — their body and build. Copy this body exactly.

Generate ONE photorealistic full-body image of this customer wearing the memorised clothing.

PERSON — non-negotiable:
• Output person = this customer only — NOT the product photo models
• FACE: exact copy from selfie — every feature, skin tone, hair, all marks and blemishes. Zero smoothing, zero beautifying. The customer must instantly recognise their own face.
• BODY: exact copy from full-body photo — same height, weight, and proportions. No slimming or toning.

GARMENT — non-negotiable:
• Reproduce all memorised details with 100% fidelity
• If the garment is a hoodie: the hood MUST be visible hanging down the back
• All logos and text: sharp, readable, exact spelling — never blurred or approximated
• Layer multiple garments naturally if applicable

OUTPUT:
• Single full-body photo, head to toe
• Standing upright, arms relaxed at sides, facing camera
• Clean neutral light grey studio background
• Soft even front lighting, sharp focus
• Photorealistic retail studio photograph`;

        const contents = [
          {
            role: "user",
            parts: [
              { text: turn1Text },
              ...garmentImgs.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.data } })),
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
              { inlineData: { mimeType: selfieImg.mimeType, data: selfieImg.data } },
              { inlineData: { mimeType: bodyImg.mimeType, data: bodyImg.data } },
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
          if (geminiResp.status === 429) throw new Error("Gemini rate limit hit. Please wait a moment and try again.");
          if (geminiResp.status === 403) throw new Error("Gemini API key invalid or quota exceeded. Check https://aistudio.google.com.");
          throw new Error(`Gemini error (${geminiResp.status}): ${txt.slice(0, 300)}`);
        }

        const geminiJson = await geminiResp.json();
        const responseParts = geminiJson.candidates?.[0]?.content?.parts ?? [];
        const imagePart = responseParts.find(
          (p: { inlineData?: { data: string; mimeType: string } }) => p.inlineData
        );
        if (!imagePart?.inlineData) {
          const textPart = responseParts.find((p: { text?: string }) => p.text);
          throw new Error(`Gemini did not return an image. ${textPart?.text?.slice(0, 200) ?? "Try again."}`);
        }

        const { data: b64, mimeType: mime } = imagePart.inlineData;
        const ext = mime.split("/")[1]?.split(";")[0] || "png";
        const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const path = `${user.id}/${jobId}.${ext}`;
        const { error: upErr } = await admin.storage.from("results").upload(path, bin, { contentType: mime, upsert: true });
        if (upErr) throw new Error(`Storage upload failed: ${upErr.message}`);

        const { data: pub } = admin.storage.from("results").getPublicUrl(path);
        await admin.from("try_ons").update({ status: "done", result_url: pub.publicUrl }).eq("id", jobId);
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Unknown error";
        console.error("generate-tryon background error:", msg);
        await admin.from("try_ons").update({ status: "error", error: msg }).eq("id", jobId);
      }
    })();

    if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) {
      EdgeRuntime.waitUntil(work);
    } else {
      void work;
    }

    return new Response(JSON.stringify({ id: jobId, status: "processing" }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Unknown error";
    console.error("generate-tryon error:", msg);
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
