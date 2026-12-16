-- The site alert: one line under the site header for every visitor (an outage warning, a new release), set and
-- cleared from the admin home. It is a public app_config row, so pages read it through get_public_config('site_alert')
-- like the other public settings; only admin_set_site_alert writes it.
--
-- value: { "level": "ok" | "warning" | "error" | null, "text": "", "setAt": timestamptz | null }. An empty text is
-- no alert.

insert into public.app_config (key, value, is_public)
values ('site_alert', '{"level": null, "text": "", "setAt": null}'::jsonb, true)
on conflict (key) do nothing;

-- Sets the alert, or (an empty or null text) clears it. Platform admins only; audited as admin.site_alert_set or
-- admin.site_alert_clear. Answers with the stored value.
create function public.admin_set_site_alert(p_level text, p_text text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.require_platform_admin();
  v_text text := btrim(coalesce(p_text, ''));
  v_from jsonb;
  v_to jsonb;
begin
  if v_text = '' then
    v_to := jsonb_build_object('level', null, 'text', '', 'setAt', null);
  else
    if p_level is null or p_level not in ('ok', 'warning', 'error') then
      raise exception 'Pick an alert type.' using errcode = '23514';
    end if;
    -- Kept in step with SITE_ALERT_MAX_CHARS (apps/web/src/lib/constants.ts).
    if char_length(v_text) > 120 then
      raise exception 'An alert is at most 120 characters.' using errcode = '23514';
    end if;
    v_to := jsonb_build_object('level', p_level, 'text', v_text, 'setAt', now());
  end if;

  select c.value into v_from from public.app_config c where c.key = 'site_alert' for update;
  if not found then
    raise exception 'The site alert isn''t stored yet.' using errcode = 'P0002';
  end if;

  update public.app_config c set value = v_to, updated_at = now() where c.key = 'site_alert';

  insert into public.audit_log (actor, action, payload)
  values (
    v_actor,
    case when v_text = '' then 'admin.site_alert_clear' else 'admin.site_alert_set' end,
    jsonb_build_object('from', v_from, 'to', v_to)
  );

  return v_to;
end;
$$;

revoke execute on function public.admin_set_site_alert(text, text) from public, anon;
grant execute on function public.admin_set_site_alert(text, text) to authenticated, service_role;
