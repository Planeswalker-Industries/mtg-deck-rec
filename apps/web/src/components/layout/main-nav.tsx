"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { Menu, X } from "lucide-react";
import { cn } from "cn";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { TEXT_LINK } from "@/lib/constants";

interface NavItem {
  href: "/deck" | "/decks" | "/collection" | "/admin/reports" | "/admin/errors";
  label: string;
  /** One line under the label in the phone menu, where there is room to say what the page is for. */
  hint: string;
  accountOnly: boolean;
}

/**
 * The deck tool first (pasting a list needs nothing else), then the collection, which works signed out too (it lives
 * in the browser until an account takes it). Rating swaps moved to the footer.
 */
const NAV_ITEMS: readonly NavItem[] = [
  { href: "/deck", label: "Upgrade a deck", hint: "Cards to add, cut and swap", accountOnly: false },
  { href: "/collection", label: "My collection", hint: "The cards you own", accountOnly: false },
  { href: "/decks", label: "My decks", hint: "The decks you have saved", accountOnly: true },
];

// Brass, like everything pressable on the wood. The page you are on reads in the bar's light ink with a brass edge along
// the header's foot, where the header meets the page. The phone menu opens in a portal, on paper, so its links are
// espresso.
const NAV_LINK =
  "relative flex h-16 items-center whitespace-nowrap sm:h-[4.5rem] px-3 text-sm font-semibold text-primary transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary aria-[current=page]:text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:bg-primary after:opacity-0 aria-[current=page]:after:opacity-100";

const ICON_BUTTON =
  "flex size-11 items-center justify-center rounded-lg text-primary transition-colors hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

function isCurrent(pathname: string | null, href: string) {
  return pathname !== null && (pathname === href || pathname.startsWith(`${href}/`));
}

function InlineLinks({ items, pathname }: { items: readonly NavItem[]; pathname: string | null }) {
  return items.map((item) => (
    <Link key={item.href} href={item.href} className={NAV_LINK} aria-current={isCurrent(pathname, item.href) ? "page" : undefined}>
      {item.label}
    </Link>
  ));
}

function InlineLinksAtPath({ items }: { items: readonly NavItem[] }) {
  return <InlineLinks items={items} pathname={usePathname()} />;
}

/**
 * The header's links. Wide screens get them inline (`order-1`, beside the logo in `SiteHeader`'s flat row); below `lg`
 * they fold into a menu that drops from the top, so the account control (`children`, `order-3`) never gets pushed off
 * a phone screen. Saved decks only show when signed in.
 */
export function MainNav({
  signedIn,
  openReports = 0,
  openErrors = 0,
  children,
}: {
  signedIn: boolean;
  /** Open feedback reports, for platform admins (0 for everyone else): a count on the phone menu and an item in it. */
  openReports?: number;
  /** Open error tickets, for platform admins (0 for everyone else): added to the phone menu's count, with its own item. */
  openErrors?: number;
  children: ReactNode;
}) {
  const items = NAV_ITEMS.filter((item) => signedIn || !item.accountOnly);
  const adminItems: NavItem[] = [
    ...(openReports > 0 ? [{ href: "/admin/reports" as const, label: "Feedback reports", hint: `${openReports} open`, accountOnly: true }] : []),
    ...(openErrors > 0 ? [{ href: "/admin/errors" as const, label: "Error tickets", hint: `${openErrors} open`, accountOnly: true }] : []),
  ];
  const menuItems: readonly NavItem[] = [...items, ...adminItems];
  const openAdmin = openReports + openErrors;
  const reportsLabel = [
    openReports > 0 ? `${openReports} open feedback report${openReports === 1 ? "" : "s"}` : null,
    openErrors > 0 ? `${openErrors} open error ticket${openErrors === 1 ? "" : "s"}` : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <>
      <nav aria-label="Main" className="order-1 hidden self-stretch lg:flex">
        {/* The path is request data on dynamic routes, and the signed-out nav is itself a Suspense fallback, so
            reading it here unguarded fails the prerender. Until it resolves the links render with none marked. */}
        <Suspense fallback={<InlineLinks items={items} pathname={null} />}>
          <InlineLinksAtPath items={items} />
        </Suspense>
      </nav>
      <div className="order-3 flex shrink-0 items-center gap-1 sm:gap-2">
        {children}
        <Sheet>
          <SheetTrigger className={cn(ICON_BUTTON, "relative lg:hidden")} aria-label={openAdmin > 0 ? `Menu, ${reportsLabel}` : "Menu"}>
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
          <SheetContent side="top" showCloseButton={false} className="gap-0 border-seam bg-sleeve lg:hidden">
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

/** The phone menu's list. It only mounts once the menu opens, in the browser, so reading the path here is safe. */
function MenuLinks({ items }: { items: readonly NavItem[] }) {
  const pathname = usePathname();
  return (
    <ul>
      {items.map((item) => {
        const current = isCurrent(pathname, item.href);
        return (
          <li key={item.href}>
            <SheetClose asChild>
              <Link
                href={item.href}
                aria-current={current ? "page" : undefined}
                className="group flex items-center gap-3 rounded-md px-3 py-3 transition-colors hover:bg-primary/5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
              >
                {/* The dot from the logo marks the page you are on. */}
                <span aria-hidden className={cn("size-2 shrink-0 rounded-full", current ? "bg-primary" : "bg-seam")} />
                <span className="flex min-w-0 flex-col">
                  <span className={cn("font-heading text-xl leading-tight font-semibold tracking-tight", current ? "text-foreground" : "text-primary")}>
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
  );
}
