-- ============================================================================
-- Migration 08: Member PIN Auth (bcrypt) + Session Token Guard + Staff Email Sync
-- Still strictly 8 core tables; secures passwordless member portal without SMS OTP
-- ============================================================================

-- 1. Add pin_hash & session_token on member_cards (never exposed to public/anon)
alter table public.member_cards
  add column if not exists pin_hash text,
  add column if not exists session_token text unique;

-- 2. Add optional display email on profiles for staff/cashier management in Owner UI
alter table public.profiles
  add column if not exists email text;

-- Sync existing auth.users emails into profiles.email
update public.profiles p
set email = u.email
from auth.users u
where p.auth_user_id = u.id
  and p.email is null;

-- Set default dev PIN '123456' on existing sample member cards that do not have a PIN yet
update public.member_cards
set pin_hash = extensions.crypt('123456', extensions.gen_salt('bf'))
where pin_hash is null;

-- Drop older signatures to avoid PostgREST overload ambiguity
drop function if exists public.register_or_get_member(uuid, text, text);
drop function if exists public.get_member_portal_state(text, text);
drop function if exists public.member_cancel_booking(text, text, uuid);
drop function if exists public.member_claim_voucher(text, text);

-- ============================================================================
-- RPC: register_or_get_member (now supports 4-6 digit PIN + session_token)
-- ============================================================================
create or replace function public.register_or_get_member(
  p_branch_id uuid,
  p_full_name text,
  p_phone_wa text,
  p_pin text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub_err jsonb;
  v_phone text;
  v_name text;
  v_pin text;
  v_profile record;
  v_card record;
  v_is_new boolean := false;
  v_session_token text;
begin
  v_sub_err := private.check_branch_subscription(p_branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  v_name := trim(coalesce(p_full_name, ''));
  v_phone := private.normalize_phone_wa(p_phone_wa);
  v_pin := nullif(trim(coalesce(p_pin, '')), '');

  if v_name = '' then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_FULL_NAME',
      'message', 'Nama lengkap wajib diisi.'
    );
  end if;

  if v_phone is null or length(v_phone) < 9 or length(v_phone) > 16 then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_PHONE_WA',
      'message', 'Nomor WhatsApp tidak valid.'
    );
  end if;

  if v_pin is not null and v_pin !~ '^[0-9]{4,6}$' then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_PIN_FORMAT',
      'message', 'PIN harus terdiri dari 4 sampai 6 digit angka.'
    );
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('member:' || p_branch_id::text || ':' || v_phone, 0)
  );

  select p.*
  into v_profile
  from public.profiles p
  where p.branch_id = p_branch_id
    and p.role = 'customer'
    and p.phone_wa = v_phone
  limit 1;

  if not found then
    v_is_new := true;
    insert into public.profiles (auth_user_id, branch_id, role, full_name, phone_wa)
    values (null, p_branch_id, 'customer', v_name, v_phone)
    returning * into v_profile;
  end if;

  select mc.*
  into v_card
  from public.member_cards mc
  where mc.branch_id = p_branch_id
    and mc.customer_id = v_profile.id
  for update;

  v_session_token := encode(extensions.gen_random_bytes(24), 'hex');

  if not found then
    insert into public.member_cards (
      branch_id,
      customer_id,
      pin_hash,
      session_token
    )
    values (
      p_branch_id,
      v_profile.id,
      case when v_pin is not null then extensions.crypt(v_pin, extensions.gen_salt('bf')) else null end,
      v_session_token
    )
    returning * into v_card;
  else
    -- Existing member card: protect against account takeover!
    if v_card.pin_hash is not null then
      if v_pin is null or extensions.crypt(v_pin, v_card.pin_hash) <> v_card.pin_hash then
        return jsonb_build_object(
          'success', false,
          'error_code', 'MEMBER_ALREADY_EXISTS',
          'message', 'Nomor WA ini sudah terdaftar. Silakan pilih Masuk Member dan masukkan PIN Anda.'
        );
      end if;
      update public.member_cards mc
      set session_token = v_session_token,
          updated_at = now()
      where mc.id = v_card.id
      returning * into v_card;
    else
      -- Legacy member card without PIN: allow setting initial PIN now
      update public.member_cards mc
      set pin_hash = case when v_pin is not null then extensions.crypt(v_pin, extensions.gen_salt('bf')) else mc.pin_hash end,
          session_token = v_session_token,
          updated_at = now()
      where mc.id = v_card.id
      returning * into v_card;
    end if;
  end if;

  return jsonb_build_object(
    'success', true,
    'is_new_member', v_is_new,
    'session_token', v_card.session_token,
    'profile', jsonb_build_object(
      'id', v_profile.id,
      'branch_id', v_profile.branch_id,
      'role', v_profile.role,
      'full_name', v_profile.full_name,
      'phone_wa', v_profile.phone_wa
    ),
    'member_card', jsonb_build_object(
      'id', v_card.id,
      'qr_code_token', v_card.qr_code_token,
      'current_stamps', v_card.current_stamps,
      'total_stamps_earned', v_card.total_stamps_earned,
      'total_redemptions', v_card.total_redemptions,
      'no_show_count', v_card.no_show_count,
      'last_stamp_at', v_card.last_stamp_at,
      'last_visit_at', v_card.last_visit_at
    )
  );
end;
$$;

revoke all on function public.register_or_get_member(uuid, text, text, text) from public;
grant execute on function public.register_or_get_member(uuid, text, text, text) to anon, authenticated;

-- ============================================================================
-- RPC: member_login_with_pin (Verify WA + 4-6 digit PIN -> issue session_token)
-- ============================================================================
create or replace function public.member_login_with_pin(
  p_branch_slug text,
  p_phone_wa text,
  p_pin text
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
  v_pin text;
  v_customer record;
  v_card record;
  v_session_token text;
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
  v_pin := trim(coalesce(p_pin, ''));

  if v_pin !~ '^[0-9]{4,6}$' then
    return jsonb_build_object('success', false, 'error_code', 'INVALID_PIN_FORMAT', 'message', 'Masukkan PIN 4 sampai 6 digit angka.');
  end if;

  select p.* into v_customer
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
      'message', 'Nomor WA belum terdaftar. Silakan pilih Daftar member baru.'
    );
  end if;

  select mc.* into v_card
  from public.member_cards mc
  where mc.branch_id = v_branch.id
    and mc.customer_id = v_customer.id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'MEMBER_CARD_NOT_FOUND', 'message', 'Kartu member tidak ditemukan.');
  end if;

  if v_card.pin_hash is null then
    return jsonb_build_object(
      'success', false,
      'error_code', 'PIN_NOT_SET',
      'message', 'Akun ini belum mengatur PIN. Silakan klik Daftar member baru dengan nomor ini untuk membuat PIN.'
    );
  end if;

  if extensions.crypt(v_pin, v_card.pin_hash) <> v_card.pin_hash then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_PIN',
      'message', 'PIN salah. Coba lagi atau minta kasir reset PIN di cabang.'
    );
  end if;

  v_session_token := encode(extensions.gen_random_bytes(24), 'hex');

  update public.member_cards mc
  set session_token = v_session_token,
      updated_at = now()
  where mc.id = v_card.id;

  return jsonb_build_object(
    'success', true,
    'session_token', v_session_token,
    'profile', jsonb_build_object(
      'id', v_customer.id,
      'branch_id', v_customer.branch_id,
      'full_name', v_customer.full_name,
      'phone_wa', v_customer.phone_wa
    ),
    'member_card', jsonb_build_object(
      'id', v_card.id,
      'qr_code_token', v_card.qr_code_token,
      'current_stamps', v_card.current_stamps
    )
  );
end;
$$;

revoke all on function public.member_login_with_pin(text, text, text) from public;
grant execute on function public.member_login_with_pin(text, text, text) to anon, authenticated;

-- ============================================================================
-- RPC: get_member_portal_state (Requires valid session_token when PIN is set)
-- ============================================================================
create or replace function public.get_member_portal_state(
  p_branch_slug text,
  p_phone_wa text,
  p_session_token text default null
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

  select p.* into v_customer
  from public.profiles p
  where p.branch_id = v_branch.id
    and p.role = 'customer'
    and p.phone_wa = v_phone
    and p.is_active = true
  limit 1;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'MEMBER_NOT_FOUND', 'message', 'Nomor WhatsApp belum terdaftar sebagai member di cabang ini.');
  end if;

  select mc.* into v_card
  from public.member_cards mc
  where mc.branch_id = v_branch.id
    and mc.customer_id = v_customer.id;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'MEMBER_CARD_NOT_FOUND', 'message', 'Kartu member tidak ditemukan.');
  end if;

  -- Enforce PIN session_token verification
  if v_card.pin_hash is not null then
    if p_session_token is null or v_card.session_token is distinct from p_session_token then
      return jsonb_build_object(
        'success', false,
        'error_code', 'SESSION_INVALID',
        'message', 'Sesi member tidak valid atau sudah berakhir. Silakan masuk kembali dengan PIN.'
      );
    end if;
  end if;

  select sl.voucher_code into v_voucher_code
  from public.stamp_logs sl
  where sl.member_card_id = v_card.id
    and sl.log_type = 'redeem'
    and sl.voucher_used_at is null
  order by sl.created_at desc
  limit 1;

  select coalesce(
    jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name, 'avatar_url', p.avatar_url) order by p.full_name),
    '[]'::jsonb
  )
  into v_barbers
  from public.profiles p
  where p.branch_id = v_branch.id and p.role = 'barber' and p.is_active = true;

  select coalesce(
    jsonb_agg(
      jsonb_build_object('id', c.id, 'name', c.name, 'price', c.price, 'duration_minutes', c.duration_minutes)
      order by c.name
    ),
    '[]'::jsonb
  )
  into v_services
  from public.catalog_items c
  where c.branch_id = v_branch.id and c.item_type = 'service' and c.is_active = true;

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

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', bk.id,
        'completed_at', coalesce(bk.completed_at, bk.updated_at),
        'barber_name', bp.full_name,
        'service_name', coalesce(ci.name, 'Layanan'),
        'haircut_notes', bk.haircut_notes,
        'stamp_earned', exists (select 1 from public.stamp_logs sl where sl.booking_id = bk.id and sl.log_type = 'earn'),
        'voucher_used', exists (select 1 from public.stamp_logs sl where sl.voucher_used_booking_id = bk.id),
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

revoke all on function public.get_member_portal_state(text, text, text) from public;
grant execute on function public.get_member_portal_state(text, text, text) to anon, authenticated;

-- ============================================================================
-- RPC: member_create_booking (Session-guarded wrapper over create_online_booking)
-- ============================================================================
create or replace function public.member_create_booking(
  p_branch_slug text,
  p_phone_wa text,
  p_session_token text,
  p_barber_id uuid,
  p_service_id uuid,
  p_start_time timestamptz,
  p_notes text default null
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
  v_card record;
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
  where p.branch_id = v_branch_id and p.role = 'customer' and p.phone_wa = v_phone
  limit 1;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'CUSTOMER_NOT_FOUND', 'message', 'Member tidak ditemukan.');
  end if;

  select mc.* into v_card
  from public.member_cards mc
  where mc.branch_id = v_branch_id and mc.customer_id = v_customer_id;

  if v_card.pin_hash is not null and (p_session_token is null or v_card.session_token is distinct from p_session_token) then
    return jsonb_build_object('success', false, 'error_code', 'SESSION_INVALID', 'message', 'Sesi member tidak valid. Silakan masuk kembali dengan PIN.');
  end if;

  return public.create_online_booking(
    v_branch_id,
    p_barber_id,
    v_customer_id,
    p_service_id,
    p_start_time,
    p_notes
  );
end;
$$;

revoke all on function public.member_create_booking(text, text, text, uuid, uuid, timestamptz, text) from public;
grant execute on function public.member_create_booking(text, text, text, uuid, uuid, timestamptz, text) to anon, authenticated;

-- ============================================================================
-- RPC: member_cancel_booking (Requires valid session_token when PIN is set)
-- ============================================================================
create or replace function public.member_cancel_booking(
  p_branch_slug text,
  p_phone_wa text,
  p_booking_id uuid,
  p_session_token text default null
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
  v_card record;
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
  where p.branch_id = v_branch_id and p.role = 'customer' and p.phone_wa = v_phone
  limit 1;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'CUSTOMER_NOT_FOUND', 'message', 'Member tidak ditemukan.');
  end if;

  select mc.* into v_card
  from public.member_cards mc
  where mc.branch_id = v_branch_id and mc.customer_id = v_customer_id;

  if v_card.pin_hash is not null and (p_session_token is null or v_card.session_token is distinct from p_session_token) then
    return jsonb_build_object('success', false, 'error_code', 'SESSION_INVALID', 'message', 'Sesi member tidak valid. Silakan masuk kembali dengan PIN.');
  end if;

  select * into v_booking
  from public.bookings bk
  where bk.id = p_booking_id and bk.branch_id = v_branch_id and bk.customer_id = v_customer_id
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

revoke all on function public.member_cancel_booking(text, text, uuid, text) from public;
grant execute on function public.member_cancel_booking(text, text, uuid, text) to anon, authenticated;

-- ============================================================================
-- RPC: member_claim_voucher (Requires valid session_token when PIN is set)
-- ============================================================================
create or replace function public.member_claim_voucher(
  p_branch_slug text,
  p_phone_wa text,
  p_session_token text default null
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
  where p.branch_id = v_branch.id and p.role = 'customer' and p.phone_wa = v_phone
  limit 1;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'CUSTOMER_NOT_FOUND', 'message', 'Member tidak ditemukan.');
  end if;

  select * into v_card
  from public.member_cards mc
  where mc.branch_id = v_branch.id and mc.customer_id = v_customer_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'MEMBER_CARD_NOT_FOUND', 'message', 'Kartu member tidak ditemukan.');
  end if;

  if v_card.pin_hash is not null and (p_session_token is null or v_card.session_token is distinct from p_session_token) then
    return jsonb_build_object('success', false, 'error_code', 'SESSION_INVALID', 'message', 'Sesi member tidak valid. Silakan masuk kembali dengan PIN.');
  end if;

  if exists (
    select 1 from public.stamp_logs sl
    where sl.member_card_id = v_card.id and sl.log_type = 'redeem' and sl.voucher_used_at is null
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

revoke all on function public.member_claim_voucher(text, text, text) from public;
grant execute on function public.member_claim_voucher(text, text, text) to anon, authenticated;

-- ============================================================================
-- RPC: staff_reset_member_pin (Cashier / Owner 1-click PIN reset at branch)
-- ============================================================================
create or replace function public.staff_reset_member_pin(
  p_member_card_id uuid,
  p_new_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_card record;
  v_sub_err jsonb;
  v_pin text;
begin
  select mc.* into v_card
  from public.member_cards mc
  where mc.id = p_member_card_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'MEMBER_CARD_NOT_FOUND', 'message', 'Kartu member tidak ditemukan.');
  end if;

  if not private.is_branch_staff(v_card.branch_id) then
    return jsonb_build_object('success', false, 'error_code', 'FORBIDDEN', 'message', 'Hanya staf cabang yang dapat mereset PIN member.');
  end if;

  v_sub_err := private.check_branch_subscription(v_card.branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  v_pin := trim(coalesce(p_new_pin, ''));
  if v_pin !~ '^[0-9]{4,6}$' then
    return jsonb_build_object('success', false, 'error_code', 'INVALID_PIN_FORMAT', 'message', 'PIN baru harus 4 sampai 6 digit angka.');
  end if;

  update public.member_cards mc
  set pin_hash = extensions.crypt(v_pin, extensions.gen_salt('bf')),
      session_token = null,
      updated_at = now()
  where mc.id = v_card.id;

  return jsonb_build_object(
    'success', true,
    'member_card_id', v_card.id,
    'message', 'PIN member berhasil direset. Minta pelanggan masuk kembali dengan PIN baru.'
  );
end;
$$;

revoke all on function public.staff_reset_member_pin(uuid, text) from public, anon;
grant execute on function public.staff_reset_member_pin(uuid, text) to authenticated;
