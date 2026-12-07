import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sample, seededRandom } from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import { connect } from '../lib/db';
import { frontIsLand, seedFor } from './eval-holdout';

/**
 * The blind reviews of collection builds (T122, Task 7): pairs of builds from the same real collection and commander,
 * two arms side by side under the letters A and B in a seeded order, for the owner to judge from card images. The page
 * names no collection and no arm; the key that maps A and B back to the arms is a separate file beside it. Both stay
 * under MTG_DATA_DIR/reports.
 */

/** Pairs per review: the ship rule reads "at least 6 of 10". */
export const REVIEW_PAIRS = 10;
/** Pair draws and sides come from the seed under this salt and the review's id, so every run draws the same. */
const REVIEW_SALT = 'collection-review';
/** A side is A when the draw falls under this: a fair coin. */
const COIN = 0.5;

/** One build as the page needs it: its nonbasic cards (nonbasic lands included), basic lands and open slots. */
export interface ReviewDeck {
  nonbasic: number[];
  basics: number;
  open: number;
}

/** A collection build under every arm: the same collection and commander. */
export interface ReviewBuild {
  /** The collection's neutral name; kept in the key, never on the page. */
  collection: string;
  key: string;
  commanderIds: number[];
  arms: Record<string, ReviewDeck>;
}

export interface Review {
  id: string;
  left: string;
  right: string;
}

export interface ReviewPair {
  build: ReviewBuild;
  /** The arm shown as A and as B. */
  a: string;
  b: string;
}

const sameCards = (x: ReviewDeck, y: ReviewDeck) =>
  x.nonbasic.length === y.nonbasic.length && x.nonbasic.every((id) => y.nonbasic.includes(id));

/**
 * Up to `count` pairs for a review: builds where the two arms differ, drawn in a seeded order that takes one build per
 * collection before a second from any, so no collection outweighs the rest; each pair's sides from a seeded coin.
 */
export function chooseReviewPairs(builds: readonly ReviewBuild[], review: Review, count: number, seed: number): ReviewPair[] {
  const random = seededRandom(seedFor(seed, REVIEW_SALT, review.id));
  const differing = builds.filter((b) => !sameCards(b.arms[review.left]!, b.arms[review.right]!));
  const order = sample(differing, differing.length, random);
  const seen = new Map<string, number>();
  const ranked = order
    .map((build, i) => {
      const round = seen.get(build.collection) ?? 0;
      seen.set(build.collection, round + 1);
      return { build, round, i };
    })
    .sort((x, y) => x.round - y.round || x.i - y.i)
    .slice(0, count);
  return ranked.map(({ build }) =>
    random() < COIN ? { build, a: review.left, b: review.right } : { build, a: review.right, b: review.left },
  );
}

export interface ReviewCard {
  name: string;
  typeLine: string;
  manaValue: number;
  image: string | null;
}

/** Type groups in page order; a card goes in the first its front face's type line names (lands by `frontIsLand`). */
const TYPE_GROUPS = ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land', 'Other'] as const;

function typeGroup(card: ReviewCard): (typeof TYPE_GROUPS)[number] {
  if (frontIsLand(card.typeLine)) return 'Land';
  const front = card.typeLine.split(' // ')[0] ?? card.typeLine;
  return TYPE_GROUPS.find((t) => new RegExp(`\\b${t}\\b`).test(front)) ?? 'Other';
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The blind review page: both reviews, the brief, and the copy-back lines. */
export function reviewPageHtml(
  reviews: readonly { review: Review; pairs: readonly ReviewPair[] }[],
  cardOf: (id: number) => ReviewCard,
): string {
  const figure = (id: number) => {
    const card = cardOf(id);
    return card.image
      ? `<img loading="lazy" src="${escape(card.image)}" alt="${escape(card.name)}" title="${escape(card.name)}">`
      : `<div class="noimg">${escape(card.name)}</div>`;
  };
  const grouped = (ids: readonly number[]) => {
    const groups = new Map<string, number[]>();
    for (const id of ids) {
      const g = typeGroup(cardOf(id));
      groups.set(g, [...(groups.get(g) ?? []), id]);
    }
    return TYPE_GROUPS.filter((g) => groups.has(g))
      .map((g) => {
        const sorted = groups
          .get(g)!
          .sort((x, y) => cardOf(x).manaValue - cardOf(y).manaValue || cardOf(x).name.localeCompare(cardOf(y).name));
        return `<h5>${g} (${sorted.length})</h5><div class="grid">${sorted.map(figure).join('')}</div>`;
      })
      .join('');
  };
  const sections = reviews.map(({ review, pairs }, r) => {
    const items = pairs.map((pair, i) => {
      const a = pair.build.arms[pair.a]!;
      const b = pair.build.arms[pair.b]!;
      const inB = new Set(b.nonbasic);
      const inA = new Set(a.nonbasic);
      const shared = a.nonbasic.filter((id) => inB.has(id));
      const side = (letter: string, deck: ReviewDeck, only: number[]) =>
        `<div class="side"><h4>Build ${letter} <span>${only.length} cards only here · ${deck.basics} basic lands${deck.open ? ` · ${deck.open} slots open` : ''}</span></h4>${grouped(only)}</div>`;
      const name = `${review.id}-${i + 1}`;
      return `<article>
  <h3>Pair ${i + 1}</h3>
  <div class="commander">${pair.build.commanderIds.map(figure).join('')}</div>
  <div class="sides">${side(
    'A',
    a,
    a.nonbasic.filter((id) => !inB.has(id)),
  )}${side(
    'B',
    b,
    b.nonbasic.filter((id) => !inA.has(id)),
  )}</div>
  <details><summary>In both builds (${shared.length} cards)</summary>${grouped(shared)}</details>
  <fieldset><legend>Stronger deck that fits the commander's plan</legend>
    <label><input type="radio" name="${name}" value="A"> A</label>
    <label><input type="radio" name="${name}" value="B"> B</label>
    <label><input type="radio" name="${name}" value="even"> even</label>
  </fieldset>
</article>`;
    });
    return `<section data-review="${review.id}" data-pairs="${pairs.length}">
<h2>Review ${r + 1} <span>${pairs.length} pairs</span></h2>
${items.join('\n')}
</section>`;
  });

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Collection builds · blind review</title>
<style>
  body { font: 15px/1.45 system-ui, sans-serif; margin: 0; background: #f4efe4; color: #2b2118; }
  header, article, footer, h2 { max-width: 1280px; margin: 16px auto; padding: 16px 20px; box-sizing: border-box; }
  header, article, footer { background: #fffaf0; border: 1px solid #d8ccb4; }
  h1 { margin: 0 0 6px; font-size: 22px; } h2 { font-size: 20px; padding-bottom: 0; } h3 { margin: 0 0 8px; font-size: 18px; }
  h2 span, h4 span { color: #7a6a55; font-weight: normal; font-size: 13px; }
  h4 { margin: 0 0 4px; font-size: 16px; } h5 { margin: 10px 0 4px; font-size: 13px; color: #5a4a35; }
  .commander { display: flex; gap: 8px; margin-bottom: 12px; } .commander img, .commander .noimg { width: 200px; max-width: 45%; }
  .sides { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 20px; }
  .side + .side { border-left: 1px solid #d8ccb4; padding-left: 20px; }
  .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
  img { width: 100%; border-radius: 4.75% / 3.5%; display: block; }
  .noimg { aspect-ratio: 488 / 680; display: grid; place-items: center; background: #e9e0cf; text-align: center; padding: 6px; font-size: 12px; }
  details { margin-top: 14px; border-top: 1px solid #d8ccb4; padding-top: 8px; } summary { cursor: pointer; font-weight: 600; padding: 8px 0; }
  details .grid { grid-template-columns: repeat(8, minmax(0, 1fr)); }
  fieldset { border: 1px solid #d8ccb4; margin-top: 14px; display: flex; gap: 24px; } label { padding: 10px 4px; cursor: pointer; font-size: 16px; }
  textarea { width: 100%; height: 70px; font: 13px monospace; box-sizing: border-box; }
  button { font-size: 16px; padding: 10px 18px; }
  @media (max-width: 800px) { .sides { grid-template-columns: minmax(0, 1fr); } .side + .side { border-left: 0; padding-left: 0; border-top: 1px solid #d8ccb4; padding-top: 12px; }
    .grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } details .grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } .commander img, .commander .noimg { width: 45%; } }
</style></head><body>
<header><h1>Collection builds · blind review</h1>
<p>Each pair is two decks Spell Chasm built from the same real collection for the same commander, owned cards only. The commander is on top;
each side shows the cards only its build plays, by card type, and the cards both builds play are folded underneath. Sides are shuffled per pair.</p>
<p><b>Pick the stronger deck that fits the commander's plan.</b> No card should be in only because it shares a set with other cards. A rarely
played card isn't marked down for being rare when it otherwise fits. Pick A, B, or even.</p>
<p>${reviews.map(({ review, pairs }, r) => `Review ${r + 1}: ${pairs.length} pairs`).join('; ')}. The lines at the bottom fill in as you go: copy them back.</p></header>
${sections.join('\n')}
<footer><h3>Copy these lines back</h3><textarea id="out" readonly></textarea>
<p><button id="copy">Copy</button> <span id="count"></span></p></footer>
<script>
  const out = document.getElementById('out');
  const reviews = [...document.querySelectorAll('section[data-review]')].map((s) => ({ id: s.dataset.review, pairs: Number(s.dataset.pairs) }));
  function update() {
    let done = 0, total = 0;
    out.value = reviews.map(({ id, pairs }) => {
      const picks = [];
      for (let i = 1; i <= pairs; i++) {
        total++;
        const c = document.querySelector('input[name="' + id + '-' + i + '"]:checked');
        if (c) { done++; picks.push(i + '=' + c.value); }
      }
      return id + ': ' + picks.join(' ');
    }).join('\\n');
    document.getElementById('count').textContent = done + ' of ' + total + ' pairs picked';
  }
  document.addEventListener('change', update);
  document.getElementById('copy').onclick = () => navigator.clipboard.writeText(out.value);
  update();
</script></body></html>
`;
}

/**
 * Draws both reviews' pairs, reads card images from the local database (card ids match the hosted snapshot), and writes
 * the page and its key. `suffix` keeps a development run's page apart from the final one. Returns the page's path.
 */
export async function runReviewPage({
  builds,
  reviews,
  seed,
  card,
  suffix,
}: {
  builds: readonly ReviewBuild[];
  reviews: readonly Review[];
  seed: number;
  card: (id: number) => { name: string; typeLine: string; manaValue: number };
  suffix: string;
}): Promise<string> {
  const drawn = reviews.map((review) => ({ review, pairs: chooseReviewPairs(builds, review, REVIEW_PAIRS, seed) }));
  const ids = [
    ...new Set(
      drawn.flatMap((d) => d.pairs.flatMap((p) => [...p.build.commanderIds, ...Object.values(p.build.arms).flatMap((a) => a.nonbasic)])),
    ),
  ];
  const sql = connect();
  try {
    const rows = await sql<{ id: number; image: string | null }[]>`
      select id, images->'front'->>'normal' as image from public.cards where id = any(${ids})`;
    const images = new Map(rows.map((r) => [r.id, r.image]));
    const html = reviewPageHtml(drawn, (id) => ({ ...card(id), image: images.get(id) ?? null }));
    const key = drawn.map(({ review, pairs }) => ({
      review: review.id,
      pairs: pairs.map((p, i) => ({ pair: i + 1, A: p.a, B: p.b, collection: p.build.collection, commander: p.build.key })),
    }));
    const dir = path.join(DATA_DIR, 'reports');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `collection-builds-review${suffix}.html`);
    writeFileSync(file, html);
    writeFileSync(path.join(dir, `collection-builds-review${suffix}-key.json`), JSON.stringify(key, null, 2));
    return file;
  } finally {
    await sql.end();
  }
}
