-- The artist of each printing (owner, 2026-12-07; contract v45): the collection page heads itself with the art of a
-- printing the player owns, and art is always credited. Filled by sync:printings, which adds the artist to its
-- content hash, so the next run fills every existing row once. Until then a printing's artist is null and the page
-- falls back to the card's own art and artist.
alter table public.printings add column artist text;

-- Unchanged policy: printings are public catalog data (select for anon and authenticated, as before).
grant select on public.printings to anon, authenticated;
