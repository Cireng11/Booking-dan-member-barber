begin;
alter table public.barber_shops add column if not exists trial boolean not null default false;
create or replace function public.barber_public(code text) returns jsonb language sql stable security definer set search_path='' as $$
 select case when enabled and until_ms>extract(epoch from now())*1000 then
 jsonb_build_object('login',true,'name',state->>'name','logo',state->>'logo','address',state->>'address',
 'branch_name',state->>'branch_name','coords',state->'coords','maps_url',state->>'maps_url','until_ms',until_ms,
 'subscription_ends_at',to_timestamp(until_ms/1000.0),'status',case when trial then 'trial' else 'active' end)
 else jsonb_build_object('error_code','SUBSCRIPTION_LOCKED','status',case when enabled then 'expired' else 'suspended' end) end
 from public.barber_shops where slug=code;
$$;
revoke all on function public.barber_public(text) from public;
grant execute on function public.barber_public(text) to anon,authenticated;
commit;
