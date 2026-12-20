import Link from "next/link";
import type { Metadata, Route } from "next";
import { Suspense } from "react";
import { ArrowRight, Compass, ScrollText } from "lucide-react";
import { cn } from "cn";
import { Skeleton } from "@/components/ui/skeleton";
import { HeroPile } from "@/components/home/hero-pile";
import { CommandersAndDecks } from "@/components/home/commanders-and-decks";
import { HowItWorks } from "@/components/home/how-it-works";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { getHomeShowcase } from "@/lib/server/recs-cache";
import { BUILD_DECK_HREF, HOME_SHOWCASE_SIZE, SECTION_TITLE, FOCUS_RING } from "@/lib/constants";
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

/**
 * The two ways in. The commander path is the wax seal; the decklist path its brass-edged partner. `short` is the label
 * in the hero's narrow two-up row (`lg` to `xl`), where the icon and the line under it give way so the label fits on
 * one line.
 */
const STARTS: { label: string; short: string; sub: string; href: Route; icon: typeof Compass; seal: boolean }[] = [
  {
    label: "Choose Commander",
    short: "Choose Commander",
    sub: "Build by bracket or budget!",
    href: BUILD_DECK_HREF as Route,
    icon: Compass,
    seal: true,
  },
  {
    label: "Improve Decklist",
    short: "Improve Decklist",
    sub: "Paste a list for instant upgrades!",
    href: "/upgrade",
    icon: ScrollText,
    seal: false,
  },
];

/** Shown everywhere but the hero's narrow two-up row. */
const FULL_ONLY = "lg:max-xl:hidden";

/**
 * The two ways in, as a pair of buttons: in the hero and again under the closing line. In the hero (`compact`) they sit
 * in the text column beside the card pile: one under the other from `md`, too narrow there for two whole buttons; two
 * up from `lg` with the short labels alone; whole again from `xl`.
 */
function StartButtons({ compact = false, className }: { compact?: boolean; className?: string }) {
  return (
    <ul className={cn("grid gap-3 sm:grid-cols-2", compact && "md:grid-cols-1 lg:grid-cols-2", className)}>
      {STARTS.map((start) => (
        <li key={start.label}>
          <Link
            href={start.href}
            className={cn(
              `${FOCUS_RING} group flex min-h-14 items-center gap-3 rounded-md px-4 py-2.5 transition-colors`,
              start.seal ? "seal" : "seal-outline",
            )}
          >
            <start.icon aria-hidden className={cn("size-6 shrink-0", compact && FULL_ONLY)} strokeWidth={1.5} />
            <span className="flex min-w-0 flex-1 flex-col leading-tight">
              <span className={cn("font-heading text-lg font-semibold", compact && FULL_ONLY)}>{start.label}</span>
              {compact && (
                <span className="hidden font-heading text-lg font-semibold whitespace-nowrap lg:max-xl:inline">{start.short}</span>
              )}
              <span className={cn("text-xs", start.seal ? "text-(--paper-recessed)" : "text-muted-foreground", compact && FULL_ONLY)}>
                {start.sub}
              </span>
            </span>
            <ArrowRight aria-hidden className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
          </Link>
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
          className="pointer-events-none absolute inset-0 z-10 bg-[linear-gradient(to_top,var(--paper)_45%,color-mix(in_srgb,var(--paper)_75%,transparent)_62%,transparent_85%)] md:hidden"
        />

        <div className="relative z-20">
          <h1 id="hero" className="font-heading text-3xl font-semibold tracking-tight xl:text-4xl">
            Build better decks.
            <span className="block text-primary">Spend less.</span>
          </h1>
          <p className="mt-3 max-w-md text-base text-muted-foreground md:text-lg">
            Build Magic: The Gathering Commander (EDH) decks around any commander, improve an existing list, and find swaps from cards
            already owned.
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

/** The closing line on its own small sheet, with both ways in under it. */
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
