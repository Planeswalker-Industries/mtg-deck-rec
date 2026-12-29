# Putting the site back

For whoever has to, without having seen it done. What the database holds is of three kinds:

| What | Comes back from | Takes |
| --- | --- | --- |
| Accounts, decks, collections, votes, feedback, settings | A backup (this page) | Minutes |
| Cards, printings, tags, combos, EDHREC, TopDeck | Their sources, by the syncs | About 4 hours, most of it EDHREC's paced fetch |
| Crawled decks, and the play rates worked out from them | The crawl, over about two months. Until then recommendations rest on EDHREC's numbers and TopDeck's decks | About 60 days |

**First choice, always:** if the Supabase project still exists, restore one of its own daily backups (dashboard, Database, Backups; the last 7 days). That brings back everything, crawled decks too. Then do step 6 here, or accounts deleted since that backup are back. Use the rest of this page when the project, or its backups, are gone.

## What you need

- **The private key**, a line starting `AGE-SECRET-KEY-`. The owner holds it. It is on no server, and without it no backup can be read.
- **The Backblaze account**, also the owner's.
- This repository, Node 24, Docker and the Supabase CLI.

## The backups

The worker stores a copy every night (`nightly/`) and each account deletion within minutes (`deletions/`), encrypted before they leave it. Copies stay 35 days, and for the first 30 nobody can delete or change one. The worker's Backblaze key can only add files. If it leaked, its holder could hide a name or upload it again, but the versions underneath stay, and step 3 lists them.

## Steps

1. **Stop writes.** Turn off the worker app on the VPS and leave the site on its error page. Nobody should sign in before step 7.
2. **Make a database.** Create a Supabase project in `us-east-2`, link this checkout to it and run `supabase db push`. Sign-in needs `supabase/config.toml`'s auth settings and the Google and email credentials entered again in its dashboard.
3. **Find the copy.** In Backblaze, create an application key for the backup bucket with *Read Only* access. Then:

   ```sh
   corepack enable && yarn install --immutable
   export RESTORE_B2_KEY_ID=… RESTORE_B2_KEY=… BACKUP_B2_BUCKET=…
   yarn workspace @mtg/worker cli restore --list
   ```

   Take the newest whose size is like its neighbours'. One marked `HIDDEN` or `name uploaded again` was tampered with: the listed version is still the original, but replace the worker's key before going on, and prefer a copy stored before the first such mark.
4. **Rehearse on your own machine** if there is any doubt: point `DATABASE_URL` at an empty local database with the migrations and run step 5 against that first.
5. **Restore.** Save the private key in a file outside the repository, and:

   ```sh
   export DATABASE_URL=…   # the new project's session pooler address, port 5432
   yarn workspace @mtg/worker cli restore --id <file id> --identity <key file>
   ```

   It opens the copy and proves it whole, fills the empty database and deletes again every account deleted since, all in one transaction: it says what it did, or it changed nothing. Rows that "wait for the catalog sync" are put right by step 7.
6. **Check the deletions.** The last lines say how many were read and how many accounts were deleted again. If you restored Supabase's own backup instead, each file under `deletions/` since then names accounts to delete: `age -d -i <key file> <file>`, then delete those ids under Authentication, Users.
7. **Bring the rest back**, in this order, with `DATABASE_URL` still set:

   ```sh
   for job in sync:catalog sync:printings sync:tags sync:spellbook; do yarn workspace @mtg/worker cli $job; done
   ```

   Then set the new project's address and keys in Vercel, in GitHub's Actions secrets and on the VPS (`deploy/README.md` lists them), turn the worker on, and start EDHREC, TopDeck and the crawl from the admin panel. Run `cli sync:typesense --rebuild` last.
8. **Look before opening.** Sign in, open My decks and a saved deck, and compare a few cards. Then compare the restored counts with the last `player_backup` run the owner has in email or on the admin panel.
9. **Afterwards:** delete the read-only Backblaze key and the key file.

## Without our tools

A copy is an ordinary [age](https://age-encryption.org) file holding a gzipped tar: `age -d -i <key file> copy.tar.gz.age | tar -xz`. The manifest in it names each table's columns, rows and SHA-256; each `<table>.copy` loads with psql, after `set session_replication_role = replica;`:

```sql
\copy public.decks (id, user_id, …) from 'public.decks.copy'
```

Don't use `pg_restore --disable-triggers`: Supabase's role may not switch off the triggers of `auth.users`.

## Every three months

Do steps 3 to 6 with the newest copy and an empty local database, write the date, the copy, the counts and the time it took in the audit ledger, and delete the local database.
