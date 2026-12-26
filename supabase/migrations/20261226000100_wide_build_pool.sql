-- A build on a small budget may read further down a commander's list (2026-12-26): the 400 most played cards don't hold
-- enough low-priced ones for a whole deck at about $10. Data only: the most candidates one read may ask for goes from 400
-- to 1200 (WIDE_POOL_SIZE, packages/core/src/scoring/rank.ts). The app asks for more than 400 only when a build with money to
-- spend came out short, as a second read.
--
-- Cost, measured locally on four commanders: 400 cards take 175 ms and 1.5 MB, 1200 take 335 ms and 3.4 MB. Anyone may call
-- these functions directly, so that is also what one uncached call can now cost.
--
-- Rollback: set it back to 400. Builds then read 400 cards twice and stay short, as before.
update public.app_config
   set value = jsonb_set(value, '{poolCards}', '1200'::jsonb),
       updated_at = now()
 where key = 'serving_limits'
   and (value ->> 'poolCards')::integer < 1200;
