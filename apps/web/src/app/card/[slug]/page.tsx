import type { CardSummary, CommanderLegality } from "@mtg/core/contract";
import { swapMatchLabel } from "@mtg/core/scoring";
import { Ban, Check, X } from "lucide-react";
import { cn } from "cn";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { FlippableCardImage } from "@/components/cards/flippable-card-image";
import { PocketGrid, PocketGridLoading, type PocketItem } from "@/components/cards/pocket-grid";
import { RulesText } from "@/components/cards/rules-text";
import { RunRate } from "@/components/cards/run-rate";
import { GameChangerBadge } from "@/components/deck/card-label";
import { ArtHeader } from "@/components/ui/art-header";
import { ErrorText } from "@/components/ui/error-text";
import { buttonVariants } from "@/components/ui/button";
import { displayName } from "@/lib/cards";
import { asOfSuffix, fromPrice } from "@/lib/format";
import { emptySwapMessage } from "@/lib/labels";
import { CARD_PAGE_ALTERNATIVES } from "@/lib/server/card-page";
import { logError } from "@/lib/server/error-log";
import { getCardAlternatives, getCardPage, getCorpusCredits } from "@/lib/server/recs-cache";
import { cardDescription, cardTitle } from "@/lib/seo-text";
import { shareMetadata } from "@/lib/share-metadata";
import { NOT_INDEXED } from "@/lib/server/indexing";
import { AFFILIATE_DISCLOSURE, SEAL_BUTTON, TEXT_LINK, LABEL_TITLE, PAGE_TITLE, SECTION_TITLE, UPGRADE_DECK_HREF } from "@/lib/constants";
import { affiliateOn, cardBuyLink, otherStoreCarts, OUTBOUND } from "@/lib/affiliate";
import { PriceLink } from "@/components/cards/price-link";
import { DeckSources } from "@/components/cards/deck-sources";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { PageLoading } from "@/components/ui/page-loading";

/** The pip beside the card's name: a status colour, so always an icon and a word ("in Commander" for screen readers). */
const LEGALITY: Record<CommanderLegality, { label: string; icon: typeof Check; good: boolean }> = {
  legal: { label: "Legal", icon: Check, good: true },
  banned: { label: "Banned", icon: Ban, good: false },
  restricted: { label: "Restricted", icon: Ban, good: false },
  not_legal: { label: "Illegal", icon: X, good: false },
};

/** Similar cards' one line when every try failed: the rest of the page is fine, so a reload is all it takes. */
const SIMILAR_CARDS_FAILED = "Similar cards didn't load. Reload to try again.";

export async function generateMetadata({ params }: PageProps<"/card/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const page = await getCardPage(slug);
  if (!page) return { title: "Card not found", robots: { index: false, follow: true } };
  const { card, playedWith } = page;
  const name = displayName(card);
  const [top] = playedWith;
  // No rules text in either description: its mana symbols show as raw "{T}" (owner, 2026-11-22).
  const description = cardDescription({
    name,
    legality: card.legalCommander,
    gameChanger: card.gameChanger,
    topCommander: top ? { names: top.commanders.map(displayName).join(" and ") } : null,
  });
  const shareDescription = `The commanders whose decks play ${name} most, and cards that do the same job in Commander.`;
  return {
    title: { absolute: cardTitle(name) },
    description,
    ...(!page.indexed && { robots: NOT_INDEXED }),
    alternates: { canonical: `/card/${slug}` },
    // The plate comes from ./opengraph-image.tsx. The preview keeps the plain name: the image already says the rest.
    ...shareMetadata({ title: card.name, description: shareDescription, image: "opengraph-image" }),
  };
}

function LegalityPip({ legality }: { legality: CommanderLegality }) {
  const { label, icon: Icon, good } = LEGALITY[legality];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold",
        good ? "border-success/40 bg-success/10 text-success" : "border-destructive/40 bg-destructive/10 text-destructive",
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {label}
      <span className="sr-only"> in Commander</span>
    </span>
  );
}

export default function CardPage({ params }: PageProps<"/card/[slug]">) {
  return (
    <Suspense fallback={<PageLoading shape="art" label="Loading card" />}>
      <CardDetails params={params} />
    </Suspense>
  );
}

async function CardDetails({ params }: Pick<PageProps<"/card/[slug]">, "params">) {
  const { slug } = await params;
  const [page, credits] = await Promise.all([getCardPage(slug), getCorpusCredits()]);
  if (!page) notFound();

  const { card, identityMask, playedWith, commanderSlug, artist, tcgplayerProductIds } = page;
  const name = displayName(card);
  const faces = card.faces ?? [{ name: card.name, manaCost: "", typeLine: card.typeLine, oracleText: card.oracleText ?? "" }];

  const commanderItems = playedWith.flatMap((entry): PocketItem[] => {
    const [first, partner] = entry.commanders;
    if (!first) return [];
    return [
      {
        card: first,
        href: `/commander/${entry.slug}`,
        caption: (
          <span className="flex flex-col items-start gap-0.5">
            {partner && <span>with {displayName(partner)}</span>}
            <RunRate rate={entry.inclusionRate} />
          </span>
        ),
      },
    ];
  });

  return (
    <article className={SHEET_STACK}>
      <ArtHeader
        art={card.images?.front.artCrop}
        credit={artist ? { cardName: name, cardSlug: card.slug, artist } : null}
        labelledBy="card-heading"
        plate
        position="object-[center_30%]"
        className="p-4 sm:p-6 lg:p-8"
      >
        {/* From sm the card stands about as tall as the details beside it, so the header has no empty paper under them. */}
        <div className="grid gap-6 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
          <figure className="mx-auto w-full max-w-72 sm:mx-0 sm:max-w-48">
            <FlippableCardImage card={card} zoomable variant="large" sizes="(min-width: 640px) 192px, 80vw" eager />
          </figure>

          <div className="flex min-w-0 flex-col gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h1 id="card-heading" className={`${PAGE_TITLE} text-balance`}>
                  {name}
                </h1>
                <LegalityPip legality={card.legalCommander} />
              </div>
              <p className="mt-2 text-sm text-muted-foreground">{card.typeLine}</p>
            </div>

            {/* The rules text between rules on the paper, one band per face: no raised box on the sheet. */}
            <div className="divide-y divide-seam border-y border-seam">
              {faces.map((face) => (
                <div key={face.name} className="py-3">
                  {faces.length > 1 && (
                    <p className="mb-1 text-sm font-semibold">
                      {face.name} <span className="font-normal text-muted-foreground">{face.typeLine}</span>
                    </p>
                  )}
                  <p className="text-sm leading-relaxed whitespace-pre-line">
                    {face.oracleText ? <RulesText text={face.oracleText} /> : "No rules text."}
                  </p>
                </div>
              ))}
            </div>

            <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              {card.gameChanger && (
                <li>
                  <GameChangerBadge />
                </li>
              )}
              <li className="flex flex-wrap items-center gap-2">
                {card.price ? (
                  <>
                    <a href={cardBuyLink(card.name, tcgplayerProductIds[card.id])} {...OUTBOUND} className={SEAL_BUTTON}>
                      <span className="font-mono">{fromPrice(card.price)}</span> on TCGplayer
                    </a>
                    <span className="font-mono text-muted-foreground">{asOfSuffix(card.price.asOf)}</span>
                  </>
                ) : (
                  <span className="font-mono">{fromPrice(card.price)}</span>
                )}
              </li>
              {/* The other stores that are on, one copy in each one's cart; the price shown is TCGplayer's. */}
              {otherStoreCarts([{ name: card.name, quantity: 1 }]).map((cart) => (
                <li key={cart.store}>
                  <a href={cart.href} {...OUTBOUND} className={cn(TEXT_LINK, "inline-flex min-h-11 items-center sm:min-h-0")}>
                    Buy at {cart.store}
                  </a>
                </li>
              ))}
            </ul>

            {card.tags.length > 0 && (
              <section aria-labelledby="jobs-heading">
                <h2 id="jobs-heading" className={LABEL_TITLE}>
                  Oracle tags
                </h2>
                <ul className="mt-1.5 flex flex-wrap gap-1.5">
                  {card.tags.map((tag) => (
                    <li key={tag.id} className="rounded-full bg-sleeve px-2.5 py-0.5 text-xs ring-1 ring-seam">
                      {tag.label}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <div className="flex flex-wrap items-center gap-3 text-sm">
              {commanderSlug && (
                <Link href={`/commander/${commanderSlug}`} className={cn(buttonVariants({ variant: "outline" }), "bg-background/70")}>
                  {name} as a commander
                </Link>
              )}
              {/* A card Commander bans can't go in a deck, so only a legal one offers it. */}
              {card.legalCommander === "legal" && (
                <Link href={UPGRADE_DECK_HREF} className={cn(TEXT_LINK, "inline-flex min-h-11 items-center sm:min-h-0")}>
                  Upgrade a Commander deck
                </Link>
              )}
              <a href={card.scryfallUri} className={cn(TEXT_LINK, "inline-flex min-h-11 items-center sm:min-h-0")}>
                View on Scryfall
              </a>
            </div>
          </div>
        </div>
      </ArtHeader>

      <Sheet padding="wide" aria-labelledby="alternatives-heading" className="flex flex-col gap-2">
        <h2 id="alternatives-heading" className={SECTION_TITLE}>
          Similar cards
        </h2>
        <Suspense fallback={<PocketGridLoading count={CARD_PAGE_ALTERNATIVES} label={`Loading cards similar to ${name}`} />}>
          <SimilarCards card={card} identityMask={identityMask} name={name} />
        </Suspense>
      </Sheet>

      {commanderItems.length > 0 && (
        <Sheet padding="wide" aria-labelledby="commanders-heading" className="flex flex-col gap-2">
          <h2 id="commanders-heading" className={SECTION_TITLE}>
            Popular Commanders for &ldquo;{name}&rdquo;
          </h2>
          <PocketGrid zoomable deferFaces label={`Commanders whose decks run ${name}`} items={commanderItems} />
        </Sheet>
      )}

      <Sheet as="footer" padding="note" className="flex flex-col gap-1 text-xs text-muted-foreground">
        {affiliateOn() && <p>{AFFILIATE_DISCLOSURE}</p>}
        <p>
          <DeckSources topdeck={credits.topdeck} />
        </p>
      </Sheet>
    </article>
  );
}

/**
 * The card page's Similar cards, streamed apart from the card: card backs hold their place while the read runs, which
 * a cold database can make slow. The read makes its own tries; when every one fails the section says so in a line and
 * a ticket opens, and the rest of the page stands.
 */
async function SimilarCards({ card, identityMask, name }: { card: CardSummary; identityMask: number; name: string }) {
  let loaded;
  try {
    loaded = await getCardAlternatives(card, identityMask);
  } catch (error) {
    logError({ area: "card.alternatives", error, shown: SIMILAR_CARDS_FAILED, context: { cardId: card.id } });
    return <ErrorText>{SIMILAR_CARDS_FAILED}</ErrorText>;
  }
  const { alternatives, tcgplayerProductIds } = loaded;
  return alternatives.suggestions.length === 0 ? (
    <p className="text-sm">{emptySwapMessage[alternatives.emptyReason ?? "NO_CANDIDATES"]}</p>
  ) : (
    <PocketGrid
      deferFaces
      zoomable
      label={`Cards similar to ${name}`}
      items={alternatives.suggestions.map((s) => {
        // A looser rung of the swap ladder says which one it is (T088).
        const rungLabel = swapMatchLabel(s, card);
        return {
          card: s.card,
          href: `/card/${s.card.slug}`,
          ...(s.card.gameChanger || rungLabel
            ? {
                caption: (
                  <span className="flex flex-col items-start gap-0.5">
                    {s.card.gameChanger && <GameChangerBadge />}
                    {rungLabel && <span className="text-muted-foreground">{rungLabel}</span>}
                  </span>
                ),
              }
            : {}),
          footer: <PriceLink name={s.card.name} price={s.card.price} productId={tcgplayerProductIds[s.card.id]} />,
        };
      })}
    />
  );
}
