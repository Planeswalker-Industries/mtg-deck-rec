import type { Route } from "next";

/**
 * Values the web app shares across files. A value used in one file stays at the top of that file; scoring weights
 * and anti-abuse thresholds belong in `app_config`, not here (the repo is public).
 */

/**
 * Most rows one collection import may carry. Mirrors `app_config.collections.maxImportRows`, which the database
 * enforces on account imports; the browser checks it first so a too-large export fails before any matching.
 */
export const COLLECTION_MAX_IMPORT_ROWS = 50_000;

/** Longest text the collection paste box takes: about 25,000 lines. Anything larger is a file, not a paste. */
export const MAX_COLLECTION_PASTE_CHARS = 1_000_000;

/** Largest deck file the deck tool reads. A deck export is a few KB; a bigger file is not a decklist. */
export const MAX_DECK_FILE_BYTES = 1024 * 1024;

/**
 * The CSS custom property the deck tool's sticky deck bar sets to its own height, so other sticky surfaces (the
 * deckbuilder's search filters) stop below it rather than under it. Tailwind classes spell it out literally,
 * `top-[var(--deck-bar-height,0px)]`, because class names cannot be built at runtime; keep the two in step.
 */
export const DECK_BAR_HEIGHT_VAR = "--deck-bar-height";

/**
 * The deck tool's two starts, each on its own indexable address (T154): Build opens on a commander picker, and the picked
 * commander gets a built deck on a page of its own; Upgrade opens on the decklist box, and the deck's steps have a page of
 * their own. The links that start a deck from nothing ("Build a deck") use Build. The old `/deck` and `/deck?start=build`
 * redirect to the two (`proxy.ts`).
 */
export const BUILD_DECK_HREF = "/build";
/** The deck being built or built. Without one it goes to the form. */
export const BUILT_DECK_HREF = "/build/deck" as Route;
export const UPGRADE_DECK_HREF = "/upgrade";
/** The round of the deck being tuned, step by step. Without one it goes to the form. */
export const ROUND_HREF = "/upgrade/deck" as Route;
/** One of the player's saved decks, by its code, opened in its round. */
export const ROUND_DECK_PARAM = "deck";
/** The step the round is on, by its name on screen (`stepName`, @mtg/core/journey). */
export const STEP_PARAM = "step";
export const savedRoundHref = (code: string) => `${ROUND_HREF}?${ROUND_DECK_PARAM}=${encodeURIComponent(code)}` as Route;
/** My decks' import: a deck from another site goes to a saved deck without the upgrade steps. */
export const IMPORT_DECK_HREF = "/decks/import";
/** On Build, `commander=<key slug>` opens the picker with that commander (or pair) already picked. */
export const BUILD_COMMANDER_PARAM = "commander";
export const buildCommanderHref = (slug: string) => `${BUILD_DECK_HREF}?${BUILD_COMMANDER_PARAM}=${encodeURIComponent(slug)}` as Route;
/** The search results page: `?q=` holds the search, names or codes, so it can be shared. */
export const SEARCH_HREF = "/search";
/** `for=commander` keeps the results to cards that can lead a deck. */
export const SEARCH_FOR_PARAM = "for";
export const SEARCH_FOR_COMMANDER = "commander";
export const searchHref = (q: string, { sort, forCommander = false }: { sort?: string; forCommander?: boolean } = {}) =>
  `${SEARCH_HREF}?${new URLSearchParams({
    q,
    ...(sort ? { sort } : {}),
    ...(forCommander ? { [SEARCH_FOR_PARAM]: SEARCH_FOR_COMMANDER } : {}),
  }).toString()}` as Route;
/** On Build, `collection=on` applies the player's collection for that visit, even with "Use my collection" left off. */
export const BUILD_COLLECTION_PARAM = "collection";
export const BUILD_COLLECTION_ON = "on";
/** On Build, the Bracket the start form opens at, and `cedh=1` for its cEDH switch: what a way back from the import keeps. */
export const BUILD_BRACKET_PARAM = "bracket";
export const BUILD_CEDH_PARAM = "cedh";
export const BUILD_CEDH_ON = "1";
/** On Build, `amounts=open` opens the form on what may be spent: the built page's Change budget. */
export const BUILD_AMOUNTS_PARAM = "amounts";
export const BUILD_AMOUNTS_OPEN = "open";
/**
 * What a link to the deck tool asks it to do on arrival: `build` the linked commander at once, or start saving the deck
 * the address brings back.
 */
export const START_PARAM = "start";
export const START_BUILD = "build";
export const START_SAVE = "save";
/** A Discover result's Build Now: the commander built at once, from the collection the result was about. */
export const buildFromCollectionHref = (slug: string) =>
  `${buildCommanderHref(slug)}&${BUILD_COLLECTION_PARAM}=${BUILD_COLLECTION_ON}&${START_PARAM}=${START_BUILD}` as Route;
/** Discover: the Commander decks the player's collection is closest to. */
export const DISCOVER_HREF = "/discover";
/** Discover's and Build's real results over a fixed collection, for a visitor who hasn't imported one. */
export const DISCOVER_EXAMPLE_HREF = `${DISCOVER_HREF}/example` as Route;
/** The collection import that comes back to Discover once the cards are in. */
export const DISCOVER_IMPORT_HREF = `/collection/import?next=${encodeURIComponent(DISCOVER_HREF)}` as Route;
/** The build start's Popular commanders tiles: whole rows at three, four and six across. */
export const BUILD_POPULAR_TILES = 12;

/** Days a collection imported without an account stays in this browser. /privacy and the import page print this number. */
export const BROWSER_COLLECTION_DAYS = 7;

/** The homepage's Popular Commanders count visitors over this window: long enough for a quiet week, short enough to follow a new set. */
export const HOME_SHOWCASE_DAYS = 30;
/** Rows per column in Commanders & Decks: six one-tap rows fit beside the Highlight on desktop and in the phone strip's old height. */
export const HOME_SHOWCASE_SIZE = 6;

/**
 * The bracket the start form (T091) and a build aim for until the player picks another: 3, Clash, where most decks at
 * a casual table sit. Not `MID_BAND_BRACKET` (@mtg/core/commander): that is how the corpus bands its counts, a separate
 * fact that is also 3 today; a different default must not regroup the counts, nor new bands move the default.
 */
export const DEFAULT_START_BRACKET = 3;
export const BUILD_DEFAULT_BRACKET = DEFAULT_START_BRACKET;

/**
 * A touch target of at least 44 px on phones, drawn by an invisible pseudo-element centred on the control, so compact
 * controls keep their look and layout. `relative` anchors it; a caller's own position class still wins. Use the
 * `::before` form where the control's `::after` is taken (the line tabs draw their underline with it).
 */
export const PHONE_HIT_AREA =
  "relative max-sm:after:absolute max-sm:after:top-1/2 max-sm:after:left-1/2 max-sm:after:size-full max-sm:after:min-h-11 max-sm:after:min-w-11 max-sm:after:-translate-x-1/2 max-sm:after:-translate-y-1/2 max-sm:after:content-['']";
export const PHONE_HIT_AREA_BEFORE =
  "relative max-sm:before:absolute max-sm:before:top-1/2 max-sm:before:left-1/2 max-sm:before:size-full max-sm:before:min-h-11 max-sm:before:min-w-11 max-sm:before:-translate-x-1/2 max-sm:before:-translate-y-1/2 max-sm:before:content-['']";

/**
 * The keyboard focus mark on everything pressable that isn't a `Button`: a 2px outline in the primary (espresso on
 * paper, brass on the wood), held 2px off the element. Text fields mark focus with their border instead.
 */
export const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
/** The same mark in brass, for a control on a dark ground outside the `wood` scope (card zoom, the phone filters dot). */
export const FOCUS_RING_ON_DARK = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--wood-link)";

/**
 * Every text link on the site: the primary (espresso on paper, brass on the wood) and underlined, so that colour always
 * means "this goes somewhere". The underline firms up on hover; keyboard focus gets the site's outline. Callers add
 * size and weight, never another colour.
 */
export const TEXT_LINK = `text-primary underline decoration-primary/50 underline-offset-2 transition-colors hover:decoration-primary ${FOCUS_RING}`;

/**
 * The heading ladder (docs/styleguide.md). The look follows the heading's role, not its level: a page's title is the
 * h1, a sheet's or a dialog's title the section step, a group inside a sheet the subsection step, and a small label
 * over a list the label step, in the body face.
 */
export const PAGE_TITLE = "font-heading text-2xl leading-tight font-semibold tracking-tight sm:text-3xl";
/** An admin console screen's `h1`: one step under `PAGE_TITLE`, so the screen's own findings lead. */
export const CONSOLE_TITLE = "font-heading text-xl leading-tight font-semibold tracking-tight sm:text-2xl";
export const SECTION_TITLE = "font-heading text-xl leading-tight font-semibold tracking-tight";
export const SUBSECTION_TITLE = "font-heading text-lg leading-tight font-semibold";
export const LABEL_TITLE = "text-sm font-semibold";
/** The built deck's count ("99 matches") on the book's left page, as large as a section's title; plain text below `lg`. */
export const BOOK_COUNT_TITLE = "lg:font-heading lg:text-xl lg:leading-tight lg:font-semibold lg:tracking-tight";
/** The homepage hero's headline, the site's one display heading. */
export const DISPLAY_TITLE = "font-heading text-3xl font-semibold tracking-tight xl:text-4xl";
/** A seal's label in the heading face, for a seal-shaped link that lays out its own label and the line under it. */
export const SEAL_LABEL = "font-heading text-lg font-semibold";
/** The deck score's level word beside its ring, the heading face at the page title's size. */
export const SCORE_WORD = "font-heading text-2xl leading-tight font-semibold";

/**
 * The deck workspace's focal steps (Review, a correction, Swap): from `lg` their headings step up so the screen has a
 * clear order. The verdict (32, then 44 px from `xl`, where its longest words still take one line); a pair's heading and
 * "Deck impact" (24, then 32); the parts inside a sheet (18, then 24). Below `lg` they keep the phone's sizes. Pages
 * outside the workspace use the ladder above.
 */
export const VERDICT_TITLE = "font-heading text-2xl leading-tight font-bold tracking-tight xl:text-3xl";
export const FOCAL_TITLE = "font-heading text-xl leading-tight font-bold tracking-tight lg:text-2xl";
/** The line a book's left page leads with ("You own all 99 cards", "15 of 15 checks passed", "72 cards to buy"): one size, so it keeps to one line there. */
export const BOOK_LEAD_TITLE = "font-heading text-xl leading-tight font-bold tracking-tight";
/** Buy on a book's left page: the page's width, its label's sides close, so a three-figure total keeps to one line. */
export const BOOK_BUY = "lg:items-stretch lg:[&>div>*]:flex-1 lg:[&_a]:flex-1 lg:[&_a]:px-2";
export const REGION_TITLE = "font-heading text-lg leading-tight font-bold lg:text-xl";
/** The deck bar's name: 18 px on a phone, then 24 and 32 as the bar widens, within the bar's two rows. */
export const DECK_NAME_TITLE = "font-heading text-lg leading-tight font-bold lg:text-xl xl:text-2xl";
/** The ink rule under a sheet's main heading. Parts further down are separated by hairlines (`border-seam`). */
export const HEADING_RULE = "border-b border-foreground/45 pb-3";

/** How long a shopping list removal can be undone: the floor a phone user can still catch (owner may tune). */
export const SHOPPING_UNDO_MS = 5000;
/** How long an armed remove button (first tap on a phone) waits for the confirming tap before it disarms. */
export const REMOVE_ARM_MS = 3000;

/** A pointer resting on a tip's trigger this long opens it; passing over a row of them opens none. */
export const TIP_HOVER_DELAY_MS = 200;

/** Seconds to ms, for motion timings given in seconds (motion/react) that a timer has to match. */
export const MS_PER_S = 1000;
/** Icon strokes heavier than lucide's default 2, for icons that carry a status inside a ring: bold, then heavier. */
export const ICON_STROKE_BOLD = 2.5;
export const ICON_STROKE_HEAVY = 3;

/** Sine in and out, the curve Deck stats rings fill on (owner's Godot tween, `TRANS_SINE`, 2026-11-23). */
export const EASE_SINE = [0.37, 0, 0.63, 1] as const;
/** A check's grow as it appears in a closed ring (Deck stats): from this scale, past full size, back. */
export const RING_CHECK_GROW = [0.5, 1.15, 1];

/**
 * A word that opens its own explanation (a switch's "Public"): the text stays ink, an espresso dotted underline says it
 * can be pressed and that it explains rather than goes somewhere. Tapped or clicked, never hover-only: phones have no
 * hover.
 */
export const HINT_TEXT = `underline decoration-primary decoration-dotted decoration-2 underline-offset-4 transition-colors hover:text-primary ${FOCUS_RING}`;

/**
 * A value that opens a short tip (`Tip`): a price's date, a count's meaning. Ink with an ink dotted underline, apart from
 * `HINT_TEXT`'s espresso one, because the value is read first and pressed second.
 */
export const TIP_TEXT = "underline decoration-foreground/60 decoration-dotted decoration-2 underline-offset-4";

/**
 * An icon action (Undo, Start over, Copy, Export, Sort): a ghost button with its icon over its word, so the name shows
 * without a hover or a tap that would also act (T102; every icon action, owner 2026-12-10). One touch target tall. For
 * `<Button variant="ghost">`.
 */
export const LABELLED_ICON = "h-11 min-w-11 flex-col gap-0.5 px-2 text-xs leading-none";

/**
 * A seal with its quiet partner, or two quiet ones, in a row of actions. `gap-3`: the seal's lip takes 3 px of it.
 * `ACTION_STACK` when a label is long or a Buy is among them: full width one under another on a phone, side by side from
 * sm. `ACTION_PAIR` for two short labels (Continue, Save deck): equal halves at every width, stacking only at very large
 * text, so it needs an `@container` around it.
 */
export const ACTION_STACK = "flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start";
export const ACTION_PAIR = "grid grid-cols-2 gap-3 @max-[16rem]:grid-cols-1";

/** The shape both seals share: the heading face, a 44 px target. */
const SEAL_SHAPE = `group inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 py-2 ${SEAL_LABEL} transition-colors ${FOCUS_RING}`;

/**
 * The wax seal (the `seal` utility): a page's one main action, as on the homepage. Solid espresso with a brass rim.
 * Callers add width and an icon if they want one.
 */
export const SEAL_BUTTON = `seal ${SEAL_SHAPE}`;

/** The seal's quiet partner (`seal-outline`): a ghost, espresso in a thick brass edge, beside a seal. */
export const SEAL_OUTLINE_BUTTON = `seal-outline ${SEAL_SHAPE}`;

/**
 * A link that credits an artist: muted, not espresso, so it never competes with the page's priority actions. Still
 * underlined, so it reads as a link.
 */
export const CREDIT_LINK = `text-muted-foreground underline decoration-muted-foreground/50 underline-offset-2 transition-colors hover:text-foreground hover:decoration-foreground ${FOCUS_RING}`;

/**
 * A toggle pill or segment (a filter, a grouping, a tab): espresso text while off, because it can be pressed. On, it
 * keeps the same look with a thick espresso edge; the solid primary fill is kept for primary action buttons. The edge
 * is an inset ring, so it costs no layout and works on segments that have no border of their own. Callers add shape
 * and size.
 */
export const TOGGLE_OFF = "text-primary hover:bg-primary/10";
export const TOGGLE_ON = `${TOGGLE_OFF} ring-3 ring-inset ring-primary`;
/** A toggle pill's outline: a thin espresso border while off; on, the full border plus the ring makes the thick edge. */
export const PILL_OFF = `border-primary/45 ${TOGGLE_OFF}`;
export const PILL_ON = `border-primary ${TOGGLE_OFF} ring-2 ring-inset ring-primary`;

/** A Magic card's shape: Scryfall's 488 × 680 image, its corners rounded as on the printed card. */
export const CARD_CORNERS = "rounded-[4.75%/3.4%]";
export const CARD_SHAPE = `aspect-[488/680] ${CARD_CORNERS}`;
/** A pocket grid's columns (`PocketGrid`, `PocketGridLoading`, `PageLoading`): they answer to the container, 3 to 6 across. */
export const GRID_COLUMNS = "grid grid-cols-3 gap-x-2 gap-y-4 @md:grid-cols-4 @xl:grid-cols-5 @3xl:grid-cols-6";
/** A short row of cards to choose from (the build start's popular commanders): twelve end on a full row at every width. */
export const CHOICE_COLUMNS = "grid grid-cols-3 gap-x-2 gap-y-4 @md:grid-cols-4";
/** A card list's columns, one plate a card (the List view of a deck, a collection, a build and Assemble; `PageLoading`). */
export const PLATE_COLUMNS = "grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3";
/** The same on a book's right page, narrower than the window (a built deck's list and a saved one's). */
export const BOOK_PLATE_COLUMNS = "grid gap-1.5 sm:grid-cols-2 2xl:grid-cols-3";

/** A native <select> (the admin's filters): espresso like a toggle, 44 px on phones, compact from sm. */
export const NATIVE_SELECT = `${FOCUS_RING} min-h-11 rounded-lg border border-primary bg-sleeve px-3 text-sm text-primary sm:min-h-9`;

/** The site's name as link previews and the title template show it. */
export const SITE_NAME = "SpellChasm";

/** The owner's Ko-fi page: voluntary, for the servers. A link behind their button image, never a widget, and nothing on the site depends on it. */
export const SUPPORT_URL = "https://ko-fi.com/spellchasm";

/** Identifies the app honestly on every outbound request; defined once in core, which the worker reads too. */
export { USER_AGENT } from "@mtg/core";

/** Share preview image size: the 1.91:1 size Open Graph and X large cards render without cropping. */
export const OG_IMAGE_SIZE = { width: 1200, height: 630 } as const;

/** The preview image every page shares unless it sets its own: the homepage hero after its cards fall in (T101). */
export const DEFAULT_OG_IMAGE = {
  url: "/og/hero.jpg",
  ...OG_IMAGE_SIZE,
  alt: `Magic cards falling onto a walnut table: ${SITE_NAME}`,
};

/**
 * How many of the cards a journey swipe would deal next have their images fetched ahead (T104): a browse a card or two
 * ahead finds its face already loaded, and a card's `normal` image is about 93 KB.
 */
export const CARD_IMAGES_AHEAD = 2;

/** Scrolled to its top, a part of the round stops under the sticky deck bar, not behind it (the tours do that to tall ones). */
export const UNDER_DECK_BAR = "scroll-mt-[calc(var(--deck-bar-height,0px)+1rem)]";

/**
 * Whether this browser shows the first-time tours: "0" off, anything else (or nothing) on. The account page's
 * Tutorials switch writes it; e2e and smoke set it to "0" (playwright.config.ts) so no test meets a tour.
 */
export const TOURS_ENABLED_KEY = "spellchasm:tours:enabled";
/** The tours seen in this browser, a JSON array of tour ids. Turning tutorials on empties it. */
export const TOURS_SEEN_KEY = "spellchasm:tours:seen";
/**
 * The tours an account was last known to hold, `{ account, ids }`: what tells a tour the account never had from one the
 * player cleared on another device (`mergeTours`).
 */
export const TOURS_SYNCED_KEY = "spellchasm:tours:synced";
/**
 * Whether this browser animates cards (a dealt card turning over, a card plate painting in or erasing): "0" off,
 * anything else (or nothing) on. The account page's Card animations switch writes it.
 */
export const CARD_ANIMATIONS_KEY = "spellchasm:card-animations:enabled";

/**
 * Tries a recommendation request gets before the visitor sees an error. A cold database (data not yet in memory, often
 * while the worker or the crawl is busy) times out the first read and answers the next (tickets 50 and 59, 2026-11-29).
 */
export const RECS_ATTEMPTS = 3;

/**
 * The header carrying a recommendation request's try number (1 to `RECS_ATTEMPTS`). The route opens an error ticket
 * only when the last try fails; a request without it is treated as a last try, so other callers are always logged.
 */
export const RECS_ATTEMPT_HEADER = "x-recs-attempt";

/** Pauses before the second and third tries: long enough for the first try's reads to finish warming the cache. */
export const RECS_RETRY_DELAYS_MS = [1000, 2000] as const;

/** What a Server Action or route says when a database call fails for no reason the player can act on. */
export const CARD_DB_UNAVAILABLE_MESSAGE = "Couldn't reach the card database. Try again in a moment.";

/** `?built=1` on the Assemble page, back from sign-in: the player asked to mark the deck built before signing in. */
export const ASSEMBLE_BUILT_PARAM = "built";
export const ASSEMBLE_BUILT_VALUE = "1";

/** `?edit=1` on a saved deck's page, back from sign-in: a visitor pressed Edit on someone else's deck (it copies). */
export const DECK_EDIT_PARAM = "edit";
export const DECK_EDIT_VALUE = "1";

/** `?saved=1` on a saved deck's page: a save just landed there, so the page's heading says so. Only its owner sees it. */
export const DECK_SAVED_PARAM = "saved";
export const DECK_SAVED_VALUE = "1";

/** `?built=copy` on a saved deck's page: Assemble's BUILT! just made this copy, so the page says so once. */
export const DECK_BUILT_COPY_PARAM = "built";
export const DECK_BUILT_COPY_VALUE = "copy";

/** The longest site alert: one line a phone can scroll through in a few seconds. Kept in step with admin_set_site_alert. */
export const SITE_ALERT_MAX_CHARS = 120;

/** Adds asked for per card type when picking upgrades: the server's most, since only some of them are candidates. */
export const ADDS_PER_TYPE = 30;

/** Said beside a count of cards to buy: the cart leaves basic lands out (the built page, the saved deck page). */
export const BASIC_LANDS_NOTE = "Basic lands not included.";

/** How long the edge keeps an answer that reads a store's prices: they change at most hourly (the worker's sync). */
export const STORE_PRICES_CACHE_SECONDS = 600;
/** The Cache-Control of such an answer. */
export const STORE_PRICED_CACHE = `public, s-maxage=${STORE_PRICES_CACHE_SECONDS}, stale-while-revalidate=${STORE_PRICES_CACHE_SECONDS}`;
