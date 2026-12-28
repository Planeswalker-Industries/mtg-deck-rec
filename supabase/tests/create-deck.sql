-- create_deck: a deck made with the id the browser gave it, once however often it is sent, and never public for a
-- moment when the player asked for private. Runs in a transaction and rolls back, so it leaves nothing behind.
-- Two calls at the same moment need two sessions, so they are not covered here.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@test.invalid', '', now(), now()),
  ('22222222-2222-2222-2222-222222222222', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@test.invalid', '', now(), now());

-- The ids a browser would make, and the lists it would send.
create temp table f as select
  'aaaaaaaa-0000-4000-8000-000000000001'::uuid as open_deck,
  'aaaaaaaa-0000-4000-8000-000000000002'::uuid as hidden_deck,
  'aaaaaaaa-0000-4000-8000-000000000003'::uuid as refused_deck,
  'aaaaaaaa-0000-4000-8000-000000000004'::uuid as copied_deck,
  'aaaaaaaa-0000-4000-8000-000000000005'::uuid as last_deck,
  (select id from public.cards where slug = 'sol-ring' and deleted_at is null) as ring,
  (select id from public.cards where slug = 'arcane-signet' and deleted_at is null) as signet,
  (select jsonb_agg(jsonb_build_object('cardId', id, 'quantity', 1, 'section', section)) from (
    select id, case slug when 'liesa-forgotten-archangel' then 'commander' else 'main' end as section
    from public.cards
    where slug in ('liesa-forgotten-archangel', 'sol-ring', 'arcane-signet') and deleted_at is null
  ) c) as cards;
grant select on f to authenticated, anon;
select chk('fixtures resolve', (select ring is not null and signet is not null and jsonb_array_length(cards) = 3 from f));

-- What a refused call says, or null when it wasn't refused.
create or replace function pg_temp.refusal(p_id uuid, p_name text, p_public boolean, p_budget jsonb default null) returns text
language plpgsql as $$
begin
  perform public.create_deck(p_id, p_public, p_name, (select cards from f), p_budget => p_budget);
  return null;
exception when others then
  return sqlerrm;
end $$;

-- === who may run it ===
select chk('signed-in players may run it, anon may not',
  has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
from pg_proc p where p.proname = 'create_deck' and p.pronamespace = 'public'::regnamespace;
set local role authenticated;
select chk('signed out it is refused', r = 'NOT_SIGNED_IN', r) from (select pg_temp.refusal(open_deck, 'Deck', true) as r from f) x;

-- === player A ===
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';

select chk('the deck has the id it was given',
  public.create_deck(open_deck, true, '  Liesa  ', cards, 3::smallint, '{"curve": "ignore"}'::jsonb, '{"cardCapUsd": 5}'::jsonb, true) = open_deck)
from f;
select chk('everything save_deck keeps is kept',
  d.name = 'Liesa' and d.is_public and d.bracket = 3 and d.competitive and d.card_count = 3 and d.commander_1 is not null
    and d.stat_choices = '{"curve": "ignore"}'::jsonb and char_length(d.code) >= 8,
  to_jsonb(d)::text)
from f join public.decks d on d.id = f.open_deck;
select chk('its cards are stored', count(*) = 3) from f join public.deck_cards dc on dc.deck_id = f.open_deck;
reset role; -- a budget is read through its owner's functions only
select chk('its budget is stored', count(*) = 1) from f join public.deck_budgets b on b.deck_id = f.open_deck where b.card_cap_usd = 5;
set local role authenticated;

create temp table first_code as select d.code from public.decks d join f on f.open_deck = d.id;
select public.create_deck(open_deck, true, 'Liesa again',
  (select jsonb_agg(e) from jsonb_array_elements(cards) e where (e ->> 'cardId')::int <> signet)) from f;
select chk('the same id again updates the one deck',
  (select count(*) = 1 from public.decks where user_id = '11111111-1111-1111-1111-111111111111')
    and d.name = 'Liesa again' and d.card_count = 2 and d.bracket = 3 and d.code = (select code from first_code))
from f join public.decks d on d.id = f.open_deck;

-- === private ===
select public.create_deck(hidden_deck, false, 'Hidden', cards) from f;
select chk('a new deck asked for as private is private', not d.is_public) from f join public.decks d on d.id = f.hidden_deck;
select public.create_deck(hidden_deck, true, 'Hidden', cards) from f;
select chk('a repeat asking for public leaves it private', not d.is_public) from f join public.decks d on d.id = f.hidden_deck;
select public.create_deck(hidden_deck, false, 'Hidden', cards) from f;
select chk('a repeat asking for private keeps it private', not d.is_public) from f join public.decks d on d.id = f.hidden_deck;
select public.create_deck(open_deck, false, 'Liesa', cards) from f;
select chk('a repeat asking for private hides a public deck', not d.is_public) from f join public.decks d on d.id = f.open_deck;

-- === refusals leave nothing ===
select chk('a blank name is refused', r = 'DECK_NAME_REQUIRED', r) from (select pg_temp.refusal(refused_deck, '   ', true) as r from f) x;
select chk('a bad budget is refused', r = 'INVALID_BUDGET', r)
from (select pg_temp.refusal(refused_deck, 'Deck', true, '{"spendUsd": -1}'::jsonb) as r from f) x;
select chk('a refused save leaves no deck', count(*) = 0) from f join public.decks d on d.id = f.refused_deck;
do $$ begin
  perform public.save_deck((select refused_deck from f), 'Back from the dead', (select cards from f));
  insert into t values ('save_deck refuses an id that is not there', false, 'no error raised');
exception when others then
  insert into t values ('save_deck refuses an id that is not there', sqlerrm = 'DECK_NOT_FOUND', sqlerrm);
end $$;

-- === player B and A's ids ===
select public.create_deck(copied_deck, true, 'Shared', cards) from f;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select chk('another player''s private deck is not found', r = 'DECK_NOT_FOUND', r) from (select pg_temp.refusal(hidden_deck, 'Mine', true) as r from f) x;
select chk('another player''s public deck is not found', r = 'DECK_NOT_FOUND', r) from (select pg_temp.refusal(copied_deck, 'Mine', true) as r from f) x;
select chk('nor can it be hidden', r = 'DECK_NOT_FOUND', r) from (select pg_temp.refusal(copied_deck, 'Mine', false) as r from f) x;
select c.id from f, public.copy_deck(f.copied_deck) c;
reset role;
select chk('A''s decks are untouched',
  count(*) = 2 and bool_and(d.user_id = '11111111-1111-1111-1111-111111111111' and d.name in ('Hidden', 'Shared') and d.is_public = (d.name = 'Shared')))
from f join public.decks d on d.id in (f.hidden_deck, f.copied_deck);

-- A deck others copied stays public, by set_deck_visibility's rule, so the save says so rather than claim it is hidden.
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select chk('a deck others copied is not hidden by a repeat', r = 'PUBLIC_LOCKED', r)
from (select pg_temp.refusal(copied_deck, 'Shared', false) as r from f) x;

-- === the deck limit, lowered rather than reached: A has three decks ===
reset role;
update public.app_config set value = value || '{"maxDecks": 4}'::jsonb where key = 'decks';
set local role authenticated;
select chk('the last deck under the limit is made', r is null, r) from (select pg_temp.refusal(last_deck, 'Fourth', true) as r from f) x;
select chk('one past it is refused', r = 'TOO_MANY_DECKS', r) from (select pg_temp.refusal(refused_deck, 'Fifth', true) as r from f) x;
select chk('and leaves no deck', count(*) = 0) from f join public.decks d on d.id = f.refused_deck;
select chk('a repeat at the limit is no new deck', r is null, r) from (select pg_temp.refusal(last_deck, 'Fourth again', true) as r from f) x;

reset role;
select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
