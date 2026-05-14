// Edge function: generate-tryon
// Composites user photos + a garment image into a virtual try-on via Lovable AI
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

async function urlToDataUrl(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Failed to fetch image`);
  const buf = await r.arrayBuffer();
  const ct = r.headers.get("content-type") || "image/jpeg";
  const bytes = new Uint8Array(buf);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  }
  const b64 = btoa(bin);
  return `data:${ct};base64,${b64}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_PUBLISHABLE_KEY = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY")!;
    const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY")!;

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    // user-scoped client for permission-checked reads/writes
    const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    // admin for storage signed URLs + writes to results bucket
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE);

    const { data: userData } = await supabase.auth.getUser();
    const user = userData?.user;
    if (!user) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const { garmentId } = await req.json();
    if (!garmentId) throw new Error("Missing garmentId");

    const { data: photos } = await supabase.from("user_photos").select("*").eq("user_id", user.id);
    const selfie = photos?.find((p: { kind: string }) => p.kind === "selfie");
    const body = photos?.find((p: { kind: string }) => p.kind === "body");
    if (!selfie || !body) throw new Error("Please upload both a selfie and a full-body photo first.");

    const { data: garment } = await supabase.from("garments").select("*").eq("id", garmentId).single();
    if (!garment) throw new Error("Garment not found");

    const [selfieSigned, bodySigned] = await Promise.all([
      admin.storage.from("photos").createSignedUrl(selfie.storage_path, 300),
      admin.storage.from("photos").createSignedUrl(body.storage_path, 300),
    ]);
    if (!selfieSigned.data?.signedUrl || !bodySigned.data?.signedUrl) throw new Error("Could not access photos.");

    const [selfieData, bodyData, garmentData] = await Promise.all([
      urlToDataUrl(selfieSigned.data.signedUrl),
      urlToDataUrl(bodySigned.data.signedUrl),
      urlToDataUrl(garment.image_url),
    ]);

    const { data: tryOnRow, error: insErr } = await supabase
      .from("try_ons")
      .insert({ user_id: user.id, garment_id: garmentId, status: "processing" })
      .select()
      .single();
    if (insErr || !tryOnRow) throw new Error(insErr?.message || "Insert failed");

    try {
      const prompt = `VIRTUAL TRY-ON TASK — IDENTITY AND BODY PRESERVATION IS THE #1 PRIORITY.

You are given THREE reference images of the SAME real person plus a garment:
  IMAGE 1 — Selfie (face reference)
  IMAGE 2 — Full-body photo (body + pose reference)
  IMAGE 3 — Garment (clothing reference, may be on a mannequin or flat lay)

Your job: produce ONE new photorealistic full-body image of this exact person wearing the garment from IMAGE 3.

ABSOLUTE REQUIREMENTS — DO NOT VIOLATE:
1. FACE: Copy the face from IMAGE 1 with photographic accuracy. Preserve every facial feature exactly: face shape, jawline, cheekbones, nose shape and width, mouth/lip shape, eye shape, eye color, eyebrow shape, ears, facial hair, skin tone, skin texture, freckles, moles, scars, wrinkles, glasses if present. The output face MUST be recognizable as the SAME individual — not a similar-looking person, not an idealized version, not "beautified", not younger, not slimmer-faced. No beauty filter. No smoothing. No reshaping.
2. BODY: Copy the body from IMAGE 2 exactly. Preserve height, build, weight, body proportions, shoulder width, waist, hips, limb length, posture, and pose. Do NOT slim, tone, lengthen, straighten, or otherwise "improve" the body. If the person is heavier, lighter, shorter, taller, or has any specific body characteristic, KEEP IT. The output body silhouette must match IMAGE 2.
3. HAIR: Match the hairstyle, length, color, and texture from IMAGE 1 (or IMAGE 2 if visible there).
4. SKIN TONE: Match exactly across face, neck, hands, and any visible skin. No lightening or darkening.

ONLY CHANGE: The clothing. Replace whatever the person is wearing in IMAGE 2 with the garment from IMAGE 3. Render the garment with realistic fit, fabric drape, wrinkles, and shadows that conform to THIS person's actual body shape (not an idealized model).

OUTPUT: A single full-body photograph, same general framing and pose as IMAGE 2, soft neutral studio backdrop, natural studio lighting consistent with the original photo, sharp focus. Do NOT include the mannequin or flat-lay surface from IMAGE 3. Do NOT add accessories that aren't in the references. Do NOT stylize, illustrate, or apply artistic filters — output must look like a real photograph of this real person.

If you are tempted to "improve" the person's appearance in any way: don't. Fidelity to the references beats aesthetics.`;

      const aiResp = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${LOVABLE_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "google/gemini-3-pro-image-preview",
          modalities: ["image", "text"],
          messages: [
            { role: "user", content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: selfieData } },
              { type: "image_url", image_url: { url: bodyData } },
              { type: "image_url", image_url: { url: garmentData } },
            ]},
          ],
        }),
      });

      if (!aiResp.ok) {
        const txt = await aiResp.text();
        if (aiResp.status === 429) throw new Error("Rate limit hit. Please wait and try again.");
        if (aiResp.status === 402) throw new Error("AI credits exhausted. Add credits in workspace settings.");
        throw new Error(`AI error: ${txt.slice(0, 200)}`);
      }

      const json = await aiResp.json();
      const imgUrl = json.choices?.[0]?.message?.images?.[0]?.image_url?.url;
      if (!imgUrl?.startsWith("data:")) throw new Error("AI did not return an image");

      const [meta, b64] = imgUrl.split(",");
      const mime = meta.match(/data:(.*?);base64/)?.[1] || "image/png";
      const ext = mime.split("/")[1] || "png";
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const path = `${user.id}/${tryOnRow.id}.${ext}`;
      const { error: upErr } = await admin.storage.from("results").upload(path, bin, { contentType: mime, upsert: true });
      if (upErr) throw new Error(upErr.message);

      const { data: pub } = admin.storage.from("results").getPublicUrl(path);
      await supabase.from("try_ons").update({ status: "done", result_url: pub.publicUrl }).eq("id", tryOnRow.id);

      return new Response(JSON.stringify({ id: tryOnRow.id, resultUrl: pub.publicUrl }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      await supabase.from("try_ons").update({ status: "error", error: msg }).eq("id", tryOnRow.id);
      throw e;
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Unknown error";
    console.error("generate-tryon error:", msg);
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
