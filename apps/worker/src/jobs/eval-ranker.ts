import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { bandOf, BRACKET_BANDS, type BracketBand } from '@mtg/core/commander';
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
  LEARNED_ADD_FEATURES,
  LEARNED_ADD_FEATURES_V2,
  LEARNED_ADD_FEATURES_V3,
  LEARNED_ADD_FEATURES_V4,
  learnedFeatureList,
  colourRate,
  mixtureCards,
  mixtureLift,
  PLAN_LIFT_FLOOR,
  learnedAddFeatures,
  learnedLinearScore,
  learnedV2Input,
  monthIndex,
  neutralRateLogits,
  rateLogits,
  type LearnedAddInput,
  type LearnedPlanInput,
  type LearnedEaseInput,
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
  type PlanCache,
  type RankGroup,
  couldHaveRun,
  PREVIEW_MONTHS,
  colourIdentityDecks,
  EASE_MAX_ITEMS,
  EASE_MIN_DECKS,
  EASE_MIN_SUPPORT,
  EASE_RIDGE_SHARE,
  easeScores,
  elsaDeckVector,
  elsaModel,
  elsaNeutral,
  elsaScore,
  neutralEaseScore,
  quantileEaseScore,
  prunedEaseScores,
  type EaseModel,
  type EaseOptions,
  type ElsaModel,
} from '@mtg/core/scoring';
import { EasePool } from '../lib/ease-pool';
import { DATA_DIR } from '../lib/config';
import { loadScoringRows, readSnapshot, SNAPSHOT_VERSION, withLearned, type Snapshot, type SnapshotContent } from '../lib/eval-snapshot';
import { keptColumns, parsePinned, pinnedArmName, pinnedNames, pinnedSlug, widenFit } from '../lib/ranker-pins';
import { loadBracketData, type BracketData } from '../lib/bracket-data';
import { loadCorpusConfig, type CorpusConfig } from '../lib/corpus';
import { connect, DATABASE_URL, reserve, type Sql } from '../lib/db';
import { decksWithOf } from '../lib/key-stats';
import { loadPairPoolDepth } from '../lib/serving';
import {
  aggregate,
  acrossSources,
  buildTraining,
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
  nearCopies,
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
import { armName, loadPlanCache, runPlanGrid } from './eval-plans';
import { runPlanGallery } from './eval-plans-gallery';
import { deckTheta, INTRINSIC_PRIOR_WEIGHT, runPlanCheck } from './eval-plans-intrinsic';
import { loadCollections } from './eval-collections';
import { commanderRateOf, minorityDecks, runRebuild, typicality, type HandoffName } from './eval-rebuild';
import { runJourney } from './eval-journey';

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
 * `--dump <dir>` also writes the fit and held-out feature matrices, for comparing other learners offline. `--rebuild` runs
 * the rebuild test on the same split instead (`eval-rebuild.ts`). Reads only.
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
/** Plan contexts for colours the plan fit never saw still score: lift alone, a mixture of one expected card. */
const FALLBACK_EXPECTED_CARDS = 1;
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
  // A commander under EASE_MIN_DECKS: its colour identity's EASE model, or ELSA; 0 for every other commander.
  { name: 'ease colour fallback', family: 'easeColour' },
  { name: 'elsa', family: 'elsa' },
  { name: 'elsa fallback', family: 'elsaFallback' },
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
  { name: 'learned: + bracket + ELSA', families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket', 'elsa'] },
  {
    name: 'learned: + bracket + EASE + ELSA',
    families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket', 'ease', 'elsa'],
  },
  {
    name: 'learned: + bracket + EASE, ELSA fallback',
    families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket', 'ease', 'elsaFallback'],
  },
  {
    name: 'learned: + bracket + EASE top 50, ELSA fallback',
    families: ['corpus', 'state', 'card', 'vote', 'similar', 'content', 'bracket', 'ease50', 'elsaFallback'],
  },
];
/** Families only an ELSA model fills: a run without one leaves their models out. */
const ELSA_FAMILIES: readonly Family[] = ['elsa', 'elsaFallback'];
/** Families that carry an EASE or ELSA input. */
const EASE_FAMILIES: readonly Family[] = ['ease', 'ease50', 'ease25', 'easeColour', 'elsa', 'elsaFallback'];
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
const V2_COLUMNS = LEARNED_ADD_FEATURES_V2.slice(LEARNED_ADD_FEATURES.length).map((name) => {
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
/** The full model, whose scores the dump carries for other learners to compare against. */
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
  /** The global ELSA model (`--elsa`), or null. */
  elsa: ElsaModel | null;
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
  /** The plan fit behind the v3 arms (T122), its name, and the weight θ gives the commander's plan mix; null without it. */
  plans: { cache: PlanCache; name: string; priorWeight: number } | null;
  /**
   * The app matrix's feature version, 3 with plans, otherwise 4 (v2's columns, then the deck's EASE scores for the v4
   * row, T125), and its width. v2's columns always come first, so the v2 rows read the matrix's first columns.
   */
  appVersion: 3 | 4;
  appDims: number;
}

type Band = BracketBand;

function buildWorld(
  data: Data,
  content: SnapshotContent,
  brackets: BracketData,
  base: readonly EvalDeck[],
  settings: Settings,
  nearDuplicate: number,
  easeOptions: EaseOptions,
  plans: World['plans'],
): World {
  const training = buildTraining(aggregate(base, data, brackets), data);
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
    elsa: null,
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
    plans,
    appVersion: plans ? 3 : 4,
    appDims: learnedFeatureList(plans ? 3 : 4).length,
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
  ease: { own: EaseModel | null; colour: EaseModel | null; stale: { own: EaseModel | null; colour: EaseModel | null } | null };
  /** card → similar commanders' rate (smoothed, not yet a logit), for cards any of them could run. */
  similarRate: (cardId: number) => number;
  similarCandidates: number[];
  similarTags: { slots: number; counts: Float64Array };
  ownTags: { slots: number; counts: ArrayLike<number> };
  commanderTagVector: Map<number, number>;
  tribes: { own: Set<string>; named: Set<string> };
  namedPattern: RegExp | null;
  commanderText: string;
  /** Whether the commanders' text names a keyword, on word boundaries ("flash" is not "flashback"). */
  namesKeyword: (keyword: string) => boolean;
  roleTargets: ReturnType<typeof roleTargetsFor>;
  curve: ReturnType<typeof curveTargetsFor>;
  bucket: string;
}

/** The run's EASE fitting: the worker pool, and each colour identity's model, fitted once on first use. */
interface EaseFitting {
  pool: EasePool;
  colour: Map<number, Promise<EaseModel | null>>;
  /**
   * With `--ease-stale-from`: the first release month EASE's stale models never saw, and their colour models. Their
   * training decks keep every card but those, so near copies downdate out as they do from the fresh models.
   */
  stale: { from: string; colour: Map<number, Promise<EaseModel | null>> } | null;
  /**
   * With `--ease-neutral`: a card outside a model reads this quantile of the deck's scores over today's list
   * (`quantileEaseScore`), in the fit and the grading alike; else the mean over the model's cards.
   */
  neutral: number | null;
  /**
   * With `--ease-links N`: the v4 row's own EASE column reads each card's weights pruned to its N strongest links, as a
   * table of top links would serve them (T125 Task 9); else the full model. The colour fallback stays full.
   */
  links: number | null;
  /** Every training deck: a colour model fits on those of its identity. */
  decks: readonly EvalDeck[];
  /** Models fitted, and their cards summed, for the report's log line. */
  models: number;
  items: number;
  colourModels: number;
}

/** A commander key's EASE models: its own, and its colour identity's when it has too few decks for its own. */
async function easeModels(world: World, key: string, identity: number): Promise<KeyContext['ease']> {
  const fitting = world.ease;
  if (!fitting) return { own: null, colour: null, stale: null };
  const decks = world.trainingDecks.get(key) ?? [];
  const count = (model: EaseModel | null, colour: boolean) => {
    if (!model) return model;
    fitting.models++;
    fitting.items += model.n;
    if (colour) fitting.colourModels++;
    return model;
  };
  const fit = async (keep: (id: number) => boolean, colours: Map<number, Promise<EaseModel | null>>) => {
    if (decks.length >= EASE_MIN_DECKS) {
      const own = await fitting.pool.fit(
        decks.map((d) => d.cardIds.filter(keep)),
        world.easeOptions,
      );
      return { own: count(own, false), colour: null };
    }
    let colour = colours.get(identity);
    if (!colour) {
      colour = fitting.pool
        .fit(
          colourIdentityDecks(fitting.decks, identity).map((d) => d.cardIds.filter(keep)),
          world.easeOptions,
        )
        .then((model) => count(model, true));
      colours.set(identity, colour);
    }
    return { own: null, colour: await colour };
  };
  const stale = fitting.stale;
  const [fresh, missed] = await Promise.all([
    fit(() => true, fitting.colour),
    stale
      ? fit((id) => {
          const release = world.data.facts.get(id)?.releaseMonth;
          return release === null || release === undefined || monthIndex(release) < monthIndex(stale.from);
        }, stale.colour)
      : Promise.resolve(null),
  ]);
  return { ...fresh, stale: missed };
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
  /** How typical the deck is: the mean base commander rate of its nonland cards (the rebuild test's measure). */
  typicality: number;
  /**
   * With plans: today's rows whose plan lift sits under the floor (no plan in θ keeps the card), of all rows and of the
   * hidden ones, and whether θ fell back to a uniform mixture (neither a fold-in nor a commander or colour mix).
   */
  planStats: { rows: number; floored: number; hiddenRows: number; hiddenFloored: number; fallback: boolean } | null;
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
  const todaySuggestions = suggestedAdds(deck, visible, model, settings, data, asked);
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
  const copies = ctx.ease.own || ctx.ease.colour ? nearCopies(ctx.neighbours, deck.cardIds, world.nearDuplicate) : [];
  const ease = ctx.ease.own ? easeScores(ctx.ease.own, visible, copies) : null;
  const rowLinks = world.ease?.links ?? null;
  const keepLinks = [...new Set([EASE_PRUNED_LINKS.top50, EASE_PRUNED_LINKS.top25, ...(rowLinks ? [rowLinks] : [])])];
  const pruned = ctx.ease.own ? prunedEaseScores(ctx.ease.own, visible, keepLinks, copies) : null;
  const easeColour = ctx.ease.colour ? easeScores(ctx.ease.colour, visible, copies) : null;
  // A card outside a model reads as the deck's mean over the model's cards (owner, 2026-12-08), never as 0; with
  // `--ease-neutral`, a quantile of its scores over today's list.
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
  const easeRowOwnOf = rowLinks ? easeInput(pruned?.get(rowLinks)) : easeOf;
  // The stale models know no card of the newest set: those cards, in the deck or offered, fall outside them.
  const stale = ctx.ease.stale;
  const staleOf = stale ? easeInput(stale.own ? easeScores(stale.own, visible, copies) : null) : null;
  const staleColourOf = stale ? easeInput(stale.colour ? easeScores(stale.colour, visible, copies) : null) : null;
  // ELSA: one global model, the commanders' own cards in the deck's row as they were in training.
  const elsa = world.elsa;
  const elsaVector = elsa ? elsaDeckVector(elsa, [...deck.commanderIds, ...visible]) : null;
  const elsaNeutralScore = elsa && elsaVector ? elsaNeutral(elsa, elsaVector) : 0;
  const elsaOf = (id: number) => (elsa && elsaVector ? (elsaScore(elsa, elsaVector, id) ?? elsaNeutralScore) : 0);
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
  const commanderNorm = Math.sqrt([...ctx.commanderTagVector.values()].reduce((s, x) => s + x * x, 0));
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
    const elsaInput = elsaOf(id);
    f(IX.elsa, elsaInput);
    f(IX['elsa fallback'], ctx.ease.own ? 0 : elsaInput);
    f(IX['role gap'], roleGap(data.roles.get(id) ?? [], shortfalls).gap);
    f(IX['curve gap'], ctx.curve ? curveShortfall(ctx.curve, buckets, card.summary.manaValue) : 0);
    f(IX['mana value'], card.summary.manaValue);
    f(IX['staple score'], data.staples.get(id) ?? 0);
    const category = CATEGORY_FEATURES[cardCategory(card.summary.typeLine)];
    if (category !== undefined) f(category, 1);
    f(IX['similar commanders rate (logit)'], logit(ctx.similarRate(id)));
    const tags = content.cardTags.get(id) ?? [];
    f(IX['similar commanders tags'], tagLift(world, tags, ctx.similarTags.counts, ctx.similarTags.slots));
    f(IX['commander tag profile'], tagLift(world, tags, ctx.ownTags.counts, ctx.ownTags.slots));
    f(IX['deck tag profile'], tagLift(world, tags, deckTags, deckSlots));
    let dot = 0;
    let norm = 0;
    for (const t of tags) {
      const idf = world.tagIdf[t] ?? 0;
      norm += idf * idf;
      dot += idf * (ctx.commanderTagVector.get(t) ?? 0);
    }
    f(IX['commander tags cosine'], norm > 0 && commanderNorm > 0 ? dot / Math.sqrt(norm) / commanderNorm : 0);
    f(IX.untagged, tags.length === 0 ? 1 : 0);
    const subtypes = world.subtypes.get(id) ?? [];
    // The rarest creature type the card shares with the commanders' own or named types: Human says little, Spider a lot.
    let shared = 0;
    for (const s of subtypes) if (ctx.tribes.own.has(s) || ctx.tribes.named.has(s)) shared = Math.max(shared, world.subtypeIdf.get(s) ?? 0);
    f(IX['commander tribe'], shared);
    f(IX['names commander tribe'], ctx.namedPattern && ctx.namedPattern.test(content.text.get(id) ?? '') ? 1 : 0);
    let tribe = 0;
    for (const s of subtypes)
      tribe = Math.max(tribe, (deckCreatures > 0 ? (deckSubtypes.get(s) ?? 0) / deckCreatures : 0) - (world.subtypeShare.get(s) ?? 0));
    f(IX['deck tribe'], tribe);
    f(IX['commander keywords'], Math.log1p((content.keywords.get(id) ?? []).filter(ctx.namesKeyword).length));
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
  // The app's features over today's nonland list, exactly as rankAdds builds them: unknown rates at the list's median.
  const appNeutral = neutralRateLogits(
    today.flatMap((id) => {
      const known = rateLogits(model.rates(id));
      return known ? [known] : [];
    }),
  );
  // The deck's plan (T122): θ from its visible nonland cards, folded in and mixed with its commander's plan mix, as the
  // plans' held-out perplexity chose; uniform in the rare case the plan fit knows neither (counted in the report).
  const plan = world.plans
    ? deckPlan(
        world,
        deck,
        visible.filter((id) => data.nonland.has(id)),
      )
    : null;
  const planInput = (id: number): LearnedPlanInput | undefined =>
    plan
      ? {
          lift: mixtureLift(plan.model, plan.theta, id),
          colourRate: colourRate(plan.model, deck.identity, id),
          expectedCards: plan.expectedCards,
        }
      : undefined;
  const appInputs = today.map((id): LearnedAddInput => {
    const card = data.cards.get(id)!;
    const pull = affinity ? deckAffinity(id, visible, affinity.lifts, affinity.weights, settings.scoring.affinity) : null;
    return {
      rates: rateLogits(model.rates(id)),
      neutral: appNeutral,
      effectiveDeckCount: model.corpus.effectiveDeckCount,
      affinity: pull ? pull.value : null,
      staple: data.staples.get(id) ?? 0,
      manaValue: card.summary.manaValue,
      typeLine: card.summary.typeLine,
      v2: learnedV2Input(card, model.rates(id), model.corpus, asked),
      plan: planInput(id),
      // The v4 row's columns, as the experiment's "ease" and "ease colour fallback" (near copies downdated out).
      ease: { own: easeRowOwnOf(id), colour: easeColourOf(id) },
    };
  });
  const appFeatures = new Float32Array(today.length * world.appDims);
  writeAppFeatures(world, appInputs, appFeatures, bracket);
  const app = {
    ids: today,
    inputs: appInputs,
    features: appFeatures,
    todayTotals: Float64Array.from(today, (id) => todayTotal.get(id) ?? Number.NaN),
    staleEase: staleOf && staleColourOf ? today.map((id): LearnedEaseInput => ({ own: staleOf(id), colour: staleColourOf(id) })) : null,
  };
  const isFloored = (input: LearnedAddInput) => (input.plan?.lift ?? 0) < PLAN_LIFT_FLOOR;
  const hiddenInputs = appInputs.filter((_, row) => hiddenSet.has(today[row]!));
  const planStats = plan
    ? {
        rows: appInputs.length,
        floored: appInputs.filter(isFloored).length,
        hiddenRows: hiddenInputs.length,
        hiddenFloored: hiddenInputs.filter(isFloored).length,
        fallback: plan.fallback,
      }
    : null;
  const deckTypicality = typicality(nonland, (id) => commanderRateOf(model.rates(id)));
  return { deck, hidden, today, todayAll, candidates, features, declared, estimated, inputs, app, typicality: deckTypicality, planStats };
}

/** A deck's plan mixture θ from its visible nonland cards (`deckTheta`), the plan model, and its expected cards under θ. */
function deckPlan(world: World, deck: EvalDeck, visibleNonland: readonly number[]) {
  const { cache, priorWeight } = world.plans!;
  const mixed = deckTheta(cache.model, cache.commanders, { key: deck.key, identity: deck.identity, cards: visibleNonland }, priorWeight);
  let theta = mixed?.theta ?? new Float32Array(cache.model.k).fill(1 / cache.model.k);
  let expectedCards = mixtureCards(cache.model, theta, deck.identity);
  // Colours the plan fit never saw have no plan norms: no plan can say anything about the deck.
  const fallback = mixed === null || !(expectedCards > 0);
  if (!(expectedCards > 0)) {
    theta = new Float32Array(cache.model.k).fill(1 / cache.model.k);
    expectedCards = FALLBACK_EXPECTED_CARDS;
  }
  return { model: cache.model, theta, expectedCards, fallback };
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
  const lookahead = Math.max(1, (world.ease?.pool.size ?? 0) * EASE_LOOKAHEAD_PER_WORKER);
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
  signature: string;
  fitGraded: number;
  models: FittedModel[];
  appRanker: LearnedRanker;
  /** The `--without` row (v2 refit with those features pinned at 0), when asked for. */
  pinnedRanker?: LearnedRanker | null;
  /** The v4 row (v2's features plus EASE), fitted on the same rows as `appRanker`; null in a plan run. */
  easeRanker?: LearnedRanker | null;
  doneKeys: Set<string>;
  evalGraded: number;
  grader: Grader;
  bracketGrades: BracketGrades;
  plan: PlanRun | null;
}

/**
 * The plan arms (T122, Task 4): v3 rows over today's list (v2's features plus the deck's plan) and two ablations, fitted
 * on the same fit decks as v2; the graded decks' grades on them, kept per deck so the least typical quarter can be cut
 * once every deck is graded; and how often the plan inputs hit their floor.
 */
interface PlanRun {
  /** The full v3 row, and the same fitted on the fit set's minority decks only. */
  rankers: { name: string; ranker: LearnedRanker }[];
  /** The ablations: v2's columns plus one plan feature. */
  fits: { name: string; fit: LogitFit }[];
  fitMinorityDecks: number;
  records: { key: string; id: string; typicality: number; metrics: Map<string, DeckMetrics> }[];
  stats: { rows: number; floored: number; hiddenRows: number; hiddenFloored: number; fallbacks: number; decks: number };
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

/** Grades a deck's rankings into the grader; returns its grades, for the plan section's minority decks. */
function grade(
  grader: Grader,
  world: World,
  c: DeckCase,
  ctx: KeyContext,
  rankings: ReadonlyMap<string, readonly number[]>,
): Map<string, DeckMetrics> {
  grader.buckets.set(ctx.key, ctx.bucket);
  if (!ctx.ease.own) grader.thin.add(ctx.key);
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

/** The plan arms (T122, Task 4), all on today's list as the app v2 arm is. */
const PLAN_ARM = 'app v3: v2 + plans';
const PLAN_MINORITY_ARM = 'app v3: v2 + plans, fitted on minority decks';
const PLAN_LIFT_ARM = 'app v3 ablation: v2 + plan lift only';
const PLAN_PROB_ARM = 'app v3 ablation: v2 + plan probability only';
/** The rankings the plan section grades against v2, for all decks and for the least typical quarter. */
const PLAN_SECTION_ARMS = [TODAY, APP_ARM, PLAN_ARM, PLAN_MINORITY_ARM, PLAN_LIFT_ARM, PLAN_PROB_ARM];
/** The plan's harm guard: v2 + plans' paired interval lower bound against v2 stays at or above −0.5 points. */
const PLAN_RECALL_MARGIN = -0.005;
const PLAN_LIFT_COLUMN = LEARNED_ADD_FEATURES_V3.indexOf('plan lift (log)');
const PLAN_PROB_COLUMN = LEARNED_ADD_FEATURES_V3.indexOf('plan probability (log)');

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

/** Binary matrices for other learners: features (float32), labels (uint8), and one JSON line per deck. */
class Dump {
  private readonly fds: { features: number; labels: number; meta: number };
  constructor(dir: string, name: string) {
    mkdirSync(dir, { recursive: true });
    this.fds = {
      features: openSync(path.join(dir, `${name}.features.f32`), 'w'),
      labels: openSync(path.join(dir, `${name}.labels.u8`), 'w'),
      meta: openSync(path.join(dir, `${name}.decks.jsonl`), 'w'),
    };
  }
  write(
    c: DeckCase,
    ctx: KeyContext,
    extra: Record<string, unknown>,
    isStaple: (id: number) => boolean,
    isNew: (id: number) => boolean,
  ): void {
    const hidden = new Set(c.hidden);
    writeSync(this.fds.features, new Uint8Array(c.features.buffer, c.features.byteOffset, c.features.byteLength));
    writeSync(
      this.fds.labels,
      Uint8Array.from(c.candidates, (id) => (hidden.has(id) ? 1 : 0)),
    );
    const meta = {
      key: ctx.key,
      bucket: ctx.bucket,
      rows: c.candidates.length,
      hidden: c.hidden.length,
      deepHidden: c.hidden.filter((id) => !isStaple(id)).length,
      freshHidden: c.hidden.filter(isNew).length,
      staple: c.candidates.flatMap((id, row) => (isStaple(id) ? [row] : [])),
      fresh: c.candidates.flatMap((id, row) => (isNew(id) ? [row] : [])),
      ...extra,
    };
    writeSync(this.fds.meta, `${JSON.stringify(meta)}\n`);
  }
  close(): void {
    for (const fd of Object.values(this.fds)) closeSync(fd);
  }
}

/** The bracket test's section of the report: recall by declared band and asked bracket, the right-bracket gain, overlap. */
function bracketReport(grades: BracketGrades, e: EvalConfig): string[] {
  const bands = BRACKET_BANDS;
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
  /** The columns after v2's: the deck's plan (v3) or its EASE scores (v4); none for a v2 row. */
  tail: { plans: Extract<LearnedRanker, { version: 3 }>['plans'] } | { ease: LearnedEaseParams } | null = null,
  note = '',
  pinned: readonly number[] = [],
): LearnedRanker {
  const plans = tail && 'plans' in tail ? tail.plans : null;
  const ease = tail && 'ease' in tail ? tail.ease : null;
  const features = plans ? LEARNED_ADD_FEATURES_V3 : ease ? LEARNED_ADD_FEATURES_V4 : LEARNED_ADD_FEATURES_V2;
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
  const draft: LearnedRanker = plans
    ? { version: 3, ...shared, features: [...LEARNED_ADD_FEATURES_V3], plans }
    : ease
      ? { version: 4, ...shared, features: [...LEARNED_ADD_FEATURES_V4], ease }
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

/** A fit deck's rows on today's list, with what the export's calibration and the minority cut need. */
type AppGroup = RankGroup & { totals: Float64Array; id: string; typicality: number };

/**
 * The plan arms, fitted on the same fit decks and rows as v2: the full v3 row, the same on the fit set's least typical
 * quarter (the rebuild test's minority cut), and v2's columns plus each plan feature alone, to show which one carries
 * the weight.
 */
function fitPlanArms(groups: readonly AppGroup[], world: World, takenAt: string, heldAfter: string, countsTopdeck: boolean): PlanRun {
  const plans = { model: world.plans!.name, priorWeight: world.plans!.priorWeight };
  const cut = minorityDecks(groups);
  const minority = groups.filter((g) => cut.has(g.id));
  const params = world.spec.params;
  const v2Columns = LEARNED_ADD_FEATURES_V2.map((_, j) => j);
  return {
    rankers: [
      { name: PLAN_ARM, ranker: exportedRanker(groups, world.appDims, takenAt, heldAfter, params, countsTopdeck, { plans }) },
      {
        name: PLAN_MINORITY_ARM,
        ranker: exportedRanker(
          minority,
          world.appDims,
          takenAt,
          heldAfter,
          params,
          countsTopdeck,
          { plans },
          ' (the least typical quarter)',
        ),
      },
    ],
    fits: [
      { name: PLAN_LIFT_ARM, fit: fitConditionalLogit(groups, world.appDims, LOGIT_OPTIONS, [...v2Columns, PLAN_LIFT_COLUMN]) },
      { name: PLAN_PROB_ARM, fit: fitConditionalLogit(groups, world.appDims, LOGIT_OPTIONS, [...v2Columns, PLAN_PROB_COLUMN]) },
    ],
    fitMinorityDecks: minority.length,
    records: [],
    stats: { rows: 0, floored: 0, hiddenRows: 0, hiddenFloored: 0, fallbacks: 0, decks: 0 },
  };
}

/** The plan section of the report: v3 against v2 on all graded decks and the least typical quarter, and the weights. */
function planReport(run: PlanRun, world: World, grader: Grader, e: EvalConfig, fitDecks: number): string[] {
  const plans = world.plans!;
  const cut = minorityDecks(run.records);
  const minorityGrader: Grader = { arms: new Map(), buckets: grader.buckets, thin: grader.thin, coverage: { candidates: [], today: [] } };
  for (const r of run.records) if (cut.has(r.id)) addMetrics(minorityGrader, r.key, r.metrics);
  const typicalityCut = Math.max(...run.records.filter((r) => cut.has(r.id)).map((r) => r.typicality));
  const t = run.stats;
  const full = summarizeArms(grader, e, APP_ARM).find((s) => s.arm === PLAN_ARM);
  const guard = full ? full.vsToday.low >= PLAN_RECALL_MARGIN : false;
  const lines = [
    '',
    '## Plan features (T122, Task 4)',
    '',
    `Plans: ${plans.name}. A deck's θ = ${1 - plans.priorWeight} × the fold-in of its visible nonland cards + ${plans.priorWeight} × its ` +
      `commander's plan mix (its colours' for a commander the base never saw). v3 = v2's features + plan lift (log of Σ θ_k H_kc, ` +
      `floored at ${PLAN_LIFT_FLOOR}) + plan probability (log of the colours' rate × that lift over the deck's expected cards under θ). ` +
      `Every arm here ranks today's list, as the app v2 row does, and is fitted on the same ${fitDecks} fit decks; the minority fit ` +
      `uses the fit set's least typical quarter (${run.fitMinorityDecks} decks). "vs v2" is paired over commanders.`,
    '',
    `Plan inputs at the floor (no plan in θ keeps the card): ${pct(t.floored / Math.max(1, t.rows))} of today's rows, ` +
      `${pct(t.hiddenFloored / Math.max(1, t.hiddenRows))} of the hidden cards among them. θ fell back to uniform for ${t.fallbacks} of ${t.decks} decks.`,
    '',
    full
      ? `**Plain recall check: ${guard ? 'PASS' : 'FAIL'}.** v2 + plans against v2: ${signed(full.vsToday)} points; the bar is a lower bound of at least ` +
        `${(PLAN_RECALL_MARGIN * 100).toFixed(1)}.`
      : '**Plain recall check: no v3 grades.**',
  ];
  const section = (title: string, g: Grader) => {
    const summaries = summarizeArms(g, e, APP_ARM).filter((s) => PLAN_SECTION_ARMS.includes(s.arm));
    summaries.sort((a, b) => PLAN_SECTION_ARMS.indexOf(a.arm) - PLAN_SECTION_ARMS.indexOf(b.arm));
    const buckets = Object.keys(summaries[0]?.buckets ?? {}).sort();
    lines.push(
      '',
      `### ${title}`,
      '',
      `| Ranking | Recall@${e.recallAt} | vs v2, points | Deep recall | Deep vs v2 | New-card recall | Sol Ring rate | ${buckets.join(' | ')} |`,
      `|---|---|---|---|---|---|---|${buckets.map(() => '---|').join('')}`,
      ...summaries.map(
        (s) =>
          `| ${s.arm} | ${interval(s.recall)} | ${s.arm === APP_ARM ? '' : signed(s.vsToday)} | ${interval(s.deep)} | ` +
          `${s.arm === APP_ARM ? '' : signed(s.deepVsToday)} | ${pct(s.fresh)} | ${pct(s.stapleRate)} | ${buckets.map((b) => pct(s.buckets[b] ?? 0)).join(' | ')} |`,
      ),
    );
  };
  section(`All graded decks (${run.records.length})`, grader);
  section(`Minority decks: the least typical quarter (${cut.size}, typicality up to ${pct(typicalityCut)})`, minorityGrader);

  // Weights per standardised feature: the two exported rows by name, the ablations by their columns.
  const v3 = run.rankers.find((r) => r.name === PLAN_ARM)?.ranker;
  const v3Minority = run.rankers.find((r) => r.name === PLAN_MINORITY_ARM)?.ranker;
  const ablation = (name: string, column: number) => {
    const f = run.fits.find((x) => x.name === name)?.fit;
    const j = f ? f.columns.indexOf(column) : -1;
    return f && j !== -1 ? (f.weights[j] ?? 0).toFixed(3) : '';
  };
  lines.push(
    '',
    '### v3 weights',
    '',
    'Per standardised feature (one standard deviation over the fit rows), so sizes compare across features and arms.',
    '',
    '| Feature | v3 | v3, minority fit | v2 + plan lift only | v2 + plan probability only |',
    '|---|---|---|---|---|',
    ...LEARNED_ADD_FEATURES_V3.map(
      (f, j) =>
        `| ${f} | ${(v3?.weights[j] ?? 0).toFixed(3)} | ${(v3Minority?.weights[j] ?? 0).toFixed(3)} | ${ablation(PLAN_LIFT_ARM, j)} | ${ablation(PLAN_PROB_ARM, j)} |`,
    ),
  );
  if (v3) {
    const lift = v3.weights[PLAN_LIFT_COLUMN] ?? 0;
    const prob = v3.weights[PLAN_PROB_COLUMN] ?? 0;
    const larger = Math.abs(lift) >= Math.abs(prob) ? 'plan lift' : 'plan probability';
    lines.push(
      '',
      `In the full v3 row, plan lift weighs ${lift.toFixed(3)} and plan probability ${prob.toFixed(3)}: ${larger} carries more of it. ` +
        `Plan probability is log(colours' rate) + plan lift less a per-deck constant, and v2 already holds the colour baseline, so ` +
        `each can stand in for the other; the ablation rows above say how much recall each adds alone.`,
    );
  }
  return lines;
}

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
 * The EASE section: each EASE and ELSA arm paired against "learned: + bracket" and against the live row, over every
 * commander; then the fallbacks against EASE without one, over the commanders too thin for a model of their own.
 */
function easeReport(grader: Grader, e: EvalConfig, liveArm: string | null, bucketNames: readonly string[]): string[] {
  const present = EASE_SECTION_ARMS.filter((arm) => grader.arms.has(arm));
  if (present.length === 0) return [];
  const lines = ['', '## EASE and ELSA against the references', ''];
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
    'On these, "+ EASE" carries no EASE input; the fallback arms add their colour identity\'s EASE model or ELSA.',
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

/** Reads an ELSA model written by `elsa_fit.py`: `<name>.json` (rank, cards) and the rows in `<name>.f32`. */
function loadElsa(file: string): ElsaModel {
  const meta = JSON.parse(readFileSync(file, 'utf8')) as { rank: number; items: number[] };
  const bytes = readFileSync(file.replace(/\.json$/, '.f32'));
  const rows = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / Float32Array.BYTES_PER_ELEMENT);
  return elsaModel(meta.items, rows, meta.rank);
}

/**
 * The decks ELSA fits on: the base, less every base deck within `jaccard` of a fit or held-out deck of the same commander
 * (the near copies EASE downdates out per graded deck; a global model can't, so they never enter). Each deck is written
 * as its commanders and cards, as Int32: a count, then the ids. Third-party decklists: under MTG_DATA_DIR only.
 */
function writeElsaDecks(
  file: string,
  base: readonly EvalDeck[],
  targets: readonly EvalDeck[],
  jaccard: number,
  split: Record<string, unknown>,
): void {
  const inside = path
    .resolve(file)
    .toLowerCase()
    .startsWith(path.resolve(DATA_DIR).toLowerCase() + path.sep);
  if (!inside) throw new Error(`--elsa-export must write under MTG_DATA_DIR (${DATA_DIR}): it holds third-party decklists.`);
  const byKey = groupBy(base, (d) => d.key);
  const dropped = new Set<string>();
  for (const [key, group] of groupBy(targets, (d) => d.key)) {
    const decks = byKey.get(key);
    if (!decks) continue;
    const index = neighbourIndex(decks.map((d) => d.cardIds));
    for (const target of group) {
      const set = new Set(target.cardIds);
      const shared = new Map<number, number>();
      for (const card of set) for (const deck of index.postings.get(card) ?? []) shared.set(deck, (shared.get(deck) ?? 0) + 1);
      for (const [deck, both] of shared) {
        const d = index.decks[deck] ?? [];
        if (both / (set.size + d.length - both) >= jaccard) dropped.add(decks[deck]!.id);
      }
    }
  }
  const kept = base.filter((d) => !dropped.has(d.id));
  const ids: number[] = [];
  for (const d of kept) {
    const cards = [...new Set([...d.commanderIds, ...d.cardIds])];
    ids.push(cards.length, ...cards);
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(Int32Array.from(ids).buffer));
  writeFileSync(
    file.replace(/\.i32$/, '') + '.json',
    JSON.stringify({ ...split, decks: kept.length, nearCopiesDropped: dropped.size, jaccard }, null, 2),
  );
  console.log(
    `eval:ranker --elsa-export: ${kept.length} base decks (${dropped.size} near copies of fit or held-out decks left out) in ${file}.`,
  );
}

/**
 * The split: held-out decks (updated after `heldAfter`, in the development or the final half), a fit set drawn from the
 * older decks, and the base (the other older decks) every statistic comes from. The base counts the sources `config`
 * counts, each cross-posted deck once; the fit set and the graded decks are player decks only, so TopDeck's decks feed
 * the rates but never teach the ranker what a deck is. A cross-posted deck's copies share the side of its first copy,
 * and a copy updated after `heldAfter` never reaches the base.
 */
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

export async function evalRanker({
  snapshotOut,
  snapshotIn,
  heldAfter = DEFAULT_HELD_AFTER,
  fitDecks = DEFAULT_FIT_DECKS,
  evalDecks = DEFAULT_EVAL_DECKS,
  dumpDir,
  nearDuplicate = DEFAULT_NEAR_DUPLICATE_JACCARD,
  final = false,
  bracketTest = false,
  countTopdeck = false,
  rebuild = false,
  journey = false,
  swapPick,
  fixPick,
  rebuildDecks,
  collections,
  plans = null,
  planFeatures = null,
  without,
  rowFile,
  easeRowFile,
  refitRowFile,
  handoffs,
  handoffPick,
  easeRidge = EASE_RIDGE_SHARE,
  easeCards = EASE_MAX_ITEMS,
  easeStaleFrom,
  easeNeutral,
  easeLinks,
  easeRowPrunedFile,
  elsa: elsaFile,
  elsaExport,
}: {
  /** A fitted ELSA model (`<name>.json` beside its `<name>.f32`, from `elsa_fit.py`): fills the ELSA columns. */
  elsa?: string;
  /**
   * Writes the base decks ELSA may fit on (every one but the near copies of a fit or held-out deck, either half) to this
   * file under MTG_DATA_DIR, instead of running the experiment.
   */
  elsaExport?: string;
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
  /** A v4 row file (v2 + EASE, from a run's `learned-ranker-v4-ease-*.json`): the rebuild test's EASE arm (T125 Task 6). */
  easeRowFile?: string;
  /** The v2 row fitted beside that v4 row (the same run's `learned-ranker-*.json`): the rebuild test's refit arm. */
  refitRowFile?: string;
  /** Handoff points for the rebuild test (T125 Task 6b): the mode's live scorer up to each, the v4 row after it. */
  handoffs?: readonly HandoffName[];
  /** The point the development half chose per mode, for the final half's verdict. */
  handoffPick?: Partial<Record<'collection' | 'allCards', HandoffName>>;
  /** Graded decks for the rebuild test (`REBUILD_DECKS` by default): fewer for a quick look. */
  rebuildDecks?: number;
  /** A file from `cli eval:collections`: the rebuild test's collection pass on real collections (T122, T127). */
  collections?: string;
  /** The plan fit whose features the v3 arms add (T122, Task 4): K, background and seed of a cached `--plans` fit. */
  planFeatures?: { k: number; background: boolean; seed: number } | null;
  /** The plan grid (T122): fit plans on this split's base for every K, seed and background, graded by held-out perplexity. */
  plans?: {
    ks?: number[];
    seeds?: number;
    iterations?: number;
    gallery?: { k: number; background: boolean; seed: number };
    check?: { k: number; background: boolean; seed: number }[];
  } | null;
  /** The rebuild test (T122, T127) on this split, in place of the ranker experiment: Build's scorer per mode. */
  rebuild?: boolean;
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
  dumpDir?: string;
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
  const pinned = without === undefined ? [] : parsePinned(without, LEARNED_ADD_FEATURES_V2);
  if (pinned.length > 0 && planFeatures)
    throw new Error('eval:ranker --without runs without --plan-features: the v3 arms have their own fit.');
  const pinnedArm = pinnedArmName(LEARNED_ADD_FEATURES_V2, pinned);
  const clock = startClock();
  const started = Date.now();
  const snapshot = clock.time('load', () => readSnapshot(snapshotIn));
  const { data, brackets, content } = snapshot;
  // Today's arm is the hand-weighted blend (app_config.scoring without the learned row): the exported weights are
  // calibrated onto its totals, as every learned row has been, so their scale stays the one the owned boost, the buy
  // list's margin and the build's floors were set on.
  const scoring = parseScoringConfig(snapshot.scoring);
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

  if (elsaExport) {
    const halves = [false, true].map((half) =>
      splitDecks(data, config, heldAfter, half, fitDecks, Number.POSITIVE_INFINITY, e.seed, false),
    );
    writeElsaDecks(elsaExport, halves[0]!.base, [...halves[0]!.fit, ...halves.flatMap((h) => h.heldOut)], nearDuplicate, {
      snapshot: path.basename(snapshotIn),
      takenAt: snapshot.takenAt,
      heldAfter,
      seed: e.seed,
    });
    return;
  }
  const elsa = elsaFile ? loadElsa(elsaFile) : null;
  const runModels = MODELS.filter((m) => elsa || !m.families.some((f) => ELSA_FAMILIES.includes(f)));
  const { fit, base, graded, heldOutCount, deckCount, baseBySource } = splitDecks(
    data,
    config,
    heldAfter,
    final,
    fitDecks,
    // The rebuild and journey tests draw their own sample from every held-out deck of the half.
    rebuild || journey ? Number.POSITIVE_INFINITY : evalDecks,
    e.seed,
    bracketTest,
  );
  // Memory: the run never reads the full deck list again (the base holds its own filtered copies), nor EDHREC's pages
  // (off in every arm) or the mana fields (the repair check's). Dropping them frees about a gigabyte of heap.
  data.decks = [];
  data.pages = new Map();
  // The journey test's repair check reads the mana fields; every other part leaves them.
  if (!journey) data.mana = new Map();
  console.log(
    `eval:ranker: snapshot ${snapshot.takenAt} (${snapshot.remote ? 'remote' : 'local'}), ${deckCount} decks: ${base.length} base (${baseBySource}), ${fit.length} fit, ` +
      `${heldOutCount} held out after ${heldAfter} in the ${final ? 'final' : 'development'} half (${graded.length} graded).`,
  );
  if (plans?.gallery) {
    const file = await runPlanGallery({
      arm: plans.gallery,
      split: { snapshot: path.basename(snapshotIn), heldAfter, seed: e.seed },
      base,
      nonland: data.nonland,
      names: new Map([...data.catalog].map(([id, c]) => [id, c.name])),
      cardIdentity: new Map([...data.catalog].map(([id, c]) => [id, c.colorIdentity])),
      cardTags: content.cardTags,
      tagIds: content.tagIds,
    });
    console.log(`eval:ranker --plans-gallery: ${file}`);
    return;
  }
  if (plans?.check) {
    for (const arm of plans.check) {
      const file = await runPlanCheck({
        arm,
        split: { snapshot: path.basename(snapshotIn), heldAfter, seed: e.seed },
        base,
        graded,
        nonland: data.nonland,
        cardIdentity: new Map([...data.catalog].map(([id, c]) => [id, c.colorIdentity])),
        cardTags: content.cardTags,
        tagIds: content.tagIds,
        names: new Map([...data.catalog].map(([id, c]) => [id, c.name])),
        describe:
          `Run ${new Date().toISOString()} on the ${snapshot.remote ? 'hosted' : 'local'} snapshot of ${snapshot.takenAt}: decks updated after ${heldAfter} held out; ` +
          `plans fitted on ${base.length} base decks; ${graded.length} graded decks from the ${final ? 'final' : 'development'} half.`,
      });
      console.log(`eval:ranker --plans-check: ${file}`);
    }
    return;
  }
  if (plans) {
    const { gallery: _, check: __, ...grid } = plans;
    const file = runPlanGrid({
      base,
      graded,
      nonland: data.nonland,
      cardIdentity: (id) => data.catalog.get(id)?.colorIdentity ?? 0,
      cardTags: content.cardTags,
      rateSmoothing: settings.corpus.shrinkAlpha,
      split: { snapshot: path.basename(snapshotIn), heldAfter, seed: e.seed },
      ...grid,
      describe:
        `Run ${new Date().toISOString()} on the ${snapshot.remote ? 'hosted' : 'local'} snapshot of ${snapshot.takenAt}: decks updated after ${heldAfter} held out; ` +
        `plans fitted on ${base.length} base decks (${baseBySource}; TopDeck ${config.countTopdeckDecks ? 'counted' : 'not counted'}), the ${fit.length} fit decks left out; ` +
        `${graded.length} graded decks from the ${final ? 'final' : 'development'} half. Colour rates smoothed with ${settings.corpus.shrinkAlpha} decks of prior.`,
    });
    console.log(`eval:ranker --plans: report in ${file} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
    return;
  }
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
  if (rebuild) {
    if (planFeatures) throw new Error('eval:ranker --rebuild runs without --plan-features: plans are not a Build arm.');
    const candidateRow: unknown = rowFile ? JSON.parse(readFileSync(rowFile, 'utf8')) : null;
    if (candidateRow && parseLearnedRanker(candidateRow)?.version !== 2)
      throw new Error(`eval:ranker --row: ${rowFile} is not a version 2 learned row.`);
    const learned = withLearned(snapshot.scoring, candidateRow ?? snapshot.learnedRanker);
    if (!learned?.learned) throw new Error('eval:ranker --rebuild: the snapshot has no learned_ranker row for the v2 arm.');
    const learnedScoring = parseScoringConfig(learned);
    // The extra rows' scorings: the snapshot's settings with that row folded in, as for v2.
    const rowScoring = (file: string | undefined) => {
      if (!file) return null;
      const folded = withLearned(snapshot.scoring, JSON.parse(readFileSync(file, 'utf8')));
      return folded ? parseScoringConfig(folded) : null;
    };
    const easeScoring = rowScoring(easeRowFile);
    const refitScoring = rowScoring(refitRowFile);
    const file = await runRebuild({
      data,
      brackets,
      base,
      heldOut: graded,
      settings,
      learnedScoring,
      cardTags: content.cardTags,
      tagIds: content.tagIds,
      ...(rebuildDecks ? { decks: rebuildDecks } : {}),
      ...(collections ? { collections: loadCollections(collections) } : {}),
      easeScoring,
      refitScoring,
      ...(handoffs ? { handoffs } : {}),
      ...(handoffPick ? { handoffPick } : {}),
      nearDuplicate,
      final,
      describe:
        `Run ${new Date().toISOString()} on the ${snapshot.remote ? 'hosted' : 'local'} snapshot of ${snapshot.takenAt}: decks updated after ${heldAfter} held out; ` +
        `every rate, pair and donor deck from ${base.length} base decks (${baseBySource}; TopDeck ${config.countTopdeckDecks ? 'counted' : 'not counted'}), ` +
        `the ${fit.length} fit decks left out. v2 is ${rowFile ? `the row from ${rowFile}` : "the snapshot's learned row"} (${learnedScoring.learned?.fittedOn ?? 'no fit note'}).`,
    });
    console.log(`eval:ranker --rebuild: report in ${file} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
    return;
  }
  // The plan fit for the v3 arms: fitted on this very base, or the graded and fit decks could have shaped the plans.
  let planWorld: World['plans'] = null;
  if (planFeatures) {
    const cache = loadPlanCache({ snapshot: path.basename(snapshotIn), heldAfter, seed: e.seed }, planFeatures, base.length);
    planWorld = {
      cache,
      name: `${armName(planFeatures)}, snapshot ${cache.split.snapshot}, held after ${heldAfter}`,
      priorWeight: INTRINSIC_PRIOR_WEIGHT,
    };
  }
  // A checkpoint per run setting: the snapshot, the split, the guard, the features and the models. A dump isn't
  // resumable, so a dumping run keeps none.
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
      easeRidge,
      EASE_MIN_SUPPORT,
      easeCards,
      EASE_MIN_DECKS,
      EASE_PRUNED_LINKS,
      easeStaleFrom ?? null,
      easeNeutral ?? null,
      easeLinks ?? null,
    ],
    elsa: elsa ? { file: path.basename(elsaFile ?? ''), rank: elsa.rank, cards: elsa.index.size } : null,
    appFeatures: planWorld ? LEARNED_ADD_FEATURES_V3 : LEARNED_ADD_FEATURES_V4,
    without: pinned,
    plans: planWorld ? { name: planWorld.name, priorWeight: planWorld.priorWeight } : null,
    // The v2 inputs: band counts from the tally's own rule and each deck's asked bracket (T114).
    counting: 'bands-v2',
  });
  const checkpointFile = dumpDir
    ? null
    : path.join(DATA_DIR, 'eval-cache', `ranker-${createHash('sha1').update(signature).digest('hex').slice(0, 12)}.ckpt`);
  let checkpoint: Checkpoint | null = null;
  if (checkpointFile && existsSync(checkpointFile)) {
    const saved = v8.deserialize(readFileSync(checkpointFile)) as Checkpoint;
    if (saved.signature === signature) {
      checkpoint = saved;
      console.log(`eval:ranker: resuming from ${checkpointFile}: models fitted, ${saved.doneKeys.size} commanders graded.`);
    }
  }
  if (easeLinks && easeStaleFrom) throw new Error('eval:ranker: --ease-links reads fresh models only; leave out --ease-stale-from.');
  const world = clock.time('world', () => buildWorld(data, content, brackets, base, settings, nearDuplicate, easeOptions, planWorld));
  const pool = new EasePool();
  world.ease = {
    pool,
    colour: new Map(),
    stale: easeStaleFrom ? { from: easeStaleFrom, colour: new Map() } : null,
    neutral: easeNeutral ?? null,
    links: easeLinks ?? null,
    decks: base,
    models: 0,
    items: 0,
    colourModels: 0,
  };
  world.elsa = elsa;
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
  const isStaple = (id: number) => world.safeBaseline(id) >= e.stapleBaselineRate;
  const isNewFor = (deck: EvalDeck) => (id: number) => {
    const release = data.facts.get(id)?.releaseMonth;
    return release !== null && release !== undefined && monthIndex(deck.month) - monthIndex(release) <= NEW_CARD_MONTHS;
  };

  let fitGraded = checkpoint?.fitGraded ?? 0;
  let models: FittedModel[] = checkpoint?.models ?? [];
  let appRanker: LearnedRanker | null = checkpoint?.appRanker ?? null;
  let pinnedRanker: LearnedRanker | null = checkpoint?.pinnedRanker ?? null;
  let easeRanker: LearnedRanker | null = checkpoint?.easeRanker ?? null;
  let planRun: PlanRun | null = checkpoint?.plan ?? null;
  if (!checkpoint) {
    // Fit set: candidates and features, kept for fitting, then let go.
    const fitGroups: RankGroup[] = [];
    const appGroups: AppGroup[] = [];
    const fitDump = dumpDir ? new Dump(dumpDir, 'fit') : null;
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
            id: c.deck.id,
            typicality: c.typicality,
          });
        fitDump?.write(c, ctx, {}, isStaple, isNewFor(c.deck));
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
          { ease: { ridgeShare: easeRidge, maxItems: easeCards, minSupport: EASE_MIN_SUPPORT, minDecks: EASE_MIN_DECKS } },
          easeLinks ? ` (EASE top ${easeLinks} links)` : '',
        ),
      );
    if (world.plans)
      planRun = clock.time('fitting', () => fitPlanArms(appGroups, world, snapshot.takenAt, heldAfter, config.countTopdeckDecks));
    appGroups.length = 0;
    fitDump?.close();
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
        plan: planRun,
      });
  };
  save();
  const evalDump = dumpDir ? new Dump(dumpDir, 'eval') : null;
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
        const learnedScores: Record<string, number[]> = {};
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
          if (evalDump && m.name === FULL_MODEL) learnedScores[m.name] = Array.from(scores);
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
          const scores = c.app.ids.map((_, row) =>
            learnedLinearScore(Float64Array.from(c.app.features.subarray(row * world.appDims, row * world.appDims + APP_DIMS)), live),
          );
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
        if (planRun) {
          const stride = world.appDims;
          const byScore = (score: (row: number) => number) =>
            c.app.ids
              .map((id, row) => ({ id, s: score(row) }))
              .sort((a, b) => b.s - a.s || a.id - b.id)
              .map((x) => x.id);
          for (const { name, ranker: row } of planRun.rankers)
            rankings.set(
              name,
              byScore((r) => learnedLinearScore(Float64Array.from(c.app.features.subarray(r * stride, (r + 1) * stride)), row)),
            );
          for (const { name, fit: ablation } of planRun.fits) {
            const scores = linearScores(c.app.features, c.app.ids.length, stride, ablation);
            rankings.set(
              name,
              byScore((r) => scores[r] ?? 0),
            );
          }
        }
        const metrics = grade(grader, world, c, ctx, rankings);
        if (planRun && c.planStats) {
          planRun.records.push({
            key: ctx.key,
            id: c.deck.id,
            typicality: c.typicality,
            metrics: new Map(PLAN_SECTION_ARMS.flatMap((arm) => (metrics.has(arm) ? [[arm, metrics.get(arm)!]] : []))),
          });
          const t = planRun.stats;
          t.decks++;
          t.rows += c.planStats.rows;
          t.floored += c.planStats.floored;
          t.hiddenRows += c.planStats.hiddenRows;
          t.hiddenFloored += c.planStats.hiddenFloored;
          if (c.planStats.fallback) t.fallbacks++;
        }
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
        evalDump?.write(c, ctx, { learned: learnedScores[FULL_MODEL] }, isStaple, isNewFor(c.deck));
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
  evalDump?.close();
  const evalGraded = gradedBefore;
  console.log(`eval:ranker: graded ${gradedNow} decks this run, ${evalGraded} in all.`);

  const summaries = summarizeArms(grader, e);
  const bucketNames = Object.keys(summaries[0]?.buckets ?? {}).sort();
  const lines = [
    '# Learned ranker experiment',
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
  if (planRun && world.plans) lines.push(...planReport(planRun, world, grader, e, fitGraded));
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
      `${Math.round(pool.busyMs / MS_PER_SECOND)} s inverting over ${pool.size} workers. ` +
      (elsa
        ? `ELSA: ${path.basename(elsaFile ?? '')}, rank ${elsa.rank}, ${elsa.index.size} cards.`
        : 'ELSA: none loaded (its arms left out).'),
    '',
  );
  const exportStamp = new Date().toISOString().replace(/[:.]/g, '-');
  const exported = writeExport(ranker, exportStamp);
  lines.push(`Exported weights: ${exported.json}; SQL for app_config.learned_ranker: ${exported.sql}.`, '');
  if (pinnedRanker) {
    const variant = writeExport(pinnedRanker, exportStamp, `without-${pinnedSlug(LEARNED_ADD_FEATURES_V2, pinned)}`);
    const rollback = writeRollback(snapshot.learnedRanker, exportStamp);
    lines.push(`"${pinnedArm}" row: ${variant.json}; SQL: ${variant.sql}; rollback to the snapshot's live row: ${rollback}.`, '');
  }
  if (easeRanker) {
    // The v4 row for the rebuild test (`--rebuild --ease-row`): JSON only, never SQL (nothing serves EASE).
    const file = path.join(DATA_DIR, 'eval-cache', `learned-ranker-v4-ease${easeLinks ? `-top${easeLinks}` : ''}-${exportStamp}.json`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(easeRanker, null, 2));
    lines.push(`v4 row, v2 + EASE (evaluation only, for \`--rebuild --ease-row\`): ${file}.`, '');
  }
  if (planRun) {
    // The v3 rows for Task 5's builds: JSON only, never SQL (nothing serves plans).
    const file = path.join(DATA_DIR, 'reports', `learned-ranker-v3-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    writeFileSync(file, JSON.stringify(Object.fromEntries(planRun.rankers.map((r) => [r.name, r.ranker])), null, 2));
    lines.push(`v3 rows (evaluation only): ${file}.`, '');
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
  if (checkpointFile) rmSync(checkpointFile, { force: true });
  await pool.close();
  console.log(report);
  console.log(`eval:ranker: report in ${dir} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
}
