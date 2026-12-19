-- Drop the retired per-request rec functions, their timeout log and their switch (T081, T153; approved by the owner on
-- 2026-12-18). Recommendations read the serving tables through the serving_* functions, which the precompute worker
-- fills (T055). Nothing has called rec_add_candidates, rec_swap_candidates or rec_card_roles since that release, and
-- 20261006000200_retire_rec_functions.sql left them in place only while a rollback to the build before it was still
-- possible. No such rollback is wanted now. Nothing reads app_config.recs (the servingReads switch) any more.
-- rec_timeouts is not empty: it holds a couple of timeout rows logged before the functions were retired, nothing has
-- written to it since, and they go with it.
--
-- log_rec_timeout (which the app called when a rec function timed out) goes before the table it writes. No cascade: if
-- something still depended on one of these objects, the drop should fail rather than take that object with it.

drop function if exists public.rec_add_candidates(integer[], integer, real, smallint, integer[], boolean, integer[], integer);
drop function if exists public.rec_add_candidates(integer[], real[], real, smallint, integer[], boolean, integer[], integer);
drop function if exists public.rec_swap_candidates(integer, integer[], smallint, boolean, integer[], integer);
drop function if exists public.rec_card_roles(integer[], uuid[]);
drop function if exists public.log_rec_timeout(text, integer, integer[], smallint, boolean);

-- Its id sequence is owned by the table and goes with it.
drop table if exists public.rec_timeouts;

delete from public.app_config where key = 'recs';
