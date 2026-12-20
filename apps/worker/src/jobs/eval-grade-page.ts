import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { GradeInputsOf, ScoringConfig } from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import { DATA_DIR } from '../lib/config';
import { connect, reserve } from '../lib/db';
import { powerCalibration, siteBuilds, type BuildAsk } from './eval-bracket-builds';
import { checklistGrader, strataOf, STRATUM_TITLE, type RankedKey, type Stratum } from './eval-build-checklist';
import {
  aggregate,
  anchoredBrackets,
  buildTraining,
  groupBy,
  isPlayerDeck,
  setModel,
  startClock,
  timings,
  trainingPairs,
  type Data,
  type EvalDeck,
  type Settings,
} from './eval-holdout';

/**
 * The owner's page for the card grade (T131 Task 9): what the grade changes in a Build, card by card. Ten commander sets
 * (the five most-decked, Gwen Stacy, and the first of each checklist stratum) are built from every card at brackets 3
 * and 4 twice, as hosted builds today (the v2 row) and with the grade row; the page shows, per set and bracket, the
 * cards only one build holds, each side ordered by its own scorer's score at the pick. Each card shows its jobs, mana
 * value and lowest price. No weight, no decklist: only the cards that differ.
 */

/** Most-decked commander sets on the page: enough to show the grade on the sets most players build. */
const TOP_COMMANDERS = 5;

/** The worked example the verdict names (Rhystic Study and Wild-Magic Sorcerer at bracket 4). */
const EXAMPLE_COMMANDER = 'Gwen Stacy';

/** Brackets the page builds at: where most players ask, and where the verdict's example sits. */
const PAGE_BRACKETS: readonly BuildAsk[] = [
  { bracket: 3, competitive: false },
  { bracket: 4, competitive: false },
];

/** Cards shown per side: two rows of six on a desktop screen, enough to read the change without the whole deck. */
const CARDS_PER_SIDE = 12;

const STRATUM_ORDER: readonly Stratum[] = ['thin', 'partners', 'mono', 'five'];

/** One commander set on the page, and why it is there. */
export interface PageCommander {
  key: string;
  decks: EvalDeck[];
  why: string;
}

/**
 * The page's sets: the most-decked five, the example (by the start of its name), then the first set of each stratum that
 * isn't already on the page. `ranked` is most-decked first; `strata` is `strataOf` over it.
 */
export function pageCommanders(
  ranked: readonly RankedKey[],
  strata: ReadonlyMap<Stratum, readonly RankedKey[]>,
  nameOf: (k: RankedKey) => string,
  example: string = EXAMPLE_COMMANDER,
): PageCommander[] {
  const out: PageCommander[] = ranked.slice(0, TOP_COMMANDERS).map((k, i) => ({ ...k, why: `most decked, #${i + 1}` }));
  const taken = new Set(out.map((k) => k.key));
  const found = ranked.find((k) => nameOf(k).toLowerCase().startsWith(example.toLowerCase()));
  if (!found) throw new Error(`eval:grade --page: no base decks for a commander named "${example}…".`);
  if (!taken.has(found.key)) {
    out.push({ ...found, why: 'the verdict’s example' });
    taken.add(found.key);
  }
  for (const stratum of STRATUM_ORDER) {
    const pick = (strata.get(stratum) ?? []).find((k) => !taken.has(k.key));
    if (!pick) continue;
    out.push({ ...pick, why: STRATUM_TITLE[stratum].replace(/ \(.*\)$/, '').toLowerCase() });
    taken.add(pick.key);
  }
  return out;
}

/** A build as the page reads it: its nonland cards and each picked one's score at the pick. */
export interface PageBuild {
  nonland: ReadonlySet<number>;
  scores: ReadonlyMap<number, number>;
}

/**
 * The cards one build holds and the other doesn't, nonland only, highest score first by that build's own scorer (ties by
 * id), at most `limit`. Cards kept without a score (none in a build from scratch) sort last.
 */
export function onlyInBuild(build: PageBuild, other: PageBuild, limit: number = CARDS_PER_SIDE): number[] {
  return [...build.nonland]
    .filter((id) => !other.nonland.has(id))
    .sort((a, b) => (build.scores.get(b) ?? -Infinity) - (build.scores.get(a) ?? -Infinity) || a - b)
    .slice(0, limit);
}

/** What the page prints under a card. */
export interface PageCard {
  name: string;
  image: string | undefined;
  manaValue: number;
  /** Lowest price in USD; null without one. */
  price: number | null;
  jobs: string[];
}

export interface PageSection {
  commanders: string[];
  title: string;
  why: string;
  bracket: number;
  /** Nonland cards the two builds share, of the grade build's. */
  shared: number;
  total: number;
  grade: PageCard[];
  today: PageCard[];
  gradeOnly: number;
  todayOnly: number;
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const priceText = (usd: number | null) => (usd === null ? 'no price' : `$${usd.toFixed(2)}`);

/** The page. `commanderImage` gives a commander's image by name. */
export function gradePageHtml(
  sections: readonly PageSection[],
  commanderImage: (name: string) => string | undefined,
  intro: string,
): string {
  const figure = (c: PageCard) =>
    `<figure>${c.image ? `<img src="${escapeHtml(c.image)}" alt="${escapeHtml(c.name)}" loading="lazy">` : `<div class="missing">${escapeHtml(c.name)}</div>`}` +
    `<figcaption><b>${escapeHtml(c.name)}</b><span>MV ${c.manaValue} · ${priceText(c.price)}</span>` +
    `<span class="jobs">${c.jobs.length ? c.jobs.map(escapeHtml).join(', ') : 'no job'}</span></figcaption></figure>`;
  const side = (title: string, cards: readonly PageCard[], all: number) =>
    `<div class="side"><h3>${title} <span>(${all > cards.length ? `${cards.length} of ${all}` : all} cards)</span></h3>` +
    (cards.length ? `<div class="grid">${cards.map(figure).join('')}</div>` : '<p class="same">None.</p>') +
    '</div>';
  const body = sections.map((s) => {
    const heads = s.commanders
      .map((name) => {
        const src = commanderImage(name);
        return src ? `<img class="cmd" src="${escapeHtml(src)}" alt="${escapeHtml(name)}" loading="lazy">` : '';
      })
      .join('');
    return (
      `<section><div class="head">${heads}<div><h2>${escapeHtml(s.title)}, bracket ${s.bracket}</h2>` +
      `<p>${escapeHtml(s.why)}. The builds share ${s.shared} of ${s.total} nonland cards.</p></div></div>` +
      `<div class="sides">${side('Only in the grade’s build', s.grade, s.gradeOnly)}${side('Only in today’s build', s.today, s.todayOnly)}</div></section>`
    );
  });
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>What the card grade changes in a Build</title>
<style>
body{font-family:system-ui,sans-serif;background:#f6f1e7;color:#2b2118;margin:0 auto;padding:.5rem;max-width:80rem;line-height:1.4}
section{background:#fffdf8;border:1px solid #d9cdb8;padding:.75rem;margin:1rem 0}
.head{display:flex;gap:.75rem;align-items:center}.cmd{width:5rem;border-radius:4.5%}
h2{font-size:1.2rem;margin:0}h2+p{margin:.25rem 0 0;color:#6b5d4f}h3{font-size:1rem;margin:.5rem 0}h3 span{font-weight:400;color:#6b5d4f}
.sides{display:grid;grid-template-columns:1fr;gap:1rem}@media(min-width:60rem){.sides{grid-template-columns:1fr 1fr}}
.side{border-top:2px solid #d9cdb8}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.5rem}
@media(min-width:36rem){.grid{grid-template-columns:repeat(auto-fill,minmax(8.5rem,1fr))}}
figure{margin:0}img{width:100%;border-radius:4.5%;display:block}
figcaption{font-size:.75rem;display:flex;flex-direction:column;padding-top:.2rem}.jobs{color:#6b5d4f}
.missing{aspect-ratio:488/680;border:1px dashed #6b5d4f;display:flex;align-items:center;justify-content:center;text-align:center;padding:.5rem}
.same{font-style:italic}
</style></head><body>
<h1>What the card grade changes in a Build</h1>
<p>${escapeHtml(intro)}</p>
${body.join('\n')}
</body></html>
`;
}

export interface GradePageInput {
  data: Data;
  brackets: BracketData;
  base: readonly EvalDeck[];
  topdeckBase: readonly EvalDeck[];
  settings: Settings;
  /** Build's scoring as hosted has it today, and with the grade row. */
  todayScoring: ScoringConfig;
  gradeScoring: ScoringConfig;
  gradeInputs: (key: string, commanderIds: readonly number[]) => GradeInputsOf;
  cardTags: ReadonlyMap<number, readonly number[]>;
  tagIds: readonly string[];
  keywords: ReadonlyMap<number, readonly string[]>;
  /** Each card's jobs (indices into `tagIds`), their labels by tag uuid, and lowest prices. */
  cardJobs: ReadonlyMap<number, readonly number[]>;
  labels: Readonly<Record<string, string>>;
  prices: ReadonlyMap<number, number>;
  /** The month cards' ages are read against: the held-out side's latest. */
  month: string;
  describe: string;
}

/** Builds the page's sets twice and writes `grade-page-<time>.html` under MTG_DATA_DIR/reports; returns its path. */
export async function runGradePage(input: GradePageInput): Promise<string> {
  const { data, base, settings } = input;
  const brackets = anchoredBrackets(input.brackets, base);
  const clock = startClock();
  const { cedhRate, cuts } = powerCalibration({ data, brackets, base, topdeckBase: input.topdeckBase, clock });
  const training = clock.time('rates', () => buildTraining(aggregate(base, data, brackets, input.topdeckBase), data));
  const trainingDecks = groupBy(base, (d) => d.key);
  training.pairs = clock.time('pairs', () => trainingPairs(base, trainingDecks, data, settings.pairs));
  const nameOf = (ids: readonly number[]) => ids.map((id) => data.catalog.get(id)?.name ?? `#${id}`);
  const ranked = [...trainingDecks]
    .map(([key, decks]) => ({ key, decks: decks.filter(isPlayerDeck) }))
    .filter((k) => k.decks.length > 0)
    .sort((a, b) => b.decks.length - a.decks.length || a.key.localeCompare(b.key));
  const keyName = (k: RankedKey) => nameOf(k.decks[0]!.commanderIds).join(' + ');
  const strata = strataOf(ranked, new Set(ranked.slice(0, TOP_COMMANDERS).map((k) => k.key)), settings);
  const sets = pageCommanders(ranked, strata, keyName);

  const todaySettings: Settings = { ...settings, scoring: input.todayScoring };
  const gradeSettings: Settings = { ...settings, scoring: input.gradeScoring };
  const grader = checklistGrader({
    data,
    brackets,
    base,
    settings,
    buildSettings: todaySettings,
    cardTags: input.cardTags,
    tagIds: input.tagIds,
    keywords: input.keywords,
    playedMin: input.todayScoring.build.pairGatePlayedMin ?? 0,
    playedBand: 'all',
  });
  const site = siteBuilds({ data, brackets, grader, cuts, cedhRate });
  const pageBuild = (built: { nonbasic: Set<number>; scores?: Map<number, { total: number }> }): PageBuild => ({
    nonland: new Set([...built.nonbasic].filter((id) => data.nonland.has(id))),
    scores: new Map([...(built.scores ?? [])].map(([id, s]) => [id, s.total])),
  });
  const cardOf = (id: number): Omit<PageCard, 'image'> => ({
    name: data.cards.get(id)?.summary.name ?? `#${id}`,
    manaValue: data.cards.get(id)?.summary.manaValue ?? 0,
    price: input.prices.get(id) ?? null,
    jobs: (input.cardJobs.get(id) ?? []).map((t) => input.labels[input.tagIds[t] ?? ''] ?? input.tagIds[t] ?? `tag ${t}`),
  });

  const drafts = clock.time('builds', () =>
    sets.flatMap((set) => {
      const commanderIds = set.decks[0]!.commanderIds;
      const model = setModel(commanderIds, training, settings, data);
      const targets = site.targetsOf(model, set.decks);
      const inputs = input.gradeInputs(set.key, commanderIds);
      const title = nameOf(commanderIds).join(' + ');
      console.log(`eval:grade --page: ${title} (${set.why}).`);
      return PAGE_BRACKETS.map((ask) => {
        const today = pageBuild(site.buildAt(commanderIds, model, ask, targets, todaySettings, input.month));
        const grade = pageBuild(
          site.buildAt(commanderIds, model, ask, targets, gradeSettings, input.month, undefined, { gradeInputs: inputs }),
        );
        const shared = [...grade.nonland].filter((id) => today.nonland.has(id)).length;
        return {
          commanders: nameOf(commanderIds),
          title,
          why: set.why,
          bracket: ask.bracket,
          shared,
          total: grade.nonland.size,
          gradeIds: onlyInBuild(grade, today),
          todayIds: onlyInBuild(today, grade),
          gradeOnly: grade.nonland.size - shared,
          todayOnly: today.nonland.size - shared,
        };
      });
    }),
  );

  const names = [...new Set(drafts.flatMap((d) => [...d.commanders, ...[...d.gradeIds, ...d.todayIds].map((id) => cardOf(id).name)]))];
  const images = await cardImages(names);
  const missing = names.filter((n) => !images.has(n));
  if (missing.length > 0) console.warn(`eval:grade --page: no image for ${missing.join(', ')}.`);
  const withImage = (id: number): PageCard => {
    const card = cardOf(id);
    return { ...card, image: images.get(card.name) };
  };
  const sections: PageSection[] = drafts.map(({ gradeIds, todayIds, ...d }) => ({
    ...d,
    grade: gradeIds.map(withImage),
    today: todayIds.map(withImage),
  }));
  const html = gradePageHtml(
    sections,
    (n) => images.get(n),
    `${input.describe} Each commander is built from every card at brackets 3 and 4, once as Build works today and once with the card grade, ` +
      `with the same Deck stats targets, power limit and pair gate. Each side shows the cards only that build holds, up to ${CARDS_PER_SIDE}, ` +
      'the build’s highest-scored first. Under each card: its mana value, its lowest price, and its jobs (Tagger’s functional tags the grade compares it on). ' +
      'For information: the deck-health checks decided.',
  );
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `grade-page-${new Date().toISOString().replace(/[:.]/g, '-')}.html`);
  writeFileSync(file, html);
  console.log(`eval:grade --page: ${sections.length} sections in ${file}. Time: ${timings(clock.ms)}.`);
  return file;
}

/** Scryfall `normal` images by card name, from the local catalog (card ids and names match hosted's). */
async function cardImages(names: readonly string[]): Promise<Map<string, string>> {
  const sql = connect();
  const db = await reserve(sql);
  try {
    const rows = await db<{ name: string; normal: string | null }[]>`
      select name, images->'front'->>'normal' as normal from public.cards where name = any(${names as string[]}) and deleted_at is null`;
    return new Map(rows.flatMap((r) => (r.normal ? [[r.name, r.normal] as const] : [])));
  } finally {
    db.release();
    await sql.end();
  }
}
