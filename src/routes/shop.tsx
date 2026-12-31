import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";
import { toast } from "sonner";
import { fakePrice } from "@/lib/demo-price";
import blouse from "@/assets/garments/blouse-emerald.jpg";
import coat from "@/assets/garments/coat-cream.jpg";
import dress from "@/assets/garments/dress-black.jpg";
import hoodie from "@/assets/garments/hoodie-grey.jpg";
import jacket from "@/assets/garments/jacket-leather.jpg";
import jeans from "@/assets/garments/jeans-indigo.jpg";
import shirt from "@/assets/garments/shirt-white.jpg";
import skirt from "@/assets/garments/skirt-grey.jpg";
import sweater from "@/assets/garments/sweater-beige.jpg";
import trench from "@/assets/garments/trench-camel.jpg";
import trousers from "@/assets/garments/trousers-beige.jpg";
import tshirt from "@/assets/garments/tshirt-white.jpg";

// Sample store with the real widget. Uses bundled garments and /api/try-on, so it needs no database.
export const Route = createFileRoute("/shop")({
  head: () => ({ meta: [{ title: "Try-on demo store" }] }),
  component: ShopPage,
});

const GARMENTS = [
  { name: "Grey Hoodie", category: "Hoodies", image: hoodie },
  { name: "White T-Shirt", category: "T-Shirts", image: tshirt },
  { name: "Black Leather Jacket", category: "Jackets", image: jacket },
  { name: "Beige Sweater", category: "Sweaters", image: sweater },
  { name: "White Shirt", category: "Shirts", image: shirt },
  { name: "Emerald Blouse", category: "Blouses", image: blouse },
  { name: "Cream Coat", category: "Coats", image: coat },
  { name: "Camel Trench Coat", category: "Coats", image: trench },
  { name: "Black Dress", category: "Dresses", image: dress },
  { name: "Indigo Jeans", category: "Trousers", image: jeans },
  { name: "Beige Trousers", category: "Trousers", image: trousers },
  { name: "Grey Skirt", category: "Skirts", image: skirt },
];

const VARIANTS = JSON.stringify(
  ["S", "M", "L", "XL", "2XL"].map((size) => ({ id: size, size, available: true })),
);

function ShopPage() {
  useEffect(() => {
    if (document.querySelector("script[data-direct]")) return;
    const script = document.createElement("script");
    script.src = "/widget.js";
    script.dataset.direct = "";
    document.body.appendChild(script);
  }, []);

  useEffect(() => {
    const onAdd = (e: Event) => {
      e.preventDefault(); // no real cart in the demo
      const { name, size } = (e as CustomEvent<{ name: string; size: string }>).detail;
      toast.success(`${name}, size ${size}, added to cart (demo)`);
    };
    document.addEventListener("atelier:add-to-cart", onAdd);
    return () => document.removeEventListener("atelier:add-to-cart", onAdd);
  }, []);

  return (
    <main className="min-h-screen bg-white text-neutral-900">
      <div className="mx-auto max-w-6xl px-4 py-10">
        <h1 className="text-3xl font-bold">Try-on demo store</h1>
        <p className="mt-2 text-neutral-600">
          Pick an item and add one photo. The same photo works for everything here.
        </p>
        <ul className="mt-8 grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-4">
          {GARMENTS.map(({ name, category, image }) => (
            <li key={name} className="flex flex-col">
              <img
                src={image}
                alt={name}
                className="aspect-[3/4] w-full bg-neutral-100 object-cover"
              />
              <h2 className="mt-3 font-semibold">{name}</h2>
              <p className="mb-3">${fakePrice(name)}.00</p>
              <button
                type="button"
                data-atelier-tryon
                data-image={image}
                data-name={name}
                data-category={category}
                data-price={`$${fakePrice(name)}.00`}
                data-variants={VARIANTS}
                className="mt-auto h-11 w-full border-2 border-neutral-900 font-bold hover:bg-neutral-100"
              >
                Try It On
              </button>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
