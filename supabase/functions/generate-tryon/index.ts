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
  // deno-lint-ignore no-explicit-any
  const b64 = btoa(String.fromCharCode(...new Uint8Array(buf as any)));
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
      const prompt = `You are an expert virtual try-on AI. You are given THREE images:
1. A selfie of the person (use this for their face, hair, skin tone)
2. A full-body photo of the same person (use this for body shape, proportions, and pose)
3. A clothing item on a mannequin or flat lay

Generate a new photorealistic full-body image of the SAME person from photos 1 and 2, in the same general pose as photo 2, but now wearing the clothing item from photo 3. Preserve their face exactly. Realistic fabric draping, lighting, shadows. Studio quality. Do not include the mannequin. Background should be a soft neutral studio backdrop.`;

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
