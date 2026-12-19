-- Run in the Coinframe Supabase SQL editor after deploying coinframe-push.
-- Replace YOUR_PROJECT_REF with the Supabase project reference, never a key.
begin;
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create schema if not exists coinframe_private;
revoke all on schema coinframe_private from public, anon, authenticated;

create table if not exists coinframe_private.push_config (
  singleton boolean primary key default true check (singleton),
  project_ref text not null check (project_ref ~ '^[a-z0-9]{20}$'),
  ticket uuid,
  expires timestamptz,
  private_key text
);
alter table coinframe_private.push_config enable row level security;
revoke all on coinframe_private.push_config from public, anon, authenticated;
insert into coinframe_private.push_config(project_ref) values ('YOUR_PROJECT_REF')
on conflict (singleton) do update set project_ref = excluded.project_ref;

create table if not exists public.push_identity (
  singleton boolean primary key default true check (singleton),
  application_key text not null
);
alter table public.push_identity enable row level security;
revoke all on public.push_identity from public, anon, authenticated;
grant select on public.push_identity to authenticated;
drop policy if exists read_push_key on public.push_identity;
create policy read_push_key on public.push_identity for select to authenticated using (true);

-- One receiving browser per account. Changing browsers requires an explicit disconnect.
create table if not exists public.push_devices (
  user_id uuid primary key references auth.users(id) on delete cascade,
  endpoint text unique not null check (
    octet_length(endpoint) between 32 and 1500 and
    endpoint ~ '^https://(fcm[.]googleapis[.]com/(fcm/send|wp)|updates[.]push[.]services[.]mozilla[.]com/wpush/v[12]|web[.]push[.]apple[.]com)/[A-Za-z0-9_:-]+$'
  ),
  p256dh text not null check (p256dh ~ '^B[A-Za-z0-9_-]{86}$'),
  auth_key text not null check (auth_key ~ '^[A-Za-z0-9_-]{22}$')
);
alter table public.push_devices enable row level security;
revoke all on public.push_devices from public, anon, authenticated;
grant select, insert, delete on public.push_devices to authenticated;
drop policy if exists own_push_device on public.push_devices;
create policy own_push_device on public.push_devices for all to authenticated
using (user_id = (select auth.uid())) with check (
  user_id = (select auth.uid()) and not coalesce(((select auth.jwt())->>'is_anonymous')::boolean, false)
);

-- Slots bound active + triggered records per account. Only the scheduler may update a rule.
create table if not exists public.push_rules (
  user_id uuid not null references public.push_devices(user_id) on delete cascade,
  slot smallint not null check (slot between 1 and 10),
  primary key (user_id, slot),
  id uuid unique not null default gen_random_uuid(),
  symbol text not null check (symbol ~ '^[A-Z0-9]{1,16}$'),
  venue text not null check (venue in ('Gate','Binance')),
  above boolean not null,
  target double precision not null check (target between 1e-18 and 1e22),
  waiting boolean not null,
  observed timestamptz not null default clock_timestamp(),
  price double precision,
  delivered boolean,
  attempts smallint not null default 0,
  next_try timestamptz not null default now()
);
create unique index if not exists active_push_targets on public.push_rules(user_id, symbol, above, target) where price is null;
create index if not exists due_push on public.push_rules(next_try) where delivered is null;
alter table public.push_rules enable row level security;
revoke all on public.push_rules from public, anon, authenticated;
grant select, delete on public.push_rules to authenticated;
grant insert(user_id, slot, symbol, venue, above, target, waiting) on public.push_rules to authenticated;
drop policy if exists own_push_rules on public.push_rules;
create policy own_push_rules on public.push_rules for all to authenticated
using (user_id = (select auth.uid())) with check (
  user_id = (select auth.uid()) and not coalesce(((select auth.jwt())->>'is_anonymous')::boolean, false)
);

-- The job posts only a short-lived one-use ticket. No administrator token enters pg_net.
create or replace function coinframe_private.run_push() returns void
language plpgsql security invoker set search_path = '' as $$
declare
  auth_ticket uuid;
  host text;
begin
  if not exists (select from public.push_rules where delivered is null and next_try <= now())
     and exists (select from public.push_identity) then return; end if;
  update coinframe_private.push_config set ticket = gen_random_uuid(), expires = now() + interval '75 seconds'
    where singleton returning ticket, project_ref into auth_ticket, host;
  perform net.http_post(
    url := 'https://' || host || '.supabase.co/functions/v1/coinframe-push',
    headers := jsonb_build_object('Content-Type','application/json','x-coinframe-ticket',auth_ticket),
    body := '{}'::jsonb, timeout_milliseconds := 55000
  );
end;
$$;
revoke all on function coinframe_private.run_push() from public, anon, authenticated;
select cron.schedule('coinframe-push', '*/2 * * * *', 'select coinframe_private.run_push()');
select coinframe_private.run_push();
commit;
