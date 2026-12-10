import { aggregateCorpus } from './jobs/aggregate-corpus';
import { collate, COLLATE_SOURCES, type CollateSource } from './jobs/collate';
import { readCollections } from './jobs/eval-collections';
import { evalHoldout } from './jobs/eval-holdout';
import { evalRanker } from './jobs/eval-ranker';
import { parseHandoff } from './jobs/eval-rebuild';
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
  eval:holdout [--candidate file.json] [--no-harm] [--time-split [--snapshot-month YYYY-MM]] [--full | --only sections] [--from file]
               [--ease-cuts]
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
                            --no-harm judges a candidate on "recall holds" (its interval reaches zero or above)
                            instead of "recall rises"; buckets and non-staple recall are checked the same.
                            --ease-cuts grades EASE cut arms (leave-one-out, alone and fused with today's cuts)
                            beside today's cuts, on today's settings (T125, report only).
                            Exits 1 when the gate fails. Report in MTG_DATA_DIR/reports; reads only
  eval:ranker --snapshot file | --from file [--held-after YYYY-MM] [--fit-decks N] [--eval-decks N] [--guard J]
              [--dump dir] [--final] [--bracket-test] [--count-topdeck] [--rebuild [--rebuild-decks N] [--collections file]]
              [--without "feature[,feature…]"] [--row file.json] [--ease-row v4.json [--refit-row v2.json]
              [--handoffs roles,bands,N… [--handoff-pick collection=P,allCards=P]]]
              [--journey --ease-row v4.json [--ease-row-pruned v4.json --ease-links N] [--rebuild-decks N]
              [--swap-pick arm] [--fix-pick arm]]
              [--ease-ridge share] [--ease-cards N] [--ease-stale-from YYYY-MM] [--ease-neutral q] [--ease-links N]
              [--elsa model.json] [--elsa-export decks.i32]
              [--plans [k,k…] [--plans-seeds N] [--plans-iterations N]] [--plans-gallery K[:bg|flat][:seed]]
              [--plans-check K[:bg|flat][:seed][,…]] [--plan-features K[:bg|flat][:seed]]
                            The learned-ranker experiment: --snapshot reads the database once into a file; --from
                            grades every signal alone and conditional logits fitted on older decks against today's
                            ranking, on decks updated after --held-after (half of them; --final grades the other
                            half, once). --bracket-test grades decks with an author's bracket at brackets 2, 3
                            and 4. --count-topdeck counts TopDeck's decks in the rates (the fit set and graded
                            decks stay player decks). --rebuild runs the rebuild test (T122, T127) on the same split:
                            Build's scorer per mode (v2, v2 + the pair gate, the blend + the gate), each deck rebuilt
                            from its own cards plus a binder and from all cards, graded on what of the deck comes
                            back, with the verdict rule's pick per mode; --collections adds the real-collection pass
                            (a file from eval:collections). Not with --plan-features.
                            --plans fits the plan model (T122) on the base for each K, seed and background,
                            caches each fit and grades it by held-out perplexity. --plans-gallery writes a page of
                            sampled plans from one cached fit, with images and tag names from the local database.
                            --plans-check runs the plans' intrinsic checks (concentration, tag signature, shared
                            across commanders) on cached fits and the graded decks, a report per fit.
                            --plan-features adds the v3 arms (v2 + the deck's plan from one cached fit) to the
                            ranker experiment, graded against v2 on all decks and the least typical quarter.
                            --without "new card" also fits the exported v2 row with those features (names from the v2
                            list) held at 0: their columns leave the solve, so the other weights re-fit; graded as
                            "app v2 refit without ..." beside "app v2"; writes learned-ranker-without-<name>-<stamp>.json
                            (reports) and .sql (hosted-sync), and learned-ranker-rollback-<stamp>.sql restoring the
                            snapshot's live row. --row file.json (with --rebuild) grades that v2 row as the v2 arm.
                            Each run also fits a v4 row (v2 + the deck's EASE score, T125), graded as "app v2 + EASE"
                            and written to eval-cache/learned-ranker-v4-ease-<stamp>.json (no SQL); --ease-row (with
                            --rebuild) builds with it as "v2 + EASE + gate", --refit-row adds that run's v2 row as
                            "v2 refit + gate", each graded against T127's live setting per mode. --handoffs adds an
                            arm per point (T125 Task 6b): the mode's live scorer builds up to it (roles: the role quotas
                            done; bands: card types and curve bars too; N: N nonland cards), the v4 row the rest; the
                            report picks a point per mode. --handoff-pick (with --final) names the points the
                            development half chose, which the final half's verdict grades.
                            --journey (with --ease-row, T125 Task 7b) grades EASE in the two steps a complete deck
                            runs: Swap (a deck card's stand-in, its pool read from the local database's
                            serving_swap_candidates, ranked by today's blend, EASE arms, the v2 and v4 rows; the
                            answer is the card it stood in for) and Fix (the repair check's adds by the blend, the v2
                            row and the v4 row). --swap-pick and --fix-pick (with --final) name the arms the
                            development half chose. --ease-row-pruned (with --ease-links N) adds a v4 row fitted
                            on pruned EASE as its own arm (T125 Task 9).
                            --ease-links N fits and exports the v4 row on EASE pruned to each card's top N links
                            (the colour fallback stays full), as a table of top links would serve it.
                            --ease-ridge sets EASE's ridge as a share of a commander's training decks, --ease-cards its
                            card cap per commander (sweeps; the report's EASE line shows them). --ease-stale-from also
                            grades the v4 row on EASE models that never saw cards printed from that month (the
                            release-slice check: a set out, no EASE refresh yet). --ease-neutral q gives a card
                            outside an EASE model the q quantile of the deck's scores over today's list, not the mean.
                            --elsa adds the ELSA
                            arms from a model elsa_fit.py wrote; --elsa-export writes the base decks it may fit on (no
                            near copy of a fit or held-out deck, either half) and stops.
                            The snapshot must be under MTG_DATA_DIR. Report in MTG_DATA_DIR/reports
  eval:collections [--manabox file]
                            Real collections as the rebuild test's collection pass's pools (T122): the hosted user
                            collections and a ManaBox export, as card ids under neutral names, into
                            MTG_DATA_DIR/eval-cache/collections-<date>.json. Run against hosted with the read-only role
                            (tsx --env-file=.env.hosted.readonly src/cli.ts eval:collections …); reads only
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
        noHarm: args.includes('--no-harm'),
        easeCuts: args.includes('--ease-cuts'),
        ...(snapshotMonth ? { snapshotMonth } : {}),
        ...(only ? { only: only.split(',') } : {}),
        timeSplit: args.includes('--time-split'),
        full: args.includes('--full'),
      });
      return;
    }
    case 'eval:collections': {
      const manabox = flagValue(args, '--manabox');
      await readCollections(manabox ? { manabox } : {});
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
      const dumpDir = flagValue(args, '--dump');
      const nearDuplicate = number('--guard');
      const easeRidge = number('--ease-ridge');
      const easeCards = number('--ease-cards');
      const easeNeutral = number('--ease-neutral');
      if (easeNeutral !== undefined && !(easeNeutral >= 0 && easeNeutral <= 1))
        throw new Error(`--ease-neutral takes a quantile from 0 to 1; got ${easeNeutral}.`);
      const easeLinks = number('--ease-links');
      if (easeLinks !== undefined && !(Number.isInteger(easeLinks) && easeLinks > 0))
        throw new Error(`--ease-links takes a count of links per card, like 50; got ${easeLinks}.`);
      const staleMonth = (text: string) => {
        if (!/^\d{4}-\d{2}$/.test(text)) throw new Error(`--ease-stale-from takes a month like 2026-08; got ${text}.`);
        return text;
      };
      const planFlags = () => {
        const list = flagValue(args, '--plans');
        const ks = list && !list.startsWith('--') ? list.split(',').map(Number) : undefined;
        if (ks?.some((k) => !Number.isInteger(k) || k <= 0)) throw new Error(`--plans takes K values like 100,200; got ${list}.`);
        const seeds = number('--plans-seeds');
        const iterations = number('--plans-iterations');
        return { ...(ks ? { ks } : {}), ...(seeds ? { seeds } : {}), ...(iterations ? { iterations } : {}) };
      };
      const parseArm = (flag: string, text: string) => {
        const [k, background = 'bg', seed = '1'] = text.split(':');
        const arm = { k: Number(k), background: background !== 'flat', seed: Number(seed) };
        if (!Number.isInteger(arm.k) || arm.k <= 0 || !Number.isInteger(arm.seed))
          throw new Error(`${flag} takes K[:bg|flat][:seed], like 100:bg:1.`);
        return arm;
      };
      const armFlag = (flag: string) => parseArm(flag, flagValue(args, flag) ?? '');
      const armsFlag = (flag: string) => (flagValue(args, flag) ?? '').split(',').map((text) => parseArm(flag, text));
      const handoffs = flagValue(args, '--handoffs')?.split(',').map(parseHandoff);
      const handoffPick = flagValue(args, '--handoff-pick')
        ?.split(',')
        .map((pair) => {
          const [mode, point = ''] = pair.split('=');
          if (mode !== 'collection' && mode !== 'allCards')
            throw new Error(`--handoff-pick takes collection=<point>,allCards=<point>; got ${pair}.`);
          return [mode, parseHandoff(point)] as const;
        });
      await evalRanker({
        ...(nearDuplicate ? { nearDuplicate } : {}),
        ...(easeRidge ? { easeRidge } : {}),
        ...(easeCards ? { easeCards } : {}),
        ...(easeNeutral !== undefined ? { easeNeutral } : {}),
        ...(easeLinks !== undefined ? { easeLinks } : {}),
        ...(flagValue(args, '--ease-row-pruned') ? { easeRowPrunedFile: flagValue(args, '--ease-row-pruned') } : {}),
        ...(flagValue(args, '--ease-stale-from') ? { easeStaleFrom: staleMonth(flagValue(args, '--ease-stale-from')!) } : {}),
        ...(flagValue(args, '--elsa') ? { elsa: flagValue(args, '--elsa') } : {}),
        ...(flagValue(args, '--elsa-export') ? { elsaExport: flagValue(args, '--elsa-export') } : {}),
        final: args.includes('--final'),
        bracketTest: args.includes('--bracket-test'),
        countTopdeck: args.includes('--count-topdeck'),
        rebuild: args.includes('--rebuild'),
        journey: args.includes('--journey'),
        ...(flagValue(args, '--swap-pick') ? { swapPick: flagValue(args, '--swap-pick') } : {}),
        ...(flagValue(args, '--fix-pick') ? { fixPick: flagValue(args, '--fix-pick') } : {}),
        ...(flagValue(args, '--without') ? { without: flagValue(args, '--without') } : {}),
        ...(flagValue(args, '--row') ? { rowFile: flagValue(args, '--row') } : {}),
        ...(flagValue(args, '--ease-row') ? { easeRowFile: flagValue(args, '--ease-row') } : {}),
        ...(flagValue(args, '--refit-row') ? { refitRowFile: flagValue(args, '--refit-row') } : {}),
        ...(handoffs ? { handoffs } : {}),
        ...(handoffPick ? { handoffPick: Object.fromEntries(handoffPick) } : {}),
        ...(number('--rebuild-decks') ? { rebuildDecks: number('--rebuild-decks') } : {}),
        ...(flagValue(args, '--collections') ? { collections: flagValue(args, '--collections') } : {}),
        planFeatures: args.includes('--plan-features') ? armFlag('--plan-features') : null,
        plans: args.includes('--plans-gallery')
          ? { gallery: armFlag('--plans-gallery') }
          : args.includes('--plans-check')
            ? { check: armsFlag('--plans-check') }
            : args.includes('--plans')
              ? planFlags()
              : null,
        ...(snapshotOut ? { snapshotOut } : {}),
        ...(snapshotIn ? { snapshotIn } : {}),
        ...(heldAfter ? { heldAfter } : {}),
        ...(fitDecks ? { fitDecks } : {}),
        ...(evalDecks ? { evalDecks } : {}),
        ...(dumpDir ? { dumpDir } : {}),
      });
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
