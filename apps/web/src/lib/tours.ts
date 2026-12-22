/**
 * The first-time tours: one list of steps per page (or per screen inside one). A step names its element only by the
 * `data-tour` id on that element and holds what the bubble says; the overlay measures the element live, so a tour
 * follows the page as it changes. Pages start their tour with `<PageTour id>`.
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
   * A page's opening line: the bubble sits in the middle of a fully dimmed screen, lighting nothing. Its target only
   * says the page is there (the step waits for it); a centred step is always a read.
   */
  centred?: boolean;
  /**
   * For something only some decks show (Review's issues): passed over at once when it isn't on the page, and left out of
   * the bubble's count. Any other step waits a moment for its element, which may still be loading.
   */
  optional?: true;
  /**
   * Stand-ins for a screen that shows something else in the target's place (a link where a toggle needs a
   * collection): the first one on the page lights instead, with its own text.
   */
  otherwise?: readonly TourTarget[];
}

/** A tour's id, also its key in the seen list. Narrowed to a union as tours are added. */
export type TourId = string;

// Every tour's text puts its key words in capitals, as a game would (owner, 2026-11-24): the things the player
// handles (DECK, COMMANDER, BRACKET, COLLECTION), what they do (TAP, SWIPE, EDIT, SAVE, NEXT, BACK) and the names of
// steps, panels, buttons and pips (ADD, CUT, REVIEW, SWAP, FINISH, ALL, SKIP, KEEP, DECK IMPACT, TARGET RANGE, DECK
// SHORTAGE PIPS).

/**
 * The build start (Choose commander), approved by the owner 2026-11-24. Like every tour, top to bottom: the highest
 * element that needs explaining first.
 */
const BUILD_START: readonly TourStep[] = [
  { target: "build-start.heading", prompt: "read", text: "So you want to BUILD a COMMANDER DECK, huh?" },
  { target: "build-start.heading", prompt: "read", text: "Well, you've come to the right place." },
  {
    target: "build-start.source",
    prompt: "read",
    text: "First, choose: COMMANDERS from your COLLECTION, or any COMMANDER ever printed.",
    otherwise: [
      {
        target: "build-start.import",
        text: "Want to BUILD from cards you own? IMPORT your COLLECTION first. Otherwise we use any card ever printed.",
      },
    ],
  },
  {
    target: "build-start.commander",
    prompt: "read",
    text: "Then type part of your COMMANDER's name and pick it.",
    otherwise: [{ target: "build-start.picked", text: "Here's your COMMANDER. TAP CHANGE to pick another." }],
  },
  {
    target: "build-start.bracket",
    prompt: "read",
    text: "Set how strong the DECK should be. If you don't know what BRACKETS are, pick 3!",
  },
  {
    target: "build-start.collection",
    prompt: "read",
    text: "USE MY COLLECTION on: we BUILD from cards you own first. Off: from any card, handy for a friend's DECK.",
  },
  {
    target: "build-start.budget",
    prompt: "read",
    text: "Don't want a $10,000 DECK? No problem. Just set your MAX PER CARD and MAX TO SPEND. Every card stays under your per-card limit. Your budget is your max out of pocket you'd be willing to spend to improve or build your deck.",
  },
  { target: "build-start.build", prompt: "tap", text: "Once you're ready, TAP this BUILD button and we're off to the races!" },
];

/** The paste screen (Upgrade a deck), approved by the owner 2026-11-24. */
const DECK_START: readonly TourStep[] = [
  { target: "deck-start.heading", prompt: "read", text: "Got a DECK already? Let's make it better." },
  {
    target: "deck-start.import",
    prompt: "read",
    text: "IMPORT your COLLECTION and improve your DECK with the cards you already own!",
  },
  {
    target: "deck-start.paste",
    prompt: "read",
    text: "PASTE your decklist here. A list from any site works: ManaBox, Archidekt, Moxfield, Notepad. Whatever!",
  },
  {
    target: "deck-start.bracket",
    prompt: "tap",
    text: "Set how strong you want your DECK to be. If you don't know what BRACKETS are, pick 3!",
  },
  {
    target: "deck-start.collection",
    prompt: "read",
    text: "USE MY COLLECTION on: we upgrade with cards you own first. Off: the best cards out there, owned or not.",
  },
  {
    target: "deck-start.budget",
    prompt: "read",
    text: "Set a MAX PER CARD and a MAX TO SPEND. We never suggest a card above the first, and the cards we ADD never top the second.",
  },
  { target: "deck-start.budget", prompt: "read", text: "Set them both to ZERO and we'll only use cards you own." },
  { target: "deck-start.budget", prompt: "read", text: "Leave them blank and the sky's the limit brother!" },
  {
    target: "deck-start.file",
    prompt: "read",
    text: "Apps like ManaBox let you export a DECK as a CSV file. DROP it here and we'll load it in automatically!",
  },
  {
    target: "deck-start.go",
    prompt: "tap",
    text: "Once your list is in, TAP ANALYZE DECK. No list handy? Try the app out with our SAMPLE DECK.",
  },
];

/** The built deck, top to bottom with NEXT STEPS last (it ends the tour), approved by the owner 2026-11-25. */
const BUILD_RESULT: readonly TourStep[] = [
  { target: "build-result.list", prompt: "read", text: "Here's your new DECK, sorted by type. TAP any CARD to see it up close." },
  {
    target: "build-result.buy",
    prompt: "read",
    text: "If your deck is missing a few cards, you can TAP this button to help support the site. We've got all your favorite singles sellers available :)",
  },
  {
    target: "build-result.tune",
    prompt: "tap",
    text: "This is just a starting point. Let's take it to the next level! TAP here and we'll fine tune this DECK into a monster for the pod!",
  },
];

/** The journey tour's line on the steps, before it names the one to tap. */
const JOURNEY_STEPS = "Your DECK Journey runs left to right, one step at a time.";

/**
 * The journey page's opening (centred line and deck bar reworded by the owner 2026-12-02): the opening line, the deck bar, then the step the round starts on, lit
 * alone in the stepper (the current tab carries `journey.step.<phase>`). Tapping it hands over to that step's tour.
 */
const JOURNEY: readonly TourStep[] = [
  { target: "journey.bar", prompt: "read", centred: true, text: "Time to level this deck up!" },
  {
    target: "journey.bar",
    prompt: "read",
    text: "Up here you'll see a little pencil icon you can tap to swap out for a different commander.",
  },
  {
    target: "journey.step.add",
    prompt: "tap",
    text: `${JOURNEY_STEPS} TAP ADD to start!`,
    otherwise: [
      { target: "journey.step.cut", text: `${JOURNEY_STEPS} TAP CUT to start!` },
      { target: "journey.step.fix", text: `${JOURNEY_STEPS} TAP REVIEW to start!` },
    ],
  },
];

/** Add's swipe view, approved by the owner 2026-11-24. Its first card has STAT CHANGE PIPS (`AddPhase`). */
const ADD: readonly TourStep[] = [
  {
    target: "add.roles",
    prompt: "read",
    text: "NICE! These are your DECK SHORTAGE PIPS. They show where your DECK falls short.",
  },
  {
    target: "add.roles",
    prompt: "tap",
    text: "Ramp 5/10 means it runs 5 of the 10 it should. TAP one to see only those cards.",
  },
  { target: "add.all", prompt: "tap", text: "TAP ALL to see every card again." },
  {
    target: "add.card",
    prompt: "swipe",
    swipe: "horizontal",
    text: "Here's a card DECKS like yours run. SWIPE to see more and pick your favorites!",
  },
  {
    target: "add.chips",
    prompt: "read",
    text: "These are your STAT CHANGE PIPS. They show how ADDING this card changes your DECK.",
  },
  { target: "add.chips", prompt: "read", text: "Green is GOOD! Red, not so much." },
  { target: "add.decide", prompt: "tap", text: "TAP ADD to put it in your DECK, or SKIP to pass on it!" },
];

/**
 * Cut's swipe view, approved by the owner 2026-11-24: the deck's count up in the stepper, then the card, its reason,
 * its pips and its buttons. Its first card has STAT CHANGE PIPS (`CutPhase`).
 */
const CUT: readonly TourStep[] = [
  {
    target: "cut.count",
    prompt: "read",
    text: "Woah there! Looks like you've got TOO MANY cards! This count shows how far over you are.",
  },
  {
    target: "cut.card",
    prompt: "swipe",
    swipe: "horizontal",
    text: "I recommend we CUT this card here. If you disagree, SWIPE to see other CUT candidates!",
  },
  { target: "cut.why", prompt: "read", text: "The note on the card says WHY it's up for the CUT." },
  {
    target: "cut.chips",
    prompt: "read",
    text: "Remember these? They're back! RED is BAD. GREEN is GOOD!",
  },
  {
    target: "cut.decide",
    prompt: "tap",
    text: "Instead of a SWIPE, you can always TAP these buttons down here.",
  },
];

/**
 * The Save Deck page (the round's Save: the deck name form up in the bar, the decklist below): name it and SAVE. Cut to
 * those two by the owner 2026-12-02; the rest of the page explains itself.
 */
const SAVE_DECK: readonly TourStep[] = [
  {
    target: "save-deck.name",
    prompt: "read",
    text: "Great job on this DECK. Let's give it a name.",
  },
  { target: "save-deck.save", prompt: "tap", text: "TAP SAVE and your DECK is yours to come BACK to anytime!" },
];

/**
 * Deck stats, approved by the owner 2026-11-24: the docked bar's score, its money, then Swipe up to open the sheet. It
 * runs only the first time the player taps the bar (owner, 2026-11-25): the sheet stays shut and the tour runs instead.
 * Never from Swap, whose bar is Deck impact. The desktop rail has no tour of its own: Review teaches the same thing
 * (owner, 2026-12-21).
 */
const DECK_STATS: readonly TourStep[] = [
  {
    target: "deck-stats.bar",
    prompt: "read",
    text: "Well, looks like you stumbled upon something pretty nifty! This here is the DECK STATS Panel! Let me break it down.",
  },
  {
    target: "deck-stats.score",
    prompt: "read",
    text: "This is your SCORE: how many of your DECK STATS are right where they should be.",
  },
  {
    target: "deck-stats.score",
    prompt: "read",
    text: "With a card on screen, it shows the SCORE that card would give you. Green arrow up? That card helps!",
  },
  { target: "deck-stats.money", prompt: "read", text: "This is what your picks cost so far, out of your MAX TO SPEND." },
  {
    target: "deck-stats.bar",
    prompt: "swipe",
    swipe: "up",
    text: "SWIPE UP to explore the details, and remember - if you close ALL RINGS - you've got a NICE DECK!",
  },
];

/**
 * Review's overview, approved by the owner 2026-12-21: the verdict, the range bars, what to review, the cards hard to
 * cast, then Explore swaps. The issues and hard-to-cast steps are skipped on a deck with none.
 */
const REVIEW: readonly TourStep[] = [
  {
    target: "review.verdict",
    prompt: "read",
    text: "Welcome to REVIEW! This is how your DECK measures up against similar DECKS.",
  },
  {
    target: "review.fundamentals",
    prompt: "read",
    text: "Each shaded bar is a TARGET RANGE. The diamond is your DECK. TAP a row to see its CARDS.",
  },
  {
    target: "review.issues",
    prompt: "read",
    optional: true,
    text: "Anything outside its range lands here. TAP FIND for a trade, or PREVIEW FIXES to see them all.",
  },
  {
    target: "review.hard-to-cast",
    prompt: "read",
    optional: true,
    text: "These CARDS could get stuck in your hand. Just a heads up. They don't change your SCORE.",
  },
  { target: "review.explore", prompt: "tap", text: "Ready to make it even better? TAP EXPLORE SWAPS!" },
];

/**
 * A correction opened from Review (phase `fix`), approved by the owner 2026-11-24, reworked 2026-11-25 and 2026-12-21:
 * the pair, the deck's card, the suggested card, then the whole trade with its buttons, in the labels Swap shows. The
 * heading over them says the problem itself, so no step lights it.
 */
const FIX: readonly TourStep[] = [
  {
    target: "fix.pair",
    prompt: "read",
    text: "Each move swaps a card IN YOUR DECK for a SUGGESTED one, to bring this stat into its TARGET RANGE.",
  },
  {
    target: "fix.out",
    prompt: "swipe",
    swipe: "horizontal",
    text: "This card is IN YOUR DECK now. We recommend replacing it. SWIPE to see others we could switch out.",
    // The line has one card to take out: nothing to swipe to (owner, 2026-11-25).
    otherwise: [{ target: "fix.out-only", prompt: "read", text: "This card is IN YOUR DECK now. We recommend replacing it." }],
  },
  {
    target: "fix.in",
    prompt: "swipe",
    swipe: "horizontal",
    text: "This is the SUGGESTED card. It would replace yours. SWIPE through these options too!",
  },
  // A read over the whole trade, so the cards stay lit and the player doesn't think a pick is due now (owner, 2026-11-25).
  { target: "fix.trade", prompt: "read", text: "Like the trade? TAP SWAP CARDS. Not feeling it? TAP SKIP for the next one." },
];

/**
 * Swap, written by the owner 2026-11-25 and reworked 2026-12-21: what Swap is, over the pair; the card in the deck (a
 * swipe); the suggested card; what the trade would change (`swap.impact`: Deck impact's heading from lg, the docked
 * bar's line below it); then the buttons.
 */
const SWAP: readonly TourStep[] = [
  {
    target: "swap.pair",
    prompt: "read",
    text: "Welcome to SWAP! This is where we take cards in your DECK and recommend even better ones!",
  },
  {
    target: "swap.out",
    prompt: "swipe",
    swipe: "horizontal",
    text: "This card is IN YOUR DECK now. SWIPE to see others that might be worth switching out!",
  },
  {
    target: "swap.in",
    prompt: "read",
    text: "This is the SUGGESTED card. You can SWIPE through these options too!",
  },
  { target: "swap.impact", prompt: "read", text: "DECK IMPACT shows what the trade would change, before you commit." },
  {
    target: "swap.decide",
    prompt: "read",
    text: "Like it? TAP SWAP CARDS. Happy as you are? TAP KEEP and we'll deal the next one.",
  },
];

/**
 * Finish, approved by the owner 2026-11-24. The one tour out of screen order: the score first (its words by the score's
 * level), then the round's changes, what is left to buy, the other ways to take the deck away, Start over, and Save last
 * (the one Save beside the tabs; its line reworded 2026-12-21).
 */
const FINISH: readonly TourStep[] = [
  {
    // By the score's level: green, amber, red.
    target: "finish.score.ok",
    prompt: "read",
    text: "YOU DID IT! Every ring is closed and your DECK is ready! Let's check out your final SCORE.",
    otherwise: [
      { target: "finish.score.mild", text: "YOU DID IT! Your DECK is almost ready! Let's check out your final SCORE." },
      {
        target: "finish.score.urgent",
        text: "YOU MADE IT! But your SCORE says this DECK still needs some work. The rings below show where.",
      },
      // Below lg Finish's Deck stats sheet is hidden: the docked bar's score stands in.
      { target: "deck-stats.score", text: "YOU DID IT! Here's your final SCORE." },
    ],
  },
  {
    target: "finish.changes",
    prompt: "read",
    // None on a round that goes straight from Review to Finish.
    optional: true,
    text: "Here's every card that went OUT and came IN this round, side by side.",
  },
  {
    // Only when the collection supplies the whole deck: Finish then offers upgrades in place of a buy list.
    target: "finish.upgrades",
    prompt: "read",
    text: "Not bad! But it could be even better... Consider these UPGRADES to take this thing to the next level!",
  },
  {
    target: "finish.list",
    prompt: "read",
    text: "If you want to see each of the cards you still need to buy, you can find them here. We exclude basic lands by default because, well, they're lands. And this deck is definitely NOT basic!",
  },
  { target: "finish.export", prompt: "read", text: "Oh! I almost forgot, you can also COPY or DOWNLOAD your DECK!" },
  { target: "finish.start-over", prompt: "read", text: "Or completely START OVER and run it again!" },
  {
    target: "finish.save",
    prompt: "tap",
    text: "But, this is your NEW DECK! Why not SAVE it? TAP SAVE! Don't forget a NAME!",
  },
];

/** The empty collection page, approved by the owner 2026-11-24. A page with cards needs none: its player has imported. */
const COLLECTION: readonly TourStep[] = [
  {
    target: "collection.import",
    prompt: "tap",
    text: "Got cards? TAP here to IMPORT your COLLECTION from ManaBox, Moxfield, Archidekt or TCGplayer.",
  },
];

/**
 * Assemble, approved by the owner 2026-12-01: a centred opening, then the filters, Hide found, and a tap on the first
 * card last (it marks the card found). The filters step reworded, short, for the Colors and Cost wheels (owner, 2026-12-08); on
 * phones the filters sit behind the floating button, so the step lights that instead, naming Hide found too (its own
 * step finds nothing to light there and is skipped).
 */
const ASSEMBLE: readonly TourStep[] = [
  {
    target: "assemble.page",
    prompt: "read",
    centred: true,
    text: "Time to ASSEMBLE this DECK! Grab your cards and get ready to use this interactive checklist to sift through your COLLECTION!",
  },
  {
    target: "assemble.pips",
    prompt: "read",
    text: "TAP COLORS or COST to filter.",
    otherwise: [{ target: "assemble.filters", text: "TAP for FILTERS and HIDE FOUND." }],
  },
  {
    target: "assemble.hide-found",
    prompt: "read",
    text: "HIDE FOUND tucks away every card you've marked, so you only see what's left to find.",
  },
  { target: "assemble.card", prompt: "tap", text: "Got this one? TAP it and it fades out. TAP it again to bring it back." },
];

export const TOURS: Record<TourId, readonly TourStep[]> = {
  "build-start": BUILD_START,
  "deck-start": DECK_START,
  "build-result": BUILD_RESULT,
  journey: JOURNEY,
  add: ADD,
  cut: CUT,
  review: REVIEW,
  fix: FIX,
  swap: SWAP,
  "save-deck": SAVE_DECK,
  "deck-stats": DECK_STATS,
  finish: FINISH,
  collection: COLLECTION,
  assemble: ASSEMBLE,
};

/** Each tour's chapter name, quiet in its bubble beside the step count. */
const TOUR_TITLES: Record<TourId, string> = {
  "build-start": "Build a Deck",
  "deck-start": "Upgrade a Deck",
  "build-result": "Your New Deck",
  journey: "Deck Journey",
  add: "Add",
  cut: "Cut",
  review: "Review",
  // The `fix` tour runs on a correction: "Trade" is the word its buttons and lines use.
  fix: "Trade",
  swap: "Swap",
  "save-deck": "Save Deck",
  "deck-stats": "Deck Stats",
  finish: "Finish",
  collection: "Collection",
  assemble: "Assemble",
};

/** A tour's chapter name; none for an id without one. */
export const tourTitle = (id: TourId): string => TOUR_TITLES[id] ?? "";

/** A tour's steps; none for an id without a tour. */
export const tourSteps = (id: TourId): readonly TourStep[] => TOURS[id] ?? [];

/** Every element a step can light, its own first. */
export const stepTargets = (step: TourStep): readonly TourTarget[] => [step, ...(step.otherwise ?? [])];
