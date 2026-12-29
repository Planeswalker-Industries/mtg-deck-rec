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

The worker stores a copy every night (`nightly/`) and each account deletion within minutes (`deletions/`), encrypted before they leave it. Copies stay 35 days and deletions 40, and for the first 30 nobody can delete or change either. The worker's Backblaze key can only add files, and the worker refuses one that can do more.

Whoever got hold of that key could still hide a name, upload it again, or add files of their own, since they are encrypted to a public key. Nothing of ours is lost by it: the versions underneath stay, and step 2 lists them all. But be wary of any file stored after the worker's server may have been broken into.

## Steps

1. **Stop writes.** Turn off the worker app on the VPS and leave the site on its error page. Nobody should sign in before step 8.
2. **Find the copy.** In Backblaze, create an application key for the backup bucket with *Read Only* access. Then, from the repository's root:

   ```sh
   corepack enable && yarn install --immutable
   export RESTORE_B2_KEY_ID=… RESTORE_B2_KEY=… BACKUP_B2_BUCKET=…
   yarn workspace @mtg/worker cli restore --list
   ```

   Take the newest whose size is like its neighbours'. One marked `HIDDEN` or `name uploaded again` was tampered with: the version listed is still the original, but prefer a copy stored before the first such mark.
3. **Open it.** Save the private key in a file outside the repository. Paths are absolute here and below, since the command runs in another folder.

   ```sh
   yarn workspace @mtg/worker cli restore --id <file id> --identity </path/to/key> --inspect
   ```

   It proves the copy whole and prints its rows for each table, and **the schema it was taken from**, a number like `20261229000300`.
4. **Make a database of that schema.** Create a Supabase project in `us-east-2` and link this checkout to it. Move every file in `supabase/migrations/` with a higher number out of the folder, run `supabase db push`, and move them back. The restore refuses any other schema: a newer migration may have changed settings that the copy would put back.
5. **Restore.**

   ```sh
   export DATABASE_URL=…   # the new project's session pooler address, port 5432
   yarn workspace @mtg/worker cli restore --id <file id> --identity </path/to/key>
   ```

   It fills the empty database and deletes again every account deleted since, all in one transaction: it says what it did, or it changed nothing. It lists each file of deletions it read. More than 25 accounts to delete stops it, for you to see whether those files are ours: compare their times with when the worker ran. Then run `supabase db push` once more for the newer migrations.
6. **Check the deletions.** If you restored Supabase's own backup instead, each file under `deletions/` since then names accounts to delete: `age -d -i <key file> <file>`, then delete those ids in the dashboard under Authentication, Users.
7. **Bring the rest back**, in this order, with `DATABASE_URL` still set:

   ```sh
   for job in sync:catalog sync:printings sync:tags sync:spellbook; do yarn workspace @mtg/worker cli $job; done
   ```

      Then `yarn workspace @mtg/worker cli restore --check`: nothing should point at nothing any more, except at a printing Scryfall has withdrawn.

   Set the new project's address and keys in Vercel, in GitHub's Actions secrets and on the VPS (`deploy/README.md` lists them), and enter the Google and email sign-in settings in its dashboard. Turn the worker on, and start EDHREC and TopDeck from the admin panel. **The crawl comes back switched off**, because whether Archidekt had refused us isn't in the copy: make sure it hadn't before switching it on. Run `cli sync:typesense --rebuild` last.
8. **Look before opening.** Sign in, open My decks and a saved deck, and compare a few cards. Then compare the restored counts with the last `player_backup` run the owner has in email or on the admin panel.
9. **Afterwards:** delete the read-only Backblaze key and the key file.

## Without our tools

A copy is an ordinary [age](https://age-encryption.org) file holding a gzipped tar: `age -d -i <key file> copy.tar.gz.age | tar -xz`. The manifest in it names each table's columns, rows and SHA-256; each `<table>.copy` loads with psql, after `set session_replication_role = replica;`:

```sql
\copy public.decks (id, user_id, …) from 'public.decks.copy'
```

Don't use `pg_restore --disable-triggers`: Supabase's role may not switch off the triggers of `auth.users`.

## Setting it up

Once, by the owner. A Backblaze account with two-factor sign-in, in the **US West** region: the database is in Ohio, and the region can't be changed later. On your own computer, make the key pair with `age-keygen -o key.txt`; it prints the public key. Keep `key.txt` in the password manager and once offline.

The bucket and the worker's key are made with the account's master key, which goes nowhere else. The console's *Write Only* keys may allow more than adding files, and the worker refuses those:

```sh
AUTH=$(curl -su "$MASTER_ID:$MASTER_KEY" https://api.backblazeb2.com/b2api/v3/b2_authorize_account)
API=$(jq -r .apiInfo.storageApi.apiUrl <<<"$AUTH"); TOKEN=$(jq -r .authorizationToken <<<"$AUTH"); ACCOUNT=$(jq -r .accountId <<<"$AUTH")
b2() { curl -s -H "Authorization: $TOKEN" -d "$2" "$API/b2api/v3/$1"; }

BUCKET=$(b2 b2_create_bucket '{"accountId":"'$ACCOUNT'","bucketName":"<a name of your own>","bucketType":"allPrivate","fileLockEnabled":true,
  "lifecycleRules":[{"fileNamePrefix":"nightly/","daysFromUploadingToHiding":34,"daysFromHidingToDeleting":1},
                    {"fileNamePrefix":"deletions/","daysFromUploadingToHiding":39,"daysFromHidingToDeleting":1}]}' | jq -r .bucketId)
b2 b2_update_bucket '{"accountId":"'$ACCOUNT'","bucketId":"'$BUCKET'","defaultRetention":{"mode":"compliance","period":{"duration":30,"unit":"days"}}}'
b2 b2_create_key '{"accountId":"'$ACCOUNT'","keyName":"worker","bucketId":"'$BUCKET'","capabilities":["listBuckets","readBucketRetentions","writeFiles"]}'
```

The last answer holds the worker's key, once. It, the bucket's name and the public key go into the worker app on the VPS (`BACKUP_B2_KEY_ID`, `BACKUP_B2_KEY`, `BACKUP_B2_BUCKET`, `BACKUP_AGE_RECIPIENT`). Each night the worker checks the lock and the rules above, and reports a bucket that no longer has them.

Nothing is sent until `app_config.backup` has `"enabled": true`. Switch it on once `/privacy` names Backblaze on the live site.

## Every three months

Do steps 2 to 6 with the newest copy and an empty local database, sign in as a restored test account, and write the date, the copy, the counts and the time it took in the audit ledger, and delete the local database.
