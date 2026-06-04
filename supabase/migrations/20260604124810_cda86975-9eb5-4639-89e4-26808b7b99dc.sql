DROP POLICY IF EXISTS "brands_auth_write" ON public.brands;
REVOKE INSERT, UPDATE, DELETE ON public.brands FROM authenticated;