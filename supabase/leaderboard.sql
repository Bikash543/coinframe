-- Run after trading-sync.sql and signup-agreement.sql. Re-running preserves scores.
-- Simulated, client-supplied trades only. Never authorize rewards from these scores.
begin;

-- Only the three invoker RPCs in public should be exposed through the Data API.
create schema if not exists coinframe_board;
revoke all on schema coinframe_board from public, anon, authenticated;
grant usage on schema coinframe_board to authenticated;

create table if not exists coinframe_private.standings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  nickname text collate "C" check (nickname ~ '^[A-Za-z0-9_]{3,20}$'),
  joined_at timestamptz,
  pnl numeric not null default 0,
  trades bigint not null default 0,
  check ((nickname is null) = (joined_at is null))
);
create unique index if not exists standings_nickname on coinframe_private.standings
  (lower(nickname)) where nickname is not null;

-- Retain only the ID of each scored close, independent of the rolling 100 rows.
create table if not exists coinframe_private.scored_closes (
  user_id uuid references coinframe_private.standings(user_id) on delete cascade,
  trade_id text,
  primary key (user_id, trade_id)
);
alter table coinframe_private.standings enable row level security;
alter table coinframe_private.scored_closes enable row level security;
revoke all on coinframe_private.standings, coinframe_private.scored_closes
  from public, anon, authenticated;

-- Remove the earlier, unversioned opt-in routes. Never let an old tab
-- reset a new run or bring back an old rank by retrying a request.
drop function if exists public.join_paper_leaderboard(text);
drop function if exists public.leave_paper_leaderboard();
drop function if exists coinframe_board.join_board(text);
drop function if exists coinframe_board.leave_board();
alter table coinframe_private.standings
  add column if not exists run_id uuid,
  add column if not exists practice jsonb;

-- The public wallet row is always locked first, just as on a normal save.
-- A join changes the wallet and the leaderboard together or neither.
create or replace function coinframe_board.join_board(p_nickname text, p_base uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  wallet public.paper_accounts%rowtype;
  run_id uuid := gen_random_uuid();
begin
  if owner_id is null or not coinframe_consent.accepted() then
    raise exception 'Sign in and accept the risk disclosure' using errcode = '42501';
  end if;
  if p_nickname is null or p_nickname collate "C" !~ '^[A-Za-z0-9_]{3,20}$' then
    raise exception 'Use 3–20 letters, digits or underscores' using errcode = '22023';
  end if;
  if p_base is null then
    insert into public.paper_accounts(user_id, account)
      values (owner_id, '{"balance":10000,"positions":[],"pending":[],"history":[]}'::jsonb)
      on conflict do nothing returning * into wallet;
  else
    select * into wallet from public.paper_accounts
      where user_id = owner_id and revision = p_base for update;
  end if;
  if wallet.user_id is null then
    raise exception 'Sync the current wallet first' using errcode = '40001';
  end if;
  if wallet.account->'positions' <> '[]'::jsonb or wallet.account->'pending' <> '[]'::jsonb
     or wallet.account ? 'rankedRun' then
    raise exception 'Join with an inactive practice wallet' using errcode = '22023';
  end if;

  insert into coinframe_private.standings(user_id, nickname, joined_at, run_id, practice)
    values (owner_id, p_nickname, clock_timestamp(), run_id, wallet.account - 'history');
  update public.paper_accounts
    set account = account || jsonb_build_object('rankedRun',run_id,'startingBalance',500,'balance',500)
    where user_id = owner_id returning * into wallet;
  return jsonb_build_object('account',wallet.account,'revision',wallet.revision);
exception when unique_violation then
  raise exception 'Nickname already taken' using errcode = '23505';
end;
$$;

create or replace function coinframe_board.leave_board(p_base uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  wallet public.paper_accounts%rowtype;
  practice jsonb;
begin
  if owner_id is null or not coinframe_consent.accepted() then
    raise exception 'Sign in and accept the risk disclosure' using errcode = '42501';
  end if;
  select * into wallet from public.paper_accounts
    where user_id = owner_id and revision = p_base for update;
  if not found then
    raise exception 'Sync the current wallet first' using errcode = '40001';
  end if;
  delete from coinframe_private.standings s
    where s.user_id = owner_id and s.run_id::text = wallet.account->>'rankedRun'
    returning s.practice into practice;
  if not found then
    raise exception 'No current leaderboard entry' using errcode = '22023';
  end if;
  update public.paper_accounts
    set account = practice || jsonb_build_object('history',wallet.account->'history')
    where user_id = owner_id returning * into wallet;
  return jsonb_build_object('account',wallet.account,'revision',wallet.revision);
end;
$$;

-- Mirror engine.ts exitResult. Validate arithmetic, not the market price itself.
-- Only mathematically consistent closes can justify a change in ranked funds.
create or replace function coinframe_private.close_score(t jsonb, joined_ms numeric, now_ms numeric)
returns numeric language plpgsql immutable security invoker set search_path = '' as $$
declare
  margin numeric;
  notional numeric;
  ratio numeric;
  entry_rate numeric;
  exit_rate numeric;
  funding numeric;
  settled numeric;
  calculated numeric;
begin
  if not (
    jsonb_typeof(t->'id') = 'string' and (t->>'id') collate "C" ~ '^[a-zA-Z0-9_-]{1,64}$'
    and jsonb_typeof(t->'symbol') = 'string' and (t->>'symbol') collate "C" ~ '^[A-Z0-9]{1,16}$'
    and t->>'side' in ('Long', 'Short')
    and t->>'reason' in ('Manual', 'Stop loss', 'Take profit', 'Liquidation', 'Time limit')
    and t ?& array['opened','closed','profit','margin','leverage','entry','exit']
  ) is true then return null; end if;

  if exists (
    select 1 from unnest(array['opened','closed','profit','margin','leverage','entry','exit',
                              'feePct','exitFeePct','fundingPaid']) k
    where t ? k and (jsonb_typeof(t->k) <> 'number' or length(t->>k) > 64)
  ) then return null; end if;

  margin := (t->>'margin')::numeric;
  settled := (t->>'profit')::numeric;
  if (t->>'opened')::numeric < joined_ms
     or (t->>'closed')::numeric not between (t->>'opened')::numeric and now_ms
     or margin not between 1 and 1e12 or round(margin, 2) <> margin
     or (t->>'leverage')::numeric not between 1 and 50
     or trunc((t->>'leverage')::numeric) <> (t->>'leverage')::numeric
     or (t->>'entry')::numeric <= 0 or (t->>'exit')::numeric <= 0
     or settled not between -margin and 1e12
  then return null; end if;

  notional := margin * (t->>'leverage')::numeric;
  ratio := (t->>'exit')::numeric / (t->>'entry')::numeric;
  entry_rate := coalesce((t->>'feePct')::numeric, 0) / 100;
  exit_rate := coalesce((t->>'exitFeePct')::numeric / 100, entry_rate);
  funding := coalesce((t->>'fundingPaid')::numeric, 0);
  if entry_rate not between 0 and 0.01 or exit_rate not between 0 and 0.01
     or abs(funding) > notional then return null; end if;

  calculated := notional * ((case when t->>'side' = 'Long' then 1 else -1 end)
                            * (ratio - 1) - entry_rate - ratio * exit_rate) - funding;
  if abs(greatest(-margin, calculated) - settled) > greatest(1e-8, notional * 1e-12)
    then return null; end if;
  return settled;
end;
$$;

-- A before trigger also covers direct updates. Only a validated close may
-- move settled cash. Adjustments end this run, even if history is unchanged.
create or replace function coinframe_private.score_paper_closes()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  previous jsonb := old.account->'history';
  history jsonb := new.account->'history';
  entry coinframe_private.standings%rowtype;
  joined_ms numeric;
  now_ms numeric;
  net numeric := 0;
  n bigint := 0;
  reserved numeric;
begin
  if tg_op = 'INSERT' then
    if new.account ? 'rankedRun' then
      raise exception 'Only the leaderboard may start a run' using errcode = '22023';
    end if;
    return new;
  end if;
  if not (old.account ? 'rankedRun' or new.account ? 'rankedRun') then return new; end if;
  if auth.uid() is distinct from old.user_id or auth.jwt()->>'is_anonymous' = 'true' then
    raise exception 'Account mismatch' using errcode = '42501';
  end if;

  select * into entry from coinframe_private.standings where user_id = old.user_id for update;
  if not found then
    -- leave_board deletes membership before restoring the regular wallet.
    if new.account ? 'rankedRun' then
      raise exception 'This run is no longer active' using errcode = '22023';
    end if;
    return new;
  end if;
  if new.account->>'rankedRun' = entry.run_id::text
     and new.account->'startingBalance' = '500'::jsonb
     and jsonb_typeof(new.account->'balance') = 'number' then
    joined_ms := floor(extract(epoch from entry.joined_at) * 1000);
    -- Allow modest clock skew at settlement. A new trade still has to
    -- open after the server created the ranked wallet.
    now_ms := extract(epoch from clock_timestamp()) * 1000 + 5000;
    if history <> previous and jsonb_array_length(history) > 0 then
      with candidates as (
        select t, t->>'id' as trade_id, count(*) over (partition by t->>'id') as copies
        from jsonb_array_elements(history) t
        where not exists (select 1 from jsonb_array_elements(previous) p where p->>'id' = t->>'id')
      ), scores as materialized (
        select trade_id, coinframe_private.close_score(t, joined_ms, now_ms) as profit
        from candidates where copies = 1
      ), added as (
        insert into coinframe_private.scored_closes(user_id, trade_id)
          select new.user_id, trade_id from scores where profit is not null
          on conflict do nothing returning trade_id
      )
      select coalesce(sum(profit), 0), count(*) into net, n from added join scores using (trade_id);
    end if;
    select coalesce(sum((t->>'margin')::numeric),0) into reserved
      from jsonb_array_elements((new.account->'positions') || (new.account->'pending')) t;
    if abs((new.account->>'balance')::numeric - (500 + entry.pnl + net))
         <= greatest(1e-8, abs(500 + entry.pnl + net) * 1e-12)
       and reserved <= (new.account->>'balance')::numeric + 1e-8 then
      if n > 0 then
        update coinframe_private.standings s set pnl = s.pnl + net, trades = s.trades + n
          where s.user_id = old.user_id;
      end if;
      return new;
    end if;
  end if;

  -- Do not apply a reset, top-up, or its replacement history to the ranked
  -- account. The last saved journal and the user's regular funds survive.
  delete from coinframe_private.standings where user_id = old.user_id;
  new.account := entry.practice || jsonb_build_object('history',previous);
  return new;
end;
$$;
revoke all on function coinframe_private.close_score(jsonb,numeric,numeric),
  coinframe_private.score_paper_closes() from public, anon, authenticated;
create or replace trigger coinframe_board_closes
  before insert or update of account on public.paper_accounts
  for each row execute function coinframe_private.score_paper_closes();

create or replace function coinframe_board.read_board()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
begin
  if owner_id is null or not coinframe_consent.accepted() then
    raise exception 'Sign in and accept the risk disclosure' using errcode = '42501';
  end if;
  return (
    with ranked as (
      select rank() over (order by round(s.pnl, 2) desc) as rank,
             s.nickname, round(s.pnl, 2) as pnl, s.trades, s.user_id = owner_id as mine
      from coinframe_private.standings s join auth.users u on u.id = s.user_id
      where s.nickname is not null and u.deleted_at is null and not u.is_anonymous
    ), leaders as (select * from ranked order by rank, nickname limit 50)
    select jsonb_build_object(
      'total', (select count(*) from ranked),
      'rows', coalesce((select jsonb_agg(l order by l.rank, l.nickname) from leaders l), '[]'::jsonb),
      'me', (select to_jsonb(r) from ranked r where r.mine)
    )
  );
end;
$$;

create or replace function public.paper_leaderboard()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select coinframe_board.read_board(); $$;
create or replace function public.join_paper_leaderboard(p_nickname text, p_base uuid)
returns jsonb language sql security invoker set search_path = ''
as $$ select coinframe_board.join_board(p_nickname, p_base); $$;
create or replace function public.leave_paper_leaderboard(p_base uuid)
returns jsonb language sql security invoker set search_path = ''
as $$ select coinframe_board.leave_board(p_base); $$;

revoke all on function coinframe_board.join_board(text,uuid), coinframe_board.leave_board(uuid),
  coinframe_board.read_board(), public.paper_leaderboard(),
  public.join_paper_leaderboard(text,uuid), public.leave_paper_leaderboard(uuid)
  from public, anon, authenticated;
grant execute on function coinframe_board.join_board(text,uuid), coinframe_board.leave_board(uuid),
  coinframe_board.read_board(), public.paper_leaderboard(),
  public.join_paper_leaderboard(text,uuid), public.leave_paper_leaderboard(uuid)
  to authenticated;
commit;
