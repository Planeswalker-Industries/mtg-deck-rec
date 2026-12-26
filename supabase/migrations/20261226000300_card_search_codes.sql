-- Card search codes (contract v62, owner 2026-12-26): t:dragon id:gruul and the like.
--
-- The app parses the text into a small tree (parseSearch in @mtg/core) and these functions read it. Anyone holding the
-- public key can call them with any JSON, so:
--
-- - No byte of the input is ever part of the SQL text. search_filter_sql writes its clause from constants and array
--   positions alone; every value goes into a text[] that the clause reads as $1[n], after a check of its type and size.
-- - They run as the caller (security invoker), so the SQL they build can reach nothing the caller couldn't already read,
--   and they are stable, so it can't write.
-- - They recount the tree's depth, width, nodes, terms and size: the parser's limits are not trusted. What costs a card
--   the same work in every term (rules text, stats, keywords, mana) is worked out once a card (search_from_sql).

-- One printing's rarity, for r: beside s:, lowest first: 1 common, 2 uncommon, 3 rare, 4 special, 5 mythic, 6 bonus.
-- Filled by sync:printings; null until its next run.
alter table public.printings add column rarity smallint check (rarity between 1 and 6);

-- --- Code search ---------------------------------------------------------------------------------------------------
-- A printed power, toughness or loyalty as a number, as Scryfall compares them: "*" counts 0 and "1+*" counts 1.
create function public.search_stat_number(p_value text)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select coalesce(substring(p_value from '^[+-]?[0-9]*\.?[0-9]+')::numeric, 0)
$$;

revoke execute on function public.search_stat_number(text) from public;
grant execute on function public.search_stat_number(text) to anon, authenticated, service_role;

-- One node of the tree as a condition over public.cards c, its laterals r, s and x (search_from_sql), and, inside a
-- printing test, public.printings p. p_values collects the values the condition reads as $1[n]; p_nodes counts the
-- nodes seen. Raises invalid_parameter_value on anything the parser would not have written.
create function public.search_filter_sql(
  p_node jsonb,
  p_depth integer,
  p_printing boolean,
  inout p_values text[],
  inout p_nodes integer,
  out p_clause text
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  -- The parser allows 20 terms and 5 levels of brackets; these are twice what its largest tree needs, or less.
  max_depth constant integer := 24;
  max_nodes constant integer := 100;
  max_children constant integer := 40;
  max_text constant integer := 200;
  max_number constant numeric := 100000;
  max_symbols constant integer := 30;
  -- A land nickname names a few cycles' tags.
  max_tags constant integer := 10;
  op text;
  field text;
  cmp text;
  word text;
  num numeric;
  other text;
  item jsonb;
  kid jsonb;
  parts text[] := '{}';
  grouped text[] := '{}';
  plain jsonb[] := '{}';
  symbols text[] := '{}';
  present text;
  matching text[] := '{}';
  within text[] := '{}';
  held text[] := '{}';
  seeds text;
  stat text;
  other_stat text;
  subject text;
  mask_slot text;
  slot integer;
  part text;
  symbol record;
  total integer;
begin
  p_nodes := coalesce(p_nodes, 0) + 1;
  if p_depth > max_depth or p_nodes > max_nodes or jsonb_typeof(p_node) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'bad search';
  end if;

  -- Set and rarity terms are judged on one printing at a time, excluded ones too: -s:lea is a card with a printing
  -- outside LEA. So anything made of them alone is one test of the card's printings.
  if not p_printing and jsonb_path_exists(p_node, 'strict $.**.f')
     and not jsonb_path_exists(p_node, 'strict $.**.f ? (@ != "set" && @ != "rarity")') then
    select f.p_values, f.p_nodes, f.p_clause into p_values, p_nodes, part
    from public.search_filter_sql(p_node, p_depth, true, p_values, p_nodes - 1) f;
    p_clause := 'c.id in (select p.card_id from public.printings p where p.deleted_at is null and (' || part || '))';
    return;
  end if;

  -- Groups.
  if p_node ? 'op' then
    op := p_node ->> 'op';
    if jsonb_typeof(p_node -> 'op') is distinct from 'string' or op not in ('and', 'or', 'not') then
      raise exception using errcode = '22023', message = 'bad search';
    end if;

    if op = 'not' then
      select f.p_values, f.p_nodes, f.p_clause into p_values, p_nodes, part
      from public.search_filter_sql(p_node -> 'of', p_depth + 1, p_printing, p_values, p_nodes) f;
      -- A card with no price or power is not "under $5", so it is among the cards that excluding that keeps. A printing
      -- whose rarity isn't known yet is left out either way.
      p_clause := case when p_printing then 'not (' || part || ')' else 'not coalesce((' || part || '), false)' end;
      return;
    end if;

    if jsonb_typeof(p_node -> 'of') is distinct from 'array'
       or jsonb_array_length(p_node -> 'of') not between 1 and max_children then
      raise exception using errcode = '22023', message = 'bad search';
    end if;

    -- Set and rarity terms standing side by side name one printing: s:mh3 r:mythic is a card that was mythic in MH3.
    for kid in select value from jsonb_array_elements(p_node -> 'of') loop
      if op = 'and' and not p_printing and jsonb_typeof(kid) = 'object'
         and jsonb_path_exists(kid, 'strict $.**.f')
         and not jsonb_path_exists(kid, 'strict $.**.f ? (@ != "set" && @ != "rarity")') then
        select f.p_values, f.p_nodes, f.p_clause into p_values, p_nodes, part
        from public.search_filter_sql(kid, p_depth + 1, true, p_values, p_nodes) f;
        grouped := grouped || ('(' || part || ')');
      else
        plain := plain || kid;
      end if;
    end loop;
    if cardinality(grouped) > 0 then
      parts := parts || ('c.id in (select p.card_id from public.printings p where p.deleted_at is null and '
                         || array_to_string(grouped, ' and ') || ')');
    end if;

    foreach kid in array plain loop
      select f.p_values, f.p_nodes, f.p_clause into p_values, p_nodes, part
      from public.search_filter_sql(kid, p_depth + 1, p_printing, p_values, p_nodes) f;
      parts := parts || ('(' || part || ')');
    end loop;

    p_clause := array_to_string(parts, case op when 'and' then ' and ' else ' or ' end);
    return;
  end if;

  -- Terms. Each branch writes its own constants; a value only ever goes into p_values.
  field := p_node ->> 'f';
  if jsonb_typeof(p_node -> 'f') is distinct from 'string' then
    raise exception using errcode = '22023', message = 'bad search';
  end if;

  -- The terms that take words.
  if field in ('name', 'type', 'oracle', 'fulltext', 'keyword', 'otag', 'set', 'in_set', 'is', 'legal', 'mv_parity') then
    word := p_node ->> 'v';
    if jsonb_typeof(p_node -> 'v') is distinct from 'string' or length(word) not between 1 and max_text then
      raise exception using errcode = '22023', message = 'bad search';
    end if;
  end if;

  -- The terms that compare.
  if field in ('color', 'identity', 'color_count', 'identity_count', 'mv', 'usd', 'power', 'toughness', 'loyalty', 'pt',
               'rarity') then
    cmp := case p_node ->> 'cmp'
      when '=' then '=' when '!=' then '<>' when '<' then '<' when '<=' then '<=' when '>' then '>' when '>=' then '>='
    end;
    if cmp is null or jsonb_typeof(p_node -> 'cmp') is distinct from 'string' then
      raise exception using errcode = '22023', message = 'bad search';
    end if;
  end if;

  -- The terms whose value is a number; a stat may compare with another stat instead.
  if field in ('color', 'identity', 'color_count', 'identity_count', 'mv', 'usd', 'pt', 'rarity', 'in_rarity')
     or (field in ('power', 'toughness', 'loyalty') and not p_node ? 'other') then
    if jsonb_typeof(p_node -> 'v') is distinct from 'number' then
      raise exception using errcode = '22023', message = 'bad search';
    end if;
    num := (p_node ->> 'v')::numeric;
    if abs(num) > max_number then
      raise exception using errcode = '22023', message = 'bad search';
    end if;
  end if;

  case field
    when 'name' then
      if p_node -> 'exact' = 'true'::jsonb then
        p_values := array_append(p_values, word);
        p_clause := format('c.id in (select n.card_id from public.card_names n where n.name_normalized = $1[%s])', cardinality(p_values));
      else
        p_values := array_append(p_values, '%' || replace(replace(replace(word, '\', '\\'), '%', '\%'), '_', '\_') || '%');
        p_clause := format('c.id in (select n.card_id from public.card_names n where n.name_normalized like $1[%s])', cardinality(p_values));
      end if;

    when 'type' then
      p_values := array_append(p_values, '%' || replace(replace(replace(lower(word), '\', '\\'), '%', '\%'), '_', '\_') || '%');
      p_clause := format('lower(c.type_line) like $1[%s]', cardinality(p_values));

    when 'oracle' then
      p_values := array_append(p_values, '%' || replace(replace(replace(lower(word), '\', '\\'), '%', '\%'), '_', '\_') || '%');
      -- "~" stands for the card itself, which only the second lateral writes into the text.
      p_clause := format(case when position('~' in word) > 0 then 's.self like $1[%s]' else 'r.rules like $1[%s]' end,
                         cardinality(p_values));

    when 'fulltext' then
      -- The rules text with its reminder text.
      p_values := array_append(p_values, '%' || replace(replace(replace(lower(word), '\', '\\'), '%', '\%'), '_', '\_') || '%');
      p_clause := format(case when position('~' in word) > 0 then 's.whole_self like $1[%s]' else 'r.whole like $1[%s]' end,
                         cardinality(p_values));

    when 'keyword' then
      p_values := array_append(p_values, lower(word));
      p_clause := format('$1[%s] = any(x.words)', cardinality(p_values));

    when 'otag', 'tags' then
      -- The tags named (a slug the player typed, or a nickname's ids) and every tag under them; a disabled tag (the
      -- kill switch) takes what is under it with it.
      if field = 'otag' then
        p_values := array_append(p_values, lower(word));
        seeds := format('tg.slug = $1[%s]', cardinality(p_values));
      else
        if jsonb_typeof(p_node -> 'v') is distinct from 'array' or jsonb_array_length(p_node -> 'v') not between 1 and max_tags then
          raise exception using errcode = '22023', message = 'bad search';
        end if;
        for item in select value from jsonb_array_elements(p_node -> 'v') loop
          if jsonb_typeof(item) is distinct from 'string'
             or (item #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            raise exception using errcode = '22023', message = 'bad search';
          end if;
          p_values := array_append(p_values, item #>> '{}');
          parts := parts || format('$1[%s]::uuid', cardinality(p_values));
        end loop;
        seeds := 'tg.id in (' || array_to_string(parts, ', ') || ')';
      end if;
      p_clause :=
        'c.id in (select ct.card_id from public.card_tags ct where ct.tag_id in ('
        || 'with recursive under(id) as ('
        || 'select tg.id from public.tags tg where ' || seeds || ' and tg.deleted_at is null and not tg.disabled '
        || 'union select e.child_id from under u join public.tag_edges e on e.parent_id = u.id '
        || 'join public.tags ch on ch.id = e.child_id where ch.deleted_at is null and not ch.disabled'
        || ') select under.id from under))';

    when 'in_set', 'in_rarity' then
      -- Any printing the card has had, apart from whatever s: and r: name beside it.
      if field = 'in_set' then
        p_values := array_append(p_values, upper(word));
        part := format('p.set_code = $1[%s]', cardinality(p_values));
      else
        if num <> trunc(num) or num not between 1 and 6 then
          raise exception using errcode = '22023', message = 'bad search';
        end if;
        p_values := array_append(p_values, num::integer::text);
        part := format('p.rarity = $1[%s]::smallint', cardinality(p_values));
      end if;
      p_clause := 'c.id in (select p.card_id from public.printings p where p.deleted_at is null and ' || part || ')';

    when 'set', 'rarity' then
      if field = 'set' then
        p_values := array_append(p_values, upper(word));
        p_clause := format('p.set_code = $1[%s]', cardinality(p_values));
      else
        if num <> trunc(num) or num not between 1 and 6 then
          raise exception using errcode = '22023', message = 'bad search';
        end if;
        p_values := array_append(p_values, num::integer::text);
        p_clause := format('p.rarity %s $1[%s]::smallint', cmp, cardinality(p_values));
      end if;

    when 'color', 'identity' then
      if num <> trunc(num) or num not between 0 and 31 then
        raise exception using errcode = '22023', message = 'bad search';
      end if;
      p_values := array_append(p_values, num::integer::text);
      mask_slot := format('$1[%s]::integer', cardinality(p_values));
      subject := case field when 'color' then 'coalesce(c.colors, 0)::integer' else 'c.color_identity::integer' end;
      p_clause := case cmp
        when '=' then format('%s = %s', subject, mask_slot)
        when '<>' then format('%s <> %s', subject, mask_slot)
        when '>=' then format('(%1$s & %2$s) = %2$s', subject, mask_slot)
        when '<=' then format('(%s & (~ %s)) = 0', subject, mask_slot)
        when '>' then format('(%1$s & %2$s) = %2$s and %1$s <> %2$s', subject, mask_slot)
        else format('(%1$s & (~ %2$s)) = 0 and %1$s <> %2$s', subject, mask_slot)
      end;

    when 'color_count', 'identity_count' then
      p_values := array_append(p_values, num::text);
      subject := case field when 'color_count' then 'coalesce(c.colors, 0)::integer' else 'c.color_identity::integer' end;
      p_clause := format('bit_count((%s)::bit(8)) %s $1[%s]::numeric', subject, cmp, cardinality(p_values));

    when 'mv' then
      p_values := array_append(p_values, num::text);
      p_clause := format('c.mana_value %s $1[%s]::real', cmp, cardinality(p_values));

    when 'mv_parity' then
      p_clause := case word
        when 'even' then 'mod(floor(c.mana_value)::integer, 2) = 0'
        when 'odd' then 'mod(floor(c.mana_value)::integer, 2) = 1'
      end;
      if p_clause is null then
        raise exception using errcode = '22023', message = 'bad search';
      end if;

    when 'pt' then
      p_values := array_append(p_values, num::text);
      p_clause := format('$1[%s]::numeric %s any(x.pt)', cardinality(p_values),
                         case cmp when '<' then '>' when '<=' then '>=' when '>' then '<' when '>=' then '<=' else cmp end);

    when 'usd' then
      p_values := array_append(p_values, num::text);
      p_clause := format('c.reference_price_usd %s $1[%s]::numeric', cmp, cardinality(p_values));

    when 'power', 'toughness', 'loyalty' then
      if p_node ? 'other' then
        stat := case field when 'power' then 'f.power' when 'toughness' then 'f.toughness' else 'f.loyalty' end;
        other := p_node ->> 'other';
        other_stat := case other when 'power' then 'f.power' when 'toughness' then 'f.toughness' when 'loyalty' then 'f.loyalty' end;
        if other_stat is null or jsonb_typeof(p_node -> 'other') is distinct from 'string' then
          raise exception using errcode = '22023', message = 'bad search';
        end if;
        -- One stat against another is judged face by face.
        p_clause := format(
          'exists (select 1 from ('
          || 'select c.power, c.toughness, c.loyalty union all '
          || 'select face ->> ''power'', face ->> ''toughness'', face ->> ''loyalty'' from jsonb_array_elements('
          || 'case when jsonb_typeof(c.card_faces) = ''array'' then c.card_faces else ''[]''::jsonb end) as e(face)'
          || ') as f(power, toughness, loyalty) where %1$s is not null and %3$s is not null '
          || 'and public.search_stat_number(%1$s) %2$s public.search_stat_number(%3$s))',
          stat, cmp, other_stat);
      else
        p_values := array_append(p_values, num::text);
        -- Any face's: "power > 3" is "3 < some power", so the comparison turns around.
        p_clause := format('$1[%s]::numeric %s any(x.%s)', cardinality(p_values),
                           case cmp when '<' then '>' when '<=' then '>=' when '>' then '<' when '>=' then '<=' else cmp end,
                           case field when 'power' then 'power' when 'toughness' then 'toughness' else 'loyalty' end);
      end if;

    when 'mana' then
      cmp := case p_node ->> 'cmp' when '>=' then '>=' when '=' then '=' when '<=' then '<=' when '>' then '>' when '<' then '<' end;
      if cmp is null or jsonb_typeof(p_node -> 'v') is distinct from 'array' or jsonb_array_length(p_node -> 'v') > max_symbols
         or jsonb_typeof(p_node -> 'generic') is distinct from 'number' then
        raise exception using errcode = '22023', message = 'bad search';
      end if;
      num := (p_node ->> 'generic')::numeric;
      if num <> trunc(num) or num not between 0 and max_number then
        raise exception using errcode = '22023', message = 'bad search';
      end if;
      for item in select value from jsonb_array_elements(p_node -> 'v') loop
        if jsonb_typeof(item) is distinct from 'string' or (item #>> '{}') !~ '^\{[WUBRGCXYZSP0-9/]{1,5}\}$' then
          raise exception using errcode = '22023', message = 'bad search';
        end if;
        symbols := symbols || (item #>> '{}');
      end loop;
      -- "matching": the cost holds at least what is named, or exactly it. "within": it holds no more than that, and no
      -- symbol beyond those named. ">" is the first without being exact; "<" the second without being exact.
      for symbol in select t.sym, count(*)::integer as copies from unnest(symbols) as t(sym) group by t.sym order by t.sym loop
        p_values := array_append(p_values, symbol.sym);
        slot := cardinality(p_values);
        p_values := array_append(p_values, symbol.copies::text);
        present := format('(length(x.front) - length(replace(x.front, $1[%1$s], ''''))) / length($1[%1$s])', slot);
        held := held || present;
        matching := matching || format('%s >= $1[%s]::integer', present, cardinality(p_values));
        within := within || format('%s <= $1[%s]::integer', present, cardinality(p_values));
        parts := parts || format('%s = $1[%s]::integer', present, cardinality(p_values));
      end loop;
      p_values := array_append(p_values, num::integer::text);
      matching := matching || format('x.generic >= $1[%s]::integer', cardinality(p_values));
      within := within || format('x.generic <= $1[%s]::integer', cardinality(p_values));
      parts := parts || format('x.generic = $1[%s]::integer', cardinality(p_values));
      p_values := array_append(p_values, cardinality(symbols)::text);
      parts := parts || format('x.pips = $1[%s]::integer', cardinality(p_values));
      within := within || ('x.pips = ' || case when cardinality(held) = 0 then '0' else array_to_string(held, ' + ') end);
      -- A card with no printed cost (a land) has none to compare.
      p_clause := 'x.front <> '''' and ' || case cmp
        when '>=' then array_to_string(matching, ' and ')
        when '=' then array_to_string(parts, ' and ')
        when '<=' then array_to_string(within, ' and ')
        when '>' then array_to_string(matching, ' and ') || ' and not (' || array_to_string(parts, ' and ') || ')'
        else array_to_string(within, ' and ') || ' and not (' || array_to_string(parts, ' and ') || ')'
      end;

    when 'is' then
      p_clause := case word
        when 'commander' then 'c.can_be_commander and c.legal_commander = ''legal'''
        when 'gamechanger' then 'c.game_changer'
        -- Anything that can share the command zone, by any of the ways, Time Lord Doctors included.
        when 'partner' then 'c.can_be_commander and c.partner_kind is not null'
        when 'background' then 'coalesce(c.partner_kind = ''background'', false)'
        when 'companion' then '''Companion'' = any(c.keywords)'
        when 'reserved' then 'c.reserved'
        when 'dfc' then 'c.layout in (''transform'', ''modal_dfc'')'
        when 'mdfc' then 'c.layout = ''modal_dfc'''
        when 'permanent' then 'lower(split_part(c.type_line, '' // '', 1)) ~ ''(creature|artifact|enchantment|land|planeswalker|battle)'''
        when 'spell' then 'lower(split_part(c.type_line, '' // '', 1)) !~ ''land'''
        when 'historic' then 'lower(c.type_line) ~ ''(legendary|artifact|saga)'''
        when 'vanilla' then 'lower(c.type_line) like ''%creature%'' and coalesce(c.oracle_text, '''') = '''''
        -- A creature whose every line, or comma-separated part of one, is a keyword of its own. A sentence anywhere
        -- rules it out, and so does a keyword with a mana cost (cycling, morph), which is an ability paid for; ward's
        -- cost is the exception.
        when 'frenchvanilla' then
          'lower(c.type_line) like ''%creature%'' and r.rules ~ ''\S'' and not exists ('
          || 'select 1 from regexp_split_to_table(r.rules, ''[\n,;]'') as seg(part) where btrim(seg.part) <> '''' and ('
          || 'not exists (select 1 from unnest(x.words) as k(word) where btrim(seg.part) = k.word '
          || 'or btrim(seg.part) like k.word || '' %'' or btrim(seg.part) like k.word || ''—%'') '
          || 'or (btrim(seg.part) ~ ''[.:"{]'' and btrim(seg.part) !~ ''^ward'')))'
        -- Modes are the card's bullet points; spree and tiered cards list theirs by cost.
        when 'modal' then '(coalesce(c.oracle_text, '''') like ''%•%'' and r.rules like ''%choose%'') or c.keywords && array[''Spree'', ''Tiered'']'
        when 'hybrid' then 'x.costs ~ ''\{[WUBRG2C]/[WUBRG](/P)?\}'''
        when 'phyrexian' then 'x.costs ~ ''\{[WUBRG](/[WUBRG])?/P\}'' or coalesce(c.oracle_text, '''') ~ ''\{[WUBRG](/[WUBRG])?/P\}'''
        when 'party' then 'lower(c.type_line) like ''%creature%'' and (lower(c.type_line) ~ ''\m(cleric|rogue|warrior|wizard)\M'' or ''Changeling'' = any(c.keywords))'
        when 'outlaw' then 'lower(c.type_line) ~ ''\m(assassin|mercenary|pirate|rogue|warlock)\M'' or (lower(c.type_line) like ''%creature%'' and ''Changeling'' = any(c.keywords))'
        when 'bear' then 'lower(split_part(c.type_line, '' // '', 1)) like ''%creature%'' and c.power = ''2'' and c.toughness = ''2'' and c.mana_value = 2'
      end;
      if p_clause is null then
        raise exception using errcode = '22023', message = 'bad search';
      end if;

    when 'produces' then
      if jsonb_typeof(p_node -> 'v') is distinct from 'array' or jsonb_array_length(p_node -> 'v') not between 1 and 6 then
        raise exception using errcode = '22023', message = 'bad search';
      end if;
      for item in select value from jsonb_array_elements(p_node -> 'v') loop
        if jsonb_typeof(item) is distinct from 'string' or (item #>> '{}') not in ('W', 'U', 'B', 'R', 'G', 'C') then
          raise exception using errcode = '22023', message = 'bad search';
        end if;
        p_values := array_append(p_values, item #>> '{}');
        parts := parts || format('$1[%s] = any(c.produced_mana)', cardinality(p_values));
      end loop;
      p_clause := array_to_string(parts, ' and ');

    when 'legal' then
      if word not in ('legal', 'banned') then
        raise exception using errcode = '22023', message = 'bad search';
      end if;
      p_values := array_append(p_values, word);
      p_clause := format('c.legal_commander = $1[%s]', cardinality(p_values));

    else
      raise exception using errcode = '22023', message = 'bad search';
  end case;
end;
$$;

revoke execute on function public.search_filter_sql(jsonb, integer, boolean, text[], integer) from public;
grant execute on function public.search_filter_sql(jsonb, integer, boolean, text[], integer) to anon, authenticated, service_role;

-- The cards a condition is judged over, with what it reads worked out once a card (offset 0 keeps a lateral from being
-- repeated at each use, and a column nobody reads is not computed). r is the rules text without reminder text (rules)
-- and with it (whole), in lower case with plain quotes and minus signs; s the same two with the card's own names, and
-- "this creature" and the like, written "~"; x its keywords, the front face's cost (a split card's left half), every
-- face's costs, stats and power plus toughness. p_clause is only looked at, to leave s out of a search that doesn't ask
-- for it: nothing of it is returned.
create function public.search_from_sql(p_clause text)
returns text
language sql
immutable
set search_path = ''
as $$
  -- "faces" and "own" are pieces the laterals share: the card's faces as rows, and a card's text with its names as "~".
  with shared as (
    select
      'jsonb_array_elements(case when jsonb_typeof(c.card_faces) = ''array'' then c.card_faces else ''[]''::jsonb end) as e(face)' as faces,
      'regexp_replace(replace(replace(replace(%s, lower(split_part(c.name, '' // '', 1)), ''~''), lower(split_part(c.name, '','', 1)), ''~''), lower(split_part(c.name, '' // '', 2)), ''~''), '
      || '''\mthis (creature|artifact|land|enchantment|permanent|spell|card|planeswalker|battle|vehicle|equipment|aura|saga|token)\M'', ''~'', ''g'')' as own
  )
  select
    'from public.cards c '
    || 'cross join lateral (select '
    || 'lower(translate(regexp_replace(coalesce(c.oracle_text, ''''), ''\([^()]*\)'', '''', ''g''), ''−’'', ''-'''''')) as rules, '
    || 'lower(translate(coalesce(c.oracle_text, ''''), ''−’'', ''-'''''')) as whole offset 0) r '
    || case when position('s.self' in p_clause) > 0 or position('s.whole_self' in p_clause) > 0 then
         'cross join lateral (select ' || replace(own, '%s', 'r.rules') || ' as self, '
         || replace(own, '%s', 'r.whole') || ' as whole_self offset 0) s '
       else '' end
    || 'cross join lateral (select '
    || 'array(select lower(k.word) from unnest(c.keywords) as k(word)) as words, '
    || 'split_part(coalesce(c.mana_cost, ''''), '' // '', 1) as front, '
    || '(select coalesce(sum(g.m[1]::integer), 0) from regexp_matches(split_part(coalesce(c.mana_cost, ''''), '' // '', 1), ''\{([0-9]{1,4})\}'', ''g'') as g(m)) as generic, '
    || '(select count(*) from regexp_matches(split_part(coalesce(c.mana_cost, ''''), '' // '', 1), ''\{[^}]*[^0-9}][^}]*\}'', ''g'')) as pips, '
    || 'coalesce(c.mana_cost, '''') || coalesce((select string_agg(face ->> ''mana_cost'', '''') from ' || faces || '), '''') as costs, '
    || 'array(select public.search_stat_number(v.stat) from (select c.power union all select face ->> ''power'' from ' || faces || ') as v(stat) where v.stat is not null) as power, '
    || 'array(select public.search_stat_number(v.stat) from (select c.toughness union all select face ->> ''toughness'' from ' || faces || ') as v(stat) where v.stat is not null) as toughness, '
    || 'array(select public.search_stat_number(v.stat) from (select c.loyalty union all select face ->> ''loyalty'' from ' || faces || ') as v(stat) where v.stat is not null) as loyalty, '
    || 'array(select public.search_stat_number(v.p) + public.search_stat_number(v.t) from (select c.power, c.toughness union all select face ->> ''power'', face ->> ''toughness'' from ' || faces || ') as v(p, t) where v.p is not null and v.t is not null) as pt '
    || 'offset 0) x '
  from shared
$$;

revoke execute on function public.search_from_sql(text) from public;
grant execute on function public.search_from_sql(text) to anon, authenticated, service_role;

-- Every card a tree finds, in one value so the API's row cap can't cut it (My Collection keeps the ones it owns). No
-- legality default: a collection shows whatever is in it.
create function public.search_card_ids(p_tree jsonb)
returns integer[]
language plpgsql
stable
security invoker
set search_path = ''
-- The planner can't estimate a built condition and often expects a row or two, then reads a whole table once a match.
-- Hash joins don't depend on the estimate, and compiling a one-off query costs more than it saves.
set enable_nestloop = off
set jit = off
as $$
declare
  -- A tree from the parser is far smaller: this stops a huge one before it is walked.
  max_tree_chars constant integer := 16000;
  -- MAX_SEARCH_TERMS in @mtg/core: a term can cost a pass over the catalog, so no tree may hold more than a player's.
  max_terms constant integer := 20;
  search_values text[];
  clause text;
  result integer[];
begin
  if p_tree is null or length(p_tree::text) > max_tree_chars
     or (select count(*) from jsonb_path_query(p_tree, 'strict $.**.f')) > max_terms then
    raise exception using errcode = '22023', message = 'bad search';
  end if;
  select f.p_values, f.p_clause into search_values, clause
  from public.search_filter_sql(p_tree, 0, false, '{}'::text[], 0) f;

  execute
    'select coalesce(array_agg(c.id order by c.id), ''{}''::integer[]) '
    || public.search_from_sql(clause)
    || 'where c.deleted_at is null and (' || clause || ')'
  into result
  using search_values;
  return result;
end;
$$;

revoke execute on function public.search_card_ids(jsonb) from public;
grant execute on function public.search_card_ids(jsonb) to anon, authenticated, service_role;

-- A page of the cards a tree finds, with how many there are in all. The arguments after the tree are the deckbuilder's
-- colors and pills, the commander pickers' and Owned only, ANDed with it. Results are Commander-legal unless the tree
-- asks about legality, and always when p_legal_only (nothing else can go into a deck).
create function public.search_cards_query(
  p_tree jsonb,
  p_sort text default null,
  p_limit integer default 24,
  p_offset integer default 0,
  p_identity_mask smallint default 31,
  p_card_types text[] default null,
  p_mana_values integer[] default null,
  p_mana_value_top integer default 7,
  p_commander_only boolean default false,
  p_legal_only boolean default false,
  p_owned_ids integer[] default null
)
returns table (card_id integer, total integer, has_commander_page boolean)
language plpgsql
stable
security invoker
set search_path = ''
-- As search_card_ids: a misjudged nested loop read the commander table once a matching card (10 s for 18,000).
set enable_nestloop = off
set jit = off
as $$
declare
  max_tree_chars constant integer := 16000;
  max_terms constant integer := 20;
  max_rows constant integer := 60;
  default_rows constant integer := 24;
  search_values text[];
  clause text;
  legal boolean;
  commanders boolean := coalesce(p_commander_only, false);
  order_by text;
begin
  if p_tree is null or length(p_tree::text) > max_tree_chars
     or (select count(*) from jsonb_path_query(p_tree, 'strict $.**.f')) > max_terms then
    raise exception using errcode = '22023', message = 'bad search';
  end if;
  select f.p_values, f.p_clause into search_values, clause
  from public.search_filter_sql(p_tree, 0, false, '{}'::text[], 0) f;

  legal := coalesce(p_legal_only, false) or commanders or not jsonb_path_exists(p_tree, 'strict $.**.f ? (@ == "legal")');
  -- Constants only: a sort this doesn't know is the usual order.
  order_by := case p_sort
    when 'name_asc' then 'c.name asc'
    when 'name_desc' then 'c.name desc'
    when 'mv_asc' then 'c.mana_value asc, c.name'
    when 'mv_desc' then 'c.mana_value desc, c.name'
    when 'price_asc' then 'c.reference_price_usd asc nulls last, c.name'
    when 'price_desc' then 'c.reference_price_usd desc nulls last, c.name'
    else case when commanders then 'coalesce(st.deck_count, 0) desc, c.name' else 'coalesce(g.rate, 0) desc, c.name' end
  end;

  return query execute
    'select c.id, (count(*) over ())::integer, coalesce(st.deck_count, 0) > 0 '
    || public.search_from_sql(clause)
    || 'left join public.card_global_stats g on g.card_id = c.id '
    || 'left join public.commander_keys k on k.commander_1 = c.id and k.commander_2 is null '
    || 'left join public.commander_stats st on st.commander_key_id = k.id '
    || 'where c.deleted_at is null and (' || clause || ') '
    || 'and (not $2 or c.legal_commander = ''legal'') '
    || 'and (c.color_identity::integer & (~ $3::integer)) = 0 '
    || 'and (cardinality($4) = 0 or $4 <@ public.card_types(c.type_line)) '
    || 'and (cardinality($5) = 0 or least(floor(c.mana_value), $6)::integer = any($5)) '
    -- A Background can't lead alone, so a first pick never offers one.
    || 'and (not $7 or (c.can_be_commander and c.partner_kind is distinct from ''background'')) '
    -- A collection runs to tens of thousands of ids: matched as a hashed set, never = any().
    || 'and ($8 is null or c.id in (select unnest($8))) '
    || 'order by ' || order_by || ' limit $9 offset $10'
  using
    search_values,
    legal,
    coalesce(p_identity_mask, 31),
    coalesce(p_card_types, '{}'::text[]),
    coalesce(p_mana_values, '{}'::integer[]),
    coalesce(p_mana_value_top, 7),
    commanders,
    p_owned_ids,
    least(greatest(coalesce(p_limit, default_rows), 1), max_rows),
    greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke execute on function public.search_cards_query(jsonb, text, integer, integer, smallint, text[], integer[], integer, boolean, boolean, integer[]) from public;
grant execute on function public.search_cards_query(jsonb, text, integer, integer, smallint, text[], integer[], integer, boolean, boolean, integer[])
  to anon, authenticated, service_role;
