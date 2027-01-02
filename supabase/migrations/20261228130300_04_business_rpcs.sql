-- ============================================================================
-- Migration 04: Business Logic RPCs & Subscription Kill Switch
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Private Helper: Subscription Guard (Addendum C)
-- Returns NULL when active/valid, or standard SUBSCRIPTION_LOCKED JSON payload
-- ----------------------------------------------------------------------------
create or replace function private.check_branch_subscription(p_branch_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_branch record;
begin
  select
    b.id,
    b.is_active,
    b.subscription_status,
    b.subscription_ends_at
  into v_branch
  from public.branches b
  where b.id = p_branch_id;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BRANCH_NOT_FOUND',
      'message', 'Cabang tidak ditemukan.'
    );
  end if;

  if not v_branch.is_active
     or v_branch.subscription_status in ('expired', 'suspended')
     or (v_branch.subscription_ends_at is not null and now() > v_branch.subscription_ends_at) then
    return jsonb_build_object(
      'success', false,
      'error_code', 'SUBSCRIPTION_LOCKED',
      'message', 'Masa langganan cabang berakhir.'
    );
  end if;

  return null;
end;
$$;

revoke all on function private.check_branch_subscription(uuid) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Private Helper: Core Stamp Awarding (used by add_member_stamp & complete_visit)
-- ----------------------------------------------------------------------------
create or replace function private.award_member_stamp_internal(
  p_branch_id uuid,
  p_customer_id uuid,
  p_booking_id uuid,
  p_transaction_id uuid,
  p_verified_by uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch record;
  v_card record;
  v_next_eligible timestamptz;
  v_log_id uuid;
begin
  select
    b.id,
    b.is_pos_enabled,
    b.stamp_cooldown_days,
    b.stamps_for_free_cut
  into v_branch
  from public.branches b
  where b.id = p_branch_id;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BRANCH_NOT_FOUND',
      'message', 'Cabang tidak ditemukan.'
    );
  end if;

  -- When POS is enabled, stamps MUST be linked to a valid transaction_id
  if v_branch.is_pos_enabled and p_transaction_id is null then
    return jsonb_build_object(
      'success', false,
      'error_code', 'TRANSACTION_REQUIRED_FOR_STAMP',
      'message', 'POS aktif: penambahan stamp wajib terhubung ke transaction_id.'
    );
  end if;

  -- Lock member card row to prevent race-condition double stamps
  select *
  into v_card
  from public.member_cards mc
  where mc.branch_id = p_branch_id
    and mc.customer_id = p_customer_id
  for update;

  if not found then
    -- Auto-provision member card if customer profile exists in this branch
    if exists (
      select 1 from public.profiles p
      where p.id = p_customer_id
        and p.branch_id = p_branch_id
        and p.role = 'customer'
    ) then
      insert into public.member_cards (branch_id, customer_id)
      values (p_branch_id, p_customer_id)
      returning * into v_card;
    else
      return jsonb_build_object(
        'success', false,
        'error_code', 'MEMBER_CARD_NOT_FOUND',
        'message', 'Kartu member pelanggan tidak ditemukan di cabang ini.'
      );
    end if;
  end if;

  -- Anti-duplicate check per booking / transaction
  if p_booking_id is not null and exists (
    select 1 from public.stamp_logs sl
    where sl.booking_id = p_booking_id and sl.log_type = 'earn'
  ) then
    return jsonb_build_object(
      'success', false,
      'error_code', 'STAMP_ALREADY_AWARDED',
      'message', 'Booking ini sudah pernah mendapatkan stamp.'
    );
  end if;

  if p_transaction_id is not null and exists (
    select 1 from public.stamp_logs sl
    where sl.transaction_id = p_transaction_id and sl.log_type = 'earn'
  ) then
    return jsonb_build_object(
      'success', false,
      'error_code', 'STAMP_ALREADY_AWARDED',
      'message', 'Transaksi ini sudah pernah mendapatkan stamp.'
    );
  end if;

  -- Anti-fraud cooldown check: reject if now() - last_stamp_at < stamp_cooldown_days
  if v_card.last_stamp_at is not null
     and (now() - v_card.last_stamp_at) < make_interval(days => v_branch.stamp_cooldown_days) then
    v_next_eligible := v_card.last_stamp_at + make_interval(days => v_branch.stamp_cooldown_days);
    return jsonb_build_object(
      'success', false,
      'error_code', 'STAMP_COOLDOWN_ACTIVE',
      'message', format('Penambahan stamp ditolak: cooldown %s hari belum berakhir.', v_branch.stamp_cooldown_days),
      'last_stamp_at', v_card.last_stamp_at,
      'next_eligible_at', v_next_eligible,
      'cooldown_days', v_branch.stamp_cooldown_days
    );
  end if;

  -- Insert stamp earn log
  insert into public.stamp_logs (
    branch_id,
    member_card_id,
    customer_id,
    booking_id,
    transaction_id,
    log_type,
    stamps_delta,
    verified_by,
    notes
  )
  values (
    p_branch_id,
    v_card.id,
    p_customer_id,
    p_booking_id,
    p_transaction_id,
    'earn',
    1,
    p_verified_by,
    case
      when p_transaction_id is not null then 'Stamp earned via POS transaction'
      else 'Stamp earned via booking completion'
    end
  )
  returning id into v_log_id;

  -- Update member card counters
  update public.member_cards mc
  set current_stamps = mc.current_stamps + 1,
      total_stamps_earned = mc.total_stamps_earned + 1,
      last_stamp_at = now(),
      last_visit_at = greatest(coalesce(mc.last_visit_at, now()), now()),
      updated_at = now()
  where mc.id = v_card.id
  returning * into v_card;

  return jsonb_build_object(
    'success', true,
    'stamp_log_id', v_log_id,
    'member_card_id', v_card.id,
    'current_stamps', v_card.current_stamps,
    'stamps_for_free_cut', v_branch.stamps_for_free_cut,
    'eligible_for_free_cut', (v_card.current_stamps >= v_branch.stamps_for_free_cut),
    'last_stamp_at', v_card.last_stamp_at
  );
end;
$$;

revoke all on function private.award_member_stamp_internal(uuid, uuid, uuid, uuid, uuid)
  from public, anon, authenticated;

-- ============================================================================
-- RPC 1: admin_set_subscription (Addendum C — Super Admin Kill Switch)
-- ============================================================================
create or replace function public.admin_set_subscription(
  p_branch_id uuid,
  p_status text,
  p_ends_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller_role text;
  v_branch record;
begin
  v_caller_role := private.current_user_role();

  if v_caller_role is distinct from 'super_admin' then
    return jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN',
      'message', 'Hanya super_admin yang dapat mengubah status langganan cabang.'
    );
  end if;

  if p_status not in ('trial', 'active', 'expired', 'suspended') then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_SUBSCRIPTION_STATUS',
      'message', 'Status langganan harus salah satu dari: trial, active, expired, suspended.'
    );
  end if;

  update public.branches b
  set subscription_status = p_status,
      subscription_ends_at = p_ends_at,
      updated_at = now()
  where b.id = p_branch_id
  returning
    b.id,
    b.name,
    b.subscription_status,
    b.subscription_ends_at,
    b.updated_at
  into v_branch;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BRANCH_NOT_FOUND',
      'message', 'Cabang tidak ditemukan.'
    );
  end if;

  return jsonb_build_object(
    'success', true,
    'branch', jsonb_build_object(
      'id', v_branch.id,
      'name', v_branch.name,
      'subscription_status', v_branch.subscription_status,
      'subscription_ends_at', v_branch.subscription_ends_at,
      'updated_at', v_branch.updated_at
    )
  );
end;
$$;

revoke all on function public.admin_set_subscription(uuid, text, timestamptz) from public, anon;
grant execute on function public.admin_set_subscription(uuid, text, timestamptz) to authenticated;

-- ============================================================================
-- RPC 2: get_branch_detail (Addendum D — Real-Time Location, Barbers & Services)
-- ============================================================================
create or replace function public.get_branch_detail(
  p_branch_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_branch record;
  v_is_locked boolean;
  v_barbers jsonb;
  v_services jsonb;
begin
  select *
  into v_branch
  from public.branches b
  where b.id = p_branch_id;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BRANCH_NOT_FOUND',
      'message', 'Cabang tidak ditemukan.'
    );
  end if;

  v_is_locked := (
    not v_branch.is_active
    or v_branch.subscription_status in ('expired', 'suspended')
    or (v_branch.subscription_ends_at is not null and now() > v_branch.subscription_ends_at)
  );

  -- Safe public barber list (never exposes phone_wa or commission_rate)
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'full_name', p.full_name,
        'avatar_url', p.avatar_url
      )
      order by p.full_name
    ),
    '[]'::jsonb
  )
  into v_barbers
  from public.profiles p
  where p.branch_id = p_branch_id
    and p.role = 'barber'
    and p.is_active = true;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', c.id,
        'name', c.name,
        'description', c.description,
        'item_type', c.item_type,
        'price', c.price,
        'duration_minutes', c.duration_minutes
      )
      order by c.name
    ),
    '[]'::jsonb
  )
  into v_services
  from public.catalog_items c
  where c.branch_id = p_branch_id
    and c.item_type = 'service'
    and c.is_active = true;

  return jsonb_build_object(
    'success', true,
    'branch', jsonb_build_object(
      'id', v_branch.id,
      'name', v_branch.name,
      'slug', v_branch.slug,
      'address', v_branch.address,
      'phone_wa', v_branch.phone_wa,
      'timezone', v_branch.timezone,
      'open_time', to_char(v_branch.open_time, 'HH24:MI'),
      'close_time', to_char(v_branch.close_time, 'HH24:MI'),
      'slot_interval_minutes', v_branch.slot_interval_minutes,
      'buffer_minutes', v_branch.buffer_minutes,
      'stamps_for_free_cut', v_branch.stamps_for_free_cut,
      'is_pos_enabled', v_branch.is_pos_enabled,
      'subscription_status', v_branch.subscription_status,
      'subscription_ends_at', v_branch.subscription_ends_at,
      'is_subscription_locked', v_is_locked,
      'latitude', v_branch.latitude,
      'longitude', v_branch.longitude,
      'google_maps_url', case
        when v_branch.latitude is not null and v_branch.longitude is not null then
          'https://www.google.com/maps/dir/?api=1&destination='
          || v_branch.latitude::text || ',' || v_branch.longitude::text
        else null
      end
    ),
    'barbers', v_barbers,
    'services', v_services
  );
end;
$$;

revoke all on function public.get_branch_detail(uuid) from public;
grant execute on function public.get_branch_detail(uuid) to anon, authenticated;

-- ============================================================================
-- RPC 3: register_or_get_member (Addendum B — Passwordless Customer + QR Card)
-- ============================================================================
create or replace function public.register_or_get_member(
  p_branch_id uuid,
  p_full_name text,
  p_phone_wa text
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
  v_profile record;
  v_card record;
  v_is_new boolean := false;
begin
  v_sub_err := private.check_branch_subscription(p_branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  v_name := trim(coalesce(p_full_name, ''));
  v_phone := private.normalize_phone_wa(p_phone_wa);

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

  -- Prevent concurrent duplicate registration for the same branch + phone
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

    insert into public.profiles (
      auth_user_id,
      branch_id,
      role,
      full_name,
      phone_wa
    )
    values (
      null,
      p_branch_id,
      'customer',
      v_name,
      v_phone
    )
    returning * into v_profile;
  end if;

  -- Fetch or auto-create member_card with unique qr_code_token
  select mc.*
  into v_card
  from public.member_cards mc
  where mc.branch_id = p_branch_id
    and mc.customer_id = v_profile.id;

  if not found then
    insert into public.member_cards (branch_id, customer_id)
    values (p_branch_id, v_profile.id)
    returning * into v_card;
  end if;

  return jsonb_build_object(
    'success', true,
    'is_new_member', v_is_new,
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

revoke all on function public.register_or_get_member(uuid, text, text) from public;
grant execute on function public.register_or_get_member(uuid, text, text) to anon, authenticated;

-- ============================================================================
-- RPC 4: get_available_slots (Buffer Time + Online & Walk-in Conflict Guard)
-- ============================================================================
create or replace function public.get_available_slots(
  branch_id uuid,
  barber_id uuid,
  target_date date,
  service_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_branch_id alias for branch_id;
  v_barber_id alias for barber_id;
  v_target_date alias for target_date;
  v_service_id alias for service_id;
  v_sub_err jsonb;
  v_branch record;
  v_barber record;
  v_service_duration integer;
  v_day_start timestamptz;
  v_day_end timestamptz;
  v_cursor timestamptz;
  v_slot_end timestamptz;
  v_slot_blocked_until timestamptz;
  v_is_conflict boolean;
  v_slots jsonb := '[]'::jsonb;
  v_occupied jsonb;
begin
  v_sub_err := private.check_branch_subscription(v_branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  select *
  into v_branch
  from public.branches b
  where b.id = v_branch_id;

  select p.id, p.full_name
  into v_barber
  from public.profiles p
  where p.id = v_barber_id
    and p.branch_id = v_branch_id
    and p.role = 'barber'
    and p.is_active = true;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BARBER_NOT_FOUND',
      'message', 'Kapster tidak ditemukan atau tidak aktif di cabang ini.'
    );
  end if;

  if v_service_id is not null then
    select c.duration_minutes
    into v_service_duration
    from public.catalog_items c
    where c.id = v_service_id
      and c.branch_id = v_branch_id
      and c.item_type = 'service'
      and c.is_active = true;

    if not found then
      return jsonb_build_object(
        'success', false,
        'error_code', 'SERVICE_NOT_FOUND',
        'message', 'Layanan tidak ditemukan di cabang ini.'
      );
    end if;
  else
    v_service_duration := v_branch.slot_interval_minutes;
  end if;

  -- Build local business hours in branch timezone
  v_day_start := ((v_target_date + v_branch.open_time) at time zone v_branch.timezone);
  v_day_end   := ((v_target_date + v_branch.close_time) at time zone v_branch.timezone);

  v_cursor := v_day_start;

  while (v_cursor + make_interval(mins => v_service_duration)) <= v_day_end loop
    v_slot_end := v_cursor + make_interval(mins => v_service_duration);
    v_slot_blocked_until := v_slot_end + make_interval(mins => v_branch.buffer_minutes);

    -- Skip past slots
    if v_cursor >= now() then
      select exists (
        select 1
        from public.bookings bk
        where bk.barber_id = v_barber_id
          and bk.status in ('pending', 'confirmed', 'in_progress')
          and bk.start_time < v_slot_blocked_until
          and bk.blocked_until > v_cursor
      )
      into v_is_conflict;

      if not v_is_conflict then
        v_slots := v_slots || jsonb_build_array(
          jsonb_build_object(
            'start_time', v_cursor,
            'end_time', v_slot_end,
            'blocked_until', v_slot_blocked_until,
            'label', to_char(v_cursor at time zone v_branch.timezone, 'HH24:MI')
          )
        );
      end if;
    end if;

    v_cursor := v_cursor + make_interval(mins => v_branch.slot_interval_minutes);
  end loop;

  -- Also return occupied intervals (online + walk_in) without leaking customer PII
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'start_time', bk.start_time,
        'end_time', bk.end_time,
        'blocked_until', bk.blocked_until,
        'booking_type', bk.booking_type,
        'status', bk.status
      )
      order by bk.start_time
    ),
    '[]'::jsonb
  )
  into v_occupied
  from public.bookings bk
  where bk.barber_id = v_barber_id
    and bk.status in ('pending', 'confirmed', 'in_progress')
    and bk.start_time < v_day_end
    and bk.blocked_until > v_day_start;

  return jsonb_build_object(
    'success', true,
    'branch_id', v_branch_id,
    'barber_id', v_barber_id,
    'barber_name', v_barber.full_name,
    'target_date', v_target_date,
    'timezone', v_branch.timezone,
    'service_duration_minutes', v_service_duration,
    'buffer_minutes', v_branch.buffer_minutes,
    'available_slots', v_slots,
    'occupied_slots', v_occupied
  );
end;
$$;

revoke all on function public.get_available_slots(uuid, uuid, date, uuid) from public;
grant execute on function public.get_available_slots(uuid, uuid, date, uuid) to anon, authenticated;

-- ============================================================================
-- RPC 5: create_online_booking (Customer Online Booking with Buffer Guard)
-- ============================================================================
create or replace function public.create_online_booking(
  p_branch_id uuid,
  p_barber_id uuid,
  p_customer_id uuid,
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
  v_sub_err jsonb;
  v_branch record;
  v_service record;
  v_customer record;
  v_end_time timestamptz;
  v_blocked_until timestamptz;
  v_local_start time;
  v_local_end time;
  v_conflict record;
  v_booking record;
begin
  v_sub_err := private.check_branch_subscription(p_branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  if p_start_time < now() - interval '1 minute' then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_START_TIME',
      'message', 'Waktu booking tidak boleh di masa lalu.'
    );
  end if;

  select * into v_branch from public.branches b where b.id = p_branch_id;

  if not exists (
    select 1 from public.profiles p
    where p.id = p_barber_id
      and p.branch_id = p_branch_id
      and p.role = 'barber'
      and p.is_active = true
  ) then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BARBER_NOT_FOUND',
      'message', 'Kapster tidak valid atau tidak aktif.'
    );
  end if;

  select * into v_customer
  from public.profiles p
  where p.id = p_customer_id
    and p.branch_id = p_branch_id
    and p.role = 'customer'
    and p.is_active = true;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'CUSTOMER_NOT_FOUND',
      'message', 'Data member pelanggan tidak ditemukan.'
    );
  end if;

  select * into v_service
  from public.catalog_items c
  where c.id = p_service_id
    and c.branch_id = p_branch_id
    and c.item_type = 'service'
    and c.is_active = true;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'SERVICE_NOT_FOUND',
      'message', 'Layanan tidak ditemukan.'
    );
  end if;

  v_end_time := p_start_time + make_interval(mins => v_service.duration_minutes);
  v_blocked_until := v_end_time + make_interval(mins => v_branch.buffer_minutes);

  v_local_start := (p_start_time at time zone v_branch.timezone)::time;
  v_local_end   := (v_end_time at time zone v_branch.timezone)::time;

  if v_local_start < v_branch.open_time or v_local_end > v_branch.close_time then
    return jsonb_build_object(
      'success', false,
      'error_code', 'OUTSIDE_OPERATING_HOURS',
      'message', 'Slot berada di luar jam operasional cabang.'
    );
  end if;

  -- Serialize concurrent bookings for this barber
  perform pg_advisory_xact_lock(
    hashtextextended(p_barber_id::text || ':' || to_char(p_start_time at time zone 'UTC', 'YYYY-MM-DD'), 0)
  );

  select bk.id, bk.booking_type, bk.start_time, bk.blocked_until
  into v_conflict
  from public.bookings bk
  where bk.barber_id = p_barber_id
    and bk.status in ('pending', 'confirmed', 'in_progress')
    and bk.start_time < v_blocked_until
    and bk.blocked_until > p_start_time
  limit 1;

  if found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'SLOT_CONFLICT',
      'message', 'Slot sudah terisi atau bentrok dengan jeda buffer time.',
      'conflict', jsonb_build_object(
        'booking_type', v_conflict.booking_type,
        'start_time', v_conflict.start_time,
        'blocked_until', v_conflict.blocked_until
      )
    );
  end if;

  insert into public.bookings (
    branch_id,
    barber_id,
    customer_id,
    service_id,
    booking_type,
    status,
    start_time,
    end_time,
    blocked_until,
    haircut_notes,
    customer_name_snapshot,
    customer_phone_snapshot,
    created_by
  )
  values (
    p_branch_id,
    p_barber_id,
    p_customer_id,
    p_service_id,
    'online',
    'confirmed',
    p_start_time,
    v_end_time,
    v_blocked_until,
    p_notes,
    v_customer.full_name,
    v_customer.phone_wa,
    coalesce(private.current_profile_id(), p_customer_id)
  )
  returning * into v_booking;

  return jsonb_build_object(
    'success', true,
    'booking', jsonb_build_object(
      'id', v_booking.id,
      'branch_id', v_booking.branch_id,
      'barber_id', v_booking.barber_id,
      'customer_id', v_booking.customer_id,
      'service_id', v_booking.service_id,
      'booking_type', v_booking.booking_type,
      'status', v_booking.status,
      'start_time', v_booking.start_time,
      'end_time', v_booking.end_time,
      'blocked_until', v_booking.blocked_until
    )
  );
end;
$$;

revoke all on function public.create_online_booking(uuid, uuid, uuid, uuid, timestamptz, text) from public;
grant execute on function public.create_online_booking(uuid, uuid, uuid, uuid, timestamptz, text) to anon, authenticated;

-- ============================================================================
-- RPC 6: lock_walk_in (1-Click Cashier Walk-in Chair Lock)
-- ============================================================================
create or replace function public.lock_walk_in(
  p_branch_id uuid,
  p_barber_id uuid,
  p_service_id uuid default null,
  p_customer_id uuid default null,
  p_customer_name text default 'Walk-in Guest',
  p_customer_phone text default null,
  p_start_time timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub_err jsonb;
  v_caller_id uuid;
  v_branch record;
  v_duration integer;
  v_start timestamptz;
  v_end timestamptz;
  v_blocked_until timestamptz;
  v_customer_name text;
  v_customer_phone text;
  v_conflict record;
  v_booking record;
begin
  -- Verify authenticated branch staff
  if not private.is_branch_staff(p_branch_id) then
    return jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN',
      'message', 'Hanya staf cabang (owner/kasir/kapster) yang dapat mengunci kursi walk-in.'
    );
  end if;

  v_sub_err := private.check_branch_subscription(p_branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  v_caller_id := private.current_profile_id();
  select * into v_branch from public.branches b where b.id = p_branch_id;

  if not exists (
    select 1 from public.profiles p
    where p.id = p_barber_id
      and p.branch_id = p_branch_id
      and p.role = 'barber'
      and p.is_active = true
  ) then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BARBER_NOT_FOUND',
      'message', 'Kapster tidak ditemukan atau tidak aktif di cabang ini.'
    );
  end if;

  if p_service_id is not null then
    select c.duration_minutes
    into v_duration
    from public.catalog_items c
    where c.id = p_service_id
      and c.branch_id = p_branch_id
      and c.item_type = 'service'
      and c.is_active = true;

    if not found then
      return jsonb_build_object(
        'success', false,
        'error_code', 'SERVICE_NOT_FOUND',
        'message', 'Layanan tidak ditemukan.'
      );
    end if;
  else
    v_duration := v_branch.slot_interval_minutes;
  end if;

  if p_customer_id is not null then
    select p.full_name, p.phone_wa
    into v_customer_name, v_customer_phone
    from public.profiles p
    where p.id = p_customer_id
      and p.branch_id = p_branch_id
      and p.role = 'customer';

    if not found then
      return jsonb_build_object(
        'success', false,
        'error_code', 'CUSTOMER_NOT_FOUND',
        'message', 'Pelanggan tidak ditemukan di cabang ini.'
      );
    end if;
  else
    v_customer_name := coalesce(nullif(trim(p_customer_name), ''), 'Walk-in Guest');
    v_customer_phone := private.normalize_phone_wa(p_customer_phone);
  end if;

  v_start := coalesce(p_start_time, now());
  v_end := v_start + make_interval(mins => v_duration);
  v_blocked_until := v_end + make_interval(mins => v_branch.buffer_minutes);

  perform pg_advisory_xact_lock(
    hashtextextended(p_barber_id::text || ':' || to_char(v_start at time zone 'UTC', 'YYYY-MM-DD'), 0)
  );

  select bk.id, bk.booking_type, bk.status, bk.start_time, bk.end_time, bk.blocked_until
  into v_conflict
  from public.bookings bk
  where bk.barber_id = p_barber_id
    and bk.status in ('pending', 'confirmed', 'in_progress')
    and bk.start_time < v_blocked_until
    and bk.blocked_until > v_start
  limit 1;

  if found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'SLOT_CONFLICT',
      'message', 'Kursi kapster sedang terpakai atau terlalu dekat dengan jadwal booking berikutnya.',
      'conflict', jsonb_build_object(
        'booking_id', v_conflict.id,
        'booking_type', v_conflict.booking_type,
        'status', v_conflict.status,
        'start_time', v_conflict.start_time,
        'end_time', v_conflict.end_time,
        'blocked_until', v_conflict.blocked_until
      )
    );
  end if;

  insert into public.bookings (
    branch_id,
    barber_id,
    customer_id,
    service_id,
    booking_type,
    status,
    start_time,
    end_time,
    blocked_until,
    customer_name_snapshot,
    customer_phone_snapshot,
    created_by
  )
  values (
    p_branch_id,
    p_barber_id,
    p_customer_id,
    p_service_id,
    'walk_in',
    'in_progress',
    v_start,
    v_end,
    v_blocked_until,
    v_customer_name,
    v_customer_phone,
    v_caller_id
  )
  returning * into v_booking;

  return jsonb_build_object(
    'success', true,
    'booking', jsonb_build_object(
      'id', v_booking.id,
      'branch_id', v_booking.branch_id,
      'barber_id', v_booking.barber_id,
      'customer_id', v_booking.customer_id,
      'service_id', v_booking.service_id,
      'booking_type', v_booking.booking_type,
      'status', v_booking.status,
      'start_time', v_booking.start_time,
      'end_time', v_booking.end_time,
      'blocked_until', v_booking.blocked_until,
      'customer_name_snapshot', v_booking.customer_name_snapshot
    )
  );
end;
$$;

revoke all on function public.lock_walk_in(uuid, uuid, uuid, uuid, text, text, timestamptz) from public, anon;
grant execute on function public.lock_walk_in(uuid, uuid, uuid, uuid, text, text, timestamptz) to authenticated;

-- ============================================================================
-- RPC 7: complete_visit (Modular POS ON/OFF + Barber Commission + Auto Stamp)
-- ============================================================================
create or replace function public.complete_visit(
  p_booking_id uuid,
  p_haircut_notes text default null,
  p_payment_method text default null,
  p_items jsonb default '[]'::jsonb,
  p_discount_amount numeric default 0,
  p_voucher_code text default null,
  p_award_stamp boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking record;
  v_branch record;
  v_barber record;
  v_caller_id uuid;
  v_sub_err jsonb;
  v_tx_id uuid := null;
  v_item jsonb;
  v_catalog record;
  v_qty integer;
  v_line_total numeric(12, 2);
  v_item_commission numeric(12, 2);
  v_subtotal numeric(12, 2) := 0;
  v_discount numeric(12, 2) := greatest(coalesce(p_discount_amount, 0), 0);
  v_total numeric(12, 2) := 0;
  v_total_commission numeric(12, 2) := 0;
  v_voucher_log record;
  v_stamp_result jsonb := null;
begin
  select * into v_booking
  from public.bookings bk
  where bk.id = p_booking_id
  for update;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BOOKING_NOT_FOUND',
      'message', 'Booking tidak ditemukan.'
    );
  end if;

  if not private.is_branch_staff(v_booking.branch_id) then
    return jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN',
      'message', 'Hanya staf cabang yang dapat menyelesaikan kunjungan.'
    );
  end if;

  v_sub_err := private.check_branch_subscription(v_booking.branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  if v_booking.status in ('completed', 'cancelled', 'no_show') then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_BOOKING_STATUS',
      'message', format('Booking sudah berstatus %s dan tidak dapat diselesaikan lagi.', v_booking.status)
    );
  end if;

  v_caller_id := private.current_profile_id();
  select * into v_branch from public.branches b where b.id = v_booking.branch_id;
  select * into v_barber from public.profiles p where p.id = v_booking.barber_id;

  -- Optional free-cut voucher validation (if provided)
  if p_voucher_code is not null and trim(p_voucher_code) <> '' then
    select sl.*
    into v_voucher_log
    from public.stamp_logs sl
    where sl.voucher_code = upper(trim(p_voucher_code))
      and sl.branch_id = v_booking.branch_id
      and sl.log_type = 'redeem'
      and sl.voucher_used_at is null
    for update;

    if not found then
      return jsonb_build_object(
        'success', false,
        'error_code', 'INVALID_OR_USED_VOUCHER',
        'message', 'Kode voucher tidak valid atau sudah pernah digunakan.'
      );
    end if;
  end if;

  -- ==========================================================================
  -- BRANCH A: POS ENABLED (branches.is_pos_enabled = true)
  -- Requires transaction + transaction_items + automatic barber_commission
  -- ==========================================================================
  if v_branch.is_pos_enabled then
    if p_payment_method is null
       or p_payment_method not in ('cash', 'qris', 'transfer', 'debit', 'voucher') then
      return jsonb_build_object(
        'success', false,
        'error_code', 'POS_PAYMENT_METHOD_REQUIRED',
        'message', 'POS aktif: wajib menyertakan payment_method (cash, qris, transfer, debit, voucher).'
      );
    end if;

    if p_items is null
       or jsonb_typeof(p_items) <> 'array'
       or jsonb_array_length(p_items) = 0 then
      return jsonb_build_object(
        'success', false,
        'error_code', 'POS_ITEMS_REQUIRED',
        'message', 'POS aktif: wajib menyertakan minimal 1 item layanan atau produk di p_items.'
      );
    end if;

    -- Pre-validate all items before creating transaction header
    for v_item in select * from jsonb_array_elements(p_items) loop
      v_qty := coalesce((v_item ->> 'quantity')::integer, 1);
      if v_qty <= 0 then
        return jsonb_build_object(
          'success', false,
          'error_code', 'INVALID_ITEM_QUANTITY',
          'message', 'Quantity item harus lebih besar dari 0.'
        );
      end if;

      if nullif(trim(coalesce(v_item ->> 'catalog_item_id', '')), '') is null then
        return jsonb_build_object(
          'success', false,
          'error_code', 'CATALOG_ITEM_NOT_FOUND',
          'message', 'Setiap item wajib menyertakan catalog_item_id yang valid.'
        );
      end if;

      if not exists (
        select 1
        from public.catalog_items c
        where c.id = (v_item ->> 'catalog_item_id')::uuid
          and c.branch_id = v_booking.branch_id
          and c.is_active = true
      ) then
        return jsonb_build_object(
          'success', false,
          'error_code', 'CATALOG_ITEM_NOT_FOUND',
          'message', format('Item katalog %s tidak ditemukan atau tidak aktif di cabang ini.', v_item ->> 'catalog_item_id')
        );
      end if;
    end loop;

    -- Create transaction header first (totals updated after inserting items)
    insert into public.transactions (
      branch_id,
      booking_id,
      barber_id,
      customer_id,
      cashier_id,
      payment_method,
      payment_status,
      voucher_code,
      notes,
      paid_at
    )
    values (
      v_booking.branch_id,
      v_booking.id,
      v_booking.barber_id,
      v_booking.customer_id,
      v_caller_id,
      p_payment_method,
      'paid',
      case when p_voucher_code is not null then upper(trim(p_voucher_code)) else null end,
      p_haircut_notes,
      now()
    )
    returning id into v_tx_id;

    -- Process each item (authoritative pricing from catalog_items)
    for v_item in select * from jsonb_array_elements(p_items) loop
      v_qty := coalesce((v_item ->> 'quantity')::integer, 1);
      if v_qty <= 0 then
        raise exception 'INVALID_ITEM_QUANTITY: quantity harus lebih besar dari 0.';
      end if;

      select c.*
      into v_catalog
      from public.catalog_items c
      where c.id = (v_item ->> 'catalog_item_id')::uuid
        and c.branch_id = v_booking.branch_id
        and c.is_active = true;

      if not found then
        raise exception 'CATALOG_ITEM_NOT_FOUND: Item katalog % tidak ditemukan di cabang ini.',
          coalesce(v_item ->> 'catalog_item_id', 'null');
      end if;

      v_line_total := round(v_catalog.price * v_qty, 2);

      if v_catalog.commission_eligible then
        v_item_commission := round(v_line_total * (coalesce(v_barber.commission_rate, 0) / 100.0), 2);
      else
        v_item_commission := 0;
      end if;

      insert into public.transaction_items (
        transaction_id,
        branch_id,
        catalog_item_id,
        item_name,
        item_type,
        quantity,
        unit_price,
        line_total,
        commission_rate_snapshot,
        commission_amount
      )
      values (
        v_tx_id,
        v_booking.branch_id,
        v_catalog.id,
        v_catalog.name,
        v_catalog.item_type,
        v_qty,
        v_catalog.price,
        v_line_total,
        case when v_catalog.commission_eligible then coalesce(v_barber.commission_rate, 0) else 0 end,
        v_item_commission
      );

      v_subtotal := v_subtotal + v_line_total;
      v_total_commission := v_total_commission + v_item_commission;
    end loop;

    v_total := greatest(v_subtotal - v_discount, 0);

    update public.transactions t
    set subtotal = v_subtotal,
        discount_amount = v_discount,
        total_amount = v_total,
        barber_commission = v_total_commission,
        updated_at = now()
    where t.id = v_tx_id;
  end if;

  -- Mark voucher as used if applied
  if v_voucher_log.id is not null then
    update public.stamp_logs sl
    set voucher_used_at = now(),
        voucher_used_booking_id = v_booking.id
    where sl.id = v_voucher_log.id;
  end if;

  -- Mark booking completed & save haircut_notes
  update public.bookings bk
  set status = 'completed',
      haircut_notes = coalesce(p_haircut_notes, bk.haircut_notes),
      completed_at = now(),
      updated_at = now()
  where bk.id = v_booking.id;

  -- Update member last_visit_at & award +1 stamp (if customer linked & requested)
  if v_booking.customer_id is not null then
    update public.member_cards mc
    set last_visit_at = now(),
        updated_at = now()
    where mc.branch_id = v_booking.branch_id
      and mc.customer_id = v_booking.customer_id;

    if coalesce(p_award_stamp, true) then
      v_stamp_result := private.award_member_stamp_internal(
        v_booking.branch_id,
        v_booking.customer_id,
        v_booking.id,
        v_tx_id,
        v_caller_id
      );
    end if;
  end if;

  return jsonb_build_object(
    'success', true,
    'pos_enabled', v_branch.is_pos_enabled,
    'booking_id', v_booking.id,
    'status', 'completed',
    'haircut_notes', p_haircut_notes,
    'completed_at', now(),
    'transaction', case
      when v_tx_id is not null then jsonb_build_object(
        'id', v_tx_id,
        'payment_method', p_payment_method,
        'subtotal', v_subtotal,
        'discount_amount', v_discount,
        'total_amount', v_total,
        'barber_commission_rate', coalesce(v_barber.commission_rate, 0),
        'barber_commission', v_total_commission
      )
      else null
    end,
    'stamp_result', v_stamp_result
  );
end;
$$;

revoke all on function public.complete_visit(uuid, text, text, jsonb, numeric, text, boolean) from public, anon;
grant execute on function public.complete_visit(uuid, text, text, jsonb, numeric, text, boolean) to authenticated;

-- ============================================================================
-- RPC 8: add_member_stamp (Standalone Anti-Fraud Stamp RPC with Cooldown Guard)
-- ============================================================================
create or replace function public.add_member_stamp(
  customer_id uuid,
  booking_id uuid default null,
  transaction_id uuid default null,
  verified_by uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer_id alias for customer_id;
  v_booking_id alias for booking_id;
  v_transaction_id alias for transaction_id;
  v_verified_by alias for verified_by;
  v_branch_id uuid;
  v_caller_id uuid;
  v_sub_err jsonb;
begin
  select p.branch_id
  into v_branch_id
  from public.profiles p
  where p.id = v_customer_id
    and p.role = 'customer';

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'CUSTOMER_NOT_FOUND',
      'message', 'Pelanggan tidak ditemukan.'
    );
  end if;

  if not private.is_branch_staff(v_branch_id) then
    return jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN',
      'message', 'Hanya staf cabang yang dapat memberikan stamp.'
    );
  end if;

  v_sub_err := private.check_branch_subscription(v_branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  v_caller_id := coalesce(private.current_profile_id(), v_verified_by);

  return private.award_member_stamp_internal(
    v_branch_id,
    v_customer_id,
    v_booking_id,
    v_transaction_id,
    v_caller_id
  );
end;
$$;

revoke all on function public.add_member_stamp(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.add_member_stamp(uuid, uuid, uuid, uuid) to authenticated;

-- ============================================================================
-- RPC 9: redeem_free_cut (Deduct 10 Stamps & Generate Single-Use Voucher Code)
-- ============================================================================
create or replace function public.redeem_free_cut(
  member_card_id uuid,
  verified_by uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member_card_id alias for member_card_id;
  v_verified_by alias for verified_by;
  v_card record;
  v_branch record;
  v_sub_err jsonb;
  v_caller_id uuid;
  v_voucher_code text;
  v_log_id uuid;
begin
  -- Lock member card to prevent race-condition double redemption
  select *
  into v_card
  from public.member_cards mc
  where mc.id = v_member_card_id
  for update;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'MEMBER_CARD_NOT_FOUND',
      'message', 'Kartu member tidak ditemukan.'
    );
  end if;

  if not private.is_branch_staff(v_card.branch_id) then
    return jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN',
      'message', 'Hanya staf cabang yang dapat menukar voucher free cut.'
    );
  end if;

  v_sub_err := private.check_branch_subscription(v_card.branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  select * into v_branch from public.branches b where b.id = v_card.branch_id;

  if v_card.current_stamps < v_branch.stamps_for_free_cut then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INSUFFICIENT_STAMPS',
      'message', format(
        'Stamp belum mencukupi (%s/%s).',
        v_card.current_stamps,
        v_branch.stamps_for_free_cut
      ),
      'current_stamps', v_card.current_stamps,
      'required_stamps', v_branch.stamps_for_free_cut
    );
  end if;

  v_caller_id := coalesce(private.current_profile_id(), v_verified_by);

  -- Generate guaranteed-unique single-use voucher code
  loop
    v_voucher_code := 'FREE-' || upper(encode(extensions.gen_random_bytes(4), 'hex'));
    exit when not exists (
      select 1 from public.stamp_logs sl where sl.voucher_code = v_voucher_code
    );
  end loop;

  update public.member_cards mc
  set current_stamps = mc.current_stamps - v_branch.stamps_for_free_cut,
      total_redemptions = mc.total_redemptions + 1,
      updated_at = now()
  where mc.id = v_card.id
  returning * into v_card;

  insert into public.stamp_logs (
    branch_id,
    member_card_id,
    customer_id,
    log_type,
    stamps_delta,
    voucher_code,
    verified_by,
    notes
  )
  values (
    v_card.branch_id,
    v_card.id,
    v_card.customer_id,
    'redeem',
    -v_branch.stamps_for_free_cut,
    v_voucher_code,
    v_caller_id,
    'Redeem free haircut voucher'
  )
  returning id into v_log_id;

  return jsonb_build_object(
    'success', true,
    'stamp_log_id', v_log_id,
    'member_card_id', v_card.id,
    'voucher_code', v_voucher_code,
    'stamps_deducted', v_branch.stamps_for_free_cut,
    'remaining_stamps', v_card.current_stamps,
    'total_redemptions', v_card.total_redemptions
  );
end;
$$;

revoke all on function public.redeem_free_cut(uuid, uuid) from public, anon;
grant execute on function public.redeem_free_cut(uuid, uuid) to authenticated;

-- ============================================================================
-- RPC 10: mark_booking_no_show (Staff helper that triggers no_show_count +1)
-- ============================================================================
create or replace function public.mark_booking_no_show(
  p_booking_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking record;
  v_sub_err jsonb;
  v_no_show_count integer := null;
begin
  select * into v_booking
  from public.bookings bk
  where bk.id = p_booking_id
  for update;

  if not found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'BOOKING_NOT_FOUND',
      'message', 'Booking tidak ditemukan.'
    );
  end if;

  if not private.is_branch_staff(v_booking.branch_id) then
    return jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN',
      'message', 'Hanya staf cabang yang dapat menandai booking sebagai no-show.'
    );
  end if;

  v_sub_err := private.check_branch_subscription(v_booking.branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  if v_booking.status in ('completed', 'cancelled', 'no_show') then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_BOOKING_STATUS',
      'message', format('Booking sudah berstatus %s.', v_booking.status)
    );
  end if;

  -- Trigger trg_bookings_increment_no_show automatically increments member_cards.no_show_count
  update public.bookings bk
  set status = 'no_show',
      updated_at = now()
  where bk.id = p_booking_id;

  if v_booking.customer_id is not null then
    select mc.no_show_count
    into v_no_show_count
    from public.member_cards mc
    where mc.branch_id = v_booking.branch_id
      and mc.customer_id = v_booking.customer_id;
  end if;

  return jsonb_build_object(
    'success', true,
    'booking_id', p_booking_id,
    'status', 'no_show',
    'customer_id', v_booking.customer_id,
    'no_show_count', v_no_show_count
  );
end;
$$;

revoke all on function public.mark_booking_no_show(uuid) from public, anon;
grant execute on function public.mark_booking_no_show(uuid) to authenticated;
