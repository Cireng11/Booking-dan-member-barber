-- ============================================================================
-- Migration 03: Triggers (No-Show & Slot Guard) & Views (WA Reminder, Daily Audit)
-- All views use WITH (security_invoker = true) so RLS is strictly enforced!
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Trigger 1: Auto-calculate blocked_until & Prevent double-booking overlap
-- Guards BOTH online and walk_in bookings at the database level
-- ----------------------------------------------------------------------------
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
  -- Compute blocked_until from branch buffer_minutes when omitted
  if new.blocked_until is null then
    select b.buffer_minutes
    into v_buffer_minutes
    from public.branches b
    where b.id = new.branch_id;

    new.blocked_until := new.end_time + make_interval(mins => coalesce(v_buffer_minutes, 15));
  end if;

  -- Only enforce slot exclusivity for active occupancy statuses
  if new.status in ('pending', 'confirmed', 'in_progress') then
    -- Serialize concurrent writes for the same barber on the same UTC date
    perform pg_advisory_xact_lock(
      hashtextextended(new.barber_id::text || ':' || to_char(new.start_time at time zone 'UTC', 'YYYY-MM-DD'), 0)
    );

    select bk.id
    into v_conflict_id
    from public.bookings bk
    where bk.barber_id = new.barber_id
      and bk.id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid)
      and bk.status in ('pending', 'confirmed', 'in_progress')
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

create trigger trg_bookings_guard_overlap
  before insert or update of barber_id, start_time, end_time, blocked_until, status
  on public.bookings
  for each row execute function private.guard_booking_slot_overlap();

-- ----------------------------------------------------------------------------
-- Trigger 2: Auto-increment member_cards.no_show_count when status -> 'no_show'
-- ----------------------------------------------------------------------------
create or replace function private.handle_booking_no_show()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'no_show'
     and (tg_op = 'INSERT' or old.status is distinct from 'no_show')
     and new.customer_id is not null then
    update public.member_cards mc
    set no_show_count = mc.no_show_count + 1,
        updated_at = now()
    where mc.branch_id = new.branch_id
      and mc.customer_id = new.customer_id;
  end if;

  return new;
end;
$$;

create trigger trg_bookings_increment_no_show
  after insert or update of status on public.bookings
  for each row execute function private.handle_booking_no_show();

-- ----------------------------------------------------------------------------
-- View 1: inactive_members_wa_reminder
-- Customers with last_visit_at > 25 days ago for Owner Dashboard Click-to-Chat WA
-- ----------------------------------------------------------------------------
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
  and mc.last_visit_at < (now() - interval '25 days');

-- ----------------------------------------------------------------------------
-- View 2: daily_branch_audit
-- Compares completed bookings vs earned stamps per day (+ Cash vs QRIS revenue)
-- Uses branch local timezone so daily rollups match Indonesian business days
-- ----------------------------------------------------------------------------
create or replace view public.daily_branch_audit
with (security_invoker = true)
as
with booking_stats as (
  select
    bk.branch_id,
    (coalesce(bk.completed_at, bk.start_time) at time zone b.timezone)::date as audit_date,
    count(*) filter (where bk.status = 'completed')::integer as total_bookings_completed,
    count(*) filter (where bk.status = 'no_show')::integer as total_bookings_no_show
  from public.bookings bk
  join public.branches b on b.id = bk.branch_id
  where bk.status in ('completed', 'no_show')
  group by bk.branch_id, (coalesce(bk.completed_at, bk.start_time) at time zone b.timezone)::date
),
stamp_stats as (
  select
    sl.branch_id,
    (sl.created_at at time zone b.timezone)::date as audit_date,
    count(*) filter (where sl.log_type = 'earn')::integer as total_stamps_earned,
    count(*) filter (where sl.log_type = 'redeem')::integer as total_stamps_redeemed
  from public.stamp_logs sl
  join public.branches b on b.id = sl.branch_id
  group by sl.branch_id, (sl.created_at at time zone b.timezone)::date
),
tx_stats as (
  select
    t.branch_id,
    (t.paid_at at time zone b.timezone)::date as audit_date,
    count(*) filter (where t.payment_status = 'paid')::integer as total_transactions_paid,
    coalesce(sum(t.total_amount) filter (where t.payment_status = 'paid' and t.payment_method = 'cash'), 0)::numeric(12, 2) as total_revenue_cash,
    coalesce(sum(t.total_amount) filter (where t.payment_status = 'paid' and t.payment_method = 'qris'), 0)::numeric(12, 2) as total_revenue_qris,
    coalesce(sum(t.total_amount) filter (where t.payment_status = 'paid' and t.payment_method not in ('cash', 'qris')), 0)::numeric(12, 2) as total_revenue_other,
    coalesce(sum(t.total_amount) filter (where t.payment_status = 'paid'), 0)::numeric(12, 2) as total_revenue_all,
    coalesce(sum(t.barber_commission) filter (where t.payment_status = 'paid'), 0)::numeric(12, 2) as total_barber_commission
  from public.transactions t
  join public.branches b on b.id = t.branch_id
  where t.payment_status = 'paid'
  group by t.branch_id, (t.paid_at at time zone b.timezone)::date
),
all_days as (
  select branch_id, audit_date from booking_stats
  union
  select branch_id, audit_date from stamp_stats
  union
  select branch_id, audit_date from tx_stats
)
select
  d.branch_id,
  b.name as branch_name,
  b.is_pos_enabled,
  d.audit_date,
  coalesce(bs.total_bookings_completed, 0) as total_bookings_completed,
  coalesce(bs.total_bookings_no_show, 0) as total_bookings_no_show,
  coalesce(ss.total_stamps_earned, 0) as total_stamps_earned,
  coalesce(ss.total_stamps_redeemed, 0) as total_stamps_redeemed,
  (coalesce(ss.total_stamps_earned, 0) - coalesce(bs.total_bookings_completed, 0)) as stamp_vs_booking_diff,
  (coalesce(ss.total_stamps_earned, 0) > coalesce(bs.total_bookings_completed, 0)) as has_audit_discrepancy,
  case when b.is_pos_enabled then coalesce(ts.total_transactions_paid, 0) else 0 end as total_transactions_paid,
  case when b.is_pos_enabled then coalesce(ts.total_revenue_cash, 0) else 0::numeric(12, 2) end as total_revenue_cash,
  case when b.is_pos_enabled then coalesce(ts.total_revenue_qris, 0) else 0::numeric(12, 2) end as total_revenue_qris,
  case when b.is_pos_enabled then coalesce(ts.total_revenue_other, 0) else 0::numeric(12, 2) end as total_revenue_other,
  case when b.is_pos_enabled then coalesce(ts.total_revenue_all, 0) else 0::numeric(12, 2) end as total_revenue_all,
  case when b.is_pos_enabled then coalesce(ts.total_barber_commission, 0) else 0::numeric(12, 2) end as total_barber_commission
from all_days d
join public.branches b on b.id = d.branch_id
left join booking_stats bs on bs.branch_id = d.branch_id and bs.audit_date = d.audit_date
left join stamp_stats ss on ss.branch_id = d.branch_id and ss.audit_date = d.audit_date
left join tx_stats ts on ts.branch_id = d.branch_id and ts.audit_date = d.audit_date;

-- Restrict views to authenticated only (never anon); RLS filters by caller's branch
revoke all on public.inactive_members_wa_reminder from public, anon;
revoke all on public.daily_branch_audit from public, anon;
grant select on public.inactive_members_wa_reminder to authenticated;
grant select on public.daily_branch_audit to authenticated;
grant execute on function private.normalize_phone_wa(text) to authenticated;
