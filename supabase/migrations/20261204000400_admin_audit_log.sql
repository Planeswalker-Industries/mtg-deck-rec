-- The audit log, readable in the admin area. Every look at a player's decks or collection, every grant, ban, tag
-- switch and Run now writes a row, and until now nothing showed them: an admin had to query the table by hand.
--
-- Paged by id rather than offset (the log only grows, and "More" should never repeat or skip a row), newest first,
-- filtered by kind of action and by the account involved, as the actor or as the one acted on.

-- "Who looked at this account", and "what did this admin do", without a walk over the whole log.
create index audit_log_user_target on public.audit_log ((payload->>'user_id'), id desc) where payload ? 'user_id';
create index audit_log_actor_recent on public.audit_log (actor, id desc) where actor is not null;
create index audit_log_action_recent on public.audit_log (action, id desc);

create function public.admin_list_audit_log(
  p_action text default null,
  p_user_id uuid default null,
  p_before_id bigint default null,
  p_limit integer default 50
)
returns table (
  id bigint,
  created_at timestamptz,
  action text,
  actor uuid,
  actor_email text,
  target_user uuid,
  target_email text,
  payload jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  -- An action ending in a dot or an underscore is a family ("admin.", "admin.tag_") rather than one action. Matched
  -- by prefix rather than LIKE, so the underscore in a family's name is a character and not a wildcard.
  v_family boolean := right(p_action, 1) in ('.', '_');
begin
  perform public.require_platform_admin();

  return query
  select
    l.id, l.created_at, l.action, l.actor, au.email::text, t.id, t.email::text, l.payload
  from public.audit_log l
  left join auth.users au on au.id = l.actor
  left join auth.users t on t.id = case when l.payload->>'user_id' ~ '^[0-9a-f-]{36}$' then (l.payload->>'user_id')::uuid end
  where (p_before_id is null or l.id < p_before_id)
    and (p_action is null or (v_family and starts_with(l.action, p_action)) or (not v_family and l.action = p_action))
    and (p_user_id is null or l.actor = p_user_id or (l.payload ? 'user_id' and l.payload->>'user_id' = p_user_id::text))
  order by l.id desc
  limit v_limit;
end;
$$;

revoke all on function public.admin_list_audit_log(text, uuid, bigint, integer) from public, anon;
grant execute on function public.admin_list_audit_log(text, uuid, bigint, integer) to authenticated, service_role;
