-- Add API key to brands for widget authentication
alter table public.brands add column if not exists api_key text unique default ('atl_' || replace(gen_random_uuid()::text, '-', ''));

-- Storage bucket for widget results
insert into storage.buckets (id, name, public) values ('widget-results', 'widget-results', true) on conflict do nothing;

-- Allow public read on widget results
drop policy if exists "widget_results_public_read" on storage.objects;
create policy "widget_results_public_read" on storage.objects for select using (bucket_id = 'widget-results');

-- Allow service role to upload widget results
drop policy if exists "widget_results_service_insert" on storage.objects;
create policy "widget_results_service_insert" on storage.objects for insert with check (bucket_id = 'widget-results');
