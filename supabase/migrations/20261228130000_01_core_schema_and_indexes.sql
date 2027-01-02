-- ============================================================================
-- Migration 01: Core Schema & Performance Indexes
-- Project: Pangkas (Barbershop Booking, Member/Stamp & Modular POS)
-- Engine: Supabase PostgreSQL 17
-- ============================================================================

-- Ensure pgcrypto is available in extensions schema
create extension if not exists pgcrypto with schema extensions;

-- Private schema for internal security/helper functions (never exposed via Data API)
create schema if not exists private;
revoke all on schema private from public;

-- Generic updated_at trigger helper
create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Phone normalization helper for Indonesian WhatsApp numbers (08xx -> 628xx)
create or replace function private.normalize_phone_wa(p_phone text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_digits text;
begin
  if p_phone is null then
    return null;
  end if;

  v_digits := regexp_replace(trim(p_phone), '[^0-9]', '', 'g');

  if v_digits = '' then
    return null;
  end if;

  if left(v_digits, 1) = '0' then
    v_digits := '62' || substring(v_digits from 2);
  elsif left(v_digits, 1) = '8' then
    v_digits := '62' || v_digits;
  end if;

  return v_digits;
end;
$$;

-- ============================================================================
-- 1. TABLE: branches
-- ============================================================================
create table public.branches (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text unique,
  address text,
  phone_wa text,
  timezone text not null default 'Asia/Jakarta',
  open_time time not null default '09:00:00',
  close_time time not null default '21:00:00',
  slot_interval_minutes integer not null default 30
    check (slot_interval_minutes between 5 and 120),
  buffer_minutes integer not null default 15
    check (buffer_minutes between 0 and 120),
  stamp_cooldown_days integer not null default 7
    check (stamp_cooldown_days >= 0),
  stamps_for_free_cut integer not null default 10
    check (stamps_for_free_cut > 0),
  is_pos_enabled boolean not null default false,
  is_active boolean not null default true,
  -- Addendum A: Subscription & Real-Time Location
  subscription_status text not null default 'trial'
    check (subscription_status in ('trial', 'active', 'expired', 'suspended')),
  subscription_ends_at timestamptz,
  latitude double precision
    check (latitude is null or (latitude between -90 and 90)),
  longitude double precision
    check (longitude is null or (longitude between -180 and 180)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint branches_operating_hours_chk check (close_time > open_time)
);

create index branches_is_active_idx on public.branches (is_active) where is_active = true;
create index branches_subscription_status_idx on public.branches (subscription_status, subscription_ends_at);

create trigger trg_branches_set_updated_at
  before update on public.branches
  for each row execute function private.set_updated_at();

-- ============================================================================
-- 2. TABLE: profiles
-- Supports:
--   - super_admin & owner (assigned manually via SQL Editor, linked to auth.users)
--   - cashier (branch staff linked to auth.users)
--   - barber (auth_user_id nullable so owner can CRUD barbers without login accounts)
--   - customer (auth_user_id nullable for passwordless WA member registration)
-- ============================================================================
create table public.profiles (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique references auth.users(id) on delete set null,
  branch_id uuid references public.branches(id) on delete set null,
  role text not null
    check (role in ('super_admin', 'owner', 'cashier', 'barber', 'customer')),
  full_name text not null,
  phone_wa text,
  avatar_url text,
  commission_rate numeric(5, 2) not null default 0
    check (commission_rate between 0 and 100),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_branch_required_chk
    check (role = 'super_admin' or branch_id is not null)
);

create index profiles_auth_user_id_idx on public.profiles (auth_user_id) where auth_user_id is not null;
create index profiles_branch_role_active_idx on public.profiles (branch_id, role, is_active);
create unique index profiles_branch_customer_phone_uidx
  on public.profiles (branch_id, phone_wa)
  where role = 'customer' and phone_wa is not null;

create trigger trg_profiles_set_updated_at
  before update on public.profiles
  for each row execute function private.set_updated_at();

-- ============================================================================
-- 3. TABLE: catalog_items (Services & Add-on Products)
-- ============================================================================
create table public.catalog_items (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id) on delete cascade,
  name text not null,
  description text,
  item_type text not null check (item_type in ('service', 'product')),
  price numeric(12, 2) not null default 0 check (price >= 0),
  duration_minutes integer not null default 0 check (duration_minutes >= 0),
  commission_eligible boolean not null default true,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint catalog_items_duration_by_type_chk check (
    (item_type = 'service' and duration_minutes > 0)
    or (item_type = 'product' and duration_minutes = 0)
  )
);

create index catalog_items_branch_active_type_idx
  on public.catalog_items (branch_id, item_type, is_active);

create trigger trg_catalog_items_set_updated_at
  before update on public.catalog_items
  for each row execute function private.set_updated_at();

-- ============================================================================
-- 4. TABLE: bookings (Online & Walk-in with Buffer Time Protection)
-- ============================================================================
create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id) on delete cascade,
  barber_id uuid not null references public.profiles(id) on delete restrict,
  customer_id uuid references public.profiles(id) on delete set null,
  service_id uuid references public.catalog_items(id) on delete set null,
  booking_type text not null check (booking_type in ('online', 'walk_in')),
  status text not null default 'confirmed'
    check (status in ('pending', 'confirmed', 'in_progress', 'completed', 'cancelled', 'no_show')),
  start_time timestamptz not null,
  end_time timestamptz not null,
  blocked_until timestamptz not null,
  haircut_notes text,
  customer_name_snapshot text,
  customer_phone_snapshot text,
  created_by uuid references public.profiles(id) on delete set null,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint bookings_time_order_chk check (end_time > start_time and blocked_until >= end_time)
);

-- Composite index for fast slot overlap queries (active bookings per barber)
create index bookings_barber_active_slot_idx
  on public.bookings (barber_id, start_time, blocked_until)
  where status in ('pending', 'confirmed', 'in_progress');
create index bookings_branch_status_start_idx
  on public.bookings (branch_id, status, start_time);
create index bookings_branch_completed_at_idx
  on public.bookings (branch_id, completed_at)
  where status = 'completed';
create index bookings_customer_id_idx
  on public.bookings (customer_id)
  where customer_id is not null;
create index bookings_service_id_idx
  on public.bookings (service_id)
  where service_id is not null;
create index bookings_created_by_idx
  on public.bookings (created_by)
  where created_by is not null;

create trigger trg_bookings_set_updated_at
  before update on public.bookings
  for each row execute function private.set_updated_at();

-- ============================================================================
-- 5. TABLE: member_cards
-- ============================================================================
create table public.member_cards (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id) on delete cascade,
  customer_id uuid not null references public.profiles(id) on delete cascade,
  qr_code_token text not null unique
    default ('PK-' || upper(encode(extensions.gen_random_bytes(8), 'hex'))),
  current_stamps integer not null default 0 check (current_stamps >= 0),
  total_stamps_earned integer not null default 0 check (total_stamps_earned >= 0),
  total_redemptions integer not null default 0 check (total_redemptions >= 0),
  no_show_count integer not null default 0 check (no_show_count >= 0),
  last_stamp_at timestamptz,
  last_visit_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint member_cards_branch_customer_uniq unique (branch_id, customer_id)
);

create index member_cards_customer_id_idx on public.member_cards (customer_id);
create index member_cards_branch_last_visit_idx
  on public.member_cards (branch_id, last_visit_at)
  where last_visit_at is not null;

create trigger trg_member_cards_set_updated_at
  before update on public.member_cards
  for each row execute function private.set_updated_at();

-- ============================================================================
-- 6. TABLE: transactions (Modular POS Header)
-- ============================================================================
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id) on delete cascade,
  booking_id uuid unique references public.bookings(id) on delete set null,
  barber_id uuid references public.profiles(id) on delete set null,
  customer_id uuid references public.profiles(id) on delete set null,
  cashier_id uuid references public.profiles(id) on delete set null,
  payment_method text not null
    check (payment_method in ('cash', 'qris', 'transfer', 'debit', 'voucher')),
  payment_status text not null default 'paid'
    check (payment_status in ('pending', 'paid', 'void')),
  subtotal numeric(12, 2) not null default 0 check (subtotal >= 0),
  discount_amount numeric(12, 2) not null default 0 check (discount_amount >= 0),
  total_amount numeric(12, 2) not null default 0 check (total_amount >= 0),
  barber_commission numeric(12, 2) not null default 0 check (barber_commission >= 0),
  voucher_code text,
  notes text,
  paid_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index transactions_branch_paid_at_idx
  on public.transactions (branch_id, paid_at)
  where payment_status = 'paid';
create index transactions_barber_id_idx
  on public.transactions (barber_id)
  where barber_id is not null;
create index transactions_customer_id_idx
  on public.transactions (customer_id)
  where customer_id is not null;
create index transactions_cashier_id_idx
  on public.transactions (cashier_id)
  where cashier_id is not null;

create trigger trg_transactions_set_updated_at
  before update on public.transactions
  for each row execute function private.set_updated_at();

-- ============================================================================
-- 7. TABLE: transaction_items (Services & Product Add-ons Line Items)
-- ============================================================================
create table public.transaction_items (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.transactions(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  catalog_item_id uuid references public.catalog_items(id) on delete set null,
  item_name text not null,
  item_type text not null check (item_type in ('service', 'product')),
  quantity integer not null default 1 check (quantity > 0),
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  line_total numeric(12, 2) not null check (line_total >= 0),
  commission_rate_snapshot numeric(5, 2) not null default 0
    check (commission_rate_snapshot between 0 and 100),
  commission_amount numeric(12, 2) not null default 0 check (commission_amount >= 0),
  created_at timestamptz not null default now()
);

create index transaction_items_transaction_id_idx on public.transaction_items (transaction_id);
create index transaction_items_branch_id_idx on public.transaction_items (branch_id);
create index transaction_items_catalog_item_id_idx
  on public.transaction_items (catalog_item_id)
  where catalog_item_id is not null;

-- ============================================================================
-- 8. TABLE: stamp_logs (Anti-Fraud Earn/Redeem Audit Trail & Vouchers)
-- ============================================================================
create table public.stamp_logs (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id) on delete cascade,
  member_card_id uuid not null references public.member_cards(id) on delete cascade,
  customer_id uuid not null references public.profiles(id) on delete cascade,
  booking_id uuid references public.bookings(id) on delete set null,
  transaction_id uuid references public.transactions(id) on delete set null,
  log_type text not null check (log_type in ('earn', 'redeem', 'adjustment')),
  stamps_delta integer not null check (stamps_delta <> 0),
  voucher_code text unique,
  voucher_used_at timestamptz,
  voucher_used_booking_id uuid references public.bookings(id) on delete set null,
  verified_by uuid references public.profiles(id) on delete set null,
  notes text,
  created_at timestamptz not null default now()
);

create index stamp_logs_branch_created_at_idx on public.stamp_logs (branch_id, created_at);
create index stamp_logs_member_card_id_idx on public.stamp_logs (member_card_id, created_at desc);
create index stamp_logs_customer_id_idx on public.stamp_logs (customer_id);
create index stamp_logs_verified_by_idx on public.stamp_logs (verified_by) where verified_by is not null;
create index stamp_logs_voucher_used_booking_idx
  on public.stamp_logs (voucher_used_booking_id)
  where voucher_used_booking_id is not null;

-- Anti-fraud uniqueness: at most 1 earned stamp per booking and per transaction
create unique index stamp_logs_earn_booking_uidx
  on public.stamp_logs (booking_id)
  where log_type = 'earn' and booking_id is not null;
create unique index stamp_logs_earn_transaction_uidx
  on public.stamp_logs (transaction_id)
  where log_type = 'earn' and transaction_id is not null;
