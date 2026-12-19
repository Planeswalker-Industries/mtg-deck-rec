import type { ComponentPropsWithoutRef, ElementType } from "react";
import { cn } from "cn";

/**
 * How much paper a sheet leaves around its content. Every sheet on the site is one of these (docs/styleguide.md).
 * - `page`: a section of a page, and a plain page's one sheet.
 * - `wide`: a page's opening sheet and the long sections of the card and commander pages, roomier on desktops.
 * - `feature`: the homepage's sheets, the one place with display spacing.
 * - `compact`: a panel inside a tool's column (the deck tool's round, its review), where width is short at every size.
 * - `note`: one line of text (a source credit, a note under a list).
 * - `bar`: one row of controls (a filter row, a view switch), whose own 44 px targets set its height.
 * - `phoneBar`: a section that shrinks to its one heading row on phones (the build's open slots) and is a `page` sheet
 *   from `sm` up.
 * - `none`: the content lays out its own edges (art across the top, a scroll box inside, a floating layer).
 */
export const SHEET_PADDING = {
  none: "",
  bar: "px-4 py-2 sm:px-6",
  phoneBar: "px-4 py-2 sm:p-6",
  note: "px-4 py-3 sm:px-6",
  compact: "p-4",
  page: "p-4 sm:p-6",
  wide: "p-4 sm:p-6 lg:p-8",
  feature: "px-4 py-8 sm:px-8 md:py-10",
} as const;

export type SheetPadding = keyof typeof SHEET_PADDING;

/** A page's sheets, one under the other, with the wood showing between them. */
export const SHEET_STACK = "flex flex-col gap-4 md:gap-6";

/** Edge to edge on phones: the sheet takes the page column's gutter back, so its copy keeps the screen's width. */
export const SHEET_BLEED = "max-sm:-mx-4";

type SheetProps<T extends ElementType> = {
  as?: T;
  padding?: SheetPadding;
  /** Keep the wood showing beside the sheet on phones; for a sheet that sits inside a narrower column. */
  inset?: boolean;
} & Omit<ComponentPropsWithoutRef<T>, "as">;

/**
 * A square-cornered sheet of cream paper laid on the walnut table (the `sheet` utility, globals.css): every page
 * section is one, with wood between it and the next. Never put a sheet inside another, and never make one the scroll
 * box: a scrolling sheet holds a scroll div. `className` takes layout (flex, grid, gap, width), never padding or a
 * background. The slide-in panel is `Drawer` (`ui/drawer.tsx`).
 */
export function Sheet<T extends ElementType = "section">({ as, padding = "page", inset = false, className, ...rest }: SheetProps<T>) {
  const Component: ElementType = as ?? "section";
  return <Component className={cn("sheet", SHEET_PADDING[padding], !inset && SHEET_BLEED, className)} {...rest} />;
}
