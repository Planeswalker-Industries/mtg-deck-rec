-- Build reaches the bracket asked (2026-12-23). Data only, two keys; rerunning it changes nothing.
--
-- 1. scoring.build.reachBracket: a build that would land under the bracket asked is changed until it lands on it, when
--    the cards it may use hold any that do (packages/core/src/scoring/reach.ts). Set it to false to turn it off.
update public.app_config
   set value = jsonb_set(value, '{build,reachBracket}', 'true'::jsonb),
       updated_at = now()
 where key = 'scoring'
   and value ? 'build'
   and value -> 'build' -> 'reachBracket' is distinct from 'true'::jsonb;

-- 2. brackets.winRoutes.setupFreeLines: the prerequisites Commander Spellbook notes that ask for nothing beyond a combo's
--    pieces and an ordinary board (an opponent can't block, no summoning sickness, mana to cast a piece). Build skipped
--    every combo with any prerequisite. Collate reads them the next time it takes Spellbook's daily export.
update public.app_config
   set value = jsonb_set(value, '{winRoutes,setupFreeLines}', p.patterns),
       updated_at = now()
  from (select $patterns$[
  "^((an|at least one|each|any|your) )?opponents? (cannot|can not|can't|is unable to|are unable to) block (?!.* (and|or|if|unless) (controls?|has|have|is|are|if) )[^.]+\\.?$",
  "^(an opponent controls (a|at least one) creature|you have at least (one|two|three) opponents|it is your (turn|precombat main phase)|your life total is higher than or equal to an opponent's)\\.?$",
  "^(you have )?enough mana( available)? to cast (?!(the|an?|another|both) )[^.]+\\.?$",
  "^you control (at least |up to )?(an?|one|two|three|four|five|six) ((additional|other|mana-producing) )*lands?((,| that) (?!.* (or|token) )[^.]*(tap|produce)[^.]*)?\\.?$",
  "^(you control (at least one|an?|another)( additional| other)? creature( that (does not|doesn't) have summoning sickness)?|your commander is on the battlefield|you have cast your commander from (your|the) command zone this game)\\.?$",
  "^(you have )?(at least one|an?|another)( additional| other)?( creature| land| instant (or|and/or) sorcery)? card in (your )?(hand|graveyard)\\.?$",
  "^your life total is at least ([1-9]|1[0-9]|20|one|two|three|four|five|six|seven|eight|nine|ten)\\.?$",
  "^(?!(you|there|an?) )(?!.*( has | power|toughness|lifelink|indestructible|modified|legendary|additional|is your commander))[^.]+ ((does not|doesn't|do not|don't) have summoning sickness|(cannot|can't) be blocked( and killed)?( by (an opponent|opponents))?)\\.?$",
  "^(?!(you|an?|all|any) )(?!.* (has|can) )[^.]+ (attached to|paired with|a copy of) (?!(an?|any|the|another|each|that|one|two|other) )(?!.* (with|that|and|except|if|or) )[^.]+\\.?$",
  "^(?!(you|an?|all|any) )[^.]+ attached to (an?|any|another)( other)? creature( you control)?( (that does not have|without) summoning sickness)?\\.?$",
  "^(?!(you|there|an?) )(?!.*( power |, and .* has ))[^.]+ (does not have an? [+-]1/[+-]1 counter|has (at least )?(an?|one|two) (?!indestructible)[^ ]+ counters?)( on it)?\\.?$",
  "^(\\\"[^\\\"]+\\\" chosen (with|for) [^.]+|[^.]+ is (at least )?level (one|two|three|[1-3])|you have not (activated|exerted) [^.]+)\\.?$",
  "^optionally,"
]$patterns$::jsonb as patterns) p
 where key = 'brackets'
   and value ? 'winRoutes'
   and value -> 'winRoutes' -> 'setupFreeLines' is distinct from p.patterns;
