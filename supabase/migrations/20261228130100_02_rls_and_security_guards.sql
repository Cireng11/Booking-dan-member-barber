-- ============================================================================
-- Migration 02: RLS Policies, Role Helpers & Security Guards
-- Roles: super_admin, owner, cashier, barber, customer (+ anon for public booking)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Private identity lookup helpers (non-exposed schema, SECURITY DEFINER)
-- Always bound strictly to (select auth.uid()) — never trusts user_metadata
-- ----------------------------------------------------------------------------
create or replace function private.current_profile_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
  from public.profiles p
  where p.auth_user_id = (select auth.uid())
    and p.is_active = true
  limit 1;
$$;

create or replace function private.current_user_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select p.role
  from public.profiles p
  where p.auth_user_id = (select auth.uid())
    and p.is_active = true
  limit 1;
$$;

create or replace function private.current_user_branch_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.branch_id
  from public.profiles p
  where p.auth_user_id = (select auth.uid())
    and p.is_active = true
  limit 1;
$$;

create or replace function private.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select private.current_user_role()) = 'super_admin', false);
$$;

create or replace function private.is_branch_owner(p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select private.is_super_admin())
    or (
      (select private.current_user_role()) = 'owner'
      and (select private.current_user_branch_id()) = p_branch_id
    );
$$;

create or replace function private.is_branch_cashier_or_owner(p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select private.is_super_admin())
    or (
      (select private.current_user_role()) in ('owner', 'cashier')
      and (select private.current_user_branch_id()) = p_branch_id
    );
$$;

create or replace function private.is_branch_staff(p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select private.is_super_admin())
    or (
      (select private.current_user_role()) in ('owner', 'cashier', 'barber')
      and (select private.current_user_branch_id()) = p_branch_id
    );
$$;

-- Revoke from PUBLIC/anon; grant execute only to authenticated for RLS evaluation
revoke all on function private.current_profile_id() from public, anon;
revoke all on function private.current_user_role() from public, anon;
revoke all on function private.current_user_branch_id() from public, anon;
revoke all on function private.is_super_admin() from public, anon;
revoke all on function private.is_branch_owner(uuid) from public, anon;
revoke all on function private.is_branch_cashier_or_owner(uuid) from public, anon;
revoke all on function private.is_branch_staff(uuid) from public, anon;

grant usage on schema private to authenticated;
grant execute on function private.current_profile_id() to authenticated;
grant execute on function private.current_user_role() to authenticated;
grant execute on function private.current_user_branch_id() to authenticated;
grant execute on function private.is_super_admin() to authenticated;
grant execute on function private.is_branch_owner(uuid) to authenticated;
grant execute on function private.is_branch_cashier_or_owner(uuid) to authenticated;
grant execute on function private.is_branch_staff(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Guard Triggers: prevent privilege escalation & unauthorized subscription edits
-- ----------------------------------------------------------------------------
create or replace function private.guard_branch_subscription_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text;
begin
  -- Allow direct SQL Editor / postgres / service_role administration
  if current_user in ('postgres', 'supabase_admin', 'service_role')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;

  if new.subscription_status is distinct from old.subscription_status
     or new.subscription_ends_at is distinct from old.subscription_ends_at then
    v_role := private.current_user_role();
    if v_role is distinct from 'super_admin' then
      raise exception 'FORBIDDEN: Only super_admin can modify branch subscription status or expiry.';
    end if;
  end if;

  return new;
end;
$$;

create trigger trg_branches_guard_subscription
  before update on public.branches
  for each row execute function private.guard_branch_subscription_changes();

create or replace function private.guard_profile_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller_role text;
  v_caller_branch uuid;
begin
  -- Allow direct SQL Editor / postgres / service_role / trusted SECURITY DEFINER RPCs
  if current_user in ('postgres', 'supabase_admin', 'service_role')
     or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role' then
    return new;
  end if;

  v_caller_role := private.current_user_role();
  v_caller_branch := private.current_user_branch_id();

  if v_caller_role = 'super_admin' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- Owner and super_admin can NEVER be created via public/client API
    if new.role in ('super_admin', 'owner') then
      raise exception 'FORBIDDEN: Roles owner and super_admin must be assigned manually via SQL Editor.';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if v_caller_role = 'owner' and old.branch_id = v_caller_branch then
      -- Owner editing themselves: cannot escalate role or switch branch
      if old.auth_user_id = (select auth.uid()) then
        if new.role is distinct from old.role or new.branch_id is distinct from old.branch_id then
          raise exception 'FORBIDDEN: Cannot modify own role or branch.';
        end if;
      else
        -- Owner editing branch staff/customers: cannot assign owner/super_admin or move branch
        if new.role in ('super_admin', 'owner') or new.branch_id is distinct from old.branch_id then
          raise exception 'FORBIDDEN: Owner cannot assign owner/super_admin role or transfer branch.';
        end if;
      end if;
      return new;
    end if;

    -- Non-owner editing own profile: lock down sensitive columns
    if new.role is distinct from old.role
       or new.branch_id is distinct from old.branch_id
       or new.commission_rate is distinct from old.commission_rate
       or new.auth_user_id is distinct from old.auth_user_id
       or new.is_active is distinct from old.is_active then
      raise exception 'FORBIDDEN: You are not allowed to modify role, branch, commission rate, or active status.';
    end if;
  end if;

  return new;
end;
$$;

create trigger trg_profiles_guard_changes
  before insert or update on public.profiles
  for each row execute function private.guard_profile_changes();

-- ----------------------------------------------------------------------------
-- Explicit Data API Privileges (Least Privilege)
-- ----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated;

-- Public anon can only read active branches & active catalog items directly.
-- Public barber listing & member registration go through controlled RPCs.
revoke all on all tables in schema public from anon, authenticated;

grant select on public.branches to anon;
grant select on public.catalog_items to anon;

grant select, insert, update, delete on
  public.branches,
  public.profiles,
  public.catalog_items,
  public.bookings,
  public.member_cards,
  public.transactions,
  public.transaction_items,
  public.stamp_logs
to authenticated;

-- ----------------------------------------------------------------------------
-- Enable RLS on ALL 8 public tables
-- ----------------------------------------------------------------------------
alter table public.branches enable row level security;
alter table public.profiles enable row level security;
alter table public.catalog_items enable row level security;
alter table public.bookings enable row level security;
alter table public.member_cards enable row level security;
alter table public.transactions enable row level security;
alter table public.transaction_items enable row level security;
alter table public.stamp_logs enable row level security;

-- ============================================================================
-- RLS POLICIES: 1. branches
-- ============================================================================
create policy "branches_select_anon"
  on public.branches for select
  to anon
  using (is_active = true);

create policy "branches_select_authenticated"
  on public.branches for select
  to authenticated
  using (
    (select private.is_super_admin())
    or is_active = true
    or id = (select private.current_user_branch_id())
  );

create policy "branches_insert_super_admin"
  on public.branches for insert
  to authenticated
  with check ((select private.is_super_admin()));

create policy "branches_update_owner_or_super_admin"
  on public.branches for update
  to authenticated
  using ((select private.is_branch_owner(id)))
  with check ((select private.is_branch_owner(id)));

create policy "branches_delete_super_admin"
  on public.branches for delete
  to authenticated
  using ((select private.is_super_admin()));

-- ============================================================================
-- RLS POLICIES: 2. profiles
-- ============================================================================
create policy "profiles_select_authenticated"
  on public.profiles for select
  to authenticated
  using (
    (select private.is_super_admin())
    or auth_user_id = (select auth.uid())
    or (select private.is_branch_staff(branch_id))
    or (
      role = 'barber'
      and is_active = true
      and branch_id = (select private.current_user_branch_id())
    )
  );

create policy "profiles_insert_staff_or_super_admin"
  on public.profiles for insert
  to authenticated
  with check (
    (select private.is_super_admin())
    or (
      (select private.is_branch_owner(branch_id))
      and role in ('cashier', 'barber', 'customer')
    )
    or (
      (select private.is_branch_cashier_or_owner(branch_id))
      and role = 'customer'
    )
  );

create policy "profiles_update_authenticated"
  on public.profiles for update
  to authenticated
  using (
    (select private.is_super_admin())
    or auth_user_id = (select auth.uid())
    or (
      (select private.is_branch_owner(branch_id))
      and role in ('cashier', 'barber', 'customer')
    )
  )
  with check (
    (select private.is_super_admin())
    or auth_user_id = (select auth.uid())
    or (
      (select private.is_branch_owner(branch_id))
      and role in ('cashier', 'barber', 'customer')
    )
  );

create policy "profiles_delete_owner_or_super_admin"
  on public.profiles for delete
  to authenticated
  using (
    (select private.is_super_admin())
    or (
      (select private.is_branch_owner(branch_id))
      and role in ('cashier', 'barber')
    )
  );

-- ============================================================================
-- RLS POLICIES: 3. catalog_items
-- ============================================================================
create policy "catalog_items_select_anon"
  on public.catalog_items for select
  to anon
  using (is_active = true);

create policy "catalog_items_select_authenticated"
  on public.catalog_items for select
  to authenticated
  using (
    (select private.is_super_admin())
    or (select private.is_branch_staff(branch_id))
    or is_active = true
  );

create policy "catalog_items_insert_owner"
  on public.catalog_items for insert
  to authenticated
  with check ((select private.is_branch_owner(branch_id)));

create policy "catalog_items_update_owner"
  on public.catalog_items for update
  to authenticated
  using ((select private.is_branch_owner(branch_id)))
  with check ((select private.is_branch_owner(branch_id)));

create policy "catalog_items_delete_owner"
  on public.catalog_items for delete
  to authenticated
  using ((select private.is_branch_owner(branch_id)));

-- ============================================================================
-- RLS POLICIES: 4. bookings
-- ============================================================================
create policy "bookings_select_authenticated"
  on public.bookings for select
  to authenticated
  using (
    (select private.is_super_admin())
    or (select private.is_branch_cashier_or_owner(branch_id))
    or (
      (select private.current_user_role()) = 'barber'
      and branch_id = (select private.current_user_branch_id())
      and barber_id = (select private.current_profile_id())
    )
    or (
      (select private.current_user_role()) = 'customer'
      and customer_id = (select private.current_profile_id())
    )
  );

create policy "bookings_insert_authenticated"
  on public.bookings for insert
  to authenticated
  with check (
    (select private.is_super_admin())
    or (select private.is_branch_cashier_or_owner(branch_id))
    or (
      (select private.current_user_role()) = 'barber'
      and branch_id = (select private.current_user_branch_id())
      and barber_id = (select private.current_profile_id())
    )
  );

create policy "bookings_update_authenticated"
  on public.bookings for update
  to authenticated
  using (
    (select private.is_super_admin())
    or (select private.is_branch_cashier_or_owner(branch_id))
    or (
      (select private.current_user_role()) = 'barber'
      and branch_id = (select private.current_user_branch_id())
      and barber_id = (select private.current_profile_id())
    )
    or (
      (select private.current_user_role()) = 'customer'
      and customer_id = (select private.current_profile_id())
      and status in ('pending', 'confirmed')
    )
  )
  with check (
    (select private.is_super_admin())
    or (select private.is_branch_cashier_or_owner(branch_id))
    or (
      (select private.current_user_role()) = 'barber'
      and branch_id = (select private.current_user_branch_id())
      and barber_id = (select private.current_profile_id())
    )
    or (
      (select private.current_user_role()) = 'customer'
      and customer_id = (select private.current_profile_id())
      and status = 'cancelled'
    )
  );

create policy "bookings_delete_owner"
  on public.bookings for delete
  to authenticated
  using ((select private.is_branch_owner(branch_id)));

-- ============================================================================
-- RLS POLICIES: 5. member_cards
-- ============================================================================
create policy "member_cards_select_authenticated"
  on public.member_cards for select
  to authenticated
  using (
    (select private.is_super_admin())
    or (select private.is_branch_staff(branch_id))
    or customer_id = (select private.current_profile_id())
  );

create policy "member_cards_insert_cashier_or_owner"
  on public.member_cards for insert
  to authenticated
  with check ((select private.is_branch_cashier_or_owner(branch_id)));

create policy "member_cards_update_cashier_or_owner"
  on public.member_cards for update
  to authenticated
  using ((select private.is_branch_cashier_or_owner(branch_id)))
  with check ((select private.is_branch_cashier_or_owner(branch_id)));

create policy "member_cards_delete_owner"
  on public.member_cards for delete
  to authenticated
  using ((select private.is_branch_owner(branch_id)));

-- ============================================================================
-- RLS POLICIES: 6. transactions
-- ============================================================================
create policy "transactions_select_authenticated"
  on public.transactions for select
  to authenticated
  using (
    (select private.is_super_admin())
    or (select private.is_branch_cashier_or_owner(branch_id))
    or (
      (select private.current_user_role()) = 'barber'
      and branch_id = (select private.current_user_branch_id())
      and barber_id = (select private.current_profile_id())
    )
    or customer_id = (select private.current_profile_id())
  );

create policy "transactions_insert_cashier_or_owner"
  on public.transactions for insert
  to authenticated
  with check ((select private.is_branch_cashier_or_owner(branch_id)));

create policy "transactions_update_cashier_or_owner"
  on public.transactions for update
  to authenticated
  using ((select private.is_branch_cashier_or_owner(branch_id)))
  with check ((select private.is_branch_cashier_or_owner(branch_id)));

create policy "transactions_delete_super_admin"
  on public.transactions for delete
  to authenticated
  using ((select private.is_super_admin()));

-- ============================================================================
-- RLS POLICIES: 7. transaction_items
-- ============================================================================
create policy "transaction_items_select_authenticated"
  on public.transaction_items for select
  to authenticated
  using (
    (select private.is_super_admin())
    or (select private.is_branch_cashier_or_owner(branch_id))
    or exists (
      select 1
      from public.transactions t
      where t.id = transaction_items.transaction_id
        and (
          t.barber_id = (select private.current_profile_id())
          or t.customer_id = (select private.current_profile_id())
        )
    )
  );

create policy "transaction_items_insert_cashier_or_owner"
  on public.transaction_items for insert
  to authenticated
  with check ((select private.is_branch_cashier_or_owner(branch_id)));

create policy "transaction_items_update_cashier_or_owner"
  on public.transaction_items for update
  to authenticated
  using ((select private.is_branch_cashier_or_owner(branch_id)))
  with check ((select private.is_branch_cashier_or_owner(branch_id)));

create policy "transaction_items_delete_super_admin"
  on public.transaction_items for delete
  to authenticated
  using ((select private.is_super_admin()));

-- ============================================================================
-- RLS POLICIES: 8. stamp_logs
-- ============================================================================
create policy "stamp_logs_select_authenticated"
  on public.stamp_logs for select
  to authenticated
  using (
    (select private.is_super_admin())
    or (select private.is_branch_staff(branch_id))
    or customer_id = (select private.current_profile_id())
  );

create policy "stamp_logs_insert_owner"
  on public.stamp_logs for insert
  to authenticated
  with check ((select private.is_branch_owner(branch_id)));

create policy "stamp_logs_update_super_admin"
  on public.stamp_logs for update
  to authenticated
  using ((select private.is_super_admin()))
  with check ((select private.is_super_admin()));

create policy "stamp_logs_delete_super_admin"
  on public.stamp_logs for delete
  to authenticated
  using ((select private.is_super_admin()));
