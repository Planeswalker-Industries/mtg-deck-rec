-- The printing each saved deck card shows (contract v51): the list's printing first, else the saver's collection
-- printing (zoom choice, else most valuable), else the one stored before; copies carry it. Runs in a transaction and
-- rolls back, so it leaves nothing behind. Any failed check raises at the end.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;
create temp table fx (card_id integer, p1 uuid, p2 uuid, p3 uuid, other_card integer, other_printing uuid);
grant all on fx to authenticated, anon;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('dddddddd-0000-4000-8000-000000000021', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dp-owner@test.invalid', '', now(), now()),
  ('dddddddd-0000-4000-8000-000000000022', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dp-other@test.invalid', '', now(), now());

-- Sol Ring with three of its printings, and Arcane Signet with one (a printing of another card).
insert into fx
select c.id, p[1], p[2], p[3], o.id, op.id
from public.cards c
cross join lateral (select array_agg(x.id order by x.id) as p from (select id from public.printings where card_id = c.id and deleted_at is null order by id limit 3) x) ps(p)
cross join lateral (select id from public.cards where name = 'Arcane Signet' and deleted_at is null limit 1) o
cross join lateral (select id from public.printings where card_id = o.id and deleted_at is null limit 1) op
where c.name = 'Sol Ring' and c.deleted_at is null
limit 1;
select chk('fixture found three Sol Ring printings', (select p3 is not null and other_printing is not null from fx));

-- Prices fixed for the test: p2 is the most valuable nonfoil, p3 foil is worth less than p2.
update public.printings set usd = 1, usd_foil = null where id = (select p1 from fx);
update public.printings set usd = 9, usd_foil = null where id = (select p2 from fx);
update public.printings set usd = 1, usd_foil = 3 where id = (select p3 from fx);

-- The owner has p1 (two copies), p2 and p3 foil.
insert into public.collection_items (user_id, card_id, printing_id, finish, condition, lang, quantity)
select 'dddddddd-0000-4000-8000-000000000021', f.card_id, x.printing_id, x.finish, 'NM', 'en', x.quantity
from fx f cross join lateral (values (f.p1, 'nonfoil', 2), (f.p2, 'nonfoil', 1), (f.p3, 'foil', 1)) x (printing_id, finish, quantity);

-- === the owner ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"dddddddd-0000-4000-8000-000000000021"}';

select public.save_deck(null, 'Printing Deck', jsonb_build_array(
  jsonb_build_object('cardId', card_id, 'quantity', 1, 'section', 'main'),
  jsonb_build_object('cardId', other_card, 'quantity', 1, 'section', 'main')
)) as deck_a from fx \gset

select chk('an owned card takes the most valuable printing owned',
  (select printing_id = (select p2 from fx) and not printing_from_list from public.deck_cards where deck_id = :'deck_a' and card_id = (select card_id from fx)));
select chk('an unowned card has no printing',
  (select printing_id is null from public.deck_cards where deck_id = :'deck_a' and card_id = (select other_card from fx)));

-- The zoom choice wins while it's owned.
reset role;
insert into public.collection_printing_choices (user_id, card_id, printing_id, finish)
select 'dddddddd-0000-4000-8000-000000000021', card_id, p3, 'foil' from fx;
set local role authenticated;
select public.save_deck(:'deck_a', 'Printing Deck', jsonb_build_array(
  jsonb_build_object('cardId', card_id, 'quantity', 1, 'section', 'main'),
  jsonb_build_object('cardId', other_card, 'quantity', 1, 'section', 'main')
)) from fx;
select chk('the collection zoom choice wins on re-save',
  (select printing_id = (select p3 from fx) from public.deck_cards where deck_id = :'deck_a' and card_id = (select card_id from fx)));

-- The list's printing wins over the collection; a printing of another card is ignored.
select public.save_deck(:'deck_a', 'Printing Deck', jsonb_build_array(
  jsonb_build_object('cardId', card_id, 'quantity', 1, 'section', 'main', 'printingId', p1),
  jsonb_build_object('cardId', other_card, 'quantity', 1, 'section', 'main', 'printingId', p2)
)) from fx;
select chk('a listed printing wins and is marked from the list',
  (select printing_id = (select p1 from fx) and printing_from_list from public.deck_cards where deck_id = :'deck_a' and card_id = (select card_id from fx)));
select chk('a printing of another card is ignored',
  (select printing_id is null and not printing_from_list from public.deck_cards where deck_id = :'deck_a' and card_id = (select other_card from fx)));

-- A save that doesn't carry the list's printings (no key) keeps the listed one.
select public.save_deck(:'deck_a', 'Printing Deck', jsonb_build_array(
  jsonb_build_object('cardId', card_id, 'quantity', 1, 'section', 'main'),
  jsonb_build_object('cardId', other_card, 'quantity', 1, 'section', 'main')
)) from fx;
select chk('a save without the list keeps the listed printing',
  (select printing_id = (select p1 from fx) and printing_from_list from public.deck_cards where deck_id = :'deck_a' and card_id = (select card_id from fx)));

-- The list stops naming it (key present, null): the collection's printing comes back.
select public.save_deck(:'deck_a', 'Printing Deck', jsonb_build_array(
  jsonb_build_object('cardId', card_id, 'quantity', 1, 'section', 'main', 'printingId', null),
  jsonb_build_object('cardId', other_card, 'quantity', 1, 'section', 'main', 'printingId', null)
)) from fx;
select chk('a dropped list printing gives way to the collection',
  (select printing_id = (select p3 from fx) and not printing_from_list from public.deck_cards where deck_id = :'deck_a' and card_id = (select card_id from fx)));

-- The card leaves the collection: the stored printing stays.
reset role;
delete from public.collection_items where user_id = 'dddddddd-0000-4000-8000-000000000021';
set local role authenticated;
select public.save_deck(:'deck_a', 'Printing Deck', jsonb_build_array(
  jsonb_build_object('cardId', card_id, 'quantity', 1, 'section', 'main'),
  jsonb_build_object('cardId', other_card, 'quantity', 1, 'section', 'main')
)) from fx;
select chk('a card no longer owned keeps its stored printing',
  (select printing_id = (select p3 from fx) from public.deck_cards where deck_id = :'deck_a' and card_id = (select card_id from fx)));

select public.duplicate_deck(:'deck_a', null) as deck_dup \gset
select chk('duplicate_deck carries the printing',
  (select printing_id = (select p3 from fx) from public.deck_cards where deck_id = :'deck_dup' and card_id = (select card_id from fx)));

do $$ begin
  perform public.collection_shown_printings('dddddddd-0000-4000-8000-000000000021', array[1]);
  insert into t values ('players cannot call collection_shown_printings', false, 'no error raised');
exception when insufficient_privilege then
  insert into t values ('players cannot call collection_shown_printings', true, sqlerrm);
end $$;

-- === another player copies the public deck ===
set local request.jwt.claims = '{"sub":"dddddddd-0000-4000-8000-000000000022"}';
select id as deck_copy from public.copy_deck(:'deck_a') \gset
select chk('copy_deck carries the printing',
  (select printing_id = (select p3 from fx) from public.deck_cards where deck_id = :'deck_copy' and card_id = (select card_id from fx)));
select chk('another player reads the printing on a public deck',
  (select printing_id = (select p3 from fx) from public.deck_cards where deck_id = :'deck_a' and card_id = (select card_id from fx)));

reset role;
select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
do $$ begin
  if exists (select 1 from t where not ok) then
    raise exception 'deck-card-printings: % check(s) failed', (select count(*) from t where not ok);
  end if;
end $$;

rollback;
