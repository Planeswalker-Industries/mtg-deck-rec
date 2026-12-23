-- The sites deck links are now fetched from (T160), each with its own switch: a bot-protection answer turns that site
-- off here, as it does for Archidekt. Rows only, readable through the table's existing grants; a site that already has
-- a row keeps it, so rerunning changes nothing.
insert into public.share_import_sources (source)
values ('deckstats'), ('mtgtop8'), ('deckbox'), ('edhrec'), ('aetherhub'), ('scryfall')
on conflict (source) do nothing;
