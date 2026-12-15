# Style guide

How Spell Chasm's screens are put together. CLAUDE.md holds the rules behind the look (the paper theme, colours, fonts,
accessibility). This file says which piece to use and how it is spaced. When a screen needs something this file
doesn't cover, add the rule here in the same change.

The first rule: **use a primitive before writing classes.** Every shape below has one owner: a component in
`apps/web/src/components/ui/` or a class constant in `apps/web/src/lib/constants.ts`. A call site adds layout (flex,
grid, gap, width, order) and nothing that restyles the primitive. If a primitive can't do what a screen needs, change
the primitive, not the call site.

## What to use

| Need | Use | Not |
| --- | --- | --- |
| A page section | `Sheet` (`ui/sheet.tsx`) | the raw `sheet` class, a bordered `div` |
| Sheets one under another | `SHEET_STACK` | `flex flex-col gap-5` |
| A panel sliding in over the page | `Drawer` (`ui/drawer.tsx`); `paper` when it carries a step of the page itself (the deck lookup) | a fixed `div` |
| A question or an explanation over the page | `Dialog` (`ui/dialog.tsx`) | a Radix `Dialog` styled by hand |
| A short tip on a value or an icon (a price's date, a count's meaning) | `Tip` (`ui/tip.tsx`) | a Radix `Popover` styled by hand |
| A control's label that explains the control | `HintLabel` (`ui/hint-label.tsx`) | a `DialogTrigger` with `HINT_TEXT` |
| A message pinned to the foot of the window | `ToastRegion` + `Toast` (`ui/toast.tsx`) | a portal with its own box |
| One of a few options side by side | `SegmentedControl` (`ui/segmented-control.tsx`) | `aria-pressed` buttons in a `div` |
| A boxed notice inside a sheet | `Alert` with `warning` or `destructive` | a tinted `p` with an icon |
| A one-line error under a control | `ErrorText` | red text without an icon |
| Any button | `Button`, or `buttonVariants()` on a link or a Radix trigger | a `button` with its own classes |
| A page's main action | `SEAL_BUTTON` (its partner `SEAL_OUTLINE_BUTTON`) | a filled `Button` |
| A toggle pill | `PILL_OFF` / `PILL_ON`; a toggle segment `TOGGLE_OFF` / `TOGGLE_ON` | a fill for the selected state |
| A text link | `TEXT_LINK`; an artist credit `CREDIT_LINK` | `underline text-primary` by hand |
| A heading | `PAGE_TITLE`, `SECTION_TITLE`, `SUBSECTION_TITLE`, `LABEL_TITLE` | `font-heading text-xl …` by hand |
| The focus mark on something pressable that isn't a `Button` | `FOCUS_RING` | `focus-visible:outline-2 …` by hand |
| A card image's frame or a card-sized placeholder | `CARD_SHAPE` (`CARD_CORNERS` for corners alone) | `aspect-[488/680] rounded-[…]` |
| A text field, a select, a switch | `Input`, `Textarea`, `Select`, `Switch` | a native control, except the admin's `NATIVE_SELECT` |
| A page's opening screen | `PageHero`; art across a sheet `ArtHeader`; a framed plate beside copy `ArtPortraitHeader` | art behind body copy |
| A loading block | `Skeleton` | a grey `div` |
| Something only the browser can render (a portal, a window read) | `useIsClient()` (`lib/use-is-client.ts`) | a `useSyncExternalStore` copy |
| A count that answers the player as it changes (a score, "3 of 12") | `RollingNumber` (`ui/rolling-number.tsx`) | a bare number that jumps |
| Cards a decision answers (a swap's pair) | `DecisionStage` (`cards/decision-stage.tsx`), the buttons outside it | an `AnimatePresence` per screen |

## Surfaces

- **The wood** is the body. Nothing sits on it but sheets and the dark bars (`wood` scope: header, footer, the admin
  frame, the deck bar).
- **A sheet** is the only paper surface. `Sheet` renders one, as a `section` unless `as` says otherwise. Its padding is
  one of the named steps below. It runs edge to edge on phones; `inset` keeps the wood beside it, for a sheet inside a
  column that already does (the deck tool's round column).
- **No paper on paper.** Inside a sheet, parts are separated by a `border-seam` rule (`border-t border-seam pt-4`),
  never by a raised tile (`bg-sleeve`) or a nested sheet. A bordered box inside a sheet (a `details`, a choice list)
  has no fill.
- **A sheet never scrolls itself**: its paper is a `::before` layer that would scroll away. A scrolling sheet is a
  `padding="none"` sheet holding a scroll `div`. A sticky bar inside a sheet uses `paper-ground`.
- **Raised paper** (`bg-sleeve` or `bg-popover`, `border-seam`, `shadow-lift`) is only for what is held above the page:
  dialogs, drawers (but a `paper` one), tips, toasts, menus, the search results. Text fields use it too, as their own fill.
- **Shadow**: resting surfaces have none (a sheet's own shadow on the wood excepted). `shadow-lift` is for what is held
  above the page and for cards in hand.

### Sheet padding

| `padding` | Classes | For |
| --- | --- | --- |
| `page` (default) | `p-4 sm:p-6` | a section of a page; a plain page's one sheet |
| `wide` | `p-4 sm:p-6 lg:p-8` | a page's opening sheet, the card and commander pages' sections |
| `feature` | `px-4 py-8 sm:px-8 md:py-10` | the homepage only |
| `compact` | `p-4` | a panel inside a tool's column (the deck tool's round and review) |
| `note` | `px-4 py-3 sm:px-6` | one line of text (a source credit, a note) |
| `bar` | `px-4 py-2 sm:px-6` | one row of controls whose 44 px targets set the height |
| `none` | | the content sets its own edges: art across the top, a scroll box inside, a floating layer |

`className` on a `Sheet` never sets padding or a background. The one exception is `padding="none"`, where the content
or a floating layer (the tour's bubble, the phone filter panel) sets its own.

## Spacing

The scale, in Tailwind steps: **0.5, 1, 1.5, 2, 3, 4, 6, 8, 10** (2, 4, 6, 8, 12, 16, 24, 32, 40 px). 2.5 belongs to a
control's own padding only (buttons, fields). 5 and 7 are off the scale.

- **Between sheets**: `SHEET_STACK` (`gap-4`, `md:gap-6`).
- **Between blocks inside a sheet**: `gap-4`. Groups of blocks (a sheet's halves, the deckbuilder's lists): `gap-6`.
- **A heading and what it heads**: `gap-2` (a section), `gap-3` (a section with controls under its heading).
- **A label and its value, a line and its note**: `gap-1`.
- **An icon beside its text**: `gap-1.5` at `text-sm` and below, `gap-2` above.
- **Controls in a row**: `gap-2`; pills and chips `gap-1.5`.
- **A ruled part inside a sheet**: `border-t border-seam pt-4`.
- **Drawer bodies**: `px-4 py-6`, the bottom safe area added where the drawer is the phone tray.
- Space siblings with `gap` on a flex or grid parent. Margins are for optical nudges against a control's touch area
  (`-my-1`, `-mr-2`) and for prose; `space-y-*` is for prose lists only.

## Type

| Role | Use | Element |
| --- | --- | --- |
| A page's title | `PAGE_TITLE` (Cormorant 2xl, 3xl from sm) | `h1`, one per page |
| A sheet's, a dialog's or a drawer's title | `SECTION_TITLE` (Cormorant xl) | `h2`, `DialogTitle`, `DrawerTitle` (already set) |
| A group inside a sheet | `SUBSECTION_TITLE` (Cormorant lg) | `h3` |
| A small label over a list | `LABEL_TITLE` (Alegreya sm bold), muted where it is secondary | `h3`/`h4` |
| Body copy | Alegreya `text-base`; secondary `text-sm text-muted-foreground` | `p` |
| Captions, credits, fine print | `text-xs text-muted-foreground` | |
| A standalone number (a price, a count) | `font-mono`, never bold | |

- The look follows the role, not the level: a dialog's `h2` and a page section's `h2` both wear `SECTION_TITLE`.
- Headings are `leading-tight`; never `leading-none` (a wrapped title's lines collide).
- The homepage hero is the one display heading (`text-3xl xl:text-4xl`).
- No arbitrary sizes, no `font-medium` (Alegreya has 400 and 700 only), no bold DM Mono.

## Colour

Use the role classes; never a palette hex, a Tailwind palette colour (`red-500`, `black`) or a `[var(--…)]` that has a
role class.

| Role | Class |
| --- | --- |
| Ink, secondary ink | `text-foreground`, `text-muted-foreground` |
| Pressable (actions, links, focus, selected) | `text-primary`, `border-primary`, `ring-primary` |
| Rules and hairlines | `border-seam`; control edges `border-input` |
| Status: error, over target, cut | `text-destructive` / `text-cut` |
| Status: good, add | `text-success` / `text-add` |
| Status: warning | `text-warning` |
| Status: swap | `text-replace` |
| Decoration on paper (frames, rims) | `border-brass`, `text-brass` |
| Dimming behind a dialog or a drawer | `bg-(--scrim)` (built into both) |
| Light text over art | `text-(--wood-ink) text-on-art` on `bg-(--wood-bar)` |

A tinted status box is `border-<status>/40 bg-<status>/10`, which is what `Alert` draws. Every status colour comes with
its icon.

## Shape

| Thing | Radius |
| --- | --- |
| A sheet | none (square) |
| A button, a field, a select, an icon button, a segmented track, a tip, a toast, a bordered box | `rounded-lg` |
| A part inside a control (a segment, a menu item), a small thumbnail | `rounded-md` |
| A dialog | `rounded-xl`; a phone drawer's top `rounded-t-2xl` (built in) |
| A pill, a chip, a ring, an avatar | `rounded-full` |
| A card image | `CARD_SHAPE` / `CARD_CORNERS` |

## Controls

- **Buttons**: `Button` variants `default` (solid espresso, named primary actions only), `outline`, `ghost`,
  `destructive` (Delete, Remove), `link`. Sizes: `default`, `sm`, `xs`, `lg` (44 px on phones), and `icon`, `icon-sm`,
  `icon-xs`, `icon-lg` (44 px on phones), `icon-xl` (44 px everywhere: the header and the bars). A link or a Radix
  trigger that looks like a button takes `buttonVariants({ variant, size })`.
- **Touch targets**: 44 px on phones. Use a size that has it (`lg`, `icon-lg`, `icon-xl`), `min-h-11`, or
  `PHONE_HIT_AREA` where the control must stay small to the eye.
- **Focus**: `Button` draws `FOCUS_RING`; everything else pressable adds it. A control on a dark ground outside the
  `wood` scope (the card zoom, the phone filters dot) uses `FOCUS_RING_ON_DARK`. Text fields mark focus with their border.
- **Selected state**: the thick espresso edge (`TOGGLE_ON`, `PILL_ON`, `SegmentedControl`), never a fill.
- **A title inside a button** (`DialogTitle`/`DrawerTitle` with `asChild`): put the classes on the title, not the child,
  so they merge with the default.
- **Explanations**: a label explains its control through `HintLabel` (a dialog). A value or an icon explains itself
  through `Tip` (opens on tap, click, or a resting mouse). A (?) icon button is for help with no label to hang it on.

## Icons

lucide only, `aria-hidden` beside their text. `size-4` by default (a `Button` sizes its own), `size-3.5` in `text-xs`
and `text-sm` rows, `size-5` for a standalone status icon or an `icon-xl` button. Status icons inside rings use
`ICON_STROKE_BOLD` / `ICON_STROKE_HEAVY`.

## Layers

| `z-` | What |
| --- | --- |
| 10 | a sticky row inside a sheet |
| 20 | a sticky bar (filters, Next) |
| 30 | the deck bar |
| 40 | the docked Deck stats footer |
| 50 | dialogs, drawers, tips, toasts, menus |
| 60 | above an open overlay: card zoom, a card's press preview, the paste-limit note |

## Motion

Transitions run `duration-180 ease-table` (the `Button`'s) for colour and lift, `duration-100` for an overlay's fade,
`duration-200` for a drawer's slide. Anything longer is a named animation in `globals.css`. `prefers-reduced-motion`
stops all of them there; motion code still checks `useReducedMotion()` for what it moves itself.

Motion code (`motion/react`) eases on `EASE_TABLE` (the same curve as `--ease-table`) or `EASE_SINE` (the rings), and
moves cards the way cards move on a table:

- **Browsing** (‹ ›, a swipe, the arrow keys) never decides: the card follows the finger and leans about its foot, and
  the next one slides in from the side it was pushed from (`useBrowseSwipe`'s `bind`, `next`, `previous`), turning
  over as it lands (`DealtCard`).
- **Deciding** moves the cards off the table: taken ones rise into the deck, passed ones slide off to the left, and the
  next ones come in from below or from the right (`DecisionStage`). The buttons never move, so a run of taps lands.
- **What changed** is shown where it changed: chips pop in and the row closes up around the ones that go, a count rolls
  (`RollingNumber`), a score ring nudges when the score moves.
- Leaving is quicker than arriving (about 0.14 s against 0.24 s); nothing a player waits on runs past 0.5 s.

## Admin

The admin area (React Admin on Material UI) follows the same rules. `components/admin/theme.ts` maps the tokens onto
Material UI for React Admin's own lists and forms; everything the admin views draw themselves uses the primitives and
constants above (`SegmentedControl` for filters, `NATIVE_SELECT` for its native selects, the title constants for
headings).

## Adding a primitive

1. Put it in `components/ui/` (a component) or `lib/constants.ts` (a class string), with a doc comment saying what it is
   for and when not to use it.
2. Move every copy of the pattern onto it in the same change.
3. Add it to the table at the top of this file.
