import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  askedBandOf,
  cedhRates,
  competitiveShare,
  deckBracket,
  isCheckedComplete,
  powerBracket,
  powerCeiling,
  powerCutsFrom,
  POWER_GROUPS,
  type BracketBand,
  type ComboIndex,
  type PowerCuts,
  type PowerGroup,
} from '@mtg/core/commander';
import { CURVE_CARDS_OFF_MAX } from '@mtg/core/journey';
import type { Bracket, StatTargets } from '@mtg/core/contract';
import type { GradeInputsOf, ScoringConfig } from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import { DATA_DIR } from '../lib/config';
import { TOPDECK_SOURCE } from '../lib/corpus';
import { NO_PROGRESS, type Progress } from '../lib/eval-progress';
import {
  CHECKLIST_VERSION,
  cellKey,
  changesSection,
  checklistChanges,
  checklistSection,
  DIGEST_HEAD,
  digestRows,
  parseChecklistSummary,
  rulesBroken,
  summariseCell,
  type BuildChecklist,
  type ChecklistSummary,
} from './build-checklist';
import {
  checklistGrader,
  EVAL_ONLY_TAG_IDS,
  groupTargetsOver,
  STRATUM_TITLE,
  strataOf,
  type PlayedBand,
  type Stratum,
} from './eval-build-checklist';
import {
  anchoredBrackets,
  aggregate,
  buildFor,
  buildTraining,
  estimateDeck,
  groupBy,
  isPlayerDeck,
  mean,
  pct,
  setModel,
  startClock,
  timings,
  trainingPairs,
  type BuildOptions,
  type Clock,
  type Data,
  type EvalDeck,
  type SetModel,
  type Settings,
} from './eval-holdout';

/**
 * The bracket check (`cli eval:ranker --bracket-builds`, T139): does a Build at bracket N play at bracket N?
 *
 * The snapshot's most-decked commanders are built at brackets 2 to 5 (5 with the Tournament switch on and off), from
 * every card and from the owner's ManaBox collection, under the app's own Build settings (`app_config.scoring.build`,
 * the snapshot's learned row or `--row`).
 * Each build is read twice: by our rules (`deckBracket`: Game Changers, mass land denial, extra turns, combos; 2 to 5)
 * and by its power (`powerBracket`: the mean cEDH rate of its nonland cards against cut points from the corpus). The
 * shown reading is the higher one; only an exact shown match succeeds.
 *
 * cEDH rates and cut points come from the base side of the split only (decks up to `--held-after`). Recovery, beside it,
 * is the share of held-out decks' nonland cards the all-card build holds, for the commander's decks at that bracket
 * (TopDeck's for 5 with the switch on, the high group's with it off). Reads only; the report holds aggregates, never a decklist or a collection. Explicit --also builds go in a separate local panel file.
 */

/** Commanders built: the base's most-decked, enough to span colours and plans without one commander outweighing the rest. */
export const BRACKET_BUILD_COMMANDERS = 50;

/** The group a player deck's rules reading of 5 counts in: the high group, as the corpus counts it (`bandOf`). */
const HIGH_GROUP: PowerGroup = 4;

/** What a Build is asked for: a bracket, and at 5 the Tournament (cEDH) switch (v49). */
export interface BuildAsk {
  bracket: Bracket;
  competitive: boolean;
}
/** The check's asks: brackets 2 to 4, then 5 with the switch on and with it off. */
interface Ask extends BuildAsk {
  bracket: PowerGroup;
  label: string;
}
const ASKS: readonly Ask[] = [
  ...([2, 3, 4] as const).map((bracket) => ({ bracket, competitive: false, label: String(bracket) })),
  { bracket: 5, competitive: true, label: '5, switch on' },
  { bracket: 5, competitive: false, label: '5, switch off' },
];
const sameAsk = (row: Pick<BuildRow, 'asked' | 'competitive'>, ask: Ask) =>
  row.asked === ask.bracket && row.competitive === ask.competitive;

type Mode = 'allCards' | 'collection';
const MODE_TITLE: Record<Mode, string> = { allCards: 'From all cards', collection: 'From the ManaBox collection' };

/** What the check reads from one deck: both brackets, and the signals behind them. */
export interface DeckReading {
  rules: Bracket;
  power: PowerGroup;
  shown: Bracket;
  gameChangers: number;
  tutors: number;
  combos: number;
  share: number;
}

export interface Reader {
  /** The reading of a deck's 99 (basics left out) under its commanders. */
  read: (cardIds: readonly number[], commanderIds: readonly number[]) => DeckReading;
  cuts: PowerCuts;
}

/** Complete, checkable combos the deck holds: every named piece in it, the commander pieces among its commanders. */
export function completeCombos(ids: ReadonlySet<number>, commanders: ReadonlySet<number>, index: ComboIndex): number {
  const seen = new Set<string>();
  for (const id of ids) {
    for (const c of index.get(id) ?? []) {
      if (seen.has(c.variantId) || !isCheckedComplete(c)) continue;
      if (c.pieces.every((p) => ids.has(p)) && c.commanderPieces.every((p) => commanders.has(p))) seen.add(c.variantId);
    }
  }
  return seen.size;
}

/**
 * The power reading's calibration, from the base side alone (T139): each card's cEDH rate over TopDeck's base decks, and
 * the cut points, the median share of the base's player decks per rules group and of TopDeck's for 5.
 */
export function powerCalibration(input: {
  data: Data;
  /** Anchored to the base side (`anchoredBrackets`): every base deck is read. */
  brackets: BracketData;
  base: readonly EvalDeck[];
  topdeckBase: readonly EvalDeck[];
  clock: Clock;
}) {
  const { data, brackets, clock } = input;
  const isNonland = (id: number) => data.nonland.has(id);
  const isGameChanger = (id: number) => data.gameChangers.has(id);
  const rates = clock.time('cedh', () => cedhRates(input.topdeckBase, (id) => data.facts.get(id)?.identity));
  // As `bracket_power_rates` serves them: a card every deck runs says nothing about one.
  for (const id of brackets.cards.everyDeck ?? []) rates.delete(id);
  const cedhRate = (id: number) => rates.get(id) ?? 0;
  const shareOf = (cardIds: readonly number[]) => competitiveShare(cardIds.filter(isNonland), cedhRate);
  const rulesOf = (cardIds: readonly number[], commanderIds: readonly number[]) =>
    deckBracket(cardIds, commanderIds, brackets.combosByCard, isGameChanger, brackets.cards, brackets.rules);
  const groupShares: Record<PowerGroup, number[]> = { 2: [], 3: [], 4: [], 5: [] };
  const decks = clock.time('cuts', () =>
    [...input.base.filter(isPlayerDeck), ...input.topdeckBase].map((d) => {
      const rules = d.source === TOPDECK_SOURCE ? rulesOf(d.cardIds, d.commanderIds) : estimateDeck(d, data, brackets);
      // Only TopDeck's decks make the tournament group; a player deck our rules read at 5 is a high-group deck.
      const group = (d.source === TOPDECK_SOURCE ? 5 : Math.min(rules, HIGH_GROUP)) as PowerGroup;
      const share = shareOf(d.cardIds);
      groupShares[group].push(share);
      return { d, group, rules, share };
    }),
  );
  return { rates, cedhRate, shareOf, rulesOf, cuts: powerCutsFrom(groupShares), decks };
}

/** A commander set's Deck stats targets: today's, and per bracket group. */
export interface TargetSets {
  targets: StatTargets;
  bandTargets: ReadonlyMap<BracketBand, StatTargets>;
}

export interface SiteBuildsInput {
  data: Data;
  brackets: BracketData;
  /** Deck stats' targets as the app serves them (`checklistGrader`). */
  grader: Pick<ReturnType<typeof checklistGrader>, 'targetsFor' | 'servedFor' | 'bandTargetsFor'>;
  /** The base side's cut points and cEDH rates (`powerCalibration`). */
  cuts: PowerCuts;
  cedhRate: (id: number) => number;
  /** `buildFor`, or a stand-in under test. */
  build?: typeof buildFor;
}

/**
 * Builds as the app makes them (`getBuild`), for the bracket check and the rebuild test's live arms: aimed at the Deck
 * stats targets the app passes Build, and held under the power limit `buildDeck` works out from the stored cut points.
 */
export function siteBuilds(input: SiteBuildsInput) {
  const { data, brackets, grader, cuts, cedhRate } = input;
  const build = input.build ?? buildFor;
  /** A set's targets as the Build checklist grades them, today's and per bracket group, worked out once per set. */
  const targetsOf = (model: SetModel, decks: readonly EvalDeck[]): TargetSets => {
    const targets = grader.targetsFor(model, decks);
    return { targets, bandTargets: grader.bandTargetsFor(model, targets, decks) };
  };
  /**
   * A set's targets as the app hands them to Build (`statTargetsFor`, then `targetsAtBracket` per group). They differ
   * from `targetsOf` only where a bracket group is too small for its own lines: the app then reads its overall lines,
   * curve and types blended toward typical decks, where the checklist's today reads the commander's own curve.
   */
  const servedTargetsOf = (model: SetModel, decks: readonly EvalDeck[]): TargetSets => {
    const targets = grader.servedFor(model, decks);
    return { targets, bandTargets: groupTargetsOver(targets, targets) };
  };
  /**
   * One build under `settings`: today's targets, or with `scoring.corpus.bandTargets` on the asked bracket's group's,
   * as the app passes Build `targetsAtBracket` (T143); with `scoring.corpus.bandMatched` on, the power limit (T139).
   */
  const buildAt = (
    commanderIds: readonly number[],
    model: SetModel,
    ask: BuildAsk,
    sets: TargetSets,
    settings: Settings,
    month: string,
    owned?: ReadonlySet<number>,
    options: Pick<BuildOptions, 'pairs' | 'gradeInputs'> = {},
  ) => {
    const { bracket: asked, competitive } = ask;
    const { corpus } = settings.scoring;
    const targets = corpus.bandTargets ? (sets.bandTargets.get(askedBandOf(asked, competitive)) ?? sets.targets) : sets.targets;
    // As `buildDeck` aims: Unlimited (5, switch off) at bracket 4's share with no ceiling, tournament play at 5's.
    const target = asked <= 2 ? 0 : (cuts[asked === 5 && !competitive ? HIGH_GROUP : (asked as PowerGroup)] ?? 0);
    return build(commanderIds, asked, model, settings, data, brackets, month, owned, {
      ...options,
      statTargets: targets,
      ...(competitive ? { competitive } : {}),
      ...(corpus.bandMatched ? { powerLimit: { cuts, ceiling: powerCeiling(asked, cuts), target, rate: cedhRate } } : {}),
    });
  };
  return { targetsOf, servedTargetsOf, buildAt };
}

export interface BracketBuildsInput {
  data: Data;
  brackets: BracketData;
  /** The base side's counted decks: every rate, pair and cut point comes from them. */
  base: readonly EvalDeck[];
  /** Held-out player decks (recovery at 2 to 4). */
  heldOut: readonly EvalDeck[];
  /** TopDeck's decks on the base side (cEDH rates and the cut for 5) and held out (recovery at 5). */
  topdeckBase: readonly EvalDeck[];
  topdeckHeldOut: readonly EvalDeck[];
  settings: Settings;
  /** Build's scoring as the app reads it: the snapshot's settings with its learned row (or `--row`). */
  scoring: ScoringConfig;
  cardTags: ReadonlyMap<number, readonly number[]>;
  tagIds: readonly string[];
  /** The ManaBox collection's card ids (from `cli eval:collections --manabox`). */
  collection: ReadonlySet<number>;
  /** More collections the top commanders are built from for the Build checklist only (T142), each with its label. */
  binders?: readonly { label: string; ids: ReadonlySet<number> }[];
  /** Scryfall keywords by card, lower case: flash counts as instant speed in the checklist. */
  keywords: ReadonlyMap<number, readonly string[]>;
  /**
   * Commanders built beside the top ones, by the start of a commander's name (case ignored): shown in the per-commander
   * table only, so the reach tables always read the same commanders.
   */
  also?: readonly string[];
  /** A Build checklist summary from an earlier run (`build-checklist-<time>.json`): the report lists what moved. */
  checklistAgainst?: string;
  /** The checklist's "almost never played" bar: the snapshot's pair gate, whatever gate the builds ran with (T145). */
  playedMin: number;
  /** Where that bar reads a card's rate: every bracket, or the asked bracket's band and above (T145). */
  playedBand: PlayedBand;
  /** With a v5 learned row (T131): each card's grade inputs under a commander set, which its builds read. */
  gradeInputs?: (key: string, commanderIds: readonly number[]) => GradeInputsOf;
  describe: string;
  /** Where each commander's builds are saved once done, so a stopped run continues; unset, nowhere. */
  progress?: Progress;
}

interface BuildRow {
  key: string;
  /** Built through `also`: left out of the reach tables. */
  extra: boolean;
  asked: PowerGroup;
  /** The Tournament (cEDH) switch, at 5 only. */
  competitive: boolean;
  mode: Mode;
  reading: DeckReading;
  open: number;
  /** All cards only: the share of the commander's held-out decks at this bracket the build holds; null without any. */
  recovery: number | null;
  checklist: BuildChecklist;
}

/** What one part of the run (a commander set in one sample) adds to the report, and the same over the parts done. */
interface Pieces {
  rows: BuildRow[];
  checklists: { group: 'top' | Stratum; mode: string; ask: string; checklist: BuildChecklist }[];
  yardstick: BuildChecklist[];
  /** Table rows of the win routes. */
  plans: string[];
  /** The `also` panel's decklists, line by line. */
  lists: string[];
}

const newPieces = (): Pieces => ({ rows: [], checklists: [], yardstick: [], plans: [], lists: [] });

/** Runs the bracket check and writes `bracket-builds-<time>.md` under MTG_DATA_DIR/reports; returns the report's path. */
export function runBracketBuilds(input: BracketBuildsInput): string {
  const { data, base, settings } = input;
  const brackets = anchoredBrackets(input.brackets, base);
  const clock = startClock();
  const isNonland = (id: number) => data.nonland.has(id);
  const isGameChanger = (id: number) => data.gameChangers.has(id);
  const tutorIndex = input.tagIds.indexOf(EVAL_ONLY_TAG_IDS.tutor);
  const landTutorIndex = input.tagIds.indexOf(EVAL_ONLY_TAG_IDS.landTutor);
  if (tutorIndex < 0) throw new Error('eval:ranker --bracket-builds: the snapshot has no Tagger tutor tag.');
  const isTutor = (id: number) => {
    const tags = input.cardTags.get(id);
    return isNonland(id) && !!tags && tags.includes(tutorIndex) && !tags.includes(landTutorIndex);
  };

  // cEDH rates and the cut points, from the base side.
  const {
    rates,
    cedhRate,
    shareOf,
    rulesOf,
    cuts,
    decks: corpusDecks,
  } = powerCalibration({
    data,
    brackets,
    base,
    topdeckBase: input.topdeckBase,
    clock,
  });
  const corpusRows: Record<PowerGroup, DeckReading[]> = { 2: [], 3: [], 4: [], 5: [] };
  const signalsOf = (d: EvalDeck) => {
    const ids = new Set([...d.commanderIds, ...d.cardIds]);
    return {
      gameChangers: [...ids].filter(isGameChanger).length,
      tutors: d.cardIds.filter(isTutor).length,
      combos: completeCombos(ids, new Set(d.commanderIds), brackets.combosByCard),
    };
  };
  console.log('Calibrated power cuts', JSON.stringify(cuts));
  const read = (cardIds: readonly number[], commanderIds: readonly number[]): DeckReading => {
    const rules = rulesOf(cardIds, commanderIds);
    const share = shareOf(cardIds);
    const power = powerBracket(share, cuts);
    const ids = new Set([...commanderIds, ...cardIds]);
    return {
      rules,
      power,
      shown: Math.max(rules, power) as Bracket,
      gameChangers: [...ids].filter(isGameChanger).length,
      tutors: cardIds.filter(isTutor).length,
      combos: completeCombos(ids, new Set(commanderIds), brackets.combosByCard),
      share,
    };
  };
  // The corpus's own groups as a yardstick: a sample would do, but every deck is cheap enough.
  clock.time('corpus', () => {
    for (const { d, group, rules, share } of corpusDecks) {
      const power = powerBracket(share, cuts);
      corpusRows[group].push({ rules, power, shown: Math.max(rules, power) as Bracket, share, ...signalsOf(d) });
    }
  });

  const training = clock.time('rates', () => buildTraining(aggregate(base, data, brackets, input.topdeckBase), data));
  const trainingDecks = groupBy(base, (d) => d.key);
  training.pairs = clock.time('pairs', () => trainingPairs(base, trainingDecks, data, settings.pairs));
  const nameOf = (commanderIds: readonly number[]) => commanderIds.map((id) => data.catalog.get(id)?.name ?? `#${id}`).join(' + ');
  const ranked = [...trainingDecks]
    .map(([key, decks]) => ({ key, decks: decks.filter(isPlayerDeck), extra: false }))
    .filter((k) => k.decks.length > 0)
    .sort((a, b) => b.decks.length - a.decks.length || a.key.localeCompare(b.key));
  const top = ranked.slice(0, BRACKET_BUILD_COMMANDERS);
  const panel = new Set<string>();
  const extras = (input.also ?? []).map((prefix) => {
    const found = ranked.find((k) => nameOf(k.decks[0]!.commanderIds).toLowerCase().startsWith(prefix.toLowerCase()));
    if (!found) throw new Error(`eval:ranker --bracket-builds: no base decks for a commander named "${prefix}…".`);
    panel.add(found.key);
    return { ...found, extra: true };
  });
  const keys = [...top, ...extras.filter((x) => !top.some((t) => t.key === x.key))];
  const month = input.heldOut.reduce((latest, d) => (d.month > latest ? d.month : latest), '');
  const heldOutByKey = groupBy(input.heldOut, (d) => d.key);
  const topdeckByKey = groupBy(input.topdeckHeldOut, (d) => d.key);
  const buildSettings: Settings = { ...settings, scoring: input.scoring };

  // The Build checklist (T142): targets as the app serves them, per bracket group, and each build's grade.
  const grader = checklistGrader({
    data,
    brackets,
    base,
    settings,
    buildSettings,
    cardTags: input.cardTags,
    tagIds: input.tagIds,
    keywords: input.keywords,
    playedMin: input.playedMin,
    playedBand: input.playedBand,
  });
  const total = newPieces();
  const { rows, checklists, yardstick, plans, lists } = total;
  let part = total;
  /** Runs one part, whose builds add to it alone, or takes what a stopped run saved of it; then adds it to the total. */
  const inPart = (name: string, work: () => void) => {
    const done = (input.progress ?? NO_PROGRESS).unit(name, () => {
      part = newPieces();
      work();
      return part;
    });
    rows.push(...done.rows);
    checklists.push(...done.checklists);
    yardstick.push(...done.yardstick);
    plans.push(...done.plans);
    lists.push(...done.lists);
  };
  // Builds as the app makes them, aiming for the same Deck stats targets the checklist grades them against.
  const site = siteBuilds({ data, brackets, grader, cuts, cedhRate });
  const { targetsOf } = site;
  const buildAt = (
    key: string,
    commanderIds: readonly number[],
    model: SetModel,
    ask: Ask,
    sets: TargetSets,
    owned?: ReadonlySet<number>,
  ) =>
    site.buildAt(
      commanderIds,
      model,
      ask,
      sets,
      buildSettings,
      month,
      owned,
      input.gradeInputs ? { gradeInputs: input.gradeInputs(key, commanderIds) } : {},
    );
  const gradeBuild = (
    name: string,
    commanderIds: readonly number[],
    model: SetModel,
    sets: TargetSets,
    ask: Ask,
    built: ReturnType<typeof buildFor>,
    owned?: ReadonlySet<number>,
  ) =>
    grader.grade({
      name,
      commanderIds,
      cardIds: [...built.nonbasic],
      basicEntries: built.basicEntries,
      asked: ask.bracket,
      competitive: ask.competitive,
      ...sets,
      model,
      winRoute: built.winPlan !== null && built.winPlan !== undefined,
      openSlots: built.open ?? 0,
      ...(owned ? { owned } : {}),
    });

  const names = new Map<string, string>();
  clock.time('builds', () => {
    for (const { key, decks, extra } of keys) {
      const commanderIds = decks[0]!.commanderIds;
      names.set(key, nameOf(commanderIds));
      inPart(`builds ${key}`, () => {
        const model = setModel(commanderIds, training, settings, data);
        const sets = targetsOf(model, decks);
        // The commander's held-out decks by our bracket (5 in the high group), TopDeck's for tournament play.
        const answers = new Map<PowerGroup, EvalDeck[]>(POWER_GROUPS.map((g) => [g, []]));
        for (const d of heldOutByKey.get(key) ?? [])
          answers.get(Math.min(estimateDeck(d, data, brackets), HIGH_GROUP) as PowerGroup)?.push(d);
        answers.set(5, topdeckByKey.get(key) ?? []);
        for (const ask of ASKS) {
          const { bracket: asked, competitive } = ask;
          for (const mode of ['allCards', 'collection'] as const) {
            const owned = mode === 'collection' ? input.collection : undefined;
            const built = buildAt(key, commanderIds, model, ask, sets, owned);
            const cardIds = [...built.nonbasic];
            if (input.scoring.corpus.bandMatched && built.estimate !== read(cardIds, commanderIds).shown)
              throw new Error('Build and independent reading differ for ' + names.get(key));
            const plan = built.winPlan;
            if (plan)
              part.plans.push(
                `| ${extra ? 'extra' : 'top'} | ${names.get(key)} | ${mode} | ${asked} | ${plan.kind} | ${plan.pieces.map((id) => nameOf([id])).join(' + ')} | ${plan.reason} |`,
              );
            if (panel.has(key)) {
              part.lists.push(
                `## ${names.get(key)} | ${ask.label} | ${mode}`,
                ...commanderIds.map((id) => '1 ' + nameOf([id])),
                '',
                ...cardIds.map((id) => '1 ' + nameOf([id])),
                ...built.basicCards.map(({ quantity, name }) => `${quantity} ${name}`),
                '',
              );
            }
            const against = answers.get(asked === 5 && !competitive ? HIGH_GROUP : asked)!;
            const recovery =
              mode === 'allCards' && against.length > 0
                ? mean(
                    against.map((d) => {
                      const nonland = d.cardIds.filter(isNonland);
                      return nonland.length === 0 ? 0 : nonland.filter((id) => built.nonbasic.has(id)).length / nonland.length;
                    }),
                  )
                : null;
            const checklist = gradeBuild(names.get(key)!, commanderIds, model, sets, ask, built, owned);
            if (!extra) part.checklists.push({ group: 'top', mode: CHECKLIST_MODE[mode], ask: ask.label, checklist });
            part.rows.push({
              key,
              extra,
              asked,
              competitive,
              mode,
              reading: read(cardIds, commanderIds),
              open: built.open ?? 0,
              recovery,
              checklist,
            });
          }
        }
      });
      console.log(`eval:ranker --bracket-builds: ${names.get(key)} built at brackets 2 to 5 (5 with the switch on and off).`);
    }
  });

  // The checklist's wider sample: the top sets from more collections, and the strata from every card and ManaBox.
  const strata = strataOf(ranked, new Set(keys.map((k) => k.key)), settings);
  clock.time('checklist', () => {
    for (const { key, decks } of top)
      inPart(`binders ${key}`, () => {
        const commanderIds = decks[0]!.commanderIds;
        const model = setModel(commanderIds, training, settings, data);
        const sets = targetsOf(model, decks);
        // The yardstick: the set's own decks, a spread across its base decks.
        const step = Math.max(1, Math.floor(decks.length / YARDSTICK_DECKS_PER_SET));
        for (let i = 0; i < decks.length && i < step * YARDSTICK_DECKS_PER_SET; i += step)
          part.yardstick.push(grader.gradePlayerDeck(decks[i]!, names.get(key)!, model, sets.targets, sets.bandTargets));
        for (const binder of input.binders ?? [])
          for (const ask of ASKS)
            part.checklists.push({
              group: 'top',
              mode: binder.label,
              ask: ask.label,
              checklist: gradeBuild(
                names.get(key)!,
                commanderIds,
                model,
                sets,
                ask,
                buildAt(key, commanderIds, model, ask, sets, binder.ids),
                binder.ids,
              ),
            });
      });
    for (const [stratum, sample] of strata) {
      for (const { key, decks } of sample)
        inPart(`${stratum} ${key}`, () => {
          const commanderIds = decks[0]!.commanderIds;
          const model = setModel(commanderIds, training, settings, data);
          const sets = targetsOf(model, decks);
          for (const mode of ['allCards', 'collection'] as const) {
            const owned = mode === 'collection' ? input.collection : undefined;
            for (const ask of ASKS)
              part.checklists.push({
                group: stratum,
                mode: CHECKLIST_MODE[mode],
                ask: ask.label,
                checklist: gradeBuild(
                  nameOf(commanderIds),
                  commanderIds,
                  model,
                  sets,
                  ask,
                  buildAt(key, commanderIds, model, ask, sets, owned),
                  owned,
                ),
              });
          }
        });
      console.log(`eval:ranker --bracket-builds: checklist stratum "${stratum}" built (${sample.length} commander sets).`);
    }
  });

  const lines = report(rows, corpusRows, cuts, names, input, rates.size);
  const summary = checklistSummary(checklists, input.describe, yardstick);
  const askLabels = ASKS.map((a) => a.label);
  const modesOf = (group: string) => [...new Set(checklists.filter((c) => c.group === group).map((c) => c.mode))];
  lines.push(
    '',
    ...checklistIntro(strata),
    '',
    '### Every sample at a glance',
    '',
    ...DIGEST_HEAD,
    ...(['top', ...strata.keys()] as const).flatMap((group) =>
      modesOf(group).flatMap((mode) =>
        digestRows(
          `${group === 'top' ? 'Top 50' : STRATUM_TITLE[group]}, ${mode}`,
          askLabels,
          (ask) => summary.cells[cellKey(group, mode, ask)],
        ),
      ),
    ),
    ...(['allCards', 'collection'] as const).flatMap((mode) => [
      '',
      ...checklistSection(
        `Top 50, ${CHECKLIST_MODE[mode]}`,
        askLabels,
        (ask) => summary.cells[cellKey('top', CHECKLIST_MODE[mode], ask)],
        summary.yardstick,
      ),
    ]),
  );
  const broken = rulesBroken(summary);
  let worse = 0;
  if (input.checklistAgainst) {
    const baseline = parseChecklistSummary(readFileSync(input.checklistAgainst, 'utf8'), input.checklistAgainst);
    const changes = checklistChanges(summary, baseline);
    worse = changes.filter((c) => c.worse).length;
    lines.push('', ...changesSection(input.checklistAgainst, changes));
  }
  // A broken rule, or a line worse than the baseline, fails the run: a script or a later sprint can treat it as a gate.
  if (broken > 0 || worse > 0) {
    console.log(
      `eval:ranker --bracket-builds: the Build checklist FAILS: ${broken} rule(s) broken, ${worse} line(s) worse than the baseline.`,
    );
    process.exitCode = 1;
  }
  if (plans.length)
    lines.push(
      '',
      '## Win routes',
      '',
      'Candidate lines only. Board state, sequencing and interaction still matter.',
      '',
      '| Group | Commander | Mode | Asked | Route | Pieces | Setup or limitation |',
      '|---|---|---|---|---|---|---|',
      ...plans,
    );
  lines.push('', `Time: ${timings(clock.ms)}.`, '');
  const text = lines.join('\n');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `bracket-builds-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  if (lists.length) writeFileSync(file.replace('.md', '-panel.txt'), lists.join('\n'));
  writeFileSync(file, text);
  const summaryFile = file.replace('bracket-builds-', 'build-checklist-').replace('.md', '.json');
  writeFileSync(summaryFile, JSON.stringify(summary, null, 2));
  console.log(`eval:ranker --bracket-builds: Build checklist summary in ${summaryFile} (pass it to --checklist-against).`);
  console.log(text);
  return file;
}

const fixed = (n: number) => n.toFixed(1);

/** Players' decks graded per top commander set as the checklist's yardstick: a spread across its base decks. */
const YARDSTICK_DECKS_PER_SET = 20;

/** The checklist's mode labels, as its cells and report name them. */
const CHECKLIST_MODE: Record<Mode, string> = { allCards: 'all cards', collection: 'ManaBox' };

/** The Build checklist per sample, mode and bracket asked (`--also` builds left out). */
function checklistSummary(
  checklists: readonly { group: string; mode: string; ask: string; checklist: BuildChecklist }[],
  describe: string,
  yardstick: readonly BuildChecklist[],
): ChecklistSummary {
  const grouped = new Map<string, BuildChecklist[]>();
  for (const c of checklists) {
    const key = cellKey(c.group, c.mode, c.ask);
    grouped.set(key, [...(grouped.get(key) ?? []), c.checklist]);
  }
  return {
    version: CHECKLIST_VERSION,
    describe,
    yardstick: yardstick.length > 0 ? summariseCell(yardstick) : null,
    cells: Object.fromEntries([...grouped].map(([key, builds]) => [key, summariseCell(builds)])),
  };
}

function checklistIntro(strata: ReadonlyMap<Stratum, readonly { key: string }[]>): string[] {
  return [
    '## Build checklist (T142)',
    '',
    "Each build graded on the app's own Deck stats lines (in range as the rings read it: within 20% of the target, at " +
      `least one card; colour sources as a minimum; the curve with at most ${CURVE_CARDS_OFF_MAX} cards out of place) and on every bracket limit at the bracket asked, as the Deck stats ` +
      "bracket row counts it, with whether it is a legal deck (from a collection: only owned cards). Today's targets: the " +
      "commander's base decks, the lands and roles as Build aims for them, card types blended toward every base player deck by " +
      "the commander's share, as the app blends them; each build aims for these targets, as the app's Build does (T144). **Bracket targets**: the same lines over the commander's base decks in " +
      "the asked bracket's group only (low 1–2, mid 3, high 4–5, TopDeck's decks for tournament play), blended toward today's " +
      "target by that group's own deck count. Nothing here reads which cards older decks played, so a rules change does not " +
      'bias it.',
    '',
    'Measures without a target: board wipes (Tagger `sweeper`), answers by permanent type (`removal-creature`, ' +
      '`-artifact`, `-enchantment`, any of them through `removal-permanent`), graveyard hate (`hate-graveyard`), ' +
      'counterspells, instant-speed interaction (removal or counterspells that are instants or have flash), tapped lands ' +
      "(`tapland`), hard-to-cast cards (the mana base's own check), cards almost never played with the commander (under " +
      "the snapshot's `scoring.build.pairGatePlayedMin` of its decks; with `--played-band asked`, of its decks in the asked " +
      "bracket's band and every band above it, as the band gate reads them), the curve's cards out of place and mean mana " +
      'value, and the win route at 3 to 5.',
    '',
    `Samples: the top 50 commander sets (from every card, ManaBox and the further collections), and beside them ` +
      [...strata].map(([s, sample]) => `${STRATUM_TITLE[s].toLowerCase()} (${sample.length})`).join(', ') +
      ', each from every card and ManaBox.',
  ];
}

const TABLE_HEAD =
  '| Asked | Reach (rules) | Reach (power) | Reach (shown) | Rules reading | Power reading | Game Changers | Tutors | Combos | Competitive share | Open slots | Recovery |';
const CORPUS_HEAD =
  '| Group | Decks | Cut point | Reads (shown) at least the group | Game Changers | Tutors | Combos | Competitive share |';
const ruleFor = (head: string) =>
  `|${head
    .slice(1, -1)
    .split('|')
    .map(() => '---')
    .join('|')}|`;

function report(
  rows: readonly BuildRow[],
  corpus: Readonly<Record<PowerGroup, readonly DeckReading[]>>,
  cuts: PowerCuts,
  names: ReadonlyMap<string, string>,
  input: BracketBuildsInput,
  ratedCards: number,
): string[] {
  const reach = (rs: readonly BuildRow[], pick: (r: DeckReading) => Bracket) =>
    pct(mean(rs.map((r) => (pick(r.reading) >= r.asked ? 1 : 0))));
  const avg = (rs: readonly BuildRow[], pick: (r: BuildRow) => number) => mean(rs.map(pick));
  const recoveries = (rs: readonly BuildRow[]) => rs.flatMap((r) => (r.recovery === null ? [] : [r.recovery]));
  const lines = [
    '# Bracket check: do Builds play at the bracket asked?',
    '',
    `${input.describe}`,
    '',
    `${new Set(rows.filter((r) => !r.extra).map((r) => r.key)).size} commanders, the base's most-decked, each built at brackets 2 to 5 from every card and from the ManaBox collection ` +
      `(${input.collection.size} cards), as the app builds (its Build settings and scorer per mode, no fill). Bracket 5 is built twice: with the ` +
      `Tournament (cEDH) switch on (the cEDH group's rates, its most played cards in the pool, aiming at 5's cut) and off (Unlimited: the high ` +
      `group's rates, aiming at 4's cut, no ceiling). Each build is read by our rules ` +
      `(Game Changers and their categories, mass land denial, extra turns, combos: 2 to 5) and by its power: its competitive share, the mean cEDH rate of its nonland ` +
      `cards, against the cut points below; the shown reading is the higher. **Reach** is the share of builds whose reading is at least the ` +
      `bracket asked.`,
    '',
    `cEDH rate: of ${input.topdeckBase.length.toLocaleString('en-US')} base TopDeck decks, those running the card over those whose colours ` +
      `cover it (${ratedCards.toLocaleString('en-US')} cards). Tutors: nonland cards under Tagger's \`tutor\` (any tag below it), land ` +
      `searches (\`tutor-land\`) left out. Combos: complete Spellbook combos with no template piece. Recovery (all cards only): the share of ` +
      `the commander's held-out decks' nonland cards the build holds, over its decks at that bracket by our rules (TopDeck's held-out decks ` +
      `at 5 with the switch on, the high group's with it off), averaged over commanders with any.`,
    '',
    '## Cut points and the corpus',
    '',
    `Each cut is the median competitive share of the base's decks in that group: player decks by our rules (2 to 4; a player deck our rules ` +
      `read at 5 counts in 4, the high group) and TopDeck decks (5).`,
    '',
    CORPUS_HEAD,
    ruleFor(CORPUS_HEAD),
    ...POWER_GROUPS.map((g) => {
      const rs = corpus[g];
      const a = (pick: (r: DeckReading) => number) => fixed(mean(rs.map(pick)));
      return (
        `| ${g} | ${rs.length.toLocaleString('en-US')} | ${cuts[g] === null ? 'none' : pct(cuts[g])} | ` +
        `${pct(mean(rs.map((r) => (r.shown >= g ? 1 : 0))))} | ${a((r) => r.gameChangers)} | ${a((r) => r.tutors)} | ${a((r) => r.combos)} | ` +
        `${pct(mean(rs.map((r) => r.share)))} |`
      );
    }),
  ];
  for (const mode of ['allCards', 'collection'] as const) {
    const head = '| Asked | Reading | Under | Exact | Over |';
    lines.push(
      '',
      `## ${MODE_TITLE[mode]}`,
      '',
      'Only exact shown matches count as successes. Reach is historical.',
      '',
      head,
      ruleFor(head),
    );
    for (const ask of ASKS) {
      const rs = rows.filter((r) => !r.extra && r.mode === mode && sameAsk(r, ask));
      for (const field of ['rules', 'power', 'shown'] as const) {
        const under = rs.filter((r) => r.reading[field] < ask.bracket).length;
        const over = rs.filter((r) => r.reading[field] > ask.bracket).length;
        lines.push(`| ${ask.label} | ${field} | ${under} | ${rs.length - under - over} | ${over} |`);
      }
    }
    lines.push('', TABLE_HEAD, ruleFor(TABLE_HEAD));
    for (const ask of ASKS) {
      const rs = rows.filter((r) => !r.extra && r.mode === mode && sameAsk(r, ask));
      const rec = recoveries(rs);
      lines.push(
        `| ${ask.label} | ${reach(rs, (r) => r.rules)} | ${reach(rs, (r) => r.power)} | ${reach(rs, (r) => r.shown)} | ` +
          `${fixed(avg(rs, (r) => r.reading.rules))} | ${fixed(avg(rs, (r) => r.reading.power))} | ` +
          `${fixed(avg(rs, (r) => r.reading.gameChangers))} | ${fixed(avg(rs, (r) => r.reading.tutors))} | ${fixed(avg(rs, (r) => r.reading.combos))} | ` +
          `${pct(avg(rs, (r) => r.reading.share))} | ${fixed(avg(rs, (r) => r.open))} | ` +
          `${rec.length === 0 ? '' : `${pct(mean(rec))} (${rec.length})`} |`,
      );
    }
  }
  const PER_HEAD = `| Commander | Mode | ${ASKS.map((a) => a.label).join(' | ')} |`;
  lines.push(
    '',
    '## Per commander',
    '',
    'Each cell: the shown reading (rules / power) and the competitive share of the build at that bracket. Commanders marked * are ' +
      'built beside the top ones (`--also`) and stay out of the tables above.',
    '',
    PER_HEAD,
    ruleFor(PER_HEAD),
  );
  for (const [key, name] of names) {
    for (const mode of ['allCards', 'collection'] as const) {
      const cells = ASKS.map((ask) => {
        const r = rows.find((x) => x.key === key && x.mode === mode && sameAsk(x, ask))!.reading;
        return `${r.shown} (${r.rules}/${r.power}) ${pct(r.share)}`;
      });
      const mark = rows.some((r) => r.key === key && r.extra) ? '*' : '';
      lines.push(`| ${name}${mark} | ${mode === 'allCards' ? 'all cards' : 'collection'} | ${cells.join(' | ')} |`);
    }
  }
  return lines;
}
