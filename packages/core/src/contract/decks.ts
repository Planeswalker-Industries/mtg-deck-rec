import type { CardSummary } from './cards';
import type { BracketBand } from '../formats/commander/bracket';
import type { ComboRef } from './recs';
import type { Bracket, CardId, ColorIdentity, CommanderKeyId, DeckId, Finish, IsoDateTime, PrintingId } from './ids';

export type DeckSection = 'commander' | 'main' | 'sideboard' | 'maybeboard' | 'companion';

/**
 * v56: `heading` marks a line that is probably a heading ("Ramp") or a token and not a card, and `ambiguous` beside it one
 * placed where a heading would be. Both are the parser's notes to the server, which settles them: a parsed deck's lines
 * never carry them.
 */
export type LineFlag = 'alchemy_mapped' | 'fuzzy' | 'ambiguous' | 'unresolved' | 'set_mismatch' | 'heading';

export interface ParsedLine {
  lineNo: number;
  raw: string;
  quantity: number;
  name: string;
  setCode?: string;
  collectorNumber?: string;
  finish?: Finish;
  section: DeckSection;
  flags: LineFlag[];
}

export type ResolveVia = 'set_cn' | 'exact' | 'front_face' | 'flavor_name' | 'alchemy_mapped' | 'fuzzy';

export type Resolution =
  | {
      status: 'resolved';
      card: CardSummary;
      via: ResolveVia;
      /**
       * v51: the printing the line names by set code and collector number, when it is a printing of `card`. Its art
       * is what the deck shows for the card, ahead of the player's collection. Absent when the line names none.
       */
      printingId?: PrintingId;
    }
  | { status: 'ambiguous'; options: CardSummary[] }
  | { status: 'unresolved'; suggestions: CardSummary[] };

export interface ResolvedLine {
  line: ParsedLine;
  resolution: Resolution;
}

export interface DeckCardEntry {
  cardId: CardId;
  quantity: number;
  section: DeckSection;
}

export interface DeckInput {
  commanders: CardId[];
  cards: DeckCardEntry[];
}

/** v51: a printing a decklist names for one of its cards (any section), from `Resolution.printingId`. */
export interface DeckPrinting {
  cardId: CardId;
  printingId: PrintingId;
}

/** none: n < N_min · low: N_min ≤ n < N_full · full: n ≥ N_full */
export type CorpusConfidence = 'none' | 'low' | 'full';

export interface CommanderKeyRef {
  /** null when the commander (pair) has no corpus decks yet */
  id: CommanderKeyId | null;
  slug: string | null;
  commanders: CardSummary[];
  /** Decks with exactly these commanders. */
  deckCount: number;
  /**
   * Other decks led by one of these commanders (a partner's solo decks or its other pairings), borrowed because deckCount
   * is below N_min. Each counts for less than one of these commanders' own decks. Absent when none were borrowed.
   */
  borrowedDeckCount?: number;
  /** From deckCount plus the borrowed decks at their reduced weight; never 'full' while borrowing. */
  confidence: CorpusConfidence;
}

export type DeckIssueCode =
  | 'NOT_LEGAL'
  | 'OUTSIDE_COLOR_IDENTITY'
  | 'SINGLETON_VIOLATION'
  | 'WRONG_DECK_SIZE'
  | 'INVALID_COMMANDER'
  | 'INVALID_PARTNER_PAIR'
  | 'OVER_BRACKET_GC_LIMIT'
  | 'MISSING_COMMANDER'
  /** v47: the companion isn't one, there is more than one, it can't qualify (Yorion), or a commander breaks its condition. */
  | 'INVALID_COMPANION'
  /** v47: a card in the 99 breaks the companion's condition (`cardId`). */
  | 'COMPANION_CONDITION';

export interface DeckIssue {
  code: DeckIssueCode;
  cardId?: CardId;
  message: string;
  /** SINGLETON_VIOLATION only (v46): the copies the card allows. */
  limit?: number;
}

export interface DeckPower {
  cuts: Record<2 | 3 | 4 | 5, number | null>;
  rates: Record<number, number>;
}

/** What the bracket estimate read from a deck (T060). */
export interface BracketSignals {
  /** Null until tournament counts and calibrated cuts are both available. */
  powerBracket: Bracket | null;
  competitiveShare: number | null;
  liftIds: CardId[];
  /** Recalculate the power of the live tally as cards leave and enter. */
  power?: DeckPower;
  gameChangerCount: number;
  /** The deck's Game Changers by official category key (`game_changer_categories`), each card once (v49). */
  gameChangerCategoryIds: Record<string, CardId[]>;
  /** Mass land denial (Tagger's tag, planeswalkers left out): allowed from bracket 4. */
  massLandDenialIds: CardId[];
  /** Extra-turn cards (Tagger's tag, planeswalkers left out). */
  extraTurnIds: CardId[];
  /** The highest minimum bracket among the deck's complete combos; null with none. */
  comboBracket: Bracket | null;
  /** A complete combo takes infinite turns. */
  extraTurnLoop: boolean;
}

/** A combo the deck holds every named piece of. Credit and link Commander Spellbook wherever it shows. */
export interface DeckCombo extends ComboRef {
  pieceIds: CardId[];
  /** Pieces Spellbook names by template: not checked, so a combo with any doesn't count toward the bracket. */
  alsoNeeded: string[];
}

/**
 * The bracket rules' limits without the tag ids they were read with (T045): enough for the client to check a deck's
 * signals as cards move. The same values as `app_config.brackets`.
 */
export interface BracketLimits {
  massLandDenialFromBracket: Bracket;
  maxExtraTurnCards: Partial<Record<'1' | '2' | '3' | '4' | '5', number>>;
  extraTurnLoopResults: string[];
  extraTurnLoopFromBracket: Bracket;
  /** Game Changers allowed per bracket; a bracket left out has no limit (v49). */
  gameChangerLimits: Partial<Record<'1' | '2' | '3' | '4' | '5', number>>;
  /** Per Game Changer category key, the cards of it allowed per bracket (v49). */
  categoryLimits: Record<string, Partial<Record<'1' | '2' | '3' | '4' | '5', number>>>;
  /** Combos of two pieces (commander and template slots counted) need at least this bracket; absent: Spellbook's label (v49). */
  twoCardComboFromBracket?: Bracket;
  /**
   * Every official Game Changer category in its order, with its name and every Game Changer in it (v49): the client
   * counts a category as cards move, a card added this session included.
   */
  gameChangerCategories: GameChangerCategory[];
  /** Cards every deck runs (Sol Ring, Command Tower, Arcane Signet), never offered to come out (v60); absent: none named. */
  everyDeckIds?: CardId[];
}

/** An official Game Changer category (`game_changer_categories`) and its cards (`game_changer_cards`). */
export interface GameChangerCategory {
  key: string;
  name: string;
  cardIds: CardId[];
}

/** Whose numbers the targets are: the commander's decks alone, blended with typical decks, or typical decks only. */
export type StatTargetSource = 'commander' | 'blended' | 'typical';

/** What Deck stats measures a deck against (T045): the commander's averages blended toward typical decks. */
export interface StatTargets {
  source: StatTargetSource;
  /** Who the targets describe, as shown: "Liesa decks (102)", "Typical decks". */
  label: string;
  lands: number;
  basicLands: number;
  /** The tracked roles (`deck_role_targets`), in their configured order. */
  roles: { roleId: string; label: string; target: number }[];
  /** Nonland cards per mana value, index = mana value, the last 7 and up. */
  curve: number[];
  /**
   * Nonland cards per counted card type (T071: creature, instant, sorcery, artifact, enchantment, planeswalker), in that
   * order. Empty until typical decks have a type profile; Deck stats then leaves the group out.
   */
  types: { cardType: string; label: string; target: number }[];
  /**
   * The most sources a colour row asks for, whatever its Karsten number (`app_config.scoring.build.colourSourceCaps`
   * for the deck's colour count): decks in three or more colours can't reach the one- and two-colour numbers. Null: no cap.
   */
  colourSourceCap: number | null;
  bracketLimits: BracketLimits;
  /**
   * Each bracket group's targets (v50), with `app_config.scoring.corpus.bandTargets` on: the group's decks blended toward
   * the commander's overall ones by the group's own decks, then toward typical decks as above. Readers take them through
   * `targetsAtBracket`. Absent when the switch is off; a group too small to move the targets is absent.
   */
  groups?: Partial<Record<BracketBand, StatTargetsGroup>>;
}

/** One bracket group's Deck stats targets (v50): the lines `targetsAtBracket` lays over the overall ones. */
export interface StatTargetsGroup {
  source: StatTargetSource;
  /** "Atraxa decks at brackets 4–5 (812)", "… (40), filled out with other Atraxa decks". */
  label: string;
  lands: number;
  basicLands: number;
  roles: StatTargets['roles'];
  curve: number[];
  types: StatTargets['types'];
}

/**
 * What the player chose for a Deck stats line the deck can't bring in line (v35). ignore: the line is left out of the
 * score. buy: unowned cards may be suggested for it (`RecContext.buyFor`), and it stays in the score.
 */
export type StatChoice = 'ignore' | 'buy';

/** The player's choices by line key: 'lands', 'basicLands', a role id, a card type, 'curve' or a colour's 'sources:B'. */
export type StatChoices = Readonly<Record<string, StatChoice>>;

export interface DeckAnalysis {
  deck: DeckInput;
  colorIdentity: ColorIdentity;
  commanderKey: CommanderKeyRef;
  /** The higher of rules and calibrated power, from 2 through 5. */
  estimatedBracket: Bracket;
  bracketSignals: BracketSignals;
  gameChangerIds: CardId[];
  /** The combos the deck holds, from Commander Spellbook. */
  combos: DeckCombo[];
  /** Deck stats' targets (T045); null without a commander, or when they couldn't be read (Deck stats then hides). */
  statTargets: StatTargets | null;
  /** The tracked role ids each of the deck's cards fills, commanders included (T045). Cards with none are absent. */
  cardRoles: Record<number, string[]>;
  issues: DeckIssue[];
  /**
   * The deck's cards that can be a commander (Backgrounds included, for a pair), current commanders first. Present when
   * the deck needs its commander picked: issues contains MISSING_COMMANDER, INVALID_COMMANDER or INVALID_PARTNER_PAIR.
   */
  commanderCandidates?: CardSummary[];
}

export interface ParseDeckResult {
  lines: ResolvedLine[];
  /** null until every line is resolved and a commander is known */
  analysis: DeckAnalysis | null;
  /**
   * v56: pasted lines left out of `lines` because they match no card and read as a heading or a token ("Cyc Rift" typed
   * without a quantity in a list that has them), as pasted, so the player can be told. Ordinary headings ("Ramp") aren't
   * listed. Absent when there are none, and for a link's deck, whose text the player never saw.
   */
  leftOut?: string[];
}

/** The sites whose deck links are fetched (`DECK_SITES` in `@mtg/core/parse`). */
export type DeckLinkSource = 'archidekt' | 'mtgtop8' | 'deckbox' | 'edhrec' | 'scryfall';

export interface ImportDeckUrlResult extends ParseDeckResult {
  source: DeckLinkSource;
  sourceUrl: string;
}

/**
 * A saved deck as its owner's decklist, so the tool can open one and go on editing it.
 *
 * Text rather than card ids: the deck tool's decklist box is what the player edits, and re-parsing the text is what
 * produces the resolved lines, the analysis and the recommendations.
 */
export interface SavedDeckContents {
  deckId: DeckId;
  code: string;
  name: string;
  /** The stored bracket, when the deck has one. */
  bracket?: Bracket;
  /** The Tournament (cEDH) switch (v49), read only at bracket 5. Absent reads as off. */
  competitive?: boolean;
  /**
   * Decklist text, commanders first, in the format the tool's box takes. v51: a line whose printing was named in the
   * list when it was saved carries it again, as "1 Sol Ring (C21) 263".
   */
  text: string;
  /** The player's choices for Deck stats lines (v35); empty when they made none. */
  statChoices: StatChoices;
  /** The owner's budget (v37). Present only when the reader owns the deck and saved one. */
  budget?: DeckBudget;
}

/** A budget as the player sets it and a saved deck keeps it (v37). Either field may be absent. */
export interface DeckBudget {
  /** Most an unowned card may cost. */
  cardCapUsd?: number;
  /** Most the round may spend on unowned cards. */
  spendUsd?: number;
}

export interface SavedDeckSummary {
  id: DeckId;
  /** Short random code used in the URL. Never derived from the name, and stable across renames. */
  code: string;
  name: string;
  commanderKey: CommanderKeyRef;
  /**
   * New decks are public. This controls the shared page only: a private deck is hidden from others but its card
   * choices still count toward play rates, and the control that sets it has to say so.
   */
  isPublic: boolean;
  /**
   * The player has put this deck together: its cards are taken, so suggestions for their other decks tag a card held
   * here as a conflict. A list still being brewed holds nothing.
   */
  isBuilt: boolean;
  cardCount: number;
  /** The stored bracket, estimated or overridden, when one is known. */
  bracket?: Bracket;
  /** v47: the deck's companion, shown beside its commanders. Absent when it has none. */
  companion?: CardSummary;
  updatedAt: IsoDateTime;
}
