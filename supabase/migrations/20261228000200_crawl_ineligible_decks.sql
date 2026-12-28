-- Rollback: drop public.crawl_ineligible_decks, public.crawl_set_ineligible and archidekt.ineligible_decks, and take
-- ineligibleRetryDays out of app_config.archidekt. The crawl then asks for every ineligible deck on every visit again.
--
-- The deck crawl remembers the decks it turned down (owner, 2026-12-28). A commander's list also shows decks that are
-- not public 100-card Commander decks. Nothing was stored for them, so each visit asked for them again: about 6% of
-- the crawl's requests in the two weeks to 2026-12-28.

create table archidekt.ineligible_decks (
  source_deck_id    text primary key,
  reason            text not null,
  listed_updated_at timestamptz,
  checked_at        timestamptz not null default now()
);
comment on table archidekt.ineligible_decks is
  'Decks the crawl fetched and turned down. It steps over them for app_config.archidekt.ineligibleRetryDays, unless the list shows an edit since. Written only by the crawl; a row past its wait is removed.';
comment on column archidekt.ineligible_decks.reason is
  'Why the deck did not qualify, in the adapter''s words (services/search-api/internal/archidekt/deck.go, disqualify).';
comment on column archidekt.ineligible_decks.listed_updated_at is
  'The deck''s update time as the list showed it when it was checked; null when the list did not say.';

alter table archidekt.ineligible_decks enable row level security;
revoke all on archidekt.ineligible_decks from public, anon, authenticated;
grant select, insert, update, delete on archidekt.ineligible_decks to service_role;

update public.app_config
   set value = value || '{"ineligibleRetryDays": 90}'::jsonb,
       updated_at = now()
 where key = 'archidekt'
   and not value ? 'ineligibleRetryDays';

-- Of the given decks, the ones turned down and still inside their wait: {deck id: {"listedUpdatedAt": time or null}}.
-- The crawl compares the time with the list's, so an edited deck is asked for again at once. A source without the table
-- has none.
create function public.crawl_ineligible_decks(p_source text, p_ids text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  default_retry_days constant int := 90;
  v_retry interval := make_interval(days => coalesce(
    (select (a.value->>'ineligibleRetryDays')::int from public.app_config a where a.key = p_source), default_retry_days));
  v_result jsonb;
begin
  -- crawl.state's check constraint names the crawl's sources, so this also keeps the table name below to one of them.
  if not exists (select 1 from crawl.state s where s.source = p_source)
     or to_regclass(format('%I.ineligible_decks', p_source)) is null then
    return '{}'::jsonb;
  end if;
  execute format($sql$
    select jsonb_object_agg(d.source_deck_id, jsonb_build_object('listedUpdatedAt', d.listed_updated_at))
      from %I.ineligible_decks d
     where d.source_deck_id = any($1) and d.checked_at > now() - $2
  $sql$, p_source) into v_result using p_ids, v_retry;
  return coalesce(v_result, '{}'::jsonb);
end;
$$;

-- Records that a deck was turned down, and why. A null reason says it qualifies now, and forgets it. Rows past their
-- wait go too: such a deck is asked for again whether its row is there or not.
create function public.crawl_set_ineligible(p_source text, p_deck_id text, p_reason text, p_listed_updated_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  default_retry_days constant int := 90;
  v_retry interval := make_interval(days => coalesce(
    (select (a.value->>'ineligibleRetryDays')::int from public.app_config a where a.key = p_source), default_retry_days));
begin
  if not exists (select 1 from crawl.state s where s.source = p_source)
     or to_regclass(format('%I.ineligible_decks', p_source)) is null then
    return;
  end if;
  if p_reason is null then
    execute format('delete from %I.ineligible_decks where source_deck_id = $1', p_source) using p_deck_id;
    return;
  end if;
  execute format($sql$
    insert into %I.ineligible_decks as d (source_deck_id, reason, listed_updated_at)
    values ($1, $2, $3)
    on conflict (source_deck_id) do update
      set reason = excluded.reason, listed_updated_at = excluded.listed_updated_at, checked_at = now()
  $sql$, p_source) using p_deck_id, p_reason, p_listed_updated_at;
  execute format('delete from %I.ineligible_decks where checked_at <= now() - $1', p_source) using v_retry;
end;
$$;

revoke all on function public.crawl_ineligible_decks(text, text[]) from public, anon, authenticated;
grant execute on function public.crawl_ineligible_decks(text, text[]) to service_role;
revoke all on function public.crawl_set_ineligible(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.crawl_set_ineligible(text, text, text, timestamptz) to service_role;
