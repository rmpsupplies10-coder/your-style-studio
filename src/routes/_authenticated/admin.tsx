import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Nav } from "@/components/Nav";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { Loader2, Plus, Trash2, ExternalLink, ChevronDown, ChevronRight, Code, Copy, Key } from "lucide-react";

const TRYON_BUTTON_SNIPPET = `<button
  type="button"
  data-atelier-tryon
  data-image="PRODUCT_IMAGE_URL"
  data-name="Product Name"
  data-category="Tops"
  data-price="$99.95"
  data-variants='[{"id":123,"size":"M","available":true}]'
>
  Try It On
</button>`;

export const Route = createFileRoute("/_authenticated/admin")({ component: AdminPage });

type Brand = {
  id: string; slug: string; name: string; logo_url: string | null;
  primary_color: string; accent_color: string; tagline: string | null;
  contact_email: string | null; website_url: string | null; active: boolean;
  api_key: string | null;
};
type Garment = { id: string; name: string; category: string | null; image_url: string; brand_id: string | null };

// Uses the signed-in user's session. Writes are allowed only for users listed in public.admins.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const admin = supabase as any;

function AdminPage() {
  const [brands, setBrands] = useState<Brand[]>([]);
  const [garments, setGarments] = useState<Garment[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [addingBrand, setAddingBrand] = useState(false);
  const [brandForm, setBrandForm] = useState({ slug: "", name: "", logo_url: "", primary_color: "#000000", accent_color: "#ffffff", tagline: "", contact_email: "", website_url: "" });
  const [garmentForms, setGarmentForms] = useState<Record<string, { name: string; category: string; image_url: string }>>({});

  const loadAll = async () => {
    setLoading(true);
    const [b, g] = await Promise.all([
      admin.from("brands").select("*").order("created_at", { ascending: false }),
      admin.from("garments").select("*").not("brand_id", "is", null).order("created_at", { ascending: true }),
    ]);
    setBrands((b.data ?? []) as Brand[]);
    setGarments((g.data ?? []) as Garment[]);
    setLoading(false);
  };

  useEffect(() => {
    (async () => {
      const { data, error } = await admin.rpc("is_admin");
      if (error) toast.error(error.message);
      setIsAdmin(data === true);
      if (data === true) await loadAll();
    })();
  }, []);

  const createBrand = async () => {
    if (!brandForm.slug || !brandForm.name) { toast.error("Slug and name are required"); return; }
    if (!/^[a-z0-9-]+$/.test(brandForm.slug)) { toast.error("Slug must be lowercase letters, numbers, and hyphens only"); return; }
    const { error } = await admin.from("brands").insert({
      slug: brandForm.slug,
      name: brandForm.name,
      logo_url: brandForm.logo_url || null,
      primary_color: brandForm.primary_color,
      accent_color: brandForm.accent_color,
      tagline: brandForm.tagline || null,
      contact_email: brandForm.contact_email || null,
      website_url: brandForm.website_url || null,
    });
    if (error) { toast.error(error.message); return; }
    toast.success(`Brand "${brandForm.name}" created! Demo at /demo/${brandForm.slug}`);
    setBrandForm({ slug: "", name: "", logo_url: "", primary_color: "#000000", accent_color: "#ffffff", tagline: "", contact_email: "", website_url: "" });
    setAddingBrand(false);
    await loadAll();
  };

  const deleteBrand = async (id: string, name: string) => {
    if (!confirm(`Delete brand "${name}"? This removes all their garments from the demo.`)) return;
    const { error } = await admin.from("brands").delete().eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Brand deleted");
    await loadAll();
  };

  const toggleBrand = async (id: string, active: boolean) => {
    const { error } = await admin.from("brands").update({ active: !active }).eq("id", id);
    if (error) { toast.error(error.message); return; }
    await loadAll();
  };

  const addGarment = async (brandId: string) => {
    const form = garmentForms[brandId];
    if (!form?.name || !form?.image_url) { toast.error("Name and image URL are required"); return; }
    const { error } = await admin.from("garments").insert({
      brand_id: brandId,
      name: form.name,
      category: form.category || null,
      image_url: form.image_url,
      is_demo: true,
      owner_id: null,
    });
    if (error) { toast.error(error.message); return; }
    toast.success("Garment added");
    setGarmentForms((prev) => ({ ...prev, [brandId]: { name: "", category: "", image_url: "" } }));
    await loadAll();
  };

  const deleteGarment = async (id: string) => {
    const { error } = await admin.from("garments").delete().eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Garment removed");
    await loadAll();
  };

  const demoUrl = (slug: string) => `${window.location.origin}/demo/${slug}`;

  if (isAdmin === false) return (
    <div className="min-h-screen">
      <Nav />
      <p className="max-w-5xl mx-auto px-6 py-12">Your account doesn't have admin access.</p>
    </div>
  );

  return (
    <div className="min-h-screen">
      <Nav />
      <main className="max-w-5xl mx-auto px-6 py-12">
        <div className="mb-10 flex items-end justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.3em] text-primary mb-2">Admin</p>
            <h1 className="font-display text-4xl">Brand Demos</h1>
          </div>
          <Button onClick={() => setAddingBrand(true)} className="gap-2"><Plus className="size-4" /> Add brand</Button>
        </div>

        {/* Add brand form */}
        {addingBrand && (
          <div className="border border-border rounded-xl p-6 mb-8 bg-card">
            <h2 className="font-semibold text-lg mb-5">New brand demo</h2>
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <Label className="mb-1.5 block">Brand name *</Label>
                <Input placeholder="Nike" value={brandForm.name}
                  onChange={(e) => setBrandForm((p) => ({ ...p, name: e.target.value, slug: p.slug || e.target.value.toLowerCase().replace(/[^a-z0-9]/g, "-").replace(/-+/g, "-") }))} />
              </div>
              <div>
                <Label className="mb-1.5 block">URL slug * <span className="text-muted-foreground font-normal">(e.g. "nike" → /demo/nike)</span></Label>
                <Input placeholder="nike" value={brandForm.slug}
                  onChange={(e) => setBrandForm((p) => ({ ...p, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") }))} />
              </div>
              <div className="sm:col-span-2">
                <Label className="mb-1.5 block">Logo URL <span className="text-muted-foreground font-normal">(optional — paste a direct image link)</span></Label>
                <Input placeholder="https://brand.com/logo.png" value={brandForm.logo_url} onChange={(e) => setBrandForm((p) => ({ ...p, logo_url: e.target.value }))} />
              </div>
              <div>
                <Label className="mb-1.5 block">Tagline <span className="text-muted-foreground font-normal">(shown on demo hero)</span></Label>
                <Input placeholder="See yourself in Nike" value={brandForm.tagline} onChange={(e) => setBrandForm((p) => ({ ...p, tagline: e.target.value }))} />
              </div>
              <div>
                <Label className="mb-1.5 block">Contact email</Label>
                <Input placeholder="contact@brand.com" value={brandForm.contact_email} onChange={(e) => setBrandForm((p) => ({ ...p, contact_email: e.target.value }))} />
              </div>
              <div>
                <Label className="mb-1.5 block">Primary colour <span className="text-muted-foreground font-normal">(background)</span></Label>
                <div className="flex gap-2 items-center">
                  <input type="color" value={brandForm.primary_color} onChange={(e) => setBrandForm((p) => ({ ...p, primary_color: e.target.value }))} className="h-10 w-14 rounded border border-border cursor-pointer" />
                  <Input value={brandForm.primary_color} onChange={(e) => setBrandForm((p) => ({ ...p, primary_color: e.target.value }))} className="w-32" />
                  <div className="h-10 w-10 rounded border border-border flex-shrink-0" style={{ background: brandForm.primary_color }} />
                </div>
              </div>
              <div>
                <Label className="mb-1.5 block">Accent colour <span className="text-muted-foreground font-normal">(text on primary)</span></Label>
                <div className="flex gap-2 items-center">
                  <input type="color" value={brandForm.accent_color} onChange={(e) => setBrandForm((p) => ({ ...p, accent_color: e.target.value }))} className="h-10 w-14 rounded border border-border cursor-pointer" />
                  <Input value={brandForm.accent_color} onChange={(e) => setBrandForm((p) => ({ ...p, accent_color: e.target.value }))} className="w-32" />
                  <div className="h-10 w-10 rounded border border-border flex-shrink-0" style={{ background: brandForm.accent_color }} />
                </div>
              </div>
            </div>
            {/* Preview */}
            {brandForm.name && (
              <div className="mt-4 rounded-lg overflow-hidden border border-border">
                <div className="py-6 px-8 text-center" style={{ background: brandForm.primary_color }}>
                  <p className="text-sm font-bold" style={{ color: brandForm.accent_color }}>{brandForm.tagline || `See yourself in ${brandForm.name}`}</p>
                </div>
              </div>
            )}
            <div className="flex gap-3 mt-5">
              <Button onClick={createBrand}>Create brand demo</Button>
              <Button variant="ghost" onClick={() => setAddingBrand(false)}>Cancel</Button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="py-20 flex justify-center"><Loader2 className="animate-spin text-muted-foreground" /></div>
        ) : brands.length === 0 ? (
          <div className="py-20 text-center text-muted-foreground">
            <p className="text-lg mb-2">No brand demos yet</p>
            <p className="text-sm">Click "Add brand" to create your first demo.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {brands.map((brand) => {
              const brandGarments = garments.filter((g) => g.brand_id === brand.id);
              const isExpanded = expanded === brand.id;
              const gf = garmentForms[brand.id] ?? { name: "", category: "", image_url: "" };

              return (
                <div key={brand.id} className="border border-border rounded-xl overflow-hidden bg-card">
                  {/* Brand row */}
                  <div className="p-5 flex items-center gap-4">
                    <button onClick={() => setExpanded(isExpanded ? null : brand.id)} className="flex-1 flex items-center gap-4 text-left">
                      <div className="size-12 rounded-lg border border-border flex items-center justify-center overflow-hidden bg-muted flex-shrink-0" style={{ background: brand.primary_color }}>
                        {brand.logo_url
                          ? <img src={brand.logo_url} alt={brand.name} className="w-full h-full object-contain p-1" />
                          : <span className="text-xs font-bold" style={{ color: brand.accent_color }}>{brand.name[0]}</span>}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold">{brand.name}</span>
                          <span className={`text-xs px-2 py-0.5 rounded-full ${brand.active ? "bg-green-500/10 text-green-600" : "bg-muted text-muted-foreground"}`}>
                            {brand.active ? "Live" : "Paused"}
                          </span>
                        </div>
                        <p className="text-sm text-muted-foreground truncate">/demo/{brand.slug} · {brandGarments.length} garment{brandGarments.length !== 1 ? "s" : ""}</p>
                      </div>
                      {isExpanded ? <ChevronDown className="size-4 text-muted-foreground ml-auto flex-shrink-0" /> : <ChevronRight className="size-4 text-muted-foreground ml-auto flex-shrink-0" />}
                    </button>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <a href={demoUrl(brand.slug)} target="_blank" rel="noreferrer">
                        <Button variant="outline" size="sm" className="gap-1.5"><ExternalLink className="size-3.5" /> Preview</Button>
                      </a>
                      <Button variant="ghost" size="sm" onClick={() => { navigator.clipboard.writeText(demoUrl(brand.slug)); toast.success("Link copied!"); }}>
                        Copy link
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => toggleBrand(brand.id, brand.active)}>
                        {brand.active ? "Pause" : "Activate"}
                      </Button>
                      <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => deleteBrand(brand.id, brand.name)}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </div>

                  {/* Expanded panel */}
                  {isExpanded && (
                    <div className="border-t border-border p-5 bg-muted/20">

                      {/* Embed code section */}
                      <div className="mb-8 bg-card rounded-xl border border-border p-5">
                        <div className="flex items-center gap-2 mb-4">
                          <Code className="size-4 text-primary" />
                          <h3 className="font-semibold">Widget embed code</h3>
                        </div>
                        <p className="text-sm text-muted-foreground mb-4">
                          Paste the script tag into the <code className="bg-muted px-1 rounded text-xs">&lt;head&gt;</code> of the brand's website. Then add a button anywhere on a product page.
                        </p>

                        {/* Step 1: Script tag */}
                        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Step 1 — Add once to the site's &lt;head&gt;</p>
                        <div className="relative mb-4">
                          <pre className="bg-muted rounded-lg p-4 text-xs overflow-x-auto text-foreground leading-relaxed">{`<script\n  src="${window.location.origin}/widget.js"\n  data-brand-key="${brand.api_key}"\n  defer\n></script>`}</pre>
                          <button
                            onClick={() => { navigator.clipboard.writeText(`<script\n  src="${window.location.origin}/widget.js"\n  data-brand-key="${brand.api_key}"\n  defer\n></script>`); toast.success("Script tag copied!"); }}
                            className="absolute top-2 right-2 p-1.5 rounded bg-background border border-border hover:bg-muted transition"
                          ><Copy className="size-3.5" /></button>
                        </div>

                        {/* Step 2: Button */}
                        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Step 2 — Add to each product page</p>
                        <div className="relative mb-4">
                          <pre className="bg-muted rounded-lg p-4 text-xs overflow-x-auto text-foreground leading-relaxed">{TRYON_BUTTON_SNIPPET}</pre>
                          <button
                            onClick={() => { navigator.clipboard.writeText(TRYON_BUTTON_SNIPPET); toast.success("Button code copied!"); }}
                            className="absolute top-2 right-2 p-1.5 rounded bg-background border border-border hover:bg-muted transition"
                          ><Copy className="size-3.5" /></button>
                        </div>

                        {/* API Key */}
                        <div className="flex items-center gap-2 mt-2 p-3 bg-muted rounded-lg">
                          <Key className="size-3.5 text-muted-foreground flex-shrink-0" />
                          <span className="text-xs text-muted-foreground">API key:</span>
                          <code className="text-xs font-mono flex-1 truncate">{brand.api_key}</code>
                          <button onClick={() => { navigator.clipboard.writeText(brand.api_key ?? ""); toast.success("API key copied!"); }} className="p-1 rounded hover:bg-background transition flex-shrink-0"><Copy className="size-3.5" /></button>
                        </div>
                      </div>

                      <h3 className="font-medium mb-4 text-sm uppercase tracking-wider text-muted-foreground">Garments ({brandGarments.length})</h3>

                      {/* Add garment form */}
                      <div className="grid sm:grid-cols-4 gap-3 mb-5 items-end">
                        <div>
                          <Label className="mb-1 block text-xs">Name *</Label>
                          <Input placeholder="Classic White Tee" value={gf.name}
                            onChange={(e) => setGarmentForms((p) => ({ ...p, [brand.id]: { ...gf, name: e.target.value } }))} />
                        </div>
                        <div>
                          <Label className="mb-1 block text-xs">Category</Label>
                          <Input placeholder="Tops, Trousers…" value={gf.category}
                            onChange={(e) => setGarmentForms((p) => ({ ...p, [brand.id]: { ...gf, category: e.target.value } }))} />
                        </div>
                        <div>
                          <Label className="mb-1 block text-xs">Image URL * <span className="text-muted-foreground">(direct link)</span></Label>
                          <Input placeholder="https://…/item.jpg" value={gf.image_url}
                            onChange={(e) => setGarmentForms((p) => ({ ...p, [brand.id]: { ...gf, image_url: e.target.value } }))} />
                        </div>
                        <Button onClick={() => addGarment(brand.id)} className="gap-1.5"><Plus className="size-4" /> Add</Button>
                      </div>

                      {/* Garment grid */}
                      {brandGarments.length === 0 ? (
                        <p className="text-sm text-muted-foreground py-6 text-center">No garments yet — add one above.</p>
                      ) : (
                        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-3">
                          {brandGarments.map((g) => (
                            <div key={g.id} className="relative group rounded-lg overflow-hidden border border-border bg-muted">
                              <div className="aspect-[3/4]">
                                <img src={g.image_url} alt={g.name} className="w-full h-full object-cover" loading="lazy"
                                  onError={(e) => { (e.target as HTMLImageElement).src = ""; }} />
                              </div>
                              <div className="p-2">
                                <p className="text-xs font-medium truncate">{g.name}</p>
                                {g.category && <p className="text-xs text-muted-foreground truncate">{g.category}</p>}
                              </div>
                              <button
                                onClick={() => deleteGarment(g.id)}
                                className="absolute top-2 right-2 size-6 rounded-full bg-destructive text-white opacity-0 group-hover:opacity-100 transition flex items-center justify-center"
                              >
                                <Trash2 className="size-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
