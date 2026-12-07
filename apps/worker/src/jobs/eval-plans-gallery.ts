import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { maskToIdentity } from '@mtg/core/commander';
import { colourRate, sample, seededRandom, type CommanderMixes, type PlanCache, type PlanModel, type PlanSplit } from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import { connect } from '../lib/db';
import type { EvalDeck } from './eval-holdout';
import { armName, loadPlanCache, playDistribution, type PlanArm } from './eval-plans';

/**
 * The plan gallery (T122, Task 3): a static page that shows a sample of fitted plans as cards, for the owner to judge
 * whether each reads as a Commander strategy. Aggregates only: a plan's signature cards and the commanders whose decks
 * lean on it most, never a decklist.
 *
 * A plan is shown by **colour slice**: its cards a deck of one colour identity can play, with that identity's commanders.
 * A deck never pays for a plan's cards outside its colours, so one plan slot can hold unrelated strategies in different
 * colours (plan 11 of the K = 100 fit is enchantress in green-white and go-wide burn in mono-red); each slice is judged
 * on its own.
 */

/** Plans on the page: the plan's gate reads 30. */
export const GALLERY_PLANS = 30;
/** A signature card is played at least twice as often by the plan's decks as by typical decks of their colours: the
 * plan's own cards, not the staples every plan shares (lift about 1). */
const GALLERY_MIN_LIFT = 2;
/** Card images per plan. */
const GALLERY_CARDS = 12;
/** A plan's label is read from its top 50 signature cards, as the intrinsic tag check reads them. */
const LABEL_TOP_CARDS = 50;
/** Tags in a plan's label. */
const LABEL_TAGS = 3;
/** A tag must be on at least this many of those cards to name the plan: fewer is a coincidence, not a theme. */
const LABEL_MIN_CARDS = 3;
/** Commanders listed per plan. */
const GALLERY_COMMANDERS = 6;
/** Commanders need this many base decks to be listed: a commander with a handful of decks can lean on any plan. */
const GALLERY_MIN_COMMANDER_DECKS = 20;
/** Colour slices shown per plan: its two largest show whether the slot holds one strategy or several. */
const GALLERY_SLICES = 2;
/** A second slice is shown only when it holds at least this share of the plan's mass: smaller ones are a few decks. */
const GALLERY_MIN_SLICE_SHARE = 0.1;
const PERCENT = 100;

export interface GalleryAssets {
  names: ReadonlyMap<number, string>;
  /** Card id → its front image (Scryfall `normal`). */
  images: ReadonlyMap<number, string>;
  /** Functional tag label by tag index. */
  tagLabels: readonly string[];
  cardTags: ReadonlyMap<number, readonly number[]>;
  /** Commander key → its commanders' names. */
  commanderNames: ReadonlyMap<string, string>;
  /** Each card's share of all plays in the base decks. */
  overall: ReadonlyMap<number, number>;
  /** Card id → its colour identity (bits). */
  cardIdentity: ReadonlyMap<number, number>;
}

/** A plan's signature cards in one colour identity, most-played first: kept cards a deck of those colours can play,
 * with lift of at least 2, by expected rate in the plan's decks of those colours (lift × the colours' rate). */
export function signatureCards(
  model: PlanModel,
  plan: number,
  identity: number,
  cardIdentity: ReadonlyMap<number, number>,
): { card: number; lift: number }[] {
  const cards: { card: number; lift: number; rate: number }[] = [];
  for (let i = model.planStart[plan]!; i < model.planStart[plan + 1]!; i++) {
    const card = model.planCards[i]!;
    const lift = model.planLoadings[i]!;
    if (lift < GALLERY_MIN_LIFT || ((cardIdentity.get(card) ?? 0) & ~identity) !== 0) continue;
    cards.push({ card, lift, rate: lift * colourRate(model, identity, card) });
  }
  return cards
    .filter((c) => c.rate > 0)
    .sort((a, b) => b.rate - a.rate || a.card - b.card)
    .map(({ card, lift }) => ({ card, lift }));
}

/** Each tag's share of all plays: the baseline a plan's tags are compared with. */
export function tagBaseline(overall: ReadonlyMap<number, number>, cardTags: ReadonlyMap<number, readonly number[]>): Map<number, number> {
  const share = new Map<number, number>();
  for (const [card, p] of overall) for (const tag of cardTags.get(card) ?? []) share.set(tag, (share.get(tag) ?? 0) + p);
  return share;
}

/** Every tag on at least 3 of a plan's top 50 signature cards, by its rate there over its baseline share, highest first:
 * what the plan's label and the intrinsic tag-signature check both read. */
export function tagRatios(
  signature: readonly number[],
  cardTags: ReadonlyMap<number, readonly number[]>,
  baseline: ReadonlyMap<number, number>,
): { tag: number; ratio: number; cards: number }[] {
  const top = signature.slice(0, LABEL_TOP_CARDS);
  const counts = new Map<number, number>();
  for (const card of top) for (const tag of cardTags.get(card) ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts]
    .filter(([, n]) => n >= LABEL_MIN_CARDS)
    .map(([tag, n]) => ({ tag, cards: n, ratio: n / top.length / Math.max(baseline.get(tag) ?? 0, Number.EPSILON) }))
    .sort((a, b) => b.ratio - a.ratio || a.tag - b.tag);
}

/** A plan's label: the tags most over-represented among its top signature cards against their baseline share. */
export function planLabel(
  signature: readonly number[],
  cardTags: ReadonlyMap<number, readonly number[]>,
  baseline: ReadonlyMap<number, number>,
): { tag: number; ratio: number; cards: number }[] {
  return tagRatios(signature, cardTags, baseline).slice(0, LABEL_TAGS);
}

/** A plan's share of all the base decks' plan mass, and its colour slices: identities by their share of the plan's mass. */
export function planUsage(commanders: CommanderMixes, plan: number): { share: number; slices: { identity: number; share: number }[] } {
  let mass = 0;
  let decks = 0;
  const byIdentity = new Map<number, number>();
  for (const c of commanders.byCommander.values()) {
    const m = c.decks * c.mix[plan]!;
    mass += m;
    decks += c.decks;
    byIdentity.set(c.identity, (byIdentity.get(c.identity) ?? 0) + m);
  }
  const slices = [...byIdentity]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([identity, m]) => ({ identity, share: mass > 0 ? m / mass : 0 }));
  return { share: decks > 0 ? mass / decks : 0, slices };
}

const colourCount = (identity: number) => maskToIdentity(identity).length;

/** `count` plans by seed, spread over colour counts: a seeded order, then one plan from each colour count in turn. */
export function galleryPlans(model: PlanModel, commanders: CommanderMixes, count: number, seed: number): number[] {
  const order = sample(
    Array.from({ length: model.k }, (_, p) => p),
    model.k,
    seededRandom(seed),
  );
  const buckets = new Map<number, number[]>();
  for (const p of order) {
    const n = colourCount(planUsage(commanders, p).slices[0]?.identity ?? 0);
    buckets.set(n, [...(buckets.get(n) ?? []), p]);
  }
  const lists = [...buckets].sort((a, b) => a[0] - b[0]).map(([, list]) => list);
  const picked: number[] = [];
  while (picked.length < Math.min(count, model.k)) {
    for (const list of lists) if (list.length > 0 && picked.length < count) picked.push(list.shift()!);
  }
  return picked;
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colours = (identity: number) => maskToIdentity(identity) || 'C';

/** The gallery page. */
export function planGalleryHtml(cache: PlanCache, assets: GalleryAssets, name: string, seed: number): string {
  const { model, commanders } = cache;
  const baseline = tagBaseline(assets.overall, assets.cardTags);
  const plans = galleryPlans(model, commanders, GALLERY_PLANS, seed);
  const card = (id: number, lift: number) => {
    const cardName = assets.names.get(id) ?? `card ${id}`;
    const image = assets.images.get(id);
    return (
      `<figure>${image ? `<img loading="lazy" src="${escape(image)}" alt="${escape(cardName)}">` : `<div class="noimg">${escape(cardName)}</div>`}` +
      `<figcaption>${escape(cardName)} <span>×${lift.toFixed(1)}</span></figcaption></figure>`
    );
  };
  const sections = plans.map((p, i) => {
    const usage = planUsage(commanders, p);
    const slices = usage.slices.filter((s, n) => n < GALLERY_SLICES && (n === 0 || s.share >= GALLERY_MIN_SLICE_SHARE));
    const rows = slices.map(({ identity, share }) => {
      const signature = signatureCards(model, p, identity, assets.cardIdentity);
      const label = planLabel(
        signature.map((s) => s.card),
        assets.cardTags,
        baseline,
      );
      const tags = label.length
        ? label.map((l) => `${escape(assets.tagLabels[l.tag] ?? `tag ${l.tag}`)} <span>×${l.ratio.toFixed(1)}</span>`).join(' · ')
        : '<em>no tag stands out</em>';
      const leaders = [...commanders.byCommander]
        .filter(([, c]) => c.identity === identity && c.decks >= GALLERY_MIN_COMMANDER_DECKS)
        .sort((a, b) => b[1].mix[p]! - a[1].mix[p]! || (a[0] < b[0] ? -1 : 1))
        .slice(0, GALLERY_COMMANDERS);
      const commanderList = leaders.length
        ? leaders
            .map(
              ([key, c]) =>
                `<li>${escape(assets.commanderNames.get(key) ?? key)} <span>${(c.mix[p]! * PERCENT).toFixed(0)}% · ${c.decks} decks</span></li>`,
            )
            .join('')
        : `<li><em>no commander of these colours with ${GALLERY_MIN_COMMANDER_DECKS}+ decks</em></li>`;
      const slice = `${p}-${colours(identity)}`;
      return `<div class="slice" data-slice="${slice}"><h3>${colours(identity)} <span>${(share * PERCENT).toFixed(0)}% of this plan's mass</span></h3>
  <p class="tags">${tags}</p>
  <div class="row"><div class="cards">${signature
    .slice(0, GALLERY_CARDS)
    .map((s) => card(s.card, s.lift))
    .join('')}</div>
  <div class="side"><h4>Commanders of these colours leaning on it most</h4><ol>${commanderList}</ol>
  <fieldset><legend>Reads as</legend>
    <label><input type="radio" name="s${slice}" value="S"> a strategy</label>
    <label><input type="radio" name="s${slice}" value="M"> mixed</label>
    <label><input type="radio" name="s${slice}" value="C"> staples or colour</label>
  </fieldset></div></div></div>`;
    });
    return `<section>
  <h2>${i + 1}. Plan ${p} <span>${(usage.share * PERCENT).toFixed(1)}% of all plan mass · ${slices.length > 1 ? 'its two largest colour slices' : 'its largest colour slice'}</span></h2>
  ${rows.join('\n')}
</section>`;
  });

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Plan gallery · ${escape(name)}</title>
<style>
  body { font: 15px/1.45 system-ui, sans-serif; margin: 0; background: #f4efe4; color: #2b2118; }
  header, section, footer { max-width: 1280px; margin: 16px auto; padding: 16px 20px; background: #fffaf0; border: 1px solid #d8ccb4; }
  h1 { margin: 0 0 6px; font-size: 22px; }
  h2 { margin: 0; font-size: 18px; } h2 span, figcaption span, li span, .tags span { color: #7a6a55; font-weight: normal; font-size: 13px; }
  h3 { margin: 12px 0 2px; font-size: 16px; } h3 span { color: #7a6a55; font-weight: normal; font-size: 13px; } h4 { margin: 0 0 4px; font-size: 13px; }
  .slice + .slice { border-top: 1px solid #d8ccb4; margin-top: 12px; }
  .tags { margin: 4px 0 10px; }
  .row { display: flex; gap: 20px; align-items: flex-start; }
  .cards { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; flex: 1; }
  figure { margin: 0; } img { width: 100%; border-radius: 4.75% / 3.5%; display: block; }
  .noimg { aspect-ratio: 488 / 680; display: grid; place-items: center; background: #e9e0cf; text-align: center; padding: 6px; }
  figcaption { font-size: 12px; margin-top: 2px; }
  .side { width: 260px; flex: none; } ol { margin: 0 0 12px; padding-left: 20px; font-size: 13px; }
  fieldset { border: 1px solid #d8ccb4; } label { display: block; padding: 4px 0; cursor: pointer; }
  textarea { width: 100%; height: 60px; font: 13px monospace; }
  @media (max-width: 800px) { .row { flex-direction: column; } .side { width: auto; } .cards { grid-template-columns: repeat(3, 1fr); } }
</style></head><body>
<header><h1>Plan gallery · ${escape(name)}</h1>
<p>${plans.length} of ${model.k} plans, sampled by seed across colour counts. A deck can only play cards in its colours, so one plan can
hold different strategies in different colours: each plan is shown by <b>colour slice</b>, its largest one and the second when that holds at least
${GALLERY_MIN_SLICE_SHARE * PERCENT}% of its mass. A slice shows the ${GALLERY_CARDS} most-played <b>signature cards</b> a deck of those colours can play
(played at least ${GALLERY_MIN_LIFT}× as often by the plan's decks as by typical decks of their colours; ×N is that lift), the functional tags most
over-represented among its top ${LABEL_TOP_CARDS} signature cards (×N against their share of all plays), and the commanders of exactly those colours
(with at least ${GALLERY_MIN_COMMANDER_DECKS} decks) whose decks put the largest share on it. For each slice, pick whether it reads as a Commander
strategy, a mix of several, or just staples or a colour. The line at the bottom fills in as you go: copy it back.</p></header>
${sections.join('\n')}
<footer><h3>Copy this line back</h3><textarea id="out" readonly></textarea>
<p><button id="copy">Copy</button> <span id="count"></span></p></footer>
<script>
  const out = document.getElementById('out');
  const plans = [...document.querySelectorAll('.slice')].map((s) => s.dataset.slice);
  function update() {
    const picks = plans.map((p) => { const c = document.querySelector('input[name="s' + p + '"]:checked'); return c ? p + '=' + c.value : null; }).filter(Boolean);
    out.value = ${JSON.stringify(name)} + ': ' + picks.join(' ');
    document.getElementById('count').textContent = picks.length + ' of ' + plans.length + ' rated';
  }
  document.addEventListener('change', update);
  document.getElementById('copy').onclick = () => navigator.clipboard.writeText(out.value);
  update();
</script></body></html>
`;
}

/** Loads a cached fit, reads images and tag labels from the local database, and writes the gallery. Returns its path. */
export async function runPlanGallery({
  arm,
  split,
  base,
  nonland,
  names,
  cardIdentity,
  cardTags,
  tagIds,
}: {
  arm: PlanArm;
  split: PlanSplit;
  base: readonly EvalDeck[];
  nonland: ReadonlySet<number>;
  names: ReadonlyMap<number, string>;
  cardIdentity: ReadonlyMap<number, number>;
  cardTags: ReadonlyMap<number, readonly number[]>;
  /** Functional tag uuids by index, as the snapshot holds them. */
  tagIds: readonly string[];
}): Promise<string> {
  const cache = loadPlanCache(split, arm, base.length);
  const overall = playDistribution(base.map((d) => ({ key: d.key, identity: d.identity, cards: d.cardIds.filter((c) => nonland.has(c)) })));
  const commanderNames = new Map<string, string>();
  for (const d of base)
    if (!commanderNames.has(d.key)) commanderNames.set(d.key, d.commanderIds.map((id) => names.get(id) ?? `card ${id}`).join(' + '));

  const sql = connect();
  try {
    const cardIds = [...new Set(cache.model.planCards)];
    const imageRows = await sql<{ id: number; image: string | null }[]>`
      select id, images->'front'->>'normal' as image from public.cards where id = any(${cardIds})`;
    const labelRows = await sql<
      { id: string; label: string }[]
    >`select id::text, label from public.tags where id = any(${tagIds as string[]}::uuid[])`;
    const labelById = new Map(labelRows.map((r) => [r.id, r.label]));
    const images = new Map(imageRows.flatMap((r) => (r.image ? [[r.id, r.image] as const] : [])));
    const name = armName(arm);
    const html = planGalleryHtml(
      cache,
      { names, images, tagLabels: tagIds.map((id) => labelById.get(id) ?? id), cardTags, commanderNames, overall, cardIdentity },
      name,
      split.seed,
    );
    const dir = path.join(DATA_DIR, 'reports');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `plans-gallery-${name}.html`);
    writeFileSync(file, html);
    return file;
  } finally {
    await sql.end();
  }
}
