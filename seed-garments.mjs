import { createClient } from "@supabase/supabase-js";
import { readFileSync, readdirSync } from "fs";
import { join, extname, basename } from "path";
import { fileURLToPath } from "url";
import { dirname } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));

const SUPABASE_URL = "https://falduaupewdujamxwqvy.supabase.co";
const SERVICE_ROLE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZhbGR1YXVwZXdkdWphbXh3cXZ5Iiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3ODU3MjE4NywiZXhwIjoyMDk0MTQ4MTg3fQ.KmeFtHYflLiFeRF2Ar-JK458HMjM3hqZ6u-eymF9uYU";

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const garmentMeta = {
  "blouse-emerald.jpg":   { name: "Emerald Silk Blouse",    category: "Tops" },
  "coat-cream.jpg":       { name: "Cream Wool Coat",        category: "Outerwear" },
  "dress-black.jpg":      { name: "Black Evening Dress",    category: "Dresses" },
  "hoodie-grey.jpg":      { name: "Grey Essential Hoodie",  category: "Tops" },
  "jacket-leather.jpg":   { name: "Leather Jacket",         category: "Outerwear" },
  "jeans-indigo.jpg":     { name: "Indigo Slim Jeans",      category: "Trousers" },
  "shirt-white.jpg":      { name: "White Oxford Shirt",     category: "Tops" },
  "skirt-grey.jpg":       { name: "Grey Midi Skirt",        category: "Skirts" },
  "sweater-beige.jpg":    { name: "Beige Knit Sweater",     category: "Tops" },
  "trench-camel.jpg":     { name: "Camel Trench Coat",      category: "Outerwear" },
  "trousers-beige.jpg":   { name: "Beige Tailored Trousers",category: "Trousers" },
  "tshirt-white.jpg":     { name: "White Classic T-Shirt",  category: "Tops" },
};

const garmentsDir = join(__dirname, "src/assets/garments");
const files = readdirSync(garmentsDir);

console.log(`Seeding ${files.length} demo garments…`);

for (const file of files) {
  const meta = garmentMeta[file];
  if (!meta) { console.log(`  skip: ${file} (no meta)`); continue; }

  const filePath = join(garmentsDir, file);
  const fileData = readFileSync(filePath);
  const storagePath = `demo/${file}`;
  const contentType = `image/${extname(file).slice(1)}`;

  // Upload to garments bucket
  const { error: upErr } = await supabase.storage
    .from("garments")
    .upload(storagePath, fileData, { contentType, upsert: true });

  if (upErr) { console.error(`  ERROR uploading ${file}:`, upErr.message); continue; }

  const { data: pub } = supabase.storage.from("garments").getPublicUrl(storagePath);

  // Insert into garments table
  const { error: insErr } = await supabase.from("garments").insert({
    name: meta.name,
    category: meta.category,
    image_url: pub.publicUrl,
    is_demo: true,
    owner_id: null,
  });

  if (insErr) { console.error(`  ERROR inserting ${meta.name}:`, insErr.message); }
  else console.log(`  ✓ ${meta.name}`);
}

console.log("Done.");
