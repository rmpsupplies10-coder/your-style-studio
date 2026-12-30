-- Everything the embeddable widget and demo pages need. Safe to run more than once.

-- Brand key used by the widget's script tag. It appears in store HTML, so it is an identifier, not a secret.
ALTER TABLE public.brands ADD COLUMN IF NOT EXISTS api_key text UNIQUE
  DEFAULT ('atl_' || replace(gen_random_uuid()::text, '-', ''));

-- Generation jobs
CREATE TABLE IF NOT EXISTS public.widget_jobs (
  id uuid PRIMARY KEY,
  brand_id uuid REFERENCES public.brands(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'processing',
  result_url text,
  error text,
  created_at timestamptz DEFAULT now()
);
ALTER TABLE public.widget_jobs ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.widget_jobs TO service_role;

-- Previews are photos of shoppers. Nobody may list jobs; a caller must know the job's id.
DROP POLICY IF EXISTS "widget_jobs_public_read" ON public.widget_jobs;
DROP POLICY IF EXISTS "widget_jobs_service_all" ON public.widget_jobs;
REVOKE ALL ON public.widget_jobs FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_widget_job(job_id uuid)
RETURNS TABLE (status text, result_url text, error text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT j.status, j.result_url, j.error FROM public.widget_jobs j WHERE j.id = job_id $$;
REVOKE ALL ON FUNCTION public.get_widget_job(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_widget_job(uuid) TO anon, authenticated;

-- A public bucket serves files by exact URL without any policy. A SELECT policy would also
-- allow listing every file, and the old INSERT policy let anyone upload.
INSERT INTO storage.buckets (id, name, public) VALUES ('widget-results', 'widget-results', true)
ON CONFLICT DO NOTHING;
DROP POLICY IF EXISTS "widget_results_public_read" ON storage.objects;
DROP POLICY IF EXISTS "widget_results_service_insert" ON storage.objects;

-- Admins. Add one with:
--   INSERT INTO public.admins (user_id) SELECT id FROM auth.users WHERE email = 'you@example.com';
CREATE TABLE IF NOT EXISTS public.admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admins FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid()) $$;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

GRANT INSERT, UPDATE, DELETE ON public.brands TO authenticated;
-- The original setup let every signed-in user edit every brand.
DROP POLICY IF EXISTS "brands_auth_write" ON public.brands;
DROP POLICY IF EXISTS "brands_admin_write" ON public.brands;
CREATE POLICY "brands_admin_write" ON public.brands FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "garments_admin_all" ON public.garments;
CREATE POLICY "garments_admin_all" ON public.garments FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());
