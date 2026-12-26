import {
  bracketSignals,
  CEDH_BRACKET,
  readPower,
  liftCards,
  changeGuard,
  powerCeiling,
  type PowerCatalog,
  companionRule,
  deckCombo,
  deckIdentityMask,
  estimateBracket,
  maskToIdentity,
  needsCommanderPick,
  pairGuessedPartner,
  validateCommanderDeck,
  type BracketCards,
  type BracketRules,
  type ComboFacts,
} from "@mtg/core/commander";
import type {
  CardId,
  CommanderKeyId,
  DeckAnalysis,
  DeckCardEntry,
  DeckInput,
  ParsedLine,
  ParseDeckResult,
  PrintingId,
  ResolvedLine,
  ResolveVia,
  StatTargets,
} from "@mtg/core/contract";
import { countableCopies } from "@mtg/core/journey";
import { normalizeName, parseDecklist, settleHeadings } from "@mtg/core/parse";
import { resultWeigher, statTargetsFor, type ScoringConfig } from "@mtg/core/scoring";
import { commanderShortName } from "../cards";
import { loadBracketBasics } from "./brackets";
import { fetchCardsById, toCardSummary, toCommanderFacts, toCompanionFacts, type CardRow } from "./cards";
import { fetchFrontRulesText } from "./card-rules";
import { commanderKeyCounts, loadCommanderCorpus, sourcesProfile, type CommanderCorpus } from "./corpus";
import { loadStatInputs, type StatInputs } from "./deck-stats";
import { loadDeckCombos } from "./serving";
import { loadScoringConfig } from "./scoring-config";
import { logError } from "./error-log";
import type { PublicClient } from "./supabase";

/** How `resolve_collection_rows` reports a match by set code and collector number (with or without a language). */
const SET_CN_VIAS: ReadonlySet<string> = new Set(["set_cn", "set_cn_lang"]);

/** Typo matches at or above this trigram similarity are accepted and flagged; below it the line stays unresolved. */
const FUZZY_ACCEPT_SCORE = 0.75;

/** At this trigram score the "typo" is only punctuation or spacing; treat it as an exact match. */
const FUZZY_EXACT_SCORE = 0.99;

const VIA_BY_ALIAS_KIND: Record<string, ResolveVia> = {
  full: "exact",
  loose: "exact",
  face: "front_face",
  flavor: "flavor_name",
  printed: "flavor_name",
  alchemy: "alchemy_mapped",
  fuzzy: "fuzzy",
};

interface NameMatch {
  input: string;
  card_id: number;
  via: string;
  score: number;
  rank: number;
}

export function deckFromLines(lines: readonly ResolvedLine[]): DeckInput {
  const commanders: CardId[] = [];
  const cards: DeckCardEntry[] = [];
  for (const { line, resolution } of lines) {
    if (resolution.status !== "resolved") continue;
    if (line.section === "commander") commanders.push(resolution.card.id);
    else cards.push({ cardId: resolution.card.id, quantity: line.quantity, section: line.section });
  }
  return { commanders, cards };
}

/**
 * The printings lines name by set code and collector number (v51), by line number, through the collection import's
 * matcher. Art only, so a failed lookup is a warning and the lines resolve without printings.
 */
async function linePrintings(
  db: PublicClient,
  lines: readonly ParsedLine[],
): Promise<Map<number, { printingId: PrintingId; cardId: number }>> {
  const named = lines.filter((l) => l.setCode && l.collectorNumber);
  const found = new Map<number, { printingId: PrintingId; cardId: number }>();
  if (named.length === 0) return found;
  const { data, error } = await db.rpc("resolve_collection_rows", {
    p_rows: named.map((l) => ({ rowNo: l.lineNo, setCode: l.setCode, collectorNumber: l.collectorNumber })),
  });
  if (error) {
    logError({
      area: "deck.linePrintings",
      error,
      level: "warning",
      shown: "The deck shows default art.",
      context: { lines: named.length },
    });
    return found;
  }
  for (const m of data ?? []) {
    if (m.printing_id && SET_CN_VIAS.has(m.via)) found.set(m.row_no, { printingId: m.printing_id as PrintingId, cardId: m.card_id });
  }
  return found;
}

/**
 * Parses pasted text and resolves every line against the card catalog. Analysis runs only when every line matched. Lines
 * dropped as headings that may have been cards come back in `leftOut`.
 */
export async function resolveDecklist(db: PublicClient, text: string): Promise<ParseDeckResult> {
  const { lines, dropped, commanderGuessed } = parseDecklist(text, { askForCommander: true });
  const inputs = [...new Set(lines.map((l) => normalizeName(l.name)))];
  if (inputs.length === 0) return { lines: [], analysis: null };

  const [{ data, error }, printings] = await Promise.all([db.rpc("resolve_card_names", { p_names: inputs }), linePrintings(db, lines)]);
  if (error) throw new Error(`Resolving card names failed: ${error.message}`);
  const matches = (data ?? []) as NameMatch[];

  const byInput = new Map<string, NameMatch[]>();
  for (const m of matches) byInput.set(m.input, [...(byInput.get(m.input) ?? []), m]);
  const cards = await fetchCardsById(
    db,
    matches.map((m) => m.card_id),
  );
  const lineResolutions: ResolvedLine[] = lines.map((line) => {
    const candidates = (byInput.get(normalizeName(line.name)) ?? []).filter((m) => cards.has(m.card_id)).sort((a, b) => a.rank - b.rank);
    const summaries = candidates.flatMap((m) => {
      const row = cards.get(m.card_id);
      return row ? [toCardSummary(row)] : [];
    });
    const best = candidates[0];
    const bestCard = summaries[0];
    // The line's printing, when it is a printing of the card the name resolved to.
    const printing = printings.get(line.lineNo);
    const printingId = printing && printing.cardId === bestCard?.id ? { printingId: printing.printingId } : {};

    if (best && bestCard && (best.via !== "fuzzy" || best.score >= FUZZY_EXACT_SCORE)) {
      const via = line.flags.includes("alchemy_mapped") ? "alchemy_mapped" : (VIA_BY_ALIAS_KIND[best.via] ?? "exact");
      return { line, resolution: { status: "resolved", card: bestCard, via, ...printingId } };
    }
    if (best && bestCard && best.score >= FUZZY_ACCEPT_SCORE) {
      return {
        line: { ...line, flags: [...line.flags, "fuzzy"] },
        resolution: { status: "resolved", card: bestCard, via: "fuzzy", ...printingId },
      };
    }
    return { line: { ...line, flags: [...line.flags, "unresolved"] }, resolution: { status: "unresolved", suggestions: summaries } };
  });

  // Headings and tokens go, a real card typed without a quantity stays, and a doubtful line is asked about.
  const settled = settleHeadings(lineResolutions, commanderGuessed, (card) => cards.get(card.id)?.can_be_commander === true);
  // A headerless partner deck leads with both commanders: the second joins the first when the pair is legal.
  const resolved = pairGuessedPartner(settled.lines, settled.commanderGuessed, (id) => {
    const row = cards.get(id);
    return row ? toCommanderFacts(row) : undefined;
  });
  const leftOut = [...dropped, ...settled.dropped].sort((a, b) => a.lineNo - b.lineNo).map((l) => l.raw.trim());
  const read = { lines: resolved, ...(leftOut.length > 0 ? { leftOut } : {}) };
  if (resolved.length === 0 || !resolved.every((l) => l.resolution.status === "resolved")) return { ...read, analysis: null };
  const deck = deckFromLines(resolved);
  const [corpus, bracket, stats, rulesText] = await Promise.all([
    loadCommanderCorpus(db, deck.commanders),
    loadDeckBracket(db, deck),
    loadStatInputs(db, deck.commanders, [...deck.commanders, ...deck.cards.map((c) => c.cardId)]),
    loadCompanionRulesText(db, deck, cards),
  ]);
  return { ...read, analysis: analyzeDeck(deck, cards, bracket, corpus, stats, rulesText) };
}

/** What the bracket estimate reads beyond the cards (T060): the rules, the cards they watch, the deck's combos. */
export interface DeckBracket {
  catalog?: PowerCatalog;
  rules: BracketRules;
  cards: BracketCards;
  combos: ComboFacts[];
  /** The combo settings, which put each combo's result that matters most first; without them, Spellbook's order. */
  comboSettings?: ScoringConfig["combos"];
}

async function loadDeckBracket(db: PublicClient, deck: DeckInput): Promise<DeckBracket> {
  const mainIds = [...new Set(deck.cards.filter((c) => c.section === "main").map((c) => c.cardId))];
  const [basics, combos, scoring] = await Promise.all([
    loadBracketBasics(db),
    loadDeckCombos(db, mainIds, deck.commanders, true),
    loadScoringConfig(),
  ]);
  return { ...basics, combos, comboSettings: scoring.combos };
}

/**
 * Deck stats' targets for these commanders: what Deck stats grades a deck against, and what a build aims for, so the
 * two never disagree.
 */
export function deckStatTargets(
  corpus: CommanderCorpus | null,
  stats: StatInputs,
  commanderLabel: string,
  colourCount: number,
  bracket: Pick<DeckBracket, "rules" | "cards">,
): StatTargets {
  return statTargetsFor({
    corpus,
    genericRoles: stats.genericRoles,
    typicalCurve: stats.typicalCurve,
    typicalTypes: stats.typicalTypes,
    commanderTypes: corpus ? sourcesProfile(corpus.sources, corpus.effectiveDeckCount, (keyId) => stats.keyTypeProfiles.get(keyId)) : {},
    build: stats.build,
    colourCount,
    bracketRules: bracket.rules,
    bracketCards: bracket.cards,
    commanderLabel,
  });
}

/** The cards a companion's condition is checked against: the commanders and the 99, never the companion or a sideboard. */
const startingDeckIds = (deck: DeckInput) => [
  ...new Set([...deck.commanders, ...deck.cards.filter((c) => c.section === "main" || c.section === "commander").map((c) => c.cardId)]),
];

/**
 * Front-face rules text for the starting deck, by card id. Read only when the deck's companion's condition needs it
 * (Zirda's activated abilities, Kaheera's "every creature type"); empty otherwise.
 */
export async function loadCompanionRulesText(
  db: PublicClient,
  deck: DeckInput,
  cards: ReadonlyMap<number, CardRow>,
): Promise<ReadonlyMap<number, string>> {
  const entry = deck.cards.find((c) => c.section === "companion");
  const name = entry ? cards.get(entry.cardId)?.name : undefined;
  if (!name || !companionRule(name)?.needsRulesText) return new Map();
  return fetchFrontRulesText(db, startingDeckIds(deck));
}

/** Commander analysis for a resolved deck. Without corpus data, the commander key reports no decks. */
export function analyzeDeck(
  deck: DeckInput,
  cards: ReadonlyMap<number, CardRow>,
  bracket: DeckBracket,
  corpus: CommanderCorpus | null = null,
  stats: StatInputs | null = null,
  /** From `loadCompanionRulesText`: the rules text a companion's condition reads. */
  rulesText: ReadonlyMap<number, string> = new Map(),
): DeckAnalysis {
  const row = (id: number) => {
    const found = cards.get(id);
    if (!found) throw new Error(`Card ${id} is not in the catalog.`);
    return found;
  };

  const commanderRows = deck.commanders.map(row);
  const commanders = commanderRows.map(toCommanderFacts);
  const entries = deck.cards.map((e) => ({ card: toCommanderFacts(row(e.cardId)), quantity: e.quantity, section: e.section }));
  // The companion's condition reads type lines, costs and keywords (and rules text, where loaded) of the starting deck.
  const companionFacts = deck.cards.some((c) => c.section === "companion")
    ? new Map(startingDeckIds(deck).map((id) => [id as CardId, toCompanionFacts(row(id), rulesText.get(id))] as const))
    : undefined;
  if (companionFacts) {
    for (const e of deck.cards.filter((c) => c.section === "companion")) companionFacts.set(e.cardId, toCompanionFacts(row(e.cardId)));
  }
  // A card that can't be in the deck counts toward no bracket, as it counts toward no Deck stats line. Which cards those
  // are doesn't depend on the bracket (only the Game Changer limit does), so they are found before it is estimated.
  const allowed = countableCopies(validateCommanderDeck(commanders, entries, CEDH_BRACKET, bracket.rules, companionFacts));
  const held = new Map<CardId, number>();
  for (const e of deck.cards) if (e.section === "main") held.set(e.cardId, (held.get(e.cardId) ?? 0) + e.quantity);
  const counted = [...held].flatMap(([id, quantity]) => {
    const copies = Math.min(quantity, allowed.get(id) ?? quantity);
    return copies > 0 ? [{ id, copies }] : [];
  });
  const commanderIds = new Set(deck.commanders);
  const deckCardIds = [...new Set([...deck.commanders, ...counted.map((c) => c.id)])];
  const barred = (id: number) => allowed.get(id as CardId) === 0 && !commanderIds.has(id as CardId);
  const combos = bracket.combos.filter((c) => !c.pieces.some(barred));
  const gameChangerIds = deckCardIds.filter((id) => row(id).game_changer);
  let signals = bracketSignals(deckCardIds, (id) => row(id).game_changer, bracket.cards, combos, bracket.rules);
  const { catalog, rules } = bracket;
  if (catalog && rules.powerCuts) {
    const main = counted.flatMap((c) => Array<number>(c.copies).fill(c.id));
    const rate = (id: number) => catalog.get(id)?.rate ?? 0;
    const spells = main.filter((id) => !catalog.get(id)?.land);
    signals = readPower(signals, spells, rules.powerCuts, rate);
    // DeckInput carries no requested bracket. Use the next band for analysis.
    const next = Math.min(CEDH_BRACKET, estimateBracket(signals, rules) + 1) as 3 | 4 | 5;
    const target = rules.powerCuts[next];
    signals.liftIds = liftCards(
      catalog,
      new Set(deckCardIds),
      commanderRows.reduce((m, c) => m | c.color_identity, 0),
      signals.competitiveShare ?? 0,
      changeGuard(main, deck.commanders, next, bracket),
      undefined,
      // Sized to that band's window, as a build's lifts are.
      target ? { spellRates: spells.map(rate), target, ceiling: powerCeiling(next, rules.powerCuts) } : undefined,
    );
  }
  const estimatedBracket = estimateBracket(signals, bracket.rules);
  const commanderLabel = commanderShortName(commanderRows);
  const colourCount = maskToIdentity(deckIdentityMask(commanders)).length;

  const analysis: DeckAnalysis = {
    deck,
    colorIdentity: maskToIdentity(deckIdentityMask(commanders)),
    commanderKey: {
      id: (corpus?.keyId ?? null) as CommanderKeyId | null,
      slug: corpus?.slug ?? null,
      commanders: commanderRows.map((r) => toCardSummary(r)),
      ...commanderKeyCounts(corpus),
    },
    estimatedBracket,
    bracketSignals: signals,
    gameChangerIds,
    combos: bracket.combos
      .filter((c) => c.missing === null)
      .map((c) => deckCombo(c, bracket.rules, bracket.comboSettings ? resultWeigher(bracket.comboSettings) : undefined)),
    statTargets: stats && commanderRows.length > 0 ? deckStatTargets(corpus, stats, commanderLabel, colourCount, bracket) : null,
    cardRoles: stats ? Object.fromEntries(stats.cardRoles) : {},
    issues: validateCommanderDeck(commanders, entries, estimatedBracket, bracket.rules, companionFacts),
  };
  // The deck's own cards that could lead it, the current commanders first, each once: the picker offers them (T138).
  if (needsCommanderPick(analysis.issues)) {
    const ids = new Set([...deck.commanders, ...deck.cards.filter((e) => e.section === "main").map((e) => e.cardId)]);
    analysis.commanderCandidates = [...ids]
      .map(row)
      .filter((r) => r.can_be_commander)
      .map((r) => toCardSummary(r));
  }
  return analysis;
}

/** Loads the cards for a deck the client already resolved, then analyzes it. */
export async function analyzeDeckById(db: PublicClient, deck: DeckInput): Promise<DeckAnalysis> {
  const cardIds = [...deck.commanders, ...deck.cards.map((c) => c.cardId)];
  const [cards, corpus, bracket, stats] = await Promise.all([
    fetchCardsById(db, cardIds),
    loadCommanderCorpus(db, deck.commanders),
    loadDeckBracket(db, deck),
    loadStatInputs(db, deck.commanders, cardIds),
  ]);
  const rulesText = await loadCompanionRulesText(db, deck, cards);
  return analyzeDeck(deck, cards, bracket, corpus, stats, rulesText);
}
