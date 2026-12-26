import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ArrowRight } from "lucide-react";
import { cn } from "cn";
import { ArtHeader } from "@/components/ui/art-header";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { commandersLetterHref, indexLetterLabel } from "@/components/commanders/letter-index";
import { indexLetterOf } from "@/lib/commander-letters";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { RunRate } from "@/components/cards/run-rate";
import { GameChangerBadge } from "@/components/deck/card-label";
import { ColorIdentity } from "@/components/deck/color-identity";
import { buildCommanderLinkText, displayName } from "@/lib/cards";
import { formatAsOf } from "@/lib/format";
import { cardCategoryLabel, fewDecksPhrase } from "@/lib/labels";
import { getCommanderPage, getCorpusCredits } from "@/lib/server/recs-cache";
import { commanderDescription, commanderTitle } from "@/lib/seo-text";
import { shareMetadata } from "@/lib/share-metadata";
import { NOT_INDEXED } from "@/lib/server/indexing";
import { AFFILIATE_DISCLOSURE, SEAL_BUTTON, buildCommanderHref, PAGE_TITLE, SECTION_TITLE } from "@/lib/constants";
import { affiliateOn } from "@/lib/affiliate";
import { PriceLink } from "@/components/cards/price-link";
import { SourceLinks } from "@/components/cards/deck-sources";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { PageLoading } from "@/components/ui/page-loading";

const WUBRG = "WUBRG";

export async function generateMetadata({ params }: PageProps<"/commander/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const page = await getCommanderPage(slug);
  if (!page) return { title: "Commander not found", robots: { index: false, follow: true } };
  const names = page.key.commanders.map(displayName).join(" and ");
  const description = commanderDescription({
    names,
    roles: page.roleProfile.map((r) => ({ label: r.tag.label, avgPerDeck: r.avgPerDeck })),
    // Below the indexing bar the count is small enough to undersell the page, so it isn't quoted.
    deckCount: page.indexed ? page.key.deckCount : null,
  });
  return {
    title: { absolute: commanderTitle(names) },
    description,
    ...(!page.indexed && { robots: NOT_INDEXED }),
    alternates: { canonical: `/commander/${slug}` },
    // The plate comes from ./opengraph-image.tsx. The preview keeps the plain "… decks": the image already says the rest.
    ...shareMetadata({ title: `${names} decks`, description, image: "opengraph-image" }),
  };
}

export default function CommanderPage({ params }: PageProps<"/commander/[slug]">) {
  return (
    <Suspense fallback={<PageLoading shape="art" label="Loading commander" />}>
      <CommanderDetails params={params} />
    </Suspense>
  );
}

async function CommanderDetails({ params }: Pick<PageProps<"/commander/[slug]">, "params">) {
  const { slug } = await params;
  const [page, credits] = await Promise.all([getCommanderPage(slug), getCorpusCredits()]);
  if (!page) notFound();

  const { key, top, roleProfile, computedAt, artists, tcgplayerProductIds } = page;
  // One Scryfall snapshot prices the page; its date joins the footer's Updated line (no separate price note).
  const priceAsOf = top.groups.flatMap((g) => g.suggestions).find((s) => s.card.price)?.card.price?.asOf ?? null;
  const names = key.commanders.map(displayName).join(" and ");
  const identity = [...WUBRG].filter((color) => key.commanders.some((c) => c.colorIdentity.includes(color))).join("");
  const lead = key.commanders[0];
  const art = lead?.images?.front.artCrop;

  const artist = lead ? artists[lead.id] : null;
  const letter = indexLetterOf(slug);

  return (
    <article className={SHEET_STACK}>
      <ArtHeader
        art={art}
        credit={artist && lead ? { cardName: displayName(lead), cardSlug: lead.slug, artist } : null}
        labelledBy="commander-heading"
        plate
        className="p-4 sm:p-6 lg:p-8"
      >
        <div className="flex min-w-0 flex-col gap-6">
          <header className="flex flex-col gap-4">
            <div>
              <Breadcrumbs
                className="mb-2"
                crumbs={[
                  { label: "Commanders", href: "/commanders" },
                  { label: indexLetterLabel(letter), href: commandersLetterHref(letter) },
                ]}
              />
              <h1 id="commander-heading" className={`${PAGE_TITLE} text-balance`}>
                {names}
              </h1>
              <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <ColorIdentity identity={identity} />
                Commander (EDH) deck stats
              </p>
            </div>
            {key.confidence !== "full" && (
              <p className="max-w-prose text-sm">{fewDecksPhrase(key)}, so these rankings can still shift as more decks come in.</p>
            )}
            {/* The commander page's main action, the wax seal: build this commander (or pair) a deck. */}
            <Link href={buildCommanderHref(slug)} className={cn(SEAL_BUTTON, "w-fit")}>
              {buildCommanderLinkText(key.commanders)}
              <ArrowRight aria-hidden className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
            </Link>
          </header>

          {roleProfile.length > 0 && (
            <section aria-labelledby="roles-heading" className="flex flex-col gap-3 border-t border-seam pt-6">
              <h2 id="roles-heading" className={SECTION_TITLE}>
                Common deck stats
              </h2>
              {/* Each stat stands off a rule on the paper, not a raised tile: no paper on paper. */}
              <dl className="grid grid-cols-2 gap-y-3 sm:grid-cols-4">
                {roleProfile.map(({ tag, avgPerDeck }) => (
                  <div key={tag.id} className="border-l-2 border-seam px-3 py-1">
                    <dt className="text-sm text-muted-foreground">{tag.label}</dt>
                    <dd className="font-mono text-2xl">{avgPerDeck}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>
      </ArtHeader>

      {/* One sheet per card type, so a long page reads as a stack of papers. */}
      {top.groups.map((group) => (
        <Sheet padding="wide" key={group.category} aria-labelledby={`top-${group.category}`} className="flex flex-col gap-2">
          <h2 id={`top-${group.category}`} className={SECTION_TITLE}>
            {cardCategoryLabel[group.category]}
          </h2>
          <PocketGrid
            deferFaces
            zoomable
            label={`Most played ${cardCategoryLabel[group.category].toLowerCase()}`}
            items={group.suggestions.map((s) => ({
              card: s.card,
              href: `/card/${s.card.slug}`,
              caption: (
                <span className="flex flex-col items-start gap-0.5">
                  {s.card.gameChanger && <GameChangerBadge />}
                  {s.corpus && <RunRate rate={s.corpus.inclusionRate} />}
                </span>
              ),
              // Outside the pocket (a tap enlarges the card): the price buys it, through the affiliate link.
              footer: (
                <PriceLink
                  cardId={s.card.id}
                  name={s.card.name}
                  price={s.card.price}
                  productId={tcgplayerProductIds[s.card.id]}
                  placement="commanderPage"
                />
              ),
            }))}
          />
        </Sheet>
      ))}

      <Sheet as="footer" padding="note" className="flex flex-col gap-1 text-xs text-muted-foreground">
        {affiliateOn() && <p>{AFFILIATE_DISCLOSURE}</p>}
        <p>
          Decks: <SourceLinks topdeck={credits.topdeck} />. Updated {formatAsOf(computedAt)}
          {priceAsOf && `, prices ${formatAsOf(priceAsOf)}`}.
        </p>
      </Sheet>
    </article>
  );
}
