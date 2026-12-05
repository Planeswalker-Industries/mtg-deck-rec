import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { bandOf, BRACKET_BANDS, type BracketBand } from '@mtg/core/commander';
import type { Bracket } from '@mtg/core/contract';
import {
  ADD_POOL_SIZE,
  addMonths,
  bootstrapMean,
  colourBaseline,
  contentPrior,
  decksSinceRelease,
  empiricalBayesAlpha,
  fitContentPrior,
  fitLevel2Slope,
  identityBaselineDecks,
  identityBaselines,
  logit as priorLogit,
  RELEASE_SLICE_ARMS,
  RELEASE_SLICE_OLDER_HIDDEN,
  releaseSlice,
  shrunkInclusion,
  sigmoid,
  twoLevelPrior,
  type ContentPriorFit,
  type ContentPriorRow,
  type IdentityBaselines,
  type Level2Row,
  type ReleaseSliceArm,
  type SliceCardFacts,
  cardCategory,
  floorSigma,
  moveFeatures,
  needsState,
  SIGMA_FLOOR_CARDS,
  TRIGGER_COLUMNS,
  type MoveOptions,
  type NeedsState,
  curveShortfall,
  curveTargetsFor,
  deckAffinity,
  deckCurve,
  fitConditionalLogit,
  LEARNED_ADD_FEATURES,
  LEARNED_ADD_FEATURES_V2,
  learnedAddFeatures,
  learnedLinearScore,
  learnedV2Input,
  monthIndex,
  neutralRateLogits,
  rateLogits,
  type LearnedAddInput,
  type LearnedRanker,
  type LearnedV2Params,
  linearScores,
  nearestDecks,
  neighbourIndex,
  neighbourVotes,
  parseEvalConfig,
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
} from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import { doesContent, loadScoringRows, readSnapshot, SNAPSHOT_VERSION, type Snapshot, type SnapshotContent } from '../lib/eval-snapshot';
import {
  commanderMeanState,
  deckNeedsState,
  deckResidual,
  deckView,
  denseFixed,
  depthOf,
  fitNeeds,
  fixedInputs,
  FULL_NEEDS,
  meanDeckView,
  meanProfile,
  MIN_TAG_CARDS,
  needsColumns,
  NEEDS_FITS,
  NEEDS_HIDING_MIX,
  NEEDS_LAMBDA_PER_ROW,
  NEEDS_TOP_K,
  profileDistance,
  SIGMA_SHARE,
  type NeedsDeckView,
  type NeedsFit,
  type NeedsFitName,
  type NeedsWorld,
} from '../lib/tag-needs-fit';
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
 * `--dump <dir>` also writes the fit and held-out feature matrices, for comparing other learners offline. Reads only.
 */

/** The month after which decks are held out: two months of decks before today's data, many thousands of them. */
const DEFAULT_HELD_AFTER = '2026-09';
/** Fit-set decks: about 2 million candidate rows, plenty for ~35 weights, and within memory. */
const DEFAULT_FIT_DECKS = 2000;
/** Held-out decks graded: a ±0.5-point interval on recall at the deck-to-deck spread seen in eval:holdout. */
const DEFAULT_EVAL_DECKS = 10000;
/**
 * Held-out TopDeck decks graded as their own row (T119): tournament decks as a bracket-5 answer key, a side check beside
 * the player decks, so fewer of them (about a ±0.25-point interval at the dev half's spread).
 */
const DEFAULT_TOPDECK_EVAL_DECKS = 2000;
const TOPDECK_EVAL_SALT = 'ranker-eval-topdeck';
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
/** The needs dry run's graded decks: the plan's 500, enough for a stable per-candidate time. */
const DRY_RUN_DECKS = 500;
/** Candidates timed per deck: about the learned arms' candidate set (today's pool plus three sources of 300). */
const DRY_RUN_CANDIDATES = 1000;
/** The dry run's draw of candidates per deck. */
const DRY_RUN_SALT = 'needs-dry-run';
/** Owner, 2026-12-04: check in before Task 3 only if the stored model would pass this size. */
const MAX_STORED_MODEL_GB = 12;
/** Owner, 2026-12-04: check in before Task 3 only if computing the model on production would need more RAM than this. */
const MAX_PRODUCTION_RAM_GB = 16;
const BYTES_PER_GB = 1024 ** 3;
const BYTES_PER_MB = 1024 ** 2;
const BYTES_PER_KB = 1024;
const BYTES_PER_DOUBLE = 8;
/** A sparse weight stored in binary: a 4-byte column index beside its 8-byte value. */
const BYTES_PER_SPARSE_ENTRY = 12;
/** A sparse weight in jsonb text: an index, a value printed to full precision and the separators. */
const JSON_BYTES_PER_ENTRY = 26;
/** A tag's uuid as jsonb text, quotes and comma included. */
const JSON_BYTES_PER_UUID = 39;
const MICROSECONDS_PER_MS = 1000;
/** Features that are the same for every candidate of a deck: they rank nothing alone, so they get no "alone" row. */
const CONSTANT_IN_DECK = new Set<string>(['commander decks (log)']);
/**
 * `--release-slices` (T119 step 1b): the release months graded by default. July and September were minor products, too
 * small; November is too recent for any graded decks (design, "Release slices").
 */
const DEFAULT_RELEASE_SLICE_MONTHS = ['2026-04', '2026-06', '2026-08', '2026-10'];
/**
 * Graded decks per slice and arm: about a ±1-point interval on new-card recall at the hold-out's deck-to-deck spread, and
 * seven slice arms in about five hours. `--eval-decks` overrides it.
 */
const DEFAULT_SLICE_EVAL_DECKS = 3000;
/** The draw of each slice's graded sample: its own salt, apart from the hold-out's. */
const SLICE_EVAL_SALT = 'ranker-slice-eval';
/**
 * p_content's training cards: first printed in this many months before the slice's cutoff, so the content prior learns
 * what a new card's rate looks like, not what decades of an old staple's popularity look like (plan, Claude's calls).
 */
const CONTENT_PRIOR_TRAIN_MONTHS = 12;
/**
 * Commanders whose rows train p_content and level 2's α and slope, and whose mean decks the mean need averages over:
 * those with at least this many base decks. Below it a commander's rate is mostly noise and its mean deck unsteady.
 */
const PRIOR_KEY_MIN_DECKS = 50;
/**
 * A card's mean Δshortfall_cmdr is averaged over this many commanders drawn by base decks (with replacement), an unbiased
 * estimate of the deck-weighted mean at a fraction of the cost of every commander (2,059 had 50+ base decks before
 * 2026-08).
 */
const MEAN_SHORTFALL_KEYS = 300;
/** The draw of those commanders: its own salt. */
const MEAN_KEYS_SALT = 'prior-mean-keys';

// ---------------------------------------------------------------------------------------------------------------------
// Snapshot

/**
 * The "cares" tags (T119, owner 2026-12-03): Tagger's payoff tags outside `public.functional_tags`, chosen here for step
 * 1: the subtrees of these roots, slugs matching `CARES_SLUG_PATTERN`, and the ability words. The deny list applies to
 * them as it does to the functional tags; `EXCLUDED_SLUG_PATTERN` to both. The 20-card floor is the fit's.
 */
const CARES_ROOT_SLUGS = ['triggered-ability'];
/** `*-matters` (and `pp-counters-matter`), `*fall`, `*-doubler`, `*-increaser`, `synergy-*` and `typal-*`. */
const CARES_SLUG_PATTERN = '(-matters?|fall|-doubler|-increaser)$|^(synergy|typal)-';
/** Ability words (Comprehensive Rules 207.2c) as Tagger slugs. They have no common parent, so they're listed. */
const ABILITY_WORD_SLUGS = [
  'adamant',
  'addendum',
  'alliance',
  'battalion',
  'bloodrush',
  'celebration',
  'channel',
  'chroma',
  'cohort',
  'constellation',
  'converge',
  'coven',
  'delirium',
  'descend',
  'domain',
  'eerie',
  'eminence',
  'enrage',
  'fateful-hour',
  'fathomless-descent',
  'ferocious',
  'flurry',
  'formidable',
  'grandeur',
  'hellbent',
  'heroic',
  'imprint',
  'inspired',
  'kinship',
  'landfall',
  'lieutenant',
  'magecraft',
  'metalcraft',
  'morbid',
  'pack-tactics',
  'paradox',
  'parley',
  'radiance',
  'raid',
  'rally',
  'revolt',
  'spell-mastery',
  'strive',
  'survival',
  'sweep',
  'threshold',
  'undergrowth',
  'valiant',
  'void',
];
/** Tags that name a printing cycle or an errata, not what a card does or cares about. */
const EXCLUDED_SLUG_PATTERN = '^(cycle-|type-errata)';

async function loadContent(sql: Sql): Promise<SnapshotContent> {
  const kept = await sql<{ id: string; slug: string; does: boolean }[]>`
    with denied as (
      select distinct tc.descendant_id as tag_id
      from public.app_config cfg
      cross join lateral jsonb_array_elements_text(cfg.value -> 'tagIds') r(id)
      join public.tag_closure tc on tc.ancestor_id = r.id::uuid
      where cfg.key = 'functional_tag_denied_roots'
    ), roots as (
      select tc.descendant_id as tag_id
      from public.tag_closure tc
      join public.tags r on r.id = tc.ancestor_id
      where r.slug = any(${CARES_ROOT_SLUGS})
    ), does as (select tag_id from public.functional_tags)
    select t.id::text as id, t.slug, t.id in (select tag_id from does) as does
    from public.tags t
    where not t.disabled and t.deleted_at is null and t.slug !~ ${EXCLUDED_SLUG_PATTERN}
      and (
        t.id in (select tag_id from does)
        or (t.id not in (select tag_id from denied)
            and (t.id in (select tag_id from roots) or t.slug ~ ${CARES_SLUG_PATTERN} or t.slug = any(${ABILITY_WORD_SLUGS})))
      )
    order by (t.id in (select tag_id from does)) desc, t.slug
  `;
  const ids = kept.map((t) => t.id);
  const [tagRows, closureRows, textRows] = await Promise.all([
    sql<{ card_id: number; tags: string[] }[]>`
      select x.card_id, array_agg(distinct x.tag_id::text) as tags
      from (
        select ct.card_id, tc.ancestor_id as tag_id
        from public.card_tags ct
        join public.tag_closure tc on tc.descendant_id = ct.tag_id
        union all
        select ct.card_id, ct.tag_id from public.card_tags ct
      ) x
      where x.tag_id = any(${ids}::uuid[])
      group by x.card_id
    `,
    sql<{ ancestor: string; descendant: string }[]>`
      select tc.ancestor_id::text as ancestor, tc.descendant_id::text as descendant
      from public.tag_closure tc
      where tc.ancestor_id <> tc.descendant_id and tc.ancestor_id = any(${ids}::uuid[]) and tc.descendant_id = any(${ids}::uuid[])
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
  const tagIndex = new Map(ids.map((id, i) => [id, i]));
  const cardTags = new Map<number, number[]>();
  for (const r of tagRows)
    cardTags.set(
      r.card_id,
      r.tags.flatMap((t) => tagIndex.get(t) ?? []).sort((a, b) => a - b),
    );
  const family = ids.map(() => new Set<number>());
  for (const r of closureRows) {
    const a = tagIndex.get(r.ancestor);
    const d = tagIndex.get(r.descendant);
    if (a === undefined || d === undefined) continue;
    family[a]?.add(d);
    family[d]?.add(a);
  }
  return {
    tagIds: ids,
    tagSlugs: kept.map((t) => t.slug),
    tagKind: kept.map((t) => (t.does ? 'does' : 'cares')),
    tagFamily: family.map((f) => [...f].sort((a, b) => a - b)),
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
 * The settled model's ablations (T119, Task 4): each drops or changes one choice of `FULL_NEEDS`, with its own fit
 * (`NEEDS_FITS`), its three needs columns and its arm, named by the label.
 */
const NEEDS_ABLATIONS = [
  { fit: 'withTriggers', label: 'with trigger families' },
  { fit: 'does', label: 'does tags only' },
  { fit: 'unconstrained', label: 'unconstrained B' },
  { fit: 'withCurve', label: 'with curve columns' },
  { fit: 'noMix', label: 'B on the hold-out hiding alone' },
  { fit: 'dense', label: 'dense B' },
  { fit: 'topdeck', label: 'B with TopDeck decks' },
] as const satisfies readonly { fit: NeedsFitName; label: string }[];
/** An ablation's three needs columns, named by its label. */
const ablationColumns = <const L extends string>(label: L) =>
  [
    { name: `Δshortfall, ${label}`, family: 'needsAblation' },
    { name: `Δsurplus, ${label}`, family: 'needsAblation' },
    { name: `need created, ${label}`, family: 'needsAblation' },
  ] as const;
/**
 * The content prior's variants (T119 step 1b, release slices only): the commander rate it gives, per ablation. Each
 * replaces v2's commander rate and its × decks in its arm. "p_content" shrinks the commander rate straight toward
 * p_content (one level); the others are the two levels, level 2 moved by the need term (b reused from p_content), by
 * nothing (the plain global rate) or by its own slope b₂; the last is the need term's two levels under the fit with the
 * commander trigger families (settled out in Task 4, so this arm turns them on).
 */
const PRIOR_VARIANTS = [
  { id: 'content', label: 'p_content', fit: 'full' },
  { id: 'need', label: 'two levels', fit: 'full' },
  { id: 'plain', label: 'two levels, plain global', fit: 'full' },
  { id: 'free', label: 'two levels, free slope', fit: 'full' },
  { id: 'triggers', label: 'two levels, with trigger families', fit: 'withTriggers' },
] as const satisfies readonly { id: string; label: string; fit: NeedsFitName }[];
type PriorVariant = (typeof PRIOR_VARIANTS)[number]['id'];
/** A variant's two columns, named by its label. */
const priorColumns = <const L extends string>(label: L) =>
  [
    { name: `plan rate (logit), ${label}`, family: 'prior' },
    { name: `plan rate × decks, ${label}`, family: 'prior' },
  ] as const;
/** The hand-made curve gap's fitted weight in learned v2's search (design, "Why"; `ranker-2026-12-03T23-22-55-232Z.md`). */
const HAND_CURVE_GAP_WEIGHT = -0.187;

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
  // T119's control: the card's kept tags (does and cares, parents included). Δshortfall sums over tags, so it grows with
  // how many a card carries; without this, "well tagged" could pass for "needed".
  { name: 'tag count', family: 'tagCount' },
  // T119: the deck's needs in tag space, for adding the card (`@mtg/core/scoring` `moveFeatures`).
  { name: 'Δshortfall', family: 'needs' },
  { name: 'Δsurplus', family: 'needs' },
  { name: 'need created', family: 'needs' },
  // Its ablations. Fixed ŷ creates no need; self-feedback doesn't change need created (it reads tags outside the card's
  // own), so that arm reuses the model's column.
  { name: 'Δshortfall, fixed ŷ', family: 'needsFixed' },
  { name: 'Δsurplus, fixed ŷ', family: 'needsFixed' },
  { name: 'Δshortfall, self-feedback', family: 'needsSelf' },
  { name: 'Δsurplus, self-feedback', family: 'needsSelf' },
  ...NEEDS_ABLATIONS.flatMap((a) => ablationColumns(a.label)),
  // T119 step 1b: the commander rate under the content prior, per variant. Written only in release slices, 0 elsewhere.
  ...PRIOR_VARIANTS.flatMap((v) => priorColumns(v.label)),
] as const;
type Family = (typeof FEATURES)[number]['family'];
type FeatureName = (typeof FEATURES)[number]['name'];
/** T119's families: the needs columns and their control. */
const NEEDS_FAMILIES = new Set<Family>(['tagCount', 'needs', 'needsFixed', 'needsSelf', 'needsAblation']);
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
interface ModelSpec {
  name: string;
  families: readonly Family[];
  /** Single columns beyond the families'. */
  features?: readonly FeatureName[];
}
const MODELS: ModelSpec[] = [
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
];

/**
 * T119's deck-conditioning test. The bar is the strongest servable ranker that already reads the deck: v2's features
 * (what the app serves) plus the deck tag profile and the tag count. Each needs arm adds one set of needs columns to it.
 * The neighbour vote reads raw third-party decklists at request time, which the decklist rule forbids, so its arm is
 * information only.
 */
const NEEDS_BASELINE = 'needs: baseline (v2 + deck tag profile + tag count)';
const NEEDS_ARM = 'needs: + needs';
const NEEDS_VOTE_ARM = 'needs: + needs + neighbour vote (info, not servable)';
const NEEDS_BASELINE_FEATURES: readonly FeatureName[] = [...LEARNED_ADD_FEATURES_V2, 'deck tag profile', 'tag count'];
/** An ablation's arm: the baseline and its three needs columns. */
const ablationArm = (label: string): ModelSpec => ({
  name: `needs: + needs, ${label}`,
  families: [],
  features: [
    ...NEEDS_BASELINE_FEATURES,
    ...(['Δshortfall', 'Δsurplus', 'need created'] as const).map((c) => `${c}, ${label}` as FeatureName),
  ],
});
const NEEDS_TOPDECK_ARM = 'needs: + needs, B with TopDeck decks';
const NEEDS_NO_MIX_ARM = 'needs: + needs, B on the hold-out hiding alone';
/**
 * Every needs arm is fitted on the mixed fit set: the fit-set decks each cut to a level of `NEEDS_HIDING_MIX` (the
 * hold-out's hiding alone included), the baseline too, so they compare fairly.
 */
const NEEDS_MODELS: ModelSpec[] = [
  { name: NEEDS_BASELINE, families: [], features: NEEDS_BASELINE_FEATURES },
  { name: NEEDS_ARM, families: ['needs'], features: NEEDS_BASELINE_FEATURES },
  { name: 'needs: + needs, fixed ŷ', families: ['needsFixed'], features: NEEDS_BASELINE_FEATURES },
  { name: 'needs: + needs, self-feedback on', families: ['needsSelf'], features: [...NEEDS_BASELINE_FEATURES, 'need created'] },
  // Which needs column carries the lift: without the surplus, and the shortfall alone.
  { name: 'needs: + needs, no Δsurplus', families: [], features: [...NEEDS_BASELINE_FEATURES, 'Δshortfall', 'need created'] },
  { name: 'needs: + Δshortfall only', families: [], features: [...NEEDS_BASELINE_FEATURES, 'Δshortfall'] },
  { name: NEEDS_VOTE_ARM, families: ['needs', 'vote'], features: NEEDS_BASELINE_FEATURES },
  ...NEEDS_ABLATIONS.map((a) => ablationArm(a.label)),
];
/** The arms the partial-deck rows grade, as pairs against the baseline. */
const PARTIAL_PAIRS = [
  [NEEDS_BASELINE, NEEDS_ARM],
  [NEEDS_BASELINE, NEEDS_NO_MIX_ARM],
] as const;
const PARTIAL_ARMS = new Set<string>(PARTIAL_PAIRS.flat());
/**
 * The blind side-by-side review (T119, Task 5): the owner compares the baseline's top list with the settled needs
 * arm's, unlabelled, on decks drawn by a stable draw on the deck's id, an equal share per band. It rewards a different
 * but better pick, which recall can't. Only decks whose two lists differ are drawn (owner, 2026-12-04): a tie can't
 * favour either side, and the lists share about 19 of 20 cards.
 */
const REVIEW_ARMS = [NEEDS_BASELINE, NEEDS_ARM] as const;
const REVIEW_SALT = 'ranker-review';
/** Which list shows as A, per deck, by its own stable draw, so neither arm sits on one side. */
const REVIEW_ORDER_SALT = 'ranker-review-order';
/** A fair coin: half the decks show the baseline as A. */
const REVIEW_FLIP_SHARE = 0.5;
const NEEDS_MODEL_NAMES = new Set(NEEDS_MODELS.map((m) => m.name));
/** Every fitted model: the learned ladder, then the needs arms. */
const ALL_MODELS = [...MODELS, ...NEEDS_MODELS];

/**
 * Each set of needs columns: the fit it reads, the move options and its columns. Every set is computed for every case,
 * the partial-deck rows and the mixed fit set's cut decks included, since every needs arm is fitted on that fit set.
 */
interface NeedsFeatureSet {
  fit: NeedsFitName;
  options: MoveOptions;
  shortfall: FeatureName;
  surplus: FeatureName;
  created: FeatureName | null;
}
const NEEDS_FEATURE_SETS: NeedsFeatureSet[] = [
  { fit: 'full', options: {}, shortfall: 'Δshortfall', surplus: 'Δsurplus', created: 'need created' },
  { fit: 'full', options: { fixedNeeds: true }, shortfall: 'Δshortfall, fixed ŷ', surplus: 'Δsurplus, fixed ŷ', created: null },
  {
    fit: 'full',
    options: { selfFeedback: true },
    shortfall: 'Δshortfall, self-feedback',
    surplus: 'Δsurplus, self-feedback',
    created: null,
  },
  ...NEEDS_ABLATIONS.map((a) => ({
    fit: a.fit,
    options: {},
    shortfall: `Δshortfall, ${a.label}` as const,
    surplus: `Δsurplus, ${a.label}` as const,
    created: `need created, ${a.label}` as const,
  })),
];
/**
 * The surplus diagnostic: per graded deck, the mean within-deck z of its hidden candidates on these columns, by quartile
 * of the deck's distance from its commander's profile. If the hierarchy block reads a deck's own lean as surplus, the
 * constrained Δsurplus rises with distance and the unconstrained one doesn't.
 */
const SURPLUS_DIAGNOSTIC: readonly FeatureName[] = ['Δshortfall', 'Δsurplus', 'Δshortfall, unconstrained B', 'Δsurplus, unconstrained B'];
/** Distance quartiles for the surplus diagnostic. */
const DISTANCE_QUARTILES = 4;
/** Needs columns that get an "alone" row: the model's and the control; the ablations' would only repeat them. */
const ALONE_NEEDS = new Set<string>(['tag count', 'Δshortfall', 'Δsurplus', 'need created']);
/** Features where less is better, ranked lowest first when alone: a card that overfills the deck. */
const LOWER_IS_BETTER = new Set<string>(['Δsurplus']);
/**
 * The partial-deck rows: graded decks cut to these shares of their nonland cards (the hold-out's hidden cards first,
 * then random others). Real Adds run on decks 30–90 cards complete; recall stays over the hold-out's hidden cards.
 */
const PARTIAL_COMPLETENESS = [0.75, 0.5] as const;
/** The draw of each partial deck's extra hidden cards: its own salt, apart from the hold-out's. */
const PARTIAL_SALT = 'needs-partial';
/** Which level of `NEEDS_HIDING_MIX` each fit-set deck is cut to for the mixed fit set: its own salt. */
const FIT_DEPTH_SALT = 'needs-fit-depth';
/** The echo guard grades decks at or above this quantile of distance from their commander's mean base tag profile. */
const ECHO_GUARD_QUANTILE = 0.75;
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
  /** T119's needs fits, from the base. */
  needs: NeedsContext;
  /** A release slice's content prior (T119 step 1b), from its base; null elsewhere. */
  prior: SlicePriors | null;
}

/** One needs fit and the columns it reads. */
interface NeedsVariant {
  world: NeedsWorld;
  fit: NeedsFit;
}

type NeedsVariants = Record<NeedsFitName, NeedsVariant>;
type NeedsFits = Record<NeedsFitName, NeedsFit>;

interface NeedsContext {
  /** The settled fit always; the others where a run grades them (a release slice fits only what its arms read). */
  variants: { full: NeedsVariant } & Partial<NeedsVariants>;
  /** The needs columns this run writes: every set, or a release slice's own. */
  sets: readonly NeedsFeatureSet[];
  /** The base's pooled tag profile over the model's columns: the echo guard's profile for a commander with no base decks. */
  globalProfile: Float64Array;
}

type Band = BracketBand;

function buildWorld(
  data: Data,
  content: SnapshotContent,
  brackets: BracketData,
  base: readonly EvalDeck[],
  settings: Settings,
  nearDuplicate: number,
  needs: NeedsContext,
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
    needs,
    prior: null,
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
  /** The commander's mean base tag profile over the needs model's columns, for the echo guard. */
  needsProfile: Float64Array;
  /** A release slice's commander mean deck per prior fit (Δshortfall_cmdr's deck); null outside the slices. */
  priorStates: Map<NeedsFitName, NeedsState> | null;
}

function keyContext(world: World, key: string, commanderIds: number[]): KeyContext {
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
    needsProfile: (() => {
      const own = world.trainingDecks.get(key) ?? [];
      return own.length > 0 ? meanProfile(world.needs.variants.full.world, own) : world.needs.globalProfile;
    })(),
    priorStates: world.prior ? new Map(world.prior.fits.map((fit) => [fit, commanderState(world, fit, key, commanderIds)])) : null,
  };
}

/**
 * How one deck is cased beyond the hold-out's default:
 * - `completeness` cuts a partial deck (T119);
 * - `hidden` replaces the hold-out's draw (a release slice's new cards and older ones);
 * - `alsoCandidates` joins the candidates (a slice's new cards, which no base deck ranks yet);
 * - `lean` skips today's list and the app's features, which only the hold-out grades.
 */
interface CaseOptions {
  completeness?: number;
  hidden?: readonly number[];
  alsoCandidates?: readonly number[];
  lean?: boolean;
}

/** One graded deck: its hidden cards, today's ranking, the candidates and their features. */
interface DeckCase {
  deck: EvalDeck;
  hidden: number[];
  /** The cards the ranking sees: the deck less its hidden cards (and a partial deck's extra ones). */
  visible: number[];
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
  app: { ids: number[]; inputs: LearnedAddInput[]; features: Float32Array; todayTotals: Float64Array };
}

/**
 * One deck's candidates and features. The bracket asked is the one estimated from the visible cards, except for a graded
 * deck in the bracket test (`askDeclared`), where the author's declared bracket stands for the one a player asks for (it
 * was set with the hidden cards in the deck, as a player's target is set with the cards still to add). The fit set always
 * asks the estimate, so the exported weights are fitted as the gate grades them.
 *
 * `completeness` makes a partial deck (T119): random other nonland cards are hidden too, down to that share of the
 * deck's nonland cards. They're never candidates, so recall stays over the hold-out's hidden cards, and today's list and
 * the app's features are skipped (the partial rows grade the needs arms only).
 */
function deckCase(world: World, ctx: KeyContext, deck: EvalDeck, askDeclared: boolean, options: CaseOptions = {}): DeckCase | null {
  const { data, settings, content, brackets } = world;
  const e = settings.eval;
  const { completeness } = options;
  const nonland = deck.cardIds.filter((id) => data.nonland.has(id));
  if (nonland.length < e.hiddenCards) return null;
  const hidden = options.hidden ? [...options.hidden] : sample(nonland, e.hiddenCards, seededRandom(seedFor(e.seed, HIDE_SALT, deck.id)));
  const hiddenSet = new Set(hidden);
  const partial = completeness !== undefined;
  const lean = partial || options.lean === true;
  const extra = new Set<number>();
  if (partial) {
    const rest = nonland.filter((id) => !hiddenSet.has(id));
    const count = Math.max(0, rest.length - Math.round(completeness * nonland.length));
    for (const id of sample(rest, count, seededRandom(seedFor(e.seed, `${PARTIAL_SALT}-${completeness}`, deck.id)))) extra.add(id);
  }
  const visible = deck.cardIds.filter((id) => !hiddenSet.has(id) && !extra.has(id));
  const taken = new Set([...deck.commanderIds, ...visible]);
  const held = (id: number) => taken.has(id);
  /** What may not be a candidate: the deck's own cards, and a partial deck's extra hidden ones. */
  const unavailable = partial ? new Set([...taken, ...extra]) : taken;
  const model = ctx.model;

  const estimated = estimateDeck({ ...deck, cardIds: visible }, data, brackets);
  const declared = data.declaredBrackets.get(deck.id) ?? null;
  const bracket = (askDeclared && declared !== null ? declared : estimated) as Bracket;
  const asked = { bracket, month: deck.month };
  const todaySuggestions = lean ? [] : suggestedAdds(deck, visible, model, settings, data, asked);
  const todayAll = todaySuggestions.map((s) => s.card.id as number);
  const todayTotal = new Map(todaySuggestions.map((s) => [s.card.id as number, s.score.total]));
  const today = todayAll.filter((id) => data.nonland.has(id));

  // Candidates: today's pool, then the other sources.
  const candidates: number[] = [];
  const seen = new Set<number>();
  const push = (id: number) => {
    if (seen.has(id) || unavailable.has(id) || !data.nonland.has(id) || !eligibleCandidate(data.cards.get(id), model.mask)) return;
    seen.add(id);
    candidates.push(id);
  };
  let pooled = 0;
  for (const id of model.ordered) {
    if (pooled >= ADD_POOL_SIZE) break;
    if (unavailable.has(id)) continue;
    pooled++;
    push(id);
  }
  for (const id of model.colours.slice(0, COLOUR_CANDIDATES)) push(id);
  const affinity = model.affinityFor(
    visible,
    settings.scoring.affinity.neighbours,
    (id) => !unavailable.has(id) && eligibleCandidate(data.cards.get(id), model.mask),
  );
  for (const id of affinity?.neighbours ?? []) push(id);
  const near = nearestDecks(ctx.neighbours, visible, VOTE_NEIGHBOURS, { cards: deck.cardIds, jaccard: world.nearDuplicate });
  const voted = neighbourVotes(ctx.neighbours, near, unavailable);
  for (const id of voted.slice(0, VOTE_CANDIDATES)) push(id);
  for (const id of ctx.similarCandidates) push(id);
  for (const id of options.alsoCandidates ?? []) push(id);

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
  writeNeedsColumns(world, deck, visible, candidates, features);
  writePriorColumns(world, ctx, candidates, features, confidence);
  // The app's features over today's nonland list, exactly as rankAdds builds them: unknown rates at the list's median.
  const appNeutral = neutralRateLogits(
    today.flatMap((id) => {
      const known = rateLogits(model.rates(id));
      return known ? [known] : [];
    }),
  );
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
    };
  });
  const appFeatures = new Float32Array(today.length * APP_DIMS);
  writeAppFeatures(world, appInputs, appFeatures, bracket);
  const app = {
    ids: today,
    inputs: appInputs,
    features: appFeatures,
    todayTotals: Float64Array.from(today, (id) => todayTotal.get(id) ?? Number.NaN),
  };
  return { deck, hidden, visible, today, todayAll, candidates, features, declared, estimated, inputs, app };
}

/**
 * T119's columns: the tag count, and per needs feature set, adding each candidate to the visible deck against that fit's
 * needs (B, σ and N from the base).
 */
function writeNeedsColumns(
  world: World,
  deck: EvalDeck,
  visible: readonly number[],
  candidates: readonly number[],
  features: Float32Array,
): void {
  const set = (row: number, name: FeatureName, v: number) => {
    features[row * DIMS + IX[name]] = Number.isFinite(v) ? v : 0;
  };
  const kept = world.needs.variants.full.world.columns.cardColumns;
  candidates.forEach((id, row) => set(row, 'tag count', kept.get(id)?.length ?? 0));
  const states = new Map<NeedsFitName, NeedsState>();
  for (const s of world.needs.sets) {
    const variant = world.needs.variants[s.fit];
    if (!variant) continue;
    const state = states.get(s.fit) ?? deckNeedsState(variant.world, variant.fit, deck, visible);
    states.set(s.fit, state);
    const cardColumns = variant.world.columns.cardColumns;
    candidates.forEach((id, row) => {
      const m = moveFeatures(state, { kind: 'add', card: cardColumns.get(id) ?? [] }, s.options);
      set(row, s.shortfall, m.shortfallDelta);
      set(row, s.surplus, m.surplusDelta);
      if (s.created) set(row, s.created, m.needCreated);
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The content prior (T119 step 1b, release slices)

/** One needs fit's content prior for a release slice: every weight, α and slope from the slice's base. */
interface PriorModel {
  fit: NeedsFitName;
  content: ContentPriorFit;
  /** The colour baselines p_content reads: each identity's mean over the training cards. */
  baselines: IdentityBaselines;
  /** Level 1's α (the global rate toward p_content at the card's mean need). */
  alpha1: number;
  /** The "p_content" variant's one level: the commander rate straight toward p_content. */
  alphaContent: number;
  /** Level 2's α per slope: the need term (p_content's b), none (the plain global rate), the free slope b₂. */
  alpha2: { need: number; plain: number; free: number };
  slope2: number;
  /** A card's mean Δshortfall_cmdr over the sampled commanders, memoised. */
  meanShortfall: (cardId: number) => number;
  /** For the report. */
  facts: { trainingCards: number; trainedFrom: string; rows: number; keys: number; sampledKeys: number };
}

/** A release slice's content prior: the fits it reads, each one's model, and the commander mean decks it caches. */
interface SlicePriors {
  fits: readonly NeedsFitName[];
  models: Map<NeedsFitName, PriorModel>;
  /** Per fit, the mean-deck states of the commanders with `PRIOR_KEY_MIN_DECKS` base decks (the rest are built per key). */
  states: Map<NeedsFitName, Map<string, NeedsState>>;
  /** Per fit, the base's mean deck, for a commander with no base decks of its own. */
  fallback: Map<NeedsFitName, NeedsDeckView>;
}

/** The share of a commander's base decks in each band, or the base's for a commander with none. */
function bandShares(world: World, key: string): number[] {
  const a = world.training.aggregates.get(key);
  const counts: readonly number[] = a && a.decks > 0 ? a.bands : (world.training.globalBandDecks ?? BRACKET_BANDS.map(() => 1));
  const total = counts.reduce((sum, n) => sum + n, 0);
  return counts.map((n) => (total > 0 ? n / total : 1 / counts.length));
}

/** A commander's mean base deck under one fit: cached for the prior's commanders, built for any other. */
function commanderState(world: World, fit: NeedsFitName, key: string, commanderIds: number[]): NeedsState {
  const prior = world.prior;
  const variant = world.needs.variants[fit];
  if (!prior || !variant) throw new Error(`eval:ranker: no "${fit}" fit for the content prior.`);
  const cached = prior.states.get(fit)?.get(key);
  if (cached) return cached;
  const fallback = prior.fallback.get(fit);
  if (!fallback) throw new Error(`eval:ranker: no mean deck for the "${fit}" fit.`);
  return commanderMeanState(
    variant.world,
    variant.fit,
    { key, commanderIds },
    world.trainingDecks.get(key) ?? [],
    bandShares(world, key),
    fallback,
  );
}

/** Δshortfall of adding the card to a deck state, under one fit's columns. */
function cardShortfall(world: World, fit: NeedsFitName, state: NeedsState, cardId: number): number {
  const columns = world.needs.variants[fit]?.world.columns.cardColumns;
  return moveFeatures(state, { kind: 'add', card: columns?.get(cardId) ?? [] }).shortfallDelta;
}

/** Level 1's counts: the card's base decks over the decks its colours allow, since its release. */
function globalCounts(world: World, cardId: number): { decksWith: number; decks: number } {
  const b = world.training.baseline.get(cardId);
  if (b) return { decksWith: b.decksWith, decks: b.eligibleDecks };
  const facts = world.data.facts.get(cardId) ?? { identity: 0, releaseMonth: null };
  return { decksWith: 0, decks: identityBaselineDecks(world.training.identityMonths, facts) };
}

/** Level 2's counts: the card's base decks under this commander, over its decks since the card's release. */
function commanderCounts(world: World, key: string, cardId: number): { decksWith: number; decks: number } {
  const a = world.training.aggregates.get(key);
  if (!a) return { decksWith: 0, decks: 0 };
  const decksWith = decksWithOf(a.cards.get(cardId) ?? 0);
  return { decksWith, decks: Math.max(decksSinceRelease(a.months, world.data.facts.get(cardId)?.releaseMonth ?? null), decksWith) };
}

/** A training row: a commander–card count, its need there, the card's mean need and baseline, and its shrunk global rate. */
interface PriorRow extends ContentPriorRow, Level2Row {}

/**
 * One fit's content prior from the slice's base (`world` is built on it):
 * - p_content on commander–card rows of the training cards (first printed in the `CONTENT_PRIOR_TRAIN_MONTHS` before the
 *   cutoff, the month after `baseThrough`), under every commander with `PRIOR_KEY_MIN_DECKS` base decks;
 * - α₁ on the training cards' global counts, toward p_content at each card's mean need;
 * - b₂ and the αs of level 2 and of the "p_content" variant on the same commander–card rows.
 */
function buildPriorModel(world: World, fit: NeedsFitName, baseThrough: string, sliceId: string): PriorModel {
  const { data, training } = world;
  const prior = world.prior;
  if (!prior) throw new Error('eval:ranker: the content prior needs a release slice.');
  const identityOf = (id: number) => data.cards.get(id)?.colorIdentity ?? 0;
  const allows = (identity: number, id: number) => (identityOf(id) & ~identity) === 0;

  const cache = new Map<string, NeedsState>();
  prior.states.set(fit, cache);
  const keys = [...training.aggregates]
    .filter(([, a]) => a.decks >= PRIOR_KEY_MIN_DECKS)
    .map(([key, a], index) => {
      const state = commanderState(
        world,
        fit,
        key,
        a.commanders.map((c) => c.id),
      );
      cache.set(key, state);
      return { index, a, state };
    });

  // The commanders the mean need averages over: drawn by base decks, with replacement, each draw one unit of weight.
  const random = seededRandom(seedFor(world.settings.eval.seed, MEAN_KEYS_SALT, `${sliceId}:${fit}`));
  const totalDecks = keys.reduce((sum, k) => sum + k.a.decks, 0);
  const draws = new Map<number, number>();
  for (let i = 0; i < MEAN_SHORTFALL_KEYS && keys.length > 0; i++) {
    let r = random() * totalDecks;
    let j = 0;
    while (j < keys.length - 1 && r >= (keys[j]?.a.decks ?? 0)) r -= keys[j++]?.a.decks ?? 0;
    draws.set(j, (draws.get(j) ?? 0) + 1);
  }
  const sampled = [...draws].flatMap(([j, weight]) => {
    const k = keys[j];
    return k ? [{ ...k, weight }] : [];
  });
  const meanOf = (id: number, shortfall: (k: (typeof sampled)[number]) => number) => {
    let num = 0;
    let den = 0;
    for (const k of sampled) {
      if (!allows(k.a.identity, id)) continue;
      num += k.weight * shortfall(k);
      den += k.weight;
    }
    return den > 0 ? num / den : 0;
  };
  const means = new Map<number, number>();
  const meanShortfall = (id: number) => {
    let m = means.get(id);
    if (m === undefined) means.set(id, (m = meanOf(id, (k) => cardShortfall(world, fit, k.state, id))));
    return m;
  };

  const trainedFrom = addMonths(addMonths(baseThrough, 1), -CONTENT_PRIOR_TRAIN_MONTHS);
  const trainingCards = [...data.cards].flatMap(([id, card]) => {
    const month = data.facts.get(id)?.releaseMonth ?? null;
    return card.legal && data.nonland.has(id) && month !== null && month >= trainedFrom && month <= baseThrough ? [id] : [];
  });
  const baselines = identityBaselines(
    trainingCards.map((id) => ({ identity: identityOf(id), baseline: training.baseline.get(id)?.rate ?? 0 })),
  );

  const rows: PriorRow[] = [];
  const level1: { decksWith: number; decks: number; mean: number; baseline: number; from: number; to: number }[] = [];
  for (const id of trainingCards) {
    const release = data.facts.get(id)?.releaseMonth ?? null;
    const shortfalls = new Float64Array(keys.length);
    for (const k of keys) if (allows(k.a.identity, id)) shortfalls[k.index] = cardShortfall(world, fit, k.state, id);
    const mean = meanOf(id, (k) => shortfalls[k.index] ?? 0);
    means.set(id, mean);
    const baseline = colourBaseline(baselines, identityOf(id));
    const from = rows.length;
    for (const k of keys) {
      if (!allows(k.a.identity, id)) continue;
      const decksWith = decksWithOf(k.a.cards.get(id) ?? 0);
      const decks = Math.max(decksSinceRelease(k.a.months, release), decksWith);
      if (decks > 0) rows.push({ decksWith, decks, shortfall: shortfalls[k.index] ?? 0, baseline, meanShortfall: mean, global: 0 });
    }
    level1.push({ ...globalCounts(world, id), mean, baseline, from, to: rows.length });
  }

  const content = fitContentPrior(rows);
  const alpha1 = empiricalBayesAlpha(level1, (r) => contentPrior(content, r.mean, r.baseline));
  for (const r of level1) {
    const global = shrunkInclusion(r.decksWith, r.decks, contentPrior(content, r.mean, r.baseline), alpha1);
    for (let i = r.from; i < r.to; i++) {
      const row = rows[i];
      if (row) row.global = global;
    }
  }
  const slope2 = fitLevel2Slope(rows);
  const level2 = (slope: number) => (r: PriorRow) => sigmoid(priorLogit(r.global) + slope * (r.shortfall - r.meanShortfall));
  return {
    fit,
    content,
    baselines,
    alpha1,
    alphaContent: empiricalBayesAlpha(rows, (r) => contentPrior(content, r.shortfall, r.baseline)),
    alpha2: {
      need: empiricalBayesAlpha(rows, level2(content.b)),
      plain: empiricalBayesAlpha(rows, level2(0)),
      free: empiricalBayesAlpha(rows, level2(slope2)),
    },
    slope2,
    meanShortfall,
    facts: { trainingCards: trainingCards.length, trainedFrom, rows: rows.length, keys: keys.length, sampledKeys: sampled.length },
  };
}

/** A candidate's commander rate under each prior variant, for the deck's commander. */
function priorRates(world: World, ctx: KeyContext, cardId: number): Record<PriorVariant, number> {
  const prior = world.prior;
  if (!prior || !ctx.priorStates) throw new Error('eval:ranker: prior rates outside a release slice.');
  const identity = world.data.cards.get(cardId)?.colorIdentity ?? 0;
  const commander = commanderCounts(world, ctx.key, cardId);
  const global = globalCounts(world, cardId);
  const shortfalls = new Map<NeedsFitName, number>();
  const out = {} as Record<PriorVariant, number>;
  for (const v of PRIOR_VARIANTS) {
    const model = prior.models.get(v.fit);
    const state = ctx.priorStates.get(v.fit);
    if (!model || !state) throw new Error(`eval:ranker: no "${v.fit}" prior.`);
    let shortfall = shortfalls.get(v.fit);
    if (shortfall === undefined) shortfalls.set(v.fit, (shortfall = cardShortfall(world, v.fit, state, cardId)));
    const baseline = colourBaseline(model.baselines, identity);
    if (v.id === 'content') {
      out[v.id] = shrunkInclusion(
        commander.decksWith,
        commander.decks,
        contentPrior(model.content, shortfall, baseline),
        model.alphaContent,
      );
      continue;
    }
    const [slope, alpha2] =
      v.id === 'plain'
        ? [0, model.alpha2.plain]
        : v.id === 'free'
          ? [model.slope2, model.alpha2.free]
          : [model.content.b, model.alpha2.need];
    out[v.id] = twoLevelPrior({
      content: model.content,
      baseline,
      shortfall,
      meanShortfall: model.meanShortfall(cardId),
      global,
      commander,
      alpha1: model.alpha1,
      alpha2,
      level2Slope: slope,
    }).rate;
  }
  return out;
}

/** The prior columns (release slices only): each variant's commander rate as a logit, and that logit × decks, as v2's. */
function writePriorColumns(world: World, ctx: KeyContext, candidates: readonly number[], features: Float32Array, confidence: number): void {
  if (!world.prior || !ctx.priorStates) return;
  candidates.forEach((id, row) => {
    const rates = priorRates(world, ctx, id);
    for (const v of PRIOR_VARIANTS) {
      const l = logit(rates[v.id]);
      features[row * DIMS + IX[`plan rate (logit), ${v.label}`]] = Number.isFinite(l) ? l : 0;
      features[row * DIMS + IX[`plan rate × decks, ${v.label}`]] = Number.isFinite(l * confidence) ? l * confidence : 0;
    }
  });
}

/** A card's app features (`learnedAddFeatures`, the exported row's spec) with the bracket asked for set to `bracket`. */
const appFeaturesAt = (world: World, input: LearnedAddInput, bracket: number) =>
  learnedAddFeatures(input.v2 ? { ...input, v2: { ...input.v2, bracket } } : input, world.spec);

/** The app's features for today's list at `bracket`, row by row, as `rankAdds` computes them. */
function writeAppFeatures(world: World, inputs: readonly LearnedAddInput[], features: Float32Array, bracket: number): void {
  inputs.forEach((input, row) => features.set(appFeaturesAt(world, input, bracket), row * APP_DIMS));
}

/**
 * The v2 columns (the bracket tilt, Game Changers around the middle bracket, the commanders' own lean toward the band,
 * the card's age), taken from the app's own function at the bracket asked for, so the experiment and the export compute
 * them as the app serves them. The bracket test rewrites them for each bracket it asks.
 */
function writeBracketColumns(world: World, inputs: readonly LearnedAddInput[], features: Float32Array, bracket: number): void {
  inputs.forEach((input, row) => {
    const x = appFeaturesAt(world, input, bracket);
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

/**
 * Runs `visit` over every deck that can be graded, commander key by commander key, skipping the keys `skip` names
 * (graded before a checkpoint) and calling `afterKey` with each key done and the decks it graded.
 */
function forEachCase(
  world: World,
  decks: readonly EvalDeck[],
  visit: (c: DeckCase, ctx: KeyContext) => void,
  hooks: {
    skip?: ReadonlySet<string>;
    afterKey?: (key: string, graded: number) => void;
    askDeclared?: boolean;
    optionsFor?: (deck: EvalDeck) => CaseOptions;
  } = {},
): number {
  let graded = 0;
  for (const [key, group] of groupBy(decks, (d) => d.key)) {
    if (hooks.skip?.has(key)) continue;
    const ctx = keyContext(world, key, group[0]?.commanderIds ?? []);
    let here = 0;
    for (const deck of group) {
      const c = deckCase(world, ctx, deck, hooks.askDeclared ?? false, hooks.optionsFor?.(deck));
      if (!c) continue;
      here++;
      visit(c, ctx);
    }
    graded += here;
    hooks.afterKey?.(key, here);
  }
  return graded;
}

type FittedModel = ModelSpec & { columns: number[]; fit: LogitFit };

/** T119: per graded deck, what the deck-conditioning rows read. */
interface NeedsDeckRecord {
  key: string;
  /** The band of the deck's estimated bracket (visible cards). */
  band: Band;
  /** How far the visible deck's tag shares sit from its commander's mean base profile (`profileDistance`). */
  distance: number;
  /** Per needs arm, and per needs arm at a partial completeness (`partialLabel`), the deck's recall and deep recall. */
  recall: Record<string, number>;
  deep: Record<string, number | null>;
  /** How many of the baseline's top `recallAt` cards the settled needs arm's top list lacks (the review's lists). */
  topDiff?: number;
  /** Per `SURPLUS_DIAGNOSTIC` column, its hidden candidates' mean within-deck z; absent when none is a candidate. */
  hiddenZ?: Record<string, number>;
}

const partialLabel = (arm: string, completeness: number) => `${arm} @ ${pct(completeness)}`;

/** A run's progress: its fitted models, then the commander keys graded so far and their grades. */
interface Checkpoint {
  signature: string;
  fitGraded: number;
  models: FittedModel[];
  appRanker: LearnedRanker;
  doneKeys: Set<string>;
  evalGraded: number;
  grader: Grader;
  bracketGrades: BracketGrades;
  needsFits: NeedsFits;
  needsRecords: NeedsDeckRecord[];
  /** TopDeck's graded decks: its own pass after the player decks, with its own commander keys done. */
  topdeckDoneKeys: Set<string>;
  topdeckRecords: NeedsDeckRecord[];
  /** The review's decks so far (`--review`), kept per band to its share. */
  review: ReviewEntry[];
}

/** One deck of the blind review: what the page shows and, apart, which arm made which list. */
interface ReviewEntry {
  /** The stable draw that picked it: the lowest draws in each band are kept. */
  draw: number;
  deckId: string;
  key: string;
  band: Band;
  commanderIds: number[];
  visible: number[];
  /** Each `REVIEW_ARMS` arm's top `recallAt` cards, in rank order. */
  lists: Record<string, number[]>;
}

/** A band's share of the review's decks: an equal split, the remainder to the lower bands. */
function reviewQuota(total: number, band: Band): number {
  const i = BRACKET_BANDS.indexOf(band);
  return Math.floor(total / BRACKET_BANDS.length) + (i < total % BRACKET_BANDS.length ? 1 : 0);
}

/** Keeps the entry if its draw is among the lowest of its band, dropping the band's highest draw past its share. */
function keepForReview(review: ReviewEntry[], entry: ReviewEntry, total: number): void {
  const quota = reviewQuota(total, entry.band);
  if (quota === 0) return;
  const band = review.filter((r) => r.band === entry.band);
  if (band.length < quota) {
    review.push(entry);
    return;
  }
  const worst = band.reduce((a, b) => (b.draw > a.draw ? b : a));
  if (worst.draw <= entry.draw) return;
  review.splice(review.indexOf(worst), 1, entry);
}

/**
 * Writes the review under MTG_DATA_DIR (it holds third-party decklists, never the repo): the page's JSON with the two
 * lists as A and B, and the key apart, so the page can be built and read without knowing which arm is which.
 */
function writeReview(
  review: readonly ReviewEntry[],
  seed: number,
  meta: { stamp: string; takenAt: string; final: boolean; top: number; hidden: number },
) {
  const decks = [...review].sort((a, b) => BRACKET_BANDS.indexOf(a.band) - BRACKET_BANDS.indexOf(b.band) || a.draw - b.draw);
  const shown = decks.map((r, i) => {
    const flip = stableUnit(`${seed}:${REVIEW_ORDER_SALT}:${r.deckId}`) < REVIEW_FLIP_SHARE;
    const [a, b] = flip ? [REVIEW_ARMS[1], REVIEW_ARMS[0]] : [REVIEW_ARMS[0], REVIEW_ARMS[1]];
    return {
      page: { n: i + 1, band: r.band, commanders: r.commanderIds, visible: r.visible, A: r.lists[a] ?? [], B: r.lists[b] ?? [] },
      key: { n: i + 1, deckId: r.deckId, key: r.key, A: a, B: b },
    };
  });
  const dir = path.join(DATA_DIR, 'reviews');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `review-${meta.stamp}.json`);
  const keyFile = path.join(dir, `review-${meta.stamp}.key.json`);
  const head = { run: meta.stamp, snapshot: meta.takenAt, half: meta.final ? 'final' : 'development', top: meta.top, hidden: meta.hidden };
  writeFileSync(file, JSON.stringify({ ...head, decks: shown.map((d) => d.page) }));
  writeFileSync(keyFile, JSON.stringify({ ...head, decks: shown.map((d) => d.key) }, null, 2));
  return { file, keyFile, decks: decks.length };
}

/** Writes a checkpoint whole or not at all: to a temporary file, then renamed over the last one. */
function saveCheckpoint(file: string, checkpoint: Checkpoint): void {
  writeFileSync(`${file}.tmp`, v8.serialize(checkpoint));
  renameSync(`${file}.tmp`, file);
}

// ---------------------------------------------------------------------------------------------------------------------
// Grading

/** Columns of the full matrix a model reads: its families' and its single features, in matrix order. */
const columnsOf = (m: ModelSpec) =>
  FEATURES.flatMap((f, i) => (m.families.includes(f.family) || (m.features ?? []).includes(f.name) ? [i] : []));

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
  coverage: { candidates: number[]; today: number[] };
}

function grade(grader: Grader, world: World, c: DeckCase, ctx: KeyContext, rankings: ReadonlyMap<string, readonly number[]>): void {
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
  grader.buckets.set(ctx.key, ctx.bucket);
  const candidateSet = new Set(c.candidates);
  grader.coverage.candidates.push(c.hidden.filter((id) => candidateSet.has(id)).length / c.hidden.length);
  const todaySet = new Set(c.todayAll);
  grader.coverage.today.push(c.hidden.filter((id) => todaySet.has(id)).length / c.hidden.length);
  for (const [arm, ranked] of rankings) {
    let totals = grader.arms.get(arm);
    if (!totals) grader.arms.set(arm, (totals = { byKey: new Map(), hits: 0, stapleHits: 0 }));
    let perKey = totals.byKey.get(ctx.key);
    if (!perKey) totals.byKey.set(ctx.key, (perKey = { recall: [], deep: [], fresh: [] }));
    const top = ranked.slice(0, e.recallAt);
    const hits = top.filter((id) => hidden.has(id));
    totals.hits += hits.length;
    totals.stapleHits += hits.filter(isStaple).length;
    perKey.recall.push(recallAt(ranked, hidden, e.recallAt));
    if (deep.size > 0) perKey.deep.push(recallAt(ranked, deep, e.recallAt));
    if (fresh.size > 0) perKey.fresh.push(recallAt(ranked, fresh, e.recallAt));
  }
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

function summarizeArms(grader: Grader, e: EvalConfig): ArmSummary[] {
  const today = grader.arms.get(TODAY);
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
 * Arm b's paired lift over arm a on the records `keep` passes: each commander's decks averaged first, then a bootstrap
 * over commanders, as every other interval here.
 */
function needsLift(
  records: readonly NeedsDeckRecord[],
  keep: (r: NeedsDeckRecord) => boolean,
  a: string,
  b: string,
  e: EvalConfig,
): { recall: Interval; deep: Interval; decks: number; commanders: number } {
  const recall: number[] = [];
  const deep: number[] = [];
  let decks = 0;
  for (const [, group] of groupBy(records.filter(keep), (r) => r.key)) {
    const diffs = group.flatMap((r) => {
      const x = r.recall[a];
      const y = r.recall[b];
      return x === undefined || y === undefined ? [] : [y - x];
    });
    if (diffs.length > 0) {
      recall.push(mean(diffs));
      decks += diffs.length;
    }
    const deepDiffs = group.flatMap((r) => {
      const x = r.deep[a];
      const y = r.deep[b];
      return x === undefined || x === null || y === undefined || y === null ? [] : [y - x];
    });
    if (deepDiffs.length > 0) deep.push(mean(deepDiffs));
  }
  return {
    recall: bootstrapMean(recall, e.bootstrapResamples, e.seed),
    deep: bootstrapMean(deep, e.bootstrapResamples, e.seed),
    decks,
    commanders: recall.length,
  };
}

/** One arm's mean over commanders of a record field, with its interval. */
function needsMean(records: readonly NeedsDeckRecord[], arm: string, field: 'recall' | 'deep', e: EvalConfig): Interval {
  const perKey: number[] = [];
  for (const [, group] of groupBy(records, (r) => r.key)) {
    const xs = group.flatMap((r) => {
      const v = r[field][arm];
      return v === undefined || v === null ? [] : [v];
    });
    if (xs.length > 0) perKey.push(mean(xs));
  }
  return bootstrapMean(perKey, e.bootstrapResamples, e.seed);
}

/** The surplus diagnostic's table: hidden cards' within-deck z on the needs columns, by distance quartile. */
function surplusDiagnostic(records: readonly NeedsDeckRecord[], e: EvalConfig): string[] {
  const withZ = records.filter((r) => r.hiddenZ !== undefined);
  const distances = withZ.map((r) => r.distance);
  const edges = Array.from({ length: DISTANCE_QUARTILES - 1 }, (_, q) => quantile(distances, (q + 1) / DISTANCE_QUARTILES));
  const quartileOf = (d: number) => edges.filter((edge) => d > edge).length;
  const lines = [
    `**Surplus diagnostic:** the mean within-deck z of each graded deck's hidden candidates (0: like any candidate), by quartile of the deck's distance from its commander's mean base tag profile (1 nearest). ` +
      "If the hierarchy block reads a deck's own lean as surplus, the constrained Δsurplus climbs with distance and the unconstrained one doesn't. Means over decks, 95% intervals.",
    '',
    `| Distance quartile | Decks | ${SURPLUS_DIAGNOSTIC.join(' | ')} |`,
    `|---|---|${SURPLUS_DIAGNOSTIC.map(() => '---|').join('')}`,
  ];
  const z = (i: Interval) => `${i.mean.toFixed(3)} (${i.low.toFixed(3)} to ${i.high.toFixed(3)})`;
  for (let q = 0; q < DISTANCE_QUARTILES; q++) {
    const group = withZ.filter((r) => quartileOf(r.distance) === q);
    const cells = SURPLUS_DIAGNOSTIC.map((name) =>
      z(
        bootstrapMean(
          group.map((r) => r.hiddenZ?.[name] ?? 0),
          e.bootstrapResamples,
          e.seed,
        ),
      ),
    );
    lines.push(`| ${q + 1} | ${group.length} | ${cells.join(' | ')} |`);
  }
  lines.push('');
  return lines;
}

/** The value at quantile q of some numbers (the lower of two neighbours). */
function quantile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.floor(q * (sorted.length - 1))] ?? 0;
}

/** One held-out deck's tag coherence under two Bs (`deckResidual`). */
interface ResidualRow {
  source: 'player' | 'TopDeck';
  band: Band;
  crowd: { cards: number; z: number };
  withTopdeck: { cards: number; z: number };
}

/**
 * T119's TopDeck section: whether tournament decks' tags hang together more tightly (B's residuals on held-out decks,
 * by source and band), whether training B on them helps or skews each band of player decks, and the needs arms on
 * TopDeck's own held-out decks.
 */
function topdeckReport(
  records: readonly NeedsDeckRecord[],
  topdeckRecords: readonly NeedsDeckRecord[],
  residuals: readonly ResidualRow[],
  e: EvalConfig,
): string[] {
  const boot = (xs: readonly number[]) => bootstrapMean(xs, e.bootstrapResamples, e.seed);
  const num = (i: Interval) => `${i.mean.toFixed(3)} (${i.low.toFixed(3)}–${i.high.toFixed(3)})`;
  const lines = [
    '',
    '## TopDeck (T119)',
    '',
    'Tournament data from TopDeck.gg (https://topdeck.gg), used in aggregate only.',
    '',
    "**Tag coherence:** how well B predicts a held-out deck's own tag counts from the deck less 10 random nonland cards: " +
      "the RMS residual in cards over the deck columns, and the mean squared residual in σ units (lower: B predicts the deck's tags better). " +
      "N is the deck's own nonland count. Crowd B is the full fit on the Archidekt base; B with TopDeck adds TopDeck's decks up to the cutoff. Means over decks, 95% intervals.",
    '',
    '| Decks | Band | Decks graded | Crowd B: RMS, cards | Crowd B: mean z² | B with TopDeck: RMS, cards | B with TopDeck: mean z² |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const source of ['player', 'TopDeck'] as const)
    for (const band of BRACKET_BANDS) {
      const rows = residuals.filter((r) => r.source === source && r.band === band);
      if (rows.length === 0) continue;
      lines.push(
        `| ${source} | ${band} | ${rows.length} | ${num(boot(rows.map((r) => r.crowd.cards)))} | ${num(boot(rows.map((r) => r.crowd.z)))} | ` +
          `${num(boot(rows.map((r) => r.withTopdeck.cards)))} | ${num(boot(rows.map((r) => r.withTopdeck.z)))} |`,
      );
    }
  lines.push(
    '',
    "**Player decks by band:** each arm's lift over the baseline on the player decks of one band (estimated bracket of the visible cards). " +
      'B with TopDeck must not cost the low and middle bands.',
    '',
    '| Band | Decks | Baseline recall | + needs: lift | Non-staple lift | B with TopDeck: lift | Non-staple lift |',
    '|---|---|---|---|---|---|---|',
  );
  for (const band of BRACKET_BANDS) {
    const inBand = (r: NeedsDeckRecord) => r.band === band;
    const plain = needsLift(records, inBand, NEEDS_BASELINE, NEEDS_ARM, e);
    if (plain.decks === 0) continue;
    const topdeck = needsLift(records, inBand, NEEDS_BASELINE, NEEDS_TOPDECK_ARM, e);
    lines.push(
      `| ${band} | ${plain.decks} | ${interval(needsMean(records.filter(inBand), NEEDS_BASELINE, 'recall', e))} | ${signed(plain.recall)} | ${signed(plain.deep)} | ` +
        `${signed(topdeck.recall)} | ${signed(topdeck.deep)} |`,
    );
  }
  const all = () => true;
  lines.push(
    '',
    `**TopDeck's held-out decks:** ${topdeckRecords.length} tournament decks as the answer key, each arm against the baseline.`,
    '',
    '| Arm (against its baseline) | Decks | Baseline recall | Arm recall | Lift | Non-staple lift |',
    '|---|---|---|---|---|---|',
    ...(
      [
        [NEEDS_BASELINE, NEEDS_ARM],
        [NEEDS_BASELINE, NEEDS_TOPDECK_ARM],
      ] as const
    ).map(([a, b]) => {
      const lift = needsLift(topdeckRecords, all, a, b, e);
      return `| ${b.replace('needs: ', '')} | ${lift.decks} | ${interval(needsMean(topdeckRecords, a, 'recall', e))} | ${interval(needsMean(topdeckRecords, b, 'recall', e))} | ${signed(lift.recall)} | ${signed(lift.deep)} |`;
    }),
    '',
  );
  return lines;
}

/** A fit's columns whose σ̂ sits under the 1-card floor. */
const floorCount = (fit: NeedsFit) => [...fit.sigma].filter((x) => x < SIGMA_FLOOR_CARDS).length;

/** The mean count of nonzero input weights per output of a fit's B. */
function nonzeroPerOutput(fit: NeedsFit): number {
  const { weights, tags } = fit.model;
  let nonzero = 0;
  for (const w of weights) if (w !== 0) nonzero++;
  return nonzero / Math.max(1, tags);
}

/** T119's section of the report: the needs fits, the headline, the ablations, the echo guard, partial decks, cuts. */
function needsReport(
  records: readonly NeedsDeckRecord[],
  fits: NeedsFits,
  variants: NeedsVariants,
  lambdaPerRow: number,
  final: boolean,
  e: EvalConfig,
): string[] {
  const s = (ms: number) => `${(ms / MS_PER_SECOND).toFixed(0)} s`;
  const all = () => true;
  const head = needsLift(records, all, NEEDS_BASELINE, NEEDS_ARM, e);
  const clears = (i: Interval) => i.low > 0;
  const lines = [
    '',
    '## Deck conditioning (T119)',
    '',
    `B, σ and N from the base decks only (each base deck's training row hides ${e.hiddenCards} random nonland cards by its own draw; σ on a stable ${pct(SIGMA_SHARE)} of them held out of B's fit), ` +
      `λ = ${lambdaPerRow} × rows. Fit and graded decks are scored against them, adding each candidate to the visible deck. ` +
      `The settled model ("full", Task 4): does and cares tags with the hierarchy block, no curve columns and no commander trigger families, each training row cut to one level of the hiding mix (the hold-out's ${e.hiddenCards} alone, or ${NEEDS_HIDING_MIX.map((x) => pct(x)).join(', ')} complete, each drawn equally often), ` +
      `and B cut to its top ${NEEDS_TOP_K} inputs per output by |B[s,t]| × RMS(x_s), its ${BRACKET_BANDS.length} band rows always kept, σ measured for the cut B. ` +
      `Every other fit changes one of those choices. Every needs arm, the baseline included, is fitted on the fit set cut the same way.`,
    '',
    '| Fit | Deck columns | Inputs | Rows (B, σ) | λ | Weights per output (mean) | σ̂ median, cards | Columns at the 1-card floor | Time (Gram, fit, σ) |',
    '|---|---|---|---|---|---|---|---|---|',
    ...(Object.keys(NEEDS_FITS) as NeedsFitName[]).map((name) => {
      const fit = fits[name];
      const columns = variants[name].world.columns;
      const curve = columns.curveColumns > 0 ? ` + ${columns.curveColumns} curve` : '';
      return (
        `| ${name} | ${columns.deckColumns} (${columns.perKind.does} does, ${columns.perKind.cares} cares${curve}) | ${columns.inputs} | ${fit.rows.fit}, ${fit.rows.sigma} | ` +
        `${fit.lambda.toFixed(1)} | ${nonzeroPerOutput(fit).toFixed(0)} | ${median([...fit.sigma]).toFixed(2)} | ${floorCount(fit)} of ${columns.deckColumns} | ${s(fit.ms.gram)}, ${s(fit.ms.fit)}, ${s(fit.ms.sigma)} |`
      );
    }),
    '',
    `The arm with curve columns adds ${variants.withCurve.world.columns.curveColumns} mana-value buckets to the deck columns (never constrained), so B predicts the curve a deck like this runs, ` +
      `against the hand-made curve gap, which fitted at ${HAND_CURVE_GAP_WEIGHT} in learned v2's search (design, "Why").`,
    '',
    `**Headline: "${NEEDS_ARM}" over "${NEEDS_BASELINE}"**, ${head.decks} decks over ${head.commanders} commanders: recall ${signed(head.recall)} points, ` +
      `non-staple recall ${signed(head.deep)} points (95% intervals over commanders). ` +
      `Both intervals ${clears(head.recall) && clears(head.deep) ? 'clear' : 'do not both clear'} zero` +
      (final ? '. This is the final half: the bar.' : ' on the development half, which is no test of the bar: only the final half is.'),
    '',
    'Each needs arm against the baseline, on the same decks and candidates (points; the baseline row shows its own recall).',
    '',
    '| Arm | Recall | Lift | Non-staple recall | Lift |',
    '|---|---|---|---|---|',
    ...NEEDS_MODELS.map((m) => {
      const lift = needsLift(records, all, NEEDS_BASELINE, m.name, e);
      const base = m.name === NEEDS_BASELINE;
      return `| ${m.name} | ${interval(needsMean(records, m.name, 'recall', e))} | ${base ? '' : signed(lift.recall)} | ${interval(needsMean(records, m.name, 'deep', e))} | ${base ? '' : signed(lift.deep)} |`;
    }),
  ];
  const threshold = quantile(
    records.map((r) => r.distance),
    ECHO_GUARD_QUANTILE,
  );
  const echo = needsLift(records, (r) => r.distance >= threshold, NEEDS_BASELINE, NEEDS_ARM, e);
  lines.push(
    '',
    `**Echo guard:** on the ${echo.decks} decks (${echo.commanders} commanders) at or above the ${pct(ECHO_GUARD_QUANTILE)} quantile of distance from their commander's mean base tag profile ` +
      `(1 − cosine of tag shares ≥ ${threshold.toFixed(3)}), "${NEEDS_ARM}" lifts recall ${signed(echo.recall)} and non-staple recall ${signed(echo.deep)} points. ` +
      "A gain only on typical decks would be the model relearning the crowd's shape.",
    '',
    `**Partial decks:** the same graded decks with random other nonland cards hidden too, down to a share of their nonland cards; recall still over the hold-out's ${e.hiddenCards} hidden cards, which stay candidates while the extra ones don't.`,
    '',
    '| Deck | Arm (against its baseline) | Decks | Baseline recall | Arm recall | Lift | Non-staple lift |',
    '|---|---|---|---|---|---|---|',
    ...[undefined, ...PARTIAL_COMPLETENESS].flatMap((completeness) =>
      PARTIAL_PAIRS.map(([baseline, arm]) => {
        const a = completeness === undefined ? baseline : partialLabel(baseline, completeness);
        const b = completeness === undefined ? arm : partialLabel(arm, completeness);
        const lift = needsLift(records, all, a, b, e);
        const deck = completeness === undefined ? `less the hold-out's ${e.hiddenCards}` : `${pct(completeness)} complete`;
        return `| ${deck} | ${arm.replace('needs: ', '')} | ${lift.decks} | ${interval(needsMean(records, a, 'recall', e))} | ${interval(needsMean(records, b, 'recall', e))} | ${signed(lift.recall)} | ${signed(lift.deep)} |`;
      }),
    ),
    '',
    ...surplusDiagnostic(records, e),
    "**Cuts:** this report grades adds only. eval:holdout's planted-cut precision isn't run here, and real cuts stay ungraded until removals are logged.",
    '',
    "The candidate set is the learned arms' (today's pool, the colours' top cards, pair and similar-commander neighbours, and the neighbour vote's cards), the same for every arm; " +
      'only the vote arm reads the vote as a feature.',
    '',
  );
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
  takenAt: string,
  heldAfter: string,
  params: LearnedV2Params,
  countsTopdeck: boolean,
): LearnedRanker {
  const fit = fitConditionalLogit(groups, APP_DIMS, LOGIT_OPTIONS);
  const draft: LearnedRanker = {
    version: 2,
    params,
    features: [...LEARNED_ADD_FEATURES_V2],
    weights: Array.from(fit.weights),
    mean: Array.from(fit.scaler.mean),
    scale: Array.from(fit.scaler.scale),
    calibration: { slope: 1, intercept: 0 },
    fittedOn: `eval:ranker, snapshot ${takenAt}, decks updated up to ${heldAfter}, ${groups.length} decks, ${countsTopdeck ? 'TopDeck counted' : 'TopDeck not counted'}`,
  };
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
      const x = learnedLinearScore(Float64Array.from(g.features.subarray(row * APP_DIMS, (row + 1) * APP_DIMS)), draft);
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

/** Writes the exported weights as JSON and as the SQL that puts them in `app_config.learned_ranker` (owner runs it). */
function writeExport(ranker: LearnedRanker, stamp: string): { json: string; sql: string } {
  const json = path.join(DATA_DIR, 'reports', `learned-ranker-${stamp}.json`);
  const sql = path.join(DATA_DIR, 'hosted-sync', `learned-ranker-${stamp}.sql`);
  mkdirSync(path.dirname(json), { recursive: true });
  mkdirSync(path.dirname(sql), { recursive: true });
  const value = JSON.stringify(ranker);
  writeFileSync(json, JSON.stringify(ranker, null, 2));
  writeFileSync(
    sql,
    [
      '-- The learned add score (app_config.learned_ranker), from cli eval:ranker. Code before it ignores this row; code',
      '-- that reads it ranks nonland adds and build picks by these weights. Delete the row to go back to weights.add.',
      `insert into public.app_config (key, value) values ('learned_ranker', '${value.replace(/'/g, "''")}'::jsonb)`,
      'on conflict (key) do update set value = excluded.value, updated_at = now();',
      '',
    ].join('\n'),
  );
  return { json, sql };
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
  topdeckEvalDecks = 0,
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
  // TopDeck (T119): its decks up to the cutoff for the needs arm that trains B on them too, and its held-out decks in
  // this half for their own graded row. Neither reaches the base, the fit set or the player decks' grades.
  const topdeckHeldOut = data.decks.filter((d) => !isPlayerDeck(d) && later(d) && inFinal(d) === final);
  const topdeckShare = Math.min(1, topdeckEvalDecks / Math.max(1, topdeckHeldOut.length));
  const topdeckBase = data.decks
    .filter((d) => !isPlayerDeck(d) && d.month <= heldAfter && !later(d))
    .map((d) => ({ ...d, cardIds: d.cardIds.filter(releasedBy) }));
  return {
    fit,
    base,
    topdeckBase,
    topdeckGraded: topdeckHeldOut.filter((d) => stableUnit(`${seed}:${TOPDECK_EVAL_SALT}:${d.id}`) < topdeckShare),
    topdeckHeldOutCount: topdeckHeldOut.length,
    graded: heldOut.filter((d) => stableUnit(`${seed}:${EVAL_SALT}:${d.id}`) < evalShare),
    heldOutCount: heldOut.length,
    deckCount: data.decks.length,
    baseBySource: decksBySource(base),
  };
}

/**
 * `--needs-dry-run`: does the needs model fit the memory and time budget at full width? Builds XᵀX and XᵀY over every
 * player deck (the fit itself only ever sees base decks; this is a timing), fits B, measures σ, then times the move
 * features on graded decks, and projects the stored model's size and production's RAM. Reads nothing back; changes
 * nothing.
 */
function needsDryRun(snapshot: Snapshot, settings: Settings, config: CorpusConfig, heldAfter: string, fitDecks: number): string {
  const { data, brackets, content } = snapshot;
  const e = settings.eval;
  const memory = () => process.memoryUsage();
  const gb = (bytes: number) => `${(bytes / BYTES_PER_GB).toFixed(2)} GB`;
  const mb = (bytes: number) => `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
  const s = (ms: number) => `${(ms / MS_PER_SECOND).toFixed(1)} s`;
  const loaded = memory();

  const players = acrossSources(data.decks, isPlayerSource);
  const columns = needsColumns(content, data, FULL_NEEDS);
  const world: NeedsWorld = { data, content, brackets, columns, hiddenCards: e.hiddenCards, seed: e.seed };
  const t = columns.tags.length;
  const d = columns.inputs;
  let afterGram = loaded;
  const fit = fitNeeds(world, players, NEEDS_LAMBDA_PER_ROW, () => {
    afterGram = memory();
  });

  // Move features on graded decks, as Task 3 will compute them: the hold-out's hiding, then each candidate's add and a
  // swap against one visible card.
  const { graded } = splitDecks(data, config, heldAfter, false, fitDecks, DRY_RUN_DECKS, e.seed, false);
  const pool = [...data.cards].flatMap(([id, card]) =>
    data.nonland.has(id) && card.legal && !card.isBasicLand ? [{ id, identity: card.colorIdentity }] : [],
  );
  const sigma = floorSigma(fit.sigma);
  let stateMs = 0;
  let addMs = 0;
  let swapMs = 0;
  let moves = 0;
  let decks = 0;
  for (const deck of graded.slice(0, DRY_RUN_DECKS)) {
    const nonland = deck.cardIds.filter((id) => data.nonland.has(id));
    if (nonland.length < e.hiddenCards) continue;
    const hidden = new Set(sample(nonland, e.hiddenCards, seededRandom(seedFor(e.seed, HIDE_SALT, deck.id))));
    const visible = deck.cardIds.filter((id) => !hidden.has(id));
    const inDeck = new Set([...deck.cardIds, ...deck.commanderIds]);
    const random = seededRandom(seedFor(e.seed, DRY_RUN_SALT, deck.id));
    const candidates = sample(
      pool.filter((c) => (c.identity & ~deck.identity) === 0 && !inDeck.has(c.id)).map((c) => c.id),
      DRY_RUN_CANDIDATES,
      random,
    );
    const visibleNonland = visible.filter((id) => data.nonland.has(id));
    const columnsOf = (id: number) => columns.cardColumns.get(id) ?? [];
    let started = performance.now();
    const view = deckView(world, visible);
    const z = denseFixed(world, fixedInputs(world, deck, visible));
    const state = needsState(view, fit.model, z, fit.slots.byKey.get(deck.key) ?? fit.slots.overall, sigma);
    stateMs += performance.now() - started;
    started = performance.now();
    for (const id of candidates) moveFeatures(state, { kind: 'add', card: columnsOf(id) });
    addMs += performance.now() - started;
    started = performance.now();
    candidates.forEach((id, i) => {
      const out = visibleNonland[i % Math.max(1, visibleNonland.length)];
      if (out !== undefined) moveFeatures(state, { kind: 'swap', cardOut: columnsOf(out), cardIn: columnsOf(id) });
    });
    swapMs += performance.now() - started;
    moves += candidates.length;
    decks++;
  }
  const peakRss = process.resourceUsage().maxRSS * BYTES_PER_KB;

  // Projections. Stored: B sparsified at the settled k plus the band rows, kept per input row (the larger of row and
  // column, so an upper bound), σ, the column list, per-commander N and trigger families, per-card rate since release.
  const sparseEntries = (NEEDS_TOP_K + BRACKET_BANDS.length) * Math.max(d, t);
  const keys = fit.slots.byKey.size;
  const storedBinary =
    sparseEntries * BYTES_PER_SPARSE_ENTRY +
    t * BYTES_PER_DOUBLE +
    keys * (BYTES_PER_DOUBLE + TRIGGER_COLUMNS.length) +
    pool.length * BYTES_PER_DOUBLE;
  const storedJson = sparseEntries * JSON_BYTES_PER_ENTRY + t * (JSON_BYTES_PER_ENTRY + JSON_BYTES_PER_UUID);
  const denseB = d * t * BYTES_PER_DOUBLE;
  // Compute: the Gram's triangle, its full copy, the ridged copy, the Cholesky factor and the inverse (d × d each), and
  // XᵀY and P·XᵀY (d × T each). The decks stream past; the dry run's own peak holds the whole snapshot besides.
  const fitMatrices = (5 * d * d + 2 * d * t) * BYTES_PER_DOUBLE;
  // Serve: B dense, cached per process; per request ŷ, x, σ and the fixed part (T each) plus a candidate's ŷ(D′).
  const serving = denseB + 6 * t * BYTES_PER_DOUBLE;
  const storedOver = storedJson / BYTES_PER_GB > MAX_STORED_MODEL_GB;
  const ramOver = Math.max(fitMatrices, peakRss) / BYTES_PER_GB > MAX_PRODUCTION_RAM_GB;

  const cares = columns.tags.filter((tag) => content.tagKind[tag] === 'cares').map((tag) => content.tagSlugs[tag] ?? '?');
  return [
    '# Needs model dry run',
    '',
    `Run ${new Date().toISOString()} on the ${snapshot.remote ? 'hosted' : 'local'} snapshot of ${snapshot.takenAt} (version ${snapshot.version}).`,
    '',
    '## Columns',
    '',
    `Tags on at least ${MIN_TAG_CARDS} legal nonland cards: ${t} deck columns (${columns.perKind.does} does, ${columns.perKind.cares} cares), ` +
      `of ${content.tagIds.length} tags in the snapshot. Inputs: ${d} (${t} deck tags, ${t} commander tags, ${columns.offsets.trigger - columns.offsets.band} bracket bands, ` +
      `${d - columns.offsets.trigger} trigger families).`,
    '',
    `Cares columns: ${cares.join(', ')}.`,
    '',
    '## Fit',
    '',
    `| Step | Rows | Time | Memory |`,
    `|---|---|---|---|`,
    `| XᵀX and XᵀY over ${players.length} player decks, less the σ share (${SIGMA_SHARE * 100}%) | ${fit.rows.fit} | ${s(fit.ms.gram)} | RSS ${gb(loaded.rss)} → ${gb(afterGram.rss)}; heap ${gb(loaded.heapUsed)} → ${gb(afterGram.heapUsed)}; arrays ${mb(afterGram.arrayBuffers - loaded.arrayBuffers)} |`,
    `| Constrained fit, λ = ${NEEDS_LAMBDA_PER_ROW} × rows = ${fit.lambda.toFixed(1)} | ${d} × ${t} | ${s(fit.ms.fit)} | |`,
    `| σ on the held-out share | ${fit.rows.sigma} | ${s(fit.ms.sigma)} | |`,
    '',
    `σ̂ before the floor: median ${median([...fit.sigma]).toFixed(2)} cards, max ${Math.max(...fit.sigma).toFixed(2)}; ` +
      `${[...fit.sigma].filter((x) => x < 1).length} of ${t} tags floored at 1 card. N: ${keys} commander keys, overall mean ${fit.slots.overall.toFixed(1)} nonland cards.`,
    '',
    '## Move features',
    '',
    `${decks} graded decks (development half, held out after ${heldAfter}), ${DRY_RUN_CANDIDATES} candidates each, ${moves} moves of each kind:`,
    '',
    `- deck state (needs, gaps): ${((stateMs / Math.max(1, decks)) * MICROSECONDS_PER_MS).toFixed(0)} µs per deck;`,
    `- add: ${((addMs / Math.max(1, moves)) * MICROSECONDS_PER_MS).toFixed(1)} µs per candidate (${(addMs / Math.max(1, decks)).toFixed(1)} ms per deck);`,
    `- swap: ${((swapMs / Math.max(1, moves)) * MICROSECONDS_PER_MS).toFixed(1)} µs per candidate (${(swapMs / Math.max(1, decks)).toFixed(1)} ms per deck).`,
    '',
    `Peak RSS of this run: ${gb(peakRss)}.`,
    '',
    '## Projections',
    '',
    `- Stored model: B at k = ${NEEDS_TOP_K} plus the band rows per input row (${sparseEntries} weights, an upper bound over row and column cuts), σ, ` +
      `the column list, ${keys} commanders' N and trigger families, ${pool.length} cards' rate since release: ` +
      `${mb(storedBinary)} binary, about ${mb(storedJson + keys * JSON_BYTES_PER_ENTRY + pool.length * JSON_BYTES_PER_ENTRY)} as jsonb. Dense B alone: ${mb(denseB)}.`,
    `- Production RAM to compute it (the precompute worker's fit): ${mb(fitMatrices)} of matrices with the decks streamed; ` +
      `${gb(peakRss)} if it held every deck as this run does.`,
    `- Production RAM to serve it: ${mb(serving)} cached per process (dense B), and about ${(((addMs / Math.max(1, decks)) * ADD_POOL_SIZE) / DRY_RUN_CANDIDATES).toFixed(1)} ms of features for one ${ADD_POOL_SIZE}-card pool.`,
    '',
    `Limits (owner, 2026-12-04): stored model ${MAX_STORED_MODEL_GB} GB, production RAM ${MAX_PRODUCTION_RAM_GB} GB. ` +
      (storedOver || ramOver
        ? `**Over: ${[storedOver ? 'stored size' : '', ramOver ? 'production RAM' : ''].filter(Boolean).join(' and ')}. Check in with the owner before Task 3.**`
        : 'Both within: no check-in needed.'),
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// Release slices (T119 step 1b)

/**
 * The release-slice arms, each one change from the one before, all fitted on the slice's own fit set:
 * - v2, the bar;
 * - base shrinkage alone: v2 with the needs columns (and the deck tag profile and tag count), rates shrunk as today;
 * - one arm per content-prior variant, its commander rate in place of v2's (and, for the trigger families, its needs).
 *   Every card has a rate under the prior, so these arms drop v2's "play rate unknown" flag: fitted on decks whose
 *   hidden cards are nearly all known, it would sink every day-0 card whatever its prior says.
 * - the bar arm without v2's age inputs (owner, 2026-12-05): the fit learns a penalty on new cards (their early rates run
 *   high), which on day 0 lands on top of the prior's guess. This arm shows how much of the prior that penalty hides.
 */
const SLICE_V2 = 'v2 (the bar)';
const SLICE_BASE = 'base shrinkage alone (v2 + needs)';
const PLAN_FEATURES: readonly FeatureName[] = [...NEEDS_BASELINE_FEATURES, 'Δshortfall', 'Δsurplus', 'need created'];
const TRIGGER_NEEDS: Partial<Record<FeatureName, FeatureName>> = {
  Δshortfall: 'Δshortfall, with trigger families',
  Δsurplus: 'Δsurplus, with trigger families',
  'need created': 'need created, with trigger families',
};
const priorArm = (v: (typeof PRIOR_VARIANTS)[number]) => `+ ${v.label}`;
const SLICE_MODELS: ModelSpec[] = [
  { name: SLICE_V2, families: [], features: LEARNED_ADD_FEATURES_V2 },
  { name: SLICE_BASE, families: [], features: PLAN_FEATURES },
  ...PRIOR_VARIANTS.map((v) => ({
    name: priorArm(v),
    families: [],
    features: PLAN_FEATURES.filter((f) => f !== 'play rate unknown').map((f): FeatureName => {
      if (f === 'commander rate (logit)') return `plan rate (logit), ${v.label}`;
      if (f === 'commander rate × decks') return `plan rate × decks, ${v.label}`;
      return v.fit === 'withTriggers' ? (TRIGGER_NEEDS[f] ?? f) : f;
    }),
  })),
];
/** The arm the bars read: the design's model, two levels with the need term. */
const SLICE_BAR_ARM = priorArm(PRIOR_VARIANTS[1]);
/** v2's age inputs: the arm without them, and the weights the report shows for every arm. */
const AGE_FEATURES: readonly FeatureName[] = ['new card', 'card age (log months)'];
const SLICE_NO_AGE_ARM = `${SLICE_BAR_ARM}, no age inputs`;
SLICE_MODELS.push({
  name: SLICE_NO_AGE_ARM,
  families: [],
  features: (SLICE_MODELS.find((m) => m.name === SLICE_BAR_ARM)?.features ?? []).filter((f) => !AGE_FEATURES.includes(f)),
});
/** The needs fits a slice makes: those its prior variants read. */
const SLICE_NEEDS_FITS: readonly NeedsFitName[] = [...new Set(PRIOR_VARIANTS.map((v) => v.fit))];
/** The needs columns a slice writes: each of its fits' own, without the fixed-ŷ and self-feedback ablations. */
const SLICE_NEEDS_SETS = NEEDS_FEATURE_SETS.filter((s) => Object.keys(s.options).length === 0 && SLICE_NEEDS_FITS.includes(s.fit));

/** One graded slice deck: each arm's recall over its new cards and over its older hidden cards, and their coverage. */
interface SliceDeckRecord {
  key: string;
  fresh: Record<string, number>;
  older: Record<string, number>;
  /** The shares of its new and older hidden cards among the candidates. */
  coverage: { fresh: number; older: number };
}

/** A finished slice arm: its report section and its overview row (null when it had nothing to grade). */
interface SliceResult {
  id: string;
  lines: string[];
  overview: string | null;
}

interface SliceCheckpoint {
  signature: string;
  done: SliceResult[];
}

/** An arm's mean over commanders of a record field, or its paired difference from `against`, with its interval. */
function sliceInterval(
  records: readonly SliceDeckRecord[],
  field: 'fresh' | 'older',
  arm: string,
  against: string | null,
  e: EvalConfig,
): Interval {
  const perKey: number[] = [];
  for (const [, group] of groupBy(records, (r) => r.key)) {
    const xs = group.flatMap((r) => {
      const x = r[field][arm];
      if (x === undefined) return [];
      if (against === null) return [x];
      const y = r[field][against];
      return y === undefined ? [] : [x - y];
    });
    if (xs.length > 0) perKey.push(mean(xs));
  }
  return bootstrapMean(perKey, e.bootstrapResamples, e.seed);
}

/** The prior's fitted values for the report. */
function priorLine(model: PriorModel, baseThrough: string): string {
  const { a, b, c } = model.content;
  const f = model.facts;
  const n = (x: number) => x.toPrecision(3);
  return (
    `Content prior, "${model.fit}" fit: p_content = σ(${a.toFixed(3)} + ${b.toFixed(3)}·Δshortfall_cmdr + ${c.toFixed(3)}·logit(colour baseline)), ` +
    `on ${f.rows} commander–card rows: ${f.trainingCards} cards first printed ${f.trainedFrom} to ${baseThrough}, under ${f.keys} commanders with ${PRIOR_KEY_MIN_DECKS}+ base decks ` +
    `(mean need over ${f.sampledKeys} of them drawn by decks). α₁ ${n(model.alpha1)}; "p_content" α ${n(model.alphaContent)}; ` +
    `α₂ ${n(model.alpha2.need)} (need term), ${n(model.alpha2.plain)} (plain global), ${n(model.alpha2.free)} (free slope, b₂ ${model.slope2.toFixed(3)}).`
  );
}

/** One release month's arm: its own base, fits and prior, then every slice arm graded on its sampled decks. */
function gradeSlice(
  run: {
    data: Data;
    content: SnapshotContent;
    brackets: BracketData;
    settings: Settings;
    decks: readonly (EvalDeck & { player: boolean })[];
    cards: ReadonlyMap<number, SliceCardFacts>;
    needsWorlds: ReadonlyMap<NeedsFitName, NeedsWorld>;
    fitDecks: number;
    evalDecks: number;
    nearDuplicate: number;
    needsLambda: number;
  },
  month: string,
  arm: ReleaseSliceArm,
): SliceResult {
  const { data, settings } = run;
  const e = settings.eval;
  const id = `${month} ${arm}`;
  const label = `${month}, ${arm === 'day0' ? 'day 0' : 'lagged'}`;
  const slice = releaseSlice(run.decks, run.cards, month, arm, { seed: e.seed });
  const commanders = new Set(slice.graded.map((g) => g.deck.key)).size;
  const runningSet = slice.base.filter((d) => d.month >= month && d.cardIds.some((c) => slice.newCards.has(c))).length;
  const recount =
    `Recount (the slice function): ${slice.newCards.size} new legal nonland cards first printed in ${month}. ` +
    `Base: ${slice.base.length} player decks updated through ${slice.baseThrough}` +
    (arm === 'lagged' ? `, ${runningSet} of them from ${month} on running the set. ` : '. ') +
    `Graded: ${slice.graded.length} player decks updated from ${slice.gradedFrom} on, each running a new card under no commander first printed in ${month}, over ${commanders} commanders.`;
  console.log(`eval:ranker: slice ${label}: ${recount}`);
  if (slice.graded.length === 0)
    return { id, lines: [`### ${label}`, '', recount, '', 'No graded decks: nothing to grade.', ''], overview: null };

  // The fit set and the base the rates, pairs, B, σ, N and the prior come from: the slice's base, split by deck.
  const fitShare = Math.min(1, run.fitDecks / Math.max(1, slice.base.length));
  const inFit = (d: EvalDeck) => stableUnit(`${e.seed}:${FIT_SALT}:${d.id}`) < fitShare;
  const fit = slice.base.filter(inFit);
  const base = slice.base.filter((d) => !inFit(d));
  const seconds = (from: number) => `${Math.round((performance.now() - from) / MS_PER_SECOND)} s`;
  let step = performance.now();
  const variants: Partial<NeedsVariants> = {};
  for (const name of SLICE_NEEDS_FITS) {
    const w = run.needsWorlds.get(name);
    if (!w) throw new Error(`eval:ranker: no columns for the "${name}" fit.`);
    variants[name] = { world: w, fit: fitNeeds(w, base, run.needsLambda) };
  }
  const full = variants.full;
  if (!full) throw new Error('eval:ranker: a slice needs the settled fit.');
  const needs: NeedsContext = { variants: { ...variants, full }, sets: SLICE_NEEDS_SETS, globalProfile: meanProfile(full.world, base) };
  const fitsTime = seconds(step);
  step = performance.now();
  const world = buildWorld(data, run.content, run.brackets, base, settings, run.nearDuplicate, needs);
  const worldTime = seconds(step);
  step = performance.now();
  const fallback = new Map<NeedsFitName, NeedsDeckView>();
  for (const name of SLICE_NEEDS_FITS) {
    const v = variants[name];
    if (v) fallback.set(name, meanDeckView(v.world, base));
  }
  world.prior = { fits: SLICE_NEEDS_FITS, models: new Map(), states: new Map(), fallback };
  for (const name of SLICE_NEEDS_FITS) world.prior.models.set(name, buildPriorModel(world, name, slice.baseThrough, id));
  console.log(
    `eval:ranker: slice ${label}: ${base.length} base decks, ${fit.length} in the fit set; needs fits ${fitsTime}, world ${worldTime}, prior ${seconds(step)}.`,
  );
  step = performance.now();

  const groups: RankGroup[] = [];
  const fitCount = forEachCase(
    world,
    fit,
    (c) => {
      const hidden = new Set(c.hidden);
      const positives = c.candidates.flatMap((cid, row) => (hidden.has(cid) ? [row] : []));
      if (positives.length > 0) groups.push({ features: c.features, rows: c.candidates.length, positives });
    },
    { optionsFor: () => ({ lean: true }) },
  );
  const models: FittedModel[] = SLICE_MODELS.map((m) => {
    const columns = columnsOf(m);
    return { ...m, columns, fit: fitConditionalLogit(groups, DIMS, LOGIT_OPTIONS, columns) };
  });
  groups.length = 0;
  console.log(`eval:ranker: slice ${label}: fit set cased and ${models.length} arms fitted in ${seconds(step)}.`);
  step = performance.now();

  const share = Math.min(1, run.evalDecks / slice.graded.length);
  const sampled = slice.graded.filter((g) => stableUnit(`${e.seed}:${SLICE_EVAL_SALT}:${g.deck.id}`) < share);
  const byId = new Map(sampled.map((g) => [g.deck.id, g]));
  const newCards = [...slice.newCards];
  const popIndex = IX['commander rate (logit)'];
  const records: SliceDeckRecord[] = [];
  forEachCase(
    world,
    sampled.map((g) => g.deck),
    (c, ctx) => {
      const g = byId.get(c.deck.id);
      if (!g) return;
      const fresh = new Set(g.newCards);
      const older = new Set(g.hidden.filter((h) => !fresh.has(h)));
      const candidateSet = new Set(c.candidates);
      const covered = (set: ReadonlySet<number>) => [...set].filter((h) => candidateSet.has(h)).length / Math.max(1, set.size);
      const record: SliceDeckRecord = { key: ctx.key, fresh: {}, older: {}, coverage: { fresh: covered(fresh), older: covered(older) } };
      for (const m of models) {
        const scores = linearScores(c.features, c.candidates.length, DIMS, m.fit);
        const ranked = rankBy(
          c.candidates,
          (row) => scores[row] ?? 0,
          (row) => c.features[row * DIMS + popIndex] ?? 0,
        );
        record.fresh[m.name] = recallAt(ranked, fresh, e.recallAt);
        record.older[m.name] = recallAt(ranked, older, e.recallAt);
      }
      records.push(record);
    },
    { optionsFor: (d) => ({ lean: true, hidden: byId.get(d.id)?.hidden ?? [], alsoCandidates: newCards }) },
  );
  const graded = new Set(records.map((r) => r.key)).size;
  console.log(`eval:ranker: slice ${label}: graded ${records.length} decks in ${seconds(step)}.`);

  const lines = [
    `### ${label}`,
    '',
    recount,
    '',
    `Graded here: ${records.length} decks over ${graded} commanders (a stable draw of ${pct(share)}). Fit set: ${fitCount} base decks; ` +
      `rates, pairs, B, σ, N and the prior from the other ${base.length}. Coverage: ${pct(mean(records.map((r) => r.coverage.fresh)))} of new hidden cards ` +
      `and ${pct(mean(records.map((r) => r.coverage.older)))} of older ones are candidates.`,
    '',
    ...SLICE_NEEDS_FITS.flatMap((name) => {
      const model = world.prior?.models.get(name);
      return model ? [priorLine(model, slice.baseThrough), ''] : [];
    }),
    `Fitted weights on the age inputs (per standard deviation over the fit set): ` +
      models
        .filter((m) => m.columns.some((c) => AGE_FEATURES.includes(FEATURES[c]?.name as FeatureName)))
        .map((m) => {
          const weightOf = (name: FeatureName) => (m.fit.weights[m.columns.indexOf(IX[name])] ?? 0).toFixed(3);
          return `${m.name}: new card ${weightOf('new card')}, card age ${weightOf('card age (log months)')}`;
        })
        .join('; ') +
      '.',
    '',
    `| Arm | New-card recall@${e.recallAt} | vs v2, points | Older-card recall@${e.recallAt} | vs v2, points |`,
    '|---|---|---|---|---|',
    ...models.map((m) => {
      const isBar = m.name === SLICE_V2;
      return (
        `| ${m.name} | ${interval(sliceInterval(records, 'fresh', m.name, null, e))} | ${isBar ? '' : signed(sliceInterval(records, 'fresh', m.name, SLICE_V2, e))} ` +
        `| ${interval(sliceInterval(records, 'older', m.name, null, e))} | ${isBar ? '' : signed(sliceInterval(records, 'older', m.name, SLICE_V2, e))} |`
      );
    }),
    '',
  ];
  const lift = sliceInterval(records, 'fresh', SLICE_BAR_ARM, SLICE_V2, e);
  const olderLift = sliceInterval(records, 'older', SLICE_BAR_ARM, SLICE_V2, e);
  const overview =
    `| ${label} | ${slice.newCards.size} | ${slice.graded.length} / ${commanders} | ${records.length} | ` +
    `${pct(sliceInterval(records, 'fresh', SLICE_V2, null, e).mean)} | ${pct(sliceInterval(records, 'fresh', SLICE_BAR_ARM, null, e).mean)} | ` +
    `${signed(lift)} | ${signed(olderLift)} | ${lift.low > 0 ? 'yes' : 'no'} |`;
  return { id, lines, overview };
}

/**
 * `--release-slices`: the cold-start yardstick. Each release month's day-0 and lagged arms, one at a time, each from its
 * own base (`releaseSlice`), graded on its new cards and 10 older ones. A finished slice arm is checkpointed, so a stopped
 * run resumes at the next. Writes a report; exports nothing.
 */
function runReleaseSlices(
  snapshot: Snapshot,
  settings: Settings,
  opts: { months: readonly string[]; fitDecks: number; evalDecks: number; nearDuplicate: number; needsLambda: number },
): void {
  const started = Date.now();
  const clock = startClock();
  const { data, brackets } = snapshot;
  const e = settings.eval;
  for (const m of opts.months) if (!/^\d{4}-\d{2}$/.test(m)) throw new Error(`--release-slices takes YYYY-MM months; got ${m}.`);
  // EDHREC's pages (off in every arm) and the mana fields (the repair check's) are never read. The deck list is, by every
  // slice, so it stays: one slice's base and fits are in memory at a time.
  data.pages = new Map();
  data.mana = new Map();
  const decks = countedDecks(data.decks, settings.config).map((d) => ({ ...d, player: isPlayerDeck(d) }));
  const cards = new Map<number, SliceCardFacts>(
    [...data.cards].map(([id, card]) => [
      id,
      { releaseMonth: data.facts.get(id)?.releaseMonth ?? null, legal: card.legal, nonland: data.nonland.has(id) },
    ]),
  );
  const needsWorlds = new Map<NeedsFitName, NeedsWorld>(
    SLICE_NEEDS_FITS.map((name) => [
      name,
      {
        data,
        content: snapshot.content,
        brackets,
        columns: needsColumns(snapshot.content, data, NEEDS_FITS[name]),
        hiddenCards: e.hiddenCards,
        seed: e.seed,
      },
    ]),
  );
  const tags = createHash('sha1')
    .update((needsWorlds.get('full')?.columns.tags ?? []).map((t) => snapshot.content.tagIds[t]).join(','))
    .digest('hex');
  const signature = JSON.stringify({
    mode: 'release-slices',
    takenAt: snapshot.takenAt,
    ...opts,
    seed: e.seed,
    countsTopdeck: settings.config.countTopdeckDecks,
    features: FEATURES,
    models: SLICE_MODELS,
    needs: { fits: SLICE_NEEDS_FITS.map((f) => NEEDS_FITS[f]), tags, minTagCards: MIN_TAG_CARDS, sigmaShare: SIGMA_SHARE },
    prior: { trainMonths: CONTENT_PRIOR_TRAIN_MONTHS, keyMinDecks: PRIOR_KEY_MIN_DECKS, meanKeys: MEAN_SHORTFALL_KEYS },
  });
  const checkpointFile = path.join(
    DATA_DIR,
    'eval-cache',
    `ranker-slices-${createHash('sha1').update(signature).digest('hex').slice(0, 12)}.ckpt`,
  );
  let done: SliceResult[] = [];
  if (existsSync(checkpointFile)) {
    const saved = v8.deserialize(readFileSync(checkpointFile)) as SliceCheckpoint;
    if (saved.signature === signature) {
      done = saved.done;
      console.log(`eval:ranker: resuming from ${checkpointFile}: ${done.map((r) => r.id).join(', ')} done.`);
    }
  }
  mkdirSync(path.dirname(checkpointFile), { recursive: true });
  const run = { data, content: doesContent(snapshot.content), brackets, settings, decks, cards, needsWorlds, ...opts };
  for (const month of opts.months)
    for (const arm of RELEASE_SLICE_ARMS) {
      const id = `${month} ${arm}`;
      if (done.some((r) => r.id === id)) continue;
      done.push(clock.time(id, () => gradeSlice(run, month, arm)));
      writeFileSync(`${checkpointFile}.tmp`, v8.serialize({ signature, done } satisfies SliceCheckpoint));
      renameSync(`${checkpointFile}.tmp`, checkpointFile);
    }

  const lines = [
    '# Release slices (T119 step 1b)',
    '',
    `Run ${new Date().toISOString()} on the ${snapshot.remote ? 'hosted' : 'local'} snapshot of ${snapshot.takenAt}. Each slice arm is graded from its own base: ` +
      `player decks updated before the release month (day 0) or through the month after it (lagged), each stripped of cards first printed after its last month. ` +
      `Up to ${opts.fitDecks} of them fit the logit weights; every rate, pair, B, σ, N, p_content, α and slope comes from the rest. ` +
      `Graded: up to ${opts.evalDecks} player decks per slice arm, each hiding its new cards and ${RELEASE_SLICE_OLDER_HIDDEN} older nonland cards (a seeded draw); ` +
      `recall@${e.recallAt} over each set apart. Candidates are the learned arms' usual set plus every new card the deck's colours allow. ` +
      `Every interval is over commanders (each commander's decks averaged first), 95%, ${e.bootstrapResamples} resamples; "vs v2" is paired. EDHREC off.`,
    '',
    "- The day-0 arm reads today's Tagger tags, which may be fuller than on release day (recent sets carry 7.0–8.0 direct tags per card against 7–8.4 for older ones, so tagging seems to catch up within weeks).",
    "- Adds only: cut quality isn't graded here. `eval:holdout`'s planted-cut precision stays the only cut check, with its caveat, so a pass on adds isn't a pass on cuts.",
    '- "Two levels, with trigger families" turns the commander trigger families on: Task 4 settled them out of the needs model.',
    '',
    `**Bar (set before any result):** the content prior ("${SLICE_BAR_ARM}") beats v2's new-card recall with its interval clear of zero on at least 3 of the 4 day-0 ` +
      "slices and 2 of the 3 lagged ones (October has no lagged arm), and older-card recall doesn't fall.",
    '',
    '## Overview',
    '',
    `| Slice | New cards | Graded decks / commanders | Graded here | v2 new-card recall | Prior new-card recall | Prior vs v2, new cards | Prior vs v2, older cards | New-card interval clear of zero |`,
    '|---|---|---|---|---|---|---|---|---|',
    ...done.flatMap((r) => (r.overview ? [r.overview] : [])),
    '',
    '## Slices',
    '',
    ...done.flatMap((r) => r.lines),
    `Time: ${timings(clock.ms)}.`,
    '',
  ];
  const report = lines.join('\n');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `ranker-slices-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(file, report);
  rmSync(checkpointFile, { force: true });
  console.log(report);
  console.log(`eval:ranker: release-slice report in ${file} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
}

export async function evalRanker({
  snapshotOut,
  snapshotIn,
  heldAfter = DEFAULT_HELD_AFTER,
  fitDecks = DEFAULT_FIT_DECKS,
  evalDecks: evalDecksAsked,
  topdeckEvalDecks = DEFAULT_TOPDECK_EVAL_DECKS,
  dumpDir,
  nearDuplicate = DEFAULT_NEAR_DUPLICATE_JACCARD,
  final = false,
  bracketTest = false,
  countTopdeck = false,
  needsDryRun: dryRun = false,
  needsLambda = NEEDS_LAMBDA_PER_ROW,
  reviewDecks = 0,
  releaseSlices,
}: {
  /** Grade these release months' slices instead of the hold-out (T119 step 1b); empty for the default months. */
  releaseSlices?: readonly string[];
  /** Decks drawn for the blind side-by-side review (T119, Task 5); 0 writes none. */
  reviewDecks?: number;
  /** The needs model's ridge per row of X (T119; Task 4 settles it from `NEEDS_LAMBDA_PER_ROW_GRID`). */
  needsLambda?: number;
  /** Time and size the needs model's fit instead of running the experiment (T119, Task 2). */
  needsDryRun?: boolean;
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
  /** Held-out TopDeck decks graded as their own row (T119). */
  topdeckEvalDecks?: number;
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
  const clock = startClock();
  const started = Date.now();
  const snapshot = clock.time('load', () => readSnapshot(snapshotIn));
  const { data, brackets } = snapshot;
  // The learned arms' content features read the "does" tags only, as before the snapshot held "cares" tags.
  const content = doesContent(snapshot.content);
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
  if (dryRun) {
    const report = needsDryRun(snapshot, settings, config, heldAfter, fitDecks);
    const file = path.join(DATA_DIR, 'reports', `needs-dry-run-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, report);
    console.log(report);
    console.log(`eval:ranker: dry run report in ${file} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
    return;
  }
  if (releaseSlices) {
    runReleaseSlices(snapshot, settings, {
      months: releaseSlices.length > 0 ? releaseSlices : DEFAULT_RELEASE_SLICE_MONTHS,
      fitDecks,
      evalDecks: evalDecksAsked ?? DEFAULT_SLICE_EVAL_DECKS,
      nearDuplicate,
      needsLambda,
    });
    return;
  }
  const evalDecks = evalDecksAsked ?? DEFAULT_EVAL_DECKS;

  const { fit, base, graded, heldOutCount, deckCount, baseBySource, topdeckBase, topdeckGraded, topdeckHeldOutCount } = splitDecks(
    data,
    config,
    heldAfter,
    final,
    fitDecks,
    evalDecks,
    e.seed,
    bracketTest,
    bracketTest ? 0 : topdeckEvalDecks,
  );
  // Memory: the run never reads the full deck list again (the base holds its own filtered copies), nor EDHREC's pages
  // (off in every arm) or the mana fields (the repair check's). Dropping them frees about a gigabyte of heap.
  data.decks = [];
  data.pages = new Map();
  data.mana = new Map();
  console.log(
    `eval:ranker: snapshot ${snapshot.takenAt} (${snapshot.remote ? 'remote' : 'local'}), ${deckCount} decks: ${base.length} base (${baseBySource}), ${fit.length} fit, ` +
      `${heldOutCount} held out after ${heldAfter} in the ${final ? 'final' : 'development'} half (${graded.length} graded); ` +
      `TopDeck: ${topdeckBase.length} up to the cutoff for B's TopDeck arm, ${topdeckHeldOutCount} held out (${topdeckGraded.length} graded).`,
  );
  // T119's needs model: one world per fit (its columns), the fits themselves from the base once the checkpoint is read.
  const needsWorlds = Object.fromEntries(
    (Object.keys(NEEDS_FITS) as NeedsFitName[]).map((name) => [
      name,
      {
        data,
        content: snapshot.content,
        brackets,
        columns: needsColumns(snapshot.content, data, NEEDS_FITS[name]),
        hiddenCards: e.hiddenCards,
        seed: e.seed,
      },
    ]),
  ) as Record<NeedsFitName, NeedsWorld>;
  const needsTags = createHash('sha1')
    .update(needsWorlds.full.columns.tags.map((t) => snapshot.content.tagIds[t]).join(','))
    .digest('hex');
  // A checkpoint per run setting: the snapshot, the split, the guard, the features, the models and the needs settings. A
  // dump isn't resumable, so a dumping run keeps none.
  const signature = JSON.stringify({
    takenAt: snapshot.takenAt,
    heldAfter,
    fitDecks,
    evalDecks,
    topdeckEvalDecks,
    nearDuplicate,
    final,
    bracketTest,
    countsTopdeck: config.countTopdeckDecks,
    features: FEATURES,
    models: ALL_MODELS,
    appFeatures: LEARNED_ADD_FEATURES_V2,
    needs: {
      lambdaPerRow: needsLambda,
      hidingMix: NEEDS_HIDING_MIX,
      fits: NEEDS_FITS,
      sets: NEEDS_FEATURE_SETS,
      tags: needsTags,
      minTagCards: MIN_TAG_CARDS,
      sigmaShare: SIGMA_SHARE,
      partial: PARTIAL_COMPLETENESS,
      echo: ECHO_GUARD_QUANTILE,
    },
    // The v2 inputs: band counts from the tally's own rule and each deck's asked bracket (T114).
    counting: 'bands-v2',
    review: { decks: reviewDecks, arms: REVIEW_ARMS, draw: 'lists-differ' },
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
  const needsFits: NeedsFits =
    checkpoint?.needsFits ??
    clock.time('needs fits', () => {
      const fits = {} as NeedsFits;
      for (const name of Object.keys(NEEDS_FITS) as NeedsFitName[]) {
        fits[name] = fitNeeds(needsWorlds[name], NEEDS_FITS[name].withTopdeck ? [...base, ...topdeckBase] : base, needsLambda);
        console.log(
          `eval:ranker: needs fit "${name}": ${needsWorlds[name].columns.deckColumns} deck columns, ${fits[name].rows.fit} rows.`,
        );
      }
      return fits;
    });
  const variants = Object.fromEntries(
    (Object.keys(NEEDS_FITS) as NeedsFitName[]).map((name) => [name, { world: needsWorlds[name], fit: needsFits[name] }]),
  ) as NeedsVariants;
  const needs: NeedsContext = { variants, sets: NEEDS_FEATURE_SETS, globalProfile: meanProfile(needsWorlds.full, base) };
  // Tag coherence (T119): how well each B predicts held-out player and TopDeck decks' own tag counts, by band.
  const residuals = clock.time('residuals', () =>
    [
      ...graded.map((deck) => ({ deck, source: 'player' as const })),
      ...topdeckGraded.map((deck) => ({ deck, source: 'TopDeck' as const })),
    ].flatMap(({ deck, source }) => {
      const crowd = deckResidual(needsWorlds.full, needsFits.full, deck);
      const withTopdeck = deckResidual(needsWorlds.topdeck, needsFits.topdeck, deck);
      if (!crowd || !withTopdeck) return [];
      return [{ source, band: bandOf(estimateDeck(deck, data, brackets)), crowd, withTopdeck }];
    }),
  );
  const world = clock.time('world', () => buildWorld(data, content, brackets, base, settings, nearDuplicate, needs));
  const isStaple = (id: number) => world.safeBaseline(id) >= e.stapleBaselineRate;
  const isNewFor = (deck: EvalDeck) => (id: number) => {
    const release = data.facts.get(id)?.releaseMonth;
    return release !== null && release !== undefined && monthIndex(deck.month) - monthIndex(release) <= NEW_CARD_MONTHS;
  };

  let fitGraded = checkpoint?.fitGraded ?? 0;
  let models: FittedModel[] = checkpoint?.models ?? [];
  let appRanker: LearnedRanker | null = checkpoint?.appRanker ?? null;
  if (!checkpoint) {
    // Fit set: candidates and features, kept for fitting, then let go. The mixed fit set holds the same decks, each cut
    // to a level of the hiding mix (the hold-out's hiding alone reuses the deck's own rows).
    const fitGroups: RankGroup[] = [];
    const mixedGroups: RankGroup[] = [];
    const appGroups: (RankGroup & { totals: Float64Array })[] = [];
    const fitDump = dumpDir ? new Dump(dumpDir, 'fit') : null;
    fitGraded = clock.time('fit features', () =>
      forEachCase(world, fit, (c, ctx) => {
        const hidden = new Set(c.hidden);
        const positives = c.candidates.flatMap((id, row) => (hidden.has(id) ? [row] : []));
        const group = { features: c.features, rows: c.candidates.length, positives };
        if (positives.length > 0) fitGroups.push(group);
        const depth = depthOf(e.seed, FIT_DEPTH_SALT, c.deck.id, NEEDS_HIDING_MIX);
        const cut = depth === undefined ? null : deckCase(world, ctx, c.deck, false, { completeness: depth });
        if (depth === undefined) {
          if (positives.length > 0) mixedGroups.push(group);
        } else if (cut) {
          const cutPositives = cut.candidates.flatMap((id, row) => (hidden.has(id) ? [row] : []));
          if (cutPositives.length > 0) mixedGroups.push({ features: cut.features, rows: cut.candidates.length, positives: cutPositives });
        }
        const appPositives = c.app.ids.flatMap((id, row) => (hidden.has(id) ? [row] : []));
        if (appPositives.length > 0)
          appGroups.push({ features: c.app.features, rows: c.app.ids.length, positives: appPositives, totals: c.app.todayTotals });
        fitDump?.write(c, ctx, {}, isStaple, isNewFor(c.deck));
      }),
    );
    appRanker = clock.time('fitting', () =>
      exportedRanker(appGroups, snapshot.takenAt, heldAfter, world.spec.params, config.countTopdeckDecks),
    );
    appGroups.length = 0;
    fitDump?.close();
    console.log(
      `eval:ranker: ${fitGraded} fit decks, ${fitGroups.reduce((s, g) => s + g.rows, 0)} candidate rows; ` +
        `mixed fit set ${mixedGroups.length} decks, ${mixedGroups.reduce((s, g) => s + g.rows, 0)} rows.`,
    );
    models = clock.time('fitting', () =>
      ALL_MODELS.map((m) => {
        const columns = columnsOf(m);
        const groups = NEEDS_MODEL_NAMES.has(m.name) ? mixedGroups : fitGroups;
        return { ...m, columns, fit: fitConditionalLogit(groups, DIMS, LOGIT_OPTIONS, columns) };
      }),
    );
    fitGroups.length = 0;
    mixedGroups.length = 0;
  }

  // Held-out decks: every arm on the same decks and hidden cards. Today ranks its own list; the learned arms rank the
  // wider candidate set, except the one that re-ranks today's list alone.
  const grader: Grader = checkpoint?.grader ?? { arms: new Map(), buckets: new Map(), coverage: { candidates: [], today: [] } };
  const doneKeys = checkpoint?.doneKeys ?? new Set<string>();
  let gradedBefore = checkpoint?.evalGraded ?? 0;
  const bracketGrades: BracketGrades = checkpoint?.bracketGrades ?? { cells: new Map(), overlap: new Map() };
  const needsRecords: NeedsDeckRecord[] = checkpoint?.needsRecords ?? [];
  const topdeckDoneKeys = checkpoint?.topdeckDoneKeys ?? new Set<string>();
  const topdeckRecords: NeedsDeckRecord[] = checkpoint?.topdeckRecords ?? [];
  const review: ReviewEntry[] = checkpoint?.review ?? [];
  if (!appRanker) throw new Error('eval:ranker: no exported ranker was fitted.');
  const ranker: LearnedRanker = appRanker;
  const save = () => {
    if (checkpointFile)
      saveCheckpoint(checkpointFile, {
        signature,
        fitGraded,
        models,
        appRanker: ranker,
        doneKeys,
        evalGraded: gradedBefore,
        grader,
        bracketGrades,
        needsFits,
        needsRecords,
        topdeckDoneKeys,
        topdeckRecords,
        review,
      });
  };
  save();
  const evalDump = dumpDir ? new Dump(dumpDir, 'eval') : null;
  const popIndex = IX['commander rate (logit)'];
  const gradedNow = clock.time('grading', () =>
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
        FEATURES.forEach((f, i) => {
          if (CONSTANT_IN_DECK.has(f.name) || f.family === 'prior' || (NEEDS_FAMILIES.has(f.family) && !ALONE_NEEDS.has(f.name))) return;
          const sign = LOWER_IS_BETTER.has(f.name) ? -1 : 1;
          rankings.set(
            `alone: ${f.name}`,
            rankBy(
              c.candidates,
              (row) => sign * at(row, i),
              (row) => at(row, popIndex),
            ),
          );
        });
        const appScores = c.app.ids.map((_, row) =>
          learnedLinearScore(Float64Array.from(c.app.features.subarray(row * APP_DIMS, (row + 1) * APP_DIMS)), ranker),
        );
        rankings.set(
          APP_ARM,
          c.app.ids
            .map((id, row) => ({ id, s: appScores[row] ?? 0 }))
            .sort((a, b) => b.s - a.s || a.id - b.id)
            .map((x) => x.id),
        );
        grade(grader, world, c, ctx, rankings);
        // T119: the needs arms' recall per deck, for the headline, the echo guard and the partial decks.
        const record: NeedsDeckRecord = {
          key: ctx.key,
          band: bandOf(c.estimated),
          distance: profileDistance(deckView(needs.variants.full.world, c.visible), ctx.needsProfile),
          recall: {},
          deep: {},
        };
        const note = (label: string, ranked: readonly number[], of: DeckCase) => {
          const r = deckRecall(world, of, ranked);
          record.recall[label] = r.recall;
          record.deep[label] = r.deep;
        };
        for (const m of NEEDS_MODELS) note(m.name, rankings.get(m.name) ?? [], c);
        const hiddenRows = c.candidates.flatMap((id, row) => (c.hidden.includes(id) ? [row] : []));
        if (hiddenRows.length > 0 && rows > 1) {
          record.hiddenZ = {};
          for (const name of SURPLUS_DIAGNOSTIC) {
            const i = IX[name];
            let sum = 0;
            let squares = 0;
            for (let row = 0; row < rows; row++) {
              const v = at(row, i);
              sum += v;
              squares += v * v;
            }
            const m = sum / rows;
            const sd = Math.sqrt(Math.max(0, squares / rows - m * m));
            record.hiddenZ[name] = sd > 0 ? mean(hiddenRows.map((row) => (at(row, i) - m) / sd)) : 0;
          }
        }
        const partialArms = models.filter((m) => PARTIAL_ARMS.has(m.name));
        for (const completeness of PARTIAL_COMPLETENESS) {
          const p = deckCase(world, ctx, c.deck, bracketTest, { completeness });
          if (!p) continue;
          for (const m of partialArms) {
            const scores = linearScores(p.features, p.candidates.length, DIMS, m.fit);
            note(
              partialLabel(m.name, completeness),
              rankBy(
                p.candidates,
                (row) => scores[row] ?? 0,
                (row) => p.features[row * DIMS + popIndex] ?? 0,
              ),
              p,
            );
          }
        }
        const [baseTop, needsTop] = REVIEW_ARMS.map((arm) => (rankings.get(arm) ?? []).slice(0, e.recallAt));
        const needsTopSet = new Set(needsTop);
        record.topDiff = (baseTop ?? []).filter((id) => !needsTopSet.has(id)).length;
        needsRecords.push(record);
        if (reviewDecks > 0 && record.topDiff > 0)
          keepForReview(
            review,
            {
              draw: stableUnit(`${e.seed}:${REVIEW_SALT}:${c.deck.id}`),
              deckId: c.deck.id,
              key: ctx.key,
              band: record.band,
              commanderIds: c.deck.commanderIds,
              visible: c.visible,
              lists: Object.fromEntries(REVIEW_ARMS.map((arm) => [arm, (rankings.get(arm) ?? []).slice(0, e.recallAt)])),
            },
            reviewDecks,
          );
        if (bracketTest && c.declared !== null) {
          const band = bandOf(c.declared);
          recordCell(bracketGrades, `${TODAY}|${band}|-`, deckRecall(world, c, c.today));
          // A model's ranking of the wider candidates, or the exported weights' of today's list, at the bracket asked.
          const rankAsked = (name: string, asked: number): number[] | null => {
            if (name === APP_ARM) {
              const asking = new Float32Array(c.app.features.length);
              writeAppFeatures(world, c.app.inputs, asking, asked);
              const scores = c.app.ids.map((_, row) =>
                learnedLinearScore(Float64Array.from(asking.subarray(row * APP_DIMS, (row + 1) * APP_DIMS)), ranker),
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
  save();

  // TopDeck's held-out decks (T119): the needs arms only, recorded apart from the player decks' grades.
  const needsModels = models.filter((m) => NEEDS_MODEL_NAMES.has(m.name));
  const topdeckNow = clock.time('grading TopDeck', () =>
    forEachCase(
      world,
      topdeckGraded,
      (c, ctx) => {
        const record: NeedsDeckRecord = {
          key: ctx.key,
          band: bandOf(c.estimated),
          distance: profileDistance(deckView(needs.variants.full.world, c.visible), ctx.needsProfile),
          recall: {},
          deep: {},
        };
        for (const m of needsModels) {
          const scores = linearScores(c.features, c.candidates.length, DIMS, m.fit);
          const r = deckRecall(
            world,
            c,
            rankBy(
              c.candidates,
              (row) => scores[row] ?? 0,
              (row) => c.features[row * DIMS + popIndex] ?? 0,
            ),
          );
          record.recall[m.name] = r.recall;
          record.deep[m.name] = r.deep;
        }
        topdeckRecords.push(record);
      },
      {
        skip: topdeckDoneKeys,
        afterKey: (key) => {
          topdeckDoneKeys.add(key);
          if (topdeckDoneKeys.size % CHECKPOINT_EVERY_KEYS === 0) save();
        },
      },
    ),
  );
  console.log(`eval:ranker: graded ${topdeckNow} TopDeck decks this run, ${topdeckRecords.length} in all.`);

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
  const order = (s: ArmSummary) =>
    s.arm === TODAY ? 0 : s.arm === TODAY_ALL ? 1 : s.arm.startsWith('learned') ? 2 : s.arm.startsWith('needs:') ? 3 : 4;
  const sorted = [...summaries].sort((a, b) => order(a) - order(b) || (order(a) === 4 ? b.recall.mean - a.recall.mean : 0));
  for (const s of sorted) lines.push(row(s));
  lines.push(...needsReport(needsRecords, needsFits, variants, needsLambda, final, e));
  const diffs = needsRecords.flatMap((r) => (r.topDiff === undefined ? [] : [r.topDiff]));
  lines.push(
    '',
    `Top-${e.recallAt} lists, "${NEEDS_ARM}" against the baseline: ${mean(diffs).toFixed(2)} cards of ${e.recallAt} differ per deck on average; ` +
      `${pct(diffs.filter((d) => d === 0).length / Math.max(1, diffs.length))} of ${diffs.length} decks have the same list. ` +
      `The blind review draws only from decks whose lists differ.`,
  );
  lines.push(...topdeckReport(needsRecords, topdeckRecords, residuals, e));
  if (bracketTest) lines.push(...bracketReport(bracketGrades, e));
  lines.push(
    '',
    '## Learned weights',
    '',
    'Per standardised feature (one standard deviation over the fit set), so sizes compare across features.',
    '',
  );
  // One table for the learned ladder and one for the needs arms, each with the features its models read.
  for (const group of [models.filter((m) => !m.name.startsWith('needs:')), models.filter((m) => m.name.startsWith('needs:'))]) {
    lines.push(
      `| Feature | ${group.map((m) => m.name.replace(/^(learned|needs): /, '')).join(' | ')} |`,
      `|---|${group.map(() => '---|').join('')}`,
    );
    FEATURES.forEach((f, i) => {
      if (!group.some((m) => m.columns.includes(i))) return;
      const cells = group.map((m) => {
        const j = m.columns.indexOf(i);
        return j === -1 ? '' : (m.fit.weights[j] ?? 0).toFixed(3);
      });
      lines.push(`| ${f.name} (${f.family}) | ${cells.join(' | ')} |`);
    });
    lines.push('');
  }
  lines.push(
    '',
    `Newton steps: ${models.map((m) => `${m.name.replace('learned: ', '')} ${m.fit.logLikelihood.length}`).join(', ')}.`,
    '',
    `Time: ${timings(clock.ms)}.`,
    '',
  );
  const exported = writeExport(ranker, new Date().toISOString().replace(/[:.]/g, '-'));
  lines.push(`Exported weights: ${exported.json}; SQL for app_config.learned_ranker: ${exported.sql}.`, '');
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
  if (reviewDecks > 0) {
    const written = writeReview(review, e.seed, { stamp, takenAt: snapshot.takenAt, final, top: e.recallAt, hidden: e.hiddenCards });
    console.log(
      `eval:ranker: review of ${written.decks} decks in ${written.file} (key in ${written.keyFile}); ` +
        `build its page with \`cli eval:review-page --from ${written.file}\` (the snapshot's database: \`--env-file=.env.hosted.readonly\` for a hosted one).`,
    );
  }
  if (checkpointFile) rmSync(checkpointFile, { force: true });
  console.log(report);
  console.log(`eval:ranker: report in ${dir} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
}
