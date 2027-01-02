-- ============================================================================
-- Migration 06: Switch guard triggers to SECURITY INVOKER so current_user
-- accurately reflects the calling role (authenticated vs postgres/service_role)
-- ============================================================================

create or replace function private.guard_branch_subscription_changes()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_role text;
begin
  -- Allow direct SQL Editor / postgres / service_role / SECURITY DEFINER RPCs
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

create or replace function private.guard_profile_changes()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_caller_role text;
  v_caller_branch uuid;
begin
  -- Allow direct SQL Editor / postgres / service_role / SECURITY DEFINER RPCs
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
    if new.role in ('super_admin', 'owner') then
      raise exception 'FORBIDDEN: Roles owner and super_admin must be assigned manually via SQL Editor.';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if v_caller_role = 'owner' and old.branch_id = v_caller_branch then
      if old.auth_user_id = (select auth.uid()) then
        if new.role is distinct from old.role or new.branch_id is distinct from old.branch_id then
          raise exception 'FORBIDDEN: Cannot modify own role or branch.';
        end if;
      else
        if new.role in ('super_admin', 'owner') or new.branch_id is distinct from old.branch_id then
          raise exception 'FORBIDDEN: Owner cannot assign owner/super_admin role or transfer branch.';
        end if;
      end if;
      return new;
    end if;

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

grant execute on function private.guard_branch_subscription_changes() to authenticated;
grant execute on function private.guard_profile_changes() to authenticated;
