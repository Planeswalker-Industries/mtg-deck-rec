-- The site alert (admin_set_site_alert): refused to everyone but a platform admin; sets, validates and clears the
-- public site_alert row, readable by anyone through get_public_config; every change is audited. Runs in a transaction
-- and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('eeeeeeee-0000-4000-8000-000000000011', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'alert-admin@test.invalid', '', now(), now()),
  ('eeeeeeee-0000-4000-8000-000000000012', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'alert-player@test.invalid', '', now(), now());

delete from public.platform_admins;
insert into public.platform_admins (user_id, note) values ('eeeeeeee-0000-4000-8000-000000000011', 'site alert test admin');
update public.app_config set value = '{"level": null, "text": "", "setAt": null}' where key = 'site_alert';

-- === signed out ===
set local role anon;
do $$
begin
  perform public.admin_set_site_alert('error', 'Signed-out alert');
  perform chk('anon cannot set the alert', false, 'it answered');
exception when others then
  perform chk('anon cannot set the alert', true, sqlerrm);
end $$;
reset role;

-- === a signed-in player who is not an admin ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000012"}';
do $$
begin
  perform public.admin_set_site_alert('error', 'Player alert');
  perform chk('a non-admin cannot set the alert', false, 'it answered');
exception when insufficient_privilege then
  perform chk('a non-admin cannot set the alert', true, sqlerrm);
end $$;
reset role;
select chk('the refused calls left no alert', (select value ->> 'text' from public.app_config where key = 'site_alert') = '');

-- === a platform admin ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000011"}';
select chk('an admin sets an alert, trimmed',
  (select public.admin_set_site_alert('warning', '  Search is slow tonight  ') ->> 'text') = 'Search is slow tonight');
do $$
begin
  perform public.admin_set_site_alert('warning', repeat('x', 121));
  perform chk('121 characters are refused', false, 'it answered');
exception when check_violation then
  perform chk('121 characters are refused', true, sqlerrm);
end $$;
do $$
begin
  perform public.admin_set_site_alert('info', 'Unknown level');
  perform chk('an unknown level is refused', false, 'it answered');
exception when check_violation then
  perform chk('an unknown level is refused', true, sqlerrm);
end $$;
select chk('120 characters are allowed', (select public.admin_set_site_alert('ok', repeat('y', 120)) ->> 'level') = 'ok');
reset role;

set local role anon;
select chk('anyone reads the alert', (select public.get_public_config('site_alert') ->> 'text') = repeat('y', 120));
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000011"}';
select chk('an empty text clears it', (select public.admin_set_site_alert('ok', '') ->> 'level') is null);
reset role;
select chk('cleared, it stores no text', (select value ->> 'text' from public.app_config where key = 'site_alert') = '');
select chk('every change was audited',
  (select count(*) from public.audit_log where actor = 'eeeeeeee-0000-4000-8000-000000000011' and action like 'admin.site_alert_%') = 3,
  (select string_agg(action, ', ') from public.audit_log where action like 'admin.site_alert_%'));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
