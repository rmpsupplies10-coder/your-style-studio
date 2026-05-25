// Edge function: widget-tryon
// Accepts requests from the embeddable JS widget using a brand API key.
// No user auth required — authentication is via api_key in the brands table.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-atelier-key",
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

    // Authenticate via API key from header or body
    const apiKey = req.headers.get("x-atelier-key");
    if (!apiKey) {
      return new Response(JSON.stringify({ error: "Missing x-atelier-key header." }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: brand, error: brandErr } = await admin
      .from("brands")
      .select("id, name, active")
      .eq("api_key", apiKey)
      .single();

    if (brandErr || !brand) {
      return new Response(JSON.stringify({ error: "Invalid API key." }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!brand.active) {
      return new Response(JSON.stringify({ error: "This brand demo is currently inactive." }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Parse request body
    const body = await req.json();
    const {
      garmentImageUrl,
      garmentName,
      garmentCategory,
      selfie,   // { data: base64, mimeType }
      bodyPhoto, // { data: base64, mimeType }
    } = body;

    if (!garmentImageUrl) throw new Error("Missing garmentImageUrl");
    if (!selfie?.data || !selfie?.mimeType) throw new Error("Missing selfie image");
    if (!bodyPhoto?.data || !bodyPhoto?.mimeType) throw new Error("Missing body photo");

    // Respond immediately with a job ID, process in background
    const jobId = crypto.randomUUID();

    const work = (async () => {
      try {
        // Fetch garment image
        const garmentImg = await urlToBase64(garmentImageUrl);

        // Detect outerwear & hood for prompt rules
        const OUTERWEAR = /jacket|coat|hoodie|blazer|cardigan|parka|anorak|windbreaker|bomber|trench/i;
        const HOOD = /hoodie|hooded|hood/i;
        const isOuterwear = OUTERWEAR.test(garmentName ?? "");
        const isHooded = HOOD.test(garmentName ?? "");

        const hoodRule = isHooded
          ? `HOOD: The hood must hang down the back — NOT worn over the head. It drapes flat against the back naturally.`
          : "";
        const zipperRule = isOuterwear
          ? `ZIPPER / BUTTONS: Show the outerwear FULLY CLOSED — zipper zipped all the way to the top, or all buttons fastened. Never show an open front.`
          : "";

        const prompt = `You are a photorealistic virtual try-on engine for a retail shopping app. A customer wants to see themselves wearing a specific garment before buying.

INPUT IMAGES:
  IMAGE 1 — Customer selfie (face reference — copy exactly)
  IMAGE 2 — Customer full-body photo (body & pose reference — copy exactly)
  IMAGE 3 — Garment: ${garmentName ?? "clothing item"}${garmentCategory ? ` [${garmentCategory}]` : ""}

TASK: Produce ONE photorealistic full-body image of this person wearing the garment. The ONLY change from IMAGE 2 is the clothing.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
CRITICAL — HOW TO READ THE GARMENT IMAGE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
The garment image (IMAGE 3) may show the clothing as a flat-lay, on a mannequin, or worn by a model.
REGARDLESS of format:
  ✅ Extract ONLY the clothing — colour, cut, fabric, logos, hardware, all details
  ✅ Apply that clothing onto the customer from IMAGE 1 + IMAGE 2
  ✗ COMPLETELY IGNORE any model or person shown in the garment image — their face, body, skin tone, and pose must NOT influence the output in any way
  ✗ DO NOT blend the garment model's appearance with the customer's
Mentally strip the garment off whoever is wearing it in IMAGE 3, then dress the customer from IMAGE 1 + IMAGE 2 in it.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
RULE 1 ▸ FACE — COPY-PASTE, DO NOT REGENERATE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Transfer the face from IMAGE 1 as a locked composite — not a re-draw. Zero tolerance for any change:
  ✗ No smoothing, airbrushing, or blemish removal
  ✗ No slimming, reshaping, or "beautifying" any feature
  ✗ No substituting with a model face or similar-looking person
The customer must instantly recognise "that is my exact face."

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
RULE 2 ▸ BODY — COPY EXACTLY
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  ✗ Do not slim, tone, lengthen, or alter proportions in any way
  ✗ Preserve exact height, weight, posture, and body shape from IMAGE 2

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
RULE 3 ▸ GARMENT — EXACT VISUAL COPY
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Reproduce IMAGE 3 garment with 100% fidelity:
  • Exact colour, fabric texture, and cut
  • Every logo, wordmark, and graphic — correct spelling, font, size, position, sharp and readable
  • All hardware: zippers, buttons, rivets — exact metal finish and shape
  • All stitching, seams, and construction details
  • Exact hem and sleeve length
${hoodRule ? `\n${hoodRule}` : ""}${zipperRule ? `\n${zipperRule}` : ""}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
OUTPUT
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  • Single full-body photo, head to toe
  • Person standing upright, arms relaxed at sides, facing camera directly
  • Clean neutral studio background (light grey)
  • Soft even studio lighting, sharp focus throughout
  • Photorealistic — looks like a real retail studio photograph`;

        const parts = [
          { text: prompt },
          { inlineData: { mimeType: selfie.mimeType, data: selfie.data } },
          { inlineData: { mimeType: bodyPhoto.mimeType, data: bodyPhoto.data } },
          { inlineData: { mimeType: garmentImg.mimeType, data: garmentImg.data } },
        ];

        const geminiResp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent?key=${GOOGLE_API_KEY}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts }],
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

        // Store result so widget can poll for it
        await admin.from("widget_jobs").upsert({
          id: jobId,
          brand_id: brand.id,
          status: "done",
          result_url: pub.publicUrl,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Unknown error";
        console.error("widget-tryon error:", msg);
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
