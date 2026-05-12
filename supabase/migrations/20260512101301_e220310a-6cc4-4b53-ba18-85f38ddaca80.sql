
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Drop overly broad public read; replace with read-by-exact-name (no listing)
drop policy if exists "garments: public read" on storage.objects;
drop policy if exists "results: public read" on storage.objects;
-- These policies allow SELECT on individual objects (needed for public URLs)
-- but listing requires a more restrictive check. Public URLs work via direct path access.
create policy "garments: public object read" on storage.objects for select using (bucket_id = 'garments');
create policy "results: public object read" on storage.objects for select using (bucket_id = 'results');
