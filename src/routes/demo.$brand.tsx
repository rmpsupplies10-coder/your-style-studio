import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, useRef, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Loader2, Upload, X, Plus, Minus, Camera, User, Sparkles, ChevronRight } from "lucide-react";

export const Route = createFileRoute("/demo/$brand")({ component: DemoPage });

type Brand = {
  id: string; slug: string; name: string; logo_url: string | null;
  primary_color: string; accent_color: string; tagline: string | null;
  contact_email: string | null; website_url: string | null;
};
type Garment = { id: string; name: string; category: string | null; image_url: string };
type JobResult = { status: "processing" | "done" | "error"; result_url: string | null; error: string | null };

// Stable fake price from garment name for demo realism
function fakePrice(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return 59 + (h % 12) * 10;
}

// Map a garment to one of three slot groups
type SlotGroup = "top" | "outerwear" | "bottom" | "other";
function slotGroup(g: Garment): SlotGroup {
  const cat = g.category?.toLowerCase() ?? "";
  const name = g.name.toLowerCase();
  if (/jacket|coat|hoodie|hoodies|blazer|cardigan|parka|anorak|windbreaker|bomber|trench|outerwear/i.test(cat + " " + name))
    return "outerwear";
  if (/trouser|pant|jean|short|skirt|bottom|chino|cargo|denim|slack/i.test(cat + " " + name))
    return "bottom";
  if (/top|tee|t-shirt|tshirt|shirt|polo|blouse|sweater|jumper|knit|vest|tank|crop/i.test(cat + " " + name))
    return "top";
  return "other";
}

// Resize an image File to max dimension, return { data: base64, mimeType }
async function resizeToBase64(file: File, maxPx = 1200): Promise<{ data: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxPx / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      canvas.getContext("2d")!.drawImage(img, 0, 0, w, h);
      const mimeType = "image/jpeg";
      const data = canvas.toDataURL(mimeType, 0.88).split(",")[1];
      resolve({ data, mimeType });
    };
    img.onerror = reject;
    img.src = url;
  });
}

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

function DemoPage() {
  const { brand: brandSlug } = Route.useParams();
  const [brand, setBrand] = useState<Brand | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [garments, setGarments] = useState<Garment[]>([]);

  // Photos stored purely in browser — no Supabase auth needed
  const [selfieFile, setSelfieFile] = useState<File | null>(null);
  const [selfieUrl, setSelfieUrl] = useState<string | null>(null);
  const [bodyFile, setBodyFile] = useState<File | null>(null);
  const [bodyUrl, setBodyUrl] = useState<string | null>(null);

  const [selected, setSelected] = useState<string[]>([]);
  const [generating, setGenerating] = useState(false);
  const [sideTab, setSideTab] = useState<"fit" | "photos">("photos");
  const [activeCategory, setActiveCategory] = useState("ALL");

  // Job polling
  const [jobs, setJobs] = useState<{ jobId: string; result: JobResult }[]>([]);
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Load brand
  useEffect(() => {
    (async () => {
      const { data } = await (supabase as any).from("brands").select("*").eq("slug", brandSlug).eq("active", true).single();
      if (!data) { setNotFound(true); return; }
      setBrand(data as Brand);
    })();
  }, [brandSlug]);

  // Load garments
  useEffect(() => {
    if (!brand) return;
    (async () => {
      const { data } = await (supabase as any).from("garments").select("*").eq("brand_id", brand.id).order("created_at", { ascending: true });
      setGarments((data ?? []) as Garment[]);
    })();
  }, [brand]);

  // Poll widget_jobs for processing jobs
  const pollJobs = useCallback(async () => {
    const processingIds = jobs.filter((j) => j.result.status === "processing").map((j) => j.jobId);
    if (!processingIds.length) return;

    const resp = await fetch(
      `${SUPABASE_URL}/rest/v1/widget_jobs?id=in.(${processingIds.join(",")})&select=id,status,result_url,error`,
      { headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` } }
    );
    if (!resp.ok) return;
    const rows: { id: string; status: string; result_url: string | null; error: string | null }[] = await resp.json();

    setJobs((prev) => prev.map((j) => {
      const row = rows.find((r) => r.id === j.jobId);
      if (!row) return j;
      return { ...j, result: { status: row.status as JobResult["status"], result_url: row.result_url, error: row.error } };
    }));
  }, [jobs]);

  useEffect(() => {
    const hasProcessing = jobs.some((j) => j.result.status === "processing");
    if (hasProcessing) {
      if (!pollingRef.current) pollingRef.current = setInterval(pollJobs, 3000);
    } else {
      if (pollingRef.current) { clearInterval(pollingRef.current); pollingRef.current = null; }
    }
    return () => { if (pollingRef.current) { clearInterval(pollingRef.current); pollingRef.current = null; } };
  }, [jobs, pollJobs]);

  const handlePhotoSelect = (kind: "selfie" | "body", file: File) => {
    const url = URL.createObjectURL(file);
    if (kind === "selfie") {
      if (selfieUrl) URL.revokeObjectURL(selfieUrl);
      setSelfieFile(file); setSelfieUrl(url);
    } else {
      if (bodyUrl) URL.revokeObjectURL(bodyUrl);
      setBodyFile(file); setBodyUrl(url);
    }
  };

  const handleGenerate = async () => {
    if (!selfieFile || !bodyFile || !selected.length || !brand) return;
    setGenerating(true);
    setSideTab("fit");
    try {
      const [selfieB64, bodyB64] = await Promise.all([
        resizeToBase64(selfieFile),
        resizeToBase64(bodyFile),
      ]);

      // Use direct fetch — supabase.functions.invoke fails without an auth session
      const fnUrl = `${SUPABASE_URL}/functions/v1/demo-tryon`;
      const resp = await fetch(fnUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SUPABASE_ANON_KEY,
          "Authorization": `Bearer ${SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify({
          brandId: brand.id,
          garmentIds: selected,
          selfie: selfieB64,
          bodyPhoto: bodyB64,
        }),
      });

      const data = await resp.json();
      if (!resp.ok || data.error) throw new Error(data.error || `Error ${resp.status}`);

      const jobId: string = data.jobId;
      setJobs((prev) => [{ jobId, result: { status: "processing", result_url: null, error: null } }, ...prev]);
      setSelected([]);
      toast.success("Generating your try-on…");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Generation failed");
    } finally {
      setGenerating(false);
    }
  };

  const toggleGarment = (id: string) => {
    const garment = garments.find((g) => g.id === id);
    if (!garment) return;
    setSelected((prev) => {
      // Deselect if already selected
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      const group = slotGroup(garment);
      // Remove any existing garment in the same slot group, then add new one
      const withoutSameGroup = group === "other"
        ? prev
        : prev.filter((x) => {
            const existing = garments.find((g) => g.id === x);
            return !existing || slotGroup(existing) !== group;
          });
      return [...withoutSameGroup, id];
    });
  };

  const ready = !!selfieFile && !!bodyFile && selected.length > 0;
  const categories = ["ALL", ...Array.from(new Set(garments.map((g) => g.category).filter(Boolean) as string[]))];
  const filtered = activeCategory === "ALL" ? garments : garments.filter((g) => g.category === activeCategory);
  const selectedGarments = selected.map((id) => garments.find((g) => g.id === id)).filter(Boolean) as Garment[];
  const latestJob = jobs[0] ?? null;

  if (notFound) return (
    <div className="min-h-screen flex items-center justify-center text-center px-6 bg-[#f5f5f3]">
      <div>
        <p className="text-6xl mb-6">🔍</p>
        <h1 className="text-2xl font-semibold mb-2 tracking-tight">Demo not found</h1>
        <p className="text-sm text-neutral-500">The brand demo "{brandSlug}" doesn't exist or has been deactivated.</p>
      </div>
    </div>
  );

  if (!brand) return (
    <div className="min-h-screen flex items-center justify-center bg-[#f5f5f3]">
      <Loader2 className="animate-spin text-neutral-400 size-8" />
    </div>
  );

  const primary = brand.primary_color || "#111";
  const accent = brand.accent_color || "#fff";

  return (
    <div className="min-h-screen bg-[#f5f5f3] flex flex-col" style={{ fontFamily: "'Inter', sans-serif" }}>
      {/* Top nav */}
      <header className="bg-white border-b border-neutral-200 sticky top-0 z-50">
        <div className="max-w-[1400px] mx-auto px-6 h-14 flex items-center justify-between">
          <nav className="flex items-center gap-8">
            <a href="#" className="text-xs tracking-[0.18em] uppercase text-neutral-500 hover:text-black transition">Shop</a>
            <a href="#" className="text-xs tracking-[0.18em] uppercase text-neutral-500 hover:text-black transition">Active</a>
            <a href="#" className="text-xs tracking-[0.18em] uppercase text-neutral-500 hover:text-black transition">Brand</a>
          </nav>
          <div className="absolute left-1/2 -translate-x-1/2">
            {brand.logo_url
              ? <img src={brand.logo_url} alt={brand.name} className="h-7 object-contain" />
              : <span className="text-sm font-semibold tracking-[0.25em] uppercase">{brand.name}</span>}
          </div>
          <span className="text-[10px] uppercase tracking-[0.15em] text-neutral-400 hidden sm:block">
            Virtual try-on by <strong className="text-neutral-700">Atelier.AI</strong>
          </span>
        </div>
      </header>

      {/* Category bar */}
      <div className="bg-white border-b border-neutral-200">
        <div className="max-w-[1400px] mx-auto px-6 h-10 flex items-center gap-8 overflow-x-auto">
          {categories.map((cat) => (
            <button
              key={cat}
              onClick={() => setActiveCategory(cat)}
              className="text-xs tracking-[0.15em] uppercase whitespace-nowrap transition-colors pb-0.5 shrink-0"
              style={{
                color: activeCategory === cat ? "#111" : "#999",
                borderBottom: activeCategory === cat ? "1.5px solid #111" : "1.5px solid transparent",
              }}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Main layout */}
      <div className="flex-1 max-w-[1400px] mx-auto w-full flex">

        {/* LEFT: catalogue */}
        <div className="flex-1 min-w-0 px-4 py-6 md:px-6 md:py-8">
          {garments.length === 0 ? (
            <div className="flex items-center justify-center h-64 text-neutral-400 text-sm">No garments added yet.</div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-3 gap-px bg-neutral-200">
              {filtered.map((g) => {
                const isSel = selected.includes(g.id);
                return (
                  <div key={g.id} className="group relative bg-white overflow-hidden cursor-pointer" onClick={() => toggleGarment(g.id)}>
                    <div className="relative aspect-[3/4] bg-[#f0eeeb] overflow-hidden">
                      <img src={g.image_url} alt={g.name} className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-700" loading="lazy" />
                      {/* +/- button */}
                      <div className={`absolute bottom-3 right-3 transition-all duration-200 ${isSel ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}>
                        <button
                          onClick={(e) => { e.stopPropagation(); toggleGarment(g.id); }}
                          className="size-8 rounded-full flex items-center justify-center text-white shadow-md"
                          style={{ background: isSel ? "#e53935" : primary }}
                        >
                          {isSel ? <Minus className="size-4" /> : <Plus className="size-4" />}
                        </button>
                      </div>
                      {isSel && (
                        <div className="absolute top-3 left-3 px-2 py-0.5 text-[10px] uppercase tracking-widest font-semibold rounded" style={{ background: primary, color: accent }}>
                          {slotGroup(g) === "other" ? "In fit" : slotGroup(g)}
                        </div>
                      )}
                    </div>
                    <div className="p-3 md:p-4">
                      <p className="text-[10px] uppercase tracking-[0.15em] text-neutral-400 mb-0.5">{g.category}</p>
                      <p className="text-xs md:text-sm font-medium tracking-wide leading-snug mb-1.5 uppercase">{g.name}</p>
                      <p className="text-sm text-neutral-700">${fakePrice(g.name)}.00</p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* RIGHT: sticky panel */}
        <div className="w-[340px] xl:w-[380px] shrink-0 sticky top-[97px] self-start h-[calc(100vh-97px)] bg-white border-l border-neutral-200 flex flex-col overflow-hidden">

          {/* Tabs */}
          <div className="flex border-b border-neutral-200 shrink-0">
            {(["fit", "photos"] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setSideTab(tab)}
                className="flex-1 py-3 text-[11px] uppercase tracking-[0.18em] font-medium transition-colors"
                style={{
                  color: sideTab === tab ? "#111" : "#999",
                  borderBottom: sideTab === tab ? `2px solid ${primary}` : "2px solid transparent",
                  marginBottom: "-1px",
                }}
              >
                {tab === "fit" ? "Current Fit" : "My Photos"}
              </button>
            ))}
          </div>

          {/* FIT TAB */}
          {sideTab === "fit" && (
            <div className="flex-1 flex flex-col overflow-y-auto min-h-0">
              {/* Result image */}
              <div className="relative bg-[#f0eeeb] aspect-[3/4] w-full shrink-0">
                {latestJob?.result.status === "done" && latestJob.result.result_url ? (
                  <img src={latestJob.result.result_url} alt="Try-on" className="w-full h-full object-cover" />
                ) : latestJob?.result.status === "processing" ? (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-3">
                    <Loader2 className="animate-spin text-neutral-400 size-6" />
                    <p className="text-xs text-neutral-400 uppercase tracking-[0.15em]">Generating…</p>
                    <p className="text-[10px] text-neutral-300">Usually takes 20–40 seconds</p>
                  </div>
                ) : latestJob?.result.status === "error" ? (
                  <div className="w-full h-full flex items-center justify-center p-6 text-center">
                    <p className="text-xs text-red-500">{latestJob.result.error || "Generation failed — try again"}</p>
                  </div>
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-3 px-8 text-center">
                    <Sparkles className="size-8 text-neutral-300" />
                    <p className="text-xs text-neutral-400 leading-relaxed">
                      {!selfieFile || !bodyFile
                        ? "Upload your photos first, then add items and generate."
                        : "Add items from the catalogue and hit Try On."}
                    </p>
                  </div>
                )}
                {/* Previous results thumbnails */}
                {jobs.length > 1 && (
                  <div className="absolute bottom-3 left-3 flex gap-1.5 overflow-x-auto max-w-[calc(100%-24px)]">
                    {jobs.slice(1, 6).map((j) => (
                      <button
                        key={j.jobId}
                        onClick={() => setJobs((prev) => [j, ...prev.filter((x) => x.jobId !== j.jobId)])}
                        className="size-11 rounded shrink-0 overflow-hidden border-2 border-white/80 shadow bg-neutral-200"
                      >
                        {j.result.result_url && <img src={j.result.result_url} alt="" className="w-full h-full object-cover" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Slot rows */}
              <div className="flex-1 flex flex-col min-h-0 overflow-y-auto">
                <div className="px-5 pt-4 pb-2 space-y-2">
                  {(["top", "outerwear", "bottom"] as SlotGroup[]).map((group) => {
                    const filled = selectedGarments.find((g) => slotGroup(g) === group);
                    return (
                      <div key={group} className="flex items-center gap-3 rounded-lg border border-neutral-100 p-2.5">
                        {filled ? (
                          <>
                            <div className="size-10 rounded bg-[#f0eeeb] overflow-hidden shrink-0">
                              <img src={filled.image_url} alt={filled.name} className="w-full h-full object-cover" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-[10px] uppercase tracking-[0.15em] text-neutral-400">{group}</p>
                              <p className="text-xs font-medium truncate uppercase tracking-wide">{filled.name}</p>
                              <p className="text-xs text-neutral-400">${fakePrice(filled.name)}.00</p>
                            </div>
                            <button onClick={() => toggleGarment(filled.id)} className="text-neutral-300 hover:text-red-400 transition shrink-0">
                              <X className="size-4" />
                            </button>
                          </>
                        ) : (
                          <>
                            <div className="size-10 rounded border border-dashed border-neutral-200 shrink-0 flex items-center justify-center">
                              <Plus className="size-3.5 text-neutral-300" />
                            </div>
                            <div className="flex-1">
                              <p className="text-[10px] uppercase tracking-[0.15em] text-neutral-300">{group}</p>
                              <p className="text-xs text-neutral-300">No {group} selected</p>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
                {selectedGarments.length > 0 && (
                  <div className="px-5 pt-1 pb-2">
                    <div className="flex justify-between items-center">
                      <p className="text-xs uppercase tracking-[0.15em] text-neutral-400">Total</p>
                      <p className="text-sm font-semibold">${selectedGarments.reduce((s, g) => s + fakePrice(g.name), 0)}.00</p>
                    </div>
                  </div>
                )}
              </div>

              {/* CTA */}
              <div className="p-4 border-t border-neutral-200 space-y-2 shrink-0">
                {!selfieFile || !bodyFile ? (
                  <button
                    onClick={() => setSideTab("photos")}
                    className="w-full py-3 text-xs uppercase tracking-[0.2em] font-semibold text-white"
                    style={{ background: primary, color: accent }}
                  >
                    Upload your photos first →
                  </button>
                ) : (
                  <button
                    disabled={selected.length === 0 || generating}
                    onClick={handleGenerate}
                    className="w-full py-3 text-xs uppercase tracking-[0.2em] font-semibold flex items-center justify-center gap-2 disabled:opacity-40 transition-opacity"
                    style={{ background: primary, color: accent }}
                  >
                    {generating
                      ? <><Loader2 className="animate-spin size-3.5" /> Generating…</>
                      : <><Sparkles className="size-3.5" /> Try on this fit</>}
                  </button>
                )}
                <p className="text-[10px] text-neutral-400 text-center">
                  Powered by <span className="font-semibold text-neutral-500">Atelier.AI</span>
                </p>
              </div>
            </div>
          )}

          {/* PHOTOS TAB */}
          {sideTab === "photos" && (
            <div className="flex-1 flex flex-col overflow-y-auto min-h-0">
              <div className="p-6 space-y-6 flex-1">
                <div>
                  <p className="text-[10px] uppercase tracking-[0.2em] text-neutral-400 mb-1">How it works</p>
                  <p className="text-xs text-neutral-500 leading-relaxed">
                    Upload a close-up selfie and a full-body photo. We'll put you in any outfit from the catalogue — photorealistic, in seconds.
                  </p>
                </div>

                <PhotoSlot
                  label="Selfie"
                  description="Close-up of your face, good lighting"
                  icon={<User className="size-5 text-neutral-300" />}
                  previewUrl={selfieUrl ?? undefined}
                  onPick={(f) => handlePhotoSelect("selfie", f)}
                />

                <PhotoSlot
                  label="Full-body photo"
                  description="Head to toe, standing straight"
                  icon={<Camera className="size-5 text-neutral-300" />}
                  previewUrl={bodyUrl ?? undefined}
                  onPick={(f) => handlePhotoSelect("body", f)}
                />

                {selfieFile && bodyFile && (
                  <button
                    onClick={() => setSideTab("fit")}
                    className="w-full py-3 text-xs uppercase tracking-[0.2em] font-semibold flex items-center justify-center gap-2"
                    style={{ background: primary, color: accent }}
                  >
                    Pick your fit <ChevronRight className="size-3.5" />
                  </button>
                )}

                <p className="text-[10px] text-neutral-400 leading-relaxed">
                  Photos never leave your browser — they're converted locally and sent only to generate your try-on image.
                </p>
              </div>

              {/* Footer CTA */}
              <div className="p-5 border-t border-neutral-100 bg-neutral-50 shrink-0">
                <p className="text-xs font-semibold uppercase tracking-[0.15em] mb-1">Want this on your store?</p>
                <p className="text-[11px] text-neutral-500 mb-3 leading-relaxed">Add virtual try-on to your own product pages in minutes.</p>
                <a
                  href={`mailto:hello@atelier.ai?subject=Interest in Atelier.AI for ${brand.name}`}
                  className="text-[11px] uppercase tracking-[0.15em] font-semibold underline underline-offset-2"
                  style={{ color: primary }}
                >
                  Get in touch →
                </a>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PhotoSlot({ label, description, icon, previewUrl, onPick }: {
  label: string;
  description: string;
  icon: React.ReactNode;
  previewUrl?: string;
  onPick: (f: File) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <p className="text-xs font-medium uppercase tracking-[0.15em]">{label}</p>
        {previewUrl && (
          <span className="text-[10px] text-green-600 uppercase tracking-wide font-medium">✓ Ready</span>
        )}
      </div>
      <p className="text-[11px] text-neutral-400 mb-2">{description}</p>
      <div
        onClick={() => ref.current?.click()}
        className="relative group cursor-pointer rounded overflow-hidden border border-neutral-200 bg-[#f8f8f6] hover:border-neutral-400 transition-colors"
        style={{ aspectRatio: previewUrl ? "3/4" : "16/9", maxHeight: 220 }}
      >
        <input
          ref={ref}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => e.target.files?.[0] && onPick(e.target.files[0])}
        />
        {previewUrl ? (
          <>
            <img src={previewUrl} alt={label} className="w-full h-full object-cover" />
            <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition flex items-center justify-center gap-2">
              <Upload className="size-4 text-white" />
              <span className="text-xs text-white uppercase tracking-wide">Replace</span>
            </div>
          </>
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2 p-4">
            {icon}
            <span className="text-[11px] text-neutral-400 uppercase tracking-[0.12em] text-center">Tap to upload {label.toLowerCase()}</span>
          </div>
        )}
      </div>
    </div>
  );
}
