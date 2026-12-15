-- T141: the bracket limits of Wizards' Commander Brackets Beta Update (2026-12-14).
--
-- Game Changers: none at 1 and 2, up to 3 at 3, up to 6 at 4. Permanent Fast Mana (a Game Changer category): none
-- below 4, up to 3 at 4. Two-card combos (the commander and template slots count as pieces) from 4. Mass land denial
-- from 5. Extra-turn cards: none at 1, one at 2 and 3. A bracket left out of a limit has none.
--
-- Only these keys change; powerCuts, winRoutes, the tag ids and the extra-turn loop keys stay as they are. No new
-- objects, so no grants change.
update public.app_config
set value = value || jsonb_build_object(
  'gameChangerLimits', '{"1": 0, "2": 0, "3": 3, "4": 6}'::jsonb,
  'categoryLimits', '{"permanent_fast_mana": {"1": 0, "2": 0, "3": 0, "4": 3}}'::jsonb,
  'twoCardComboFromBracket', 4,
  'massLandDenialFromBracket', 5,
  'maxExtraTurnCards', '{"1": 0, "2": 1, "3": 1}'::jsonb
)
where key = 'brackets';
