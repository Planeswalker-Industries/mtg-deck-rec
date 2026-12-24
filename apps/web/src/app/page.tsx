import Link from "next/link";
import type { Metadata, Route } from "next";
import { Fragment, Suspense } from "react";
import { ArrowRight, Compass, Library, ScrollText } from "lucide-react";
import { cn } from "cn";
import { Skeleton } from "@/components/ui/skeleton";
import { HeroPile } from "@/components/home/hero-pile";
import { CommandersAndDecks } from "@/components/home/commanders-and-decks";
import { HowItWorks } from "@/components/home/how-it-works";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { getHomeShowcase } from "@/lib/server/recs-cache";
import {
  BUILD_DECK_HREF,
  DISCOVER_EXAMPLE_HREF,
  DISCOVER_HREF,
  DISPLAY_TITLE,
  FOCUS_RING,
  HOME_SHOWCASE_SIZE,
  PHONE_HIT_AREA,
  SEAL_LABEL,
  SECTION_TITLE,
  TEXT_LINK,
} from "@/lib/constants";
import { HOME_TITLE, SITE_DESCRIPTION } from "@/lib/seo-text";

/*
 * The homepage (2026-11-20): sheets of cream paper on a walnut table, in dark ink, espresso and muted brass.
 */

export const metadata: Metadata = {
  // Absolute: the title already leads with the brand, so the layout's " | Spell Chasm" would repeat it.
  title: { absolute: HOME_TITLE },
  description: SITE_DESCRIPTION,
  alternates: { canonical: "/" },
};

/** The three ways in. The collection path is the wax seal; the commander and decklist paths its brass-edged partners. */
const STARTS: { label: string; sub: string; href: Route; icon: typeof Compass; seal: boolean }[] = [
  {
    label: "Find My Decks",
    sub: "Import your collection!",
    href: DISCOVER_HREF as Route,
    icon: Library,
    seal: true,
  },
  {
    label: "Choose Commander",
    sub: "Build by bracket or budget!",
    href: BUILD_DECK_HREF as Route,
    icon: Compass,
    seal: false,
  },
  {
    label: "Improve Decklist",
    sub: "Paste a list for instant upgrades!",
    href: "/upgrade",
    icon: ScrollText,
    seal: false,
  },
];

/**
 * The ways in: in the hero and again under the closing line. The collection seal takes a row of its own, the other two
 * share the next where there is room for both labels on one line: from `md` under the closing line, and from `xl` in the
 * hero (`compact`), whose text column is half the sheet. The hero also offers the example right under the seal, for a
 * visitor not ready to import.
 */
function StartButtons({ compact = false, className }: { compact?: boolean; className?: string }) {
  return (
    <ul className={cn("grid gap-3", compact ? "xl:grid-cols-2" : "md:grid-cols-2", className)}>
      {STARTS.map((start) => (
        <Fragment key={start.label}>
          <li className={cn("flex flex-col", start.seal && (compact ? "xl:col-span-2" : "md:col-span-2"))}>
            <Link
              href={start.href}
              className={cn(
                `${FOCUS_RING} group flex min-h-14 flex-1 items-center gap-3 rounded-md px-4 py-2.5 transition-colors`,
                start.seal ? "seal" : "seal-outline",
              )}
            >
              <start.icon aria-hidden className="size-6 shrink-0" strokeWidth={1.5} />
              <span className="flex min-w-0 flex-1 flex-col leading-tight">
                <span className={SEAL_LABEL}>{start.label}</span>
                <span className={cn("text-xs", start.seal ? "text-(--paper-recessed)" : "text-muted-foreground")}>{start.sub}</span>
              </span>
              <ArrowRight aria-hidden className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
            </Link>
          </li>
          {compact && start.seal && (
            <li className="text-sm xl:col-span-2">
              <Link href={DISCOVER_EXAMPLE_HREF} className={cn(TEXT_LINK, PHONE_HIT_AREA)}>
                Try it without importing
              </Link>
            </li>
          )}
        </Fragment>
      ))}
    </ul>
  );
}

function Hero() {
  return (
    <Sheet padding="feature" aria-labelledby="hero" className="overflow-hidden">
      {/* Faded sea chart behind the cards. */}
      <div
        aria-hidden
        className="chart-ink absolute inset-y-0 right-0 w-full bg-[length:26rem] bg-[position:right_-6rem_top_-4rem] md:w-1/2 md:bg-[length:36rem] md:bg-center"
      />

      {/* Not `relative`: on a phone the pile's table covers the whole sheet (its nearest positioned ancestor), and the
          cards fall behind the headline. A paper wash between them keeps the copy legible. */}
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)] md:items-center md:gap-6">
        {/* Cards come first on a phone: they say what this is faster than any sentence. */}
        <div className="order-first md:order-last">
          <HeroPile />
        </div>

        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-10 bg-[linear-gradient(to_top,var(--paper)_52%,color-mix(in_srgb,var(--paper)_80%,transparent)_68%,transparent_88%)] md:hidden"
        />

        <div className="relative z-20">
          <h1 id="hero" className={DISPLAY_TITLE}>
            What can you build <span className="block text-balance text-primary">with the cards you own?</span>
          </h1>
          <p className="mt-3 max-w-md text-base text-muted-foreground md:text-lg">
            Find the commanders your Magic: The Gathering collection suits and build Commander (EDH) decks from it. No account needed.
          </p>

          <StartButtons compact className="mt-6" />
        </div>
      </div>
    </Sheet>
  );
}

/** Commanders & Decks: the Highlight, Popular Commanders and Latest Decks. */
async function CommandersAndDecksSection() {
  const { popular, latest } = await getHomeShowcase();
  return <CommandersAndDecks popular={popular} latest={latest} />;
}

/** Commanders & Decks while it loads: the same columns, the Highlight's plate and the rows. */
function CommandersAndDecksSkeleton() {
  const column = (
    <div className="flex flex-col gap-3">
      <Skeleton className="h-8 w-2/3" />
      <div className="flex flex-col gap-px">
        {Array.from({ length: HOME_SHOWCASE_SIZE }, (_, i) => (
          <Skeleton key={i} className="h-11" />
        ))}
      </div>
    </div>
  );
  return (
    <div aria-busy="true" className="grid gap-8 lg:grid-cols-2 lg:gap-6 xl:grid-cols-3 2xl:grid-cols-[4fr_3fr_3fr]">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="aspect-[16/9]" />
        <Skeleton className="h-11" />
      </div>
      {column}
      {/* Below `xl` the lists share one tabbed column. */}
      <div className="max-xl:hidden">{column}</div>
    </div>
  );
}

/** The closing line on its own small sheet, with the ways in under it. */
function Closing() {
  return (
    <Sheet padding="feature" className="max-w-2xl text-center sm:mx-auto sm:w-full">
      <h2 className={SECTION_TITLE}>You already bought the cards.</h2>
      <p className="mt-1 font-drama text-xl text-muted-foreground italic">Let&apos;s build something awesome.</p>
      <StartButtons className="mt-6 text-left" />
    </Sheet>
  );
}

export default function Home() {
  return (
    <div className={`${SHEET_STACK} pt-2 md:pt-4`}>
      <Hero />
      <HowItWorks />
      <Sheet padding="feature" aria-label="Commanders & Decks">
        <Suspense fallback={<CommandersAndDecksSkeleton />}>
          <CommandersAndDecksSection />
        </Suspense>
      </Sheet>
      <Closing />
    </div>
  );
}
