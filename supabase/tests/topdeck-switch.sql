-- The TopDeck switch (20261229000200_topdeck_switch_queue.sql): it queues every commander TopDeck's decks belong to for its
-- stats, one already waiting for its scores alone included. Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values ('aaaaaaaa-0000-4000-8000-0000000000f3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ts-admin@test.invalid', '', now(), now());
insert into public.platform_admins (user_id, note) values ('aaaaaaaa-0000-4000-8000-0000000000f3', 'test admin');

select (select id from public.cards where slug = 'liesa-forgotten-archangel') as liesa,
       (select id from public.cards where slug = 'thrasios-triton-hero') as thrasios,
       (select id from public.cards where slug = 'sol-ring') as sol \gset

-- Only the two commanders below hold TopDeck decks, and the switch starts off.
delete from corpus.decks where source = 'topdeck';
insert into corpus.decks (source, source_deck_id, commander_card_ids, color_identity, card_ids, basic_lands, updated_month, content_hash)
values ('topdeck', 'zz-switch-a', array[:liesa], 20, array[:sol], 30, '2026-12-01', '\x0a'),
       ('topdeck', 'zz-switch-b', array[:thrasios], 10, array[:sol], 30, '2026-12-01', '\x0b');
update public.app_config set value = jsonb_set(value, '{countTopdeckDecks}', 'false') where key = 'corpus';
delete from corpus.dirty_commanders;
-- Liesa's EDHREC page moved: she waits for her scores alone.
insert into corpus.dirty_commanders (commander_1, commander_2, needs_stats) values (:liesa, 0, false);
select seq as waiting from corpus.dirty_commanders \gset

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000f3"}';
select public.admin_set_topdeck_counted(true) as switched \gset
reset role;

select chk('the switch asks for the stats of a commander already queued for its scores',
  (select needs_stats and seq > :waiting from corpus.dirty_commanders where commander_1 = :liesa and commander_2 = 0));
select chk('and queues the others',
  (select needs_stats from corpus.dirty_commanders where commander_1 = :thrasios and commander_2 = 0)
  and (select count(*) from corpus.dirty_commanders) = 2);

rollback;
