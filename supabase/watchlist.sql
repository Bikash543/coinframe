-- Run once in the SQL editor of the Supabase project dedicated to the app.
-- Reapplying this script preserves existing watchlists.
begin;

create table if not exists public.watchlists (
  user_id uuid primary key references auth.users(id) on delete cascade,
  symbols text[] not null default '{}',
  constraint watchlist_symbol_limit check (
    cardinality(symbols) <= 500 and
    coalesce(array_ndims(symbols), 1) = 1 and
    array_position(symbols, null) is null and
    (cardinality(symbols) = 0 or array_to_string(symbols, ',') ~ '^[A-Z0-9]{1,16}(,[A-Z0-9]{1,16})*$')
  )
);

alter table public.watchlists enable row level security;
revoke all on table public.watchlists from public, anon, authenticated;
grant select, insert on public.watchlists to authenticated;
grant update (symbols) on public.watchlists to authenticated;

drop policy if exists read_own_watchlist on public.watchlists;
create policy read_own_watchlist on public.watchlists for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists insert_own_watchlist on public.watchlists;
create policy insert_own_watchlist on public.watchlists for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists edit_own_watchlist on public.watchlists;
create policy edit_own_watchlist on public.watchlists for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Lock only the signed-in user's row. Repeated requests replay the same selection,
-- and changing a symbol never replaces unrelated changes from another device.
create or replace function public.sync_watchlist(
  p_owner uuid, p_initial text[], p_add text[], p_remove text[]
) returns text[]
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_list text[];
begin
  if auth.uid() is null or auth.uid() is distinct from p_owner then
    raise exception 'Sign in to access this watchlist' using errcode = '42501';
  end if;

  insert into public.watchlists (user_id, symbols) values (p_owner, p_initial)
    on conflict (user_id) do nothing;

  select symbols into current_list from public.watchlists
    where user_id = p_owner for update;

  if cardinality(p_add) > 0 or cardinality(p_remove) > 0 then
    current_list := array(
      select symbol from unnest(current_list || p_add) with ordinality as items(symbol, idx)
      where not (symbol = any(p_remove))
      group by symbol order by min(idx)
    );
    update public.watchlists set symbols = current_list where user_id = p_owner;
  end if;

  return current_list;
end;
$$;

revoke all on function public.sync_watchlist(uuid,text[],text[],text[]) from public, anon;
grant execute on function public.sync_watchlist(uuid,text[],text[],text[]) to authenticated;

commit;
