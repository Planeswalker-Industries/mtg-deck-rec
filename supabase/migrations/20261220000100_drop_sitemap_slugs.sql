-- Drop sitemap_slugs (T154; approved by the owner on 2026-12-19). Since #379 (released to main in #381) the sitemaps
-- list only the card and commander pages that ask to be indexed (enough corpus decks, app_config.corpus.fullDecks) and
-- read them through PostgREST: the commander index (`commander_keys` with its stats) and card slugs paged by slug.
-- Nothing calls this function any more: no code in the repo, and no function, view, policy or trigger refers to it,
-- locally or on hosted (checked 2026-12-19). It ships a release after the code that stopped calling it, so the old
-- deployment never meets a database without it.
--
-- The partial index cards_sitemap_slugs (20260914002100) stays: the sitemap's paged card read walks it in slug order,
-- which keeps each page well under the anon role's statement timeout. No cascade: if something still depended on the
-- function, the drop should fail rather than take that object with it.

drop function if exists public.sitemap_slugs();
