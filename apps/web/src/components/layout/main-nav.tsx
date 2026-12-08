"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Fragment, Suspense, type ReactNode } from "react";
import { Menu, X } from "lucide-react";
import { cn } from "cn";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { BUILD_DECK_HREF, DECK_START_PARAM, TEXT_LINK } from "@/lib/constants";

/** The menu's sections, in order, with a seam between each: the two ways in, the player's own things, the admin area. */
type NavGroup = "start" | "mine" | "admin";

interface NavItem {
  href: Route;
  /** The label in the phone menu. */
  label: string;
  /** A shorter label for the header's inline row on wide screens, where the links sit side by side. */
  short?: string;
  /** One line under the label in the phone menu, where there is room to say what the page is for. */
  hint: string;
  group: NavGroup;
  accountOnly: boolean;
  /** Phone menu only: the wide header has its own count links for these. */
  menuOnly?: boolean;
}

/**
 * The two ways into the deck tool first (building from a commander, then pasting a list), then the player's own
 * things. The collection works signed out too (it lives in the browser until an account takes it). Rating swaps moved
 * to the footer.
 */
const NAV_ITEMS: readonly NavItem[] = [
  {
    href: BUILD_DECK_HREF as Route,
    label: "Build a Commander",
    short: "Build Commander",
    hint: "Pick a commander, get a deck",
    group: "start",
    accountOnly: false,
  },
  { href: "/deck", label: "Upgrade a Deck", short: "Upgrade Deck", hint: "Cards to add, cut and swap", group: "start", accountOnly: false },
  { href: "/collection", label: "My Collection", hint: "The cards you own", group: "mine", accountOnly: false },
  { href: "/decks", label: "My Decks", hint: "The decks you have saved", group: "mine", accountOnly: true },
];

// Brass, like everything pressable on the wood. The page you are on reads in the bar's light ink with a brass edge along
// the header's foot, where the header meets the page. The phone menu opens in a portal, on paper, so its links are
// espresso.
const NAV_LINK =
  "relative flex h-16 items-center whitespace-nowrap sm:h-[4.5rem] px-3 text-sm font-semibold text-primary transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary aria-[current=page]:text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:bg-primary after:opacity-0 aria-[current=page]:after:opacity-100";

const ICON_BUTTON =
  "flex size-11 items-center justify-center rounded-lg text-primary transition-colors hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/**
 * The item for the page you are on: the one whose path holds the current path most closely (Errors over Admin on
 * /admin/errors), with the same `start` as the address, so Build a Commander and Upgrade a Deck, both on /deck, never
 * mark together.
 */
function currentHref(items: readonly NavItem[], pathname: string | null, start: string | null): Route | null {
  if (pathname === null) return null;
  let best: { href: Route; path: string } | null = null;
  for (const item of items) {
    const [path = "", query = ""] = item.href.split("?");
    const onPath = pathname === path || pathname.startsWith(`${path}/`);
    const sameStart = new URLSearchParams(query).get(DECK_START_PARAM) === start;
    if (onPath && sameStart && (best === null || path.length > best.path.length)) best = { href: item.href, path };
  }
  return best?.href ?? null;
}

/** The current item from the address. Request data, so callers sit inside <Suspense> or mount only in the browser. */
function useCurrentHref(items: readonly NavItem[]) {
  return currentHref(items, usePathname(), useSearchParams().get(DECK_START_PARAM));
}

/** Items split into their sections, in order, skipping empty ones. */
function sections(items: readonly NavItem[]): { group: NavGroup; items: NavItem[] }[] {
  const out: { group: NavGroup; items: NavItem[] }[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (last?.group === item.group) last.items.push(item);
    else out.push({ group: item.group, items: [item] });
  }
  return out;
}

function InlineLinks({ items, current }: { items: readonly NavItem[]; current: Route | null }) {
  return sections(items).map((section, i) => (
    <Fragment key={section.group}>
      {i > 0 && <span aria-hidden className="mx-1 h-6 w-px self-center bg-seam" />}
      {section.items.map((item) => (
        <Link key={item.href} href={item.href} className={NAV_LINK} aria-current={item.href === current ? "page" : undefined}>
          {item.short ?? item.label}
        </Link>
      ))}
    </Fragment>
  ));
}

function InlineLinksAtPath({ items }: { items: readonly NavItem[] }) {
  return <InlineLinks items={items} current={useCurrentHref(items)} />;
}

/**
 * The header's links. Wide screens get them inline (`order-1`, beside the logo in `SiteHeader`'s flat row) from `xl`,
 * the first width where five links, the search box and an admin's counts fit beside the logo (at `lg` they squeezed it
 * out). Below that they fold into a menu that drops from the top, so the account control (`children`, `order-3`) never
 * gets pushed off a phone screen. Saved decks only show when signed in; the admin section only to platform admins.
 */
export function MainNav({
  signedIn,
  isAdmin = false,
  openReports = 0,
  openErrors = 0,
  children,
}: {
  signedIn: boolean;
  /** A platform admin: adds the admin section (Admin inline; Admin, Errors and Feedback Reports in the phone menu). */
  isAdmin?: boolean;
  /** Open feedback reports, for platform admins (0 for everyone else): a count on the phone menu and its item's hint. */
  openReports?: number;
  /** Open error tickets, for platform admins (0 for everyone else): added to the phone menu's count, and its item's hint. */
  openErrors?: number;
  children: ReactNode;
}) {
  const adminItems: NavItem[] = isAdmin
    ? [
        { href: "/admin", label: "Admin", hint: "The admin panel", group: "admin", accountOnly: true },
        {
          href: "/admin/errors" as Route,
          label: "Errors",
          hint: openErrors > 0 ? `${openErrors} open` : "None open",
          group: "admin",
          accountOnly: true,
          menuOnly: true,
        },
        {
          href: "/admin/reports" as Route,
          label: "Feedback Reports",
          hint: openReports > 0 ? `${openReports} open` : "None open",
          group: "admin",
          accountOnly: true,
          menuOnly: true,
        },
      ]
    : [];
  const menuItems: readonly NavItem[] = [...NAV_ITEMS, ...adminItems].filter((item) => signedIn || !item.accountOnly);
  const inlineItems = menuItems.filter((item) => !item.menuOnly);
  const openAdmin = openReports + openErrors;
  const reportsLabel = [
    openReports > 0 ? `${openReports} open feedback report${openReports === 1 ? "" : "s"}` : null,
    openErrors > 0 ? `${openErrors} open error ticket${openErrors === 1 ? "" : "s"}` : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <>
      <nav aria-label="Main" className="order-1 hidden self-stretch xl:flex">
        {/* The address is request data on dynamic routes, and the signed-out nav is itself a Suspense fallback, so
            reading it here unguarded fails the prerender. Until it resolves the links render with none marked. */}
        <Suspense fallback={<InlineLinks items={inlineItems} current={null} />}>
          <InlineLinksAtPath items={inlineItems} />
        </Suspense>
      </nav>
      <div className="order-3 flex shrink-0 items-center gap-1 sm:gap-2">
        {children}
        <Sheet>
          <SheetTrigger className={cn(ICON_BUTTON, "relative xl:hidden")} aria-label={openAdmin > 0 ? `Menu, ${reportsLabel}` : "Menu"}>
            <Menu aria-hidden className="size-5" />
            {openAdmin > 0 && (
              <span
                aria-hidden
                className="absolute top-1 right-0.5 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 font-mono text-xs leading-4 text-primary-foreground"
              >
                {openAdmin}
              </span>
            )}
          </SheetTrigger>
          <SheetContent side="top" showCloseButton={false} className="gap-0 border-seam bg-sleeve xl:hidden">
            <div className="flex h-14 items-center justify-between border-b border-seam px-4">
              <SheetTitle className="text-xl font-semibold">Menu</SheetTitle>
              <SheetDescription className="sr-only">Pages on Spell Chasm</SheetDescription>
              <SheetClose className={ICON_BUTTON} aria-label="Close menu">
                <X aria-hidden className="size-5" />
              </SheetClose>
            </div>
            <nav aria-label="Main" className="px-2 py-2">
              <MenuLinks items={menuItems} />
              {!signedIn && (
                <p className="mt-1 border-t border-seam px-3 pt-3 pb-2 text-sm text-muted-foreground">
                  <SheetClose asChild>
                    <Link href="/sign-in" className={cn(TEXT_LINK, "font-semibold")}>
                      Sign in
                    </Link>
                  </SheetClose>{" "}
                  to save decks and keep your collection.
                </p>
              )}
            </nav>
          </SheetContent>
        </Sheet>
      </div>
    </>
  );
}

/** The phone menu's list, a seam between sections. It only mounts once the menu opens, in the browser, so reading the address here is safe. */
function MenuLinks({ items }: { items: readonly NavItem[] }) {
  const current = useCurrentHref(items);
  return sections(items).map((section, i) => (
    <ul key={section.group} className={cn(i > 0 && "mt-1 border-t border-seam pt-1")}>
      {section.items.map((item) => {
        const isCurrent = item.href === current;
        return (
          <li key={item.href}>
            <SheetClose asChild>
              <Link
                href={item.href}
                aria-current={isCurrent ? "page" : undefined}
                className="group flex items-center gap-3 rounded-md px-3 py-3 transition-colors hover:bg-primary/5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
              >
                {/* The dot from the logo marks the page you are on. */}
                <span aria-hidden className={cn("size-2 shrink-0 rounded-full", isCurrent ? "bg-primary" : "bg-seam")} />
                <span className="flex min-w-0 flex-col">
                  <span
                    className={cn(
                      "font-heading text-xl leading-tight font-semibold tracking-tight",
                      isCurrent ? "text-foreground" : "text-primary",
                    )}
                  >
                    {item.label}
                  </span>
                  <span className="text-sm text-muted-foreground">{item.hint}</span>
                </span>
              </Link>
            </SheetClose>
          </li>
        );
      })}
    </ul>
  ));
}
