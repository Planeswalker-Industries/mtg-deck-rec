import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { seededRandom } from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import { connect, reserve } from '../lib/db';

// T145: the blind review. Two `eval:ranker --bracket-builds --also` panels (the same commanders built under two
// settings) become one page showing, per commander and bracket, only the cards one build has and the other lacks,
// the two sides shuffled by a seed. The key (which side is which) goes to its own file, never linked from the page.

/** Bracket 5 appears twice per commander and mode in a panel: switch on first, then off (ASKS in eval-bracket-builds). */
const LEGACY_FIVE_LABELS = ['5, switch on', '5, switch off'] as const;

/** A fair coin: the share of draws that put side A on the left. */
const LEFT_SHARE = 0.5;

/** One decklist of a panel: the commander, the ask (`3`, `5, switch off`), the mode, and every card with its count. */
export interface PanelBuild {
  commander: string;
  ask: string;
  mode: string;
  commanders: string[];
  cards: Map<string, number>;
}

/** Reads a bracket-builds panel. Older panels label both bracket 5 sections `5`; their order names them. */
export function parsePanel(text: string): PanelBuild[] {
  const builds: PanelBuild[] = [];
  const fives = new Map<string, number>();
  let current: PanelBuild | null = null;
  let part: 'commanders' | 'cards' | 'done' = 'done';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('## ')) {
      const [commander, ask, mode] = line
        .slice(3)
        .split(' | ')
        .map((s) => s.trim());
      if (!commander || !ask || !mode) throw new Error(`Panel header without commander, bracket and mode: ${line}`);
      let label = ask;
      if (ask === '5') {
        const key = commander + '|' + mode;
        const seen = fives.get(key) ?? 0;
        label = LEGACY_FIVE_LABELS[seen] ?? ask;
        fives.set(key, seen + 1);
      }
      current = { commander, ask: label, mode, commanders: [], cards: new Map() };
      builds.push(current);
      part = 'commanders';
      continue;
    }
    if (!current || part === 'done') continue;
    if (line === '') {
      part = part === 'commanders' ? 'cards' : 'done';
      continue;
    }
    const match = /^(\d+) (.+)$/.exec(line);
    if (!match) throw new Error(`Panel line is not "<count> <name>": ${line}`);
    const name = match[2]!;
    if (part === 'commanders') current.commanders.push(name);
    else current.cards.set(name, (current.cards.get(name) ?? 0) + Number(match[1]));
  }
  return builds;
}

/** The cards one build has more copies of than the other, with how many more. */
export function onlyIn(build: Map<string, number>, other: Map<string, number>): { name: string; count: number }[] {
  const out: { name: string; count: number }[] = [];
  for (const [name, count] of build) {
    const extra = count - (other.get(name) ?? 0);
    if (extra > 0) out.push({ name, count: extra });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export interface ReviewPair {
  number: number;
  commander: string;
  commanders: string[];
  ask: string;
  a: { name: string; count: number }[];
  b: { name: string; count: number }[];
  /** Which input sits on side A. */
  aIs: 'left' | 'right';
}

/** Pairs the two panels' builds for each commander (name prefix) and ask, in that order, sides shuffled by the seed. */
export function reviewPairs(
  left: PanelBuild[],
  right: PanelBuild[],
  { commanders, asks, mode, seed }: { commanders: string[]; asks: string[]; mode: string; seed: number },
): ReviewPair[] {
  const random = seededRandom(seed);
  const find = (builds: PanelBuild[], prefix: string, ask: string, side: string) => {
    const found = builds.filter((b) => b.commander.startsWith(prefix) && b.ask === ask && b.mode === mode);
    if (found.length !== 1)
      throw new Error(`The ${side} panel has ${found.length} builds for ${prefix} at ${ask} (${mode}); expected one.`);
    return found[0]!;
  };
  const pairs: ReviewPair[] = [];
  for (const prefix of commanders)
    for (const ask of asks) {
      const l = find(left, prefix, ask, 'left');
      const r = find(right, prefix, ask, 'right');
      const aIs = random() < LEFT_SHARE ? 'left' : 'right';
      const [a, b] = aIs === 'left' ? [l, r] : [r, l];
      pairs.push({
        number: pairs.length + 1,
        commander: l.commander,
        commanders: l.commanders,
        ask,
        a: onlyIn(a.cards, b.cards),
        b: onlyIn(b.cards, a.cards),
        aIs,
      });
    }
  return pairs;
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** `5, switch off` → `bracket 5, Tournament switch off`. */
const askTitle = (ask: string) => 'bracket ' + ask.replace('switch', 'Tournament switch');

/** The review page. `image` gives a card's Scryfall `normal` image, or undefined for a name the catalog lacks. */
export function reviewHtml(pairs: ReviewPair[], image: (name: string) => string | undefined, title: string): string {
  const card = ({ name, count }: { name: string; count: number }) => {
    const src = image(name);
    const label = (count > 1 ? `${count}× ` : '') + name;
    return `<figure>${src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(label)}" loading="lazy">` : `<div class="missing">${escapeHtml(name)}</div>`}${count > 1 ? `<figcaption>${count}×</figcaption>` : ''}</figure>`;
  };
  const side = (letter: string, cards: { name: string; count: number }[]) =>
    `<div class="side"><h3>Only in ${letter} <span>(${cards.reduce((n, c) => n + c.count, 0)} cards)</span></h3><div class="grid">${cards.map(card).join('')}</div></div>`;
  const sections = pairs.map((p) => {
    const head = `<h2>${p.number}. ${escapeHtml(p.commander)}, ${escapeHtml(askTitle(p.ask))}</h2>`;
    const commanderImages = p.commanders.map((name) => card({ name, count: 1 })).join('');
    const identical = p.a.length === 0 && p.b.length === 0;
    const body = identical
      ? `<p class="same">Both builds are the same deck. This pair counts for neither side.</p>`
      : `<div class="sides">${side('A', p.a)}${side('B', p.b)}</div>
<fieldset><legend>Better deck</legend>${['A', 'B', 'No preference']
          .map((v) => `<label><input type="radio" name="p${p.number}" value="${v}"> ${v}</label>`)
          .join('')}</fieldset>`;
    return `<section><div class="head"><div class="commander">${commanderImages}</div>${head}</div>${body}</section>`;
  });
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{font-family:system-ui,sans-serif;background:#f6f1e7;color:#2b2118;margin:0 auto;padding:.5rem;max-width:72rem}
section{background:#fffdf8;border:1px solid #d9cdb8;padding:.75rem;margin:1rem 0}
.head{display:flex;gap:1rem;align-items:center}.commander figure{width:6rem;margin:0}
h2{font-size:1.25rem;margin:0}h3{font-size:1rem;margin:.5rem 0}h3 span{font-weight:400;color:#6b5d4f}
.sides{display:grid;grid-template-columns:1fr;gap:1rem}@media(min-width:48rem){.sides{grid-template-columns:1fr 1fr}}
.side{border-top:2px solid #d9cdb8}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.5rem}@media(min-width:36rem){.grid{grid-template-columns:repeat(auto-fill,minmax(8rem,1fr))}}
figure{margin:0;position:relative}img{width:100%;border-radius:4.5%;display:block}
figcaption{position:absolute;top:.25rem;left:.25rem;background:#2b2118;color:#fff;padding:0 .4rem;border-radius:.25rem}
.missing{aspect-ratio:488/680;border:1px dashed #6b5d4f;display:flex;align-items:center;justify-content:center;text-align:center;padding:.5rem}
fieldset{border:none;padding:.5rem 0 0;display:flex;gap:1.5rem;flex-wrap:wrap}label{min-height:44px;display:flex;align-items:center;gap:.4rem}
.same{font-style:italic}#picks{width:100%;font:inherit;padding:.5rem;box-sizing:border-box}
</style></head><body>
<h1>${escapeHtml(title)}</h1>
<p>Each pair is one commander built twice under two settings. Only the cards that differ are shown. Pick the deck you would rather play; the sides are shuffled for every pair.</p>
${sections.join('\n')}
<section><h2>Your picks</h2><p>Copy this line back into the chat.</p><input id="picks" readonly></section>
<script>
const update=()=>{document.getElementById('picks').value=[...document.querySelectorAll('fieldset')].map(f=>{const c=f.querySelector('input:checked');const n=c?c.name.slice(1):f.querySelector('input').name.slice(1);return n+':'+(c?c.value:'?')}).join(' ')};
document.addEventListener('change',update);update();
</script>
</body></html>
`;
}

interface ReviewOptions {
  left: string;
  right: string;
  leftLabel: string;
  rightLabel: string;
  commanders: string[];
  asks: string[];
  mode: string;
  seed: number;
  name: string;
}

/** Writes MTG_DATA_DIR/reviews/<name>.html and <name>.key.json. Card images come from the local catalog. */
export async function reviewBuilds(options: ReviewOptions): Promise<void> {
  const pairs = reviewPairs(parsePanel(readFileSync(options.left, 'utf8')), parsePanel(readFileSync(options.right, 'utf8')), options);
  const names = [...new Set(pairs.flatMap((p) => [...p.commanders, ...p.a.map((c) => c.name), ...p.b.map((c) => c.name)]))];
  const sql = connect();
  const db = await reserve(sql);
  let images: Map<string, string>;
  try {
    const rows = await db<{ name: string; normal: string | null }[]>`
      select name, images->'front'->>'normal' as normal from public.cards where name = any(${names}) and deleted_at is null`;
    images = new Map(rows.flatMap((r) => (r.normal ? [[r.name, r.normal] as const] : [])));
  } finally {
    db.release();
    await sql.end();
  }
  const missing = names.filter((n) => !images.has(n));
  if (missing.length > 0) console.warn(`eval:review-builds: no image for ${missing.join(', ')}.`);
  const dir = path.join(DATA_DIR, 'reviews');
  mkdirSync(dir, { recursive: true });
  const page = path.join(dir, `${options.name}.html`);
  const keyFile = path.join(dir, `${options.name}.key.json`);
  writeFileSync(
    page,
    reviewHtml(pairs, (n) => images.get(n), 'Which build would you rather play?'),
  );
  const label = (side: 'left' | 'right') => (side === 'left' ? options.leftLabel : options.rightLabel);
  writeFileSync(
    keyFile,
    JSON.stringify(
      {
        seed: options.seed,
        left: { file: options.left, label: options.leftLabel },
        right: { file: options.right, label: options.rightLabel },
        mode: options.mode,
        pairs: pairs.map((p) => ({
          number: p.number,
          commander: p.commander,
          ask: p.ask,
          identical: p.a.length === 0 && p.b.length === 0,
          A: label(p.aIs),
          B: label(p.aIs === 'left' ? 'right' : 'left'),
          changed: p.a.reduce((n, c) => n + c.count, 0),
        })),
      },
      null,
      2,
    ),
  );
  console.log(`eval:review-builds: ${pairs.length} pairs → ${page} (key: ${keyFile}).`);
}
