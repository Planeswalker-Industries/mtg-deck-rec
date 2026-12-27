# SpellChasm: design system

**Theme:** sitting at a walnut kitchen table, sorting a Magic collection with a friend. Cream paper, dark ink, warm
espresso, restrained brass, familiar cards and practical controls. The interface gives the player room to think, makes
the next action clear and lets the card art carry the visual interest. Card first, with a plain-words reason beside
it; never a stat table as the main view.

This file is the one home for how the web app looks and reads. `apps/web/CLAUDE.md` holds the web app's other rules.
Read this file before any UI change, and change it in the same change as a new primitive or a new recurring pattern.

## 1. Ownership

**Use a primitive before writing classes.** Every shape has one owner: a component or a class constant. A call site
adds layout (flex, grid, gap, width, order) and nothing that restyles its primitive. If a primitive can't do what a
screen needs, change the primitive, not the call site.

Links are relative to `docs/`; paths in prose are relative to `apps/web/src/`.

| Source | Owns |
| --- | --- |
| [app/globals.css](../apps/web/src/app/globals.css) | Palette, semantic roles, theme scopes, type scale, textures, elevation, named animations |
| [lib/constants.ts](../apps/web/src/lib/constants.ts) | Shared class recipes: headings, seals, links, pills, toggles, card shape, focus, touch targets |
| [app/fonts/](../apps/web/src/app/fonts/) | Self-hosted fonts |
| [components/ui/](../apps/web/src/components/ui/) | Shared primitives and their variants |
| [components/cards/](../apps/web/src/components/cards/) | Card images, plates, printings and card interactions |
| [components/admin/console/](../apps/web/src/components/admin/console/) | The admin console's own primitives (section 8) |

Those files hold exact values, props, variant classes and behaviour. This file says which piece to use for what, and
what not to do.

## 2. Foundations

### Colour

One light theme: cream paper over walnut. The `wood` scope is the dark chrome; `.paper` restores the paper roles for a
layer inside it. `globals.css` holds every value, with its palette step named in a comment.

| Role | Look and use |
| --- | --- |
| `background`, `--paper` | Warm cream, the sheet |
| `sleeve`, `popover`, `--paper-raised` | Lighter cream: fields and raised layers |
| `muted`, `secondary`, `--paper-recessed` | Recessed paper: quiet fills, loading shapes |
| `foreground`, `muted-foreground` | Ink and soft ink |
| `primary`, `primary-hover`, `ring` | Espresso: actions, links, focus and the selected state, nothing else |
| `brass`, `brass-light` | Decoration on paper (frames, rims, rules); interactive only on the wood (`--wood-link`) |
| `seam`, `border`, `input` | Hairlines; control edges |
| `--wood`, `--wood-bar`, `--wood-ink`, `--wood-muted`, `--wood-link` | Walnut, onyx chrome, cream ink, muted ink, brass links |
| `cut`, `destructive` | Brick red: cuts, errors, over target, Delete and Remove |
| `add`, `success`, `save` | Green: adds, good results, the saved state |
| `replace` | Slate: swaps and substitutes |
| `warning`, `gc` | Amber: warnings, Game Changer marks |
| `cat-*` | The card-type chart palette |
| `--scrim` | Dimming behind a dialog or a drawer (built into both) |

- **Espresso means pressable**, and every priority control shows it at rest, not only on hover: `outline` buttons an
  espresso border and text, `ghost` and icon buttons espresso text, toggles and pills espresso text.
- **Status colours are never espresso**, and each comes with its icon and a label. The exceptions: the OUT and IN words
  over the card rater's two cards are the label alone, and the docked Deck stats bar shows its level's icon alone (its
  sheet names it). A swipe's accept button keeps its job's colour (cut red, add green).
- A tinted status box is `border-<status>/40 bg-<status>/10`, which is what `Alert` draws.
- Mana colours and chart colours keep their game and chart meanings.
- Every text and background pair passes WCAG AA.
- **Never:** a palette hex, a Tailwind palette colour (`red-500`, `black`) or a `[var(--…)]` that has a role class.

**What a change means** has one table, for chips, rows, range bars, rings and Deck impact. `statChanges`
(`@mtg/core/journey`) picks the meaning from each line's own state, never from the rounded numbers on screen.

| Change | Colour and mark |
| --- | --- |
| Moves inside its range; mana value; popularity | Neutral ink, no icon |
| Closer to its range | Green, an arrow the way the count goes |
| Back inside it | Green check |
| Falls below its range | Red, down arrow |
| Rises above its range | Amber, up arrow |
| Already off and moving further; the last board wipe, other mass removal or targeted removal lost | Amber ⚠ |
| Breaks the bracket or legality | Red, circled ! |

- A ring splits "below" in two: amber when short, red when far short. A previewed move inside the range is plain ink.
- Two cards compared (`compareCards`): a difference for the better is green, for the worse amber.
- A casting caution is amber, never red.

### Type

| Role | Use | Element |
| --- | --- | --- |
| The homepage hero | `DISPLAY_TITLE` (Cormorant 3xl, 4xl from xl) | the home page's `h1`, nowhere else |
| A page's title | `PAGE_TITLE` (Cormorant 2xl, 3xl from sm) | `h1`, one per page |
| An admin console screen's title | `CONSOLE_TITLE` (Cormorant xl, 2xl from sm) | `h1` |
| A sheet's, a dialog's or a drawer's title; the count of cards to buy over its Buy, on a built deck as on a saved one | `SECTION_TITLE` (Cormorant xl) | `h2`, `DialogTitle`, `DrawerTitle` (already set) |
| A group inside a sheet | `SUBSECTION_TITLE` (Cormorant lg) | `h3` |
| The line a book's left page leads with ("You own all 99 cards", "15 of 15 checks passed") | `BOOK_LEAD_TITLE` (Cormorant xl, 700, at every width: it keeps to one line there) | `h2` |
| The built deck's count on the book's left page | `BOOK_COUNT_TITLE` (Cormorant xl from lg) | `p` |
| A small label over a list | `LABEL_TITLE` (Alegreya sm bold), muted where secondary | `h3`/`h4` |
| Review's verdict | `VERDICT_TITLE` (Cormorant 700, 2xl, 3xl from xl) | `h2` |
| A compared pair's heading (Swap's job, a correction's problem) and "Deck impact" | `FOCAL_TITLE` (Cormorant xl, 2xl from lg) | `h2` |
| A part of Review's two sheets (To review, Deck fundamentals, Mana curve, Mana sources, hard to cast) | `REGION_TITLE` (Cormorant lg, xl from lg) | `h3` |
| The deck bar's name | `DECK_NAME_TITLE` (Cormorant lg, xl from lg, 2xl from xl) | `h2` |
| A seal's label; the deck score's word | `SEAL_LABEL`; `SCORE_WORD` (Cormorant) | |
| Body copy | Alegreya `text-base`; secondary `text-sm text-muted-foreground` | `p` |
| Captions, credits, fine print | `text-xs text-muted-foreground` | |
| A standalone number (a price, a count, a mana value) | `font-mono` (DM Mono 400), never bold | |
| The buddy's asides | `font-drama` (Newsreader Italic), nothing else | |

- The ladder is `text-xs` to `text-4xl` (12 / 14 / 16 / 18 / 24 / 32 / 44 / 60 px). Cormorant (600 and 700)
  never goes below `text-lg`.
- The look follows the role, not the level: a dialog's `h2` and a page section's `h2` both wear `SECTION_TITLE`.
- Headings are `leading-tight`.
- The deck workspace's focal headings are Cormorant 700 and step up from `lg`, so a screen reads verdict or problem
  first, then its parts, then supporting copy. There, too, names, row labels and action labels (buttons and seals) are
  700 and ink or espresso; soft ink is for what is secondary. A sheet's main heading stands on `HEADING_RULE` (a rule in ink); parts further down are
  separated by hairlines.
- Alegreya has 400 and 700 only: `font-semibold` renders 700.
- **Never:** `font-heading` outside `lib/constants.ts` (lint), arbitrary sizes (lint), `font-medium`, bold DM Mono,
  `leading-none` on a heading (a wrapped title's lines collide).

### Surfaces

| Surface | Look and use |
| --- | --- |
| Table | Continuous dark walnut (`/textures/walnut.webp`), the body |
| Sheet | Square cream paper (`/textures/paper.webp`), an aged rim and a deep, soft shadow on the wood; edge to edge on phones. The paper lies under a 65% wash of itself (`--paper-wash`, `paper-ground` too), so small text reads on an even ground (soft ink is 6:1 over the darkest stain) |
| Hollow | The `well` utility, a shallow recess in the paper: a track, a table's head, the strip over a compared card. Never a box for content |
| Parts inside a sheet | The same paper, separated by space and `border-seam` rules |
| Raised paper | `bg-sleeve` or `bg-popover`, `border-seam`, `shadow-lift`: dialogs, drawers (not a `paper` one), tips, toasts, menus, search results; text fields use the fill |
| Gilded edge | The `gilded` utility, a gold-leaf border on a square window: the expanded Deck stats sheet only |
| A sticky bar inside a sheet | `paper-ground` |
| Dark bar | The `wood` scope: header, footer, the deck bar |
| Board | The admin console's dark panel (section 8), nowhere else |
| Cartography | `chart-ink`: the faint `/textures/chart.svg` under content |
| Art | Framed or cropped imagery (section 4) |

- Nothing sits on the wood but sheets and dark bars (and, in the admin console, boards).
- **No paper on paper.** Inside a sheet, parts are separated by `border-t border-seam pt-4`, never by a raised tile
  (`bg-sleeve`) or a nested sheet. A bordered box inside a sheet (a `details`, a choice list) has no fill.
- **A sheet never scrolls itself**: its paper is a `::before` layer that would scroll away. A scrolling sheet is a
  `padding="none"` sheet holding a scroll `div`.
- An icon, a badge or an ornament does a job for the player; nothing is there only to decorate.
- Resting surfaces have no shadow (a sheet's own shadow on the wood excepted). Two card shadows: `shadow-card-rest`,
  a tight contact line under a soft fall-off, for a large card lying on the paper (the compared pair); `shadow-lift`
  for what is held above the page and for cards in hand.

### Spacing

The scale, in Tailwind steps: **0.5, 1, 1.5, 2, 3, 4, 6, 8, 10** (2 to 40 px). 2.5 belongs to a control's own padding
only. 5 and 7 are off the scale.

| Relationship | Use |
| --- | --- |
| Sheets one under another | `SHEET_STACK` (`ui/sheet.tsx`) |
| Blocks inside a sheet / groups of blocks | `gap-4` / `gap-6` |
| A heading and what it heads | `gap-2`; `gap-3` with controls under the heading |
| A label and its value, a line and its note | `gap-1` |
| An icon beside its text | `gap-1.5` at `text-sm` and below, `gap-2` above |
| Controls in a row / pills and chips | `gap-2` / `gap-1.5` |
| A ruled part inside a sheet | `border-t border-seam pt-4` |
| Drawer bodies | `px-4 py-6`, plus the bottom safe area on the phone tray |

Space siblings with `gap` on a flex or grid parent. Margins are for optical nudges against a control's touch area
(`-my-1`, `-mr-2`) and for prose; `space-y-*` is for prose lists only.

### Shape

| Thing | Radius |
| --- | --- |
| A sheet | none (square) |
| A button, a field, a select, an icon button, a segmented track, a tip, a toast, a bordered box | `rounded-lg` |
| A part inside a control (a segment, a menu item), a small thumbnail | `rounded-md` |
| A window: a dialog, a drawer, a phone tray | square (built in), like a sheet |
| A pill, a chip, a ring, an avatar | `rounded-full` |
| A card image or a card-sized placeholder | `CARD_SHAPE`; `CARD_CORNERS` for the corners alone; never `aspect-[488/680] rounded-[…]` by hand |

## 3. Primitives

### Layout

| Need | Use | Not |
| --- | --- | --- |
| A page section | [`Sheet`](../apps/web/src/components/ui/sheet.tsx), its `padding` named for the job (the steps are listed in the file) | the raw `sheet` class, a bordered `div` |
| A sheet inside a column that keeps the wood beside it | `Sheet` with `inset` | negative margins |
| The page column | the `page-column` utility | a hand-built `max-w-…` wrapper |
| A page's opening screen | [`PageHero`](../apps/web/src/components/ui/page-hero.tsx); `landscapeArt` when its copy is shorter than a square plate, so the art is as tall as the copy; `slimArt` when a phone's form needs the room | art behind body copy, a square that leaves half the sheet blank |
| Framed art beside or above copy | [`ArtPlate`](../apps/web/src/components/ui/art-plate.tsx) | |
| The way back to a list from a page that opens on art (the saved deck's "Decks") | [`ArtBackLink`](../apps/web/src/components/ui/art-back-link.tsx), in `ArtPortraitHeader`'s `corner`: a chevron and a word on an onyx label in the plate's top left, 44 px; the artist's credit then takes the top right on a book's page, where the art's foot fades | a text link in the meta line, a bare icon over art |
| Art across a card or commander page's first sheet | [`ArtHeader`](../apps/web/src/components/ui/art-header.tsx) | |
| A framed plate beside a saved deck's copy | [`ArtPortraitHeader`](../apps/web/src/components/ui/art-portrait-header.tsx) | |
| A page's parents above its title ("Commanders / A") | [`Breadcrumbs`](../apps/web/src/components/ui/breadcrumbs.tsx) (parents only; the title says where you are) | a hand-built row of links |
| Site chrome | [`SiteHeader`](../apps/web/src/components/layout/site-header.tsx), [`SiteFooter`](../apps/web/src/components/layout/site-footer.tsx), [`SiteAlert`](../apps/web/src/components/layout/site-alert.tsx) | a second bar |
| A thing on the left, its contents on the right, from `lg` (the build form and the popular commanders; the built page and the saved deck's: the commander, its status and actions; the decklist) | [`BookSpread`](../apps/web/src/components/ui/book-spread.tsx), an open book: its sheets lose their own paper and lie on the page's, separated by `border-seam` rules. The left page stays in view, and one taller than the window scrolls by itself and stops at its ends (`BookLeft`; owner, 2026-12-27). `CommanderPlate` or `ArtPortraitHeader` opens it with `onPage`. Below `lg` it is the plain stack: each part is one instance that lies in both, never a copy for each. On the right page lists run in `BOOK_PLATE_COLUMNS`, groups are `leaf` sheets (`CollapsibleGroup` with `inBook`), and a bar that sticks is `stuck-watch` over a `stuck-ground` layer, so it shows no band until something scrolls under it; Buy on the left page takes `BOOK_BUY` | two sheets side by side, a page inside another sheet |
| Something only the browser can render (a portal, a window read) | [`useIsClient()`](../apps/web/src/lib/use-is-client.ts) | a `useSyncExternalStore` copy |

In the deck workspace (a round on screen, `DeckWorkspaceMark`) the site alert's News is hidden, and Heads up and
Problem stand still and wrap.

`className` on a `Sheet` never sets padding or a background (lint). With `padding="none"` the content, or a floating
layer such as the tour's bubble or the phone filter panel, sets its own edges.

### Actions and fields

| Need | Use | Not |
| --- | --- | --- |
| A page's main action | `SEAL_BUTTON`, a form's submit included (faded and flat, `disabled:opacity-50 disabled:shadow-none`, until there is something to send); the actions beside it `SEAL_OUTLINE_BUTTON`, same height and shape. The row around them is `ACTION_STACK` or `ACTION_PAIR` | a filled `Button`, a `Button` beside a seal |
| A row of actions: a seal with its quiet partners, or two quiet ones | `ACTION_STACK` (full width one under another on a phone, side by side from `sm`) when a label is long or a Buy is among them: Discover's first screen, Assemble after Buy, the save sheet's missing cards. `ACTION_PAIR` (equal halves at every width, stacking only at very large text; needs an `@container` around it) for two short labels: Continue and Save deck, Tune deck and Save deck. Both space with `gap-3`: the seal's lip takes 3 px of it | a hand-built flex or grid of buttons, a small outline under a full-width seal |
| Any other button | [`Button`](../apps/web/src/components/ui/button.tsx); `buttonVariants({ variant, size })` on a link or a Radix trigger | a `button` with its own classes |
| Buying a cart or a card (every Buy: decks, a card page's [`CardBuy`](../apps/web/src/components/cards/card-buy.tsx), a grid's [`PriceLink`](../apps/web/src/components/cards/price-link.tsx), `compact`) | [`BuyButtons`](../apps/web/src/components/decks/buy-buttons.tsx): with more than one store on, one seal (or solid button) split by a brass seam (where another seal is the page's main action, as on the card page of a possible commander, `outline`), the label on the left and a square chevron on the right; the chevron opens the store list, laid out as the commander picker's list (seamed rows, the store's logo in a 64×44 box, a bold name, the total in `font-mono`, "—" when unknown). Its label is "Buy on <store> · <total>", or "Buy <store> · <total>" when that doesn't fit on one line, and it takes a second line rather than ever being cut off | a second row of store links, a `Select` |
| An icon action with its word under it (Undo, Start over, Copy, Export, Filter) | a ghost `Button` with `LABELLED_ICON` | an icon alone |
| Taking a deck or a collection away | [`ExportMenuItems`](../apps/web/src/components/ui/export-menu.tsx) in a `DropdownMenu`: "Export to" and the sites, then Text and CSV, each row ending in "Copy" or "File". The rows come from the tables in `packages/core/src/parse/export-targets.ts`. A deck has it beside its one-tap Copy ([`DeckExport`](../apps/web/src/components/decks/deck-export.tsx)); a collection has it in the settings wheel | a second list of sites, a Download button |
| Filters over a card list | [`CardFilters`](../apps/web/src/components/cards/card-filters.tsx): colour and mana value as the Colors and Cost wheels ([`FilterWheel`](../apps/web/src/components/cards/filter-wheel.tsx)); on screen the mana value filter is "Cost" | pip rows, a second filter bar |
| A pressable tile (a card, a deck, a row) | a `button` or link with `FOCUS_RING` | a `div` with `onClick` |
| One of a few options side by side (Images/List, swipe/list, the cart's views) | [`SegmentedControl`](../apps/web/src/components/ui/segmented-control.tsx); `fill` where the choice is a form's own question (Build from, Spending, who can see a deck being saved) | `aria-pressed` buttons in a `div` |
| A toggle pill / a toggle segment | `PILL_OFF` / `PILL_ON`; `TOGGLE_OFF` / `TOGGLE_ON` | a fill for the selected state |
| A text link / an artist credit | `TEXT_LINK` / `CREDIT_LINK` | `underline text-primary` by hand |
| Picking some of a list (Upgrades, on Finish and on a deck built from a collection) | a native `input type="checkbox"` (`size-5 accent-(--primary)`) inside a `label` that is the whole choice, a bordered box with no fill. Picked, it takes the espresso edge (a 2 px inset ring). A label that holds another control (a card's magnifier) names its box with `htmlFor` | a `Switch`, a choice that ticks only at its box, a strike-through as the sign |
| A text field, a select, a switch | [`Input`](../apps/web/src/components/ui/input.tsx), [`Textarea`](../apps/web/src/components/ui/textarea.tsx), [`Select`](../apps/web/src/components/ui/select.tsx), [`Switch`](../apps/web/src/components/ui/switch.tsx) | a native control, except the admin's `NATIVE_SELECT` |
| The focus mark on something pressable that isn't a `Button` | `FOCUS_RING`; on a dark ground outside the `wood` scope (the card zoom, the phone filters dot) `FOCUS_RING_ON_DARK` | `focus-visible:outline-2 …` by hand |

- **The round's Save** is one seal at the right of the tab row on every step (`RoundSaveButton`); on an open deck it
  offers Save changes and Save as copy. No step draws a Save of its own, and Finish is a plain tab. A step's own main
  action is a seal too (Review's "Explore swaps", with "Finish deck" outlined).
- **Saving a new deck** is [`SaveDeckSheet`](../apps/web/src/components/decks/save-deck-sheet.tsx), a `paper` drawer
  from the bottom over the page the player is on (the round's Save, the built page's Save deck): the name, filled
  in, `VisibilityChoice`, one Save, and signed out "You will be asked to sign in to save." under it. It never opens an
  editor or leaves the page; closing it changes nothing. The name takes no focus, so a phone's keyboard stays down.
- **The saved deck page is the built deck's book** (owner, 2026-12-26), so a deck looks the same before and after saving.
  Left page: the art, the name, its colors and bracket, Edit and Upgrade; past a seam what is left to do and Buy, or
  Assemble alone with every card owned; past another the switches. Right page: "To buy" with its lines (in
  their types' columns past four cards), then the Decklist under the built deck's own bar. On a phone the same parts are sheets in the same order, the
  lines folded under Buy; on a tablet the count stands beside Buy and Assemble.
- **A save lands on the deck's page**, whose heading says "Saved <name>" beside a check (`?saved=1`, the owner's view
  only), with buying next and Edit and Upgrade after it, on the switches' sheet (`DeckSettingsStrip`'s `lead`).
- **Nothing jumps when the collection check lands.** Whether there is anything to buy decides what stands above the cards,
  so for a signed-in player what follows waits as an outline (`AfterOwnershipCheck`, four seconds at most); a signed-out
  visitor sees the cards at once, the buy sheet's room held (`ShoppingPlace`).
- **The saved deck page's Buy sheet leads with what is left to do:** the count is its heading ("72 cards to buy", the
  prices' date and what it leaves out behind it), then Buy, Assemble outlined, and "Import your collection" for a viewer
  with none. No invitation or slogan over it, and no second way to
  import in the header. With every card owned the sheet goes and Assemble is the seal, over Edit and Upgrade on a phone.
- **Edit and Upgrade are equal halves** at every width, as Tune deck and Save deck are; a visitor's Edit alone takes the row.
  In the book the Changelog sets Out beside In, each half as wide as three of the decklist's cards.
- **A long list in a drawer scrolls between a head and a foot that hold still** (the save sheet's missing cards), so
  the ways on are on screen at any length.
- **A busy label is put back when the page is hidden** ([`useResetWhenHidden`](../apps/web/src/lib/use-reset-when-hidden.ts)).
  Next keeps a left page mounted, so "Saving…" or "Copying…" set just before leaving is still there on Back.
- **A press is felt at once.** The seal stands on a 3 px lip and sinks onto it (2 px, foot still); a `Button` and
  `seal-outline` give 1 px. No easing on the way down or up, no movement with reduced motion, and none on a menu's trigger.
- **Buttons.** Variants: `default` (solid espresso, for primary actions named as such), `outline` (every other text
  button, the Colors/Cost wheel triggers included; `size="lg"` wherever a phone can press it), `ghost` (quiet and icon actions),
  `destructive` (Delete and Remove), `link`. Sizes with 44 px on phones: `lg`, `icon-lg` (the default size is 32 px,
  for rows only a desktop shows; a dialog's and a drawer's footer and close make theirs 44 px on phones by themselves); 44 px everywhere: `icon-xl`
  (the header and the bars). Check for an existing style before adding a kind of button.
- **Selected state**: an espresso edge, never a fill. `TOGGLE_ON` and `PILL_ON` draw an inset ring; `SegmentedControl`
  draws the chosen option on a lighter paper patch with a thick espresso bar along its foot. The journey stepper's
  tabs (Add or Cut, Review, Swap, Finish) are slim: icon and word, from the left from `sm`, the current one on a 3 px
  espresso bar, one that can't be opened yet in soft ink; on phones they share the row in equal parts, without icons, and wrap only at very large text.
- **Touch targets**: 44 px on phones. Use a size that has it, `min-h-11`, or `PHONE_HIT_AREA` where the control must stay
  small to the eye.
- **Focus**: `Button` draws `FOCUS_RING`; everything else pressable adds it. Text fields mark focus with their border.
- **A title inside a button** (`DialogTitle`/`DrawerTitle` with `asChild`): put the classes on the title, not the child,
  so they merge with the default.

### Layers and feedback

| Need | Use | Not |
| --- | --- | --- |
| A panel sliding in over the page | [`Drawer`](../apps/web/src/components/ui/drawer.tsx): `paper` when it carries a step of the page (the deck lookup), `below` for a top drawer under the header (Recent decks) | a fixed `div` |
| A question, a confirmation or a long explanation | [`Dialog`](../apps/web/src/components/ui/dialog.tsx) | a Radix `Dialog` styled by hand |
| Leaving a page with unsaved changes (the round over an open saved deck) | [`LeaveGuard`](../apps/web/src/components/ui/leave-guard.tsx): a `Dialog` (Stay, Leave) for an in-app link, the browser's own question on closing or reloading the tab. Stay has the focus as it opens, Escape and the X mean Stay, and the focus goes back to the link. Back is left alone, so only use it where Back loses nothing | a handler per link, extra history entries |
| A short note on a value or an icon (a price's date, a count's meaning) | [`Tip`](../apps/web/src/components/ui/tip.tsx), with `TIP_TEXT` on the value | a Radix `Popover` styled by hand |
| A control's label that explains the control | [`HintLabel`](../apps/web/src/components/ui/hint-label.tsx) (`HINT_TEXT`: ink, dotted espresso underline) | a `DialogTrigger` with `HINT_TEXT` |
| Help with no label to hang it on | a (?) icon `Button` opening a `Dialog` | hover-only help |
| A message pinned to the foot of the window | [`ToastRegion`, `Toast`](../apps/web/src/components/ui/toast.tsx) | a portal with its own box |
| What became of an export | [`ExportNoticeToast`](../apps/web/src/components/ui/export-menu.tsx): "Copied for Moxfield" (or "Downloaded for"), what to know before importing it there, and an "Open Moxfield" link in a new tab. It goes by itself or by Dismiss | opening the site's tab for the player |
| A status as a focal mark (Review's verdict, Deck impact's bracket line) | the status's outlined icon (`CircleCheck`, `TriangleAlert`, `CircleAlert`) in its colour, larger (`size-8` beside a line, as tall as a headline), beside words that say the same | a filled disc |
| A boxed notice inside a sheet | [`Alert`](../apps/web/src/components/ui/alert.tsx), `warning` or `destructive` | a tinted `p` with an icon |
| The lines of a pasted list that matched no card | [`LineFixList`](../apps/web/src/components/deck/line-fix-list.tsx): each line as typed, up to three close cards as buttons (a thumbnail and the name) and Skip, with Skip all in a head that sticks while the list scrolls. It goes on by itself once every line is settled | an error telling the player to edit the text |
| A link the deck or collection box can't import, or help exporting from a site | [`ImportGuide`](../apps/web/src/components/collection/import-guide.tsx) around the box: "Where is it from?" beside the label, then up to three steps in a plain `Alert` under the box (the sites and steps are in `lib/import-guides.ts`). A paste takes the link's place | a red error, a list of sites in a sentence |
| A collection imported inside another form (the build start's "Cards I own") | [`CollectionImportInPlace`](../apps/web/src/components/collection/collection-import.tsx): the import page's own paste, link and file, a compact `FileDrop` beside "Add my cards" | a dialog, a trip to the import page, a second collection box |
| A decklist from anywhere (text, a link, a file), on Upgrade and on My decks' import | [`DecklistInput`](../apps/web/src/components/deck/decklist-input.tsx) with `useDecklistInput`: `ImportGuide` around the box, then the file under it. What a form asks in between goes in as children | a second decklist box |
| Public or Private for a deck that isn't saved yet | [`VisibilityChoice`](../apps/web/src/components/decks/deck-visibility.tsx); a saved deck's page has the `DeckVisibility` switch, in the same words | a choice that leaves out that a private deck still counts toward play rates |
| Finding a card by name or code | The header's [`SiteSearch`](../apps/web/src/components/search/site-search.tsx) and the results page [`/search`](../apps/web/src/components/search/search-results.tsx). Enter does `enterTarget`'s rule, and the highlighted row is always what Enter will do | a second search box in the header, a row highlighted that Enter ignores |
| Picking a commander by name or code | [`CommanderPicker`](../apps/web/src/components/rater/commander-picker.tsx) (Build, the card rater, the Commanders page); in a book's left page a long name takes a second line, never an ellipsis | a second commander box |
| What a search left out, and why | [`SearchNotes`](../apps/web/src/components/search/search-codes.tsx) | a dropped word in silence, red text |
| Telling players the search codes | [`SearchCodesButton`, `SearchCodesDialog`](../apps/web/src/components/search/search-codes.tsx): a (?) in every search box that takes codes, examples as rows in an empty box, and "Search codes" where a search finds nothing. A code and its name are a row to tap, the name on the left and the code on the right; on `/search` the rows run in columns | a grey line naming codes, a placeholder full of them |
| A one-line error under a control | [`ErrorText`](../apps/web/src/components/ui/error-text.tsx) | red text without an icon |
| A page loading | [`PageLoading`](../apps/web/src/components/ui/page-loading.tsx): a faint outline (`grid`, `art`, `book` or `form`; `inSheet` inside a sheet that holds the heading; `view` so its cards follow the page's Images or List choice) under the loading shuffle, held a quarter second so a quick load shows only the outline | "Loading…" text, a spinner |
| A short row that answers a wait (Discover's signature cards) | `DealtCard` with `turnAfterMs`: face down until the row is on screen, then turned over left to right, 60 ms apart, once. The text and buttons around it are there from the start | a fade or slide on the whole result, a row that deals again |
| A card still loading | the card back (`DealtCard`, `CardBack`), turning over once its image is in (at once with Card animations off). Swap's card going in, while its replacements are looked up, floats (`animate-card-float`) | a shuffle, a grey block |
| A tool thinking (Build, the deck tool's steps) | [`ShuffleDeck`](../apps/web/src/components/deck/shuffle-deck.tsx): the loading shuffle | `PageLoading`, which draws a page's outline |
| Any loading shuffle | `ShuffleDeck`, the one look: the stack centred over a dimmed, blurred window (`bg-background/80 backdrop-blur-sm`), the label as plain muted text under it, nothing over it. It covers the whole window, header included; the page and footer take no taps or swipes (`data-under-shroud`), the header's links still do; focus and the keyboard carry on. Once shown it stays at least half a second (a still copy after the wait ends, which takes no input) | a box or panel behind the label, a shade of its own, a shuffle drawn inside a sheet |
| A loading block inside a loaded page | [`Skeleton`](../apps/web/src/components/ui/skeleton.tsx), shaped like what comes | a grey `div` |
| A job's progress | [`ProgressBar`](../apps/web/src/components/ui/progress-bar.tsx): an ink fill, or a sweep when the length is unknown. On Swap it is the rule under the pair's heading (`SwapProgress`): the cards kept or swapped, out of those to look at | a coloured bar |
| A guided first visit | [`TourProvider`](../apps/web/src/components/tour/tour-provider.tsx) | a one-off overlay |
| A tour on request | [`TourHelp`](../apps/web/src/components/tour/tour-help.tsx), a (?) that runs it, seen or not | |

**A deck's state is words with an icon**, drawn by [`DeckState`](../apps/web/src/components/decks/deck-state.tsx):
"Built" or "Ready to assemble" in green with a check, "Missing 11 cards" in amber with a dashed circle (the homepage's put
the total at the store Buy opens on under it, with its date), "Not saved" with a ⚠. In a list it is small and wholly in
its colour; `lead`, the line under a deck's own plate, is body size in ink with the icon coloured. The mark for unsaved
changes is that ⚠ everywhere (`UNSAVED_ICON`: the deck bar's status, the leave dialog); a failed save is a red circled !.
Without a collection nothing is claimed. Counts and totals come from the deck page's own shopping list
(`SavedDeckOwnershipProvider`, `useShoppingCart`), never a second count.

**The homepage is one page for everyone, with one section that knows the player** (owner, 2026-12-26). For a signed-in
player with a deck, "Pick up where you left off" takes How it works' place as the second sheet
([`PickUp`](../apps/web/src/components/home/pick-up.tsx)); the hero, Commanders & Decks and the closing are the same for
all, and a signed-out visitor sees How it works, an unsaved deck or not. It is one sheet under one `SECTION_TITLE`, with
no page heading and no ways to start a deck: the hero has both. The unsaved deck leads with its plate, state, Continue
and Save deck; the recent decks stand beside it from `lg` past a vertical seam, as Commanders & Decks' columns do, three
across from `md` and as rows on a phone. A deck's words go under its stack where a column is too narrow for both, very
large text included. Room is held for what is still loading (`PickUpPlaces`, whose layouts both draw), so nothing moves
under a thumb. The feature "Discover Decks" goes by that name everywhere the site says it.

When a form's job is done, its page's heading says so ("Imported your collection", a check landing beside it), the way on
is the seal and takes focus, and the news scrolls into view if it is off screen. The form folds behind one outlined
button ("Add another export"); what didn't match, and any choice still open, stay on screen.

Explanations open on tap, click and keyboard; hover is a desktop convenience, never the only way in. An empty state says
what the result means and offers the next action when there is one.

### Icons

lucide only, `aria-hidden` beside their text; an icon-only control has an accessible name. `size-4` by default (a
`Button` sizes its own), `size-3.5` in `text-xs` and `text-sm` rows, `size-5` for a standalone status icon or an
`icon-xl` button. Status icons inside rings use `ICON_STROKE_BOLD` / `ICON_STROKE_HEAVY`. Mana symbols and other game
glyphs use their own components.

### Layers

The stack for anything fixed or sticky. Inside a component's own stacking context, `z-10` and `z-20` order its parts.
Values off this table, `z-[…]` and `z-(…)` are not allowed (lint).

| `z-` | What |
| --- | --- |
| 10 | a sticky row inside a sheet |
| 20 | a sticky bar (filters, Next) |
| 30 | the deck bar |
| 40 | the docked Deck stats footer; the floating filter button and its panel |
| 50 | dialogs, drawers, tips, toasts, menus |
| 60 | above an open overlay: the tour, a card's press preview, the paste-limit note |
| 70 | the card zoom, which opens from any layer; the loading shuffle, in <body> after anything open, so nothing shows over it |

### Motion

| Duration | For |
| --- | --- |
| `duration-100` | an overlay's or a menu's fade |
| `duration-180 ease-table` | colour and lift (the `Button`'s) |
| `duration-200` | a slide (a drawer, a tray) and content fading in place |
| `duration-500` | a value moving (a progress bar's width, a ring's stroke) |

Anything longer is a named animation in `globals.css`. `prefers-reduced-motion` stops all of them there; motion code
still checks `useReducedMotion()` for what it moves itself.

## 4. Cards and the deck workspace

A card is known by its image and its name. Every card shown shows its image; the art is the visual focus and everything
around it uses the shared language.

| Component | Look and use |
| --- | --- |
| [`CardImage`](../apps/web/src/components/cards/card-image.tsx) | A printing's image at its printed aspect ratio, with the resolution picked for its width |
| [`CardPlate`](../apps/web/src/components/cards/card-plate.tsx) | A horizontal art plate with the card's name; painted in with an ink brush (below) |
| [`CommanderPlate`](../apps/web/src/components/cards/commander-plate.tsx) | A commander known by art and name, with controls over the art where a screen needs them. A word too long for the plate breaks |
| [`TitledPlate`](../apps/web/src/components/cards/titled-plate.tsx) | A plate with only the name and colors on it, the art bright: Discover's matches and examples, Home's unsaved deck. Never write that block by hand |
| [`StatRing`](../apps/web/src/components/deck/deck-stats/stat-ring.tsx), [`ScoreRing`](../apps/web/src/components/deck/deck-stats/score-ring.tsx) | A stat's ring (red far short, amber short, green in range with a darker second lap, amber over, each with its count and icon); the score ring, a segment per stat in the level's colour around the level's icon, beside its count |
| [`DeckStatsFooter`](../apps/web/src/components/deck/deck-stats/deck-stats-footer.tsx) | The docked bar on phones and tablets, and the full stats sheet. Not docked over Review's overview; on Swap and a correction, while a pair is on screen, the bar is Deck impact's one line |
| [`RangeBar`](../apps/web/src/components/deck/review/range-bar.tsx) | Review's count against its target range: a hollow track, the range laid in it as a solid sage band, the deck's marker standing proud: a brass diamond in an ink edge when in range (the edge carries its contrast), the status's own colour when off or ignored. `caption` off where the words beside it give the range |
| [`PairView`, `Comparison`](../apps/web/src/components/deck/swap/pair-view.tsx) | A compared pair, on Swap and on a correction: "In your deck" and "Suggested" on a hollow strip over large cards, each name with its cost and price (on one line where they fit, on two on phones), the "What changes" box, and the two buttons after it |
| [`SwapPair`](../apps/web/src/components/cards/swap-pair.tsx) | One swap among several, on Upgrades and the new-card check: the two cards side by side at every width, the swap mark between them (in a tile as wide as a page the cards meet in the middle and each one's words stand on its outer side), then each one's name and "170 of 232 decks" with the count leading. Whose decks they are is said once over the list, unless the page is that deck (the built page). Its magnifier sits on the art, so the printed names stay readable (`ZoomableCard` with `overArt`). Inside a picked choice the card out dims and settles, the card in lifts and the mark turns over |
| [`DeckImpact`, `DeckImpactLine`](../apps/web/src/components/deck/swap/deck-impact.tsx) | The preview of the deck with the suggested card in (Swap, a correction): the panel, and its one line for the docked bar |

- **Card images** are hotlinked from Scryfall `unoptimized`. Pick a `variant` at least twice the rendered width: `small`
  only for thumbnails up to 73 px, `normal` for every grid, `large` above 244 px.
- **The compared pair is the focal point** of Swap and a correction. From `lg` it is one centred composition, the cards
  close with a large brass exchange mark between them. From `sm` each card is as large as the window's height allows with
  "What changes" and the buttons under it on screen (`PAIR_VARS`: 10 to 14rem wide below `lg`, 10
  to 20rem from it; about 195 px at 1280×900, 160 at 1280×720). Its image is `large` from `lg` (`usePairVariant`). Its
  sentences, the most useful words on the screen, are `text-base` in ink from `lg`. The card rater's pair is unchanged.
- **No swap is pressed before what it changes has been seen.** The pair's buttons stick nowhere: at every width they
  follow the "What changes" box, and a screen too short or text too large for it all scrolls (Swap's
  list view too, where the Next bar waits below the pair while one is dealt). On phones the pair closes up so both
  buttons are on screen at 390×844 and 360×780: smaller cards on a short phone (`short-phone`), tighter spacing on a
  correction with much to read (`long-correction`).
- **At very large text the pair stacks.** In a container under 16rem, which a phone's sheet is only at about 200% text,
  one card goes above the other and one button above the other, so no word breaks letter by letter.
- **The deck bar's art** is a thin slice behind the name: centred on 18% of the art's height (`BAR_ART_POSITION`, where
  faces sit across differently framed commanders; no per-card list) and three fifths of the bar wide from `lg`, which
  shows more of the picture's height. It is at full brightness, unlike a header's, and fades out only under the name and
  the pips (24 px, 32 from `lg`). The collection count and the saved deck's status icon lie on the art on their own onyx labels, as an art credit does.
- **Never cover the lower part of a card**: the artist and copyright line stays visible.
- **Art never sits behind body copy at full strength**: use the art primitives (Layout, above).
- **Never stretch art.** A Scryfall art crop is about 626 px wide, so a framed plate is never wider than 24rem. Only
  `ArtHeader`, laid thin and faded, runs art across a whole sheet.
- Light text over art: `text-(--wood-ink) shade-on-art` on `bg-(--wood-bar)`; a red or green chip there gets `paper`.
- Artist credits are muted (`CREDIT_LINK` on paper, [`ArtCredit`](../apps/web/src/components/ui/art-credit.tsx) over
  art, on its own onyx label so it passes AA over a bright sky), never espresso, in the bottom right corner of the art
  they credit.
- Recommendations wear their job's colour: Cut red, Add green, Replace slate.
- Progress bars are ink. A stat takes a colour only as section 2's change table says.
- **Range bar.** The axis starts at 0. The shaded part is exactly the pass band (`ringRange`: within 20% of the target or
  1 card), drawn as a solid band of the passing check's green and captioned "Target range 8–12"; a tick marks the target (the average) and a diamond the deck. A minimum (colour
  sources) has a mark at the minimum, no band, and reads "need 19". Under To review and on a correction, a
  short minimum doesn't name its need: "6 short" beside its count says it (owner, 2026-12-26). The diamond is brass in an ink edge in range, red
  below, amber above and muted when the line is ignored. The drawing is hidden from screen readers: the count, the caption and the status
  words beside the line's name say the same.
- **Deck impact** reads as a preview, never as done: "Now" beside "If you swap", and it changes nothing. It is one
  table: a hollow head row, an arrow from each count now into its count after, and the "If you swap" column tinted with
  the larger figures; a correction's problem row is the lead. A row only for
  what moves. The price difference and the cost to buy are two amounts, and a missing price reads "Price unknown", never
  $0. Ownership shows only with a collection. Mass removal and targeted removal show nothing until the cards' tags are
  loaded, and until then it claims only that "The checks stay the same.", never that the deck's stats do. A deck with no
  targets keeps the coverage rows.
  **Mass removal** is every card with Tagger's sweeper tag. Its kinds come from the card's text (`classifySweeper`):
  "Board wipes", "Selective wipes", "Damage-based sweepers" (with their number: "1 damage", "-4/-4") and "Mass bounce";
  one the text doesn't settle counts in the total alone. A board wipe can take every creature (everyone's, or every
  opponent's); one that leaves some by kind, colour, size or choice is selective. Only a board wipe is ever called one. A kind has a row only when
  its count moves, and one that says what the total says replaces it. "This removes your last …" names the kind where it
  is known, only from 1 to 0, never when a commander is one; when the last board wipe leaves other mass removal behind,
  say what stays ("You'll have only a 1-damage sweeper left.").
  From `lg` it is the side sheet beside the pair (about 68/32), with "View all deck stats"; below that, the docked bar's
  line opens it. That line is never cut off: it wraps to a second line where it must, goes under "Deck impact" at the
  bar's full width where large text leaves under 18rem, and the page reserves whatever height the bar then has. A deck with no targets still has that line while a pair is on screen, with no Deck stats behind it.
  Popularity shows only where the pair carries play data (Swap).
  **On a correction** the problem comes first, as a row (now against with the move) and as the bar's line: "Fixes it" only
  when the whole line, or the whole bracket reading, is in line afterwards, never on one limit alone; else "Closer …" or
  "Still above bracket 3". The bracket limits that move have rows, and one line counts the other areas left to review.
- **Comparison sentences** (`compareSentences`). Up to three under the two cards (`shownSentences`), the rest behind
  the "What changes" heading below `lg`, and a loss is never dropped to make room for a gain. The evidence sets the wording: "You lose …"
  or "You gain …" only when one card is verified to have it and the other verified not to; with the other uncertain, only
  what the named card has ("Blasphemous Act can cost less for each creature on the battlefield."); with neither certain,
  nothing. A missing tag is never proof, a board wipe is only a card the coverage count holds as one (above), and text
  that should be there and isn't (a face the card is named for included) is not text that says nothing. A card Tagger tags
  with a job is never said to lack it, however its text words it.
  The jobs come first (removal, counterspells, draw, land ramp, mana, tutors, tokens, sacrifice outlets, team boosts,
  equipment, a creature's keywords), then how it is cast, then the rest. Small things (a little life, life paid, scry,
  vigilance) are `minor`: they take a line only when there is room, losses included. Five at most in all; type, mana
  value and body only when there is nothing else to say.
- **Their wording** is how one player would tell another: one sentence per property, the suggested card as the subject
  ("It" or "This one" where a long name would push past about 70 characters), never "X, where Y does Z". Card types are
  said as what each card removes ("Shatter removes artifacts. Murder removes creatures."), never as what one can't: types
  overlap.
- **"What changes"** is a box in a thin brass line, broken by its heading, one column wide: the sentences as
  plain bullets, then "Why it's suggested" on a strip of the `well` hollow that fades out to the right. Up to three sentences show; below `lg` the box's heading opens the rest, and from `lg` they are left out, so Keep and Swap stay on a laptop's screen.
- **"Why it's suggested"** holds the shared jobs the heading doesn't already name, in plain words
  ("removes creatures", not Tagger's "removal creature"; `sharedJobWords`), and why the deck's card is up for a swap.
- **Card plates are painted in** with an ink brush as they come into view (`usePlateInk`): the outline in calligraphy
  strokes, then the name, the art's own contours and the actions inked inside, then the paper over the plate wipes off
  to the right under a wash of the card's pigments (`--pigment-*`), its colours drying from muted to full, until the
  plate is exactly as it renders. Every plate in view paints at once, each column as the brush reaches it, left to
  right. Plates in the server's HTML are already on screen and stay put; anything a visitor's action brings (a build,
  the List toggle, a card added) is painted. The plate itself never moves: the ink, the paper and the wash are drawn on
  a canvas over it by a worker (`ink-canvas`, `ink-render.worker.ts`; the main thread where there is none), so a busy
  page never holds the brush still. Its two clocks (strokes, colour) live in `usePlateInk`, which sets the plate's fades
  and the canvas from them and is what a filter turns round. Don't animate a plate's ink with CSS. Screenshot recipes
  run with reduced motion, so full-page shots show every plate.
- **The Card animations switch** (account page, this device only, `lib/card-animations.ts`) turns off exactly two
  things: a dealt card turning over and a plate painting in or erasing. Off, both take their reduced-motion path (the
  face at once, a plate whole or gone at once), read when the card or plate decides, never from a render. Reduced motion
  still wins with the switch on; slides, folds, foils and the homepage's falling cards ignore it.
- **A filtered or sorted plate list** (`PlateScope`, `usePlatePresence`, `plate-motion`) never jumps. A plate a filter
  hides erases where it stands, right-hand columns first: its colour drains back into the ink and the strokes wipe four
  times as fast as they were drawn. The list keeps its shape until the last one is done (or 1.5 s, whichever comes
  first), then the plates that stay slide to their new places, the lists and their sheets ease to their new heights, an
  emptied group's sheet folds away and a returning one opens. A plate shown again before it is gone paints back in from
  where its erase got to; a change during a slide holds it and carries on from there. Wrap a new filtered list of
  plates in `PlateScope` (`active` false while it shows images), its groups' sheets in `data-plate-panel`, and tell
  `usePlatePresence` which groups are on the page (`mounted`: not a closed group's). Plates are memoised: give a long
  list stable callbacks (`useKeyedCallback`) and filter it from deferred values (`useDeferredValue`), so a change
  re-renders only the plates it touches and never stalls the page.
- **Tokens and emblems** ([`CollectionTokens`](../apps/web/src/components/collection/collection-tokens.tsx)) are a
  collection's last group: a tile per printing with that printing's own front, as images in the List view too. Under the
  name go the copies, set and number ("TFRA #15") and any foil label; never a price, an owned mark or a card page. Enlarged,
  a two-faced token has Show back, as a card does. One muted line says the totals and decks leave them out. The search
  box reads their name and type; any other filter hides the group. While editing, a tile has only Remove, with Undo.
- **Foils in the collection.** `FoilCard` reflects the owned printing's finish even when its price is unknown. Pair
  the reflection with a visible Foil or Etched label (`FinishInk`, "Also foil" included): a sparkle, then the word in
  the finish's own ink (the sheen's hues darkened, or bronze to dark gold, every stop AA on paper and sleeve), which
  the card's light crosses once as the card sweeps and at no other time. Leave the artist line clear. A foil shines as
  a rainbow; an etched card is matte brushed metal instead (fine hairlines in pale gold, bronze and steel under one
  broad, soft band of light that slides as the card tilts), never a rainbow or a mirror shine. The finish shows once
  the card's face does, never over its back or while it turns over. Grid cards stay still, but a streak of light
  (white on a foil, pale gold on an etched card) sits on their reflection, and on a foil list row's art, at a place
  set by where the card is on the screen: a soft highlight at rest that brightens while the page scrolls and crosses
  the card as it travels up the screen, never popping in. A foil that first comes into view while the page is at rest
  sweeps once with the same streak, and choosing Foil or Etched in the Finish filter sweeps the ones in view again:
  one diagonal wave across the screen, never a flash per card. Only the enlarged card and the list preview track the
  pointer: as they tilt, the edges turned toward the light catch a thin rim of it (none on a card lying flat or face
  down) and the card's shadow slides the other way and softens (deeper and wider on the zoom's dark layer; on paper it
  stands in for `shadow-lift`). An enlarged card the player opened catches the light once as each face lands (opened,
  another printing, turned over); one a resting mouse opened, and the preview, never do. In the enlarged view a quick
  swipe changes printings, while holding and sliding anywhere tilts the card; a hold that stays still is a tap. On a
  phone or tablet (no hover) an opened foil also tilts with the device, from however it was held when the card opened;
  a held finger wins. In a browser that asks first, only a "Tilt with your phone" button under the card asks, never
  the opening tap, and the answer holds until the page reloads. A mouse or touchpad never hands the tilt to a sensor.
  Reduced motion keeps the finish visible and the card still, with no glint, sweep, flash, rim or phone tilt.

## 5. The journey, swipes and tours

- **Nothing stands between a new visitor and the form** (owner, 2026-12-26): no dialog and no tour before a first deck.
  A choice a player needs is a control in the form (Build from: Any card or Cards I own; Spending, with "Only my cards"
  first), and the import opens inside it, keeping the commander and Bracket. A way through another page comes back to
  them and is named for what it does ("Build Krenko from my cards").

- **The build form keeps one right edge**: choices, fields, Bracket and the seal all take the form's width (on a phone the
  Bracket select keeps its own).
- **A picked commander stands in the build form**, where the search box was, with its type and Change, on an art plate
  no taller than a phone's art banner
  ([`SelectedCommander`](../apps/web/src/components/deck/selected-commander.tsx)); the land art and "Build a deck" over
  the form stay as they are (owner, 2026-12-27).
- **Its popular commanders are large** (`CHOICE_COLUMNS`): four across from a tablet up, three on a phone, so the twelve end
  on a full row at every width and fill the book's right page. A deck's own cards stay six across (`GRID_COLUMNS`).
- **The built page gives the reason before the price** (owner, 2026-12-26). Without a collection that is
  [`BuiltProof`](../apps/web/src/components/deck/build/built-proof.tsx): "15 of 15 checks passed" with the verdict's
  status icon (whose decks the targets come from behind it), the four counts, and "See the checks", which opens each target range
  in place; it is Deck stats' own report, its room is held while the deck is analyzed, and a commander with too few
  decks has none. From a collection it is what the player owns ([`OwnedLead`](../apps/web/src/components/deck/build/owned-lead.tsx)):
  "You own all 99 cards", "$0 to buy", or what is left to buy at the player's store's prices; no price on owned cards. Under the
  bracket asked, every build says why and offers Fix Now (the Sub Bracket alert); with upgrades picked, one line says where
  the deck stands, since a fix would build it again without them. On a tablet the reason and the ways on
  stand side by side. Tune deck and Save deck are a pair at every width, so all of the left page's actions are on screen
  at 1440×900. The page's (?) closes the commander's own row of controls. Then **Tune deck** and **Save deck**. Buy
  is the seal when there is something to buy, else Save deck. What a count of cards to buy leaves out opens
  from it (`BuyCount`), as on a saved deck's page.
- **The built page's Upgrades** are Finish's, with the same picks. With room, its total and credit share the heading's row,
  title left and tools right as the Decklist's are, so no row stands mostly empty; a seam closes both header rows (owner,
  2026-12-26). The tiles fill the page whatever their number, the strongest first and
  largest (`tilePlace`): one is a spread, two are halves, three are thirds, four a spread over thirds, five halves over
  thirds; on a small desktop an odd number opens with a spread. Never a column left blank beside them. They start
  closed and are read at once behind the heading (owner, 2026-12-25): `SummaryMark` in
  [`upgrades.tsx`](../apps/web/src/components/deck/journey/upgrades.tsx) shows a dimmed wheel where the chevron goes, then
  the score ring closing into its check, then the chevron, and only then can they open. Once something is picked,
  [`PickedDock`](../apps/web/src/components/deck/build/picked-dock.tsx) is held at the foot of the window under them:
  what went in, the picks' total against the total chosen, Save deck, and Buy only when the page has none above. In the
  book it is one row between two seams, on paper of its own only while it is stuck (`stuck-watch`).
- **A picked upgrade is never over the budget** (owner, 2026-12-26): Upgrades has its own total. Under a budget, the
  money weighed against Max to spend leaves picks out and names them apart ("Plus $1.88 in upgrades", "+$1.88" in the
  docked bar).
- **Finish is a checkout**: the deck done, with its ways out (Copy, Export); Upgrades, the one thing left to decide,
  closed until asked; the cart with its total and the page's one Buy; then what a pick changes (Deck stats, Changes, the
  decklist). From `xl` the cart is the right column, in view while the rest scrolls. While Upgrades is open the cart
  stands there even when empty, so the first pick lands in it and moves nothing on the page.
- **Finish grades enough, not typical** (`finishedReport`): more than a range is met (lands excepted: a deck can flood),
  and so is any count of a card type. Such a ring closes green with its count in the centre and offers no Fix. The score
  keeps the same total as every step. No upgrade is offered that would lower it.
- **Swap deals only decisions.** A card with no replacement worth it is never dealt, listed or counted, and no lead is a
  card the commander's decks play clearly less than the one going out (`swapDeal`).
- **A swipe browses, a tap decides.** A sideways swipe (or an arrow key) shows the next or previous card and decides
  nothing; the ✓ and ✕, or the step's own buttons, decide.
- **On a phone at 390×844, the swipe view's two buttons stay on screen without scrolling** (✓ and ✕; on Swap "Keep" and
  "Swap cards", on a correction "Skip" and "Swap cards", with both cards and the first comparison sentence). Re-measure
  after adding anything above the swipe card or changing the Deck stats footer.
- **No empty "Next" screens.** A step with nothing left to do moves on by itself while it is the furthest step reached
  (`StepDone`); reopened through the stepper, it says so in one line, with no button. An empty step shows no budget
  warning. A screen that holds a real choice stays.
- **Review always stops on its overview**, passing decks included, and never moves on by itself: the overview is what the
  step is for. Its ways on are "Explore swaps" and "Finish deck"; "Explore swaps" is busy at its own size while the
  pairs are looked up (half a minute at most, then it can be pressed and Swap asks again), and with nothing to swap "Finish deck" takes its place as the seal and the Swap tab is off. From `lg` it is two sheets (about 68/32): the verdict
  shares its row with Undo and Start over, and the two ways on stick to the foot of the window while the side sheet runs
  past it, so both are there without scrolling. Below that, one column with the two in `ReviewActionBar`. A colour that is
  short (or ignored) has a full row under Mana sources; those on target share one row of symbol, count and check.
- **A correction is Swap with a different reason for being there**: the same pair (`PairView`), sentences and Deck
  impact. Its heading says the problem first ("Above bracket 3"), then why a card of the pair is part of it ("Pox Plague
  is mass land denial."), then the numbers. The reason comes from `correctionReason` (`@mtg/core/journey`) and is said
  only where the data proves it: a bracket limit as the bracket code classes the card, a listed combo, the validator's
  reason, or the counts Deck stats makes; with only the power reading over, no card is blamed. A line below its range
  never blames the card going out.
- **A pair's heading** (Swap's shared job, a correction's problem) takes the left of the round's controls row from `lg`,
  with the controls on its right and first in the DOM, to keep the height; a correction's reason and numbers run under
  both. The large cards narrow on a short desktop window, never on phones.
- **Review's fundamentals** (lands, ramp, card advantage, removal, protection) are its largest rows from `lg`: a 32 px
  icon, the name at `text-lg` and the count at `text-2xl`, with nothing on what a land or a job is for: players know. A
  line that is off says how far beside its name ("5 short", "2 over"). Every fundamental's icon stands on the same round
  champagne ground with a brass ring: warmth, never a verdict. From `lg` the mana curve's legend ("Your deck",
  "Average") sits in its heading's row, below that under the columns.
- **Review's "To review"** is in three groups (`issueGroups`): legality and bracket; mana, roles and the curve; card
  types and optional differences, always closed behind a disclosure that counts and names what it holds, even when it
  is all there is. An empty group doesn't show, and one of the first two on its own has no heading. From `lg` a row for
  a counted line (short or over, colour sources included) draws its range bar between the words and Find.
- **Tours** ([`lib/tours.ts`](../apps/web/src/lib/tours.ts), which also sets the capitals for key words):
  - **One shape: what, why, how** (owner, 2026-12-23). Step 1 is always a welcome in the middle of the screen, lighting
    nothing: what this section is and why ("Welcome to ADD! Your DECK is under 100 cards, so let's fill the gaps."). Steps 2
    and 3 light a general area and say how.
  - **Three steps at most on every path** (`MAX_TOUR_STEPS`), fewer where fewer do. `yarn workspace @mtg/web test` fails on a
    longer tour and on one that doesn't open on a welcome.
  - Be succinct: a sentence or two a step. Nothing on plain controls (a select, a label, Save, Copy, Export), and a page that
    explains itself gets no tour.
  - An area is a part of the page the player works in: the whole form, the card with its pips and buttons, the list of what
    to review. Never one small control. One taller than the screen is lit from its top, to its last whole row that leaves the
    bubble room (`litHeight`), so the bubble never covers what it explains.
  - The words must hold in every state the area shows in: a stand-in (`otherwise`) says the same without what isn't there (no
    collection, nothing to buy), and an area only some decks have is `optional`, so nobody waits on a blank screen for it.
  - A tour never starts on a screen where another has just ended.
  - **None opens by itself before a first deck.** The build start's and the built deck's open only from their (?)
    (`TourHelp`); a page a new visitor starts on waits for a deck (`PageTour`'s `afterFirstDeck`, the paste screen's).
  - A tour is seen once its first step shows, by its id, in the browser and on the account (`lib/tour-store.ts`). Rewording or
    cutting a tour never brings it back, so never rename an id, and give one a new id only when players who saw the old tour
    need the new one.

## 6. Copy and numbers

- US spelling on screen ("Color sources"); code and comments may differ.
- **What a part measures is not said under its heading.** Where it is worth knowing, it opens from the heading or the value
  (`Tip` with `TIP_TEXT`): Mana sources, Hard to cast, the curve's status, what being short or over can cost.
- **One line under a control, the rest behind it.** Where several small lines would follow a control (a Buy's disclosure,
  shipping and tax, whose estimates), the one that must be seen stays, with a dotted underline (`Tip`, `TIP_TEXT`), and
  opens the others. What a player needs before acting is never behind it: an error, why nothing is recommended, what Buy
  costs.
- **Small print opens from the words it belongs to** (owner, 2026-12-26: "We don't want to reintroduce redundant micro
  texts"). The prices' date and whose they are open from a total or a count of cards to buy; what that count leaves out
  (`BASIC_LANDS_NOTE`) shares its tip (`BuyCount`); whose decks the targets come from opens from the verdict ("15 of 15
  checks passed"). None of them is a line, on a new page either, whatever an older mockup shows. Prices, limits, warnings,
  errors, "Support the site", artist credits and one visible credit for a source's data stay in sight.
- **No sublines.** A line stays only if a player who has never seen the site would do something differently without it.
  Nothing under a heading, a button or a count says again what it, or the layout, already shows, and it doesn't move into
  a tip either. Bad: "Optional upgrades" over "Cards Gonti decks play that you don't own, with how many play each". Good:
  "Upgrades" over the cards. What /privacy explains (sources, permissions) isn't repeated: where deck data shows, its
  sources are named as links on a line that is already there, never in a sentence (`SourceLinks`: "From 83 decks ·
  Archidekt").
- Keep copy short: a meaningful heading, an action label a player recognises, plain feedback, the credits required.
  - Headings and buttons are a few words: "CUT Lands?", not "Make room with lands?".
  - A warning is a short title with its icon, then one line and the choices: "Insufficient budget".
  - An error states the limit or the problem and the next step: "Character limit (20,000) exceeded. Try again."
  - Reasons sit under a header naming the cause ("Insufficient Collection"), one per line with its mark, 3 or 4 words
    each: "Missing 3 Game Changers".
  - Text a page must carry but few will read (the aggregates disclosure) goes behind a (?) dialog.
  - "Combos" takes a capital C.
- **Comparisons.** "Mana value", not "Cost" (the filter wheel keeps "Cost"), and a lower one is never "cheaper to
  cast". Off a range is "5 short" or "2 over", in whole cards from
  the range's edge (`offWords`, on Review and in Deck stats alike), never "too much". Popularity names the decks it counts ("In 4 of 89
  Gwen Stacy decks", "In 3% of decks that could play it", "Limited data") and is never coloured. A preview says "If you
  swap".
- **Verdicts.** Ignored checks are named apart, never counted as passed. The headline is "Deck balance", then its mark,
  outlined like the rows' icons: OK in a green ring, ⚠ in amber; a legality or bracket problem is named, with a red ! in
  a ring. Never "ready to play": counts
  can't show that a deck works. Targets are named by the app's own label, its deck count opening "Targets
  calculated from 89 Gwen Stacy decks", with "Blended sample" or "Not
  specific to your commander" said when that is so.
- **Prices.** Totals and standalone prices open their as-of date from a dotted underline, a count of cards to buy
  with a Buy under it included. A single card's price beside a suggestion or in a list
  is just "$4.29", with a dotted underline that opens its date. The docked Deck stats bar has no room for the date: it
  goes in its accessible name, and the sheet's Budget line shows it. A store's total in Buy's list carries its price
  list's date in the row's note; TCGplayer's date is the cart's, beside Buy. A card's price is the visitor's store's
  (`PriceTag` with `cardId`), and its tip names the store when it isn't TCGplayer.
- **Every price is the player's store's** (owner, 2026-12-26): shown, summed, sorted by, filtered by or counted against
  a budget; TCGplayer's until they pick one, and for a card the store doesn't list. A collection's value is the one
  exception: each printing at TCGplayer's estimate. What adds up, sorts or judges cards the screen already holds reads
  them through `usePricedCards` (`priceAt` in `@mtg/core/shop`), never `card.price` as it arrived. While a store's
  prices are on their way there is no total and no budget verdict. A budget field and its heading name no store.
- **One total per cart.** A total shown with a Buy is the one Buy shows, at the store Buy opens on, and so are the lines'
  prices (`useListOffer`; `PriceTag` with `store`): never one store's total over another store's Buy. A total on the
  button isn't said again above it (`CartTotal` with `besideBuy`): that line keeps the count and the date, or on
  Finish, whose heading has the count, only what the total leaves out ("2 not in stock"). The money weighed against a
  budget (`budgetTotalUsd`) is every card at its shown price; where the store lacks one it counts the fallback price,
  says "N not in stock", and the Buy beside it names no total (`showTotal={false}`), since a store's cart can't hold
  that card. Only Buy's store list compares stores. No "~" before a price (it reads as a minus in DM Mono). Never
  "cheap" (lint): "lower cost" or "better price".
- A low play rate reads "rarely played with this commander", never as wrong.
- Never show the estimated bracket as "plays like N" (lint): say where the deck stands against the bracket asked.

## 7. Composition and checking

- Mobile first.
- A sticky bar clears the deck bar and the docked footer: `top-[var(--deck-bar-height,0px)]`,
  `bottom-[var(--deck-stats-dock,0px)]`.
- **Under a round, only wood.** Nothing sits between a step's sheet and the docked bar: help and search copy
  (`ToolAbout`) stay on the start screens, and the site footer starts behind the bar (`--page-body-min-height`).
- Check a change to a shared primitive at its call sites: phone and desktop, keyboard focus, its states, reduced motion.

## 8. Admin

**The board and the sheet.** The console is where the wood carries content of its own. What is live or listed sits on a
dark board; paper is only the record in hand: what needs the admin, the open ticket, the account being read, the form
being edited. One sheet a screen, so the eye lands on it. A screen that is all reading (a deck, How Build works) is a sheet.

| Need | Use |
| --- | --- |
| The scope around every screen | `wood console bg-none!` (`Frame`): the bar's roles, status colours light enough for a board, lining figures. `paper` on a sheet inside it takes the paper roles back |
| A dark panel | `Board`; `flush` for a table or a list that runs to its edges. Boards never nest |
| A screen: title, scope beside it, tools at the right | `ConsolePage` (`CONSOLE_TITLE`). Below `lg` the area's screens are tabs under it, and an open `record` hides both |
| A list with its open record | `ListAndSheet` with `RecordSheet`: side by side from `lg`, the record alone below it. The record is in the path |
| A table | `ConsoleTable`: every column the server can sort has a `sort`; the first column holds still. `SortChoice` offers the same sorts on phones and beside a record, `Pager` its pages, `useListAddress` keeps them in the address |
| A state | `StatusIcon`, `Status`; `quiet` for the good ones in a column, so trouble stands out |
| A chart | `Columns`, `Bars`, `RateLine`, `Timeline`: one series, in brass, read out under the pointer or the arrow keys, with its figures as a table |
| A question before something others will feel | `Confirm`; what became of it, `useNotice` (with Undo where it can be taken back) |
| A place in the navigation | `AREAS` (`console/areas.ts`): six areas by what an admin comes to do. The rail, the phone's bar and the jump palette (Ctrl K) all read it |

- **Brass is pressable on a board**, as on the wood; the open row turns to paper. Charts are brass too, and never beside
  a control they could be taken for. A warning is amber, brighter than brass, always with its icon.
- Keys work a list: J and K walk it, E resolves (`useKeys`). Each is also a button, and the jump palette switches them off.
- Filters are `SegmentedControl` for a list's scope and `Choice` (`NATIVE_SELECT`) for the rest.
- A look at a player's private data says that it was recorded (`Recorded`).

## 9. Adding a primitive

1. Put it in `components/ui/` (a component) or `lib/constants.ts` (a class string), with a doc comment saying what it is
   for and when not to use it.
2. Move every copy of the pattern onto it in the same change.
3. Add it to the tables above, with what it replaces in the Not column.
4. If a machine can catch the old pattern, add the ban to `apps/web/eslint.config.mjs` or `scripts/check-rules.mjs`.
