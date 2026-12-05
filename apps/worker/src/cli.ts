import { aggregateCorpus } from './jobs/aggregate-corpus';
import { collate, COLLATE_SOURCES, type CollateSource } from './jobs/collate';
import { evalHoldout } from './jobs/eval-holdout';
import { evalRanker } from './jobs/eval-ranker';
import { reviewPage } from './jobs/review-page';
import { precompute, PRECOMPUTE_PARTS, type PrecomputePart } from './jobs/precompute';
import { serve } from './jobs/serve';
import { syncCatalog } from './jobs/sync-catalog';
import { syncEdhrec } from './jobs/sync-edhrec';
import { syncSearchIndex } from './jobs/sync-search-index';
import { syncSpellbook } from './jobs/sync-spellbook';
import { syncPrintings } from './jobs/sync-printings';
import { syncTags } from './jobs/sync-tags';
import { syncTopdeck } from './jobs/sync-topdeck';
import { downloadBulk, getBulkIndex, type BulkType } from './lib/bulk';

const USAGE = `Usage: yarn workspace @mtg/worker cli <command>

Commands:
  bulk:download [type...]   Download Scryfall bulk files to MTG_DATA_DIR/bulk (default: oracle_cards oracle_tags)
  sync:catalog [--force]    Oracle Cards → cards, name aliases, functional twins (skips if the file is unchanged)
  sync:printings [--force]  All Cards → printings, card stats (staple score), cheapest prices, flavor names (after sync:catalog)
  sync:tags [--force]       Oracle Tags → tags, hierarchy, card taggings (after sync:catalog)
  sync:spellbook [--force]  Commander Spellbook's combo export → spellbook.combos, spellbook.features, as published (skips if the export is unchanged)
  sync:edhrec [--limit N]   EDHREC's commander pages → edhrec.commanders, edhrec.commander_cards, as published (about 3.5 h;
                            --limit fetches only the first N pages, recorded as a trial run the collator ignores)
  sync:topdeck [--limit N]  TopDeck's competitive EDH tournaments → topdeck.tournaments, topdeck.decks, as published
                            (needs TOPDECK_API_KEY; paced and windowed by app_config.topdeck; --limit reads only the first N windows)
  collate [--force] [--only source,...]
                            Raw sources → corpus: decks (archidekt, moxfield, topdeck, user), edhrec, spellbook; only what changed
                            (--force: every source, and the removal gate lets a big drop through)
  sync:typesense [--rebuild]
                            Drain public.search_index_queue into the search index (--rebuild: build every
                            collection from scratch and move the aliases when it is done)
  aggregate:corpus [--force]
                            The full rebuild: the collated corpus.decks → commander and card play-rate stats, then every
                            score (refuses an empty corpus; the worker's precompute passes keep the same tables current)
  precompute [--part name,...] [--full] [--force]
                            The serving tables the recommendations read (T055): commanders (stats and scores of
                            commanders whose decks changed), baseline (the nightly baseline, then every score),
                            scores, substitutes, roles, combos. Default: every part, each only if its inputs moved
                            (--full: rebuild every substitute list and score; --force: past the sanity gates)
  eval:holdout [--candidate file.json] [--time-split [--snapshot-month YYYY-MM]] [--full | --only sections] [--from file]
                            The offline evaluation (T058): grades adds, cuts and collection mode on held-out decks;
                            with a candidate ({"scoring": ..., "corpus": ...} over today's settings), runs both and
                            applies the gate (its corpus.countTopdeckDecks trains it on the sources it counts);
                            --time-split holds out the decks newer than the EDHREC snapshot
                            (for anything EDHREC touches; --snapshot-month pins that month, since every EDHREC
                            fetch moves it). --full adds the slow report-only sections (simulate, builds, repair,
                            neighbours); --only builds,repair picks sections (adds always run; also cuts, collection).
                            --from reads an eval:ranker snapshot instead of the database. Today's settings
                            fold in app_config.learned_ranker as the app does; a candidate's scoring.learned
                            replaces it.
                            Exits 1 when the gate fails. Report in MTG_DATA_DIR/reports; reads only
  eval:ranker --snapshot file | --from file [--held-after YYYY-MM] [--fit-decks N] [--eval-decks N] [--topdeck-eval-decks N] [--guard J]
              [--dump dir] [--final] [--bracket-test] [--count-topdeck] [--needs-dry-run] [--needs-lambda L] [--review N]
              [--release-slices [YYYY-MM,...]]
                            The learned-ranker experiment: --snapshot reads the database once into a file; --from
                            grades every signal alone and conditional logits fitted on older decks against today's
                            ranking, on decks updated after --held-after (half of them; --final grades the other
                            half, once). --bracket-test grades decks with an author's bracket at brackets 2, 3
                            and 4. --count-topdeck counts TopDeck's decks in the rates (the fit set and graded
                            decks stay player decks). Every run also grades T119's deck-conditioning test: the
                            needs model (B, σ and N fitted on the base, ridge --needs-lambda per row) against v2 +
                            deck tag profile + tag count, with its ablations, echo guard and partial decks, and
                            TopDeck's section: tag coherence by source and band, B trained with TopDeck's decks,
                            and --topdeck-eval-decks held-out TopDeck decks graded as their own row. --review N
                            draws N graded decks across the bands for a blind side-by-side review of the baseline's
                            and "+ needs"' top lists, in MTG_DATA_DIR/reviews (the key in its own file).
                            --needs-dry-run times the needs model instead: its fit over every player deck, the move
                            features on 500 graded decks, and the stored size and production RAM it projects.
                            --release-slices grades T119's release slices instead (default 2026-04,2026-06,
                            2026-08,2026-10): per month a day-0 and a lagged arm, each with its own base, fit
                            set, needs fits and content prior, v2 against the prior's ablation ladder on each
                            deck's new cards and 10 older ones (--eval-decks per arm, default 3000); resumes per
                            slice. The snapshot must be under MTG_DATA_DIR. Report in MTG_DATA_DIR/reports
  eval:review-page --from file
                            The blind review's page: one HTML file beside the review's JSON, with every card's image
                            (URLs from the database's catalog, hotlinked from Scryfall's image CDN)
  serve [--once]            The VPS worker: deck lookups, then the daily crawl, collation, stats rebuilds and EDHREC
                            fetches as app_config.worker schedules them (--once: one pass, no EDHREC fetch)`;

/** The value after a flag, as in `--limit 30`. */
const flagValue = (args: string[], flag: string) => {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
};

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
    case 'sync:catalog':
      return syncCatalog({ force });
    case 'sync:printings':
      return syncPrintings({ force });
    case 'sync:tags':
      return syncTags({ force });
    case 'sync:spellbook':
      await syncSpellbook({ force });
      return;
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
        ...(snapshotMonth ? { snapshotMonth } : {}),
        ...(only ? { only: only.split(',') } : {}),
        timeSplit: args.includes('--time-split'),
        full: args.includes('--full'),
      });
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
      const topdeckEvalDecks = number('--topdeck-eval-decks');
      const dumpDir = flagValue(args, '--dump');
      const nearDuplicate = number('--guard');
      const needsLambda = number('--needs-lambda');
      const reviewDecks = number('--review');
      // `--release-slices` alone takes the default months; a value after it that isn't a flag names them.
      const slicesAt = args.indexOf('--release-slices');
      const slicesValue = slicesAt === -1 ? undefined : args[slicesAt + 1];
      const releaseSlices =
        slicesAt === -1 ? undefined : slicesValue && !slicesValue.startsWith('--') ? slicesValue.split(',').map((m) => m.trim()) : [];
      await evalRanker({
        ...(releaseSlices ? { releaseSlices } : {}),
        ...(reviewDecks ? { reviewDecks } : {}),
        ...(nearDuplicate ? { nearDuplicate } : {}),
        ...(needsLambda ? { needsLambda } : {}),
        final: args.includes('--final'),
        bracketTest: args.includes('--bracket-test'),
        countTopdeck: args.includes('--count-topdeck'),
        needsDryRun: args.includes('--needs-dry-run'),
        ...(snapshotOut ? { snapshotOut } : {}),
        ...(snapshotIn ? { snapshotIn } : {}),
        ...(heldAfter ? { heldAfter } : {}),
        ...(fitDecks ? { fitDecks } : {}),
        ...(evalDecks ? { evalDecks } : {}),
        ...(topdeckEvalDecks ? { topdeckEvalDecks } : {}),
        ...(dumpDir ? { dumpDir } : {}),
      });
      return;
    }
    case 'eval:review-page': {
      const from = flagValue(args, '--from');
      if (!from) throw new Error('eval:review-page takes --from <review JSON>.');
      await reviewPage(from);
      return;
    }
    case 'serve':
      await serve({ once: args.includes('--once') });
      return;
    case 'sync:typesense':
      return syncSearchIndex({ rebuild: args.includes('--rebuild') });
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
