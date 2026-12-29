import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { aggregateCorpus } from './jobs/aggregate-corpus';
import { backupPlayers } from './jobs/backup';
import { collate, COLLATE_SOURCES, type CollateSource } from './jobs/collate';
import { readCollections } from './jobs/eval-collections';
import { evalDiscover } from './jobs/eval-discover';
import { probeGrade, readGradeData } from './jobs/eval-grade';
import { evalHealth, fitHealth, judgeFinal } from './jobs/eval-health';
import { evalHoldout } from './jobs/eval-holdout';
import { countPrecons, readPreconSets } from './jobs/eval-precons';
import { evalRanker } from './jobs/eval-ranker';
import { parseExtraCombos } from './jobs/eval-rebuild';
import { reviewBuilds } from './jobs/eval-review-builds';
import { importGameChangers } from './jobs/import-game-changers';
import { precompute, PRECOMPUTE_PARTS, type PrecomputePart } from './jobs/precompute';
import { deletionsSince, listBackups, looseReferences, MAX_DELETED_AGAIN, restorePlayers } from './jobs/restore';
import { serve } from './jobs/serve';
import { syncCatalog } from './jobs/sync-catalog';
import { syncEdhrec } from './jobs/sync-edhrec';
import { syncSearchIndex } from './jobs/sync-search-index';
import { syncSpellbook } from './jobs/sync-spellbook';
import { syncPrintings } from './jobs/sync-printings';
import { syncTags } from './jobs/sync-tags';
import { STORES, syncAllStorePrices, syncStorePrices, type Store } from './jobs/sync-store-prices';
import { syncTopdeck } from './jobs/sync-topdeck';
import { parseReceipt, unseal } from './lib/backup/archive';
import { b2, type B2 } from './lib/backup/b2';
import { connect, type Sql } from './lib/db';
import { downloadBulk, getBulkIndex, type BulkType } from './lib/bulk';

/** eval:review-builds draws a missing --seed below this: any whole number seededRandom takes (31 bits). */
const REVIEW_SEED_RANGE = 2 ** 31 - 1;

const USAGE = `Usage: yarn workspace @mtg/worker cli <command>

Commands:
  bulk:download [type...]   Download Scryfall bulk files to MTG_DATA_DIR/bulk (default: oracle_cards oracle_tags)
  sync:catalog [--force]    Oracle Cards → cards, name aliases, functional twins (skips if the file is unchanged)
  sync:printings [--force]  All Cards → printings, card stats (staple score), cheapest prices, flavor and printed names (after sync:catalog)
  sync:tags [--force]       Oracle Tags → tags, hierarchy, card taggings (after sync:catalog)
  sync:spellbook [--force]  Commander Spellbook's combo export → spellbook.combos, spellbook.features, as published (skips if the export is unchanged)
  sync:edhrec [--limit N]   EDHREC's commander pages → edhrec.commanders, edhrec.commander_cards, as published (about 3.5 h;
                            --limit fetches only the first N pages, recorded as a trial run the collator ignores)
  sync:topdeck [--limit N]  TopDeck's competitive EDH tournaments → topdeck.tournaments, topdeck.decks, as published
                            (needs TOPDECK_API_KEY; paced and windowed by app_config.topdeck; --limit reads only the first N windows)
  sync:store-prices [--force] [store]
                            Mana Pool's and Card Kingdom's price lists → store_prices (or one store: manapool, cardkingdom);
                            fetched only if changed, at most hourly by Card Kingdom's terms (the worker keeps the schedule)
  collate [--force] [--only source,...]
                            Raw sources → corpus: decks (archidekt, topdeck, user), edhrec, spellbook; only what changed
                            (--force: every source, and the removal gate lets a big drop through)
  sync:typesense [--rebuild]
                            Drain public.search_index_queue into the search index (--rebuild: build every
                            collection from scratch and move the aliases when it is done)
  import:game-changers <file.csv> [--apply --source <url>]
                            Wizards' Game Changer list (name,category; kept under MTG_DATA_DIR, never in the repo) →
                            game_changer_cards, then cards.game_changer (T141). Prints additions, removals,
                            recategorisations, totals per category and mismatches with Scryfall's flag; writes nothing
                            while any name or category doesn't resolve. --apply writes the differences in one
                            transaction, recording --source (the announcement's URL) on the rows it writes
  aggregate:corpus [--force]
                            The full rebuild: the collated corpus.decks → commander and card play-rate stats, then every
                            score (refuses an empty corpus; the worker's precompute passes keep the same tables current)
  precompute [--part name,...] [--full] [--force]
                            The serving tables the recommendations read (T055): commanders (stats and scores of
                            commanders whose decks changed), baseline (the nightly baseline, then every score),
                            grade (the card grade's inputs, after the baseline), scores, substitutes, roles, combos. Default: every part, each only if its inputs moved
                            (--full: rebuild every substitute list and score; --force: past the sanity gates)
  backup                    Store an encrypted copy of the players' data now, as the worker does nightly (BACKUP_* in its environment)
  restore --list            The stored copies, hidden and superseded ones too (RESTORE_B2_KEY_ID, RESTORE_B2_KEY, BACKUP_B2_BUCKET)
  restore --check           References that point at nothing in DATABASE_URL, for after the syncs
  restore --receipt '<line from the daily email>' [--file <path>]  --identity <key file> [--inspect] [--max-deletions N] [--without-deletions]
                            Absolute paths. --inspect only opens a copy and says its schema and rows. Without a receipt:
                            --id <fileId> or --file <path>, and --without-receipt.
                            Put a copy into DATABASE_URL, an empty database with the migrations, and delete again the
                            accounts deleted since (deploy/RECOVERY.md)
  precompute-ease [--force]  Check due EASE models and fit changes. --force checks every model now. Ctrl-C stops
                            between models; the next run takes the rest.
  eval:holdout [--candidate file.json] [--no-harm] [--time-split [--snapshot-month YYYY-MM]] [--full | --only sections] [--from file [--start-over]]
                            The offline evaluation (T058): grades adds, cuts and collection mode on held-out decks;
                            with a candidate ({"scoring": ..., "corpus": ...} over today's settings), runs both and
                            applies the gate (its corpus.countTopdeckDecks trains it on the sources it counts);
                            --time-split holds out the decks newer than the EDHREC snapshot
                            (for anything EDHREC touches; --snapshot-month pins that month, since every EDHREC
                            fetch moves it). --full adds the slow report-only sections (simulate, builds, repair,
                            neighbours); --only builds,repair picks sections (adds always run; also cuts, collection).
                            --from reads an eval:ranker snapshot instead of the database. Today's settings
                            fold in app_config.learned_ranker as the app does. A v4 candidate in scoring.learned
                            fits packed EASE on the training decks and grades Add and Fix with the deck-only row.
                            --no-harm judges a candidate on "recall holds" (its interval reaches zero or above)
                            instead of "recall rises"; buckets and non-staple recall are checked the same.
                            A candidate that sets only Build-only keys (scoring.build's scorer, qualityFloor and pair
                            gate) in a run without the builds section stops after reading it: nothing graded reads them.
                            With --from, each arm's finished commanders are saved under MTG_DATA_DIR/eval-cache/progress:
                            after a stop, the same command continues when the snapshot, the candidate file and the
                            evaluation code are unchanged, and otherwise starts over and says what changed. The report
                            says when it was resumed; --start-over ignores what was saved. A run on the database saves
                            nothing, since the database can change before the run is continued.
                            Exits 1 when the gate fails. Report in MTG_DATA_DIR/reports; reads only
  eval:ranker --snapshot file | --from file [--held-after YYYY-MM] [--fit-decks N] [--eval-decks N] [--guard J]
              [--final] [--bracket-test] [--count-topdeck] [--rebuild [--rebuild-decks N] [--collections file] [--extra-combos N] [--pair-gate | --live [--health score.json [--grade-rows h.json,hu.json --grade-data file
                [--no-pairs | --final --grade-pick collection=hu,allCards=hu --leave-out ids.json [--again]]]]]]
              [--sample-out ids.json [--sample-min N]] [--start-over]
              [--band-matched] [--band-targets] [--bracket-builds --collections file [--also "name|name"] [--checklist-against file]
                [--pair-gate-at share] [--played-band asked]]
              [--without "feature[,feature…]"] [--row file.json]
              [--journey --ease-row v4.json [--ease-row-pruned v4.json --ease-links N] [--rebuild-decks N]
              [--swap-pick arm] [--fix-pick arm]]
              [--ease-ridge share] [--ease-cards N] [--ease-stale-from YYYY-MM] [--ease-neutral q] [--ease-links N]
              [--grade --grade-data file --precon-sets file]
                            The learned-ranker experiment: --snapshot reads the database once into a file; --from
                            grades every signal alone and conditional logits fitted on older decks against today's
                            ranking, on decks updated after --held-after (half of them; --final grades the other
                            half, once). --bracket-test grades decks with an author's bracket at brackets 2, 3
                            and 4. --count-topdeck counts TopDeck's decks in the rates (the fit set and graded
                            decks stay player decks). --rebuild runs the rebuild test (T122, T127) on the same split:
                            Build's scorer per mode (v2, v2 + the pair gate, the blend + the gate), each deck rebuilt
                            from its own cards plus a binder and from all cards, graded on what of the deck comes
                            back, with the verdict rule's pick per mode; --collections adds the real-collection pass
                            (a file from eval:collections). With --pair-gate (T145) the arms are the pair gate's:
                            "live" (the gate over every bracket, not the site's gate today) against the band gate (the
                            asked bracket and above, own pairs gated) at each candidate threshold, with the pick rule's threshold.
                            With --live (T132) the arms are Build's two scorers, the blend and the learned row, each
                            built as the site builds: the live pair gate, the asked bracket group's targets
                            (--band-targets is implied) and the power limit; no verdict. --health score.json (a row
                            from eval:health --fit) also reads every build and each graded deck by the deck-health
                            checks and that score: the report opens with which scorer's builds work better per mode.
                            --band-matched fits bracket-specific play rates. With --bracket-builds, it enables the
                            matched blend and the exclusive power ceiling. Supply the fitted v2 with --row.
                            --bracket-builds runs the bracket check (T139) on the same split: the base's 50
                            most-decked commanders built at brackets 2 to 5 from all cards and from the ManaBox
                            collection in --collections, each build read by our rules and by its power (mean cEDH
                            rate against cut points from the corpus), with Game Changers, tutors, combos and
                            recovery per bracket. --row file.json builds with that v2 row. --also builds the
                            commanders whose names start so (|-separated) beside them, in the per-commander table.
                            Each build is also graded on the Build checklist (T142): the Deck stats lines and every
                            bracket limit at the bracket asked, written to build-checklist-<stamp>.json; with
                            --checklist-against an earlier such file, the report lists every line that got worse.
                            --pair-gate-at builds with the band gate at that share (T145); --played-band asked makes
                            the checklist's "almost never played" read the asked bracket and above (its own switch).
                            --band-targets (T143) turns scoring.corpus.bandTargets on for the run: --bracket-builds
                            and --rebuild build at the asked bracket group's targets, from the training decks' groups
                            (the checklist grades every run against those groups, on or off).
                            --without "new card" also fits the exported v2 row with those features (names from the v2
                            list) held at 0: their columns leave the solve, so the other weights re-fit; graded as
                            "app v2 refit without ..." beside "app v2"; writes learned-ranker-without-<name>-<stamp>.json
                            (reports) and .sql (hosted-sync), and learned-ranker-rollback-<stamp>.sql restoring the
                            snapshot's live row. --row file.json (with --rebuild) grades that v2 row as the v2 arm.
                            Each run also fits a v4 row (v2 + the deck's EASE score, T125), graded as "app v2 + EASE"
                            and written to eval-cache/learned-ranker-v4-ease-<stamp>.json (no SQL).
                            --journey (with --ease-row, T125 Task 7b) grades EASE in the two steps a complete deck
                            runs: Swap (a deck card's stand-in, its pool read from the local database's
                            serving_swap_candidates, ranked by today's blend, EASE alone, the v2 and v4 rows; the
                            answer is the card it stood in for) and Fix (the repair check's adds by the blend, the v2
                            row and the v4 row). --swap-pick and --fix-pick (with --final) name the arms the
                            development half chose. --ease-row-pruned (with --ease-links N) adds a v4 row fitted
                            on pruned EASE as its own arm (T125 Task 9).
                            --grade (T131) fits the card grade's two v5 rows on the development half: H on hidden
                            cards, HU pooled with upgraded precons' kept stock spells (--precon-sets; play-reading
                            columns at 0), with --grade-data from eval:grade --data-out. Reports recall beside the
                            live v2 row and each weight's sign and rank (never values); rows go to eval-cache only.
                            --grade-rows (with --rebuild --live --health and --grade-data, T131) builds with each v5
                            row beside the blend and v2, every card's grade inputs as the fit computed them, pairs
                            each row's builds against the mode's fallback scorer on the health score and names the row
                            each mode picks (or none) by the rule in the report. With --final, --grade-pick names
                            the arm each mode froze (or none) and only those build; the verdict per mode follows.
                            --no-pairs (with one --grade-rows file, live Build's row) builds live Build and the same
                            build with no pair signal in its scores instead: which works better per pool, and the
                            cards pairing puts in at any play rate. Development half only.
                            The final half is read once (MTG_DATA_DIR/eval-cache/final-reads.json): a second read
                            needs --again, which the report records. --leave-out (with --rebuild) never draws the
                            decks a --sample-out file lists, and draws the rest fresh.
                            --rebuild and --bracket-builds save each finished commander and collection under
                            MTG_DATA_DIR/eval-cache/progress: after a stop, the same command continues when its files
                            and the evaluation code are unchanged, and otherwise starts over and says what changed. The
                            report says when it was resumed; --start-over ignores what was saved.
                            --extra-combos N (with --rebuild, T130) builds every arm with the Combos step's cap
                            (scoring.build.extraCombos) at N; with --health the rows file beside the report then
                            carries each build's health score, bracket reached, broken rules and complete combos, so
                            runs at each cap (and one on develop's order) pair deck by deck.
                            --sample-out writes the deck ids the run would grade (the rebuild test's, the journey's,
                            or with neither the recall's) into a file under MTG_DATA_DIR, beside those already
                            there, and stops: how a half's earlier reads are listed. --sample-min N (with
                            --journey) is the commander floor older journey runs sampled with.
                            --bracket-builds --row takes a v5 row too (with --grade-data): both modes build with it.
                            --ease-links N fits and exports the v4 row on EASE pruned to each card's top N links
                            (the colour fallback stays full), as a table of top links would serve it.
                            --ease-ridge sets EASE's ridge as a share of a commander's training decks, --ease-cards its
                            card cap per commander (sweeps; the report's EASE line shows them). --ease-stale-from also
                            grades the v4 row on EASE models that never saw cards printed from that month (the
                            release-slice check: a set out, no EASE refresh yet). --ease-neutral q gives a card
                            outside an EASE model the q quantile of the deck's scores over today's list, not the mean.
                            The snapshot must be under MTG_DATA_DIR. Report in MTG_DATA_DIR/reports
  eval:collections [--manabox file]
                            Real collections as the rebuild test's collection pass's pools (T122): the hosted user
                            collections and a ManaBox export, as card ids under neutral names, into
                            MTG_DATA_DIR/eval-cache/collections-<date>.json. Run against hosted with the read-only role
                            (tsx --env-file=.env.hosted.readonly src/cli.ts eval:collections …); reads only
  eval:discover [--collections file] [--trials N] [--seed N]
                            Commander discovery's ranking and floor (app_config.scoring.discover), on the local database:
                            how often a commander whose deck (and its near-duplicates, left out of the counts) is hidden
                            in a synthetic collection is listed, against average deck overlap and popularity; every
                            commander's score against real collections (default
                            MTG_DATA_DIR/eval-cache/collections-2026-12-15.json) and random ones; what the configured
                            floor and minShare mark beside the baseline's percentiles, ending on the recommended
                            settings. Real collections appear as aggregates only. About half a minute. Report in MTG_DATA_DIR/reports; reads only
  eval:precons [--from file --precon-sets file [--split file]]
                            The deck-health test pairs (T132). Alone: which Commander sets each card is printed in, into
                            MTG_DATA_DIR/eval-cache/precon-sets-<date>.json (run against the database the snapshot came
                            from: tsx --env-file=.env.hosted.readonly src/cli.ts eval:precons); reads only. With --from
                            (an eval:ranker snapshot) and --precon-sets: finds the stock precons (a list several players
                            hold unchanged, its cards from one Commander set), players' upgraded versions and damaged
                            copies of both, and prints counts per half of commanders, nothing else. --split checks the
                            halves against a saved split and fails when a commander changed half
  eval:health --from file --precon-sets file [--split file] [--per-commander N] [--values file]
              [--fit | --final --score file]
                            The deck-health checks' tests (T132), on the development half of the precon commanders: each
                            candidate check (simulated opening turns, shared theme, answers; no play rates) against
                            damaged copies and against players' upgraded precons, and which checks stay. The final half
                            is not read. --per-commander caps the upgraded decks per commander (a timing run). --values
                            keeps the development half's check values in that file (under MTG_DATA_DIR/eval-cache) and
                            reads them from it when it is there, with no game simulated. --fit fits the health score on
                            the development half, judges it by folds of commanders and writes its row to
                            MTG_DATA_DIR/eval-cache/health-score-<stamp>.json (weights in no report). --final --score
                            <that row> --split <saved split> reads the final half, once: the row against its bar and
                            each kept check against its tests; a second run is refused. About 25
                            minutes a half; run with NODE_OPTIONS=--max-old-space-size=10000. Report in
                            MTG_DATA_DIR/reports
  eval:grade --data-out | --from file --precon-sets file --grade-data file --probe
             | --from file --row v5.json --grade-data file --page
             | --from local-snapshot --grade-data local-file --parity
                            The card grade's inputs (T131). --data-out: each card's lowest-priced regular printing,
                            the functional tags' hierarchy and labels, into MTG_DATA_DIR/eval-cache/grade-data-<date>.json
                            (run against the database the snapshot came from: tsx --env-file=.env.hosted.readonly
                            src/cli.ts eval:grade --data-out); one read-only transaction. --probe: on the development
                            half of precon commanders, the share of kept-against-cut stock spells each input favours,
                            with an interval over commanders. --page: the owner's page of what a v5 row changes in a
                            Build (T131): ten commander sets from every card at brackets 3 and 4, as hosted builds and
                            with the row, the cards only one build holds with images, jobs, mana value and lowest
                            price; MTG_DATA_DIR/reports/grade-page-<time>.html. --parity: on a snapshot of the local
                            database (every counted deck the base) and --data-out read from it, the grade columns a
                            Build request computes from serving_grade_inputs against the fit's, 200 pairs; fails on a
                            difference over 1e-6. Report in MTG_DATA_DIR/reports
  eval:review-builds --left panel.txt --right panel.txt --commanders "name|name" --asks "3|4|5, switch off"
                     [--mode collection] [--seed N] [--left-label text] [--right-label text] [--name file]
                            The blind review (T145): two --bracket-builds --also panels of the same commanders under
                            two settings become one page of the cards each build has and the other lacks, per
                            commander (name prefix) and ask, sides shuffled by --seed (default random, kept in the key), with Scryfall images from the
                            local catalog. Writes MTG_DATA_DIR/reviews/<name>.html and the key (which side is which)
                            to <name>.key.json, never linked from the page
  serve [--once]            The VPS worker: deck lookups, then the daily crawl, collation, stats rebuilds and EDHREC
                            fetches as app_config.worker schedules them (--once: one pass, no EDHREC fetch)`;

/** The value after a flag, as in `--limit 30`. */
const flagValue = (args: string[], flag: string) => {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
};

const needFlag = (args: string[], name: string): string => {
  const value = flagValue(args, name);
  if (value === undefined) throw new Error(`${name} is missing`);
  return value;
};

/** B2 with a key that may list and read, made for a restore: never the worker's. */
function restoreStore(): B2 {
  const [keyId, key, bucket] = ['RESTORE_B2_KEY_ID', 'RESTORE_B2_KEY', 'BACKUP_B2_BUCKET'].map((name) => {
    const value = process.env[name];
    if (!value) throw new Error(`restore: ${name} is not set`);
    return value;
  }) as [string, string, string];
  return b2({ keyId, key, bucket, ...(process.env.BACKUP_B2_API_URL ? { apiUrl: process.env.BACKUP_B2_API_URL } : {}) });
}

async function withDatabase<T>(work: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = connect();
  try {
    return await work(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const force = args.includes('--force');

  switch (command) {
    case 'bulk:download': {
      const types = (args.length > 0 ? args : ['oracle_cards', 'oracle_tags']) as BulkType[];
      const index = await getBulkIndex();
      for (const type of types) {
        const entry = index.find((e) => e.type === type);
        if (!entry) throw new Error(`Unknown bulk type "${type}". Available: ${index.map((e) => e.type).join(', ')}`);
        await downloadBulk(entry);
      }
      return;
    }
    case 'backup':
      return void (await withDatabase((sql) => backupPlayers(sql)));
    case 'restore': {
      const file = flagValue(args, '--file');
      const id = flagValue(args, '--id');
      if (args.includes('--list')) {
        for (const copy of await listBackups(restoreStore()))
          console.log(
            `${copy.uploadedAt.toISOString()}  ${String(copy.bytes).padStart(10)} bytes  ${copy.fileId}  ${copy.name}` +
              `${copy.hidden ? '  HIDDEN since' : ''}${copy.superseded ? '  name uploaded again since' : ''}`,
          );
        return;
      }
      if (args.includes('--check')) {
        const loose = await withDatabase(looseReferences);
        for (const { constraint, target, rows } of loose)
          console.log(`restore: ${rows} rows of ${constraint} point at nothing in ${target}`);
        console.log(
          loose.length === 0 ? 'restore: every reference has its row.' : 'restore: a printing Scryfall has withdrawn stays that way.',
        );
        return;
      }
      const line = flagValue(args, '--receipt');
      const receipt = line === undefined ? null : parseReceipt(line);
      if (!receipt && !args.includes('--without-receipt'))
        throw new Error(
          "restore: --receipt '<the line from the daily email>' says which copy, and proves it is ours. Without one: --id or --file, and --without-receipt",
        );
      const from = id ?? receipt?.fileId;
      if (file === undefined && from === undefined) throw new Error('restore: name one copy, with --id (see --list) or --file');
      const identity = (await readFile(needFlag(args, '--identity'), 'utf8'))
        .split(/\r?\n/)
        .find((line) => line.startsWith('AGE-SECRET-KEY-'));
      if (!identity) throw new Error('restore: --identity names a file without an age private key');
      const offline = args.includes('--without-deletions');
      const store = offline ? null : restoreStore();
      const sealed = file === undefined ? await (store ?? restoreStore()).download(from ?? '') : await readFile(file);
      const backup = await unseal(sealed, identity, receipt);
      const { manifest } = backup;
      if (!receipt) console.warn('restore: --without-receipt: nothing shows that this copy is ours.');
      if (args.includes('--inspect')) {
        console.log(`restore: taken ${manifest.takenAt} from schema ${manifest.schema}; whole. Rows:`);
        for (const table of manifest.tables) console.log(`${String(table.rows).padStart(10)}  ${table.name}`);
        return;
      }
      const files = store ? await deletionsSince(store, manifest.takenAt, identity) : [];
      for (const { name, uploadedAt, deletions } of files)
        console.log(
          `restore: ${uploadedAt.toISOString()}  ${deletions ? `${deletions.length} deletions` : 'UNREADABLE, passed over'}  ${name}`,
        );
      const deletions = files.flatMap((one) => one.deletions ?? []);
      if (offline)
        console.warn('restore: --without-deletions: accounts deleted since this copy come back. Never open such a database to players.');
      const maxDeletedAgain = Number(flagValue(args, '--max-deletions') ?? MAX_DELETED_AGAIN);
      const done = await withDatabase((sql) => restorePlayers(sql, backup, deletions, { maxDeletedAgain }));
      console.log(`restore: ${done.rows} rows of ${manifest.tables.length} tables from ${manifest.takenAt}, each table whole.`);
      console.log(`restore: ${deletions.length} deletions read; ${done.deletedAgain} accounts deleted again.`);
      for (const [constraint, rows] of Object.entries(done.waitingForCatalog))
        console.log(`restore: ${rows} rows wait for the catalog sync: ${constraint}`);
      return;
    }
    case 'sync:catalog':
      return syncCatalog({ force });
    case 'sync:printings':
      return syncPrintings({ force });
    case 'sync:tags':
      return syncTags({ force });
    case 'sync:spellbook':
      await syncSpellbook({ force });
      return;
    case 'sync:store-prices': {
      const store = args.find((a) => !a.startsWith('--'));
      if (store === undefined) await syncAllStorePrices({ force });
      else if ((STORES as string[]).includes(store)) await syncStorePrices(store as Store, { force });
      else throw new Error(`Unknown store ${store}: use ${STORES.join(' or ')}.`);
      return;
    }
    case 'sync:edhrec': {
      const limitArg = flagValue(args, '--limit');
      const limit = limitArg === undefined ? undefined : Number(limitArg);
      if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new Error('--limit needs a whole number of pages');
      await syncEdhrec(limit === undefined ? {} : { limit });
      return;
    }
    case 'sync:topdeck': {
      const limitArg = flagValue(args, '--limit');
      const limit = limitArg === undefined ? undefined : Number(limitArg);
      if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new Error('--limit needs a whole number of windows');
      await syncTopdeck(limit === undefined ? {} : { limit });
      return;
    }
    case 'collate': {
      const only = flagValue(args, '--only')?.split(',');
      const unknown = only?.filter((s) => !(COLLATE_SOURCES as readonly string[]).includes(s)) ?? [];
      if (unknown.length > 0) throw new Error(`Unknown source ${unknown.join(', ')}. Sources: ${COLLATE_SOURCES.join(', ')}`);
      await collate({ force, ...(only ? { only: only as CollateSource[] } : {}) });
      return;
    }
    case 'precompute-ease': {
      // Ctrl-C stops between models and closes the run as abandoned, so the next run can start at once and take the
      // rest; a second Ctrl-C ends the process.
      const stop = new AbortController();
      process.once('SIGINT', () => {
        console.log('precompute-ease: stopping after the models in hand');
        stop.abort();
      });
      await precompute({ parts: ['ease'], force, signal: stop.signal });
      return;
    }
    case 'precompute': {
      const parts = flagValue(args, '--part')?.split(',');
      const unknown = parts?.filter((p) => !(PRECOMPUTE_PARTS as readonly string[]).includes(p)) ?? [];
      if (unknown.length > 0) throw new Error(`Unknown part ${unknown.join(', ')}. Parts: ${PRECOMPUTE_PARTS.join(', ')}`);
      await precompute({ full: args.includes('--full'), force, ...(parts ? { parts: parts as PrecomputePart[] } : {}) });
      return;
    }
    case 'eval:holdout': {
      const candidatePath = flagValue(args, '--candidate');
      const snapshotMonth = flagValue(args, '--snapshot-month');
      const only = flagValue(args, '--only');
      const holdoutFrom = flagValue(args, '--from');
      await evalHoldout({
        ...(holdoutFrom ? { snapshotIn: holdoutFrom } : {}),
        ...(candidatePath ? { candidatePath } : {}),
        noHarm: args.includes('--no-harm'),
        ...(snapshotMonth ? { snapshotMonth } : {}),
        ...(only ? { only: only.split(',') } : {}),
        timeSplit: args.includes('--time-split'),
        full: args.includes('--full'),
        command: [command, ...args.filter((arg) => arg !== '--start-over')],
        startOver: args.includes('--start-over'),
      });
      return;
    }
    case 'eval:collections': {
      const manabox = flagValue(args, '--manabox');
      await readCollections(manabox ? { manabox } : {});
      return;
    }
    case 'eval:discover': {
      const collectionsFile = flagValue(args, '--collections');
      const trialsArg = flagValue(args, '--trials');
      const seedArg = flagValue(args, '--seed');
      const trials = trialsArg === undefined ? undefined : Number(trialsArg);
      const seed = seedArg === undefined ? undefined : Number(seedArg);
      if (trials !== undefined && !(Number.isInteger(trials) && trials > 0)) throw new Error('--trials needs a whole number above 0');
      if (seed !== undefined && !Number.isInteger(seed)) throw new Error('--seed needs a whole number');
      await evalDiscover({
        ...(collectionsFile ? { collectionsFile } : {}),
        ...(trials === undefined ? {} : { trials }),
        ...(seed === undefined ? {} : { seed }),
      });
      return;
    }
    case 'eval:precons': {
      const preconsFrom = flagValue(args, '--from');
      const setsFile = flagValue(args, '--precon-sets');
      const splitFile = flagValue(args, '--split');
      if (!preconsFrom) {
        if (setsFile || splitFile) throw new Error('eval:precons: --precon-sets and --split go with --from <snapshot>.');
        await readPreconSets();
        return;
      }
      if (!setsFile) throw new Error('eval:precons --from needs --precon-sets <file> (written by eval:precons alone).');
      countPrecons({ snapshotIn: preconsFrom, setsFile, ...(splitFile ? { splitFile } : {}) });
      return;
    }
    case 'eval:grade': {
      if (args.includes('--data-out')) {
        await readGradeData();
        return;
      }
      const gradeFrom = flagValue(args, '--from');
      const setsFile = flagValue(args, '--precon-sets');
      const dataFile = flagValue(args, '--grade-data');
      if (args.includes('--page')) {
        const rowFile = flagValue(args, '--row');
        if (!gradeFrom || !rowFile || !dataFile)
          throw new Error('eval:grade --page needs --from <snapshot>, --row <v5 row> and --grade-data <file>.');
        await evalRanker({
          snapshotIn: gradeFrom,
          rowFile,
          gradeDataFile: dataFile,
          bracketBuilds: true,
          liveBuilds: true,
          gradePage: true,
        });
        return;
      }
      if (args.includes('--parity')) {
        if (!gradeFrom || !dataFile)
          throw new Error('eval:grade --parity needs --from <snapshot of the local database> and --grade-data <file read from it>.');
        await evalRanker({ snapshotIn: gradeFrom, gradeDataFile: dataFile, gradeParity: true });
        return;
      }
      if (!args.includes('--probe')) throw new Error('eval:grade: --data-out, --probe, --page or --parity.');
      if (!gradeFrom || !setsFile || !dataFile)
        throw new Error('eval:grade --probe needs --from <snapshot>, --precon-sets <file> and --grade-data <file>.');
      probeGrade({ snapshotIn: gradeFrom, setsFile, dataFile });
      return;
    }
    case 'eval:health': {
      const healthFrom = flagValue(args, '--from');
      const setsFile = flagValue(args, '--precon-sets');
      const splitFile = flagValue(args, '--split');
      const perCommander = flagValue(args, '--per-commander');
      const valuesFile = flagValue(args, '--values');
      const scoreFile = flagValue(args, '--score');
      const fit = args.includes('--fit');
      const final = args.includes('--final');
      if (!healthFrom || !setsFile) throw new Error('eval:health needs --from <snapshot> and --precon-sets <file>.');
      if (final && fit) throw new Error('eval:health: --fit fits on the development half and --final only judges; one of them.');
      if (final !== (scoreFile !== undefined)) throw new Error('eval:health: --final and --score <row written by --fit> go together.');
      if (perCommander !== undefined && !(Number.isInteger(Number(perCommander)) && Number(perCommander) > 0))
        throw new Error('eval:health: --per-commander takes a whole number above 0.');
      const options = {
        snapshotIn: healthFrom,
        setsFile,
        ...(splitFile ? { splitFile } : {}),
        ...(perCommander !== undefined ? { perCommander: Number(perCommander) } : {}),
        ...(valuesFile ? { valuesFile } : {}),
      };
      if (final && scoreFile) judgeFinal({ ...options, scoreFile });
      else if (fit) fitHealth(options);
      else evalHealth(options);
      return;
    }
    case 'eval:ranker': {
      const number = (flag: string) => {
        const v = flagValue(args, flag);
        if (v === undefined) return undefined;
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) throw new Error(`${flag} takes a positive number; got ${v}.`);
        return n;
      };
      const snapshotOut = flagValue(args, '--snapshot');
      const snapshotIn = flagValue(args, '--from');
      const heldAfter = flagValue(args, '--held-after');
      const fitDecks = number('--fit-decks');
      const evalDecks = number('--eval-decks');
      const nearDuplicate = number('--guard');
      const easeRidge = number('--ease-ridge');
      const easeCards = number('--ease-cards');
      const easeNeutral = number('--ease-neutral');
      if (easeNeutral !== undefined && !(easeNeutral >= 0 && easeNeutral <= 1))
        throw new Error(`--ease-neutral takes a quantile from 0 to 1; got ${easeNeutral}.`);
      const pairGateAt = number('--pair-gate-at');
      if (pairGateAt !== undefined && pairGateAt >= 1)
        throw new Error(`--pair-gate-at takes a share of decks, like 0.01; got ${pairGateAt}.`);
      const playedBandFlag = flagValue(args, '--played-band');
      if (playedBandFlag !== undefined && playedBandFlag !== 'asked' && playedBandFlag !== 'all')
        throw new Error(`--played-band takes "asked" or "all"; got ${playedBandFlag}.`);
      const playedBand = playedBandFlag ?? 'all';
      const easeLinks = number('--ease-links');
      if (easeLinks !== undefined && !(Number.isInteger(easeLinks) && easeLinks > 0))
        throw new Error(`--ease-links takes a count of links per card, like 50; got ${easeLinks}.`);
      const staleMonth = (text: string) => {
        if (!/^\d{4}-\d{2}$/.test(text)) throw new Error(`--ease-stale-from takes a month like 2026-08; got ${text}.`);
        return text;
      };
      await evalRanker({
        ...(nearDuplicate ? { nearDuplicate } : {}),
        ...(easeRidge ? { easeRidge } : {}),
        ...(easeCards ? { easeCards } : {}),
        ...(easeNeutral !== undefined ? { easeNeutral } : {}),
        ...(easeLinks !== undefined ? { easeLinks } : {}),
        ...(flagValue(args, '--ease-row-pruned') ? { easeRowPrunedFile: flagValue(args, '--ease-row-pruned') } : {}),
        ...(flagValue(args, '--ease-stale-from') ? { easeStaleFrom: staleMonth(flagValue(args, '--ease-stale-from')!) } : {}),
        final: args.includes('--final'),
        bracketTest: args.includes('--bracket-test'),
        countTopdeck: args.includes('--count-topdeck'),
        rebuild: args.includes('--rebuild'),
        bandMatched: args.includes('--band-matched'),
        bandTargets: args.includes('--band-targets'),
        bracketBuilds: args.includes('--bracket-builds'),
        ...(flagValue(args, '--checklist-against') ? { checklistAgainst: flagValue(args, '--checklist-against') } : {}),
        pairGate: args.includes('--pair-gate'),
        liveBuilds: args.includes('--live'),
        ...(flagValue(args, '--health') ? { healthFile: flagValue(args, '--health') } : {}),
        ...(pairGateAt !== undefined ? { pairGateAt } : {}),
        playedBand,
        ...(flagValue(args, '--also')
          ? {
              also: flagValue(args, '--also')!
                .split('|')
                .map((n) => n.trim()),
            }
          : {}),
        journey: args.includes('--journey'),
        gradeFits: args.includes('--grade'),
        ...(flagValue(args, '--grade-data') ? { gradeDataFile: flagValue(args, '--grade-data') } : {}),
        ...(flagValue(args, '--grade-rows')
          ? {
              gradeRowFiles: flagValue(args, '--grade-rows')!
                .split(',')
                .map((f) => f.trim()),
            }
          : {}),
        noPairs: args.includes('--no-pairs'),
        command: [command, ...args.filter((arg) => arg !== '--start-over')],
        startOver: args.includes('--start-over'),
        ...(flagValue(args, '--precon-sets') ? { preconSetsFile: flagValue(args, '--precon-sets') } : {}),
        ...(flagValue(args, '--grade-pick') ? { gradePick: flagValue(args, '--grade-pick') } : {}),
        again: args.includes('--again'),
        ...(args.includes('--extra-combos') ? { extraCombos: parseExtraCombos(flagValue(args, '--extra-combos')) } : {}),
        ...(flagValue(args, '--leave-out') ? { leaveOutFile: flagValue(args, '--leave-out') } : {}),
        ...(flagValue(args, '--sample-out') ? { sampleOut: flagValue(args, '--sample-out') } : {}),
        ...(number('--sample-min') !== undefined ? { sampleMin: number('--sample-min') } : {}),
        ...(flagValue(args, '--swap-pick') ? { swapPick: flagValue(args, '--swap-pick') } : {}),
        ...(flagValue(args, '--fix-pick') ? { fixPick: flagValue(args, '--fix-pick') } : {}),
        ...(flagValue(args, '--without') ? { without: flagValue(args, '--without') } : {}),
        ...(flagValue(args, '--row') ? { rowFile: flagValue(args, '--row') } : {}),
        ...(flagValue(args, '--ease-row') ? { easeRowFile: flagValue(args, '--ease-row') } : {}),
        ...(number('--rebuild-decks') ? { rebuildDecks: number('--rebuild-decks') } : {}),
        ...(flagValue(args, '--collections') ? { collections: flagValue(args, '--collections') } : {}),
        ...(snapshotOut ? { snapshotOut } : {}),
        ...(snapshotIn ? { snapshotIn } : {}),
        ...(heldAfter ? { heldAfter } : {}),
        ...(fitDecks ? { fitDecks } : {}),
        ...(evalDecks ? { evalDecks } : {}),
      });
      return;
    }
    case 'eval:review-builds': {
      const need = (flag: string) => {
        const v = flagValue(args, flag);
        if (!v) throw new Error(`eval:review-builds needs ${flag}; run the cli without a command for the usage.`);
        return v;
      };
      const list = (text: string) =>
        text
          .split('|')
          .map((s) => s.trim())
          .filter(Boolean);
      // No --seed: a fresh one per page (written to the key), so a key once read doesn't unblind later pages.
      const seed = Number(flagValue(args, '--seed') ?? randomInt(REVIEW_SEED_RANGE));
      if (!Number.isInteger(seed)) throw new Error(`--seed takes a whole number; got ${flagValue(args, '--seed')}.`);
      await reviewBuilds({
        left: need('--left'),
        right: need('--right'),
        leftLabel: flagValue(args, '--left-label') ?? 'left',
        rightLabel: flagValue(args, '--right-label') ?? 'right',
        commanders: list(need('--commanders')),
        asks: list(need('--asks')),
        mode: flagValue(args, '--mode') ?? 'collection',
        seed,
        name: flagValue(args, '--name') ?? `review-${new Date().toISOString().slice(0, 10)}`,
      });
      return;
    }
    case 'serve':
      await serve({ once: args.includes('--once') });
      return;
    case 'sync:typesense':
      return syncSearchIndex({ rebuild: args.includes('--rebuild') });
    case 'import:game-changers': {
      const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--source');
      if (!file) throw new Error('import:game-changers needs the CSV file: import:game-changers <file.csv> [--apply --source <url>]');
      const source = flagValue(args, '--source');
      await importGameChangers({ file, apply: args.includes('--apply'), ...(source ? { source } : {}) });
      return;
    }
    case 'aggregate:corpus': {
      await aggregateCorpus({ force });
      return;
    }
    default:
      console.log(USAGE);
      if (command) process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
