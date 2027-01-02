-- ============================================================================
-- Migration 07: Frontend Portal Support (UI Metadata, Member Portal RPCs & Realtime)
-- Keeps strictly the 8 core tables while supporting full React + Flutter UI parity
-- ============================================================================

-- 1. Optional UI metadata columns on branches
alter table public.branches
  add column if not exists logo_url text,
  add column if not exists maps_url text,
  add column if not exists retention_days integer not null default 25
    check (retention_days between 1 and 365),
  add column if not exists default_commission_rate numeric(5, 2) not null default 30
    check (default_commission_rate between 0 and 100);

-- Align seeded starter branch slug to 'utama' (matches frontend default ?shop=utama)
update public.branches
set slug = 'utama'
where slug = 'pangkas-pusat'
  and not exists (select 1 from public.branches where slug = 'utama');

-- Update WA reminder view to respect branches.retention_days (default 25)
create or replace view public.inactive_members_wa_reminder
with (security_invoker = true)
as
select
  mc.branch_id,
  b.name as branch_name,
  mc.id as member_card_id,
  mc.customer_id,
  p.full_name as customer_name,
  p.phone_wa,
  private.normalize_phone_wa(p.phone_wa) as wa_phone_normalized,
  mc.current_stamps,
  mc.no_show_count,
  mc.last_visit_at,
  floor(extract(epoch from (now() - mc.last_visit_at)) / 86400)::integer as days_since_last_visit,
  case
    when private.normalize_phone_wa(p.phone_wa) is not null then
      'https://wa.me/' || private.normalize_phone_wa(p.phone_wa)
      || '?text='
      || replace(
           replace(
             'Halo ' || p.full_name || ', sudah '
             || floor(extract(epoch from (now() - mc.last_visit_at)) / 86400)::text
             || ' hari sejak cukur terakhir di ' || b.name
             || '. Yuk rapikan rambut lagi! Stamp kamu sekarang: '
             || mc.current_stamps::text || '/' || b.stamps_for_free_cut::text || '.',
             ' ', '%20'
           ),
           E'\n', '%0A'
         )
    else null
  end as wa_click_to_chat_url
from public.member_cards mc
join public.profiles p on p.id = mc.customer_id
join public.branches b on b.id = mc.branch_id
where p.role = 'customer'
  and p.is_active = true
  and mc.last_visit_at is not null
  and mc.last_visit_at < (now() - make_interval(days => b.retention_days));

-- 2. RPC: get_branch_public_by_slug (public landing page metadata + lock check)
create or replace function public.get_branch_public_by_slug(
  p_slug text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_branch record;
  v_sub_err jsonb;
begin
  select *
  into v_branch
  from public.branches b
  where b.slug = lower(trim(coalesce(p_slug, '')));

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BRANCH_NOT_FOUND',
      'message', 'Cabang tidak ditemukan.'
    );
  end if;

  v_sub_err := private.check_branch_subscription(v_branch.id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  return jsonb_build_object(
    'success', true,
    'branch', jsonb_build_object(
      'id', v_branch.id,
      'slug', v_branch.slug,
      'name', v_branch.name,
      'logo_url', v_branch.logo_url,
      'address', v_branch.address,
      'phone_wa', v_branch.phone_wa,
      'maps_url', v_branch.maps_url,
      'latitude', v_branch.latitude,
      'longitude', v_branch.longitude,
      'google_maps_url', coalesce(
        nullif(trim(v_branch.maps_url), ''),
        case
          when v_branch.latitude is not null and v_branch.longitude is not null then
            'https://www.google.com/maps/dir/?api=1&destination='
            || v_branch.latitude::text || ',' || v_branch.longitude::text
          else null
        end
      ),
      'timezone', v_branch.timezone,
      'open_time', to_char(v_branch.open_time, 'HH24:MI'),
      'close_time', to_char(v_branch.close_time, 'HH24:MI'),
      'slot_interval_minutes', v_branch.slot_interval_minutes,
      'buffer_minutes', v_branch.buffer_minutes,
      'stamps_for_free_cut', v_branch.stamps_for_free_cut,
      'stamp_cooldown_days', v_branch.stamp_cooldown_days,
      'retention_days', v_branch.retention_days,
      'default_commission_rate', v_branch.default_commission_rate,
      'is_pos_enabled', v_branch.is_pos_enabled,
      'subscription_status', v_branch.subscription_status,
      'subscription_ends_at', v_branch.subscription_ends_at
    )
  );
end;
$$;

revoke all on function public.get_branch_public_by_slug(text) from public;
grant execute on function public.get_branch_public_by_slug(text) to anon, authenticated;

-- 3. RPC: get_member_portal_state (passwordless customer portal snapshot)
create or replace function public.get_member_portal_state(
  p_branch_slug text,
  p_phone_wa text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_branch record;
  v_sub_err jsonb;
  v_phone text;
  v_customer record;
  v_card record;
  v_voucher_code text := null;
  v_barbers jsonb;
  v_services jsonb;
  v_queue jsonb;
  v_visits jsonb := '[]'::jsonb;
begin
  select *
  into v_branch
  from public.branches b
  where b.slug = lower(trim(coalesce(p_branch_slug, '')));

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BRANCH_NOT_FOUND',
      'message', 'Cabang tidak ditemukan.'
    );
  end if;

  v_sub_err := private.check_branch_subscription(v_branch.id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  v_phone := private.normalize_phone_wa(p_phone_wa);

  select p.*
  into v_customer
  from public.profiles p
  where p.branch_id = v_branch.id
    and p.role = 'customer'
    and p.phone_wa = v_phone
    and p.is_active = true
  limit 1;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'MEMBER_NOT_FOUND',
      'message', 'Nomor WhatsApp belum terdaftar sebagai member di cabang ini.'
    );
  end if;

  select mc.*
  into v_card
  from public.member_cards mc
  where mc.branch_id = v_branch.id
    and mc.customer_id = v_customer.id;

  if found then
    select sl.voucher_code
    into v_voucher_code
    from public.stamp_logs sl
    where sl.member_card_id = v_card.id
      and sl.log_type = 'redeem'
      and sl.voucher_used_at is null
    order by sl.created_at desc
    limit 1;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_url', p.avatar_url)
      order by p.full_name
    ),
    '[]'::jsonb
  )
  into v_barbers
  from public.profiles p
  where p.branch_id = v_branch.id
    and p.role = 'barber'
    and p.is_active = true;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', c.id,
        'name', c.name,
        'price', c.price,
        'duration_minutes', c.duration_minutes
      )
      order by c.name
    ),
    '[]'::jsonb
  )
  into v_services
  from public.catalog_items c
  where c.branch_id = v_branch.id
    and c.item_type = 'service'
    and c.is_active = true;

  -- Active bookings: own bookings include details, others only occupied time range (no PII)
  select coalesce(
    jsonb_agg(
      case
        when bk.customer_id = v_customer.id then jsonb_build_object(
          'id', bk.id,
          'is_mine', true,
          'barber_id', bk.barber_id,
          'barber_name', bp.full_name,
          'service_id', bk.service_id,
          'service_name', ci.name,
          'booking_type', bk.booking_type,
          'status', bk.status,
          'start_time', bk.start_time,
          'end_time', bk.end_time,
          'blocked_until', bk.blocked_until
        )
        else jsonb_build_object(
          'is_mine', false,
          'barber_id', bk.barber_id,
          'barber_name', bp.full_name,
          'start_time', bk.start_time,
          'end_time', bk.end_time,
          'blocked_until', bk.blocked_until
        )
      end
      order by bk.start_time
    ),
    '[]'::jsonb
  )
  into v_queue
  from public.bookings bk
  join public.profiles bp on bp.id = bk.barber_id
  left join public.catalog_items ci on ci.id = bk.service_id
  where bk.branch_id = v_branch.id
    and bk.status in ('pending', 'confirmed', 'in_progress');

  -- Member's own completed visits history
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', bk.id,
        'completed_at', coalesce(bk.completed_at, bk.updated_at),
        'barber_name', bp.full_name,
        'service_name', coalesce(ci.name, 'Layanan'),
        'haircut_notes', bk.haircut_notes,
        'stamp_earned', exists (
          select 1 from public.stamp_logs sl
          where sl.booking_id = bk.id and sl.log_type = 'earn'
        ),
        'voucher_used', exists (
          select 1 from public.stamp_logs sl
          where sl.voucher_used_booking_id = bk.id
        ),
        'payment_method', tx.payment_method,
        'total_amount', tx.total_amount,
        'items', coalesce((
          select jsonb_agg(ti.item_name order by ti.created_at)
          from public.transaction_items ti
          where ti.transaction_id = tx.id
        ), '[]'::jsonb)
      )
      order by coalesce(bk.completed_at, bk.updated_at) desc
    ),
    '[]'::jsonb
  )
  into v_visits
  from public.bookings bk
  join public.profiles bp on bp.id = bk.barber_id
  left join public.catalog_items ci on ci.id = bk.service_id
  left join public.transactions tx on tx.booking_id = bk.id
  where bk.branch_id = v_branch.id
    and bk.customer_id = v_customer.id
    and bk.status = 'completed';

  return jsonb_build_object(
    'success', true,
    'branch', jsonb_build_object(
      'id', v_branch.id,
      'slug', v_branch.slug,
      'name', v_branch.name,
      'logo_url', v_branch.logo_url,
      'address', v_branch.address,
      'maps_url', v_branch.maps_url,
      'latitude', v_branch.latitude,
      'longitude', v_branch.longitude,
      'open_time', to_char(v_branch.open_time, 'HH24:MI'),
      'close_time', to_char(v_branch.close_time, 'HH24:MI'),
      'slot_interval_minutes', v_branch.slot_interval_minutes,
      'buffer_minutes', v_branch.buffer_minutes,
      'stamps_for_free_cut', v_branch.stamps_for_free_cut,
      'stamp_cooldown_days', v_branch.stamp_cooldown_days,
      'retention_days', v_branch.retention_days,
      'is_pos_enabled', v_branch.is_pos_enabled,
      'subscription_status', v_branch.subscription_status,
      'subscription_ends_at', v_branch.subscription_ends_at
    ),
    'member', jsonb_build_object(
      'id', v_customer.id,
      'card_id', v_card.id,
      'qr_code_token', v_card.qr_code_token,
      'full_name', v_customer.full_name,
      'phone_wa', v_customer.phone_wa,
      'current_stamps', coalesce(v_card.current_stamps, 0),
      'last_stamp_at', v_card.last_stamp_at,
      'last_visit_at', v_card.last_visit_at,
      'no_show_count', coalesce(v_card.no_show_count, 0),
      'active_voucher_code', v_voucher_code
    ),
    'barbers', v_barbers,
    'services', v_services,
    'queue', v_queue,
    'visits', v_visits
  );
end;
$$;

revoke all on function public.get_member_portal_state(text, text) from public;
grant execute on function public.get_member_portal_state(text, text) to anon, authenticated;

-- 4. RPC: member_cancel_booking
create or replace function public.member_cancel_booking(
  p_branch_slug text,
  p_phone_wa text,
  p_booking_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch_id uuid;
  v_sub_err jsonb;
  v_phone text;
  v_customer_id uuid;
  v_booking record;
begin
  select b.id into v_branch_id
  from public.branches b
  where b.slug = lower(trim(coalesce(p_branch_slug, '')));

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'BRANCH_NOT_FOUND', 'message', 'Cabang tidak ditemukan.');
  end if;

  v_sub_err := private.check_branch_subscription(v_branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  v_phone := private.normalize_phone_wa(p_phone_wa);

  select p.id into v_customer_id
  from public.profiles p
  where p.branch_id = v_branch_id
    and p.role = 'customer'
    and p.phone_wa = v_phone
  limit 1;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'CUSTOMER_NOT_FOUND', 'message', 'Member tidak ditemukan.');
  end if;

  select * into v_booking
  from public.bookings bk
  where bk.id = p_booking_id
    and bk.branch_id = v_branch_id
    and bk.customer_id = v_customer_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'BOOKING_NOT_FOUND', 'message', 'Booking tidak ditemukan.');
  end if;

  if v_booking.status not in ('pending', 'confirmed') then
    return jsonb_build_object('success', false, 'error_code', 'CANNOT_CANCEL', 'message', 'Booking yang sudah hadir atau selesai tidak dapat dibatalkan.');
  end if;

  update public.bookings bk
  set status = 'cancelled', updated_at = now()
  where bk.id = v_booking.id;

  return jsonb_build_object('success', true, 'booking_id', v_booking.id, 'message', 'Booking berhasil dibatalkan.');
end;
$$;

revoke all on function public.member_cancel_booking(text, text, uuid) from public;
grant execute on function public.member_cancel_booking(text, text, uuid) to anon, authenticated;

-- 5. RPC: member_claim_voucher (member self-redeem 10 stamps -> single-use voucher_code)
create or replace function public.member_claim_voucher(
  p_branch_slug text,
  p_phone_wa text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch record;
  v_sub_err jsonb;
  v_phone text;
  v_customer_id uuid;
  v_card record;
  v_voucher_code text;
begin
  select * into v_branch
  from public.branches b
  where b.slug = lower(trim(coalesce(p_branch_slug, '')));

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'BRANCH_NOT_FOUND', 'message', 'Cabang tidak ditemukan.');
  end if;

  v_sub_err := private.check_branch_subscription(v_branch.id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  v_phone := private.normalize_phone_wa(p_phone_wa);

  select p.id into v_customer_id
  from public.profiles p
  where p.branch_id = v_branch.id
    and p.role = 'customer'
    and p.phone_wa = v_phone
  limit 1;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'CUSTOMER_NOT_FOUND', 'message', 'Member tidak ditemukan.');
  end if;

  select * into v_card
  from public.member_cards mc
  where mc.branch_id = v_branch.id
    and mc.customer_id = v_customer_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'MEMBER_CARD_NOT_FOUND', 'message', 'Kartu member tidak ditemukan.');
  end if;

  if exists (
    select 1 from public.stamp_logs sl
    where sl.member_card_id = v_card.id
      and sl.log_type = 'redeem'
      and sl.voucher_used_at is null
  ) then
    return jsonb_build_object('success', false, 'error_code', 'VOUCHER_ALREADY_ACTIVE', 'message', 'Kamu masih memiliki voucher aktif yang belum digunakan.');
  end if;

  if v_card.current_stamps < v_branch.stamps_for_free_cut then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INSUFFICIENT_STAMPS',
      'message', format('Stamp belum mencukupi (%s/%s).', v_card.current_stamps, v_branch.stamps_for_free_cut)
    );
  end if;

  loop
    v_voucher_code := 'FREE-' || upper(encode(extensions.gen_random_bytes(4), 'hex'));
    exit when not exists (select 1 from public.stamp_logs sl where sl.voucher_code = v_voucher_code);
  end loop;

  update public.member_cards mc
  set current_stamps = mc.current_stamps - v_branch.stamps_for_free_cut,
      total_redemptions = mc.total_redemptions + 1,
      updated_at = now()
  where mc.id = v_card.id;

  insert into public.stamp_logs (
    branch_id, member_card_id, customer_id, log_type, stamps_delta, voucher_code, notes
  )
  values (
    v_branch.id, v_card.id, v_customer_id, 'redeem', -v_branch.stamps_for_free_cut, v_voucher_code, 'Member self-redeem free cut voucher'
  );

  return jsonb_build_object(
    'success', true,
    'voucher_code', v_voucher_code,
    'message', 'Voucher siap digunakan. Tunjukkan QR saat di kasir.'
  );
end;
$$;

revoke all on function public.member_claim_voucher(text, text) from public;
grant execute on function public.member_claim_voucher(text, text) to anon, authenticated;

-- 6. Enable Realtime on key operational tables (idempotent)
do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array['branches', 'bookings', 'member_cards', 'transactions', 'catalog_items'] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = v_tbl
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_tbl);
    end if;
  end loop;
end;
$$;
