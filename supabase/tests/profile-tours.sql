-- Tutorials kept with the account (20261223000300_profile_tours.sql): a signed-in player adds finished tours and sets
-- the Tutorials switch on their own profile only; signed out, nobody can; a write that changes nothing leaves the row
-- alone; turning tutorials on empties the seen list; bad ids are refused. Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('eeeeeeee-0000-4000-8000-000000000031', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tours-a@test.invalid', '', now(), now()),
  ('eeeeeeee-0000-4000-8000-000000000032', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tours-b@test.invalid', '', now(), now());
-- now() stands still in a transaction, so a write shows as updated_at leaving this mark.
update public.profiles set updated_at = '2026-01-01' where id::text like 'eeeeeeee-0000-4000-8000-00000000003%';

select chk('a new account has seen nothing and never set the switch',
  (select tours_seen = '{}' and tours_on is null from public.profiles where id = 'eeeeeeee-0000-4000-8000-000000000031'));

-- === signed out ===
set local role anon;
do $$
begin
  perform public.add_my_tours_seen(array['add']);
  perform chk('signed out, nobody adds a tour', false, 'it answered');
exception when insufficient_privilege then
  perform chk('signed out, nobody adds a tour', true, sqlerrm);
end $$;
do $$
begin
  perform public.set_my_tours_on(true);
  perform chk('signed out, nobody sets the switch', false, 'it answered');
exception when insufficient_privilege then
  perform chk('signed out, nobody sets the switch', true, sqlerrm);
end $$;
do $$
begin
  perform tours_seen from public.profiles;
  perform chk('signed out, profiles stay closed', false, 'it answered');
exception when insufficient_privilege then
  perform chk('signed out, profiles stay closed', true, sqlerrm);
end $$;
reset role;

-- === player A ===
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"eeeeeeee-0000-4000-8000-000000000031","role":"authenticated"}', true);
select public.add_my_tours_seen(array['cut', 'add', 'add']);
select chk('tours are added once each', (select tours_seen from public.profiles) = array['add', 'cut'],
  (select tours_seen::text from public.profiles));
select chk('a player reads one profile, their own', (select count(*) from public.profiles) = 1);
do $$
begin
  update public.profiles set tours_seen = '{}';
  perform chk('the column takes no direct write', false, 'it answered');
exception when insufficient_privilege then
  perform chk('the column takes no direct write', true, sqlerrm);
end $$;
do $$
begin
  perform public.add_my_tours_seen(array['Not a tour!']);
  perform chk('a bad id is refused', false, 'it answered');
exception when check_violation then
  perform chk('a bad id is refused', true, sqlerrm);
end $$;
do $$
begin
  perform public.add_my_tours_seen(array(select 'tour-' || n from generate_series(1, 63) n));
  perform chk('the list is bounded', false, 'it answered');
exception when check_violation then
  perform chk('the list is bounded', true, sqlerrm);
end $$;
do $$
begin
  perform public.set_my_tours_on(null);
  perform chk('the switch is on or off', false, 'it answered');
exception when check_violation then
  perform chk('the switch is on or off', true, sqlerrm);
end $$;
reset role;

update public.profiles set updated_at = '2026-01-01' where id = 'eeeeeeee-0000-4000-8000-000000000031';
set local role authenticated;
select public.add_my_tours_seen(array['add']);
select public.add_my_tours_seen(array[]::text[]);
select chk('a tour already there writes nothing', (select updated_at from public.profiles) = '2026-01-01');
select public.set_my_tours_on(false);
select chk('off keeps the list', (select tours_on = false and tours_seen = array['add', 'cut'] from public.profiles));
select public.set_my_tours_on(true);
select chk('on again empties the list', (select tours_on and tours_seen = '{}' from public.profiles));
reset role;
update public.profiles set updated_at = '2026-01-01' where id = 'eeeeeeee-0000-4000-8000-000000000031';
set local role authenticated;
select public.set_my_tours_on(true);
select chk('the switch where it was writes nothing', (select updated_at from public.profiles) = '2026-01-01');
reset role;

select chk('another player''s profile is untouched',
  (select tours_seen = '{}' and tours_on is null and updated_at = '2026-01-01'
     from public.profiles where id = 'eeeeeeee-0000-4000-8000-000000000032'));

select name, ok, detail from t order by ok, name;
do $$
begin
  if exists (select 1 from t where not ok) then raise exception 'profile-tours: a check failed'; end if;
end $$;
rollback;
