
CREATE TABLE IF NOT EXISTS public.brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  logo_url text,
  primary_color text NOT NULL DEFAULT '#000000',
  accent_color text NOT NULL DEFAULT '#ffffff',
  website_url text,
  contact_email text,
  tagline text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.brands TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.brands TO authenticated;
GRANT ALL ON public.brands TO service_role;

ALTER TABLE public.brands ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "brands_public_read" ON public.brands;
CREATE POLICY "brands_public_read" ON public.brands FOR SELECT USING (true);

DROP POLICY IF EXISTS "brands_auth_write" ON public.brands;
CREATE POLICY "brands_auth_write" ON public.brands FOR ALL TO authenticated USING (true) WITH CHECK (true);

ALTER TABLE public.garments ADD COLUMN IF NOT EXISTS brand_id uuid REFERENCES public.brands(id) ON DELETE CASCADE;

INSERT INTO public.brands (slug, name, primary_color, accent_color, tagline, website_url)
VALUES ('iloveugly', 'I Love Ugly', '#0a0a0a', '#d4af7a', 'Modern menswear from Auckland.', 'https://iloveugly.com')
ON CONFLICT (slug) DO NOTHING;

UPDATE public.garments
SET brand_id = (SELECT id FROM public.brands WHERE slug = 'iloveugly')
WHERE name IN ('applique-zip-hood-grey-front', 'wide-track-pant-black-front');
