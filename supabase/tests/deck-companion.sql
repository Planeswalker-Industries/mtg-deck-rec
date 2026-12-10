-- Saved decks keep the companion (T126): save_deck stores at most one 'companion' row beside the 100, writes only the
-- rows that change, and leaves the companion out of the deck's card count. The original snapshot keeps it too.
-- Needs the local catalog. Runs in a transaction and rolls back, so it leaves nothing behind.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@test.invalid', '', now(), now());

select
  (select id from public.cards where slug = 'alesha-who-smiles-at-death' and deleted_at is null) as cmd,
  (select id from public.cards where slug = 'lurrus-of-the-dream-den' and deleted_at is null) as lurrus,
  (select id from public.cards where slug = 'kaheera-the-orphanguard' and deleted_at is null) as kaheera,
  (select id from public.cards where slug = 'sol-ring' and deleted_at is null) as c1,
  (select id from public.cards where slug = 'arcane-signet' and deleted_at is null) as c2
\gset
select chk('fixtures resolve', :cmd is not null and :lurrus is not null and :kaheera is not null and :c1 is not null and :c2 is not null);

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';

-- === a deck with a companion ===
select public.save_deck(null, 'Alesha and Lurrus',
  jsonb_build_array(
    jsonb_build_object('cardId', :cmd, 'quantity', 1, 'section', 'commander'),
    jsonb_build_object('cardId', :lurrus, 'quantity', 1, 'section', 'companion'),
    jsonb_build_object('cardId', :c1, 'quantity', 1, 'section', 'main'),
    jsonb_build_object('cardId', :c2, 'quantity', 1, 'section', 'main')
  ), null) as deck
\gset

select chk('the companion is kept in its own section',
  (select count(*) = 1 from public.deck_cards where deck_id = :'deck' and section = 'companion' and card_id = :lurrus and quantity = 1));
select chk('the commander and the 99 are kept as before',
  (select count(*) = 1 from public.deck_cards where deck_id = :'deck' and section = 'commander' and card_id = :cmd)
  and (select count(*) = 2 from public.deck_cards where deck_id = :'deck' and section = 'main'));
select chk('the companion is no commander',
  (select commander_1 = :cmd and commander_2 is null from public.decks where id = :'deck'));
select chk('the card count leaves the companion out (it is beside the 100)',
  (select card_count = 3 from public.decks where id = :'deck'), (select card_count::text from public.decks where id = :'deck'));

-- === re-saved unchanged: no row rewritten ===
create temp table before_rows on commit drop as
select card_id, section, ctid::text as row_at from public.deck_cards where deck_id = :'deck';
select public.save_deck(:'deck', 'Alesha and Lurrus',
  jsonb_build_array(
    jsonb_build_object('cardId', :cmd, 'quantity', 1, 'section', 'commander'),
    jsonb_build_object('cardId', :lurrus, 'quantity', 1, 'section', 'companion'),
    jsonb_build_object('cardId', :c1, 'quantity', 1, 'section', 'main'),
    jsonb_build_object('cardId', :c2, 'quantity', 1, 'section', 'main')
  ), null);
select chk('an unchanged save rewrites no row',
  (select count(*) = 4 from public.deck_cards dc
     join before_rows b on b.card_id = dc.card_id and b.section = dc.section and b.row_at = dc.ctid::text
   where dc.deck_id = :'deck')
  and (select count(*) = 4 from public.deck_cards where deck_id = :'deck'));

-- === a companion sent with a quantity above one, twice, or alongside another: one row, one copy ===
select public.save_deck(:'deck', 'Alesha and Lurrus',
  jsonb_build_array(
    jsonb_build_object('cardId', :cmd, 'quantity', 1, 'section', 'commander'),
    jsonb_build_object('cardId', :lurrus, 'quantity', 4, 'section', 'Companion'),
    jsonb_build_object('cardId', :lurrus, 'quantity', 1, 'section', 'companion'),
    jsonb_build_object('cardId', :kaheera, 'quantity', 1, 'section', 'companion'),
    jsonb_build_object('cardId', :c1, 'quantity', 1, 'section', 'main'),
    jsonb_build_object('cardId', :c2, 'quantity', 1, 'section', 'main')
  ), null);
select chk('at most one companion row, the first one sent, one copy',
  (select count(*) = 1 from public.deck_cards where deck_id = :'deck' and section = 'companion')
  and (select card_id = :lurrus and quantity = 1 from public.deck_cards where deck_id = :'deck' and section = 'companion'));
select chk('the companion row was left alone, its copy unchanged',
  (select dc.ctid::text = b.row_at from public.deck_cards dc join before_rows b on b.card_id = dc.card_id and b.section = dc.section
   where dc.deck_id = :'deck' and dc.section = 'companion'));

-- === the companion swapped ===
select public.save_deck(:'deck', 'Alesha and Kaheera',
  jsonb_build_array(
    jsonb_build_object('cardId', :cmd, 'quantity', 1, 'section', 'commander'),
    jsonb_build_object('cardId', :kaheera, 'quantity', 1, 'section', 'companion'),
    jsonb_build_object('cardId', :c1, 'quantity', 1, 'section', 'main'),
    jsonb_build_object('cardId', :c2, 'quantity', 1, 'section', 'main')
  ), null);
select chk('swapping the companion replaces its row',
  (select array_agg(card_id) = array[:kaheera] from public.deck_cards where deck_id = :'deck' and section = 'companion'));
select chk('swapping the companion leaves the other rows alone',
  (select count(*) = 3 from public.deck_cards dc
     join before_rows b on b.card_id = dc.card_id and b.section = dc.section and b.row_at = dc.ctid::text
   where dc.deck_id = :'deck'));

-- === loaded back ===
select chk('loading returns the companion with the deck',
  (select jsonb_agg(jsonb_build_object('cardId', card_id, 'section', section, 'quantity', quantity) order by section, card_id)
   from public.deck_cards where deck_id = :'deck')
  = (select jsonb_agg(x order by x ->> 'section', (x ->> 'cardId')::int) from jsonb_array_elements(jsonb_build_array(
      jsonb_build_object('cardId', :cmd, 'section', 'commander', 'quantity', 1),
      jsonb_build_object('cardId', :kaheera, 'section', 'companion', 'quantity', 1),
      jsonb_build_object('cardId', :c1, 'section', 'main', 'quantity', 1),
      jsonb_build_object('cardId', :c2, 'section', 'main', 'quantity', 1))) x));

-- === removed ===
select public.save_deck(:'deck', 'Alesha',
  jsonb_build_array(
    jsonb_build_object('cardId', :cmd, 'quantity', 1, 'section', 'commander'),
    jsonb_build_object('cardId', :c1, 'quantity', 1, 'section', 'main'),
    jsonb_build_object('cardId', :c2, 'quantity', 1, 'section', 'main')
  ), null);
select chk('a save without a companion removes it',
  (select count(*) = 0 from public.deck_cards where deck_id = :'deck' and section = 'companion'));

-- === the original snapshot keeps it ===
select public.save_deck_original(:'deck',
  jsonb_build_array(
    jsonb_build_object('cardId', :cmd, 'quantity', 1, 'section', 'commander'),
    jsonb_build_object('cardId', :lurrus, 'quantity', 1, 'section', 'companion'),
    jsonb_build_object('cardId', :c1, 'quantity', 1, 'section', 'main')
  ));
select chk('the original snapshot keeps the companion',
  (select count(*) = 1 from public.deck_snapshots s, jsonb_array_elements(s.cards) c
   where s.deck_id = :'deck' and c ->> 'section' = 'companion' and (c ->> 'cardId')::int = :lurrus));

-- === the section check ===
reset role;
do $$
begin
  insert into public.deck_cards (deck_id, card_id, section, quantity)
  select d.id, (select id from public.cards where slug = 'sol-ring' and deleted_at is null), 'sideboard', 1
  from public.decks d where d.name = 'Alesha';
  insert into t values ('deck_cards refuses other sections', false, 'no error');
exception when check_violation then
  insert into t values ('deck_cards refuses other sections', true, '');
end $$;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
do $$ begin
  if exists (select 1 from t where not ok) then
    raise exception 'deck-companion: % check(s) failed', (select count(*) from t where not ok);
  end if;
end $$;

rollback;
