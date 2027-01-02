-- ============================================================================
-- Migration 10: Atomic Reschedule RPC, Validated Staff Check-in RPC & checked_in Status
-- Keeps strictly the 8 core tables; adds checked_in lifecycle + atomic reschedule
-- ============================================================================

-- 1. Allow 'checked_in' status on public.bookings (separate arrival vs service start)
alter table public.bookings
  drop constraint if exists bookings_status_check;

alter table public.bookings
  add constraint bookings_status_check
  check (status in ('pending', 'confirmed', 'checked_in', 'in_progress', 'completed', 'cancelled', 'no_show'));

-- Update partial slot-occupancy index to include 'checked_in'
drop index if exists public.bookings_barber_active_slot_idx;
create index bookings_barber_active_slot_idx
  on public.bookings (barber_id, start_time, blocked_until)
  where status in ('pending', 'confirmed', 'checked_in', 'in_progress');

-- 2. Update overlap guard trigger to include 'checked_in'
create or replace function private.guard_booking_slot_overlap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_buffer_minutes integer;
  v_conflict_id uuid;
begin
  if new.blocked_until is null then
    select b.buffer_minutes
    into v_buffer_minutes
    from public.branches b
    where b.id = new.branch_id;

    new.blocked_until := new.end_time + make_interval(mins => coalesce(v_buffer_minutes, 15));
  end if;

  if new.status in ('pending', 'confirmed', 'checked_in', 'in_progress') then
    perform pg_advisory_xact_lock(
      hashtextextended(new.barber_id::text || ':' || to_char(new.start_time at time zone 'UTC', 'YYYY-MM-DD'), 0)
    );

    select bk.id
    into v_conflict_id
    from public.bookings bk
    where bk.barber_id = new.barber_id
      and bk.id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid)
      and bk.status in ('pending', 'confirmed', 'checked_in', 'in_progress')
      and bk.start_time < new.blocked_until
      and bk.blocked_until > new.start_time
    limit 1;

    if v_conflict_id is not null then
      raise exception 'SLOT_CONFLICT: Slot bentrok dengan booking aktif (%) termasuk buffer time.', v_conflict_id
        using errcode = '23P01';
    end if;
  end if;

  return new;
end;
$$;

-- 3. Update get_member_portal_state to include 'checked_in' active bookings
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
    and bk.status in ('pending', 'confirmed', 'checked_in', 'in_progress');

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

-- ============================================================================
-- 4. RPC: member_reschedule_booking (Atomic Reschedule — never loses old slot on conflict)
-- ============================================================================
create or replace function public.member_reschedule_booking(
  p_branch_slug text,
  p_phone_wa text,
  p_session_token text,
  p_booking_id uuid,
  p_barber_id uuid,
  p_service_id uuid,
  p_new_start_time timestamptz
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
  v_booking record;
  v_service record;
  v_new_end timestamptz;
  v_new_blocked timestamptz;
  v_local_start time;
  v_local_end time;
  v_conflict record;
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

  select mc.* into v_card
  from public.member_cards mc
  where mc.branch_id = v_branch.id and mc.customer_id = v_customer_id;

  if v_card.pin_hash is not null and (p_session_token is null or v_card.session_token is distinct from p_session_token) then
    return jsonb_build_object('success', false, 'error_code', 'SESSION_INVALID', 'message', 'Sesi member tidak valid. Silakan masuk kembali dengan PIN.');
  end if;

  if p_new_start_time < now() - interval '1 minute' then
    return jsonb_build_object('success', false, 'error_code', 'INVALID_START_TIME', 'message', 'Waktu jadwal baru tidak boleh di masa lalu.');
  end if;

  select * into v_booking
  from public.bookings bk
  where bk.id = p_booking_id
    and bk.branch_id = v_branch.id
    and bk.customer_id = v_customer_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'BOOKING_NOT_FOUND', 'message', 'Booking tidak ditemukan.');
  end if;

  if v_booking.status not in ('pending', 'confirmed') then
    return jsonb_build_object('success', false, 'error_code', 'CANNOT_RESCHEDULE', 'message', 'Booking yang sudah check-in atau selesai tidak dapat dijadwalkan ulang.');
  end if;

  if not exists (
    select 1 from public.profiles p
    where p.id = p_barber_id and p.branch_id = v_branch.id and p.role = 'barber' and p.is_active = true
  ) then
    return jsonb_build_object('success', false, 'error_code', 'BARBER_NOT_FOUND', 'message', 'Kapster tidak valid atau tidak aktif.');
  end if;

  select * into v_service
  from public.catalog_items c
  where c.id = p_service_id and c.branch_id = v_branch.id and c.item_type = 'service' and c.is_active = true;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'SERVICE_NOT_FOUND', 'message', 'Layanan tidak ditemukan.');
  end if;

  v_new_end := p_new_start_time + make_interval(mins => v_service.duration_minutes);
  v_new_blocked := v_new_end + make_interval(mins => v_branch.buffer_minutes);

  v_local_start := (p_new_start_time at time zone v_branch.timezone)::time;
  v_local_end   := (v_new_end at time zone v_branch.timezone)::time;

  if v_local_start < v_branch.open_time or v_local_end > v_branch.close_time then
    return jsonb_build_object('success', false, 'error_code', 'OUTSIDE_OPERATING_HOURS', 'message', 'Slot baru berada di luar jam operasional cabang.');
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(p_barber_id::text || ':' || to_char(p_new_start_time at time zone 'UTC', 'YYYY-MM-DD'), 0)
  );

  select bk.id, bk.start_time, bk.blocked_until
  into v_conflict
  from public.bookings bk
  where bk.barber_id = p_barber_id
    and bk.id <> v_booking.id
    and bk.status in ('pending', 'confirmed', 'checked_in', 'in_progress')
    and bk.start_time < v_new_blocked
    and bk.blocked_until > p_new_start_time
  limit 1;

  if found then
    return jsonb_build_object(
      'success', false,
      'error_code', 'SLOT_CONFLICT',
      'message', 'Slot baru bentrok dengan jadwal lain (termasuk buffer time). Jadwal lama Anda tetap aman.'
    );
  end if;

  update public.bookings bk
  set barber_id = p_barber_id,
      service_id = p_service_id,
      start_time = p_new_start_time,
      end_time = v_new_end,
      blocked_until = v_new_blocked,
      updated_at = now()
  where bk.id = v_booking.id
  returning * into v_booking;

  return jsonb_build_object(
    'success', true,
    'message', 'Jadwal booking berhasil diubah.',
    'booking', jsonb_build_object(
      'id', v_booking.id,
      'barber_id', v_booking.barber_id,
      'service_id', v_booking.service_id,
      'start_time', v_booking.start_time,
      'end_time', v_booking.end_time,
      'blocked_until', v_booking.blocked_until,
      'status', v_booking.status
    )
  );
end;
$$;

revoke all on function public.member_reschedule_booking(text, text, text, uuid, uuid, uuid, timestamptz) from public;
grant execute on function public.member_reschedule_booking(text, text, text, uuid, uuid, uuid, timestamptz) to anon, authenticated;

-- ============================================================================
-- 5. RPC: staff_checkin_booking (Validated QR Check-in / Start Service with Lock Guard)
-- ============================================================================
create or replace function public.staff_checkin_booking(
  p_booking_id uuid,
  p_next_status text default 'in_progress'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking record;
  v_sub_err jsonb;
  v_role text;
  v_profile_id uuid;
begin
  if p_next_status not in ('checked_in', 'in_progress') then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_STATUS',
      'message', 'Status tujuan harus checked_in atau in_progress.'
    );
  end if;

  select * into v_booking
  from public.bookings bk
  where bk.id = p_booking_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'error_code', 'BOOKING_NOT_FOUND', 'message', 'Booking tidak ditemukan.');
  end if;

  if not private.is_branch_staff(v_booking.branch_id) then
    return jsonb_build_object('success', false, 'error_code', 'FORBIDDEN', 'message', 'Hanya staf cabang yang dapat melakukan check-in.');
  end if;

  v_role := private.current_user_role();
  v_profile_id := private.current_profile_id();

  if v_role = 'barber' and v_booking.barber_id <> v_profile_id then
    return jsonb_build_object('success', false, 'error_code', 'FORBIDDEN', 'message', 'Kapster hanya dapat memproses booking miliknya sendiri.');
  end if;

  v_sub_err := private.check_branch_subscription(v_booking.branch_id);
  if v_sub_err is not null then
    return v_sub_err;
  end if;

  if v_booking.status not in ('pending', 'confirmed', 'checked_in') then
    return jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_BOOKING_STATUS',
      'message', format('Booking berstatus %s tidak dapat di-check-in.', v_booking.status)
    );
  end if;

  update public.bookings bk
  set status = p_next_status,
      updated_at = now()
  where bk.id = v_booking.id;

  return jsonb_build_object(
    'success', true,
    'booking_id', v_booking.id,
    'status', p_next_status,
    'message', case
      when p_next_status = 'checked_in' then 'Pelanggan berhasil check-in.'
      else 'Layanan dimulai (pelanggan hadir).'
    end
  );
end;
$$;

revoke all on function public.staff_checkin_booking(uuid, text) from public, anon;
grant execute on function public.staff_checkin_booking(uuid, text) to authenticated;
