-- The admin Settings screen: read and change a few app_config values without a SQL shell.
--
-- Only these, each a whole row or one part of one (`scoring.weights`):
--   worker          the worker's schedule
--   scoring.weights the score components' weights (the rest of scoring stays a migration's job)
--   rate_limits     request budgets per visitor
--   serving_limits  what anonymous callers may ask the serving functions for
--   admin_alerts    the admin email alerts and digest
--
-- The server validates each value's shape and bounds before it calls; this side checks that the setting is one of
-- these, that the value is an object, and that nobody changed it since the editor read it (p_expected), so two admins
-- can't overwrite each other unseen. Every change is audited as `admin.settings` with the value before and after.
-- Readers pick a change up within their cache's minute (config-cache.ts); the worker on its next pass.

-- The settings the screen edits, each a row and the path inside it ('{}' for the whole row).
create function public.admin_settings_paths()
returns table (setting text, row_key text, path text[])
language sql
immutable
set search_path = ''
as $$
  values
    ('worker', 'worker', '{}'::text[]),
    ('scoring.weights', 'scoring', '{weights}'::text[]),
    ('rate_limits', 'rate_limits', '{}'::text[]),
    ('serving_limits', 'serving_limits', '{}'::text[]),
    ('admin_alerts', 'admin_alerts', '{}'::text[]);
$$;

revoke all on function public.admin_settings_paths() from public, anon, authenticated;

-- Every editable setting with its value and when its row last changed. One jsonb value.
create function public.admin_get_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_platform_admin();

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'key', p.setting,
             'value', c.value #> p.path,
             'updatedAt', c.updated_at
           ) order by p.setting), '[]'::jsonb)
    from public.admin_settings_paths() p
    join public.app_config c on c.key = p.row_key
    where jsonb_typeof(c.value #> p.path) = 'object'
  );
end;
$$;

revoke all on function public.admin_get_settings() from public, anon;
grant execute on function public.admin_get_settings() to authenticated, service_role;

-- Replaces one setting's value. p_expected is the value the editor showed: when the stored value differs, someone
-- changed it since, and nothing is written. Returns the row's updated_at (unchanged when the value already matches).
create function public.admin_set_config(p_key text, p_value jsonb, p_expected jsonb)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.require_platform_admin();
  v_row text;
  v_path text[];
  v_current jsonb;
  v_updated timestamptz;
begin
  select p.row_key, p.path into v_row, v_path from public.admin_settings_paths() p where p.setting = p_key;
  if v_row is null then
    raise exception 'That setting can''t be changed here.' using errcode = '23514';
  end if;
  if p_value is null or jsonb_typeof(p_value) <> 'object' then
    raise exception 'A setting''s value is an object.' using errcode = '23514';
  end if;

  -- Locked, so a second save waits for this one and then sees its value.
  select c.value #> v_path, c.updated_at into v_current, v_updated
    from public.app_config c where c.key = v_row
    for update;
  if not found then
    raise exception 'That setting isn''t stored yet.' using errcode = 'P0002';
  end if;
  if v_current is distinct from p_expected then
    raise exception 'These settings changed since you opened them. Reload to see the new values, then edit again.'
      using errcode = '23514';
  end if;
  if v_current = p_value then
    return v_updated;
  end if;

  update public.app_config c
     set value = case when cardinality(v_path) = 0 then p_value else jsonb_set(c.value, v_path, p_value) end,
         updated_at = now()
   where c.key = v_row
  returning c.updated_at into v_updated;

  insert into public.audit_log (actor, action, payload)
  values (v_actor, 'admin.settings', jsonb_build_object('key', p_key, 'from', v_current, 'to', p_value));

  return v_updated;
end;
$$;

revoke all on function public.admin_set_config(text, jsonb, jsonb) from public, anon;
grant execute on function public.admin_set_config(text, jsonb, jsonb) to authenticated, service_role;
