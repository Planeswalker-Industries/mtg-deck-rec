-- From which bracket the commander and two more cards may make a combo (owner, 2026-12-30).
--
-- Commander Spellbook's version 8 labels such a combo 1 and leaves brackets 1 to 3 to the table's judgement, where its
-- letters mostly put it at 3. The commander is always at hand, so we keep it at 3. `comboMinBracket` (@mtg/core) applies
-- it for the deck in hand, and collate stores it for the combos that work with that commander alone.
--
-- Only this key changes. No new objects, so no grants change.
update public.app_config
set value = value || jsonb_build_object('commanderComboFromBracket', 3)
where key = 'brackets';
