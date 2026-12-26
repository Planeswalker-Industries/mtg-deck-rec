import {
  askedBandOf,
  BRACKET_BANDS,
  COMMANDER_DECK_SIZE,
  maskToIdentity,
  validateCommanderDeck,
  type BracketBand,
  type CommanderCardFacts,
} from '@mtg/core/commander';
import type { Bracket, CardId, CardSummary, StatTargets } from '@mtg/core/contract';
import { buildTally, toTallyCard, type DeckTally, type TallyEntry } from '@mtg/core/journey';
import {
  commanderShare,
  manaSymbols,
  pairGateRate,
  splitBasics,
  STAT_CARD_TYPES,
  statCardType,
  statTargetsFor,
  type CardPlayRates,
  type Profile,
  type RankCorpus,
  type RoleTarget,
} from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import { tallyShape } from '../lib/key-stats';
import { TUTOR_LAND_TAG_ID } from '../lib/opponent-ramp';
import { checkBuild, completeComboList, type BuildChecklist, type InteractionKind } from './build-checklist';
import {
  CONDITIONAL_TAPLAND_TAG_ID,
  estimateDeck,
  isPlayerDeck,
  repairTargets,
  TAPLAND_TAG_ID,
  type Data,
  type EvalDeck,
  type SetModel,
  type Settings,
} from './eval-holdout';

/**
 * The evaluation's side of the Build checklist (T142): Deck stats targets for a commander set as the app would serve
 * them, the same targets per bracket group (`bandTargets`), and the grading of one build from the snapshot's data.
 * The pure grading is `build-checklist.ts`.
 */

/*
 * Tagger tags the site reads from app_config. A snapshot holds no such row, so each is a copy of its row's seed, held to
 * it by a mirror row in scripts/check-rules.mjs (the tap-land pair is `TAPLAND_TAG_ID` and its partner in eval-holdout).
 */
/** Tagger "removal": app_config.deck_role_targets' Removal role (`swap_recommendations` migration; mirror `removal-tag`). */
const REMOVAL_TAG_ID = '444f824c-f910-4530-9dbe-ede7a84cd7f9';
/**
 * Tagger "sweeper": the first mode of app_config.functional_tag_exclusive_groups' first group, against spot removal
 * (`exclusive_tag_modes` migration; mirror `sweeper-tag`).
 */
export const SWEEPER_TAG_ID = '3fb7e4fd-5304-4120-b7c4-8a89f70ad3f0';

/**
 * Tagger tags only the evaluations read for this meaning: no app_config row holds them, so they live here. (The
 * counterspell and tutor ids are also among app_config.functional_tag_roots, the similarity roots, which mean nothing
 * about counting.)
 */
export const EVAL_ONLY_TAG_IDS = {
  /** "removal-creature": the checklist's creature answers; the site counts removal as one role. */
  removalCreature: 'd91e421d-ff87-4aad-a4bf-5aefc51252b6',
  /** "removal-artifact": the checklist's artifact answers; the site counts removal as one role. */
  removalArtifact: 'ea1ae714-3500-481b-9bdd-f33c57db8678',
  /** "removal-enchantment": the checklist's enchantment answers; the site counts removal as one role. */
  removalEnchantment: 'ecee5d4b-f573-4ec8-b918-ad134873005e',
  /** Answers any permanent type: counts for creatures, artifacts and enchantments; only the checklist splits answers. */
  removalPermanent: 'f6cdebcf-d2e3-4b56-8443-e6eca8ac9873',
  /** "hate-graveyard": the checklist's graveyard answers; no site role counts them. */
  hateGraveyard: '486b89e1-bd1c-4cbc-8aaf-5e9249478650',
  /** "counterspell": the checklist's counterspells; no site role counts them. */
  counterspell: '690fc968-48ba-4854-a948-3db6bf19d3a9',
  /** "tutor": a card under it (or any tag below it) searches the library; only the bracket check's power reading counts it. */
  tutor: 'c768d2ec-3264-4a90-a98f-bea8467857d3',
  /** "tutor-land", below `tutor`: land searches (Cultivate) are ramp, not the tutors the bracket check's power counts. */
  landTutor: TUTOR_LAND_TAG_ID,
} as const;

/** Tagger tags (functional, parents through the hierarchy) the checklist counts by. */
const TAG = {
  sweeper: SWEEPER_TAG_ID,
  tapland: TAPLAND_TAG_ID,
  conditionalTapland: CONDITIONAL_TAPLAND_TAG_ID,
  removal: REMOVAL_TAG_ID,
  removalCreature: EVAL_ONLY_TAG_IDS.removalCreature,
  removalArtifact: EVAL_ONLY_TAG_IDS.removalArtifact,
  removalEnchantment: EVAL_ONLY_TAG_IDS.removalEnchantment,
  removalPermanent: EVAL_ONLY_TAG_IDS.removalPermanent,
  hateGraveyard: EVAL_ONLY_TAG_IDS.hateGraveyard,
  counterspell: EVAL_ONLY_TAG_IDS.counterspell,
} as const;
/** Scryfall's keyword for a spell cast at instant speed beside instants. */
const FLASH_KEYWORD = 'flash';
/** A validator issue the checklist already counts as a bracket limit. */
const GAME_CHANGER_LIMIT_ISSUE = 'OVER_BRACKET_GC_LIMIT';
/** A deck short of 100 cards: counted as open slots instead when those are what it lacks. */
const WRONG_DECK_SIZE_ISSUE = 'WRONG_DECK_SIZE';
/** A collection build holding a card the collection doesn't. */
export const NOT_OWNED_ISSUE = 'NOT_OWNED';

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Where "almost never played" reads a card's rate: every bracket (T142), or the asked bracket's band and above (T145). */
export type PlayedBand = 'all' | 'asked';

/**
 * A card's rate for "almost never played": its inclusion under the commander over every bracket (null with none), or
 * with 'asked' as the band gate reads it: the asked band and every band above it, every bracket when those bands hold
 * under minDecks decks or their counts are unknown (`pairGateRate`).
 */
export function playedRate(
  rates: CardPlayRates,
  corpus: Pick<RankCorpus, 'settings' | 'bandDeckCounts'>,
  band: BracketBand,
  playedBand: PlayedBand,
): number | null {
  if (playedBand === 'all') return rates.commanderRate?.inclusion ?? null;
  return pairGateRate(new Map([[0, rates]]), corpus, 'askedOrHigher', band)(0);
}

/** What Deck stats' targets read in the evaluation: the set model and the inputs the app reads beside its corpus. */
export interface ServedTargetsInput {
  model: Pick<SetModel, 'corpus' | 'groups' | 'mask' | 'ownDeckCount' | 'borrowedDeckCount'>;
  genericRoles: readonly RoleTarget[];
  typicalCurve: Profile;
  typicalTypes: Profile;
  /** The set's nonland cards per type, per deck. */
  commanderTypes: Profile;
  build: Settings['scoring']['build'];
  brackets: Pick<BracketData, 'rules' | 'cards'>;
}

/**
 * Deck stats' targets as the app serves them with bracket groups on (`statTargetsFor`), over the set model's corpus and
 * its training groups (T143). The groups ride along whatever the switch, since the checklist grades every run against them.
 */
export function servedTargets(input: ServedTargetsInput): StatTargets {
  const { model } = input;
  return statTargetsFor({
    corpus: { ...model.corpus, groups: model.groups, ownDeckCount: model.ownDeckCount, borrowedDeckCount: model.borrowedDeckCount },
    genericRoles: input.genericRoles,
    typicalCurve: input.typicalCurve,
    typicalTypes: input.typicalTypes,
    commanderTypes: input.commanderTypes,
    build: input.build,
    colourCount: maskToIdentity(model.mask).length,
    bracketRules: input.brackets.rules,
    bracketCards: input.brackets.cards,
    commanderLabel: 'Training',
  });
}

/**
 * Each bracket group's targets for the checklist: the served group's lines laid over `today` as `targetsAtBracket`
 * lays them, or `today` itself for a group the served targets leave out (too few decks to move them).
 */
export function groupTargetsOver(today: StatTargets, served: StatTargets): Map<BracketBand, StatTargets> {
  return new Map(
    BRACKET_BANDS.map((band) => {
      const group = served.groups?.[band];
      return [band, group ? { ...today, ...group } : today] as const;
    }),
  );
}

export interface GraderInput {
  data: Data;
  /** Anchored to the base side (`anchoredBrackets`), as the builds read them. */
  brackets: BracketData;
  base: readonly EvalDeck[];
  settings: Settings;
  /** Build's settings: the scoring the builds ran with. */
  buildSettings: Settings;
  cardTags: ReadonlyMap<number, readonly number[]>;
  tagIds: readonly string[];
  keywords: ReadonlyMap<number, readonly string[]>;
  /** "Almost never played": under this share of the commander's decks; 0 counts nothing. */
  playedMin: number;
  playedBand: PlayedBand;
}

export interface GradeInput {
  name: string;
  commanderIds: readonly number[];
  /** The build's nonbasic cards. */
  cardIds: readonly number[];
  basicEntries: readonly { id: number; quantity: number }[];
  asked: Bracket;
  competitive: boolean;
  targets: StatTargets;
  /** The commander set's targets per bracket group; the asked bracket's group is graded beside today's. */
  bandTargets: ReadonlyMap<BracketBand, StatTargets>;
  model: SetModel;
  /** Whether Build placed a win route; null for a player's deck. */
  winRoute: boolean | null;
  /** Slots Build left open (a collection too small to fill the deck). */
  openSlots: number;
  /** The collection a build was limited to; absent from every card. */
  owned?: ReadonlySet<number>;
}

/** The Tagger tags a card's answers are read from. */
const ANSWER_TAGS = [
  'removal',
  'removalCreature',
  'removalArtifact',
  'removalEnchantment',
  'removalPermanent',
  'hateGraveyard',
  'counterspell',
] as const satisfies readonly (keyof typeof TAG)[];

/** Their Tagger ids: a snapshot must hold every one for `interactionReader`. */
export const ANSWER_TAG_IDS: Readonly<Record<(typeof ANSWER_TAGS)[number], string>> = Object.fromEntries(
  ANSWER_TAGS.map((key) => [key, TAG[key]]),
) as Record<(typeof ANSWER_TAGS)[number], string>;

/** What a card's answers are read from: the snapshot's Tagger tags and keywords, and the card's type line. */
export interface InteractionInput {
  data: Pick<Data, 'cards' | 'nonland'>;
  cardTags: ReadonlyMap<number, readonly number[]>;
  tagIds: readonly string[];
  keywords: ReadonlyMap<number, readonly string[]>;
}

/**
 * What each spell answers, by kind, from its Tagger tags: creatures, artifacts and enchantments it removes, graveyards,
 * spells it counters, and whether it does so at instant speed (an instant, or flash). A land answers nothing.
 */
export function interactionReader(input: InteractionInput): (id: number) => InteractionKind[] {
  const index = Object.fromEntries(
    ANSWER_TAGS.map((key) => {
      const at = input.tagIds.indexOf(TAG[key]);
      if (at < 0) throw new Error(`Build checklist: the snapshot has no Tagger tag ${TAG[key]}.`);
      return [key, at];
    }),
  ) as Record<(typeof ANSWER_TAGS)[number], number>;
  const has = (id: number, tag: (typeof ANSWER_TAGS)[number]) => input.cardTags.get(id)?.includes(index[tag]) ?? false;
  const instantSpeed = (id: number) =>
    /\bInstant\b/.test(input.data.cards.get(id)?.summary.typeLine ?? '') || (input.keywords.get(id) ?? []).includes(FLASH_KEYWORD);
  return (id) => {
    if (!input.data.nonland.has(id)) return [];
    const kinds: InteractionKind[] = [];
    const permanent = has(id, 'removalPermanent');
    if (permanent || has(id, 'removalCreature')) kinds.push('creature');
    if (permanent || has(id, 'removalArtifact')) kinds.push('artifact');
    if (permanent || has(id, 'removalEnchantment')) kinds.push('enchantment');
    if (has(id, 'hateGraveyard')) kinds.push('graveyard');
    if (has(id, 'counterspell')) kinds.push('counterspell');
    if ((has(id, 'removal') || has(id, 'counterspell')) && instantSpeed(id)) kinds.push('instantSpeed');
    return kinds;
  };
}

export function checklistGrader(input: GraderInput) {
  const { data, brackets, settings } = input;
  const tagIndex = (id: string) => {
    const index = input.tagIds.indexOf(id);
    if (index < 0) throw new Error(`Build checklist: the snapshot has no Tagger tag ${id}.`);
    return index;
  };
  const index = Object.fromEntries(Object.entries(TAG).map(([k, id]) => [k, tagIndex(id)])) as Record<keyof typeof TAG, number>;
  const has = (id: number, tag: keyof typeof TAG) => input.cardTags.get(id)?.includes(index[tag]) ?? false;
  const isNonland = (id: number) => data.nonland.has(id);
  const isGameChanger = (id: number) => data.gameChangers.has(id);
  const isWipe = (id: number) => isNonland(id) && has(id, 'sweeper');
  // Lands that always enter tapped, as Build reads them (`landEntryOf`).
  const isTapland = (id: number) => !isNonland(id) && has(id, 'tapland') && !has(id, 'conditionalTapland');
  const interactionOf = interactionReader(input);

  const summaryOf = (id: number): CardSummary => {
    const card = data.cards.get(id);
    if (!card) throw new Error(`Build checklist: card ${id} is not in the snapshot.`);
    return { ...card.summary, ...data.mana.get(id) };
  };
  const tallyCard = (id: number) => toTallyCard(summaryOf(id), data.roles.get(id) ?? []);
  /** Any basic land stands in for a deck's basics: their colours don't matter to the counts a profile reads. */
  const anyBasic = data.basics.values().next().value?.summary.id;
  const deckTally = (deck: EvalDeck): DeckTally => {
    const entries: TallyEntry[] = deck.cardIds.filter((id) => data.cards.has(id)).map((id) => ({ card: tallyCard(id), quantity: 1 }));
    if (anyBasic !== undefined && deck.basicLands > 0) entries.push({ card: tallyCard(anyBasic), quantity: deck.basicLands });
    return buildTally(entries, []);
  };

  // Card type targets as the app blends them: the commander's base decks toward every base player deck by its share.
  const typesOf = (decks: readonly EvalDeck[]) => {
    const counts = new Map<string, number>();
    for (const d of decks)
      for (const id of d.cardIds) {
        const type = statCardType(data.cards.get(id)?.summary.typeLine ?? '');
        if (type) counts.set(type, (counts.get(type) ?? 0) + 1);
      }
    return (key: string) => (decks.length === 0 ? null : (counts.get(key) ?? 0) / decks.length);
  };
  const typicalTypes = typesOf(input.base.filter(isPlayerDeck));

  /** Deck stats targets for a commander set as the app serves them: lands and roles as Build aims, types blended. */
  function targetsFor(model: SetModel, decks: readonly EvalDeck[]): StatTargets {
    const own = typesOf(decks);
    const share = commanderShare(model.corpus.effectiveDeckCount, settings.corpus);
    return {
      ...repairTargets(model, input.buildSettings, data, brackets),
      types: STAT_CARD_TYPES.map((t) => {
        const typical = typicalTypes(t.key) ?? 0;
        const mine = own(t.key);
        return { cardType: t.key, label: t.label, target: round1(mine === null ? typical : share * mine + (1 - share) * typical) };
      }),
    };
  }

  // Typical decks' curve and types as the app's typical profile reads them, tallied as the aggregation tallies a deck.
  const typicalShape = { curveCounts: {} as Record<string, number>, typeCounts: {} as Record<string, number>, lands: 0 };
  const playerBase = input.base.filter(isPlayerDeck);
  for (const d of playerBase) for (const id of d.cardIds) tallyShape(typicalShape, data.catalog.get(id));
  const perDeckOf = (counts: Record<string, number>, decks: number): Profile =>
    Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, n / Math.max(decks, 1)]));
  const typicalCurve = perDeckOf(typicalShape.curveCounts, playerBase.length);
  const typicalTypeProfile = perDeckOf(typicalShape.typeCounts, playerBase.length);

  /**
   * Deck stats' targets for the set as the app's own `statTargetsFor` makes them (`servedTargets`): the overall lines
   * blended toward typical decks, and each bracket group's. The groups come from training decks only (the set model's),
   * whatever the switch.
   */
  function servedFor(model: SetModel, decks: readonly EvalDeck[]): StatTargets {
    const shape = { curveCounts: {} as Record<string, number>, typeCounts: {} as Record<string, number>, lands: 0 };
    for (const d of decks) for (const id of d.cardIds) tallyShape(shape, data.catalog.get(id));
    return servedTargets({
      model,
      genericRoles: data.roleTargets,
      typicalCurve,
      typicalTypes: typicalTypeProfile,
      commanderTypes: perDeckOf(shape.typeCounts, decks.length),
      build: input.buildSettings.scoring.build,
      brackets,
    });
  }

  /**
   * The same targets per bracket group, as the app serves them (T143): each served group's lines laid over today's; a
   * group too small to move them reads today's exactly.
   */
  function bandTargetsFor(model: SetModel, today: StatTargets, decks: readonly EvalDeck[]): Map<BracketBand, StatTargets> {
    return groupTargetsOver(today, servedFor(model, decks));
  }

  /** The legality check's issue codes: the validator's (its Game Changer count is a limit line), and unowned cards. */
  function issuesOf(
    commanderIds: readonly number[],
    cardIds: readonly number[],
    basics: GradeInput['basicEntries'],
    asked: Bracket,
    openSlots: number,
    owned?: ReadonlySet<number>,
  ) {
    const facts = (id: number): CommanderCardFacts => {
      const c = data.catalog.get(id);
      if (!c) throw new Error(`Build checklist: card ${id} is not in the catalog.`);
      return {
        id: id as CardId,
        name: c.name,
        colorIdentityMask: c.colorIdentity,
        legalCommander: c.legal ? 'legal' : 'banned',
        canBeCommander: c.canBeCommander,
        partnerKind: c.partnerKind,
        partnerQualifier: c.partnerQualifier,
        // Basic lands are the only cards a build repeats.
        copyLimit: c.isBasicLand ? 0 : null,
        gameChanger: isGameChanger(id),
      };
    };
    const entries = [
      ...cardIds.map((id) => ({ card: facts(id), quantity: 1, section: 'main' as const })),
      ...basics.map((b) => ({ card: facts(b.id), quantity: b.quantity, section: 'main' as const })),
    ];
    const size = commanderIds.length + cardIds.length + basics.reduce((n, b) => n + b.quantity, 0);
    // Short by exactly the slots Build left open: the open-slot measure counts it, not legality.
    const openOnly = openSlots > 0 && size + openSlots === COMMANDER_DECK_SIZE;
    const codes = validateCommanderDeck(commanderIds.map(facts), entries, asked, brackets.rules)
      .map((i) => i.code as string)
      .filter((code) => code !== GAME_CHANGER_LIMIT_ISSUE && !(openOnly && code === WRONG_DECK_SIZE_ISSUE));
    if (owned && cardIds.some((id) => !owned.has(id))) codes.push(NOT_OWNED_ISSUE);
    return codes;
  }

  function grade(g: GradeInput): BuildChecklist {
    const ids = new Set([...g.commanderIds, ...g.cardIds]);
    const band = askedBandOf(g.asked, g.competitive);
    return checkBuild({
      name: g.name,
      tally: buildTally(
        [
          ...g.cardIds.map((id) => ({ card: tallyCard(id), quantity: 1 })),
          ...g.basicEntries.map((b) => ({ card: tallyCard(b.id), quantity: b.quantity })),
        ],
        g.commanderIds.map(tallyCard),
      ),
      targets: g.targets,
      ...(g.bandTargets.has(band) ? { bandTargets: g.bandTargets.get(band)! } : {}),
      asked: g.asked,
      ids,
      isGameChanger,
      isWipe,
      isTapland,
      interactionOf,
      inclusion: (id) => playedRate(g.model.rates(id), g.model.corpus, band, input.playedBand),
      playedMin: input.playedMin,
      combos: completeComboList(ids, new Set(g.commanderIds), brackets.combosByCard),
      rules: brackets.rules,
      cards: brackets.cards,
      issues: issuesOf(g.commanderIds, g.cardIds, g.basicEntries, g.asked, g.openSlots, g.owned),
      winRoute: g.winRoute,
      commanderIds: g.commanderIds,
      openSlots: g.openSlots,
    });
  }

  /**
   * A player's deck graded like a build at its own bracket, for the yardstick: its basics split by its spells' mana
   * symbols, as a build splits them (the decks hold a count of basics, not which).
   */
  function gradePlayerDeck(
    deck: EvalDeck,
    name: string,
    model: SetModel,
    targets: StatTargets,
    bandTargets: ReadonlyMap<BracketBand, StatTargets>,
  ) {
    const cardIds = deck.cardIds.filter((id) => data.cards.has(id));
    const symbols = new Map<string, number>();
    for (const id of [...deck.commanderIds, ...cardIds]) {
      if (!isNonland(id) && !deck.commanderIds.includes(id)) continue;
      for (const [colour, n] of manaSymbols(summaryOf(id).manaCost ?? '')) symbols.set(colour, (symbols.get(colour) ?? 0) + n);
    }
    const basicEntries = [...splitBasics(deck.basicLands, model.mask, symbols)].flatMap(([colour, quantity]) => {
      const basic = data.basics.get(colour);
      return basic ? [{ id: basic.summary.id as number, quantity }] : [];
    });
    return grade({
      name,
      commanderIds: deck.commanderIds,
      cardIds,
      basicEntries,
      asked: estimateDeck(deck, data, brackets),
      competitive: false,
      targets,
      bandTargets,
      model,
      winRoute: null,
      openSlots: 0,
    });
  }

  return {
    targetsFor,
    servedFor,
    bandTargetsFor,
    grade,
    gradePlayerDeck,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The sample beside the top commanders

/** Commander sets per stratum beside the top ones: enough to show a pattern, few enough to keep the run short. */
export const STRATUM_SIZE = 10;
/** WUBRG: every colour. */
const ALL_COLOURS = 5;

export type Stratum = 'thin' | 'partners' | 'mono' | 'five';
export const STRATUM_TITLE: Record<Stratum, string> = {
  thin: 'Thin data (under minDecks decks: typical targets)',
  partners: 'Two commanders',
  mono: 'One colour',
  five: 'Five colours',
};

export interface RankedKey {
  key: string;
  decks: EvalDeck[];
}

const coloursIn = (mask: number) => {
  let n = 0;
  for (let m = mask; m > 0; m >>= 1) n += m & 1;
  return n;
};

/**
 * The strata beside the top commanders, most-decked first within each, no set twice: commander sets with thin data
 * (fewer than `minDecks` base decks, so their targets are typical decks' or blend toward them), with two commanders, of
 * one colour and of five. `ranked` is most-decked first.
 */
export function strataOf(ranked: readonly RankedKey[], taken: ReadonlySet<string>, settings: Settings): Map<Stratum, RankedKey[]> {
  const used = new Set(taken);
  const pick = (test: (k: RankedKey) => boolean) => {
    const out = ranked.filter((k) => !used.has(k.key) && test(k)).slice(0, STRATUM_SIZE);
    for (const k of out) used.add(k.key);
    return out;
  };
  return new Map<Stratum, RankedKey[]>([
    ['thin', pick((k) => k.decks.length < settings.corpus.minDecks)],
    ['partners', pick((k) => k.decks[0]!.commanderIds.length > 1)],
    ['mono', pick((k) => coloursIn(k.decks[0]!.identity) === 1)],
    ['five', pick((k) => coloursIn(k.decks[0]!.identity) === ALL_COLOURS)],
  ]);
}
