create table if not exists public.widget_jobs (
  id uuid primary key,
  brand_id uuid references public.brands(id) on delete cascade,
  status text not null default 'processing',
  result_url text,
  error text,
  created_at timestamptz default now()
);
alter table public.widget_jobs enable row level security;
drop policy if exists "widget_jobs_public_read" on public.widget_jobs;
create policy "widget_jobs_public_read" on public.widget_jobs for select using (true);
drop policy if exists "widget_jobs_service_all" on public.widget_jobs;
create policy "widget_jobs_service_all" on public.widget_jobs for all using (auth.role() = 'service_role');
