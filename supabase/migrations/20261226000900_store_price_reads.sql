-- Store prices for recommendations and code searches (contract v64, owner 2026-12-26): every price the app shows, sums,
-- sorts by, filters by or counts against a budget is the player's store's.
--
--  * serving_store_price_map: one store's whole list in one row, so PostgREST's row cap can't cut it. The web server
--    keeps it for a few minutes and prices a request's cards from it, and the code searches join it. It gives out
--    nothing serving_store_prices doesn't, and store_prices stays closed to the public key.
--  * search_card_ids and search_cards_query take the store (p_store, null for TCGplayer): usd: and the price sorts read
--    its price, and TCGplayer's where it doesn't list a card. Calls without it behave as before.
--
-- No table or data changes. How cards rank is the same at any store.

-- One store's list: the card ids and, aligned with them, each price in cents; as of its last successful sync (null
-- before the first). A store that isn't one gives an empty list.
create function public.serving_store_price_map(p_store text)
returns table (as_of timestamptz, ids integer[], cents integer[])
language sql
stable
security definer
set search_path = ''
as $$
  select (select max(r.source_updated_at)
            from public.sync_runs r
           where r.job = (case p_store when 'manapool' then 'manapool_prices' when 'cardkingdom' then 'cardkingdom_prices' end)::public.sync_job
             and r.status = 'succeeded'),
         coalesce(array_agg(sp.card_id), '{}'::integer[]),
         coalesce(array_agg((sp.usd * 100)::integer), '{}'::integer[])
    from public.store_prices sp
   where sp.store = p_store
$$;

revoke execute on function public.serving_store_price_map(text) from public;
grant execute on function public.serving_store_price_map(text) to anon, authenticated, service_role;

-- As before, but for usd:, which reads cost.usd: the search functions join it in.
create or replace function public.search_filter_sql(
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
      p_clause := format('cost.usd %s $1[%s]::numeric', cmp, cardinality(p_values));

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

drop function public.search_card_ids(jsonb);

-- Every card a tree finds, in one value so the API's row cap can't cut it (My Collection keeps the ones it owns). No
-- legality default: a collection shows whatever is in it.
create function public.search_card_ids(p_tree jsonb, p_store text default null)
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
  price_from text := '';
begin
  if p_tree is null or length(p_tree::text) > max_tree_chars
     or (select count(*) from jsonb_path_query(p_tree, 'strict $.**.f')) > max_terms then
    raise exception using errcode = '22023', message = 'bad search';
  end if;
  select f.p_values, f.p_clause into search_values, clause
  from public.search_filter_sql(p_tree, 0, false, '{}'::text[], 0) f;

  -- What a card costs: the store's price where it lists the card, TCGplayer's (reference_price_usd) where it doesn't
  -- or no store is given. The join is written from constants, so any other text reads as no store.
  if position('cost.usd' in clause) > 0 then
    price_from := case p_store
      when 'manapool' then
        'left join (select u.card_id, u.cents from public.serving_store_price_map(''manapool'') m '
        || 'cross join lateral unnest(m.ids, m.cents) as u(card_id, cents)) sp on sp.card_id = c.id '
        || 'cross join lateral (select coalesce(sp.cents / 100.0, c.reference_price_usd) as usd) cost '
      when 'cardkingdom' then
        'left join (select u.card_id, u.cents from public.serving_store_price_map(''cardkingdom'') m '
        || 'cross join lateral unnest(m.ids, m.cents) as u(card_id, cents)) sp on sp.card_id = c.id '
        || 'cross join lateral (select coalesce(sp.cents / 100.0, c.reference_price_usd) as usd) cost '
      else 'cross join lateral (select c.reference_price_usd as usd) cost '
    end;
  end if;

  execute
    'select coalesce(array_agg(c.id order by c.id), ''{}''::integer[]) '
    || public.search_from_sql(clause)
    || price_from
    || 'where c.deleted_at is null and (' || clause || ')'
  into result
  using search_values;
  return result;
end;
$$;

revoke execute on function public.search_card_ids(jsonb, text) from public;
grant execute on function public.search_card_ids(jsonb, text) to anon, authenticated, service_role;

drop function public.search_cards_query(jsonb, text, integer, integer, smallint, text[], integer[], integer, boolean, boolean, integer[]);

-- A page of the cards a tree finds, with how many there are in all. The arguments after the tree are the deckbuilder's
-- colors and pills, the commander pickers', Owned only and the player's store. Results are Commander-legal unless the
-- tree asks about legality, and always when p_legal_only (nothing else can go into a deck).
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
  p_owned_ids integer[] default null,
  p_store text default null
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
  price_from text := '';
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
    when 'price_asc' then 'cost.usd asc nulls last, c.name'
    when 'price_desc' then 'cost.usd desc nulls last, c.name'
    else case when commanders then 'coalesce(st.deck_count, 0) desc, c.name' else 'coalesce(g.rate, 0) desc, c.name' end
  end;

  -- What a card costs: the store's price where it lists the card, TCGplayer's (reference_price_usd) where it doesn't
  -- or no store is given. The join is written from constants, so any other text reads as no store.
  if position('cost.usd' in clause) > 0 or position('cost.usd' in order_by) > 0 then
    price_from := case p_store
      when 'manapool' then
        'left join (select u.card_id, u.cents from public.serving_store_price_map(''manapool'') m '
        || 'cross join lateral unnest(m.ids, m.cents) as u(card_id, cents)) sp on sp.card_id = c.id '
        || 'cross join lateral (select coalesce(sp.cents / 100.0, c.reference_price_usd) as usd) cost '
      when 'cardkingdom' then
        'left join (select u.card_id, u.cents from public.serving_store_price_map(''cardkingdom'') m '
        || 'cross join lateral unnest(m.ids, m.cents) as u(card_id, cents)) sp on sp.card_id = c.id '
        || 'cross join lateral (select coalesce(sp.cents / 100.0, c.reference_price_usd) as usd) cost '
      else 'cross join lateral (select c.reference_price_usd as usd) cost '
    end;
  end if;

  return query execute
    'select c.id, (count(*) over ())::integer, coalesce(st.deck_count, 0) > 0 '
    || public.search_from_sql(clause)
    || price_from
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

revoke execute on function public.search_cards_query(jsonb, text, integer, integer, smallint, text[], integer[], integer, boolean, boolean, integer[], text) from public;
grant execute on function public.search_cards_query(jsonb, text, integer, integer, smallint, text[], integer[], integer, boolean, boolean, integer[], text)
  to anon, authenticated, service_role;
