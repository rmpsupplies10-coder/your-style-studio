
-- Profiles
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
create policy "profiles are viewable by everyone" on public.profiles for select using (true);
create policy "users can update own profile" on public.profiles for update using (auth.uid() = id);
create policy "users can insert own profile" on public.profiles for insert with check (auth.uid() = id);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)));
  return new;
end; $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- User photos (selfie + full body)
create type public.photo_kind as enum ('selfie', 'body');

create table public.user_photos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind public.photo_kind not null,
  storage_path text not null,
  created_at timestamptz not null default now()
);
create index on public.user_photos(user_id);
alter table public.user_photos enable row level security;
create policy "own photos select" on public.user_photos for select using (auth.uid() = user_id);
create policy "own photos insert" on public.user_photos for insert with check (auth.uid() = user_id);
create policy "own photos delete" on public.user_photos for delete using (auth.uid() = user_id);

-- Garments (catalog + user uploads)
create table public.garments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users(id) on delete cascade,
  is_demo boolean not null default false,
  name text not null,
  category text,
  image_url text not null,
  created_at timestamptz not null default now()
);
create index on public.garments(owner_id);
create index on public.garments(is_demo);
alter table public.garments enable row level security;
create policy "demo garments visible to all" on public.garments for select using (is_demo = true or auth.uid() = owner_id);
create policy "users insert own garments" on public.garments for insert with check (auth.uid() = owner_id and is_demo = false);
create policy "users delete own garments" on public.garments for delete using (auth.uid() = owner_id and is_demo = false);

-- Try-ons
create table public.try_ons (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  garment_id uuid references public.garments(id) on delete set null,
  result_url text,
  status text not null default 'processing',
  error text,
  created_at timestamptz not null default now()
);
create index on public.try_ons(user_id);
alter table public.try_ons enable row level security;
create policy "own try-ons select" on public.try_ons for select using (auth.uid() = user_id);
create policy "own try-ons insert" on public.try_ons for insert with check (auth.uid() = user_id);
create policy "own try-ons delete" on public.try_ons for delete using (auth.uid() = user_id);

-- Storage buckets
insert into storage.buckets (id, name, public) values
  ('photos', 'photos', false),
  ('garments', 'garments', true),
  ('results', 'results', true)
on conflict (id) do nothing;

-- photos bucket: private, users access own folder (path: <user_id>/...)
create policy "photos: own read" on storage.objects for select
  using (bucket_id = 'photos' and auth.uid()::text = (storage.foldername(name))[1]);
create policy "photos: own insert" on storage.objects for insert
  with check (bucket_id = 'photos' and auth.uid()::text = (storage.foldername(name))[1]);
create policy "photos: own delete" on storage.objects for delete
  using (bucket_id = 'photos' and auth.uid()::text = (storage.foldername(name))[1]);

-- garments bucket: public read; user uploads to own folder
create policy "garments: public read" on storage.objects for select using (bucket_id = 'garments');
create policy "garments: own insert" on storage.objects for insert
  with check (bucket_id = 'garments' and auth.uid()::text = (storage.foldername(name))[1]);

-- results bucket: public read; service role inserts (admin client bypasses RLS, no policy needed)
create policy "results: public read" on storage.objects for select using (bucket_id = 'results');
