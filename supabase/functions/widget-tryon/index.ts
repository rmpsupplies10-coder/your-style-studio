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
      bodyPhoto, // { data: base64, mimeType } — the photo being edited
      selfie,    // optional extra face reference (sent by widget v1)
    } = body;

    if (!garmentImageUrl) throw new Error("Missing garmentImageUrl");
    if (!bodyPhoto?.data || !bodyPhoto?.mimeType) throw new Error("Missing photo");
    const hasSelfie = Boolean(selfie?.data && selfie?.mimeType);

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
          ? `CLOSURE: If the garment has a front zip or buttons, show it fully closed. If it is a pullover, do not add a zip or buttons.`
          : "";

        const prompt = `You are a photorealistic virtual try-on engine for a retail shopping app.

TASK: EDIT the CUSTOMER PHOTO so the customer is wearing the GARMENT${garmentName ? ` ("${garmentName}"${garmentCategory ? `, ${garmentCategory}` : ""})` : ""}. This is a localised clothing edit, not a new photo.

KEEP IDENTICAL TO THE CUSTOMER PHOTO:
- Face, hair, skin tone, age and expression. No smoothing, slimming or beautifying.
- Body shape, weight and proportions.
- Pose, hands, framing, crop, camera angle, background and lighting. If the photo is cropped at the waist, keep that crop; do not invent legs.
- Any clothing the garment does not replace.

GARMENT:
- Take ONLY the clothing from the garment image. It may be a flat-lay, on a mannequin or on a model. Ignore that model completely: none of their face, body, skin or pose may appear.
- Reproduce exact colour, fabric, cut, length, logos, lettering, hardware and stitching. Do not add branding that is not there.
- Replace whatever the customer wears on that part of the body, with natural drape and shadows that match the photo's light.
${hoodRule}
${zipperRule}

OUTPUT: one photorealistic image with the same framing and aspect ratio as the customer photo.`;

        const parts = [
          { text: prompt },
          { text: "GARMENT (clothing reference only):" },
          { inlineData: { mimeType: garmentImg.mimeType, data: garmentImg.data } },
          ...(hasSelfie
            ? [
                { text: "CUSTOMER FACE (extra identity reference only):" },
                { inlineData: { mimeType: selfie.mimeType, data: selfie.data } },
              ]
            : []),
          { text: "CUSTOMER PHOTO (edit this image):" },
          { inlineData: { mimeType: bodyPhoto.mimeType, data: bodyPhoto.data } },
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
