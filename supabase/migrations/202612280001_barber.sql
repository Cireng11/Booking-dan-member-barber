begin;
create table public.barber_admins (
 user_id uuid primary key references auth.users(id) on delete cascade
);
create table public.barber_shops (
 slug text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{0,47}$'),
 owner_id uuid references auth.users(id) on delete set null,
 enabled boolean not null default false,
 until_ms bigint not null default 0,
 revision bigint not null default 0,
 state jsonb not null,
 changed_by uuid references auth.users(id) on delete set null
);
create table public.barber_events (
 slug text primary key references public.barber_shops(slug) on delete cascade,
 revision bigint not null
);
alter table public.barber_admins enable row level security;
alter table public.barber_shops enable row level security;
alter table public.barber_events enable row level security;
revoke all on public.barber_admins, public.barber_shops, public.barber_events from public,anon,authenticated;
grant all on public.barber_admins, public.barber_shops, public.barber_events to service_role;
grant select on public.barber_events to authenticated;
-- Events contain only the public store code and a version, never customer data.
create policy revision_only on public.barber_events for select to authenticated using (true);
alter publication supabase_realtime add table public.barber_events;
create function public.barber_bump() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='UPDATE' then
  if new.state is distinct from old.state and (not old.enabled or old.until_ms <= extract(epoch from clock_timestamp())*1000) then
   raise exception 'Subscription inactive';
  end if;
  new.revision:=old.revision+1;
 end if;
 return new;
end $$;
create trigger barber_revision before update on public.barber_shops for each row execute function public.barber_bump();
create function public.barber_notify() returns trigger language plpgsql set search_path='' as $$
begin
 insert into public.barber_events(slug, revision) values(new.slug,new.revision)
 on conflict(slug) do update set revision=excluded.revision;
 return new;
end $$;
create trigger barber_refresh after insert or update on public.barber_shops for each row execute function public.barber_notify();
create function public.barber_public(code text) returns jsonb language sql stable security definer set search_path='' as $
 select case when enabled and until_ms>extract(epoch from now())*1000 then
 jsonb_build_object('login',true,'name',state->>'name','logo',state->>'logo','address',state->>'address')
 else jsonb_build_object('blocked',true) end
 from public.barber_shops where slug=code;
$;
revoke all on function public.barber_public(text) from public;
grant execute on function public.barber_public(text) to anon, authenticated;
commit;
