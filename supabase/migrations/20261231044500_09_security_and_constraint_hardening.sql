-- ============================================================================
-- Migration 09: Close anon bypass on create_online_booking & align slot_interval max
-- ============================================================================

-- 1. Force unauthenticated member bookings through PIN/session-verified member_create_booking
revoke execute on function public.create_online_booking(uuid, uuid, uuid, uuid, timestamptz, text) from anon;

-- 2. Align branches.slot_interval_minutes upper bound (240 min) with Owner Settings UI
alter table public.branches
  drop constraint if exists branches_slot_interval_minutes_check;

alter table public.branches
  add constraint branches_slot_interval_minutes_check
  check (slot_interval_minutes between 5 and 240);
