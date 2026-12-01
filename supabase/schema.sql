-- =====================================================================
-- ABDULLAH COSMETICS — Supabase database setup
-- Run this whole file once in: Supabase → SQL Editor → New query → Run.
-- Safe to run again. It keeps existing products, categories and orders.
-- =====================================================================

create extension if not exists pgcrypto;

-- Admin check: the user's app_metadata must contain "role": "admin".
create or replace function public.ac_is_admin() returns boolean
language sql stable as $$
  select coalesce((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false)
$$;

-- ---------- Categories ----------
create table if not exists public.categories (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  created_at timestamptz not null default now()
);
do $$ begin
  create unique index if not exists categories_name_ci on public.categories (lower(name));
exception when others then raise notice 'categories: duplicate names exist, unique index skipped';
end $$;

-- ---------- Products ----------
create table if not exists public.products (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  description text,
  price       numeric(12,2) not null default 0,
  category_id uuid references public.categories(id) on delete set null,
  image_url   text,
  emoji       text default '✨',
  is_visible  boolean not null default true,
  created_at  timestamptz not null default now()
);
alter table public.products add column if not exists description text;
alter table public.products add column if not exists image_url text;
alter table public.products add column if not exists emoji text default '✨';
alter table public.products add column if not exists is_visible boolean not null default true;
alter table public.products add column if not exists created_at timestamptz not null default now();

-- ---------- Orders ----------
create table if not exists public.store_orders (
  id                 uuid primary key default gen_random_uuid(),
  order_code         text not null unique,
  order_data         jsonb not null default '{}'::jsonb,
  payment_status     text,
  order_status       text not null default 'Received',
  estimated_delivery text,
  tracking_note      text,
  notified_at        timestamptz,
  created_at         timestamptz not null default now()
);
alter table public.store_orders add column if not exists notified_at timestamptz;
alter table public.store_orders add column if not exists created_at timestamptz not null default now();

-- ---------- Reviews (shown after admin approval) ----------
create table if not exists public.reviews (
  id            uuid primary key default gen_random_uuid(),
  product_id    uuid,
  customer_name text,
  rating        integer default 5,
  comment       text,
  is_approved   boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists reviews_product_idx on public.reviews (product_id, is_approved);

-- ---------- Store settings (delivery fee, wallets, QR codes, social links) ----------
create table if not exists public.store_settings (
  id              boolean primary key default true,
  store_name      text,
  whatsapp_number text,
  instagram_url   text,
  tiktok_url      text,
  email           text,
  jazzcash_number text,
  easypaisa_number text,
  easypaisa_qr_url text,
  delivery_fee    numeric default 200,
  updated_at      timestamptz not null default now()
);
alter table public.store_settings add column if not exists data jsonb not null default '{}'::jsonb;
insert into public.store_settings (id, store_name, whatsapp_number, instagram_url, tiktok_url, email, delivery_fee)
select true, 'Abdullah Cosmetics', '03279429558', 'abdullahcosmetics20', 'abdullah.cosmetic6', 'abdullahcosmetic05s@gmail.com', 200
where not exists (select 1 from public.store_settings);

-- ---------- Order tracking for customers (only safe fields) ----------
drop function if exists public.track_store_order(text);
create function public.track_store_order(order_code_input text)
returns table (order_code text, payment_status text, order_status text, total_amount numeric, estimated_delivery text, tracking_note text)
language sql stable security definer set search_path = public as $$
  select o.order_code, o.payment_status, o.order_status,
         case when (o.order_data ->> 'total') ~ '^[0-9]+(\.[0-9]+)?$' then (o.order_data ->> 'total')::numeric end,
         o.estimated_delivery::text, o.tracking_note
  from public.store_orders o
  where o.order_code = trim(order_code_input)
  limit 1
$$;
grant execute on function public.track_store_order(text) to anon, authenticated;

-- =====================================================================
-- Security (Row Level Security). Old policies on these tables are replaced.
-- Customers: see visible products/categories/settings, place orders, write reviews.
-- Admin (role = admin): everything.
-- =====================================================================
do $$ declare p record; begin
  for p in select policyname, tablename from pg_policies where schemaname = 'public'
           and tablename in ('categories','products','store_orders','reviews','store_settings') loop
    execute format('drop policy if exists %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

alter table public.categories     enable row level security;
alter table public.products       enable row level security;
alter table public.store_orders   enable row level security;
alter table public.reviews        enable row level security;
alter table public.store_settings enable row level security;

create policy ac_categories_read  on public.categories for select to anon, authenticated using (true);
create policy ac_categories_admin on public.categories for all to authenticated using (public.ac_is_admin()) with check (public.ac_is_admin());

create policy ac_products_read  on public.products for select to anon, authenticated using (is_visible or public.ac_is_admin());
create policy ac_products_admin on public.products for all to authenticated using (public.ac_is_admin()) with check (public.ac_is_admin());

create policy ac_orders_insert on public.store_orders for insert to anon, authenticated
  with check (order_status = 'Received' and payment_status in ('Pay on delivery','Pending verification') and notified_at is null);
create policy ac_orders_admin on public.store_orders for all to authenticated using (public.ac_is_admin()) with check (public.ac_is_admin());

create policy ac_reviews_insert on public.reviews for insert to anon, authenticated
  with check (is_approved = false and rating between 1 and 5 and length(coalesce(comment,'')) <= 1000 and length(coalesce(customer_name,'')) <= 80);
create policy ac_reviews_read  on public.reviews for select to anon, authenticated using (is_approved or public.ac_is_admin());
create policy ac_reviews_admin on public.reviews for all to authenticated using (public.ac_is_admin()) with check (public.ac_is_admin());

create policy ac_settings_read  on public.store_settings for select to anon, authenticated using (true);
create policy ac_settings_admin on public.store_settings for all to authenticated using (public.ac_is_admin()) with check (public.ac_is_admin());

grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on public.categories, public.products, public.store_orders, public.reviews, public.store_settings to anon, authenticated;
grant all on all tables in schema public to service_role;

-- =====================================================================
-- Image storage
--   store-assets    (public)  product photos and wallet QR codes — admin uploads
--   payment-proofs  (private) customer payment screenshots — only admin can view
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('store-assets', 'store-assets', true, 10485760, array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do update set public = true;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payment-proofs', 'payment-proofs', false, 10485760, array['image/jpeg','image/png','image/webp','image/gif','image/heic'])
on conflict (id) do update set public = false;

drop policy if exists ac_media_admin_insert on storage.objects;
drop policy if exists ac_media_admin_update on storage.objects;
drop policy if exists ac_media_admin_delete on storage.objects;
drop policy if exists ac_proofs_customer_insert on storage.objects;
drop policy if exists ac_proofs_admin_read on storage.objects;
drop policy if exists ac_proofs_admin_delete on storage.objects;
create policy ac_media_admin_insert on storage.objects for insert to authenticated with check (bucket_id = 'store-assets' and public.ac_is_admin());
create policy ac_media_admin_update on storage.objects for update to authenticated using (bucket_id = 'store-assets' and public.ac_is_admin());
create policy ac_media_admin_delete on storage.objects for delete to authenticated using (bucket_id = 'store-assets' and public.ac_is_admin());
create policy ac_proofs_customer_insert on storage.objects for insert to anon, authenticated with check (bucket_id = 'payment-proofs');
create policy ac_proofs_admin_read on storage.objects for select to authenticated using (bucket_id = 'payment-proofs' and public.ac_is_admin());
create policy ac_proofs_admin_delete on storage.objects for delete to authenticated using (bucket_id = 'payment-proofs' and public.ac_is_admin());

-- =====================================================================
-- Make the store owner an admin (fixes "admin login not working").
-- Takes effect at the next sign-in.
-- =====================================================================
update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb,
    email_confirmed_at = coalesce(email_confirmed_at, now())
where lower(email) = lower('abdullahcosmetic05s@gmail.com');

select email, raw_app_meta_data ->> 'role' as role, email_confirmed_at is not null as confirmed, last_sign_in_at
from auth.users where lower(email) = lower('abdullahcosmetic05s@gmail.com');
