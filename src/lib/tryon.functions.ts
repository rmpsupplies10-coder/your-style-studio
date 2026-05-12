import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

const inputSchema = z.object({ garmentId: z.string().uuid() });

async function urlToDataUrl(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Failed to fetch image: ${url}`);
  const buf = await r.arrayBuffer();
  const ct = r.headers.get("content-type") || "image/jpeg";
  const b64 = Buffer.from(buf).toString("base64");
  return `data:${ct};base64,${b64}`;
}

export const generateTryOn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => inputSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { garmentId } = data;

    // 1. Get the user's selfie + body photos
    const { data: photos, error: photosErr } = await supabase
      .from("user_photos")
      .select("*")
      .eq("user_id", userId);
    if (photosErr) throw new Error(photosErr.message);
    const selfie = photos?.find((p) => p.kind === "selfie");
    const body = photos?.find((p) => p.kind === "body");
    if (!selfie || !body) {
      throw new Error("Please upload both a selfie and a full-body photo first.");
    }

    // 2. Get garment
    const { data: garment, error: garmentErr } = await supabase
      .from("garments")
      .select("*")
      .eq("id", garmentId)
      .single();
    if (garmentErr || !garment) throw new Error("Garment not found");

    // 3. Create signed URLs for the user's private photos so we can fetch them
    const [selfieSigned, bodySigned] = await Promise.all([
      supabaseAdmin.storage.from("photos").createSignedUrl(selfie.storage_path, 300),
      supabaseAdmin.storage.from("photos").createSignedUrl(body.storage_path, 300),
    ]);
    if (!selfieSigned.data?.signedUrl || !bodySigned.data?.signedUrl) {
      throw new Error("Could not access your photos.");
    }

    // 4. Convert all images to data URLs (gateway prefers inline payloads)
    const [selfieData, bodyData, garmentData] = await Promise.all([
      urlToDataUrl(selfieSigned.data.signedUrl),
      urlToDataUrl(bodySigned.data.signedUrl),
      urlToDataUrl(garment.image_url),
    ]);

    // 5. Create try-on record (status: processing)
    const { data: tryOnRow, error: insertErr } = await supabase
      .from("try_ons")
      .insert({ user_id: userId, garment_id: garmentId, status: "processing" })
      .select()
      .single();
    if (insertErr || !tryOnRow) throw new Error(insertErr?.message || "Insert failed");

    try {
      const apiKey = process.env.LOVABLE_API_KEY;
      if (!apiKey) throw new Error("AI not configured");

      const prompt = `You are an expert virtual try-on AI. You are given THREE images:
1. A selfie of the person (use this for their face, hair, skin tone)
2. A full-body photo of the same person (use this for body shape, proportions, and pose)
3. A clothing item on a mannequin or flat lay

Generate a new photorealistic full-body image of the SAME person from photos 1 and 2, in the same general pose as photo 2, but now wearing the clothing item from photo 3. Preserve their face exactly. Realistic fabric draping, lighting, shadows. Studio quality. Do not include the mannequin. Background should be a soft neutral studio backdrop.`;

      const aiResp = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "google/gemini-3-pro-image-preview",
          modalities: ["image", "text"],
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: selfieData } },
                { type: "image_url", image_url: { url: bodyData } },
                { type: "image_url", image_url: { url: garmentData } },
              ],
            },
          ],
        }),
      });

      if (!aiResp.ok) {
        const errText = await aiResp.text();
        if (aiResp.status === 429) throw new Error("Rate limit hit. Please wait a moment and try again.");
        if (aiResp.status === 402) throw new Error("AI credits exhausted. Add credits in workspace settings.");
        throw new Error(`AI error: ${errText.slice(0, 200)}`);
      }

      const json = (await aiResp.json()) as {
        choices?: Array<{ message?: { images?: Array<{ image_url?: { url?: string } }> } }>;
      };
      const imgUrl = json.choices?.[0]?.message?.images?.[0]?.image_url?.url;
      if (!imgUrl || !imgUrl.startsWith("data:")) throw new Error("AI did not return an image");

      // Decode base64 -> upload to results bucket
      const [meta, b64] = imgUrl.split(",");
      const mime = meta.match(/data:(.*?);base64/)?.[1] || "image/png";
      const ext = mime.split("/")[1] || "png";
      const bytes = Buffer.from(b64, "base64");
      const path = `${userId}/${tryOnRow.id}.${ext}`;
      const { error: upErr } = await supabaseAdmin.storage
        .from("results")
        .upload(path, bytes, { contentType: mime, upsert: true });
      if (upErr) throw new Error(upErr.message);

      const { data: pub } = supabaseAdmin.storage.from("results").getPublicUrl(path);

      await supabase
        .from("try_ons")
        .update({ status: "done", result_url: pub.publicUrl })
        .eq("id", tryOnRow.id);

      return { id: tryOnRow.id, resultUrl: pub.publicUrl };
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      await supabase.from("try_ons").update({ status: "error", error: msg }).eq("id", tryOnRow.id);
      throw new Error(msg);
    }
  });
