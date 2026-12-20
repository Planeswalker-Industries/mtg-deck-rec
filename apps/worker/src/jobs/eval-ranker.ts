import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { askedBandOf, bandOf, COUNTED_BANDS, type CountedBand } from '@mtg/core/commander';
import type { Bracket } from '@mtg/core/contract';
import {
  ADD_POOL_SIZE,
  bootstrapMean,
  cardCategory,
  curveShortfall,
  curveTargetsFor,
  deckAffinity,
  deckCurve,
  fitConditionalLogit,
  gatePairLifts,
  LEARNED_ADD_FEATURES,
  LEARNED_ADD_FEATURES_V2,
  LEARNED_ADD_FEATURES_V4,
  LEARNED_ADD_FEATURES_V5,
  learnedFeatureList,
  learnedAddFeatures,
  learnedLinearScore,
  learnedV2Input,
  monthIndex,
  neutralRateLogits,
  rateLogits,
  type LearnedAddInput,
  type LearnedEaseInput,
  type GradeInputsOf,
  type LearnedGradeInput,
  type LearnedEaseParams,
  EASE_COLOUR_COLUMN,
  EASE_OWN_COLUMN,
  type LearnedRanker,
  type LearnedV2Params,
  linearScores,
  nearestDecks,
  neighbourIndex,
  neighbourVotes,
  parseEvalConfig,
  parseLearnedRanker,
  parsePairSettings,
  parseScoringConfig,
  recallAt,
  roleGap,
  roleShortfalls,
  roleTargetsFor,
  sample,
  seededRandom,
  sizeBucket,
  stableUnit,
  type EvalConfig,
  type Interval,
  type LogitFit,
  type NeighbourIndex,
  type RankGroup,
  type ScoringConfig,
  couldHaveRun,
  PREVIEW_MONTHS,
  EASE_MAX_ITEMS,
  EASE_MIN_DECKS,
  EASE_MIN_SUPPORT,
  EASE_RIDGE_SHARE,
  easeScores,
  neutralEaseScore,
  quantileEaseScore,
  prunedEaseScores,
  type EaseOptions,
} from '@mtg/core/scoring';
import { EasePool } from '../lib/ease-pool';
import {
  newEaseCoverage,
  rankerExportDecision,
  type EaseCoverage,
  evalEaseContext,
  evalEaseModels,
  nearCopies,
  type EvalEaseModel,
} from './eval-ease';
import { DATA_DIR } from '../lib/config';
import { loadScoringRows, readSnapshot, SNAPSHOT_VERSION, withLearned, type Snapshot, type SnapshotContent } from '../lib/eval-snapshot';
import { keptColumns, parsePinned, pinnedArmName, pinnedNames, pinnedSlug, widenFit } from '../lib/ranker-pins';
import { loadBracketData, type BracketData } from '../lib/bracket-data';
import { loadCorpusConfig, TOPDECK_SOURCE, type CorpusConfig } from '../lib/corpus';
import { connect, DATABASE_URL, reserve, type Sql } from '../lib/db';
import { decksWithOf } from '../lib/key-stats';
import { loadPairPoolDepth } from '../lib/serving';
import {
  aggregate,
  acrossSources,
  buildTraining,
  landEntryOf,
  loadManaFields,
  countedDecks,
  decksBySource,
  eligibleCandidate,
  estimateDeck,
  groupBy,
  HIDE_SALT,
  isPlayerDeck,
  isPlayerSource,
  loadData,
  mean,
  pct,
  seedFor,
  setModel,
  splitDeckOf,
  startClock,
  suggestedAdds,
  timings,
  trainingPairs,
  type Data,
  type EvalDeck,
  type SetModel,
  type Settings,
  type Training,
} from './eval-holdout';
import { loadCollections } from './eval-collections';
import { finalResultOf } from './eval-health';
import {
  LIVE_GATE,
  LIVE_PAIR_GATE_MIN,
  LIVE_SCORERS,
  pairGateKeys,
  parseGradePicks,
  REBUILD_DECKS,
  rebuildSample,
  runRebuild,
  type GradeRow,
  type RebuildGradeInput,
} from './eval-rebuild';
import { loadHealthScore } from './health-score';
import { runBracketBuilds } from './eval-bracket-builds';
import { runGradePage } from './eval-grade-page';
import { journeySample, runJourney } from './eval-journey';
import {
  assertDisjoint,
  balancedPreconDecks,
  gradeCards,
  loadGradeData,
  PRECON_ZEROED_FEATURES,
  preconFitDecks,
  signsAndRanks,
  zeroPreconColumns,
} from './eval-grade';
import { findPrecons, loadPreconSets, type Precon } from './eval-precons';
import { findJobs, gradeReader, type GradeInputs } from './grade-inputs';

/**
 * `cli eval:ranker`: can a ranker whose weights are fitted from data, over signals beyond play rates (Tagger tags,
 * tribes, keywords, Commander Spellbook combos, similar commanders, the deck's own cards, authors' brackets), beat
 * today's hand-weighted add ranking?
 *
 * `--snapshot <file>` reads everything once from DATABASE_URL (hosted, through the read-only role) into a local file;
 * `--from <file>` runs the experiment on it, as often as needed, without touching the database.
 *
 * The experiment, on held-out decks (a time split: decks updated after `--held-after`):
 *
 * - Training decks split into a fit set (`--fit-decks` of them) and the base: every rate, pair, tag profile and
 *   neighbour comes from the base alone, so no deck is scored with statistics that include itself.
 * - Each deck hides 10 nonland cards (the same draw as `eval:holdout`). Candidates are today's pool plus the colours'
 *   most played cards, the pair neighbours, the neighbours' votes and similar commanders' cards, nonland only.
 * - Every signal ranks the candidates alone (no weights at all); then conditional logits fitted on the fit set rank
 *   them with learned weights, feature family by family, against today's ranking on the same decks.
 * - EDHREC stays out of every arm: its pages were fetched after most held-out decks were posted and include them.
 *
 * `--rebuild` runs the rebuild test on the same split instead (`eval-rebuild.ts`), `--bracket-builds` the bracket check
 * (`eval-bracket-builds.ts`). Reads only.
 */

/** The month after which decks are held out: two months of decks before today's data, many thousands of them. */
const DEFAULT_HELD_AFTER = '2026-09';
/** Fit-set decks: about 2 million candidate rows, plenty for ~35 weights, and within memory. */
const DEFAULT_FIT_DECKS = 2000;
/** Held-out decks graded: a ±0.5-point interval on recall at the deck-to-deck spread seen in eval:holdout. */
const DEFAULT_EVAL_DECKS = 10000;
/** Per-deck draws (fit set, graded sample, final half) come from the seed and the deck's id, so every run sees the same. */
const FIT_SALT = 'ranker-fit';
const EVAL_SALT = 'ranker-eval';
const FINAL_SALT = 'ranker-final';
/**
 * The share of held-out decks set aside as the final test: development runs grade the other half, and `--final` grades
 * this one, once, after every choice is made, so no constant is tuned on the decks that judge it.
 */
const FINAL_SHARE = 0.5;

/** Rates below one deck in ten thousand are below what the corpus can resolve; logits are taken above it. */
const PROB_FLOOR = 1e-4;
/** Most similar decks that vote: the best count in eval:holdout's neighbours section (25 beat 50, 100 and 200). */
const VOTE_NEIGHBOURS = 25;
/**
 * A training deck this close to the deck graded (Jaccard over full decks) is a copy of it, and never votes. `--guard`
 * lowers it to test how much an author's own variants of a deck flatter the vote (decks carry no author).
 */
const DEFAULT_NEAR_DUPLICATE_JACCARD = 0.9;
/** Similar commanders whose decks lend their play rates: a vote broad enough to be stable, narrow enough to stay similar. */
const SIMILAR_COMMANDERS = 20;
/** Fewest base decks for a commander to lend its rates: below this its own rates are noise. */
const SIMILAR_MIN_DECKS = 20;
/** Candidates each extra source adds beyond today's pool. */
const COLOUR_CANDIDATES = 300;
const VOTE_CANDIDATES = 300;
const SIMILAR_CANDIDATES = 300;
/** Nonland slots of prior toward the corpus-wide tag shares: about two decks' worth, so one deck can't swing a profile. */
const TAG_PRIOR_SLOTS = 130;
/** Decks of prior toward a card's overall rate when tilting it by bracket (the v2 row's `tiltPriorDecks`). */
const BRACKET_PRIOR_DECKS = 100;
/** A card this many months old or younger is new: the corpus has barely caught up with it. */
const NEW_CARD_MONTHS = 6;
const MS_PER_SECOND = 1000;
/** The storable EASE arms: each card's weights pruned to its strongest this many links, as a table of top links holds them. */
const EASE_PRUNED_LINKS = { top50: 50, top25: 25 } as const;
/** Commanders whose EASE models are fitted ahead of the one being graded, per pool worker: keeps every worker busy. */
const EASE_LOOKAHEAD_PER_WORKER = 2;
/**
 * The journey's EASE input for a card outside the model when `--ease-neutral` is unset: the 90th percentile of the
 * list's EASE scores, the neutral the approved v4 row was fitted on (T125 Task 7's release-slice check).
 */
const JOURNEY_EASE_NEUTRAL_QUANTILE = 0.9;
/** Commanders graded between checkpoints: a stopped run loses at most this much grading, a few seconds' worth. */
const CHECKPOINT_EVERY_KEYS = 200;
/**
 * The brackets the bracket test asks for, one per band (low, middle, high): a deck is ranked as if its player had asked
 * for each, and the bracket its author declared should recover the most of its hidden cards.
 */
const ASKED_BRACKETS = [2, 3, 4] as const;
/** Newton's method for the conditional logit. */
const LOGIT_OPTIONS = {
  /** A light ridge on standardised weights: keeps collinear features (rate and rate × decks) solvable, barely shrinks. */
  ridge: 1,
  /** Newton converges in under ten steps here; 30 only guards against a stalled fit. */
  maxIterations: 30,
  /** Stop once a step gains less than a billionth of the log-likelihood. */
  tolerance: 1e-9,
};
/**
 * Creature types of more than one word. Type lines separate subtypes with spaces, so these are read whole first: split
 * apart, "Time Lord" would make "time" a type that nearly every commander's text names.
 */
const MULTI_WORD_CREATURE_TYPES = ['Time Lord'];
/** Features that are the same for every candidate of a deck: they rank nothing alone, so they get no "alone" row. */
const CONSTANT_IN_DECK = new Set<string>(['commander decks (log)']);

// ---------------------------------------------------------------------------------------------------------------------
// Snapshot

async function loadContent(sql: Sql): Promise<SnapshotContent> {
  const [tagRows, textRows] = await Promise.all([
    sql<{ card_id: number; tags: string[] }[]>`
      select x.card_id, array_agg(distinct x.tag_id::text) as tags
      from (
        select ct.card_id, tc.ancestor_id as tag_id
        from public.card_tags ct
        join public.tag_closure tc on tc.descendant_id = ct.tag_id
        union all
        select ct.card_id, ct.tag_id from public.card_tags ct
      ) x
      join public.functional_tags f on f.tag_id = x.tag_id
      group by x.card_id
    `,
    sql<{ id: number; text: string; keywords: string[] }[]>`
      select c.id,
             lower(concat_ws(' ', c.oracle_text, (
               select string_agg(f ->> 'oracle_text', ' ')
               from jsonb_array_elements(case when jsonb_typeof(c.card_faces) = 'array' then c.card_faces else '[]'::jsonb end) f
             ))) as text,
             coalesce(c.keywords, '{}') as keywords
      from public.cards c
      where c.deleted_at is null
    `,
  ]);
  const tagIndex = new Map<string, number>();
  const cardTags = new Map<number, number[]>();
  for (const r of tagRows) {
    cardTags.set(
      r.card_id,
      r.tags.map((t) => {
        let i = tagIndex.get(t);
        if (i === undefined) tagIndex.set(t, (i = tagIndex.size));
        return i;
      }),
    );
  }
  return {
    tagIds: [...tagIndex.keys()],
    cardTags,
    text: new Map(textRows.map((r) => [r.id, r.text])),
    keywords: new Map(textRows.map((r) => [r.id, r.keywords.map((k) => k.toLowerCase())])),
  };
}

async function takeSnapshot(file: string): Promise<void> {
  const pool = connect();
  // One reserved session with the worker's statement timeout: the pooler drops a timeout sent when connecting, and the
  // corpus reads run past the database's default.
  const sql = await reserve(pool);
  try {
    const config = await loadCorpusConfig(sql);
    const [rows, [pairsRow], pairPoolDepth] = await Promise.all([
      loadScoringRows(sql),
      sql<{ value: unknown }[]>`select value from public.app_config where key = 'pairs'`,
      loadPairPoolDepth(sql),
    ]);
    // The small reads first, so a refused one stops the run before the long deck read.
    const [brackets, content] = await Promise.all([loadBracketData(sql, { inlineCards: true }), loadContent(sql)]);
    console.log('eval:ranker: loading decks and cards…');
    const data = await loadData(sql, config);
    const snapshot: Snapshot = {
      version: SNAPSHOT_VERSION,
      takenAt: new Date().toISOString(),
      remote: !/@(127\.0\.0\.1|localhost)[:/]/.test(DATABASE_URL),
      config,
      scoring: rows.scoring ?? {},
      learnedRanker: rows.learnedRanker,
      pairs: pairsRow?.value,
      pairPoolDepth,
      data,
      brackets,
      content,
    };
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, v8.serialize(snapshot));
    console.log(
      `eval:ranker: snapshot of ${data.decks.length} decks (${decksBySource(data.decks)}), ${content.cardTags.size} tagged cards, ` +
        `${rows.learnedRanker ? 'a' : 'no'} learned_ranker row (${snapshot.remote ? 'remote' : 'local'} database) in ${file}.`,
    );
  } finally {
    sql.release();
    await pool.end({ timeout: 5 });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Features

/**
 * The features, in matrix order, and the family each belongs to. Families make the ablation ladder: each learned model
 * adds one family to the one before.
 */
const FEATURES = [
  // Play rates: today's evidence.
  { name: 'commander rate (logit)', family: 'corpus' },
  { name: 'colour baseline (logit)', family: 'corpus' },
  { name: 'commander decks (log)', family: 'corpus' },
  { name: 'commander rate × decks', family: 'corpus' },
  { name: 'baseline × decks', family: 'corpus' },
  { name: 'play rate unknown', family: 'corpus' },
  { name: 'pair affinity', family: 'corpus' },
  { name: 'neighbour vote', family: 'vote' },
  { name: 'ease', family: 'ease' },
  { name: 'ease top 50', family: 'ease50' },
  { name: 'ease top 25', family: 'ease25' },
  // A commander under EASE_MIN_DECKS: its colour identity's EASE model; 0 for every other commander.
  { name: 'ease colour fallback', family: 'easeColour' },
  // Deck state.
  { name: 'role gap', family: 'state' },
  { name: 'curve gap', family: 'state' },
  // The card itself.
  { name: 'card age (log months)', family: 'card' },
  { name: 'new card', family: 'card' },
  { name: 'mana value', family: 'card' },
  { name: 'staple score', family: 'card' },
  { name: 'instant', family: 'card' },
  { name: 'sorcery', family: 'card' },
  { name: 'artifact', family: 'card' },
  { name: 'enchantment', family: 'card' },
  { name: 'planeswalker', family: 'card' },
  { name: 'battle', family: 'card' },
  // Commanders like this one.
  { name: 'similar commanders rate (logit)', family: 'similar' },
  { name: 'similar commanders tags', family: 'similar' },
  // What the card does, against the commander and the deck.
  { name: 'commander tag profile', family: 'content' },
  { name: 'deck tag profile', family: 'content' },
  { name: 'commander tags cosine', family: 'content' },
  { name: 'untagged', family: 'content' },
  { name: 'commander tribe', family: 'content' },
  { name: 'names commander tribe', family: 'content' },
  { name: 'deck tribe', family: 'content' },
  { name: 'commander keywords', family: 'content' },
  { name: 'completes combos', family: 'content' },
  // Power for the bracket.
  { name: 'bracket tilt', family: 'bracket' },
  { name: 'game changer', family: 'bracket' },
  { name: 'game changer × bracket', family: 'bracket' },
  // The commander's own decks at the bracket asked for, against all its decks.
  { name: 'commander bracket lift', family: 'bracketRates' },
] as const;
type Family = (typeof FEATURES)[number]['family'];
type FeatureName = (typeof FEATURES)[number]['name'];
const DIMS = FEATURES.length;
/** Each feature's column. */
const IX = Object.fromEntries(FEATURES.map((f, i) => [f.name, i])) as Record<FeatureName, number>;
const CATEGORY_FEATURES: Record<string, number> = {
  instant: IX.instant,
  sorcery: IX.sorcery,
  artifact: IX.artifact,
  enchantment: IX.enchantment,
  planeswalker: IX.planeswalker,
  battle: IX.battle,
};

/**
 * The learned models, each one family more than the one before; the last leaves the commander's own play rates out (a
 * new commander: similar commanders' rates and content only).
 */
const MODELS: { name: string; families: readonly Family[] }[] = [
  { name: 'learned: play rates', families: ['corpus', 'state', 'card'] },
  { name: 'learned: + neighbour vote', families: ['corpus', 'state', 'card', 'vote'] },
  { name: 'learned: + similar commanders', families: ['corpus', 'state', 'card', 'vote', 'similar'] },
  { name: 'learned: + tags, tribes, combos', families: ['corpus', 'state', 'card', 'vote', 'similar', 'content'] },
  { name: 'learned: + bracket', families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket'] },
  {
    name: 'learned: + bracket play rates',
    families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket', 'bracketRates'],
  },
  { name: 'learned: no own play rates', families: ['state', 'card', 'similar', 'content', 'bracket'] },
  { name: 'learned: play rates + EASE', families: ['corpus', 'state', 'card', 'ease'] },
  { name: 'learned: + neighbour vote + EASE', families: ['corpus', 'state', 'card', 'vote', 'ease'] },
  { name: 'learned: + bracket + EASE', families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket', 'ease'] },
  { name: 'learned: + bracket + EASE top 50', families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket', 'ease50'] },
  { name: 'learned: + bracket + EASE top 25', families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket', 'ease25'] },
  {
    name: 'learned: + bracket + EASE, colour fallback',
    families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket', 'ease', 'easeColour'],
  },
  {
    name: 'learned: + bracket + EASE top 50, colour fallback',
    families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket', 'ease50', 'easeColour'],
  },
  {
    name: 'learned: + bracket + EASE top 25, colour fallback',
    families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket', 'ease25', 'easeColour'],
  },
];
/** Families that carry an EASE input. */
const EASE_FAMILIES: readonly Family[] = ['ease', 'ease50', 'ease25', 'easeColour'];
/** The EASE section's arms, each graded against the references below. */
const EASE_SECTION_ARMS = MODELS.filter((m) => m.families.some((f) => EASE_FAMILIES.includes(f))).map((m) => m.name);
/** The play-rates model re-ranking today's own list only: what re-weighting alone does, with no new candidates. */
const TODAYS_LIST_ARM = "learned: play rates, today's list only";
/** The app's learned-score features, v2 (`@mtg/core/scoring` `learned-adds.ts`): what the exported weights apply to. */
const APP_DIMS = LEARNED_ADD_FEATURES_V2.length;
/**
 * The v2 columns past v1's, which this experiment's matrix takes from the app's own function under the same names: each
 * one's place in the app's vector and in the matrix.
 */
const RATE_COLUMNS = ['commander rate (logit)', 'colour baseline (logit)', 'commander rate × decks', 'baseline × decks'] as const;
const V2_COLUMNS = [...LEARNED_ADD_FEATURES_V2.slice(LEARNED_ADD_FEATURES.length), ...RATE_COLUMNS].map((name) => {
  const matrix = (IX as Record<string, number | undefined>)[name];
  if (matrix === undefined) throw new Error(`eval:ranker: the v2 feature "${name}" has no column in the experiment's matrix.`);
  return { app: LEARNED_ADD_FEATURES_V2.indexOf(name), matrix };
});
/** The arm that ranks today's list by the exported weights, through the app's own feature function. */
const APP_ARM = "app v2: exported weights on today's list";
/** The arm that ranks today's list by the snapshot's live learned row: the app as it ranks now. */
const LIVE_ARM = "app v2: live row on today's list";
/** v2's features plus the deck's EASE score (the v4 row, T125 Task 6), fitted with "app v2" on the same rows. */
const EASE_ROW_ARM = "app v2 + EASE: exported weights on today's list";
/**
 * The v4 row on EASE models that missed the newest set (`--ease-stale-from`, T125 Task 7): a month after a set release
 * with no EASE refresh, the play rates know the set and EASE doesn't, so its cards read the neutral score.
 */
const EASE_STALE_ARM = 'app v2 + EASE, newest set unknown to EASE';
/** Today's totals are taken as logits above this, as the rates are: a 0 or 1 total would be infinite. */
const TOTAL_FLOOR = 1e-4;
/** The models the bracket test asks at every bracket. */
const BRACKET_MODELS = ['learned: + bracket', 'learned: + bracket play rates'];
/** The bracket test's rankings: those models and the exported v2 weights. */
const BRACKET_ARMS = [...BRACKET_MODELS, APP_ARM];
/** The full model: the reference the EASE arms are paired against. */
const FULL_MODEL = 'learned: + bracket';

const median = (xs: readonly number[]) => {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
};

const logit = (p: number) => {
  const q = Math.min(1 - PROB_FLOOR, Math.max(PROB_FLOOR, p));
  return Math.log(q / (1 - q));
};

const CREATURE_TYPES = /\b(Creature|Kindred|Tribal)\b/;

/** Creature subtypes on any face, lower case. */
function creatureSubtypes(typeLine: string): string[] {
  const out = new Set<string>();
  for (const face of typeLine.split(' // ')) {
    const [types, subtypes] = face.split('—');
    if (!subtypes || !CREATURE_TYPES.test(types ?? '')) continue;
    let rest = subtypes;
    for (const t of MULTI_WORD_CREATURE_TYPES) {
      const whole = new RegExp(`\\b${t}\\b`, 'g');
      if (whole.test(rest)) out.add(t.toLowerCase());
      rest = rest.replace(whole, ' ');
    }
    for (const s of rest.trim().split(/\s+/)) if (s) out.add(s.toLowerCase());
  }
  return [...out];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A pattern for a creature type in oracle text, plural forms included (Elf, Elves; Fox, Foxes; Faerie, Faeries). */
function typePattern(types: readonly string[]): RegExp | null {
  if (types.length === 0) return null;
  const forms = types.flatMap((t) => {
    const e = escape(t);
    const out = [e, `${e}s`, `${e}es`];
    if (t.endsWith('f')) out.push(`${escape(t.slice(0, -1))}ves`);
    if (t.endsWith('y')) out.push(`${escape(t.slice(0, -1))}ies`);
    return out;
  });
  return new RegExp(`\\b(${forms.join('|')})\\b`);
}

/** Everything about the base decks the features read beyond the play rates. */
interface World {
  data: Data;
  content: SnapshotContent;
  brackets: BracketData;
  training: Training;
  trainingDecks: Map<string, EvalDeck[]>;
  settings: Settings;
  /** Training decks at least this close to a graded deck never vote for it. */
  nearDuplicate: number;
  /** The EASE fit's settings (ridge share, card cap and the constants beside them). */
  easeOptions: EaseOptions;
  /** EASE models, fitted on the pool's workers as the run reaches each commander. */
  ease: EaseFitting | null;
  /**
   * A card's colour baseline where enough decks could have run it to say (`minDecks`), else 0: a card one deck ran
   * reads 100% on the raw rate.
   */
  safeBaseline: (cardId: number) => number;
  /** Inverse document frequency of each tag over tagged cards. */
  tagIdf: Float64Array;
  /** Each tag's share of nonland slots over every base deck. */
  tagShare: Float64Array;
  /** Per commander key, nonland slots per tag and in all. */
  keyTags: Map<string, { slots: number; counts: Float32Array }>;
  subtypes: Map<number, string[]>;
  /** Creature subtype → inverse frequency over creature cards. */
  subtypeIdf: Map<string, number>;
  /** Creature subtype → share of creature slots over the base decks. */
  subtypeShare: Map<string, number>;
  typePatternAll: RegExp | null;
  /**
   * How the v2 features are computed (the exported row's params). Every band count comes from the training's own
   * tally (`aggregate`), each base deck in the band of our estimate of its bracket, never a declared one.
   */
  spec: { version: 2; params: LearnedV2Params };
  /** Content vectors of commander keys, for similar commanders. */
  keyVectors: Map<string, Map<string, number>>;
  /**
   * The app matrix's feature version, 4 (v2's columns, then the deck's EASE scores for the v4 row, T125), or 5 for the
   * card grade's fits (v2's columns, then the grade's, T131), and its width. v2's columns come first, so the v2 rows read
   * the matrix's first columns.
   */
  appVersion: 4 | 5;
  appDims: number;
  /** The card grade's job, efficiency and price inputs (`grade-inputs.ts`), for a v5 app matrix; null otherwise. */
  grade: { read: (cardId: number, identity: number) => GradeInputs } | null;
}

type Band = CountedBand;

function buildWorld(
  data: Data,
  content: SnapshotContent,
  brackets: BracketData,
  base: readonly EvalDeck[],
  cedhBase: readonly EvalDeck[],
  settings: Settings,
  nearDuplicate: number,
  easeOptions: EaseOptions,
): World {
  const training = buildTraining(aggregate(base, data, brackets, cedhBase), data);
  const trainingDecks = groupBy(base, (d) => d.key);
  training.pairs = trainingPairs(base, trainingDecks, data, settings.pairs);

  const tags = content.tagIds.length;
  const cardsWithTag = new Float64Array(tags);
  for (const list of content.cardTags.values()) for (const t of list) cardsWithTag[t] = (cardsWithTag[t] ?? 0) + 1;
  const tagIdf = new Float64Array(tags);
  for (let t = 0; t < tags; t++) tagIdf[t] = Math.log(content.cardTags.size / Math.max(1, cardsWithTag[t] ?? 0));

  const subtypes = new Map<number, string[]>();
  const subtypeCards = new Map<string, number>();
  let creatureCards = 0;
  for (const [id, card] of data.cards) {
    const s = creatureSubtypes(card.summary.typeLine);
    if (s.length === 0) continue;
    subtypes.set(id, s);
    creatureCards++;
    for (const t of s) subtypeCards.set(t, (subtypeCards.get(t) ?? 0) + 1);
  }
  const subtypeIdf = new Map([...subtypeCards].map(([t, n]) => [t, Math.log(creatureCards / n)]));

  const keyTags = new Map<string, { slots: number; counts: Float32Array }>();
  const globalTags = new Float64Array(tags);
  let globalSlots = 0;
  const subtypeSlots = new Map<string, number>();
  let creatureSlots = 0;
  for (const deck of base) {
    let profile = keyTags.get(deck.key);
    if (!profile) keyTags.set(deck.key, (profile = { slots: 0, counts: new Float32Array(tags) }));
    for (const id of deck.cardIds) {
      if (!data.nonland.has(id)) continue;
      profile.slots++;
      globalSlots++;
      for (const t of content.cardTags.get(id) ?? []) {
        profile.counts[t] = (profile.counts[t] ?? 0) + 1;
        globalTags[t] = (globalTags[t] ?? 0) + 1;
      }
      const s = subtypes.get(id);
      if (s) {
        creatureSlots++;
        for (const t of s) subtypeSlots.set(t, (subtypeSlots.get(t) ?? 0) + 1);
      }
    }
  }
  const tagShare = new Float64Array(tags);
  for (let t = 0; t < tags; t++) tagShare[t] = (globalTags[t] ?? 0) / Math.max(1, globalSlots);
  const subtypeShare = new Map([...subtypeSlots].map(([t, n]) => [t, n / Math.max(1, creatureSlots)]));

  const world: World = {
    data,
    content,
    brackets,
    training,
    trainingDecks,
    settings,
    nearDuplicate,
    easeOptions,
    ease: null,
    safeBaseline: (cardId) => {
      const b = training.baseline.get(cardId);
      return b && b.eligibleDecks >= settings.corpus.minDecks ? b.rate : 0;
    },
    tagIdf,
    tagShare,
    keyTags,
    subtypes,
    subtypeIdf,
    subtypeShare,
    typePatternAll: typePattern([...subtypeCards.keys()]),
    spec: {
      version: 2,
      params: {
        tiltPriorDecks: BRACKET_PRIOR_DECKS,
        commanderBandPriorDecks: settings.corpus.shrinkAlpha,
        newCardMonths: NEW_CARD_MONTHS,
      },
    },
    keyVectors: new Map(),
    appVersion: 4,
    appDims: learnedFeatureList(4).length,
    grade: null,
  };
  for (const [key, a] of training.aggregates)
    if (a.decks >= SIMILAR_MIN_DECKS)
      world.keyVectors.set(
        key,
        commanderVector(
          world,
          a.commanders.map((c) => c.id),
        ),
      );
  return world;
}

/** Creature types the commanders are, and those their text names. */
function commanderTribes(world: World, commanderIds: readonly number[]): { own: Set<string>; named: Set<string> } {
  const own = new Set(commanderIds.flatMap((id) => world.subtypes.get(id) ?? []));
  const named = new Set<string>();
  const pattern = world.typePatternAll;
  if (pattern) {
    const global = new RegExp(pattern.source, 'g');
    for (const id of commanderIds) for (const m of (world.content.text.get(id) ?? '').matchAll(global)) named.add(singular(m[0], world));
  }
  return { own, named };
}

/** The creature type a plural form in oracle text stands for. */
function singular(word: string, world: World): string {
  if (world.subtypeIdf.has(word)) return word;
  for (const [suffix, replace] of [
    ['ves', 'f'],
    ['ies', 'y'],
    ['es', ''],
    ['s', ''],
  ] as const) {
    if (word.endsWith(suffix)) {
      const s = word.slice(0, -suffix.length) + replace;
      if (world.subtypeIdf.has(s)) return s;
    }
  }
  return word;
}

/** A commander set's content: its tags, creature types and the types its text names, each by inverse frequency. */
function commanderVector(world: World, commanderIds: readonly number[]): Map<string, number> {
  const v = new Map<string, number>();
  for (const id of commanderIds) for (const t of world.content.cardTags.get(id) ?? []) v.set(`t${t}`, world.tagIdf[t] ?? 0);
  const { own, named } = commanderTribes(world, commanderIds);
  for (const s of own) v.set(`s${s}`, world.subtypeIdf.get(s) ?? 0);
  for (const s of named) v.set(`n${s}`, world.subtypeIdf.get(s) ?? 0);
  return v;
}

function cosine(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, x] of a) {
    na += x * x;
    const y = b.get(k);
    if (y !== undefined) dot += x * y;
  }
  for (const y of b.values()) nb += y * y;
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * A tag profile's lift for a card: the idf-weighted mean over the card's tags of ln(share here / share everywhere), the
 * profile's shares smoothed toward the corpus-wide ones by `TAG_PRIOR_SLOTS`. 0 for an untagged card.
 */
function tagLift(world: World, tags: readonly number[], counts: ArrayLike<number>, slots: number): number {
  let weighted = 0;
  let total = 0;
  for (const t of tags) {
    const g = world.tagShare[t] ?? 0;
    if (g <= 0) continue;
    const share = ((counts[t] ?? 0) + TAG_PRIOR_SLOTS * g) / (slots + TAG_PRIOR_SLOTS);
    const idf = world.tagIdf[t] ?? 0;
    weighted += idf * Math.log(share / g);
    total += idf;
  }
  return total > 0 ? weighted / total : 0;
}

/** What every deck of one commander key shares: its play rates, neighbours, similar commanders and content. */
interface KeyContext {
  key: string;
  commanderIds: number[];
  commanderSet: Set<number>;
  model: SetModel;
  neighbours: NeighbourIndex;
  /**
   * EASE over this commander's training decks (null under EASE_MIN_DECKS), and for a commander without one, the model of
   * every training deck of its colour identity.
   */
  ease: { fresh: EvalEaseModel | null; stale: EvalEaseModel | null };
  /** card → similar commanders' rate (smoothed, not yet a logit), for cards any of them could run. */
  similarRate: (cardId: number) => number;
  similarCandidates: number[];
  similarTags: { slots: number; counts: Float64Array };
  ownTags: { slots: number; counts: ArrayLike<number> };
  commanderTagVector: Map<number, number>;
  /** The length of `commanderTagVector`. */
  commanderNorm: number;
  tribes: { own: Set<string>; named: Set<string> };
  namedPattern: RegExp | null;
  commanderText: string;
  /** Whether the commanders' text names a keyword, on word boundaries ("flash" is not "flashback"). */
  namesKeyword: (keyword: string) => boolean;
  roleTargets: ReturnType<typeof roleTargetsFor>;
  curve: ReturnType<typeof curveTargetsFor>;
  bucket: string;
}

interface EaseFitting {
  reads: EaseCoverage;
  staleReads: EaseCoverage;
  workerCount: number;
  fresh: ReturnType<typeof evalEaseModels>;
  stale: ReturnType<typeof evalEaseModels> | null;
  staleKeep: ((id: number) => boolean) | null;
  neutral: number | null;
  links: number | null;
  models: number;
  items: number;
  colourModels: number;
  counted: WeakSet<EvalEaseModel>;
}

async function easeModels(world: World, key: string, identity: number): Promise<KeyContext['ease']> {
  const fitting = world.ease;
  if (!fitting) return { fresh: null, stale: null };
  const [fresh, stale] = await Promise.all([fitting.fresh(key, identity), fitting.stale?.(key, identity) ?? null]);
  for (const fitted of [fresh, stale]) {
    if (!fitted || fitting.counted.has(fitted)) continue;
    fitting.counted.add(fitted);
    fitting.models++;
    fitting.items += fitted.model.n;
    if (fitted.colour) fitting.colourModels++;
  }
  return { fresh, stale };
}

function keyContext(world: World, key: string, commanderIds: number[], ease: KeyContext['ease']): KeyContext {
  const { data, training, settings, content } = world;
  const model = setModel(commanderIds, training, settings, data);
  const vector = world.keyVectors.get(key) ?? commanderVector(world, commanderIds);
  const similar = [...world.keyVectors]
    .filter(([k]) => k !== key)
    .map(([k, v]) => ({ key: k, w: cosine(vector, v) }))
    .filter((s) => s.w > 0)
    .sort((a, b) => b.w - a.w || a.key.localeCompare(b.key))
    .slice(0, SIMILAR_COMMANDERS)
    .map((s) => ({ ...s, a: training.aggregates.get(s.key)! }));
  const alpha = settings.corpus.shrinkAlpha;
  const similarRate = (cardId: number) => {
    const identity = data.catalog.get(cardId)?.colorIdentity ?? 0;
    const p = world.safeBaseline(cardId);
    let num = 0;
    let den = 0;
    for (const s of similar) {
      if ((identity & ~s.a.identity) !== 0) continue;
      num += (s.w * (decksWithOf(s.a.cards.get(cardId) ?? 0) + alpha * p)) / (s.a.decks + alpha);
      den += s.w;
    }
    return den > 0 ? num / den : p;
  };
  const votes = new Map<number, number>();
  for (const s of similar)
    for (const [id, packed] of s.a.cards) votes.set(id, (votes.get(id) ?? 0) + (s.w * decksWithOf(packed)) / s.a.decks);
  const similarCandidates = [...votes]
    .filter(([id]) => data.nonland.has(id) && eligibleCandidate(data.cards.get(id), model.mask))
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, SIMILAR_CANDIDATES)
    .map(([id]) => id);
  const similarTags = { slots: 0, counts: new Float64Array(content.tagIds.length) };
  for (const s of similar) {
    const p = world.keyTags.get(s.key);
    if (!p) continue;
    similarTags.slots += s.w * p.slots;
    for (let t = 0; t < p.counts.length; t++) similarTags.counts[t] = (similarTags.counts[t] ?? 0) + s.w * (p.counts[t] ?? 0);
  }
  const ownTags = world.keyTags.get(key) ?? { slots: 0, counts: new Float32Array(content.tagIds.length) };
  const commanderTagVector = new Map<number, number>();
  for (const id of commanderIds) for (const t of content.cardTags.get(id) ?? []) commanderTagVector.set(t, world.tagIdf[t] ?? 0);
  const tribes = commanderTribes(world, commanderIds);
  const commanderText = commanderIds.map((id) => content.text.get(id) ?? '').join(' ');
  const keywordMemo = new Map<string, boolean>();
  return {
    key,
    commanderIds,
    commanderSet: new Set(commanderIds),
    model,
    neighbours: neighbourIndex((world.trainingDecks.get(key) ?? []).map((d) => d.cardIds)),
    ease,
    similarRate,
    similarCandidates,
    similarTags,
    ownTags,
    commanderTagVector,
    commanderNorm: Math.sqrt([...commanderTagVector.values()].reduce((s, x) => s + x * x, 0)),
    tribes,
    namedPattern: typePattern([...tribes.own, ...tribes.named]),
    commanderText,
    namesKeyword: (keyword) => {
      let named = keywordMemo.get(keyword);
      if (named === undefined) keywordMemo.set(keyword, (named = new RegExp(`\\b${escape(keyword)}\\b`).test(commanderText)));
      return named;
    },
    roleTargets: roleTargetsFor(data.roleTargets, model.corpus, settings.scoring.skeleton.edhrecPrior),
    curve: curveTargetsFor(model.corpus, settings.scoring),
    bucket: sizeBucket(training.aggregates.get(key)?.decks ?? 0, settings.eval.bucketMinDecks),
  };
}

/** What a card reads of the commander alone: the grade's commander-fit and similar-commander columns (T131). */
type CommanderFit = Pick<
  LearnedGradeInput,
  | 'commanderTagProfile'
  | 'commanderTagsCosine'
  | 'untagged'
  | 'commanderTribe'
  | 'namesCommanderTribe'
  | 'commanderKeywords'
  | 'similarRateLogit'
  | 'similarTags'
>;

/**
 * A card's fit to the commander, before the rest of the deck is known: its tags against the commander's decks' and the
 * commanders' own, its creature types and keywords against theirs, and similar commanders' play and tags. The experiment's
 * columns of those names and the card grade's read this one function.
 */
function commanderFitOf(world: World, ctx: KeyContext, id: number): CommanderFit {
  const { content } = world;
  const tags = content.cardTags.get(id) ?? [];
  let dot = 0;
  let norm = 0;
  for (const t of tags) {
    const idf = world.tagIdf[t] ?? 0;
    norm += idf * idf;
    dot += idf * (ctx.commanderTagVector.get(t) ?? 0);
  }
  // The rarest creature type the card shares with the commanders' own or named types: Human says little, Spider a lot.
  let shared = 0;
  for (const s of world.subtypes.get(id) ?? [])
    if (ctx.tribes.own.has(s) || ctx.tribes.named.has(s)) shared = Math.max(shared, world.subtypeIdf.get(s) ?? 0);
  return {
    similarRateLogit: logit(ctx.similarRate(id)),
    similarTags: tagLift(world, tags, ctx.similarTags.counts, ctx.similarTags.slots),
    commanderTagProfile: tagLift(world, tags, ctx.ownTags.counts, ctx.ownTags.slots),
    commanderTagsCosine: norm > 0 && ctx.commanderNorm > 0 ? dot / Math.sqrt(norm) / ctx.commanderNorm : 0,
    untagged: tags.length === 0 ? 1 : 0,
    commanderTribe: shared,
    namesCommanderTribe: ctx.namedPattern && ctx.namedPattern.test(content.text.get(id) ?? '') ? 1 : 0,
    commanderKeywords: Math.log1p((content.keywords.get(id) ?? []).filter(ctx.namesKeyword).length),
  };
}

/** A card's v5 grade inputs under the commander (T131); needs `world.grade`. */
function gradeInputOf(world: World, ctx: KeyContext, id: number): LearnedGradeInput {
  if (!world.grade) throw new Error('eval:ranker: the grade inputs need --grade-data.');
  return { ...world.grade.read(id, ctx.model.mask), ...commanderFitOf(world, ctx, id) };
}

/** No EASE models: the grade's inputs never read them. */
const NO_EASE: KeyContext['ease'] = { fresh: null, stale: null };

/**
 * A commander set's grade inputs for Build (the rebuild test's grade arms, T131): `gradeInputOf`, the function the fit
 * computed its columns with, over the same world, each card's read once.
 */
function gradeInputsFor(world: World, key: string, commanderIds: readonly number[]): (cardId: number) => LearnedGradeInput {
  const ctx = keyContext(world, key, [...commanderIds], NO_EASE);
  const known = new Map<number, LearnedGradeInput>();
  return (id) => {
    let inputs = known.get(id);
    if (!inputs) known.set(id, (inputs = gradeInputOf(world, ctx, id)));
    return inputs;
  };
}

/**
 * Sets the world up for the card grade's inputs (T131), as the fit was: the play-rate columns band-matched (T139), the
 * jobs, the colour baselines and the prices from `cli eval:grade --data-out`. Returns the jobs for the report.
 */
function gradeWorld(world: World, data: Data, content: SnapshotContent, gradeDataFile: string): ReturnType<typeof findJobs> {
  world.spec.params.bandMatched = true;
  const gradeData = loadGradeData(gradeDataFile);
  const cards = gradeCards(data);
  const jobs = findJobs({ tagIds: content.tagIds, cardTags: content.cardTags, ancestors: gradeData.ancestors }, cards);
  const play = new Map<number, number>();
  for (const id of data.cards.keys()) {
    const rate = world.safeBaseline(id);
    if (rate > 0) play.set(id, rate);
  }
  world.grade = { read: gradeReader({ cards, jobs, play, prices: gradeData.prices }) };
  world.appVersion = 5;
  world.appDims = LEARNED_ADD_FEATURES_V5.length;
  return jobs;
}

/** A grade row file's arm: H or HU by its file name (`learned-ranker-v5-<id>-<time>.json`), its row validated as v5. */
function gradeRowOf(file: string, scoring: Record<string, unknown>, index: number): GradeRow {
  const learned = parseScoringConfig(withLearned(scoring, JSON.parse(readFileSync(file, 'utf8')))).learned;
  if (learned?.version !== 5) throw new Error(`eval:ranker --grade-rows: ${file} is not a version 5 learned row.`);
  const id = /-v5-([a-z]+)-/.exec(path.basename(file))?.[1] ?? `grade${index + 1}`;
  return { id, label: id.toUpperCase(), learned };
}

/** One graded deck: its hidden cards, today's ranking, the candidates and their features. */
interface DeckCase {
  deck: EvalDeck;
  hidden: number[];
  today: number[];
  todayAll: number[];
  candidates: number[];
  features: Float32Array;
  /** The author's declared bracket, if any, and the one estimated from the visible cards. */
  declared: number | null;
  estimated: number;
  /** Each candidate's app inputs (`LearnedAddInput`), from which the bracket and age columns are taken at any bracket. */
  inputs: LearnedAddInput[];
  /**
   * Today's nonland list with the app's own learned-score features (`learnedAddFeatures`, as `rankAdds` computes them),
   * their inputs and today's scores: what the exported weights are fitted, calibrated and graded on.
   */
  app: {
    ids: number[];
    inputs: LearnedAddInput[];
    features: Float32Array;
    todayTotals: Float64Array;
    /** Each row's EASE inputs from the stale models (`--ease-stale-from`), else null. */
    staleEase: LearnedEaseInput[] | null;
  };
}

/**
 * One deck's candidates and features. The bracket asked is the one estimated from the visible cards, except for a graded
 * deck in the bracket test (`askDeclared`), where the author's declared bracket stands for the one a player asks for (it
 * was set with the hidden cards in the deck, as a player's target is set with the cards still to add). The fit set always
 * asks the estimate, so the exported weights are fitted as the gate grades them.
 */
function deckCase(world: World, ctx: KeyContext, deck: EvalDeck, askDeclared: boolean): DeckCase | null {
  const { data, settings, content, brackets } = world;
  const e = settings.eval;
  const nonland = deck.cardIds.filter((id) => data.nonland.has(id));
  if (nonland.length < e.hiddenCards) return null;
  const hidden = sample(nonland, e.hiddenCards, seededRandom(seedFor(e.seed, HIDE_SALT, deck.id)));
  const hiddenSet = new Set(hidden);
  const visible = deck.cardIds.filter((id) => !hiddenSet.has(id));
  const taken = new Set([...deck.commanderIds, ...visible]);
  const held = (id: number) => taken.has(id);
  const model = ctx.model;

  const estimated = estimateDeck({ ...deck, cardIds: visible }, data, brackets);
  const declared = data.declaredBrackets.get(deck.id) ?? null;
  const bracket = (askDeclared && declared !== null ? declared : estimated) as Bracket;
  const asked = { bracket, month: deck.month };
  let easeCandidates: readonly number[] = [];
  const todaySuggestions = suggestedAdds(deck, visible, model, settings, data, {
    ...asked,
    easeFor: (_visible, candidates) => {
      easeCandidates = candidates;
      return null;
    },
  });
  const todayAll = todaySuggestions.map((s) => s.card.id as number);
  const todayTotal = new Map(todaySuggestions.map((s) => [s.card.id as number, s.score.total]));
  const today = todayAll.filter((id) => data.nonland.has(id));

  // Candidates: today's pool, then the other sources.
  const candidates: number[] = [];
  const seen = new Set<number>();
  // Only cards the deck could have run at its last edit (T120), as `suggestedAdds` deals today's list: a card printed
  // later was never passed over, so fitting on it as a miss would teach a new-card penalty.
  const printed = (id: number) => couldHaveRun(data.facts.get(id)?.releaseMonth ?? null, deck.month);
  const push = (id: number) => {
    if (seen.has(id) || taken.has(id) || !printed(id) || !data.nonland.has(id) || !eligibleCandidate(data.cards.get(id), model.mask))
      return;
    seen.add(id);
    candidates.push(id);
  };
  let pooled = 0;
  for (const id of model.ordered) {
    if (pooled >= ADD_POOL_SIZE) break;
    if (taken.has(id) || !printed(id)) continue;
    pooled++;
    push(id);
  }
  for (const id of model.colours.slice(0, COLOUR_CANDIDATES)) push(id);
  const affinity = model.affinityFor(
    visible,
    settings.scoring.affinity.neighbours,
    (id) => !taken.has(id) && printed(id) && eligibleCandidate(data.cards.get(id), model.mask),
  );
  for (const id of affinity?.neighbours ?? []) push(id);
  const near = nearestDecks(ctx.neighbours, visible, VOTE_NEIGHBOURS, { cards: deck.cardIds, jaccard: world.nearDuplicate });
  const voted = neighbourVotes(ctx.neighbours, near, taken);
  // EASE never sees the graded deck's near copies: they are downdated out of the model first, as they are kept from the vote.
  const { fresh, stale } = ctx.ease;
  const copies = fresh ? nearCopies(fresh.copies, deck.cardIds, world.nearDuplicate) : [];
  const own = fresh && !fresh.colour ? fresh.model : null;
  const ease = own ? easeScores(own, visible, copies) : null;
  const pruned = own ? prunedEaseScores(own, visible, [EASE_PRUNED_LINKS.top50, EASE_PRUNED_LINKS.top25], copies) : null;
  const easeColour = fresh?.colour ? easeScores(fresh.model, visible, copies) : null;
  const neutralQuantile = world.ease?.neutral ?? null;
  const easeInput = (scores: Map<number, number> | null | undefined) => {
    if (!scores) return () => 0;
    const neutral = neutralQuantile === null ? neutralEaseScore(scores) : quantileEaseScore(scores, today, neutralQuantile);
    return (id: number) => scores.get(id) ?? neutral;
  };
  const easeOf = easeInput(ease);
  const ease50Of = easeInput(pruned?.get(EASE_PRUNED_LINKS.top50));
  const ease25Of = easeInput(pruned?.get(EASE_PRUNED_LINKS.top25));
  const easeColourOf = easeInput(easeColour);
  const rowLinks = world.ease?.links ?? null;
  const rowEase = evalEaseContext(fresh, visible, easeCandidates, rowLinks, neutralQuantile, copies, world.ease?.reads);
  const staleKeep = world.ease?.staleKeep;
  const staleCopies =
    stale && staleKeep ? nearCopies(stale.copies, deck.cardIds, world.nearDuplicate).map((copy) => copy.filter(staleKeep)) : [];
  const staleEase = staleKeep
    ? evalEaseContext(stale, visible, easeCandidates, rowLinks, neutralQuantile, staleCopies, world.ease?.staleReads)
    : null;
  const noEase = { own: 0, colour: 0 };
  for (const id of voted.slice(0, VOTE_CANDIDATES)) push(id);
  for (const id of ctx.similarCandidates) push(id);

  // Deck-wide inputs.
  const voteTotal = near.reduce((s, n) => s + n.similarity, 0);
  const voteShare = new Map<number, number>();
  for (const n of near)
    for (const id of ctx.neighbours.decks[n.deck] ?? []) voteShare.set(id, (voteShare.get(id) ?? 0) + n.similarity / voteTotal);
  const deckTags = new Float64Array(content.tagIds.length);
  let deckSlots = 0;
  const deckSubtypes = new Map<string, number>();
  let deckCreatures = 0;
  const roleCounts = new Map<string, number>();
  for (const id of visible) {
    for (const role of data.roles.get(id) ?? []) roleCounts.set(role, (roleCounts.get(role) ?? 0) + 1);
    if (!data.nonland.has(id)) continue;
    deckSlots++;
    for (const t of content.cardTags.get(id) ?? []) deckTags[t] = (deckTags[t] ?? 0) + 1;
    const s = world.subtypes.get(id);
    if (s) {
      deckCreatures++;
      for (const t of s) deckSubtypes.set(t, (deckSubtypes.get(t) ?? 0) + 1);
    }
  }
  const shortfalls = roleShortfalls(roleCounts, ctx.roleTargets);
  const buckets = deckCurve(
    visible.flatMap((id) =>
      data.cards.has(id) ? [{ manaValue: data.cards.get(id)!.summary.manaValue, isLand: !data.nonland.has(id) }] : [],
    ),
  );
  const confidence = Math.log1p(model.corpus.effectiveDeckCount);

  const features = new Float32Array(candidates.length * DIMS);
  // A card too few decks anywhere could have run (usually a new one) has no usable rate. The app scores it at the median
  // of the other candidates, neither buried nor promoted, and so do the rate columns here; a flag marks it as well.
  const candidateRates = candidates.map((id) => {
    const r = model.rates(id);
    if (r.evidence.limited) return null;
    return { pop: logit(r.commanderRate?.inclusion ?? r.baseline), base: logit(r.baseline) };
  });
  const inputs: LearnedAddInput[] = [];
  const known = candidateRates.filter((x) => x !== null);
  const neutral = { pop: median(known.map((x) => x.pop)), base: median(known.map((x) => x.base)) };

  candidates.forEach((id, row) => {
    const f = (i: number, v: number) => {
      features[row * DIMS + i] = Number.isFinite(v) ? v : 0;
    };
    const card = data.cards.get(id)!;
    const rate = candidateRates[row] ?? null;
    const { pop, base } = rate ?? neutral;
    f(IX['play rate unknown'], rate === null ? 1 : 0);
    f(IX['commander rate (logit)'], pop);
    f(IX['colour baseline (logit)'], base);
    f(IX['commander decks (log)'], confidence);
    f(IX['commander rate × decks'], pop * confidence);
    f(IX['baseline × decks'], base * confidence);
    const aff = affinity ? deckAffinity(id, visible, affinity.lifts, affinity.weights, settings.scoring.affinity) : null;
    f(IX['pair affinity'], aff ? -Math.log(1 - Math.min(aff.value, 1 - PROB_FLOOR)) : 0);
    inputs.push({
      rates: rate,
      neutral,
      effectiveDeckCount: model.corpus.effectiveDeckCount,
      affinity: aff ? aff.value : null,
      staple: data.staples.get(id) ?? 0,
      manaValue: card.summary.manaValue,
      typeLine: card.summary.typeLine,
      v2: learnedV2Input(card, model.rates(id), model.corpus, asked),
    });
    f(IX['neighbour vote'], voteShare.get(id) ?? 0);
    f(IX.ease, easeOf(id));
    f(IX['ease top 50'], ease50Of(id));
    f(IX['ease top 25'], ease25Of(id));
    f(IX['ease colour fallback'], easeColourOf(id));
    f(IX['role gap'], roleGap(data.roles.get(id) ?? [], shortfalls).gap);
    f(IX['curve gap'], ctx.curve ? curveShortfall(ctx.curve, buckets, card.summary.manaValue) : 0);
    f(IX['mana value'], card.summary.manaValue);
    f(IX['staple score'], data.staples.get(id) ?? 0);
    const category = CATEGORY_FEATURES[cardCategory(card.summary.typeLine)];
    if (category !== undefined) f(category, 1);
    const fitTo = commanderFitOf(world, ctx, id);
    f(IX['similar commanders rate (logit)'], fitTo.similarRateLogit);
    f(IX['similar commanders tags'], fitTo.similarTags);
    f(IX['commander tag profile'], fitTo.commanderTagProfile);
    f(IX['deck tag profile'], tagLift(world, content.cardTags.get(id) ?? [], deckTags, deckSlots));
    f(IX['commander tags cosine'], fitTo.commanderTagsCosine);
    f(IX.untagged, fitTo.untagged);
    f(IX['commander tribe'], fitTo.commanderTribe);
    f(IX['names commander tribe'], fitTo.namesCommanderTribe);
    const subtypes = world.subtypes.get(id) ?? [];
    let tribe = 0;
    for (const s of subtypes)
      tribe = Math.max(tribe, (deckCreatures > 0 ? (deckSubtypes.get(s) ?? 0) / deckCreatures : 0) - (world.subtypeShare.get(s) ?? 0));
    f(IX['deck tribe'], tribe);
    f(IX['commander keywords'], fitTo.commanderKeywords);
    let combos = 0;
    for (const c of brackets.combosByCard.get(id) ?? []) {
      if (
        c.templateNames.length === 0 &&
        c.pieces.every((p) => p === id || held(p)) &&
        c.commanderPieces.every((p) => ctx.commanderSet.has(p))
      )
        combos++;
    }
    f(IX['completes combos'], Math.log1p(combos));
  });
  writeBracketColumns(world, inputs, features, bracket);
  const appInputs = fittedAddInputs(today, easeCandidates, visible, model, settings, data, asked, affinity, rowEase);
  if (world.grade) appInputs.forEach((input, row) => (input.grade = gradeInputOf(world, ctx, today[row]!)));
  const appFeatures = new Float32Array(today.length * world.appDims);
  writeAppFeatures(world, appInputs, appFeatures, bracket);
  const app = {
    ids: today,
    inputs: appInputs,
    features: appFeatures,
    todayTotals: Float64Array.from(today, (id) => todayTotal.get(id) ?? Number.NaN),
    staleEase: staleKeep ? today.map((id): LearnedEaseInput => staleEase?.input(id) ?? noEase) : null,
  };
  return { deck, hidden, today, todayAll, candidates, features, declared, estimated, inputs, app };
}

/** The export fits only today's returned rows, with neutral values computed over the entire scored pool. */
export function fittedAddInputs(
  today: readonly number[],
  easeCandidates: readonly number[],
  visible: readonly number[],
  model: SetModel,
  settings: Settings,
  data: Data,
  asked: { bracket: Bracket; month: string },
  affinity: ReturnType<SetModel['affinityFor']>,
  rowEase: ReturnType<typeof evalEaseContext>,
): LearnedAddInput[] {
  const { bracket } = asked;
  // Match the serving scorer's neutral rates and pair gate before selecting the rows used for the fit.
  const appNeutral = neutralRateLogits(
    easeCandidates.flatMap((id) => {
      const known = rateLogits(model.rates(id));
      return known ? [known] : [];
    }),
  );
  const pairMin = settings.scoring.affinity.addPairGatePlayedMin;
  const appLifts =
    affinity && pairMin !== undefined
      ? gatePairLifts(
          affinity.lifts,
          new Map([...easeCandidates, ...visible].map((id) => [id, model.rates(id)])),
          model.corpus,
          pairMin,
          'askedOrHigher',
          askedBandOf(bracket, undefined),
          true,
        )
      : affinity?.lifts;
  return today.map((id): LearnedAddInput => {
    const card = data.cards.get(id)!;
    const pull = affinity && appLifts ? deckAffinity(id, visible, appLifts, affinity.weights, settings.scoring.affinity) : null;
    return {
      rates: rateLogits(model.rates(id)),
      neutral: appNeutral,
      effectiveDeckCount: model.corpus.effectiveDeckCount,
      affinity: pull ? pull.value : null,
      staple: data.staples.get(id) ?? 0,
      manaValue: card.summary.manaValue,
      typeLine: card.summary.typeLine,
      v2: learnedV2Input(card, model.rates(id), model.corpus, asked),
      // The v4 row's columns, as the experiment's "ease" and "ease colour fallback" (near copies downdated out).
      ease: rowEase.input(id) ?? { own: 0, colour: 0 },
    };
  });
}

/** A card's app features (`learnedAddFeatures`, at the app matrix's version) with the bracket asked for set to `bracket`. */
const appFeaturesAt = (world: World, input: LearnedAddInput, bracket: number) =>
  learnedAddFeatures(input.v2 ? { ...input, v2: { ...input.v2, bracket } } : input, {
    version: world.appVersion,
    params: world.spec.params,
  });

/** The app's features for today's list at `bracket`, row by row, as `rankAdds` computes them. */
function writeAppFeatures(world: World, inputs: readonly LearnedAddInput[], features: Float32Array, bracket: number): void {
  inputs.forEach((input, row) => features.set(appFeaturesAt(world, input, bracket), row * world.appDims));
}

/**
 * The v2 columns (the bracket tilt, Game Changers around the middle bracket, the commanders' own lean toward the band,
 * the card's age), taken from the app's own function at the bracket asked for, so the experiment and the export compute
 * them as the app serves them. The bracket test rewrites them for each bracket it asks.
 */
function writeBracketColumns(world: World, inputs: readonly LearnedAddInput[], features: Float32Array, bracket: number): void {
  inputs.forEach((input, row) => {
    const x = learnedAddFeatures(input.v2 ? { ...input, v2: { ...input.v2, bracket } } : input, world.spec);
    for (const column of V2_COLUMNS) {
      if (!world.spec.params.bandMatched && column.app < LEARNED_ADD_FEATURES.length) continue;
      const v = x[column.app] ?? 0;
      features[row * DIMS + column.matrix] = Number.isFinite(v) ? v : 0;
    }
  });
}

/** Recall of a ranking against a deck's hidden cards, over all of them and over those that aren't staples. */
function deckRecall(world: World, c: DeckCase, ranked: readonly number[]): { recall: number; deep: number | null } {
  const e = world.settings.eval;
  const hidden = new Set(c.hidden);
  const deep = new Set(c.hidden.filter((id) => world.safeBaseline(id) < e.stapleBaselineRate));
  return { recall: recallAt(ranked, hidden, e.recallAt), deep: deep.size > 0 ? recallAt(ranked, deep, e.recallAt) : null };
}

/** The bracket test's grades: per deck, by model, declared band and asked bracket; and how far the top changes. */
interface BracketGrades {
  /** `${model}|${declared band}|${asked bracket}` → each deck's recall and deep recall ('today' asks nothing). */
  cells: Map<string, { recall: number[]; deep: number[] }>;
  /** Per model, each deck's overlap (Jaccard) between its top at the lowest and at the highest bracket asked. */
  overlap: Map<string, number[]>;
}

function recordCell(grades: BracketGrades, cell: string, r: { recall: number; deep: number | null }): void {
  let entry = grades.cells.get(cell);
  if (!entry) grades.cells.set(cell, (entry = { recall: [], deep: [] }));
  entry.recall.push(r.recall);
  if (r.deep !== null) entry.deep.push(r.deep);
}

/** Runs `visit` over every deck that can be graded, commander key by commander key. */
/**
 * Runs `visit` over every deck that can be graded, commander key by commander key, skipping the keys `skip` names
 * (graded before a checkpoint) and calling `afterKey` with each key done and the decks it graded.
 */
async function forEachCase(
  world: World,
  decks: readonly EvalDeck[],
  visit: (c: DeckCase, ctx: KeyContext) => void,
  hooks: { skip?: ReadonlySet<string>; afterKey?: (key: string, graded: number) => void; askDeclared?: boolean } = {},
): Promise<number> {
  let graded = 0;
  const groups = [...groupBy(decks, (d) => d.key)].filter(([key]) => !hooks.skip?.has(key));
  // EASE models are fitted on the pool's workers a few commanders ahead of the one being scored.
  const lookahead = Math.max(1, (world.ease?.workerCount ?? 0) * EASE_LOOKAHEAD_PER_WORKER);
  const fitting = new Map<string, Promise<KeyContext['ease']>>();
  for (let at = 0; at < groups.length; at++) {
    for (let ahead = at; ahead < Math.min(groups.length, at + lookahead); ahead++) {
      const [k, g] = groups[ahead]!;
      if (!fitting.has(k)) fitting.set(k, easeModels(world, k, g[0]?.identity ?? 0));
    }
    const [key, group] = groups[at]!;
    const ease = await fitting.get(key)!;
    fitting.delete(key);
    const ctx = keyContext(world, key, group[0]?.commanderIds ?? [], ease);
    let here = 0;
    for (const deck of group) {
      const c = deckCase(world, ctx, deck, hooks.askDeclared ?? false);
      if (!c) continue;
      here++;
      visit(c, ctx);
    }
    graded += here;
    hooks.afterKey?.(key, here);
  }
  return graded;
}

type FittedModel = (typeof MODELS)[number] & { columns: number[]; fit: LogitFit };

/** A run's progress: its fitted models, then the commander keys graded so far and their grades. */
interface Checkpoint {
  reads: EaseCoverage;
  staleReads: EaseCoverage;
  fitReads: EaseCoverage;
  signature: string;
  fitGraded: number;
  models: FittedModel[];
  appRanker: LearnedRanker;
  /** The `--without` row (v2 refit with those features pinned at 0), when asked for. */
  pinnedRanker?: LearnedRanker | null;
  /** The v4 row (v2's features plus EASE), fitted on the same rows as `appRanker`. */
  easeRanker?: LearnedRanker | null;
  doneKeys: Set<string>;
  evalGraded: number;
  grader: Grader;
  bracketGrades: BracketGrades;
}

/** Writes a checkpoint whole or not at all: to a temporary file, then renamed over the last one. */
function saveCheckpoint(file: string, checkpoint: Checkpoint): void {
  writeFileSync(`${file}.tmp`, v8.serialize(checkpoint));
  renameSync(`${file}.tmp`, file);
}

// ---------------------------------------------------------------------------------------------------------------------
// Grading

/** Columns of the full matrix a model reads. */
const columnsOf = (families: readonly Family[]) => FEATURES.flatMap((f, i) => (families.includes(f.family) ? [i] : []));

const rankBy = (ids: readonly number[], score: (row: number) => number, tieBreak: (row: number) => number) =>
  ids
    .map((id, row) => ({ id, row, s: score(row), t: tieBreak(row) }))
    .sort((a, b) => b.s - a.s || b.t - a.t || a.id - b.id)
    .map((x) => x.id);

interface ArmTotals {
  /** Per commander key: recall of each deck, recall over its non-staple hidden cards, over its new hidden cards. */
  byKey: Map<string, { recall: number[]; deep: number[]; fresh: number[] }>;
  hits: number;
  stapleHits: number;
}

interface Grader {
  arms: Map<string, ArmTotals>;
  buckets: Map<string, string>;
  /** Commander keys with no EASE model of their own (under EASE_MIN_DECKS training decks): the fallbacks' decks. */
  thin: Set<string>;
  coverage: { candidates: number[]; today: number[] };
}

/** One deck's grades for one ranking: recall, over non-staple and new hidden cards (null with none), and its top's hits. */
interface DeckMetrics {
  recall: number;
  deep: number | null;
  fresh: number | null;
  hits: number;
  stapleHits: number;
}

/** Grades each ranking of a deck against its hidden cards. */
function deckMetrics(world: World, c: DeckCase, rankings: ReadonlyMap<string, readonly number[]>): Map<string, DeckMetrics> {
  const e = world.settings.eval;
  const isStaple = (id: number) => world.safeBaseline(id) >= e.stapleBaselineRate;
  const deckMonth = monthIndex(c.deck.month);
  const isNew = (id: number) => {
    const release = world.data.facts.get(id)?.releaseMonth;
    return release !== null && release !== undefined && deckMonth - monthIndex(release) <= NEW_CARD_MONTHS;
  };
  const hidden = new Set(c.hidden);
  const deep = new Set(c.hidden.filter((id) => !isStaple(id)));
  const fresh = new Set(c.hidden.filter(isNew));
  return new Map(
    [...rankings].map(([arm, ranked]) => {
      const hits = ranked.slice(0, e.recallAt).filter((id) => hidden.has(id));
      return [
        arm,
        {
          recall: recallAt(ranked, hidden, e.recallAt),
          deep: deep.size > 0 ? recallAt(ranked, deep, e.recallAt) : null,
          fresh: fresh.size > 0 ? recallAt(ranked, fresh, e.recallAt) : null,
          hits: hits.length,
          stapleHits: hits.filter(isStaple).length,
        },
      ];
    }),
  );
}

/** Adds a deck's grades to the grader's totals under its commander key. */
function addMetrics(grader: Grader, key: string, metrics: ReadonlyMap<string, DeckMetrics>): void {
  for (const [arm, m] of metrics) {
    let totals = grader.arms.get(arm);
    if (!totals) grader.arms.set(arm, (totals = { byKey: new Map(), hits: 0, stapleHits: 0 }));
    let perKey = totals.byKey.get(key);
    if (!perKey) totals.byKey.set(key, (perKey = { recall: [], deep: [], fresh: [] }));
    totals.hits += m.hits;
    totals.stapleHits += m.stapleHits;
    perKey.recall.push(m.recall);
    if (m.deep !== null) perKey.deep.push(m.deep);
    if (m.fresh !== null) perKey.fresh.push(m.fresh);
  }
}

/** Grades a deck's rankings into the grader; returns its grades. */
function grade(
  grader: Grader,
  world: World,
  c: DeckCase,
  ctx: KeyContext,
  rankings: ReadonlyMap<string, readonly number[]>,
): Map<string, DeckMetrics> {
  grader.buckets.set(ctx.key, ctx.bucket);
  if (!ctx.ease.fresh || ctx.ease.fresh.colour) grader.thin.add(ctx.key);
  const candidateSet = new Set(c.candidates);
  grader.coverage.candidates.push(c.hidden.filter((id) => candidateSet.has(id)).length / c.hidden.length);
  const todaySet = new Set(c.todayAll);
  grader.coverage.today.push(c.hidden.filter((id) => todaySet.has(id)).length / c.hidden.length);
  const metrics = deckMetrics(world, c, rankings);
  addMetrics(grader, ctx.key, metrics);
  return metrics;
}

interface ArmSummary {
  arm: string;
  recall: Interval;
  vsToday: Interval;
  deep: Interval;
  deepVsToday: Interval;
  fresh: number;
  stapleRate: number;
  buckets: Record<string, number>;
}

const TODAY = 'today';
const TODAY_ALL = 'today, lands included';

function summarizeArms(grader: Grader, e: EvalConfig, reference = TODAY): ArmSummary[] {
  const today = grader.arms.get(reference);
  if (!today) return [];
  const keys = [...today.byKey.keys()].sort();
  const keyMean = (t: ArmTotals, k: string, field: 'recall' | 'deep' | 'fresh') => {
    const xs = t.byKey.get(k)?.[field] ?? [];
    return xs.length === 0 ? null : mean(xs);
  };
  const paired = (t: ArmTotals, field: 'recall' | 'deep') =>
    keys.flatMap((k) => {
      const a = keyMean(t, k, field);
      const b = keyMean(today, k, field);
      return a === null || b === null ? [] : [{ a, b }];
    });
  return [...grader.arms].map(([arm, t]) => {
    const recall = paired(t, 'recall');
    const deep = paired(t, 'deep');
    const fresh = keys.flatMap((k) => {
      const v = keyMean(t, k, 'fresh');
      return v === null ? [] : [v];
    });
    const buckets: Record<string, number> = {};
    for (const [bucket, ks] of groupBy(keys, (k) => grader.buckets.get(k) ?? '')) {
      buckets[bucket] = mean(ks.flatMap((k) => (keyMean(t, k, 'recall') === null ? [] : [keyMean(t, k, 'recall') as number])));
    }
    return {
      arm,
      recall: bootstrapMean(
        recall.map((x) => x.a),
        e.bootstrapResamples,
        e.seed,
      ),
      vsToday: bootstrapMean(
        recall.map((x) => x.a - x.b),
        e.bootstrapResamples,
        e.seed,
      ),
      deep: bootstrapMean(
        deep.map((x) => x.a),
        e.bootstrapResamples,
        e.seed,
      ),
      deepVsToday: bootstrapMean(
        deep.map((x) => x.a - x.b),
        e.bootstrapResamples,
        e.seed,
      ),
      fresh: mean(fresh),
      stapleRate: t.hits === 0 ? 0 : t.stapleHits / t.hits,
      buckets,
    };
  });
}

const signed = (i: Interval) =>
  `${i.mean >= 0 ? '+' : ''}${(i.mean * 100).toFixed(1)} (${(i.low * 100).toFixed(1)} to ${(i.high * 100).toFixed(1)})`;
const interval = (i: Interval) => `${pct(i.mean)} (${pct(i.low)}–${pct(i.high)})`;

// ---------------------------------------------------------------------------------------------------------------------
// The run

/** The bracket test's section of the report: recall by declared band and asked bracket, the right-bracket gain, overlap. */
function bracketReport(grades: BracketGrades, e: EvalConfig): string[] {
  const bands = COUNTED_BANDS;
  const representative: Record<Band, number> = { low: ASKED_BRACKETS[0], mid: ASKED_BRACKETS[1], high: ASKED_BRACKETS[2] };
  const meanOf = (xs: readonly number[]) => bootstrapMean(xs, e.bootstrapResamples, e.seed);
  const lines = [
    '',
    '## Bracket test',
    '',
    `Each graded deck is ranked as if its player had asked for bracket ${ASKED_BRACKETS.join(', ')}. A ranker that understands brackets ` +
      `recovers the most hidden cards at the bracket the deck's author declared (low: 1–2, mid: 3, high: 4–5). Today's ranking ` +
      `takes no bracket, so it shows once per band. Means over decks, 95% intervals.`,
    '',
  ];
  for (const name of BRACKET_ARMS) {
    lines.push(
      `### ${name}`,
      '',
      `| Declared band | Decks | Today | ${ASKED_BRACKETS.map((b) => `Asked ${b}`).join(' | ')} | Right bracket vs others, points |`,
    );
    lines.push(`|---|---|---|${ASKED_BRACKETS.map(() => '---|').join('')}---|`);
    for (const band of bands) {
      const today = grades.cells.get(`${TODAY}|${band}|-`)?.recall ?? [];
      if (today.length === 0) continue;
      const asked = ASKED_BRACKETS.map((b) => grades.cells.get(`${name}|${band}|${b}`)?.recall ?? []);
      const right = ASKED_BRACKETS.indexOf(representative[band] as (typeof ASKED_BRACKETS)[number]);
      const gain = (asked[right] ?? []).map((r, i) => {
        const others = asked.filter((_, j) => j !== right).map((xs) => xs[i] ?? 0);
        return r - mean(others);
      });
      lines.push(
        `| ${band} | ${today.length} | ${interval(meanOf(today))} | ${asked.map((xs) => interval(meanOf(xs))).join(' | ')} | ${signed(meanOf(gain))} |`,
      );
    }
    const overlap = grades.overlap.get(name) ?? [];
    lines.push(
      '',
      `Top ${e.recallAt} at bracket ${ASKED_BRACKETS[0]} against bracket ${ASKED_BRACKETS[ASKED_BRACKETS.length - 1]}: ${pct(mean(overlap))} the same cards (Jaccard) on average; today's: 100%.`,
      '',
    );
  }
  return lines;
}

/**
 * The weights the app reads (`app_config.learned_ranker`): a conditional logit over the app's own features on today's
 * list, and a calibration onto today's 0–1 scale that matches the mean and spread of the logit of today's totals over
 * the same rows, so the owned boost, the buy list's margin and the build's floors keep their meaning, and learned cards
 * span the same range as the lands the blend still scores. Not a least-squares line: that pulls every score toward the
 * mean, and the best learned cards would land under lands they should outrank.
 */
function exportedRanker(
  groups: readonly (RankGroup & { totals: Float64Array })[],
  stride: number,
  takenAt: string,
  heldAfter: string,
  params: LearnedV2Params,
  countsTopdeck: boolean,
  /** The columns after v2's: the deck's EASE scores (v4) or the card grade's (v5); none for a v2 row. */
  tail: { ease: LearnedEaseParams } | { grade: true } | null = null,
  note = '',
  pinned: readonly number[] = [],
): LearnedRanker {
  const ease = tail && 'ease' in tail ? tail.ease : null;
  const grade = tail !== null && 'grade' in tail;
  const features = ease ? LEARNED_ADD_FEATURES_V4 : grade ? LEARNED_ADD_FEATURES_V5 : LEARNED_ADD_FEATURES_V2;
  const dims = features.length;
  // A pinned feature's column is left out of the solve, so the other weights re-fit without it; the row then holds it
  // at weight 0 (`widenFit`).
  const kept = keptColumns(dims, pinned);
  const fit = fitConditionalLogit(groups, stride, LOGIT_OPTIONS, kept);
  const shared = {
    params,
    ...widenFit(dims, kept, { weights: fit.weights, mean: fit.scaler.mean, scale: fit.scaler.scale }),
    calibration: { slope: 1, intercept: 0 },
    fittedOn: `eval:ranker, snapshot ${takenAt}, decks updated up to ${heldAfter}, ${groups.length} decks${note}, ${countsTopdeck ? 'TopDeck counted' : 'TopDeck not counted'}`,
  };
  const draft: LearnedRanker = ease
    ? { version: 4, ...shared, features: [...LEARNED_ADD_FEATURES_V4], ease }
    : grade
      ? { version: 5, ...shared, features: [...LEARNED_ADD_FEATURES_V5] }
      : { version: 2, ...shared, features: [...LEARNED_ADD_FEATURES_V2] };
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const g of groups) {
    for (let row = 0; row < g.rows; row++) {
      const total = g.totals[row] ?? Number.NaN;
      if (!Number.isFinite(total)) continue;
      const x = learnedLinearScore(Float64Array.from(g.features.subarray(row * stride, row * stride + dims)), draft);
      const y = Math.log(Math.max(TOTAL_FLOOR, total) / Math.max(TOTAL_FLOOR, 1 - total));
      n++;
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
      syy += y * y;
    }
  }
  const meanX = sx / n;
  const meanY = sy / n;
  const varX = sxx / n - meanX * meanX;
  const varY = syy / n - meanY * meanY;
  const covariance = sxy / n - meanX * meanY;
  if (!(covariance > 0 && varX > 0)) throw new Error(`eval:ranker: the learned score runs against today's (covariance ${covariance}).`);
  const slope = Math.sqrt(varY / varX);
  return { ...draft, calibration: { slope, intercept: meanY - slope * meanX } };
}

/** A fit deck's rows on today's list, with today's totals for the export's calibration. */
type AppGroup = RankGroup & { totals: Float64Array };

/** The SQL that puts a row in `app_config.learned_ranker`, after the comment lines `lead`. */
function upsertSql(value: unknown, lead: readonly string[]): string {
  return [
    ...lead,
    `insert into public.app_config (key, value) values ('learned_ranker', '${JSON.stringify(value).replace(/'/g, "''")}'::jsonb)`,
    'on conflict (key) do update set value = excluded.value, updated_at = now();',
    '',
  ].join('\n');
}

/**
 * Writes the exported weights as JSON and as the SQL that puts them in `app_config.learned_ranker` (owner runs it).
 * `label` (like "without-new-card") goes in the file names, so a variant never overwrites the normal export.
 */
function writeExport(ranker: LearnedRanker, stamp: string, label = ''): { json: string; sql: string } {
  const name = `learned-ranker-${label ? `${label}-` : ''}${stamp}`;
  const json = path.join(DATA_DIR, 'reports', `${name}.json`);
  const sql = path.join(DATA_DIR, 'hosted-sync', `${name}.sql`);
  mkdirSync(path.dirname(json), { recursive: true });
  mkdirSync(path.dirname(sql), { recursive: true });
  writeFileSync(json, JSON.stringify(ranker, null, 2));
  writeFileSync(
    sql,
    upsertSql(ranker, [
      '-- The learned add score (app_config.learned_ranker), from cli eval:ranker. Code before it ignores this row; code',
      '-- that reads it ranks nonland adds and build picks by these weights. Delete the row to go back to weights.add.',
    ]),
  );
  return { json, sql };
}

/**
 * Writes the SQL that restores the live row (the snapshot's `learned_ranker`), or removes the row when the snapshot had
 * none: the way back from a variant's SQL.
 */
function writeRollback(live: unknown, stamp: string): string {
  const row = parseLearnedRanker(live);
  const sql = path.join(DATA_DIR, 'hosted-sync', `learned-ranker-rollback-${stamp}.sql`);
  mkdirSync(path.dirname(sql), { recursive: true });
  const lead = ['-- Rollback: puts back the learned_ranker row that was live when the snapshot was taken (cli eval:ranker).'];
  writeFileSync(sql, row ? upsertSql(row, lead) : [...lead, "delete from public.app_config where key = 'learned_ranker';", ''].join('\n'));
  return sql;
}

/** EASE's references: the full learned model without it, and the app's live row. */
const EASE_REFERENCES = [FULL_MODEL];

/** A grader whose totals keep only these commander keys. */
function restrictGrader(grader: Grader, keys: ReadonlySet<string>): Grader {
  return {
    ...grader,
    arms: new Map([...grader.arms].map(([arm, t]) => [arm, { ...t, byKey: new Map([...t.byKey].filter(([k]) => keys.has(k))) }])),
  };
}

/**
 * The EASE section: each EASE arm paired against "learned: + bracket" and against the live row, over every
 * commander; then the fallbacks against EASE without one, over the commanders too thin for a model of their own.
 */
function easeReport(grader: Grader, e: EvalConfig, liveArm: string | null, bucketNames: readonly string[]): string[] {
  const present = EASE_SECTION_ARMS.filter((arm) => grader.arms.has(arm));
  if (present.length === 0) return [];
  const lines = ['', '## EASE against the references', ''];
  const table = (reference: string, arms: readonly string[], g: Grader) => {
    const byArm = new Map(summarizeArms(g, e, reference).map((s) => [s.arm, s]));
    lines.push(
      `Against "${reference}", paired over commanders:`,
      '',
      `| Ranking | Recall@${e.recallAt} | vs reference, points | Deep vs reference | New-card recall | ${bucketNames.join(' | ')} |`,
      `|---|---|---|---|---|${bucketNames.map(() => '---|').join('')}`,
    );
    for (const arm of [reference, ...arms]) {
      const s = byArm.get(arm);
      if (!s) continue;
      const same = arm === reference;
      lines.push(
        `| ${arm} | ${interval(s.recall)} | ${same ? '' : signed(s.vsToday)} | ${same ? '' : signed(s.deepVsToday)} | ${pct(s.fresh)} | ${bucketNames.map((b) => pct(s.buckets[b] ?? 0)).join(' | ')} |`,
      );
    }
    lines.push('');
  };
  for (const reference of [...EASE_REFERENCES, ...(liveArm ? [liveArm] : [])]) table(reference, present, grader);
  const thin = restrictGrader(grader, grader.thin);
  lines.push(
    `### Commanders without an EASE model of their own (${grader.thin.size} commanders, under ${EASE_MIN_DECKS} training decks)`,
    '',
    'On these, "+ EASE" carries no EASE input; the fallback arms add their colour identity\'s EASE model.',
    '',
  );
  table(
    'learned: + bracket + EASE',
    present.filter((arm) => arm !== 'learned: + bracket + EASE'),
    thin,
  );
  return lines;
}

/** The v4 row (v2 + EASE) against "app v2" fitted on the same rows, and against the live row: all on today's list. */
function easeRowReport(grader: Grader, e: EvalConfig, liveArm: string | null, staleFrom: string | null, links: number | null): string[] {
  const lines = [
    '',
    "## The v4 row: v2 + EASE on today's list (T125 Task 6)",
    '',
    `"${EASE_ROW_ARM}" adds the deck's EASE scores (own model${links ? `, each card's top ${links} links` : ''}, colour fallback) to v2's features, fitted on the same fit-deck rows ` +
      `as "${APP_ARM}". Paired over commanders:`,
    '',
    '| Reference | Recall@' + e.recallAt + ' of v4 | vs reference, points | Deep vs reference | New-card recall, v4 / reference |',
    '|---|---|---|---|---|',
  ];
  for (const reference of [APP_ARM, ...(liveArm ? [liveArm] : [])]) {
    const byArm = new Map(summarizeArms(grader, e, reference).map((s) => [s.arm, s]));
    const v4 = byArm.get(EASE_ROW_ARM);
    const ref = byArm.get(reference);
    if (!v4 || !ref) continue;
    lines.push(
      `| ${reference} | ${interval(v4.recall)} | ${signed(v4.vsToday)} | ${signed(v4.deepVsToday)} | ${pct(v4.fresh)} / ${pct(ref.fresh)} |`,
    );
  }
  if (staleFrom && grader.arms.has(EASE_STALE_ARM)) {
    lines.push(
      '',
      `### A month after a set release, no EASE refresh (T125 Task 7)`,
      '',
      `"${EASE_STALE_ARM}" is the same v4 row with its EASE columns read from models that never saw a card first printed in ` +
        `${staleFrom} or later (those cards score neutral), while the play rates know them. Paired over commanders:`,
      '',
      '| Reference | Recall@' +
        e.recallAt +
        ' of the stale v4 | vs reference, points | Deep vs reference | New-card recall, stale v4 / reference |',
      '|---|---|---|---|---|',
    );
    for (const reference of [EASE_ROW_ARM, ...(liveArm ? [liveArm] : [])]) {
      const byArm = new Map(summarizeArms(grader, e, reference).map((s) => [s.arm, s]));
      const stale = byArm.get(EASE_STALE_ARM);
      const ref = byArm.get(reference);
      if (!stale || !ref) continue;
      lines.push(
        `| ${reference} | ${interval(stale.recall)} | ${signed(stale.vsToday)} | ${signed(stale.deepVsToday)} | ${pct(stale.fresh)} / ${pct(ref.fresh)} |`,
      );
    }
  }
  return [...lines, ''];
}

/**
 * The split: held-out decks (updated after `heldAfter`, in the development or the final half), a fit set drawn from the
 * older decks, and the base (the other older decks) every statistic comes from. The base counts the sources `config`
 * counts, each cross-posted deck once; the fit set and the graded decks are player decks only, so TopDeck's decks feed
 * the rates but never teach the ranker what a deck is. A cross-posted deck's copies share the side of its first copy,
 * and a copy updated after `heldAfter` never reaches the base.
 */
/** TopDeck's decks on each side of the split (`splitDecks`'s time rule, both halves held out). */
function topdeckSplit(data: Data, heldAfter: string): { base: EvalDeck[]; heldOut: EvalDeck[] } {
  const splitDeck = splitDeckOf(data.decks);
  const later = (d: EvalDeck) => splitDeck(d).month > heldAfter;
  const decks = data.decks.filter((d) => d.source === TOPDECK_SOURCE);
  return { base: decks.filter((d) => d.month <= heldAfter && !later(d)), heldOut: decks.filter(later) };
}

function splitDecks(
  data: Data,
  config: Pick<CorpusConfig, 'countTopdeckDecks'>,
  heldAfter: string,
  final: boolean,
  fitDecks: number,
  evalDecks: number,
  seed: number,
  declaredOnly: boolean,
) {
  const inFinal = (d: EvalDeck) => stableUnit(`${seed}:${FINAL_SALT}:${d.id}`) < FINAL_SHARE;
  const splitDeck = splitDeckOf(data.decks);
  const later = (d: EvalDeck) => splitDeck(d).month > heldAfter;
  const heldOut = acrossSources(data.decks, isPlayerSource).filter(
    (d) => later(d) && inFinal(d) === final && (!declaredOnly || data.declaredBrackets.has(d.id)),
  );
  const train = countedDecks(
    data.decks.filter((d) => d.month <= heldAfter && !later(d)),
    config,
  );
  const players = train.filter(isPlayerDeck);
  const fitShare = Math.min(1, fitDecks / Math.max(1, players.length));
  const evalShare = Math.min(1, evalDecks / Math.max(1, heldOut.length));
  const fit = players.filter((d) => stableUnit(`${seed}:${FIT_SALT}:${d.id}`) < fitShare);
  const fitIds = new Set(fit.map((d) => d.id));
  // The base is what was known at the cutoff: a card released after it (a preview some decks already ran) has no
  // decks that could have run it yet, so its rates would read as the share of its own preview decks, 100%. Both today's
  // ranking and the learned ones then see it as unknown, as the app sees a card with no data.
  const releasedBy = (id: number) => {
    const month = data.facts.get(id)?.releaseMonth;
    return month === null || month === undefined || month <= heldAfter;
  };
  const base = train.filter((d) => !fitIds.has(d.id)).map((d) => ({ ...d, cardIds: d.cardIds.filter(releasedBy) }));
  return {
    fit,
    base,
    graded: heldOut.filter((d) => stableUnit(`${seed}:${EVAL_SALT}:${d.id}`) < evalShare),
    heldOut,
    heldOutCount: heldOut.length,
    deckCount: data.decks.length,
    baseBySource: decksBySource(base),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The final half's earlier reads (T131 Task 8)

/** A `--sample-out` file: the deck ids earlier runs of a half graded, and the runs they came from. */
interface SampleIdsFile {
  runs: { test: string; snapshot: string; half: string; eligible: number; graded: number }[];
  ids: string[];
}

/** A path under MTG_DATA_DIR, or an error: the file lists third-party deck ids. */
function insideDataDir(file: string, flag: string): string {
  const resolved = path.resolve(file);
  if (!resolved.toLowerCase().startsWith(path.resolve(DATA_DIR).toLowerCase() + path.sep))
    throw new Error(`${flag} must name a file under MTG_DATA_DIR (${DATA_DIR}): it lists third-party deck ids.`);
  return resolved;
}

/** Adds one run's graded deck ids to a `--sample-out` file (made when missing). */
function writeSampleIds(file: string, run: SampleIdsFile['runs'][number], graded: readonly EvalDeck[]): void {
  const target = insideDataDir(file, '--sample-out');
  const prior: SampleIdsFile = existsSync(target) ? (JSON.parse(readFileSync(target, 'utf8')) as SampleIdsFile) : { runs: [], ids: [] };
  const ids = new Set([...prior.ids, ...graded.map((d) => d.id)]);
  const runs = [...prior.runs, run];
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify({ runs, ids: [...ids].sort() }, null, 1));
  console.log(
    `eval:ranker --sample-out: ${run.test} on the ${run.half} half of ${run.snapshot}: ${graded.length} decks graded of ${run.eligible} eligible; ` +
      `${target} now lists ${ids.size} decks from ${runs.length} runs.`,
  );
}

/** The deck ids a `--sample-out` file lists. */
function loadSampleIds(file: string): Set<string> {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<SampleIdsFile>;
  if (!Array.isArray(parsed.ids)) throw new Error(`--leave-out: ${file} is not a --sample-out file.`);
  return new Set(parsed.ids);
}

/** Where each final-half read of the grade is recorded: a second read needs `--again`. */
const FINAL_READS_FILE = path.join(DATA_DIR, 'eval-cache', 'final-reads.json');

/**
 * Records a read of a final half under `key` and returns the time of an earlier one: refuses a second read unless
 * `again`, so the final half is read once and a second read is on the record.
 */
function claimFinalRead(key: string, note: string, again: boolean): string | null {
  const reads = existsSync(FINAL_READS_FILE)
    ? (JSON.parse(readFileSync(FINAL_READS_FILE, 'utf8')) as { key: string; at: string; note: string }[])
    : [];
  const earlier = reads.find((r) => r.key === key) ?? null;
  if (earlier && !again)
    throw new Error(
      `eval:ranker: this final half was read at ${earlier.at} (${earlier.note}); it is read once. --again reads it a second time, and the report says so.`,
    );
  mkdirSync(path.dirname(FINAL_READS_FILE), { recursive: true });
  writeFileSync(FINAL_READS_FILE, JSON.stringify([...reads, { key, at: new Date().toISOString(), note }], null, 1));
  return earlier?.at ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The card grade (T131 Task 6)

const V5_FEATURES: readonly string[] = LEARNED_ADD_FEATURES_V5;
const v5Columns = (names: readonly string[]) =>
  names.map((n) => {
    const column = V5_FEATURES.indexOf(n);
    if (column < 0) throw new Error(`eval:ranker --grade: "${n}" is not a v5 feature.`);
    return column;
  });
/** The grade's columns by what they read, for the ladder: what a card does and costs; its fit to the commander; similar commanders. */
const GRADE_JOB_PRICE = [
  'efficiency, best job',
  'efficiency, mean over jobs',
  'job share at its mana value',
  'separate jobs (log)',
  'no job',
  'price (log)',
  'no price',
];
const GRADE_COMMANDER_FIT = [
  'commander tag profile',
  'commander tags cosine',
  'untagged',
  'commander tribe',
  'names commander tribe',
  'commander keywords',
];
const GRADE_SIMILAR = ['similar commanders rate (logit)', 'similar commanders tags'];
/** Held at 0 in every grade row, as in the live v2 row: the corpus lags a new card, so the fit reads it as a penalty. */
const GRADE_PINNED = ['new card'];
const PRICE_FEATURE = 'price (log)';
const GRADE_LIVE_ARM = 'live v2 row';
const GRADE_H_ARM = 'H: v5, hidden cards';
const GRADE_HU_ARM = 'HU: v5, hidden cards + upgraded precons';
/** The mode-1 stand-in: every candidate's pair affinity the same, so only what the card is and the commander count. */
const COMMANDER_ONLY = ' · commander only';

const pinnedOf = (names: readonly string[]) => [...new Set(v5Columns([...GRADE_PINNED, ...names]))].sort((a, b) => a - b);
const byScore = (ids: readonly number[], scores: readonly number[]) =>
  ids
    .map((id, row) => ({ id, s: scores[row] ?? 0 }))
    .sort((a, b) => b.s - a.s || a.id - b.id)
    .map((x) => x.id);

/**
 * Fits the card grade's two rows and grades them (T131 Task 6). H: the conditional logit on cards hidden from the fit
 * decks, on today's list, as the live v2 row was fitted (band-matched, "new card" at 0), over v2's columns and the
 * grade's. HU: the same groups pooled with one group per upgraded precon of the development half (its stock spells, the
 * kept ones positive, every play-reading column at 0), drawn so both carry as many positives. Each row's hidden-card
 * recall on the development half, beside the live v2 row's, with the deck (Add's stand-in) and from the commander alone
 * (Build's). Weights reach the report as signs and ranks only. Returns the report's path.
 */
async function gradeRun({
  snapshot,
  world,
  fit,
  graded,
  base,
  precons,
  heldAfter,
  countsTopdeck,
  describe,
}: {
  snapshot: Snapshot;
  world: World;
  fit: readonly EvalDeck[];
  graded: readonly EvalDeck[];
  base: readonly EvalDeck[];
  precons: readonly Precon[];
  heldAfter: string;
  countsTopdeck: boolean;
  describe: string;
}): Promise<string> {
  const { data, brackets } = world;
  const e = world.settings.eval;
  const dims = world.appDims;
  const params = world.spec.params;

  // The hidden-card groups, on today's list.
  const appGroups: AppGroup[] = [];
  const fitGraded = await forEachCase(world, fit, (c) => {
    const hidden = new Set(c.hidden);
    const positives = c.app.ids.flatMap((id, row) => (hidden.has(id) ? [row] : []));
    if (positives.length > 0) appGroups.push({ features: c.app.features, rows: c.app.ids.length, positives, totals: c.app.todayTotals });
  });
  const hiddenPositives = appGroups.reduce((n, g) => n + g.positives.length, 0);

  // The precon groups: development half, decks in the base only, drawn to as many positives.
  const eligible = preconFitDecks(precons, new Set(base.map((d) => d.id)));
  const stockSpells = (precon: Precon) => [
    ...new Set(precon.stock.cardIds.filter((id) => data.nonland.has(id) && data.cards.has(id) && !precon.commanderIds.includes(id))),
  ];
  const keptOf = (spells: readonly number[], deck: EvalDeck) => {
    const held = new Set(deck.cardIds);
    return spells.filter((id) => held.has(id)).length;
  };
  const drawn = balancedPreconDecks(
    new Map([...eligible].map(([key, { precon, decks }]) => [key, decks.map((d) => ({ id: d.id, kept: keptOf(stockSpells(precon), d) }))])),
    hiddenPositives,
    e.seed,
  );
  const drawnIds = new Set(drawn.ids);
  assertDisjoint({ fit: new Set(fit.map((d) => d.id)), graded: new Set(graded.map((d) => d.id)), precon: drawnIds });
  if (precons.some((p) => p.half !== 'development' && eligible.has(p.key)))
    throw new Error('eval:ranker --grade: a final-half precon was drawn.');
  const preconGroups: AppGroup[] = [];
  let preconCommanders = 0;
  for (const [key, { precon, decks }] of eligible) {
    const chosen = decks.filter((d) => drawnIds.has(d.id));
    if (chosen.length === 0) continue;
    preconCommanders++;
    const ctx = keyContext(world, key, precon.commanderIds, { fresh: null, stale: null });
    const spells = stockSpells(precon);
    const cardsOf = spells.map((id) => ({
      id,
      card: data.cards.get(id)!,
      rates: ctx.model.rates(id),
      grade: gradeInputOf(world, ctx, id),
    }));
    for (const deck of chosen) {
      // The bracket asked is the upgraded deck's, as a hidden-card group asks its deck's.
      const asked = { bracket: estimateDeck(deck, data, brackets), month: deck.month };
      const features = new Float32Array(spells.length * dims);
      cardsOf.forEach(({ id, card, rates, grade: gradeInput }, row) => {
        const input: LearnedAddInput = {
          rates: rateLogits(rates),
          neutral: { pop: 0, base: 0 },
          effectiveDeckCount: ctx.model.corpus.effectiveDeckCount,
          affinity: null,
          staple: data.staples.get(id) ?? 0,
          manaValue: card.summary.manaValue,
          typeLine: card.summary.typeLine,
          v2: learnedV2Input(card, rates, ctx.model.corpus, asked),
          grade: gradeInput,
        };
        features.set(appFeaturesAt(world, input, asked.bracket), row * dims);
      });
      zeroPreconColumns(features, spells.length, dims);
      const held = new Set(deck.cardIds);
      const positives = spells.flatMap((id, row) => (held.has(id) ? [row] : []));
      if (positives.length > 0 && positives.length < spells.length)
        preconGroups.push({ features, rows: spells.length, positives, totals: new Float64Array(spells.length).fill(Number.NaN) });
    }
  }
  const preconPositives = preconGroups.reduce((n, g) => n + g.positives.length, 0);

  // The fits.
  const fitRow = (groups: readonly AppGroup[], pinned: readonly number[], note: string) =>
    exportedRanker(groups, dims, snapshot.takenAt, heldAfter, params, countsTopdeck, { grade: true }, note, pinned);
  const h = fitRow(appGroups, pinnedOf([]), ', grade H');
  const hu = fitRow([...appGroups, ...preconGroups], pinnedOf([]), `, grade HU: plus ${preconGroups.length} upgraded precons`);
  const ladder: { name: string; ranker: LearnedRanker }[] = [
    {
      name: 'H ladder: v2 columns only (a refit)',
      ranker: fitRow(appGroups, pinnedOf([...GRADE_JOB_PRICE, ...GRADE_COMMANDER_FIT, ...GRADE_SIMILAR]), ''),
    },
    { name: 'H ladder: + jobs and price', ranker: fitRow(appGroups, pinnedOf([...GRADE_COMMANDER_FIT, ...GRADE_SIMILAR]), '') },
    { name: 'H ladder: + commander fit', ranker: fitRow(appGroups, pinnedOf(GRADE_SIMILAR), '') },
  ];
  const noPlay = fitRow(appGroups, pinnedOf(PRECON_ZEROED_FEATURES), '');
  const preconPinned = pinnedOf(PRECON_ZEROED_FEATURES);
  const preconKept = keptColumns(dims, preconPinned);
  const preconAlone =
    preconGroups.length > 0
      ? widenFit(
          dims,
          preconKept,
          (() => {
            const f = fitConditionalLogit(preconGroups, dims, LOGIT_OPTIONS, preconKept);
            return { weights: f.weights, mean: f.scaler.mean, scale: f.scaler.scale };
          })(),
        ).weights
      : null;
  appGroups.length = 0;
  preconGroups.length = 0;

  // Hidden-card recall on the development half: today's list ranked by each row, with the deck and from the commander.
  const live = parseLearnedRanker(snapshot.learnedRanker);
  if (live?.version !== 2) throw new Error("eval:ranker --grade: the snapshot's learned row is not v2.");
  const arms: { name: string; ranker: LearnedRanker }[] = [{ name: GRADE_H_ARM, ranker: h }, { name: GRADE_HU_ARM, ranker: hu }, ...ladder];
  const affinityColumn = V5_FEATURES.indexOf('pair affinity');
  const grader: Grader = { arms: new Map(), buckets: new Map(), thin: new Set(), coverage: { candidates: [], today: [] } };
  const gradedNow = await forEachCase(world, graded, (c, ctx) => {
    const rows = c.app.ids.length;
    const rankings = new Map<string, readonly number[]>([[TODAY, c.today]]);
    for (const alone of [false, true]) {
      const suffix = alone ? COMMANDER_ONLY : '';
      const liveScores = c.app.inputs.map((input) =>
        learnedLinearScore(learnedAddFeatures(alone ? { ...input, affinity: null } : input, live), live),
      );
      rankings.set(GRADE_LIVE_ARM + suffix, byScore(c.app.ids, liveScores));
      for (const arm of arms) {
        const scores: number[] = [];
        for (let row = 0; row < rows; row++) {
          const x = Float64Array.from(c.app.features.subarray(row * dims, (row + 1) * dims));
          if (alone) x[affinityColumn] = 0;
          scores.push(learnedLinearScore(x, arm.ranker));
        }
        rankings.set(arm.name + suffix, byScore(c.app.ids, scores));
      }
    }
    grade(grader, world, c, ctx, rankings);
  });

  // The report.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const withDeck = new Map(summarizeArms(grader, e, GRADE_LIVE_ARM).map((x) => [x.arm, x]));
  const alone = new Map(summarizeArms(grader, e, GRADE_LIVE_ARM + COMMANDER_ONLY).map((x) => [x.arm, x]));
  const armNames = [GRADE_LIVE_ARM, ...arms.map((a) => a.name)];
  const recallRow = (name: string) => {
    const d = withDeck.get(name);
    const a = alone.get(name + COMMANDER_ONLY);
    const cell = (x: ArmSummary | undefined, reference: boolean) =>
      x ? `${interval(x.recall)} | ${reference ? '' : signed(x.vsToday)}` : ' | ';
    return `| ${name} | ${cell(d, name === GRADE_LIVE_ARM)} | ${cell(a, name === GRADE_LIVE_ARM)} |`;
  };
  const weightRows: { name: string; weights: ArrayLike<number> | null }[] = [
    { name: 'H', weights: h.weights },
    { name: 'HU', weights: hu.weights },
    { name: 'H, no play-reading column', weights: noPlay.weights },
    { name: 'precon groups alone', weights: preconAlone },
  ];
  const marks = weightRows.map((r) => (r.weights ? signsAndRanks(r.weights) : null));
  const markOf = (m: ReturnType<typeof signsAndRanks>[number] | undefined) => (!m || m.rank === null ? '0' : `${m.sign}${m.rank}`);
  const priceColumn = V5_FEATURES.indexOf(PRICE_FEATURE);
  const priceLine = weightRows
    .map((r, i) => {
      const m = marks[i]?.[priceColumn];
      return `${r.name}: ${!m || m.rank === null ? 'no weight' : `${m.sign === '+' ? 'positive' : 'negative'}, rank ${m.rank} of ${marks[i]!.filter((x) => x.rank !== null).length}`}`;
    })
    .join('; ');
  const rowFile = (label: string, ranker: LearnedRanker) => {
    const file = path.join(DATA_DIR, 'eval-cache', `learned-ranker-v5-${label}-${stamp}.json`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(ranker, null, 2));
    return file;
  };
  const hFile = rowFile('h', h);
  const huFile = rowFile('hu', hu);
  const lines = [
    '# Card grade fits (T131 Task 6)',
    '',
    describe,
    '',
    `Evidence: ${fitGraded.toLocaleString('en-US')} fit decks give ${hiddenPositives.toLocaleString('en-US')} hidden cards on today's list (H). ` +
      `HU adds ${drawn.ids.length.toLocaleString('en-US')} upgraded precons of ${preconCommanders} development-half commanders, ` +
      `${preconPositives.toLocaleString('en-US')} kept stock spells (drawn one deck per commander in turn up to H's count; ` +
      `${[...eligible.values()].reduce((n, x) => n + x.decks.length, 0).toLocaleString('en-US')} were eligible: in the base, so never a fit or held-out deck). ` +
      `In precon rows these columns are 0: ${PRECON_ZEROED_FEATURES.join(', ')}. The fit, graded and precon decks share no id; no final-half precon is read.`,
    '',
    `## Hidden-card recall, development half (${gradedNow.toLocaleString('en-US')} decks)`,
    '',
    `Recall@${e.recallAt} of today's nonland list re-ranked by each row, mean over commanders with its 95% interval; "vs live" is the paired ` +
      `difference in points against the live v2 row in the same mode. "With the deck" reads pair affinity (a complete deck asking for adds); ` +
      `"commander only" holds it the same for every card (a build from the commander, before its cards are known). Recall is a guard, not the judge.`,
    '',
    `| Row | With the deck | vs live | Commander only | vs live |`,
    '|---|---|---|---|---|',
    ...armNames.map(recallRow),
    `| today's blend | ${withDeck.get(TODAY) ? interval(withDeck.get(TODAY)!.recall) : ''} | ${withDeck.get(TODAY) ? signed(withDeck.get(TODAY)!.vsToday) : ''} | | |`,
    '',
    '## Weights: sign and rank only',
    '',
    "Each cell is the sign of the weight on the standardised feature and its rank by size among the row's weights that are not 0 (1 is the largest). " +
      '"0": held at 0 (pinned, or zeroed in every row of the fit). No value leaves the row files.',
    '',
    `| Feature | ${weightRows.map((r) => r.name).join(' | ')} |`,
    `|---|${weightRows.map(() => '---|').join('')}`,
    ...V5_FEATURES.map((f, j) => `| ${f} | ${marks.map((m) => (m ? markOf(m[j]) : 'n/a')).join(' | ')} |`),
    '',
    `Price's weight: ${priceLine}.`,
    '',
    `Rows (never in git): H ${hFile}; HU ${huFile}.`,
    '',
  ];
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `ranker-grade-${stamp}.md`);
  writeFileSync(file, lines.join('\n'));
  console.log(lines.join('\n'));
  return file;
}

export async function evalRanker({
  snapshotOut,
  snapshotIn,
  heldAfter = DEFAULT_HELD_AFTER,
  fitDecks = DEFAULT_FIT_DECKS,
  evalDecks = DEFAULT_EVAL_DECKS,
  nearDuplicate = DEFAULT_NEAR_DUPLICATE_JACCARD,
  final = false,
  bracketTest = false,
  countTopdeck = false,
  rebuild = false,
  bandMatched = false,
  bandTargets = false,
  bracketBuilds = false,
  also,
  checklistAgainst,
  pairGate = false,
  liveBuilds = false,
  healthFile,
  pairGateAt,
  playedBand = 'all',
  journey = false,
  swapPick,
  fixPick,
  rebuildDecks,
  collections,
  without,
  rowFile,
  easeRowFile,
  easeRidge = EASE_RIDGE_SHARE,
  easeCards = EASE_MAX_ITEMS,
  easeStaleFrom,
  easeNeutral,
  easeLinks,
  easeRowPrunedFile,
  gradeFits = false,
  gradeDataFile,
  preconSetsFile,
  gradeRowFiles,
  sampleOut,
  sampleMin,
  leaveOutFile,
  gradePick,
  again = false,
  gradePage = false,
}: {
  /**
   * Writes the graded sample's deck ids (the rebuild test's, the journey's, or the recall's, as the other flags pick)
   * into this file under MTG_DATA_DIR, beside any already there, and stops before any build: how the decks earlier runs
   * of a half read are listed for `leaveOutFile` (T131 Task 8).
   */
  sampleOut?: string;
  /** With `sampleOut` and `journey`: the commander floor that journey run sampled with (the 2026-12-10 runs: 20). */
  sampleMin?: number;
  /** With `rebuild`: a `sampleOut` file whose decks are never drawn; the sample is then a fresh draw. */
  leaveOutFile?: string;
  /** With `final` and `gradeRowFiles`: the arm per mode the development half froze, `collection=hu,allCards=hu`. */
  gradePick?: string;
  /** With `gradePick`: reads the final half a second time; the report says so. */
  again?: boolean;
  /**
   * With `bracketBuilds`, `liveBuilds`, a v5 `rowFile` and `gradeDataFile`: the owner's page of what the grade changes in
   * a Build (`eval-grade-page.ts`, T131 Task 9) in place of the bracket check.
   */
  gradePage?: boolean;
  /**
   * With `rebuild`, `liveBuilds` and `healthFile`: v5 row files (`--grade`'s H and HU) built beside today's two scorers,
   * each paired against the mode's live scorer on deck health (T131 Task 7); needs `gradeDataFile`.
   */
  gradeRowFiles?: readonly string[];
  /** The card grade's fits (T131 Task 6), in place of the ranker experiment: rows H and HU, graded on the development half. */
  gradeFits?: boolean;
  /** With `gradeFits`: the file from `cli eval:grade --data-out` (prices and the functional tags' hierarchy). */
  gradeDataFile?: string;
  /** With `gradeFits`: the file from `cli eval:precons` (which Commander sets print each card), for the precon groups. */
  preconSetsFile?: string;
  /**
   * Features (names from the v2 list, comma-separated) held at 0 in an extra exported row: their columns are left out of
   * the solve, so the other weights re-fit. Graded beside "app v2" and written as its own JSON and SQL, with a rollback.
   */
  without?: string;
  /** EASE's ridge as a share of a commander's training decks (`EASE_RIDGE_SHARE` by default), for a sweep. */
  easeRidge?: number;
  /** EASE's card cap per commander (`EASE_MAX_ITEMS` by default), for a sweep. */
  easeCards?: number;
  /**
   * A release month ('YYYY-MM'): also fits every EASE model without the cards first printed then or later, and grades the
   * v4 row on those stale models (T125 Task 7's release-slice check).
   */
  easeStaleFrom?: string;
  /** A quantile (0–1): a card outside an EASE model reads it over the deck's scores on today's list, not the mean. */
  easeNeutral?: number;
  /**
   * The v4 row's own EASE column from each card's top N links (T125 Task 9): fits and exports that row; with
   * `--journey`, the pruning `--ease-row-pruned` was fitted on.
   */
  easeLinks?: number;
  /** With `--journey` and `--ease-links`: a v4 row fitted on top-N EASE, graded beside the full `--ease-row`. */
  easeRowPrunedFile?: string;
  /** A v2 row file the rebuild test grades as its v2 arm, in place of the snapshot's learned row. */
  rowFile?: string;
  /** A v4 row file (v2 + EASE, from a run's `learned-ranker-v4-ease-*.json`): the journey test's v4 arm (`--journey`). */
  easeRowFile?: string;
  /** Graded decks for the rebuild test (`REBUILD_DECKS` by default): fewer for a quick look. */
  rebuildDecks?: number;
  /** A file from `cli eval:collections`: the rebuild test's collection pass on real collections (T122, T127). */
  collections?: string;
  /** The rebuild test (T122, T127) on this split, in place of the ranker experiment: Build's scorer per mode. */
  rebuild?: boolean;
  /**
   * The bracket check (T139) on this split: the most-decked commanders built at brackets 2 to 5, from all cards and the
   * ManaBox collection in `collections`, read by our rules and by power.
   */
  bracketBuilds?: boolean;
  bandMatched?: boolean;
  /**
   * Bracket group targets (T143): sets `scoring.corpus.bandTargets` for the run, so the set models carry their training
   * groups and Build aims at the asked bracket's (the bracket check and the rebuild test).
   */
  bandTargets?: boolean;
  /** With `bracketBuilds`: commanders built beside the top ones, by the start of their name. */
  also?: readonly string[];
  /** With `bracketBuilds`: an earlier Build checklist summary to list what got worse against (T142). */
  checklistAgainst?: string;
  /** With `rebuild`: the pair gate's arms and pick (T145) in place of the scorer arms. */
  pairGate?: boolean;
  /**
   * With `rebuild`: Build's two scorers built as the site builds (T132), in place of the scorer arms: the live pair gate,
   * the asked bracket group's targets and the power limit. Turns `scoring.corpus`'s `bandTargets` and `bandMatched` on
   * for the run, as hosted has them.
   */
  liveBuilds?: boolean;
  /**
   * With `rebuild` and `liveBuilds`: a fitted health score's row (`eval:health --fit`). Every build and each graded deck
   * are read by the deck-health checks and that score, and the report says which scorer's builds work better (T132).
   */
  healthFile?: string;
  /** With `bracketBuilds`: build with the band gate at this threshold, own pairs gated (T145). */
  pairGateAt?: number;
  /**
   * With `bracketBuilds`: where the checklist's "almost never played" reads a card's rate, every bracket ('all', as
   * T142) or the asked bracket's band and above ('asked', T145). Its own switch: `pairGateAt` never moves it.
   */
  playedBand?: 'all' | 'asked';
  /** The journey test (T125 Task 7b) on this split: EASE in Swap and Fix, with the v4 row from `easeRowFile`. */
  journey?: boolean;
  /** The swap arm the development half chose, for the final half's verdict. */
  swapPick?: string;
  /** The Fix arm the development half chose, for the final half's verdict. */
  fixPick?: string;
  nearDuplicate?: number;
  final?: boolean;
  bracketTest?: boolean;
  /** Count TopDeck's decks in the base even where the snapshot's settings leave them out (T116's setup C). */
  countTopdeck?: boolean;
  snapshotOut?: string;
  snapshotIn?: string;
  heldAfter?: string;
  fitDecks?: number;
  evalDecks?: number;
}): Promise<void> {
  if (snapshotOut) {
    // The snapshot holds third-party decklists: it lives under MTG_DATA_DIR, never in the repo.
    const inside = path
      .resolve(snapshotOut)
      .toLowerCase()
      .startsWith(path.resolve(DATA_DIR).toLowerCase() + path.sep);
    if (!inside) throw new Error(`--snapshot must write under MTG_DATA_DIR (${DATA_DIR}): it holds third-party decklists.`);
    return takeSnapshot(snapshotOut);
  }
  if (!snapshotIn) throw new Error('eval:ranker takes --snapshot <file> (read the database) or --from <file> (run on a snapshot).');
  if (!/^\d{4}-\d{2}$/.test(heldAfter)) throw new Error('--held-after takes YYYY-MM.');
  if (liveBuilds && !(rebuild || bracketBuilds)) throw new Error('eval:ranker --live goes with --rebuild or --bracket-builds.');
  if (liveBuilds && pairGate) throw new Error('eval:ranker --live and --pair-gate are different arms; pick one.');
  if (liveBuilds && bracketBuilds && pairGateAt !== undefined)
    throw new Error('eval:ranker --bracket-builds --live builds with the live gate; leave out --pair-gate-at.');
  if (healthFile && !liveBuilds) throw new Error('eval:ranker --health goes with --rebuild --live.');
  if (gradeRowFiles && !healthFile) throw new Error('eval:ranker --grade-rows goes with --rebuild --live --health.');
  if (gradeFits && (!gradeDataFile || !preconSetsFile)) throw new Error('eval:ranker --grade needs --grade-data and --precon-sets.');
  if (gradeFits && (final || rebuild || journey || bracketBuilds || bracketTest))
    throw new Error('eval:ranker --grade fits and grades on the development half alone (the final half is read once, in Task 8).');
  if (gradePick && !(final && gradeRowFiles)) throw new Error('eval:ranker --grade-pick goes with --final and --grade-rows.');
  if (final && gradeRowFiles && !(gradePick && leaveOutFile))
    throw new Error(
      'eval:ranker --final --grade-rows needs --grade-pick (the arms the development half froze) and --leave-out (the decks earlier runs of the final half read).',
    );
  if (again && !gradePick) throw new Error('eval:ranker --again goes with --final --grade-pick.');
  if (gradePage && !(bracketBuilds && liveBuilds && rowFile && gradeDataFile && !final))
    throw new Error('eval:grade --page builds on the development half with a v5 --row and --grade-data.');
  if (leaveOutFile && !rebuild) throw new Error('eval:ranker --leave-out goes with --rebuild.');
  if (sampleMin !== undefined && !(sampleOut && journey)) throw new Error('eval:ranker --sample-min goes with --sample-out --journey.');
  const pinned = without === undefined ? [] : parsePinned(without, LEARNED_ADD_FEATURES_V2);
  const pinnedArm = pinnedArmName(LEARNED_ADD_FEATURES_V2, pinned);
  const clock = startClock();
  const started = Date.now();
  const snapshot = clock.time('load', () => readSnapshot(snapshotIn));
  const { data, brackets, content } = snapshot;
  // Today's arm is the hand-weighted blend (app_config.scoring without the learned row): the exported weights are
  // calibrated onto its totals, as every learned row has been, so their scale stays the one the owned boost, the buy
  // list's margin and the build's floors were set on.
  const scoring = parseScoringConfig(snapshot.scoring);
  if (bandTargets || liveBuilds) scoring.corpus.bandTargets = true;
  if (liveBuilds) scoring.corpus.bandMatched = true;
  const config: CorpusConfig = { ...snapshot.config, countTopdeckDecks: countTopdeck || snapshot.config.countTopdeckDecks };
  const settings: Settings = {
    pairs: parsePairSettings(snapshot.pairs),
    // EDHREC off in every arm: its pages postdate most held-out decks and include them.
    corpus: { ...config, edhrecPriorCap: 0 },
    config,
    scoring,
    eval: parseEvalConfig(snapshot.scoring.eval),
    pairPoolDepth: snapshot.pairPoolDepth,
    sections: new Set(),
  };
  const e = settings.eval;

  const runModels = MODELS;
  const { fit, base, graded, heldOutCount, deckCount, baseBySource } = splitDecks(
    data,
    config,
    heldAfter,
    final,
    fitDecks,
    // The rebuild, journey and bracket tests draw their own sample from every held-out deck of the half.
    rebuild || journey || bracketBuilds ? Number.POSITIVE_INFINITY : evalDecks,
    e.seed,
    bracketTest,
  );
  // The precon commanders, read before the full deck list is let go: the grade's HU fit learns from their upgrades.
  const precons = gradeFits && preconSetsFile ? findPrecons(data.decks, loadPreconSets(preconSetsFile), data) : [];
  // TopDeck's decks whatever the config counts, split as `splitDecks` splits: the base side fills every rate's cedh group
  // (T139); the bracket check also reads cEDH rates from it and recovery at 5 from the held-out side.
  const topdeck = topdeckSplit(data, heldAfter);
  if (sampleOut) {
    const baseDecks = groupBy(base, (d) => d.key);
    const count = (key: string) => baseDecks.get(key)?.length ?? 0;
    // The rebuild and journey tests drew from every held-out deck of the half (`graded` here); the recall from `graded`.
    const drawn = rebuild
      ? rebuildSample(graded, count, e.seed, rebuildDecks ?? REBUILD_DECKS)
      : journey
        ? journeySample(graded, count, e.seed, rebuildDecks, sampleMin)
        : { eligible: graded, graded };
    writeSampleIds(
      sampleOut,
      {
        test: rebuild ? 'rebuild' : journey ? 'journey' : 'recall',
        snapshot: snapshot.takenAt,
        half: final ? 'final' : 'development',
        eligible: rebuild || journey ? drawn.eligible.length : heldOutCount,
        graded: drawn.graded.length,
      },
      drawn.graded,
    );
    return;
  }
  // Memory: the run never reads the full deck list again (the base holds its own filtered copies), nor EDHREC's pages
  // (off in every arm) or, outside the build tests, the mana fields. Dropping them frees about a gigabyte of heap.
  data.decks = [];
  data.pages = new Map();
  const builds = rebuild || journey || bracketBuilds;
  if (!builds) data.mana = new Map();
  // Builds read the mana each card makes (Build's mana base, T144), as do the repair check and the Build checklist's
  // colour rows; a snapshot taken without it reads it from the local database, whose card ids a local snapshot shares.
  if (builds && data.mana.size === 0) {
    if (snapshot.remote) throw new Error('eval:ranker: this hosted snapshot has no mana fields, which builds need. Take a new one.');
    const sql = connect();
    try {
      for (const [id, fields] of await loadManaFields(sql)) data.mana.set(id, fields);
    } finally {
      await sql.end();
    }
    console.log(`eval:ranker: the snapshot had no mana fields; read ${data.mana.size} cards' from the local database.`);
  }
  // Builds read which lands enter tapped (T144), from the snapshot's Tagger tags as the app's serving reads them.
  if (builds) {
    data.landEntry ??= landEntryOf(data, content.cardTags, content.tagIds);
    console.log(`eval:ranker: ${data.landEntry.tapped.size} lands always enter tapped, ${data.landEntry.mayTap.size} may.`);
  }
  console.log(
    `eval:ranker: snapshot ${snapshot.takenAt} (${snapshot.remote ? 'remote' : 'local'}), ${deckCount} decks: ${base.length} base (${baseBySource}), ${fit.length} fit, ` +
      `${heldOutCount} held out after ${heldAfter} in the ${final ? 'final' : 'development'} half (${graded.length} graded).`,
  );
  if (journey) {
    if (!easeRowFile) throw new Error('eval:ranker --journey needs --ease-row (the v4 row).');
    if (!easeRowPrunedFile !== !easeLinks) throw new Error('eval:ranker --journey: --ease-row-pruned and --ease-links go together.');
    const v2 = withLearned(snapshot.scoring, snapshot.learnedRanker);
    const v4 = withLearned(snapshot.scoring, JSON.parse(readFileSync(easeRowFile, 'utf8')));
    if (!v2?.learned || !v4?.learned) throw new Error('eval:ranker --journey: the snapshot or --ease-row has no learned row.');
    const v4Pruned = easeRowPrunedFile ? withLearned(snapshot.scoring, JSON.parse(readFileSync(easeRowPrunedFile, 'utf8'))) : null;
    if (easeRowPrunedFile && !v4Pruned?.learned) throw new Error('eval:ranker --journey: --ease-row-pruned has no learned row.');
    const sql = connect();
    try {
      const file = await runJourney({
        data,
        brackets,
        base,
        topdeckBase: topdeck.base,
        heldOut: graded,
        settings,
        blendScoring: { ...scoring, learned: null },
        v2Scoring: parseScoringConfig(v2),
        v4Scoring: parseScoringConfig(v4),
        pruned: v4Pruned && easeLinks ? { links: easeLinks, scoring: parseScoringConfig(v4Pruned) } : null,
        easeNeutral: easeNeutral ?? JOURNEY_EASE_NEUTRAL_QUANTILE,
        sql,
        nearDuplicate,
        final,
        ...(rebuildDecks ? { decks: rebuildDecks } : {}),
        swapPick: swapPick ?? null,
        fixPick: fixPick ?? null,
        describe:
          `Run ${new Date().toISOString()} on the ${snapshot.remote ? 'hosted' : 'local'} snapshot of ${snapshot.takenAt}: decks updated after ${heldAfter} held out; ` +
          `every rate, pair and EASE model from ${base.length} base decks (${baseBySource}; TopDeck ${config.countTopdeckDecks ? 'counted' : 'not counted'}), ` +
          `the ${fit.length} fit decks left out. v2 is the snapshot's learned row (${parseScoringConfig(v2).learned?.fittedOn ?? 'no fit note'}); ` +
          `v4 is ${path.basename(easeRowFile)}. Swap pools from ${DATABASE_URL.replace(/\/\/[^@]*@/, '//')}.`,
      });
      console.log(`eval:ranker --journey: report in ${file} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
    } finally {
      await sql.end();
    }
    return;
  }
  if (gradePage && rowFile && gradeDataFile) {
    const todayRow = withLearned(snapshot.scoring, snapshot.learnedRanker);
    const gradeRow = withLearned(snapshot.scoring, JSON.parse(readFileSync(rowFile, 'utf8')));
    if (!todayRow?.learned) throw new Error("eval:grade --page: the snapshot has no learned row for today's all-cards Build.");
    if (!gradeRow || parseScoringConfig(gradeRow).learned?.version !== 5)
      throw new Error(`eval:grade --page: ${rowFile} is not a version 5 learned row.`);
    // Both as hosted builds (`--live`): band-matched, group targets, the live gate; today's scorer per mode, or the grade.
    const live = (row: Record<string, unknown>, scorer: ScoringConfig['build']['scorer']) => {
      const s = parseScoringConfig(row);
      s.corpus.bandMatched = true;
      s.corpus.bandTargets = true;
      s.build = { ...s.build, scorer, ...pairGateKeys(LIVE_GATE) };
      return s;
    };
    const world = clock.time('world', () =>
      buildWorld(data, content, brackets, base, topdeck.base, settings, nearDuplicate, {
        lambdaShare: easeRidge,
        minSupport: EASE_MIN_SUPPORT,
        maxItems: easeCards,
      }),
    );
    const jobs = gradeWorld(world, data, content, gradeDataFile);
    const gradeData = loadGradeData(gradeDataFile);
    const file = await runGradePage({
      data,
      brackets,
      base,
      topdeckBase: topdeck.base,
      settings,
      todayScoring: live(todayRow, { ...LIVE_SCORERS }),
      gradeScoring: live(gradeRow, { collection: 'learned', allCards: 'learned' }),
      gradeInputs: (key, commanderIds) => gradeInputsFor(world, key, commanderIds),
      cardTags: content.cardTags,
      tagIds: content.tagIds,
      keywords: content.keywords,
      cardJobs: jobs.cardJobs,
      labels: gradeData.labels,
      prices: gradeData.prices,
      month: graded.reduce((latest, d) => (d.month > latest ? d.month : latest), ''),
      describe:
        `Built ${new Date().toISOString().slice(0, 10)} on the ${snapshot.remote ? 'hosted' : 'local'} snapshot of ${snapshot.takenAt.slice(0, 10)}, ` +
        `every rate and pair from ${base.length.toLocaleString('en-US')} base decks. Today's Build reads the live v2 row; the grade's reads ${path.basename(rowFile)}.`,
    });
    console.log(`eval:grade --page: ${file} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
    return;
  }
  if (bracketBuilds) {
    if (!collections) throw new Error('eval:ranker --bracket-builds needs --collections (a file from eval:collections --manabox).');
    const loaded = loadCollections(collections).collections;
    const manabox = loaded.find((c) => c.name === 'manabox');
    if (!manabox) throw new Error(`eval:ranker --bracket-builds: ${collections} has no ManaBox collection.`);
    // The Build checklist also builds the top sets from the smallest and the largest other collection (T142), named by
    // size only: they are players' collections, read for aggregates.
    const others = loaded.filter((c) => c !== manabox).sort((a, b) => a.cardIds.length - b.cardIds.length);
    const binders = [...new Set([others[0], others.at(-1)])].flatMap((c, i) =>
      c
        ? [{ label: `${i === 0 ? 'small' : 'large'} binder (${c.cardIds.length.toLocaleString('en-US')} cards)`, ids: new Set(c.cardIds) }]
        : [],
    );
    const candidateRow: unknown = rowFile ? JSON.parse(readFileSync(rowFile, 'utf8')) : null;
    const learned = withLearned(snapshot.scoring, candidateRow ?? snapshot.learnedRanker);
    if (!learned?.learned) throw new Error('eval:ranker --bracket-builds: no learned row (the snapshot has none and no --row).');
    const buildScoring = parseScoringConfig(learned);
    if (bandMatched || liveBuilds) buildScoring.corpus.bandMatched = true;
    if (bandTargets || liveBuilds) buildScoring.corpus.bandTargets = true;
    // The checklist's bar is the snapshot's own gate, read before `--pair-gate-at` or `--live` moves Build's (T145).
    const playedMin = buildScoring.build.pairGatePlayedMin ?? 0;
    // `--live`: Build's scorer per mode and pair gate as hosted has them, whatever the snapshot's settings say.
    if (liveBuilds) buildScoring.build = { ...buildScoring.build, scorer: { ...LIVE_SCORERS }, ...pairGateKeys(LIVE_GATE) };
    if (pairGateAt !== undefined) buildScoring.build = { ...buildScoring.build, ...pairGateKeys({ bandMin: pairGateAt }) };
    // A grade row (v5, T131) builds both modes, as the rebuild test's grade arms do, from the inputs it was fitted on.
    let gradeInputs: ((key: string, commanderIds: readonly number[]) => GradeInputsOf) | undefined;
    if (buildScoring.learned?.version === 5) {
      if (!gradeDataFile) throw new Error('eval:ranker --bracket-builds --row: a v5 row needs --grade-data, the file it was fitted with.');
      buildScoring.build = { ...buildScoring.build, scorer: { collection: 'learned', allCards: 'learned' } };
      const world = clock.time('world', () =>
        buildWorld(data, content, brackets, base, topdeck.base, settings, nearDuplicate, {
          lambdaShare: easeRidge,
          minSupport: EASE_MIN_SUPPORT,
          maxItems: easeCards,
        }),
      );
      gradeWorld(world, data, content, gradeDataFile);
      const byKey = new Map<string, GradeInputsOf>();
      gradeInputs = (key, commanderIds) => {
        let inputs = byKey.get(key);
        if (!inputs) byKey.set(key, (inputs = gradeInputsFor(world, key, commanderIds)));
        return inputs;
      };
    }
    const file = runBracketBuilds({
      data,
      brackets,
      base,
      heldOut: graded,
      topdeckBase: topdeck.base,
      topdeckHeldOut: topdeck.heldOut,
      settings,
      scoring: buildScoring,
      cardTags: content.cardTags,
      tagIds: content.tagIds,
      collection: new Set(manabox.cardIds),
      binders,
      keywords: content.keywords,
      ...(also ? { also } : {}),
      ...(checklistAgainst ? { checklistAgainst } : {}),
      playedMin,
      playedBand,
      ...(gradeInputs ? { gradeInputs } : {}),
      describe:
        `Run ${new Date().toISOString()} on the ${snapshot.remote ? 'hosted' : 'local'} snapshot of ${snapshot.takenAt}: decks updated after ${heldAfter} held out; ` +
        `every rate, pair and cut point from ${base.length} base decks (${baseBySource}; TopDeck ${config.countTopdeckDecks ? 'counted' : 'not counted'} in the rates). ` +
        `Band-matched blend and Build ceiling: ${bandMatched ? 'on' : 'off'}. Bracket group targets: ${bandTargets ? 'on' : 'off'}. Learned row: ${rowFile ? `the row from ${rowFile}` : "the snapshot's"} (${buildScoring.learned?.fittedOn ?? 'no fit note'}). ` +
        (gradeInputs
          ? `It is a card grade row (v5): the learned scorer builds both modes, each card's grade inputs from ${path.basename(gradeDataFile ?? '')} over the base decks. `
          : '') +
        (liveBuilds
          ? `Built as hosted builds (\`--live\`): ${gradeInputs ? 'the grade row in both modes' : 'the blend from a collection and the learned row from all cards'}, the band gate at ${LIVE_PAIR_GATE_MIN}, own pairs gated, band-matched and group targets on. `
          : `Pair gate: ${pairGateAt === undefined ? "the snapshot's" : `the band gate at ${pairGateAt}, own pairs gated`}. `) +
        `"Almost never played" reads ${playedBand === 'asked' ? "the asked bracket's band and above" : 'every bracket'}. EDHREC off.`,
    });
    console.log(`eval:ranker --bracket-builds: report in ${file} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
    return;
  }
  if (rebuild) {
    const candidateRow: unknown = rowFile ? JSON.parse(readFileSync(rowFile, 'utf8')) : null;
    if (candidateRow && parseLearnedRanker(candidateRow)?.version !== 2)
      throw new Error(`eval:ranker --row: ${rowFile} is not a version 2 learned row.`);
    const learned = withLearned(snapshot.scoring, candidateRow ?? snapshot.learnedRanker);
    if (!learned?.learned) throw new Error('eval:ranker --rebuild: the snapshot has no learned_ranker row for the v2 arm.');
    const learnedScoring = parseScoringConfig(learned);
    if (bandTargets || liveBuilds) learnedScoring.corpus.bandTargets = true;
    if (liveBuilds) learnedScoring.corpus.bandMatched = true;
    // The grade rows (T131): the world the fit read their inputs from, over the same base; its training serves the builds.
    let grade: RebuildGradeInput | null = null;
    let gradeTraining: Training | undefined;
    let gradePicks: ReturnType<typeof parseGradePicks> | undefined;
    /** Each grade row's file, by the row's id: on the final half only the picked rows build. */
    const gradeFileOf = new Map<string, string>();
    if (gradeRowFiles) {
      if (!gradeDataFile) throw new Error('eval:ranker --grade-rows needs --grade-data, the file the rows were fitted with.');
      const world = clock.time('world', () =>
        buildWorld(data, content, brackets, base, topdeck.base, settings, nearDuplicate, {
          lambdaShare: easeRidge,
          minSupport: EASE_MIN_SUPPORT,
          maxItems: easeCards,
        }),
      );
      gradeWorld(world, data, content, gradeDataFile);
      gradeTraining = world.training;
      const rows = gradeRowFiles.map((file, i) => gradeRowOf(file, snapshot.scoring, i));
      for (const [i, row] of rows.entries()) gradeFileOf.set(row.id, gradeRowFiles[i]!);
      gradePicks = gradePick
        ? parseGradePicks(
            gradePick,
            rows.map((row) => row.id),
          )
        : undefined;
      const picked = gradePicks ? new Set(Object.values(gradePicks)) : null;
      grade = {
        // On the final half only the frozen arms build.
        rows: picked ? rows.filter((row) => picked.has(row.id)) : rows,
        inputsFor: (commanderIds, key) => gradeInputsFor(world, key, commanderIds),
      };
    }
    const leaveOut = leaveOutFile ? { ids: loadSampleIds(leaveOutFile), file: leaveOutFile } : null;
    const readBefore = gradePicks ? claimFinalRead(`grade:${snapshot.takenAt}:${heldAfter}`, `--grade-pick ${gradePick}`, again) : null;
    const file = runRebuild({
      data,
      brackets,
      base,
      topdeckBase: topdeck.base,
      heldOut: graded,
      settings,
      learnedScoring,
      cardTags: content.cardTags,
      tagIds: content.tagIds,
      keywords: content.keywords,
      ...(rebuildDecks ? { decks: rebuildDecks } : {}),
      ...(collections ? { collections: loadCollections(collections) } : {}),
      final,
      pairGate,
      live: liveBuilds,
      ...(grade ? { grade } : {}),
      ...(gradeTraining ? { training: gradeTraining } : {}),
      ...(leaveOut ? { leaveOut } : {}),
      ...(gradePicks ? { gradePicks } : {}),
      ...(readBefore ? { readBefore } : {}),
      ...(healthFile
        ? {
            health: {
              row: loadHealthScore(healthFile),
              rowName: path.basename(healthFile),
              trust: finalResultOf(healthFile),
              text: content.text,
            },
          }
        : {}),
      describe:
        `Run ${new Date().toISOString()} on the ${snapshot.remote ? 'hosted' : 'local'} snapshot of ${snapshot.takenAt}: decks updated after ${heldAfter} held out; ` +
        `every rate, pair and donor deck from ${base.length} base decks (${baseBySource}; TopDeck ${config.countTopdeckDecks ? 'counted' : 'not counted'}), ` +
        `the ${fit.length} fit decks left out. Bracket group targets: ${bandTargets || liveBuilds ? 'on' : 'off'}. v2 is ${rowFile ? `the row from ${rowFile}` : "the snapshot's learned row"} (${learnedScoring.learned?.fittedOn ?? 'no fit note'}).` +
        (grade
          ? ` Grade rows: ${grade.rows.map((row) => `${row.label} from ${path.basename(gradeFileOf.get(row.id) ?? '')}`).join(', ')}; their inputs from ${path.basename(gradeDataFile ?? '')} over the same base decks.`
          : ''),
    });
    console.log(`eval:ranker --rebuild: report in ${file} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
    return;
  }
  if (gradeFits && gradeDataFile) {
    const world = clock.time('world', () =>
      buildWorld(data, content, brackets, base, topdeck.base, settings, nearDuplicate, {
        lambdaShare: easeRidge,
        minSupport: EASE_MIN_SUPPORT,
        maxItems: easeCards,
      }),
    );
    // As the live v2 row was fitted: the play-rate columns read the asked bracket's group (T139).
    const jobs = gradeWorld(world, data, content, gradeDataFile);
    const file = await gradeRun({
      snapshot,
      world,
      fit,
      graded,
      base,
      precons,
      heldAfter,
      countsTopdeck: config.countTopdeckDecks,
      describe:
        `Run ${new Date().toISOString()} on the ${snapshot.remote ? 'hosted' : 'local'} snapshot of ${snapshot.takenAt}: decks updated after ${heldAfter} held out, ` +
        `development half (${graded.length.toLocaleString('en-US')} graded of ${heldOutCount.toLocaleString('en-US')}); every rate, pair, tag profile and job median ` +
        `from ${base.length.toLocaleString('en-US')} base decks (${baseBySource}; TopDeck ${config.countTopdeckDecks ? 'counted' : 'not counted'}). ` +
        `${jobs.isJob.size.toLocaleString('en-US')} jobs; prices and the tag hierarchy from ${path.basename(gradeDataFile)}; precons from ${path.basename(preconSetsFile ?? '')}. ` +
        `EDHREC off. Seed ${e.seed}.`,
    });
    console.log(`eval:ranker --grade: report in ${file} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
    return;
  }
  // A checkpoint per run setting: the snapshot, the split, the guard, the features and the models.
  const easeOptions: EaseOptions = { lambdaShare: easeRidge, minSupport: EASE_MIN_SUPPORT, maxItems: easeCards };
  const signature = JSON.stringify({
    takenAt: snapshot.takenAt,
    heldAfter,
    fitDecks,
    evalDecks,
    nearDuplicate,
    final,
    bracketTest,
    countsTopdeck: config.countTopdeckDecks,
    // The release cutoff (T120): a change to it changes which cards each deck could have run.
    previewMonths: PREVIEW_MONTHS,
    features: FEATURES,
    models: runModels,
    ease: [
      'packed-identity-copies',
      easeRidge,
      EASE_MIN_SUPPORT,
      easeCards,
      EASE_MIN_DECKS,
      EASE_PRUNED_LINKS,
      easeStaleFrom ?? null,
      easeNeutral ?? null,
      easeLinks ?? null,
    ],
    appFeatures: LEARNED_ADD_FEATURES_V4,
    without: pinned,
    // The v2 inputs: band counts from the tally's own rule and each deck's asked bracket (T114).
    ...(bandMatched ? { bandMatched } : {}),
    counting: 'bands-v2-ease-fit-counts',
  });
  const checkpointFile = path.join(
    DATA_DIR,
    'eval-cache',
    `ranker-${createHash('sha1').update(signature).digest('hex').slice(0, 12)}.ckpt`,
  );
  let checkpoint: Checkpoint | null = null;
  if (checkpointFile && existsSync(checkpointFile)) {
    const saved = v8.deserialize(readFileSync(checkpointFile)) as Checkpoint;
    if (saved.signature === signature) {
      checkpoint = saved;
      console.log(`eval:ranker: resuming from ${checkpointFile}: models fitted, ${saved.doneKeys.size} commanders graded.`);
    }
  }
  const world = clock.time('world', () => buildWorld(data, content, brackets, base, topdeck.base, settings, nearDuplicate, easeOptions));
  const pool = new EasePool();
  if (bandMatched) world.spec.params.bandMatched = true;
  const staleKeep = easeStaleFrom
    ? (id: number) => {
        const release = data.facts.get(id)?.releaseMonth;
        return !release || monthIndex(release) < monthIndex(easeStaleFrom);
      }
    : null;
  const fitOptions = { ...easeOptions, minDecks: EASE_MIN_DECKS };
  world.ease = {
    reads: newEaseCoverage(),
    staleReads: newEaseCoverage(),
    workerCount: pool.size,
    fresh: evalEaseModels(pool, world.trainingDecks, fitOptions),
    stale: staleKeep ? evalEaseModels(pool, world.trainingDecks, fitOptions, staleKeep) : null,
    staleKeep,
    neutral: easeNeutral ?? null,
    links: easeLinks ?? null,
    counted: new WeakSet(),
    models: 0,
    items: 0,
    colourModels: 0,
  };
  // The live row (the snapshot's app_config.learned_ranker) on today's list: what the app ranks with now.
  const liveRanker = parseLearnedRanker(snapshot.learnedRanker);
  const live = liveRanker?.version === 2 && liveRanker.features.length === APP_DIMS ? liveRanker : null;
  const timeAsync = async <T>(part: string, work: () => Promise<T>): Promise<T> => {
    const from = performance.now();
    try {
      return await work();
    } finally {
      clock.ms[part] = (clock.ms[part] ?? 0) + performance.now() - from;
    }
  };
  let fitGraded = checkpoint?.fitGraded ?? 0;
  let models: FittedModel[] = checkpoint?.models ?? [];
  let appRanker: LearnedRanker | null = checkpoint?.appRanker ?? null;
  let pinnedRanker: LearnedRanker | null = checkpoint?.pinnedRanker ?? null;
  let easeRanker: LearnedRanker | null = checkpoint?.easeRanker ?? null;
  const fitReads = checkpoint?.fitReads ?? world.ease.reads;
  if (!checkpoint) {
    // Fit set: candidates and features, kept for fitting, then let go.
    const fitGroups: RankGroup[] = [];
    const appGroups: AppGroup[] = [];
    fitGraded = await timeAsync('fit features', () =>
      forEachCase(world, fit, (c, ctx) => {
        const hidden = new Set(c.hidden);
        const positives = c.candidates.flatMap((id, row) => (hidden.has(id) ? [row] : []));
        if (positives.length > 0) fitGroups.push({ features: c.features, rows: c.candidates.length, positives });
        const appPositives = c.app.ids.flatMap((id, row) => (hidden.has(id) ? [row] : []));
        if (appPositives.length > 0)
          appGroups.push({
            features: c.app.features,
            rows: c.app.ids.length,
            positives: appPositives,
            totals: c.app.todayTotals,
          });
      }),
    );
    appRanker = clock.time('fitting', () =>
      exportedRanker(appGroups, world.appDims, snapshot.takenAt, heldAfter, world.spec.params, config.countTopdeckDecks),
    );
    if (pinned.length > 0)
      pinnedRanker = clock.time('fitting', () =>
        exportedRanker(
          appGroups,
          world.appDims,
          snapshot.takenAt,
          heldAfter,
          world.spec.params,
          config.countTopdeckDecks,
          null,
          ` (without ${pinnedNames(LEARNED_ADD_FEATURES_V2, pinned)})`,
          pinned,
        ),
      );
    if (world.appVersion === 4)
      easeRanker = clock.time('fitting', () =>
        exportedRanker(
          appGroups,
          world.appDims,
          snapshot.takenAt,
          heldAfter,
          world.spec.params,
          config.countTopdeckDecks,
          {
            ease: {
              ridgeShare: easeRidge,
              maxItems: easeCards,
              minSupport: EASE_MIN_SUPPORT,
              minDecks: EASE_MIN_DECKS,
              ...(easeLinks !== undefined ? { links: easeLinks } : {}),
              ...(easeNeutral !== undefined ? { neutralQuantile: easeNeutral } : {}),
            },
          },
          easeLinks ? ` (EASE top ${easeLinks} links)` : '',
        ),
      );
    appGroups.length = 0;
    console.log(`eval:ranker: ${fitGraded} fit decks, ${fitGroups.reduce((s, g) => s + g.rows, 0)} candidate rows.`);
    models = clock.time('fitting', () =>
      runModels.map((m) => {
        const columns = columnsOf(m.families);
        return { ...m, columns, fit: fitConditionalLogit(fitGroups, DIMS, LOGIT_OPTIONS, columns) };
      }),
    );
    fitGroups.length = 0;
  }

  // Held-out decks: every arm on the same decks and hidden cards. Today ranks its own list; the learned arms rank the
  // wider candidate set, except the one that re-ranks today's list alone.
  const reads = (world.ease.reads = checkpoint?.reads ?? newEaseCoverage());
  const staleReads = (world.ease.staleReads = checkpoint?.staleReads ?? newEaseCoverage());
  const grader: Grader = checkpoint?.grader ?? {
    arms: new Map(),
    buckets: new Map(),
    thin: new Set(),
    coverage: { candidates: [], today: [] },
  };
  const doneKeys = checkpoint?.doneKeys ?? new Set<string>();
  let gradedBefore = checkpoint?.evalGraded ?? 0;
  const bracketGrades: BracketGrades = checkpoint?.bracketGrades ?? { cells: new Map(), overlap: new Map() };
  if (!appRanker) throw new Error('eval:ranker: no exported ranker was fitted.');
  const ranker: LearnedRanker = appRanker;
  const save = () => {
    if (checkpointFile)
      saveCheckpoint(checkpointFile, {
        reads,
        staleReads,
        fitReads,
        signature,
        fitGraded,
        models,
        appRanker: ranker,
        pinnedRanker,
        easeRanker,
        doneKeys,
        evalGraded: gradedBefore,
        grader,
        bracketGrades,
      });
  };
  save();
  const popIndex = IX['commander rate (logit)'];
  const gradedNow = await timeAsync('grading', () =>
    forEachCase(
      world,
      graded,
      (c, ctx) => {
        const rows = c.candidates.length;
        const at = (row: number, i: number) => c.features[row * DIMS + i] ?? 0;
        const rankings = new Map<string, readonly number[]>([
          [TODAY, c.today],
          [TODAY_ALL, c.todayAll],
        ]);
        for (const m of models) {
          const scores = linearScores(c.features, rows, DIMS, m.fit);
          rankings.set(
            m.name,
            rankBy(
              c.candidates,
              (row) => scores[row] ?? 0,
              (row) => at(row, popIndex),
            ),
          );
        }
        const todays = new Set(c.today);
        rankings.set(
          TODAYS_LIST_ARM,
          (rankings.get(MODELS[0]!.name) ?? []).filter((id) => todays.has(id)),
        );
        FEATURES.forEach((f, i) =>
          CONSTANT_IN_DECK.has(f.name)
            ? undefined
            : rankings.set(
                `alone: ${f.name}`,
                rankBy(
                  c.candidates,
                  (row) => at(row, i),
                  (row) => at(row, popIndex),
                ),
              ),
        );
        const appScores = c.app.ids.map((_, row) =>
          learnedLinearScore(Float64Array.from(c.app.features.subarray(row * world.appDims, row * world.appDims + APP_DIMS)), ranker),
        );
        rankings.set(
          APP_ARM,
          c.app.ids
            .map((id, row) => ({ id, s: appScores[row] ?? 0 }))
            .sort((a, b) => b.s - a.s || a.id - b.id)
            .map((x) => x.id),
        );
        if (live) {
          const scores = c.app.ids.map((_, row) => learnedLinearScore(learnedAddFeatures(c.app.inputs[row]!, live), live));
          rankings.set(
            LIVE_ARM,
            c.app.ids
              .map((id, row) => ({ id, s: scores[row] ?? 0 }))
              .sort((a, b) => b.s - a.s || a.id - b.id)
              .map((x) => x.id),
          );
        }
        if (pinnedRanker) {
          const pins = pinnedRanker;
          const scores = c.app.ids.map((_, row) =>
            learnedLinearScore(Float64Array.from(c.app.features.subarray(row * world.appDims, row * world.appDims + APP_DIMS)), pins),
          );
          rankings.set(
            pinnedArm,
            c.app.ids
              .map((id, row) => ({ id, s: scores[row] ?? 0 }))
              .sort((a, b) => b.s - a.s || a.id - b.id)
              .map((x) => x.id),
          );
        }
        if (easeRanker) {
          const withEase = easeRanker;
          const dims = LEARNED_ADD_FEATURES_V4.length;
          const scores = c.app.ids.map((_, row) =>
            learnedLinearScore(Float64Array.from(c.app.features.subarray(row * world.appDims, row * world.appDims + dims)), withEase),
          );
          rankings.set(
            EASE_ROW_ARM,
            c.app.ids
              .map((id, row) => ({ id, s: scores[row] ?? 0 }))
              .sort((a, b) => b.s - a.s || a.id - b.id)
              .map((x) => x.id),
          );
          const stale = c.app.staleEase;
          if (stale) {
            // The same row and features, the EASE columns read from the models that missed the newest set.
            const staleScores = c.app.ids.map((_, row) => {
              const x = Float64Array.from(c.app.features.subarray(row * world.appDims, row * world.appDims + dims));
              x[EASE_OWN_COLUMN] = stale[row]!.own;
              x[EASE_COLOUR_COLUMN] = stale[row]!.colour;
              return learnedLinearScore(x, withEase);
            });
            rankings.set(
              EASE_STALE_ARM,
              c.app.ids
                .map((id, row) => ({ id, s: staleScores[row] ?? 0 }))
                .sort((a, b) => b.s - a.s || a.id - b.id)
                .map((x) => x.id),
            );
          }
        }
        const metrics = grade(grader, world, c, ctx, rankings);
        if (bracketTest && c.declared !== null) {
          const band = bandOf(c.declared);
          recordCell(bracketGrades, `${TODAY}|${band}|-`, deckRecall(world, c, c.today));
          // A model's ranking of the wider candidates, or the exported weights' of today's list, at the bracket asked.
          const rankAsked = (name: string, asked: number): number[] | null => {
            if (name === APP_ARM) {
              const asking = new Float32Array(c.app.features.length);
              writeAppFeatures(world, c.app.inputs, asking, asked);
              const scores = c.app.ids.map((_, row) =>
                learnedLinearScore(Float64Array.from(asking.subarray(row * world.appDims, row * world.appDims + APP_DIMS)), ranker),
              );
              return c.app.ids
                .map((id, row) => ({ id, s: scores[row] ?? 0 }))
                .sort((a, b) => b.s - a.s || a.id - b.id)
                .map((x) => x.id);
            }
            const m = models.find((x) => x.name === name);
            if (!m) return null;
            const asking = c.features.slice();
            writeBracketColumns(world, c.inputs, asking, asked);
            const scores = linearScores(asking, rows, DIMS, m.fit);
            return rankBy(
              c.candidates,
              (row) => scores[row] ?? 0,
              (row) => at(row, popIndex),
            );
          };
          for (const name of BRACKET_ARMS) {
            const tops = new Map<number, Set<number>>();
            for (const asked of ASKED_BRACKETS) {
              const ranked = rankAsked(name, asked);
              if (!ranked) continue;
              recordCell(bracketGrades, `${name}|${band}|${asked}`, deckRecall(world, c, ranked));
              tops.set(asked, new Set(ranked.slice(0, e.recallAt)));
            }
            const low = tops.get(ASKED_BRACKETS[0]) ?? new Set<number>();
            const high = tops.get(ASKED_BRACKETS[ASKED_BRACKETS.length - 1]!) ?? new Set<number>();
            const both = [...low].filter((id) => high.has(id)).length;
            const overlap = bracketGrades.overlap.get(name) ?? [];
            overlap.push(both / Math.max(1, low.size + high.size - both));
            bracketGrades.overlap.set(name, overlap);
          }
        }
      },
      {
        skip: doneKeys,
        askDeclared: bracketTest,
        afterKey: (key, here) => {
          doneKeys.add(key);
          gradedBefore += here;
          if (doneKeys.size % CHECKPOINT_EVERY_KEYS === 0) save();
        },
      },
    ),
  );
  const evalGraded = gradedBefore;
  console.log(`eval:ranker: graded ${gradedNow} decks this run, ${evalGraded} in all.`);

  const summaries = summarizeArms(grader, e);
  const bucketNames = Object.keys(summaries[0]?.buckets ?? {}).sort();
  const decision = rankerExportDecision(fitReads, reads, staleKeep ? staleReads : undefined);
  const lines = [
    '# Learned ranker experiment',
    '',
    ...(!decision.allowExport ? ['FAIL: EASE coverage. No model or SQL exports were written.', ''] : []),
    ...decision.lines,
    '',
    `Run ${new Date().toISOString()} on the ${snapshot.remote ? 'hosted' : 'local'} snapshot of ${snapshot.takenAt}: ${deckCount} decks; ` +
      `held out every deck updated after ${heldAfter}, ${final ? 'final' : 'development'} half (${evalGraded} graded of ${heldOutCount}); weights fitted on ${fitGraded} older decks; ` +
      `every rate, pair, tag profile and neighbour from the other ${base.length} (${baseBySource}; TopDeck ${config.countTopdeckDecks ? 'counted' : 'not counted'}). ` +
      `The fit set and the graded decks are player decks only. ${e.hiddenCards} nonland cards hidden per deck, recall@${e.recallAt}, ` +
      `${e.bootstrapResamples} resamples over commanders. EDHREC off in every arm. Training decks within Jaccard ${nearDuplicate} of a graded deck never vote for it. ` +
      `Every recall is a mean over commanders (each commander's decks averaged first). ` +
      (bracketTest
        ? `Bracket test: only decks whose author declared a bracket are graded, and that bracket stands for the one the player asks for; the fit set asks its estimated bracket. `
        : `The bracket is estimated from the visible cards. `) +
      `Staple score is reprint breadth as of the snapshot, slightly after the cutoff.`,
    '',
    `Coverage: ${pct(mean(grader.coverage.candidates))} of hidden cards are among the learned arms' candidates; ${pct(mean(grader.coverage.today))} anywhere in today's list ` +
      `(and so in "${TODAYS_LIST_ARM}"). "Alone" rows rank by one feature's value, highest first (backwards for a feature where lower is better), ties by commander rate.`,
    '',
    `"Deep" recall counts only hidden cards that aren't staples (colour baseline under ${pct(e.stapleBaselineRate)}); "new" only cards ${NEW_CARD_MONTHS} months old or younger at the deck's update.`,
    '',
    `| Ranking | Recall@${e.recallAt} | vs today, points | Deep recall | Deep vs today | New-card recall | Sol Ring rate | ${bucketNames.join(' | ')} |`,
    `|---|---|---|---|---|---|---|${bucketNames.map(() => '---|').join('')}`,
  ];
  const row = (s: ArmSummary) =>
    `| ${s.arm} | ${interval(s.recall)} | ${s.arm === TODAY ? '' : signed(s.vsToday)} | ${interval(s.deep)} | ${s.arm === TODAY ? '' : signed(s.deepVsToday)} | ${pct(s.fresh)} | ${pct(s.stapleRate)} | ${bucketNames.map((b) => pct(s.buckets[b] ?? 0)).join(' | ')} |`;
  const order = (s: ArmSummary) => (s.arm === TODAY ? 0 : s.arm === TODAY_ALL ? 1 : s.arm.startsWith('learned') ? 2 : 3);
  const sorted = [...summaries].sort((a, b) => order(a) - order(b) || (order(a) === 3 ? b.recall.mean - a.recall.mean : 0));
  for (const s of sorted) lines.push(row(s));
  lines.push(...easeReport(grader, e, live ? LIVE_ARM : null, bucketNames));
  if (easeRanker && grader.arms.has(EASE_ROW_ARM))
    lines.push(...easeRowReport(grader, e, live ? LIVE_ARM : null, easeStaleFrom ?? null, easeLinks ?? null));
  if (bracketTest) lines.push(...bracketReport(bracketGrades, e));
  lines.push(
    '',
    '## Learned weights',
    '',
    'Per standardised feature (one standard deviation over the fit set), so sizes compare across features.',
    '',
  );
  lines.push(
    `| Feature | ${models.map((m) => m.name.replace('learned: ', '')).join(' | ')} |`,
    `|---|${models.map(() => '---|').join('')}`,
  );
  FEATURES.forEach((f, i) => {
    const cells = models.map((m) => {
      const j = m.columns.indexOf(i);
      return j === -1 ? '' : (m.fit.weights[j] ?? 0).toFixed(3);
    });
    lines.push(`| ${f.name} (${f.family}) | ${cells.join(' | ')} |`);
  });
  lines.push(
    '',
    `Newton steps: ${models.map((m) => `${m.name.replace('learned: ', '')} ${m.fit.logLikelihood.length}`).join(', ')}.`,
    '',
    `Time: ${timings(clock.ms)}.`,
    '',
    `EASE: ridge ${easeRidge} of a commander's training decks, min support ${EASE_MIN_SUPPORT}, at most ${easeCards} cards, commanders with ${EASE_MIN_DECKS}+ training decks ` +
      `(the rest: their colour identity's model); pruned arms keep each card's top ${EASE_PRUNED_LINKS.top50} and ${EASE_PRUNED_LINKS.top25} links. ` +
      `${world.ease.models} models (${world.ease.colourModels} colour), mean ${world.ease.models ? Math.round(world.ease.items / world.ease.models) : 0} cards, ` +
      `${Math.round(pool.busyMs / MS_PER_SECOND)} s inverting over ${pool.size} workers.`,
    '',
  );
  if (decision.allowExport) {
    const exportStamp = new Date().toISOString().replace(/[:.]/g, '-');
    const exported = writeExport(ranker, exportStamp, bandMatched ? 'band' : '');
    lines.push(`Exported weights: ${exported.json}; SQL for app_config.learned_ranker: ${exported.sql}.`, '');
    if (pinnedRanker) {
      const variant = writeExport(pinnedRanker, exportStamp, `without-${pinnedSlug(LEARNED_ADD_FEATURES_V2, pinned)}`);
      const rollback = writeRollback(snapshot.learnedRanker, exportStamp);
      lines.push(`"${pinnedArm}" row: ${variant.json}; SQL: ${variant.sql}; rollback to the snapshot's live row: ${rollback}.`, '');
    }
    if (easeRanker) {
      // The v4 row for the journey test (`--journey --ease-row`): JSON only, never SQL (nothing serves EASE yet).
      const file = path.join(DATA_DIR, 'eval-cache', `learned-ranker-v4-ease${easeLinks ? `-top${easeLinks}` : ''}-${exportStamp}.json`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(easeRanker, null, 2));
      lines.push(`v4 row, v2 + EASE (evaluation only, for \`--journey --ease-row\`): ${file}.`, '');
    }
  }
  const report = lines.join('\n');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  writeFileSync(path.join(dir, `ranker-${stamp}.md`), report);
  writeFileSync(
    path.join(dir, `ranker-${stamp}.json`),
    JSON.stringify(
      {
        summaries,
        coverage: decision,
        models: models.map((m) => ({
          name: m.name,
          features: m.columns.map((i) => FEATURES[i]?.name),
          weights: Array.from(m.fit.weights),
          mean: Array.from(m.fit.scaler.mean),
          scale: Array.from(m.fit.scaler.scale),
        })),
      },
      null,
      2,
    ),
  );
  if (!decision.allowExport) process.exitCode = 1;
  if (checkpointFile) rmSync(checkpointFile, { force: true });
  await pool.close();
  console.log(report);
  console.log(`eval:ranker: report in ${dir} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
}
