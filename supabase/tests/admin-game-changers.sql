-- The Game Changer admin functions (T141): refused to everyone but a platform admin; add, recategorise and remove
-- write the list, the audit log and cards.game_changer together; mismatches with Scryfall's flag read both ways.
-- Synthetic cards only. Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('eeeeeeee-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gc-admin@test.invalid', '', now(), now()),
  ('eeeeeeee-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gc-player@test.invalid', '', now(), now());

delete from public.platform_admins;
insert into public.platform_admins (user_id, note) values ('eeeeeeee-0000-4000-8000-000000000001', 'game changer test admin');

-- Card a: on nobody's list. Card b: flagged by Scryfall only.
insert into public.cards (oracle_id, name, name_normalized, slug, layout, mana_value, type_line, color_identity,
  is_basic_land, can_be_commander, legal_commander, legalities, is_digital_only, scryfall_uri, content_hash, scryfall_game_changer)
select gen_random_uuid(), n, n, n, 'normal', 1, 'Artifact', 0, false, false, 'legal', '{}', false, 'https://example.test', '\x00',
  n = 'zz-gc-admin-b'
from unnest(array['zz-gc-admin-a', 'zz-gc-admin-b']) as n;
select (select id from public.cards where slug = 'zz-gc-admin-a') as a, (select id from public.cards where slug = 'zz-gc-admin-b') as b \gset

-- === signed out ===
set local role anon;
do $$
begin
  perform public.admin_game_changers();
  perform chk('anon cannot read the list', false, 'it answered');
exception when others then
  perform chk('anon cannot read the list', true, sqlerrm);
end $$;
reset role;

-- === a signed-in player who is not an admin ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000002"}';
do $$
begin
  perform public.admin_game_changers();
  perform chk('a non-admin cannot read the list', false, 'it answered');
exception when insufficient_privilege then
  perform chk('a non-admin cannot read the list', true, sqlerrm);
end $$;
do $$
begin
  perform public.admin_set_game_changer((select id from public.cards where slug = 'zz-gc-admin-a'), 'tutors');
  perform chk('a non-admin cannot edit the list', false, 'it answered');
exception when insufficient_privilege then
  perform chk('a non-admin cannot edit the list', true, sqlerrm);
end $$;
reset role;
select chk('the refused edit wrote nothing', not exists (select 1 from public.game_changer_cards where card_id = :a));

-- === the admin ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000001"}';

select public.admin_game_changers() as before_list \gset
select chk('the list names every category', jsonb_array_length(:'before_list'::jsonb -> 'categories') = 5);
select chk('a card flagged by Scryfall alone is a mismatch', (:'before_list'::jsonb -> 'scryfall_only') @> to_jsonb(:b));
select chk('an unflagged card is not', not (:'before_list'::jsonb -> 'scryfall_only') @> to_jsonb(:a));

select chk('adding a card changes the list', public.admin_set_game_changer(:a, 'permanent_fast_mana'));
select chk('adding it again changes nothing', not public.admin_set_game_changer(:a, 'permanent_fast_mana'));
reset role;
select chk('the added card is flagged', (select game_changer from public.cards where id = :a));
select chk('the admin is recorded and the source cleared',
  (select updated_by = 'eeeeeeee-0000-4000-8000-000000000001' and source_url is null from public.game_changer_cards where card_id = :a));
select chk('one audit row for the add',
  (select count(*) from public.audit_log where action = 'admin.game_changer_set' and payload ->> 'card_id' = :'a') = 1);

set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000001"}';
select public.admin_game_changers() as listed \gset
select chk('the listed card reads with its category, editor and Scryfall''s flag',
  (:'listed'::jsonb -> 'cards') @> jsonb_build_array(jsonb_build_object(
    'card_id', :a, 'category_key', 'permanent_fast_mana', 'updated_by_email', 'gc-admin@test.invalid', 'scryfall_game_changer', false)));

select chk('moving it to another category changes the list', public.admin_set_game_changer(:a, 'tutors'));
reset role;
select chk('the category moved', (select category_key from public.game_changer_cards where card_id = :a) = 'tutors');
select chk('the flag stays on', (select game_changer from public.cards where id = :a));
select chk('the move is audited from and to',
  exists (select 1 from public.audit_log where action = 'admin.game_changer_set' and payload ->> 'card_id' = :'a'
          and payload ->> 'from' = 'permanent_fast_mana' and payload ->> 'to' = 'tutors'));

set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000001"}';
do $$
begin
  perform public.admin_set_game_changer((select id from public.cards where slug = 'zz-gc-admin-a'), 'no_such_category');
  perform chk('an unknown category is refused', false, 'it answered');
exception when check_violation then
  perform chk('an unknown category is refused', true, sqlerrm);
end $$;
do $$
begin
  perform public.admin_set_game_changer(-1, 'tutors');
  perform chk('an unknown card is refused', false, 'it answered');
exception when no_data_found then
  perform chk('an unknown card is refused', true, sqlerrm);
end $$;

select chk('removing it changes the list', public.admin_set_game_changer(:a, null));
select chk('removing it again changes nothing', not public.admin_set_game_changer(:a, null));
reset role;
select chk('removal clears the flag', not (select game_changer from public.cards where id = :a));
select chk('one audit row for the removal',
  (select count(*) from public.audit_log where action = 'admin.game_changer_remove' and payload ->> 'card_id' = :'a') = 1);

-- === before the first import: the list is empty and cards.game_changer holds Scryfall's flags ===
delete from public.game_changer_cards;
update public.cards set game_changer = true where id = :b;
set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000001"}';
do $$
begin
  perform public.admin_set_game_changer((select id from public.cards where slug = 'zz-gc-admin-a'), 'tutors');
  perform chk('an edit before the first import is refused', false, 'it answered');
exception when check_violation then
  perform chk('an edit before the first import is refused', true, sqlerrm);
end $$;
reset role;
select chk('the refused edit kept Scryfall''s flags', (select game_changer from public.cards where id = :b));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
