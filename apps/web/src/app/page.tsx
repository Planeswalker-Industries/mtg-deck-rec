import Link from "next/link";
import type { Metadata, Route } from "next";
import { Suspense } from "react";
import { ArrowRight, Compass, Library, ScrollText } from "lucide-react";
import { cn } from "cn";
import { Skeleton } from "@/components/ui/skeleton";
import { HeroPile } from "@/components/home/hero-pile";
import { CommandersAndDecks } from "@/components/home/commanders-and-decks";
import { HowItWorks } from "@/components/home/how-it-works";
import { ReturningHome } from "@/components/home/returning-home";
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

/** The three ways in. The commander path is the wax seal; the collection and decklist paths its brass-edged partners. */
const STARTS: { label: string; href: Route; icon: typeof Compass; seal: boolean }[] = [
  {
    label: "Choose Commander",
    href: BUILD_DECK_HREF as Route,
    icon: Compass,
    seal: true,
  },
  {
    label: "Discover Decks",
    href: DISCOVER_HREF as Route,
    icon: Library,
    seal: false,
  },
  {
    label: "Improve Decklist",
    href: "/upgrade",
    icon: ScrollText,
    seal: false,
  },
];

/**
 * The ways in: in the hero and again under the closing line. The commander seal takes a row of its own, the other two
 * share the next where there is room for both labels on one line: from `md` under the closing line, and from `xl` in the
 * hero (`compact`), whose text column is half the sheet. The hero also offers the example right under Discover Decks, for a
 * visitor not ready to import. `quiet`: all three alike, one row from `md`, for a returning visitor whose page has its
 * own seal.
 */
function StartButtons({ compact = false, quiet = false, className }: { compact?: boolean; quiet?: boolean; className?: string }) {
  const columns = quiet ? "md:grid-cols-3" : compact ? "xl:grid-cols-2" : "md:grid-cols-2";
  return (
    // Three across, one label may take two lines: they stand one height. A column is never wider than its sheet, so at
    // very large text a long word breaks rather than running off it.
    <ul className={cn("grid grid-cols-1 gap-3", quiet ? "items-stretch" : "items-start", columns, className)}>
      {STARTS.map((start) => (
        <li
          key={start.label}
          className={cn("flex flex-col", !quiet && start.seal && (compact ? "xl:col-span-2" : "md:col-span-2"))}
        >
          <Link
            href={start.href}
            className={cn(
              `${FOCUS_RING} group flex min-h-14 flex-1 items-center gap-3 rounded-lg px-4 py-2.5 transition-colors`,
              !quiet && start.seal ? "seal" : "seal-outline",
            )}
          >
            <start.icon aria-hidden className="size-6 shrink-0" strokeWidth={1.5} />
            <span className={cn(SEAL_LABEL, "min-w-0 flex-1 leading-tight wrap-break-word")}>{start.label}</span>
            <ArrowRight aria-hidden className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
          </Link>
          {/* Close under the way in it belongs to. */}
          {compact && start.href === DISCOVER_HREF && (
            <Link href={DISCOVER_EXAMPLE_HREF} className={cn(TEXT_LINK, PHONE_HIT_AREA, "mt-3 mb-2 self-start text-sm")}>
              See an example
            </Link>
          )}
        </li>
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
          className="pointer-events-none absolute inset-0 z-10 bg-[linear-gradient(to_top,var(--paper)_60%,color-mix(in_srgb,var(--paper)_88%,transparent)_70%,transparent_88%)] md:hidden"
        />

        <div className="relative z-20">
          <h1 id="hero" className={DISPLAY_TITLE}>
            Build better decks.
            <span className="block text-primary">Spend less.</span>
          </h1>
          <p className="mt-3 max-w-md text-base text-muted-foreground md:text-lg">
            Build Magic: The Gathering Commander (EDH) decks around any commander, improve an existing list, and find swaps from your
            collection.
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
      {/* The headline's second half, not an explanatory subline: it stays when those are cut. */}
      <p className="mt-1 font-drama text-xl text-muted-foreground italic">Let&apos;s build something awesome.</p>
      <StartButtons className="mt-6 text-left" />
    </Sheet>
  );
}

/** A returning visitor's three starts, under their own decks. */
function StartAnother() {
  return (
    <Sheet padding="wide" aria-labelledby="start-another" className="flex flex-col gap-3">
      <h2 id="start-another" className={SECTION_TITLE}>
        Start another deck
      </h2>
      <StartButtons quiet />
    </Sheet>
  );
}

export default function Home() {
  return (
    // Prerendered and the same for everyone; a returning visitor's own page is drawn over it in the browser alone.
    <ReturningHome startAnother={<StartAnother />}>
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
    </ReturningHome>
  );
}
