import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { fakePrice } from "@/lib/demo-price";

// A sample product page running the real embeddable widget (public/widget.js),
// so the shopper flow can be demoed exactly as a store would install it.
export const Route = createFileRoute("/demo/$brand_/$garment")({ component: ProductDemoPage });

type Brand = { id: string; name: string; api_key: string | null };
type Garment = { id: string; name: string; category: string | null; image_url: string };

const SIZES = ["S", "M", "L", "XL", "2XL"];

function ProductDemoPage() {
  const { brand: slug, garment: garmentId } = Route.useParams();
  const [brand, setBrand] = useState<Brand | null>(null);
  const [garment, setGarment] = useState<Garment | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const db = supabase as any;
      const { data: b } = await db
        .from("brands")
        .select("id, name, api_key")
        .eq("slug", slug)
        .eq("active", true)
        .single();
      const { data: g } = b
        ? await db
            .from("garments")
            .select("id, name, category, image_url")
            .eq("id", garmentId)
            .eq("brand_id", b.id)
            .single()
        : { data: null };
      if (cancelled) return;
      setBrand(b);
      setGarment(g);
      setMissing(!b || !g);
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, garmentId]);

  useEffect(() => {
    if (!brand?.api_key || document.querySelector("script[data-brand-key]")) return;
    const script = document.createElement("script");
    script.src = "/widget.js";
    script.dataset.brandKey = brand.api_key;
    document.body.appendChild(script);
  }, [brand]);

  useEffect(() => {
    const onAdd = (e: Event) => {
      e.preventDefault(); // no real cart in the demo
      const { name, size } = (e as CustomEvent<{ name: string; size: string }>).detail;
      toast.success(`${name}, size ${size}, added to cart (demo)`);
    };
    document.addEventListener("atelier:add-to-cart", onAdd);
    return () => document.removeEventListener("atelier:add-to-cart", onAdd);
  }, []);

  if (missing) return <p className="p-10 text-center">This demo product doesn't exist.</p>;
  if (!brand || !garment) return <p className="p-10 text-center text-neutral-600">Loading…</p>;

  const price = `$${fakePrice(garment.name)}.00`;

  return (
    <main className="min-h-screen bg-white text-neutral-900">
      <div className="mx-auto max-w-5xl px-4 py-6">
        <Link to="/demo/$brand" params={{ brand: slug }} className="text-sm underline">
          Back to {brand.name}
        </Link>
        <div className="mt-6 grid gap-8 md:grid-cols-2">
          <img
            src={garment.image_url}
            alt={garment.name}
            className="aspect-[3/4] w-full bg-neutral-100 object-cover"
          />
          <div>
            <h1 className="text-3xl font-bold">{garment.name}</h1>
            <p className="mt-2 text-lg">{price}</p>
            <button
              type="button"
              data-atelier-tryon
              data-image={garment.image_url}
              data-name={garment.name}
              data-category={garment.category ?? ""}
              data-price={price}
              data-variants={JSON.stringify(
                SIZES.map((size) => ({ id: size, size, available: true })),
              )}
              className="mt-6 h-12 w-full border-2 border-neutral-900 font-bold hover:bg-neutral-100"
            >
              Try It On
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
