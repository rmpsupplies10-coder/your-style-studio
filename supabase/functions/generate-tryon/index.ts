// Edge function: generate-tryon
// Composites user photos + one or more garment images into a virtual try-on via Lovable AI.
// Pattern: insert a try_ons row, return jobId immediately, do AI work in the background.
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
  return `data:${ct};base64,${btoa(bin)}`;
}

// deno-lint-ignore no-explicit-any
declare const EdgeRuntime: any;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_PUBLISHABLE_KEY = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY")!;
    const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY")!;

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
    // Preserve user-specified order
    const orderedGarments = garmentIds
      .map((id) => garments.find((g: { id: string }) => g.id === id))
      .filter(Boolean) as Array<{ id: string; name: string; category: string | null; image_url: string }>;

    // Insert job row up-front so the client can poll
    const { data: tryOnRow, error: insErr } = await supabase
      .from("try_ons")
      .insert({
        user_id: user.id,
        garment_id: orderedGarments[0].id,
        garment_ids: orderedGarments.map((g) => g.id),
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

        // Pass URLs directly — much smaller payload than inlining base64.
        const selfieUrl = selfieSigned.data.signedUrl;
        const bodyUrlSigned = bodySigned.data.signedUrl;
        const garmentUrls = orderedGarments.map((g) => g.image_url);

        const garmentList = orderedGarments
          .map((g, i) => `  IMAGE ${3 + i} — Garment: ${g.name}${g.category ? ` (${g.category})` : ""}`)
          .join("\n");

        const prompt = `VIRTUAL TRY-ON TASK — IDENTITY AND BODY PRESERVATION IS THE #1 PRIORITY.

You are given reference images of the SAME real person plus ${orderedGarments.length} garment${orderedGarments.length > 1 ? "s" : ""}:
  IMAGE 1 — Selfie (face reference)
  IMAGE 2 — Full-body photo (body + pose reference)
${garmentList}

Your job: produce ONE new photorealistic full-body image of this exact person wearing ALL of the garments above together as a complete outfit. Layer them realistically (e.g. t-shirt under hoodie, trousers worn with shoes, etc.). If two items conflict (e.g. two pairs of pants), prefer the later one in the list.

ABSOLUTE REQUIREMENTS — DO NOT VIOLATE:
1. FACE: Copy the face from IMAGE 1 with photographic accuracy. Preserve every facial feature exactly: face shape, jawline, cheekbones, nose, mouth, eyes, eyebrows, ears, facial hair, skin tone, skin texture, freckles, moles, scars, wrinkles, glasses if present. The output face MUST be recognisable as the SAME individual — not a similar-looking person, not idealised, not "beautified", not younger, not slimmer-faced. No beauty filter. No smoothing. No reshaping.
2. BODY: Copy the body from IMAGE 2 exactly. Preserve height, build, weight, body proportions, shoulder width, waist, hips, limb length, posture, and pose. Do NOT slim, tone, lengthen, straighten, or "improve" the body.
3. HAIR: Match hairstyle, length, colour, and texture from the references.
4. SKIN TONE: Match exactly across face, neck, hands, and any visible skin.

ONLY CHANGE: The clothing. Replace whatever the person is wearing in IMAGE 2 with the combined outfit made of the garments above. Render with realistic fit, fabric drape, wrinkles, and shadows that conform to THIS person's actual body shape.

OUTPUT: A single full-body photograph, same general framing and pose as IMAGE 2, soft neutral studio backdrop, natural studio lighting, sharp focus. Do NOT include mannequins or flat-lay surfaces from the garment images. Do NOT add accessories that aren't shown. Do NOT stylise — output must look like a real photograph of this real person.`;

        const aiResp = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${LOVABLE_API_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "google/gemini-3-pro-image-preview",
            modalities: ["image", "text"],
            messages: [
              { role: "user", content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: selfieUrl } },
                { type: "image_url", image_url: { url: bodyUrlSigned } },
                ...garmentUrls.map((url) => ({ type: "image_url" as const, image_url: { url } })),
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
        const path = `${user.id}/${jobId}.${ext}`;
        const { error: upErr } = await admin.storage.from("results").upload(path, bin, { contentType: mime, upsert: true });
        if (upErr) throw new Error(upErr.message);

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
      // Fallback: don't await, but keep a reference so it isn't GC'd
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
