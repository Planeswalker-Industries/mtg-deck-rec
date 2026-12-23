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

/**
 * The line a tour opens on: what this section is, and why. The bubble sits in the middle of a fully dimmed screen, lights
 * nothing and waits for nothing on the page, only for a dialog or a loading shuffle to go.
 */
export interface WelcomeStep {
  centred: true;
  prompt: "read";
  text: string;
}

/** A step that lights an area of the page and says how. */
export interface AreaStep extends TourTarget {
  centred?: never;
  prompt: TourPrompt;
  /** Which way a swipe step's arrow points. */
  swipe?: "horizontal" | "up";
  /**
   * For something only some decks show (Review's list of what to fix): passed over at once when it isn't on the page, and
   * left out of the bubble's count. Any other step waits a moment for its element, which may still be loading.
   */
  optional?: true;
  /**
   * Stand-ins for a page in another state (no collection, nothing to buy): the first one on the page lights instead, with
   * its own text.
   */
  otherwise?: readonly TourTarget[];
}

export type TourStep = WelcomeStep | AreaStep;

/** A tour's id, also its key in the seen list, in the browser and on the account. */
export type TourId = string;

/**
 * The most steps a tour may have, optional ones counted, so no path through one is longer (owner, 2026-12-23): past
 * three, players press Skip and miss them all. `tours.test.mjs` checks every tour.
 */
export const MAX_TOUR_STEPS = 3;

// Every tour has one shape (owner, 2026-12-23): a centred welcome that says what the section is and why, then at most two
// steps that light a general area and say how, in a sentence or two. Nothing on plain controls (a select, a label, Save),
// and a page that explains itself gets no tour.
//
// An id is kept for good: a player's seen list holds it, so a reworded or shorter tour stays seen, and a renamed one would
// show again. Retired ids, never to be reused: journey, finish, collection, fix (2026-12-23).
//
// The text puts its key words in capitals, as a game would (owner, 2026-11-24): the things the player handles (DECK,
// COMMANDER, BRACKET, COLLECTION), what they do (TAP, SWIPE, PASTE) and the names of steps, panels, buttons and pips (ADD,
// CUT, REVIEW, SWAP, SKIP, KEEP, DECK IMPACT, TARGET RANGE).

/** The opening line of a tour. */
const welcome = (text: string): WelcomeStep => ({ centred: true, prompt: "read", text });

/**
 * The budget, on both start pages. $0 is about the player's own cards, so it is said only while the page builds from them
 * (`StartSettings` stamps `budget` then, `budget-any` otherwise).
 */
const budget = (tour: string) =>
  ({
    target: `${tour}.budget`,
    prompt: "read",
    text: "A $0 BUDGET means we only use your COLLECTION. An empty field means NO LIMIT.",
  }) as const satisfies AreaStep;

/** The build start (Choose commander). */
const BUILD_START: readonly TourStep[] = [
  welcome(
    "Welcome to BUILD! Here you'll choose your COMMANDER, BRACKET, & BUDGET. Then, we'll build a deck before customizing it to your preference.",
  ),
  {
    target: "build-start.form",
    prompt: "read",
    text: "Fill the info out here. If you don't know what brackets are, we recommend 3!",
  },
  { ...budget("build-start"), otherwise: [{ target: "build-start.budget-any", text: "An empty BUDGET field means NO LIMIT." }] },
];

/** The paste screen (Upgrade a deck). */
const DECK_START: readonly TourStep[] = [
  welcome("Welcome to UPGRADE! Bring a DECK you already have. We'll find what to ADD, CUT and SWAP."),
  {
    target: "deck-start.paste",
    prompt: "read",
    text: "PASTE your list or a link here. Not sure how? WHERE IS IT FROM? shows the steps for each site.",
  },
  // Without a collection the fields already say "No limit", so there is nothing left to tell.
  { ...budget("deck-start"), optional: true },
];

/** The built deck: its three ways on. With every card owned there is no Buy to speak of. */
const BUILD_RESULT: readonly TourStep[] = [
  welcome("Here's your new DECK! It's a starting point, so next we'll tune it to your taste."),
  {
    target: "build-result.actions",
    prompt: "read",
    text: "NEXT STEPS shows what to improve. Happy already? BUY it or save it for later.",
    otherwise: [{ target: "build-result.actions-owned", text: "NEXT STEPS shows what to improve. Happy already? Save it for later." }],
  },
];

/** Add's swipe view. Its first card has pips (`AddPhase`). A deck short of nothing has no shortage pips. */
const ADD: readonly TourStep[] = [
  welcome("Welcome to ADD! Your DECK is under 100 cards, so let's fill the gaps."),
  {
    target: "add.roles",
    prompt: "read",
    optional: true,
    text: "These show what your DECK needs. TAP one to see only those cards.",
  },
  {
    target: "add.swipe",
    prompt: "swipe",
    swipe: "horizontal",
    text: "SWIPE to browse, then ADD or SKIP. The pips show what the card changes: green is GOOD, red not so much.",
    otherwise: [{ target: "add.swipe-plain", text: "SWIPE to browse, then ADD or SKIP." }],
  },
];

/** Cut's swipe view. Its first card has pips (`CutPhase`). */
const CUT: readonly TourStep[] = [
  welcome("Welcome to CUT! Your DECK is over 100 cards, so let's trim it."),
  {
    target: "cut.swipe",
    prompt: "swipe",
    swipe: "horizontal",
    text: "SWIPE to browse, then KEEP or CUT. The pips show what changes: green is GOOD, red not so much.",
    otherwise: [{ target: "cut.swipe-plain", text: "SWIPE to browse, then KEEP or CUT." }],
  },
];

/** The Save Deck form: the one thing it doesn't say itself. */
const SAVE_DECK: readonly TourStep[] = [
  welcome("Nice DECK! Saving makes it PUBLIC: anyone with the link can see it. Want it private? Turn PUBLIC off on the DECK's page."),
];

/**
 * Deck stats, the first time the player taps the docked bar (owner, 2026-11-25): the sheet stays shut and the tour runs
 * instead, ending on the swipe that opens it. Never from Swap, whose bar is Deck impact. The desktop rail has no tour of
 * its own: Review teaches the same thing (owner, 2026-12-21).
 */
const DECK_STATS: readonly TourStep[] = [
  welcome("Welcome to DECK STATS! This checks your DECK on things like LANDS, RAMP and REMOVAL."),
  {
    target: "deck-stats.bar",
    prompt: "swipe",
    swipe: "up",
    text: "The ring fills as your DECK hits its targets. SWIPE UP for the details.",
  },
];

/** Review's overview. The list is passed over with no trade to find; the ranges, on a deck with no targets. */
const REVIEW: readonly TourStep[] = [
  welcome("Welcome to REVIEW! We check your DECK against similar DECKS and show what to fix."),
  {
    target: "review.issues",
    prompt: "read",
    optional: true,
    text: "Anything that needs work lands here. FIND suggests a trade, and PREVIEW FIXES shows them all.",
  },
  {
    target: "review.ranges",
    prompt: "read",
    optional: true,
    text: "The shaded bar is the TARGET RANGE. The diamond is your DECK.",
  },
];

/** Swap: the pair, then what the trade would change (`swap.impact`: the side panel from lg, the docked bar below it). */
const SWAP: readonly TourStep[] = [
  welcome("Welcome to SWAP! Here we trade cards in your DECK for better ones, one pair at a time."),
  { target: "swap.pair", prompt: "read", text: "Yours on the left, ours on the right. SWIPE either one for other options." },
  { target: "swap.impact", prompt: "read", text: "DECK IMPACT shows what the trade changes before you commit." },
];

/** Assemble: the first group of cards, then Hide found, which phones keep behind the floating filter button. */
const ASSEMBLE: readonly TourStep[] = [
  welcome("Time to ASSEMBLE! Use this checklist to pull your DECK together from your COLLECTION."),
  { target: "assemble.group", prompt: "read", text: "Found a card? TAP it to check it off. TAP it again to undo." },
  {
    target: "assemble.hide-found",
    prompt: "read",
    text: "HIDE FOUND leaves only what's left to find.",
    otherwise: [{ target: "assemble.filters", text: "HIDE FOUND is in here. It leaves only what's left to find." }],
  },
];

export const TOURS: Record<TourId, readonly TourStep[]> = {
  "build-start": BUILD_START,
  "deck-start": DECK_START,
  "build-result": BUILD_RESULT,
  add: ADD,
  cut: CUT,
  review: REVIEW,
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
  swap: "Swap",
  "save-deck": "Save Deck",
  "deck-stats": "Deck Stats",
  assemble: "Assemble",
};

/** A tour's chapter name; none for an id without one. */
export const tourTitle = (id: TourId): string => TOUR_TITLES[id] ?? "";

/** A tour's steps; none for an id without a tour. */
export const tourSteps = (id: TourId): readonly TourStep[] => TOURS[id] ?? [];

/** Every element a step can light, its own first; none for a welcome. */
export const stepTargets = (step: TourStep): readonly TourTarget[] => (step.centred ? [] : [step, ...(step.otherwise ?? [])]);
