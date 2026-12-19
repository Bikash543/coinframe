-- Apply after watchlist.sql, trading-sync.sql and, if enabled, push.sql.
-- Reapply when adding push later. Existing receipts and ownership policies are preserved.
begin;

create schema if not exists coinframe_private;
revoke all on schema coinframe_private from public, anon, authenticated;

create table if not exists coinframe_private.signup_agreements (
  user_id uuid primary key references auth.users(id) on delete cascade,
  version text not null,
  disclosure text not null,
  acceptance text not null,
  accepted_at timestamptz not null default statement_timestamp()
);
alter table coinframe_private.signup_agreements enable row level security;
revoke all on table coinframe_private.signup_agreements from public, anon, authenticated;

-- Enforce the registration policy even for direct requests to Supabase Auth.
-- Google OAuth supplies server-managed provider data, but no custom signup fields.
-- Only new users are checked. Existing accounts can still log in with a password.
create or replace function coinframe_private.require_google_signup()
returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  if new.raw_app_meta_data ->> 'provider' is distinct from 'google' or new.is_anonymous then
    raise exception 'Create your Coinframe account with Google.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function coinframe_private.require_google_signup() from public, anon, authenticated;
create or replace trigger coinframe_signup_agreement
  before insert on auth.users
  for each row execute function coinframe_private.require_google_signup();
drop function if exists coinframe_private.record_signup_agreement();

-- Keep this schema out of Supabase's exposed schemas. The invoker RPCs may
-- execute these two functions without granting access to the receipt table.
create schema if not exists coinframe_consent;
revoke all on schema coinframe_consent from public, anon, authenticated;
grant usage on schema coinframe_consent to authenticated;

create or replace function coinframe_consent.accepted()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from coinframe_private.signup_agreements a
    join auth.users u on u.id = a.user_id
    where a.user_id = auth.uid() and a.version = 'crypto-risk-v1'
      and not u.is_anonymous and u.deleted_at is null
      and auth.jwt()->>'is_anonymous' is distinct from 'true'
  );
$$;

-- Call only after explicit acceptance. A retry cannot change the timestamp,
-- wording or user ID. No email, user ID or disclosure text comes from the client.
create or replace function coinframe_consent.accept(p_version text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
begin
  if owner_id is null or p_version is distinct from 'crypto-risk-v1'
     or auth.jwt()->>'is_anonymous' = 'true'
     or not exists (
       select 1 from auth.users u
       where u.id = owner_id and not u.is_anonymous and u.deleted_at is null
     ) then
    return false;
  end if;
  insert into coinframe_private.signup_agreements(user_id, version, disclosure, acceptance)
    values (
      owner_id,
      'crypto-risk-v1',
      'Coinframe provides market data and simulations for educational purposes only. It does not provide financial advice. Crypto is high risk. Some crypto products are unregulated, depending on where you live. You could lose all the money you invest.',
      'I have read and agree to this risk disclosure.'
    )
    on conflict (user_id) do nothing;
  return coinframe_consent.accepted();
end;
$$;

create or replace function public.coinframe_agreement_accepted()
returns boolean language sql stable security invoker set search_path = ''
as $$ select coinframe_consent.accepted(); $$;
create or replace function public.accept_coinframe_agreement(p_version text)
returns boolean language sql security invoker set search_path = ''
as $$ select coinframe_consent.accept(p_version); $$;

revoke all on function coinframe_consent.accepted(), coinframe_consent.accept(text),
  public.coinframe_agreement_accepted(), public.accept_coinframe_agreement(text)
  from public, anon, authenticated;
grant execute on function coinframe_consent.accepted(), coinframe_consent.accept(text),
  public.coinframe_agreement_accepted(), public.accept_coinframe_agreement(text)
  to authenticated;

-- Restrictive policies add an AND to the existing per-owner checks.
do $$
declare
  target text;
begin
  foreach target in array array['watchlists', 'paper_accounts', 'push_devices', 'push_rules'] loop
    if pg_catalog.to_regclass('public.' || target) is null then
      if target in ('push_devices', 'push_rules') then continue; end if;
      raise exception 'Install public.% before applying signup-agreement.sql', target;
    end if;
    execute format('drop policy if exists require_coinframe_agreement on public.%I', target);
    execute format(
      'create policy require_coinframe_agreement on public.%I as restrictive for all to authenticated
        using ((select public.coinframe_agreement_accepted()))
        with check ((select public.coinframe_agreement_accepted()))', target
    );
  end loop;
end;
$$;
commit;
