import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { DATA_DIR } from '../lib/config';
import { connect } from '../lib/db';

/**
 * The blind side-by-side review's page (T119, Task 5): one self-contained HTML file beside the review's JSON, every card
 * shown by its image (the owner judges cards by sight, not by name). Image URLs come from the `images` column of the
 * catalog the snapshot was taken from (a hosted snapshot: run with `--env-file=.env.hosted.readonly`, since the local
 * catalog lacks cards newer than its last pull), hotlinked from Scryfall's image CDN; Scryfall's API is never called per
 * card. The page holds third-party decklists,
 * so it stays under MTG_DATA_DIR, never the repo.
 */

/** Type groups the visible deck is sorted into, in this order (a card joins its first match); lands last. */
const TYPE_ORDER = ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land'] as const;

interface ReviewDeck {
  n: number;
  band: string;
  commanders: number[];
  visible: number[];
  A: number[];
  B: number[];
}

interface ReviewFile {
  run: string;
  snapshot: string;
  half: string;
  top: number;
  hidden: number;
  decks: ReviewDeck[];
}

interface CardView {
  name: string;
  image: string | null;
  order: number;
  manaValue: number;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

async function loadCards(ids: readonly number[]): Promise<Map<number, CardView>> {
  const sql = connect();
  try {
    const rows = await sql<{ id: number; name: string; type_line: string; mana_value: number; image: string | null }[]>`
      select id, name, type_line, mana_value, images -> 'front' ->> 'normal' as image
      from public.cards
      where id = any(${[...ids]}::int[])
    `;
    return new Map(
      rows.map((r) => {
        const front = r.type_line.split('//')[0] ?? r.type_line;
        const order = TYPE_ORDER.findIndex((t) => front.includes(t));
        return [r.id, { name: r.name, image: r.image, order: order === -1 ? TYPE_ORDER.length : order, manaValue: r.mana_value }];
      }),
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

function cardHtml(cards: ReadonlyMap<number, CardView>, id: number, className: string, extra = ''): string {
  const card = cards.get(id);
  const name = escapeHtml(card?.name ?? `card ${id}`);
  const image = card?.image
    ? `<img src="${escapeHtml(card.image)}" alt="${name}" title="${name}" loading="lazy" decoding="async">`
    : `<span class="missing">${name}</span>`;
  return `<figure class="${className}"${extra}>${image}</figure>`;
}

function deckHtml(deck: ReviewDeck, cards: ReadonlyMap<number, CardView>, total: number, hidden: number): string {
  const visible = [...deck.visible].sort((a, b) => {
    const x = cards.get(a);
    const y = cards.get(b);
    return (
      (x?.order ?? TYPE_ORDER.length) - (y?.order ?? TYPE_ORDER.length) ||
      (x?.manaValue ?? 0) - (y?.manaValue ?? 0) ||
      (x?.name ?? '').localeCompare(y?.name ?? '')
    );
  });
  const both = new Set(deck.A.filter((id) => deck.B.includes(id)));
  const list = (label: string, ids: readonly number[]) =>
    `<div class="list"><h3>List ${label}</h3><div class="grid list-grid">${ids
      .map((id) => cardHtml(cards, id, both.has(id) ? 'card shared' : 'card'))
      .join('')}</div></div>`;
  return `<section class="deck" id="deck-${deck.n}" data-n="${deck.n}">
  <h2>Deck ${deck.n} of ${total} <span class="band">${escapeHtml(deck.band)} band</span></h2>
  <div class="top">
    <div class="commanders">${deck.commanders.map((id) => cardHtml(cards, id, 'card commander')).join('')}</div>
    <div class="visible">
      <h3>The deck (${visible.length} cards, ${hidden} hidden)</h3>
      <div class="grid deck-grid">${visible.map((id) => cardHtml(cards, id, 'card')).join('')}</div>
    </div>
  </div>
  <p class="ask">Which list would you rather add from? ${both.size} of ${deck.A.length} cards are in both lists and show faded.</p>
  <div class="lists">${list('A', deck.A)}${list('B', deck.B)}</div>
  <div class="choices" role="group" aria-label="Deck ${deck.n}: your pick">
    <button type="button" data-pick="A">A is better</button>
    <button type="button" data-pick="same">About the same</button>
    <button type="button" data-pick="B">B is better</button>
  </div>
</section>`;
}

const STYLE = `
*{box-sizing:border-box}
body{margin:0;font:16px/1.45 system-ui,sans-serif;background:#efe8da;color:#2b2118}
header{position:sticky;top:0;z-index:2;background:#2b2118;color:#f4ecdc;padding:.6rem 1rem;display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center}
header h1{font-size:1.1rem;margin:0}
header .progress{font-variant-numeric:tabular-nums}
header button{min-height:44px;padding:0 1rem;border:2px solid #f4ecdc;background:#f4ecdc;color:#2b2118;font:inherit;font-weight:700;cursor:pointer}
header .copied{font-size:.9rem}
main{max-width:1280px;margin:0 auto;padding:1rem}
.intro{background:#fbf7ef;padding:1rem;margin-bottom:1rem}
.intro p{margin:.3rem 0}
textarea{width:100%;min-height:8rem;font:14px/1.4 ui-monospace,monospace}
.deck{background:#fbf7ef;padding:1rem;margin-bottom:1.5rem}
.deck h2{margin:0 0 .75rem;font-size:1.3rem}
.deck h3{margin:.25rem 0 .5rem;font-size:1rem}
.band{font-weight:400;color:#6b5a48;margin-left:.5rem}
.top{display:flex;gap:1rem;align-items:flex-start}
.commanders{flex:0 0 240px;display:flex;flex-direction:column;gap:.5rem}
.visible{flex:1;min-width:0}
.grid{display:grid;gap:4px}
.deck-grid{grid-template-columns:repeat(auto-fill,minmax(68px,1fr))}
.lists{display:grid;grid-template-columns:1fr 1fr;gap:1.5rem;margin-top:.5rem}
.list-grid{grid-template-columns:repeat(auto-fill,minmax(110px,1fr))}
.card{margin:0}
.card img{display:block;width:100%;height:auto;aspect-ratio:488/680;border-radius:4.5%;background:#d9cfbd}
.card.shared{opacity:.35}
.missing{display:flex;align-items:center;justify-content:center;aspect-ratio:488/680;background:#d9cfbd;font-size:.75rem;text-align:center;padding:4px}
.ask{margin:1rem 0 .25rem;color:#6b5a48}
.choices{display:flex;gap:.5rem;flex-wrap:wrap;margin-top:1rem}
.choices button{min-height:48px;flex:1 1 9rem;font:inherit;font-weight:700;border:2px solid #3b2a1c;background:transparent;color:#3b2a1c;cursor:pointer}
.choices button[aria-pressed=true]{background:#3b2a1c;color:#fbf7ef}
.deck.done{outline:3px solid #2f6b3a;outline-offset:-3px}
@media (max-width:760px){
  main{padding:0}
  .top{flex-direction:column}
  .commanders{flex:none;width:100%;flex-direction:row}
  .commanders .card{flex:1;max-width:240px}
  .lists{grid-template-columns:1fr}
  .list-grid{grid-template-columns:repeat(4,1fr)}
  .deck-grid{grid-template-columns:repeat(auto-fill,minmax(56px,1fr))}
}
`;

function script(run: string, total: number): string {
  return `
const KEY = ${JSON.stringify(`spellchasm-review:${run}`)};
const TOTAL = ${total};
const picks = (() => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } })();
function render() {
  for (const deck of document.querySelectorAll('.deck')) {
    const pick = picks[deck.dataset.n];
    deck.classList.toggle('done', Boolean(pick));
    for (const b of deck.querySelectorAll('[data-pick]')) b.setAttribute('aria-pressed', String(b.dataset.pick === pick));
  }
  document.getElementById('progress').textContent = Object.keys(picks).length + ' of ' + TOTAL + ' marked';
}
document.addEventListener('click', (event) => {
  const b = event.target.closest('[data-pick]');
  if (!b) return;
  const n = b.closest('.deck').dataset.n;
  if (picks[n] === b.dataset.pick) delete picks[n]; else picks[n] = b.dataset.pick;
  localStorage.setItem(KEY, JSON.stringify(picks));
  render();
});
function results() {
  const lines = [${JSON.stringify(`review ${run}`)}];
  for (let n = 1; n <= TOTAL; n++) lines.push(n + ' ' + (picks[n] || '-'));
  return lines.join('\\n');
}
document.getElementById('copy').addEventListener('click', async () => {
  const text = results();
  const out = document.getElementById('results');
  out.value = text;
  out.hidden = false;
  const note = document.getElementById('copied');
  try { await navigator.clipboard.writeText(text); note.textContent = 'Copied. Paste it back in the chat.'; }
  catch { note.textContent = 'Copy the text below and paste it back in the chat.'; out.select(); }
});
render();
`;
}

export async function reviewPage(from: string): Promise<void> {
  const file = path.resolve(from);
  const inside = file.toLowerCase().startsWith(path.resolve(DATA_DIR).toLowerCase() + path.sep);
  if (!inside)
    throw new Error(`eval:review-page reads and writes under MTG_DATA_DIR (${DATA_DIR}): the review holds third-party decklists.`);
  const review = JSON.parse(readFileSync(file, 'utf8')) as ReviewFile;
  const ids = new Set<number>();
  for (const d of review.decks) for (const id of [...d.commanders, ...d.visible, ...d.A, ...d.B]) ids.add(id);
  const cards = await loadCards([...ids]);
  const missing = [...ids].filter((id) => !cards.get(id)?.image).length;
  const total = review.decks.length;
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Blind review ${escapeHtml(review.run)}</title>
<style>${STYLE}</style>
</head>
<body>
<header>
  <h1>Blind review</h1>
  <span class="progress" id="progress"></span>
  <button type="button" id="copy">Copy results</button>
  <span class="copied" id="copied" aria-live="polite"></span>
</header>
<main>
  <div class="intro">
    <p>${total} decks, each with ${review.hidden} nonland cards hidden. Two recommenders each suggest ${review.top} cards to add.
    For each deck, pick the list you'd rather add from, or "About the same". A and B change sides from deck to deck.</p>
    <p>Cards in both lists show faded. Your picks stay in this browser; "Copy results" gives one line per deck to paste back.</p>
    <p>Run ${escapeHtml(review.run)}, ${escapeHtml(review.half)} half. Card images: Scryfall.</p>
    <textarea id="results" hidden readonly aria-label="Results"></textarea>
  </div>
  ${review.decks.map((d) => deckHtml(d, cards, total, review.hidden)).join('\n')}
</main>
<script>${script(review.run, total)}</script>
</body>
</html>
`;
  const out = file.replace(/\.json$/, '.html');
  writeFileSync(out, html);
  console.log(`eval:review-page: ${total} decks, ${ids.size} cards (${missing} without an image) in ${out}.`);
}
