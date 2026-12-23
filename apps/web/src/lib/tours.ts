/**
 * The first-time tours: one list of steps per page (or per screen inside one). A step names its element only by the
 * `data-tour` id on that element and holds what the bubble says; the overlay measures the element live, so a tour
 * follows the page as it changes. Pages start their tour with `<PageTour id>`.
 *
 * No imports from the app: `tours.test.mjs` reads this file with plain Node.
 */

/**
 * What a step asks for: a tap on the lit element, a swipe across it, or just a read. A read and a sideways swipe move
 * on with the bubble's ›; a tap, and a swipe up, move on by themselves.
 */
export type TourPrompt = "tap" | "swipe" | "read";

/** An element a step can light, by its `data-tour` id, and what the bubble says beside it. */
export interface TourTarget {
  target: string;
  text: string;
  /** A stand-in that asks for something else than its step (a read where the step's own element takes a swipe). */
  prompt?: TourPrompt;
}

export interface TourStep extends TourTarget {
  prompt: TourPrompt;
  /** Which way a swipe step's arrow points. */
  swipe?: "horizontal" | "up";
  /**
   * For a step about an idea or the page, not one control: the bubble sits in the middle of a fully dimmed screen,
   * lighting nothing. Its target only says the page is there (the step waits for it); a centred step is always a read.
   */
  centred?: boolean;
  /**
   * For something only some players' pages show (the "Use my collection" switch): passed over at once when it isn't on
   * the page, and left out of the bubble's count. Any other step waits a moment for its element, which may still be
   * loading.
   */
  optional?: true;
  /**
   * Stand-ins for a screen that shows something else in the target's place (phones keep Assemble's filters behind a
   * button): the first one on the page lights instead, with its own text.
   */
  otherwise?: readonly TourTarget[];
}

/** A tour's id, also its key in the seen list, in the browser and on the account. */
export type TourId = string;

/**
 * The most steps a tour may have, optional ones counted, so no path through one is longer (owner, 2026-12-23): past
 * three, players press Skip and miss them all. `tours.test.mjs` checks every tour.
 */
export const MAX_TOUR_STEPS = 3;

// A step is spent only on what a player wouldn't find alone: something surprising, hidden, or costly to get wrong. What
// a label already says (Save, Copy, Export, Start over) gets none, and a page that explains itself gets no tour.
//
// An id is kept for good: a player's seen list holds it, so a reworded or shorter tour stays seen, and a renamed one would
// show again. Retired ids, never to be reused: journey, finish, collection (2026-12-23).
//
// Every tour's text puts its key words in capitals, as a game would (owner, 2026-11-24): the things the player
// handles (DECK, COMMANDER, BRACKET, COLLECTION), what they do (TAP, SWIPE, EDIT, SAVE, NEXT, BACK) and the names of
// steps, panels, buttons and pips (ADD, CUT, REVIEW, SWAP, FINISH, ALL, SKIP, KEEP, DECK IMPACT, TARGET RANGE, DECK
// SHORTAGE PIPS).

/**
 * The build start (Choose commander): the Bracket, the collection switch for a player with a collection, the budget. The
 * two fields matter most there: with the switch on they start at $0, which buys nothing.
 */
const BUILD_START: readonly TourStep[] = [
  {
    target: "build-start.bracket",
    prompt: "read",
    text: "So you want to BUILD a COMMANDER DECK, huh? Set how strong the DECK should be. If you don't know what BRACKETS are, pick 3!",
  },
  {
    target: "build-start.collection",
    prompt: "read",
    optional: true,
    text: "USE MY COLLECTION on: we BUILD from cards you own first. Off: from any card, handy for a friend's DECK.",
  },
  {
    target: "build-start.budget",
    prompt: "read",
    text: "Don't want a $10,000 DECK? No problem. Set your MAX PER CARD and MAX TO SPEND. Both ZERO? Only cards you own. Blank? The sky's the limit brother!",
  },
];

/** The paste screen (Upgrade a deck): the box with its "Where is it from?" list, the collection switch, the budget. */
const DECK_START: readonly TourStep[] = [
  {
    target: "deck-start.paste",
    prompt: "read",
    text: "Got a DECK already? Let's make it better. PASTE your decklist or a link to it. Not sure how? TAP WHERE IS IT FROM?",
  },
  {
    target: "deck-start.collection",
    prompt: "read",
    optional: true,
    text: "USE MY COLLECTION on: we upgrade with cards you own first. Off: the best cards out there, owned or not.",
  },
  {
    target: "deck-start.budget",
    prompt: "read",
    text: "Set a MAX PER CARD and a MAX TO SPEND. Set them both to ZERO and we'll only use cards you own. Leave them blank and the sky's the limit brother!",
  },
];

/** The built deck: only what Next Steps does, since Buy is the page's bigger button and the deck looks finished. */
const BUILD_RESULT: readonly TourStep[] = [
  {
    target: "build-result.tune",
    prompt: "tap",
    text: "This is just a starting point. Let's take it to the next level! TAP here and we'll fine tune this DECK into a monster for the pod!",
  },
];

/** Add's swipe view. Its first card has STAT CHANGE PIPS (`AddPhase`). A deck short of nothing has no shortage pips. */
const ADD: readonly TourStep[] = [
  {
    target: "add.roles",
    prompt: "read",
    optional: true,
    text: "NICE! These are your DECK SHORTAGE PIPS. They show where your DECK falls short. TAP one to see only those cards.",
  },
  {
    target: "add.card",
    prompt: "swipe",
    swipe: "horizontal",
    text: "Here's a card DECKS like yours run. SWIPE to see more. A SWIPE never decides: only ADD and SKIP do!",
  },
  {
    target: "add.chips",
    prompt: "read",
    optional: true,
    text: "These are your STAT CHANGE PIPS. They show how ADDING this card changes your DECK. Green is GOOD! Red, not so much.",
  },
];

/** Cut's swipe view. Its first card has STAT CHANGE PIPS (`CutPhase`). A deck that opens on Cut never had Add's tour. */
const CUT: readonly TourStep[] = [
  {
    target: "cut.card",
    prompt: "swipe",
    swipe: "horizontal",
    text: "Woah there! Looks like you've got TOO MANY cards! I recommend we CUT this card here. If you disagree, SWIPE to see other CUT candidates!",
  },
  {
    target: "cut.chips",
    prompt: "read",
    optional: true,
    text: "These are your STAT CHANGE PIPS. They show how CUTTING this card changes your DECK. Green is GOOD! Red, not so much.",
  },
];

/**
 * The Save Deck form. Centred: it is about every saved deck, not one control here, and the switch it names is on the deck's
 * own page.
 */
const SAVE_DECK: readonly TourStep[] = [
  {
    target: "save-deck.name",
    prompt: "read",
    centred: true,
    text: "Great job on this DECK. Heads up: a SAVED DECK is PUBLIC. Want it to yourself? Turn PUBLIC off on the DECK's page.",
  },
];

/**
 * Deck stats: the docked bar's score, then Swipe up to open the sheet. It runs only the first time the player taps the bar
 * (owner, 2026-11-25): the sheet stays shut and the tour runs instead. Never from Swap, whose bar is Deck impact. The
 * desktop rail has no tour of its own: Review teaches the same thing (owner, 2026-12-21).
 */
const DECK_STATS: readonly TourStep[] = [
  {
    target: "deck-stats.score",
    prompt: "read",
    text: "This is your SCORE: how many of your DECK STATS are right where they should be. Green arrow up? The card on screen helps!",
  },
  {
    target: "deck-stats.bar",
    prompt: "swipe",
    swipe: "up",
    text: "SWIPE UP to explore the details, and remember - if you close ALL RINGS - you've got a NICE DECK!",
  },
];

/**
 * Review's overview: what to review (its heading row, with Preview fixes), then how to read a range bar, on the first of
 * them. A deck with nothing to trade opens on the verdict.
 */
const REVIEW: readonly TourStep[] = [
  {
    target: "review.issues",
    prompt: "read",
    text: "Welcome to REVIEW! Anything outside its range lands here. TAP FIND for a trade, or PREVIEW FIXES to see them all.",
    otherwise: [{ target: "review.verdict", text: "Welcome to REVIEW! This is how your DECK measures up against similar DECKS." }],
  },
  {
    target: "review.range",
    prompt: "read",
    text: "Each shaded bar is a TARGET RANGE. The diamond is your DECK. TAP a row to see its CARDS.",
  },
];

/** A correction opened from Review (phase `fix`): the pair. Its heading says the problem, and its buttons what they do. */
const FIX: readonly TourStep[] = [
  {
    target: "fix.pair",
    prompt: "read",
    text: "Each move swaps a card IN YOUR DECK for a SUGGESTED one. SWIPE to see other options!",
  },
];

/**
 * Swap: what it is and that both cards browse, over the pair; then what the trade would change (`swap.impact`: Deck
 * impact's heading from lg, the docked bar below it).
 */
const SWAP: readonly TourStep[] = [
  {
    target: "swap.pair",
    prompt: "read",
    text: "Welcome to SWAP! This is where we take cards in your DECK and recommend even better ones! SWIPE either card to see other options.",
  },
  { target: "swap.impact", prompt: "read", text: "DECK IMPACT shows what the trade would change, before you commit." },
];

/**
 * Assemble: a tap on the first card (it marks the card found), then Hide found. On phones that switch sits behind the
 * floating filter button, so the step lights the button.
 */
const ASSEMBLE: readonly TourStep[] = [
  {
    target: "assemble.card",
    prompt: "tap",
    text: "Time to ASSEMBLE this DECK! Got this one? TAP it and it fades out. TAP it again to bring it back.",
  },
  {
    target: "assemble.hide-found",
    prompt: "read",
    text: "HIDE FOUND tucks away every card you've marked, so you only see what's left to find.",
    otherwise: [
      {
        target: "assemble.filters",
        text: "HIDE FOUND is in here. It tucks away every card you've marked, so you only see what's left to find.",
      },
    ],
  },
];

export const TOURS: Record<TourId, readonly TourStep[]> = {
  "build-start": BUILD_START,
  "deck-start": DECK_START,
  "build-result": BUILD_RESULT,
  add: ADD,
  cut: CUT,
  review: REVIEW,
  fix: FIX,
  swap: SWAP,
  "save-deck": SAVE_DECK,
  "deck-stats": DECK_STATS,
  assemble: ASSEMBLE,
};

/** Each tour's chapter name, quiet in its bubble beside the step count. */
const TOUR_TITLES: Record<TourId, string> = {
  "build-start": "Build a Deck",
  "deck-start": "Upgrade a Deck",
  "build-result": "Your New Deck",
  add: "Add",
  cut: "Cut",
  review: "Review",
  // The `fix` tour runs on a correction: "Trade" is the word its buttons and lines use.
  fix: "Trade",
  swap: "Swap",
  "save-deck": "Save Deck",
  "deck-stats": "Deck Stats",
  assemble: "Assemble",
};

/** A tour's chapter name; none for an id without one. */
export const tourTitle = (id: TourId): string => TOUR_TITLES[id] ?? "";

/** A tour's steps; none for an id without a tour. */
export const tourSteps = (id: TourId): readonly TourStep[] => TOURS[id] ?? [];

/** Every element a step can light, its own first. */
export const stepTargets = (step: TourStep): readonly TourTarget[] => [step, ...(step.otherwise ?? [])];
