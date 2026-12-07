-- Owned printings on the collection page (v45): entries carry copies per printing and finish, the printing chosen in
-- the zoom, and a shared collection's header art. Choices and art are the owner's alone. Runs in a transaction and
-- rolls back, so it leaves nothing behind.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;
create temp table fixture (label text, card_id integer, printing_id uuid, other_printing_id uuid);
grant all on fixture to authenticated, anon;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('eeeeeeee-0000-4000-8000-000000000011', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'printings-owner@test.invalid', '', now(), now()),
  ('eeeeeeee-0000-4000-8000-000000000012', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'printings-other@test.invalid', '', now(), now());

-- Sol Ring with two of its printings.
insert into fixture
select 'sol', c.id, p1.id, p2.id
from public.cards c
cross join lateral (select p.id from public.printings p where p.card_id = c.id and p.deleted_at is null order by p.id limit 1) p1
cross join lateral (select p.id from public.printings p where p.card_id = c.id and p.deleted_at is null order by p.id offset 1 limit 1) p2
where c.deleted_at is null and c.name = 'Sol Ring'
limit 1;

-- Two of one printing nonfoil, one foil of the other, one matched by name alone.
insert into public.collection_items (user_id, card_id, printing_id, finish, condition, lang, quantity)
select 'eeeeeeee-0000-4000-8000-000000000011', f.card_id, x.printing_id, x.finish, 'NM', 'en', x.quantity
from fixture f
cross join lateral (values (f.printing_id, 'nonfoil', 2), (f.other_printing_id, 'foil', 1), (null::uuid, 'nonfoil', 1)) x (printing_id, finish, quantity);
-- The same printing in another condition folds into the same printing entry.
insert into public.collection_items (user_id, card_id, printing_id, finish, condition, lang, quantity)
select 'eeeeeeee-0000-4000-8000-000000000011', f.card_id, f.printing_id, 'nonfoil', 'LP', 'en', 1 from fixture f;

-- === the owner ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000011"}';
select chk('entry total counts every copy', (public.my_collection_entries() -> 0 ->> 'quantity')::integer = 5);
select chk('three printing entries (conditions folded)', jsonb_array_length(public.my_collection_entries() -> 0 -> 'printings') = 3);
select chk('most copies first',
           (public.my_collection_entries() -> 0 -> 'printings' -> 0 ->> 'quantity')::integer = 3
           and public.my_collection_entries() -> 0 -> 'printings' -> 0 ->> 'printingId' = (select printing_id::text from fixture));
select chk('the name-only copy has no printing',
           exists (select 1 from jsonb_array_elements(public.my_collection_entries() -> 0 -> 'printings') e
                   where e ->> 'printingId' is null and (e ->> 'quantity')::integer = 1));
select chk('no choice yet', public.my_collection_entries() -> 0 -> 'preferred' = 'null'::jsonb);

select public.set_collection_printing_choice((select card_id from fixture), (select other_printing_id from fixture), 'foil');
select chk('the choice comes back',
           public.my_collection_entries() -> 0 -> 'preferred' ->> 'printingId' = (select other_printing_id::text from fixture)
           and public.my_collection_entries() -> 0 -> 'preferred' ->> 'finish' = 'foil');
do $$
begin
  perform public.set_collection_printing_choice((select card_id from fixture), (select other_printing_id from fixture), 'nonfoil');
  perform chk('an unowned finish is refused', false, 'it answered');
exception when others then
  perform chk('an unowned finish is refused', sqlerrm = 'PRINTING_NOT_OWNED', sqlerrm);
end;
$$;
select public.set_collection_printing_choice((select card_id from fixture), null, null);
select chk('a null printing clears the choice', public.my_collection_entries() -> 0 -> 'preferred' = 'null'::jsonb);
select public.set_collection_printing_choice((select card_id from fixture), (select printing_id from fixture), 'nonfoil');

select chk('no art yet', public.my_collection_art() is null);
select public.set_my_collection_art((select card_id from fixture), (select printing_id from fixture));
select chk('the art comes back', (public.my_collection_art() ->> 'cardId')::integer = (select card_id from fixture));
do $$
begin
  perform public.set_my_collection_art((select id from public.cards where name = 'Arcane Signet' and deleted_at is null limit 1), null);
  perform chk('an unowned art card is refused', false, 'it answered');
exception when others then
  perform chk('an unowned art card is refused', sqlerrm = 'CARD_NOT_OWNED', sqlerrm);
end;
$$;
select chk('cannot read the choices table', not has_table_privilege('authenticated', 'public.collection_printing_choices', 'select'));
select chk('cannot read the settings table', not has_table_privilege('authenticated', 'public.collection_settings', 'select'));
select chk('cannot call the inner entries function', not has_function_privilege('authenticated', 'public.collection_entries_of(uuid)', 'execute'));
create temp table codes as select public.set_collection_sharing(true) ->> 'code' as code;
grant all on codes to authenticated, anon;
reset role;

-- === another player ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000012"}';
select chk('another player sees their own (empty) collection', public.my_collection_entries() = '[]'::jsonb);
select chk('another player has no art', public.my_collection_art() is null);
reset role;

-- === signed out, with the link ===
set local role anon;
set local request.jwt.claims = '{}';
select chk('a visitor sees the owner''s printings',
           jsonb_array_length(public.shared_collection((select code from codes)) -> 'entries' -> 0 -> 'printings') = 3);
select chk('a visitor sees the owner''s choice',
           public.shared_collection((select code from codes)) -> 'entries' -> 0 -> 'preferred' ->> 'printingId' = (select printing_id::text from fixture));
select chk('a visitor sees the owner''s art',
           (public.shared_collection((select code from codes)) -> 'art' ->> 'cardId')::integer = (select card_id from fixture));
do $$
begin
  perform public.set_my_collection_art(null, null);
  perform chk('anon cannot set art', false, 'it answered');
exception when others then
  perform chk('anon cannot set art', true, sqlerrm);
end;
$$;
reset role;

select name, case when ok then 'pass' else 'FAIL' end as result, detail from t order by name;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
