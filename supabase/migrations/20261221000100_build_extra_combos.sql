-- Build's Combos step on at 3 (T130 Part 3, 2026-12-21): after the win route and the Game Changers, Build places up to
-- three more complete combos the bracket allows, each one the commander's decks play together (every pair of its pieces
-- in the commander's own pair table). Judged on deck health against develop's order on a fresh development sample
-- (caps 0-3 all held 50%) and confirmed at 3 on a fresh final sample, both request modes. Only that one key changes;
-- rerunning it changes nothing.
update public.app_config
   set value = jsonb_set(value, '{build,extraCombos}', '3'::jsonb),
       updated_at = now()
 where key = 'scoring'
   and value ? 'build'
   and value -> 'build' -> 'extraCombos' is distinct from '3'::jsonb;
