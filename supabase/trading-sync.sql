-- Coinframe paper balances, positions, pending orders, closes and journal reviews.
-- One snapshot per account. Never use this client-written table for money or access control.
begin;

create table if not exists public.paper_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  account jsonb not null,
  constraint paper_account_shape check ((
    jsonb_typeof(account) = 'object' and
    jsonb_typeof(account->'balance') = 'number' and
    (account->>'balance')::numeric >= 0 and
    jsonb_typeof(account->'positions') = 'array' and
    jsonb_typeof(account->'pending') = 'array' and
    jsonb_typeof(account->'history') = 'array' and
    jsonb_array_length(account->'history') <= 100 and
    octet_length(account::text) <= 1048576
  ) is true)
);

alter table public.paper_accounts enable row level security;
revoke all on table public.paper_accounts from public, anon, authenticated;
grant select, insert (user_id, account), update (account) on public.paper_accounts to authenticated;

drop policy if exists own_paper_account on public.paper_accounts;
create policy own_paper_account on public.paper_accounts for all to authenticated
  using (user_id = (select auth.uid()) and ((select auth.jwt())->>'is_anonymous') is distinct from 'true')
  with check (user_id = (select auth.uid()) and ((select auth.jwt())->>'is_anonymous') is distinct from 'true');

-- Assign revisions on the server, including direct updates through PostgREST.
create or replace function public.set_paper_revision()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  new.revision := gen_random_uuid();
  return new;
end;
$$;
revoke all on function public.set_paper_revision() from public, anon, authenticated;
create or replace trigger coinframe_paper_revision
  before update on public.paper_accounts
  for each row execute function public.set_paper_revision();

-- A null payload checks for changes. A null base can only create a missing account.
-- Concurrent writes to the same base cannot both succeed. Return the other version
-- to let the user resolve a conflict without overwriting a second device's edits.
create or replace function public.sync_paper_account(
  p_owner uuid, p_base uuid, p_account jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_revision uuid;
  v_account jsonb;
begin
  if auth.uid() is null or auth.uid() is distinct from p_owner or auth.jwt()->>'is_anonymous' = 'true' then
    raise exception 'Sign in to sync your practice account' using errcode = '42501';
  end if;

  if p_account is not null then
    if p_base is null then
      insert into public.paper_accounts (user_id, account)
        values (p_owner, p_account)
        on conflict (user_id) do nothing
        returning revision, account into v_revision, v_account;
    else
      update public.paper_accounts set account = p_account
        where user_id = p_owner and revision = p_base
        returning revision, account into v_revision, v_account;
    end if;
    if v_revision is not null then
      -- A leaderboard guard can replace an invalid ranked wallet with the
      -- restored practice wallet. Clients must adopt the stored version.
      if v_account is distinct from p_account then
        return jsonb_build_object('state','saved','revision',v_revision,'account',v_account);
      end if;
      return jsonb_build_object('state', 'saved', 'revision', v_revision);
    end if;
  end if;

  select revision, account into v_revision, v_account
    from public.paper_accounts where user_id = p_owner;
  if not found then
    return jsonb_build_object('state', 'empty');
  elsif v_revision = p_base then
    return jsonb_build_object('state', 'unchanged', 'revision', v_revision);
  end if;
  return jsonb_build_object('state', 'snapshot', 'revision', v_revision, 'account', v_account);
end;
$$;

revoke all on function public.sync_paper_account(uuid, uuid, jsonb) from public, anon;
grant execute on function public.sync_paper_account(uuid, uuid, jsonb) to authenticated;

commit;
