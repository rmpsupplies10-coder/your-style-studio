import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Nav } from "@/components/Nav";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { toast } from "sonner";
import { Loader2, Upload, Sparkles, Camera, User } from "lucide-react";

export const Route = createFileRoute("/_authenticated/studio")({ component: Studio });

type Photo = { id: string; kind: "selfie" | "body"; storage_path: string };
type Garment = { id: string; name: string; category: string | null; image_url: string; is_demo: boolean; owner_id: string | null };
type TryOn = { id: string; status: string; result_url: string | null; created_at: string; error: string | null };

function Studio() {
  const { user } = useAuth();
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [garments, setGarments] = useState<Garment[]>([]);
  const [tryOns, setTryOns] = useState<TryOn[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [generating, setGenerating] = useState(false);

  const toggleSelected = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});

  const reloadTryOns = async () => {
    if (!user) return;
    const { data } = await supabase
      .from("try_ons")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(12);
    setTryOns((data ?? []) as TryOn[]);
  };

  const reloadPhotos = async () => {
    if (!user) return;
    const { data } = await supabase.from("user_photos").select("*").eq("user_id", user.id);
    const list = (data ?? []) as Photo[];
    setPhotos(list);
    const urls: Record<string, string> = {};
    for (const ph of list) {
      const { data: s } = await supabase.storage.from("photos").createSignedUrl(ph.storage_path, 3600);
      if (s?.signedUrl) urls[ph.id] = s.signedUrl;
    }
    setPhotoUrls(urls);
  };

  const reloadGarments = async () => {
    if (!user) return;
    const { data } = await supabase
      .from("garments")
      .select("*")
      .or(`is_demo.eq.true,owner_id.eq.${user.id}`)
      .order("created_at", { ascending: false });
    setGarments((data ?? []) as Garment[]);
  };

  const reloadAll = async () => {
    await Promise.all([reloadPhotos(), reloadGarments(), reloadTryOns()]);
  };

  useEffect(() => { reloadAll(); }, [user]);

  const selfie = photos.find((p) => p.kind === "selfie");
  const body = photos.find((p) => p.kind === "body");
  const ready = !!selfie && !!body && selected.length > 0;

  const handlePhotoUpload = async (kind: "selfie" | "body", file: File) => {
    if (!user) return;
    try {
      const ext = file.name.split(".").pop() || "jpg";
      const path = `${user.id}/${kind}-${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage.from("photos").upload(path, file, { upsert: true });
      if (upErr) throw upErr;
      // Remove old, insert new
      const old = photos.find((p) => p.kind === kind);
      if (old) {
        await supabase.from("user_photos").delete().eq("id", old.id);
        await supabase.storage.from("photos").remove([old.storage_path]);
      }
      const { error: insErr } = await supabase.from("user_photos").insert({ user_id: user.id, kind, storage_path: path });
      if (insErr) throw insErr;
      toast.success(`${kind === "selfie" ? "Selfie" : "Full-body photo"} updated`);
      reloadAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    }
  };

  const handleGarmentUpload = async (file: File) => {
    if (!user) return;
    try {
      const ext = file.name.split(".").pop() || "jpg";
      const path = `${user.id}/${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage.from("garments").upload(path, file);
      if (upErr) throw upErr;
      const { data: pub } = supabase.storage.from("garments").getPublicUrl(path);
      const { error: insErr } = await supabase.from("garments").insert({
        owner_id: user.id, is_demo: false, name: file.name.replace(/\.[^.]+$/, ""), category: "Custom", image_url: pub.publicUrl,
      });
      if (insErr) throw insErr;
      toast.success("Garment added to your closet");
      reloadAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    }
  };

  const handleGenerate = async () => {
    if (!ready) return;
    setGenerating(true);
    try {
      const { data, error } = await supabase.functions.invoke("generate-tryon", { body: { garmentIds: selected } });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      toast.success("Generating your try-on…");
      setSelected([]);
      reloadAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Generation failed");
    } finally {
      setGenerating(false);
    }
  };

  // Poll only try_ons while any are processing — avoids re-signing photo URLs and image flicker
  const hasProcessing = tryOns.some((t) => t.status === "processing");
  useEffect(() => {
    if (!hasProcessing) return;
    const i = setInterval(() => reloadTryOns(), 3000);
    return () => clearInterval(i);
  }, [hasProcessing]);

  return (
    <div className="min-h-screen">
      <Nav />
      <main className="max-w-7xl mx-auto px-6 py-12">
        <div className="mb-12">
          <p className="text-xs uppercase tracking-[0.3em] text-primary mb-3">Studio</p>
          <h1 className="font-display text-5xl md:text-6xl">Compose your look.</h1>
        </div>

        {/* Photos */}
        <section className="mb-16">
          <h2 className="font-display text-2xl mb-4">1. Your photos</h2>
          <div className="grid sm:grid-cols-2 gap-4">
            <PhotoSlot label="Selfie" icon={<User className="size-5" />} photo={selfie} url={selfie ? photoUrls[selfie.id] : undefined} onPick={(f) => handlePhotoUpload("selfie", f)} />
            <PhotoSlot label="Full-body photo" icon={<Camera className="size-5" />} photo={body} url={body ? photoUrls[body.id] : undefined} onPick={(f) => handlePhotoUpload("body", f)} />
          </div>
        </section>

        {/* Catalogue */}
        <section className="mb-16">
          <h2 className="font-display text-2xl mb-4">2. Pick a garment</h2>
          <Tabs defaultValue="catalogue">
            <TabsList>
              <TabsTrigger value="catalogue">Catalogue</TabsTrigger>
              <TabsTrigger value="mine">My uploads</TabsTrigger>
              <TabsTrigger value="add">+ Upload garment</TabsTrigger>
            </TabsList>
            <TabsContent value="catalogue" className="mt-6">
              <GarmentGrid items={garments.filter((g) => g.is_demo)} selected={selected} onToggle={toggleSelected} />
            </TabsContent>
            <TabsContent value="mine" className="mt-6">
              {garments.filter((g) => !g.is_demo).length === 0 ? (
                <p className="text-muted-foreground py-12 text-center">No uploads yet. Use "+ Upload garment".</p>
              ) : (
                <GarmentGrid items={garments.filter((g) => !g.is_demo)} selected={selected} onToggle={toggleSelected} />
              )}
            </TabsContent>
            <TabsContent value="add" className="mt-6">
              <UploadGarment onPick={handleGarmentUpload} />
            </TabsContent>
          </Tabs>
        </section>

        {/* Generate */}
        <section className="mb-16 sticky bottom-6 z-40">
          <div className="bg-card/95 backdrop-blur-xl border border-border rounded-xl p-5 flex items-center justify-between shadow-soft">
            <div className="text-sm">
              {!selfie || !body ? (
                <span className="text-muted-foreground">Add both photos to enable generation.</span>
              ) : selected.length === 0 ? (
                <span className="text-muted-foreground">Select one or more garments above.</span>
              ) : (
                <span className="text-foreground">{selected.length} item{selected.length > 1 ? "s" : ""} selected. Generation takes ~30–60 seconds.</span>
              )}
            </div>
            <Button size="lg" disabled={!ready || generating} onClick={handleGenerate} className="h-12 px-8">
              {generating ? <><Loader2 className="animate-spin" /> Generating…</> : <><Sparkles /> Try it on</>}
            </Button>
          </div>
        </section>

        {/* Results */}
        {tryOns.length > 0 && (
          <section>
            <h2 className="font-display text-2xl mb-4">Your try-ons</h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {tryOns.map((t) => (
                <a key={t.id} href={t.result_url || "#"} target="_blank" rel="noreferrer" className="block aspect-[3/4] rounded-lg overflow-hidden bg-muted relative group">
                  {t.status === "done" && t.result_url ? (
                    <img src={t.result_url} alt="Try-on" className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700" loading="lazy" />
                  ) : t.status === "processing" ? (
                    <div className="w-full h-full flex items-center justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-xs text-destructive p-4 text-center">{t.error || "Error"}</div>
                  )}
                </a>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

function PhotoSlot({ label, icon, photo, url, onPick }: { label: string; icon: React.ReactNode; photo?: Photo; url?: string; onPick: (f: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="border border-border rounded-xl overflow-hidden bg-card aspect-[4/3] relative group cursor-pointer" onClick={() => ref.current?.click()}>
      <input ref={ref} type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && onPick(e.target.files[0])} />
      {url ? (
        <>
          <img src={url} alt={label} className="w-full h-full object-cover" />
          <div className="absolute inset-0 bg-background/80 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-sm">
            <Upload className="size-4 mr-2" /> Replace
          </div>
        </>
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center text-muted-foreground gap-2">
          {icon}
          <span className="text-sm">Add {label.toLowerCase()}</span>
        </div>
      )}
      <div className="absolute top-3 left-3 text-xs uppercase tracking-wider px-2 py-1 rounded bg-background/70 backdrop-blur">{label}</div>
    </div>
  );
}

function GarmentGrid({ items, selected, onToggle }: { items: Garment[]; selected: string[]; onToggle: (id: string) => void }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
      {items.map((g) => {
        const idx = selected.indexOf(g.id);
        const isSelected = idx >= 0;
        return (
          <button
            key={g.id}
            onClick={() => onToggle(g.id)}
            className={`group text-left rounded-xl overflow-hidden border-2 transition-all relative ${isSelected ? "border-primary shadow-glow" : "border-transparent hover:border-border"}`}
          >
            {isSelected && (
              <div className="absolute top-2 right-2 z-10 size-6 rounded-full bg-primary text-primary-foreground text-xs font-semibold flex items-center justify-center">
                {idx + 1}
              </div>
            )}
            <div className="aspect-[3/4] bg-muted overflow-hidden">
              <img src={g.image_url} alt={g.name} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700" loading="lazy" />
            </div>
            <div className="p-3">
              <p className="text-xs text-muted-foreground uppercase tracking-wider">{g.category}</p>
              <p className="text-sm font-medium truncate">{g.name}</p>
            </div>
          </button>
        );
      })}
    </div>
  );
}

function UploadGarment({ onPick }: { onPick: (f: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div onClick={() => ref.current?.click()} className="border-2 border-dashed border-border rounded-xl p-12 text-center cursor-pointer hover:border-primary/50 transition">
      <input ref={ref} type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && onPick(e.target.files[0])} />
      <Upload className="mx-auto mb-3 text-muted-foreground" />
      <p className="text-sm">Click to upload a garment image</p>
      <p className="text-xs text-muted-foreground mt-1">Best results: clean background, single item</p>
    </div>
  );
}
