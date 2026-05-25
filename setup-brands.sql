-- Brands table for demo system
create table if not exists public.brands (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  logo_url text,
  primary_color text not null default '#000000',
  accent_color text not null default '#ffffff',
  website_url text,
  contact_email text,
  tagline text,
  active boolean not null default true,
  created_at timestamptz default now()
);

alter table public.brands enable row level security;

drop policy if exists "brands_public_read" on public.brands;
create policy "brands_public_read" on public.brands for select using (true);

drop policy if exists "brands_auth_write" on public.brands;
create policy "brands_auth_write" on public.brands for all using (auth.role() = 'authenticated');

-- Add brand_id to garments
alter table public.garments add column if not exists brand_id uuid references public.brands(id) on delete cascade;
