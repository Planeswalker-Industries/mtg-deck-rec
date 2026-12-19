import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bootstrapMean, parseEvalConfig, type Interval } from '@mtg/core/scoring';
import { maskToColors } from '@mtg/core/search';
import { DATA_DIR } from '../lib/config';
import { connect } from '../lib/db';
import { readSnapshot } from '../lib/eval-snapshot';
import { THEME_TAG_MAX_CARDS, THEME_TAG_MIN_CARDS } from './deck-health';
import { countedDecks, type Data, type EvalDeck } from './eval-holdout';
import { findPrecons, loadPreconSets, type Precon } from './eval-precons';
import {
  findJobs,
  gradeReader,
  playRates,
  pricedAboveRegular,
  type GradeCard,
  type GradeInputs,
  type Jobs,
  weightedMedian,
} from './grade-inputs';

/**
 * The card grade's evaluation (T131). `cli eval:grade --data-out` reads what the grade needs beyond the eval snapshot,
 * once, into `MTG_DATA_DIR/eval-cache/grade-data-<date>.json`: each card's lowest-priced regular printing
 * (`card_stats.cheapest_usd`), the functional tags' hierarchy and their labels. Run it against the database the
 * snapshot came from (hosted, through the read-only role), so the card ids match.
 *
 * `--probe` asks whether the inputs separate the stock cards players keep in an upgraded precon from the ones they cut,
 * on the development half of precon commanders only (the final half is spent on the judge, T132). Every card in such a
 * pair came in the box, so being in a precon counts for neither side.
 */

/** Its run's worked example: a card doing two separate jobs (the design's "same job is not similar job"). */
const WORKED_EXAMPLE = "Jeska's Will";
/** The worked example lists this many cards per job at the card's mana value, most played first. */
const EXAMPLE_PEERS = 5;
/** A share of pairs this far from an even split either way is where an input starts to separate kept from cut. */
const EVEN_SPLIT = 0.5;

export interface GradeDataFile {
  takenAt: string;
  /** Card id → its lowest-priced regular printing in USD; cards without a price are absent. */
  prices: Record<string, number>;
  /** Functional tag uuid → its functional ancestors' uuids. */
  ancestors: Record<string, string[]>;
  /** Functional tag uuid → its label, for reports. */
  labels: Record<string, string>;
}

export interface GradeData {
  prices: Map<number, number>;
  ancestors: Record<string, string[]>;
  labels: Record<string, string>;
}

export function loadGradeData(file: string): GradeData {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<GradeDataFile>;
  if (!parsed.prices || !parsed.ancestors || !parsed.labels)
    throw new Error(`${file} is not a grade data file from cli eval:grade --data-out.`);
  return {
    prices: new Map(Object.entries(parsed.prices).map(([id, usd]) => [Number(id), usd])),
    ancestors: parsed.ancestors,
    labels: parsed.labels,
  };
}

/** Reads prices and the tag hierarchy into the local file, inside a read-only transaction. Returns its path. */
export async function readGradeData(): Promise<string> {
  const sql = connect();
  try {
    const file = await sql.begin('read only', async (tx) => {
      const [mode] = await tx<{ transaction_read_only: string }[]>`show transaction_read_only`;
      if (mode?.transaction_read_only !== 'on') throw new Error('eval:grade --data-out: the transaction is not read-only.');
      const priceRows = await tx<{ card_id: number; cheapest_usd: number | null; lowest_nonfoil_usd: number | null }[]>`
        select st.card_id, st.cheapest_usd::float8 as cheapest_usd,
               (select min(p.usd) from public.printings p where p.card_id = st.card_id)::float8 as lowest_nonfoil_usd
        from public.card_stats st
        order by st.card_id`;
      const above = pricedAboveRegular(
        priceRows.map((r) => ({ cardId: r.card_id, cheapestUsd: r.cheapest_usd, lowestNonfoilUsd: r.lowest_nonfoil_usd })),
      );
      if (above.length > 0) throw new Error(`eval:grade --data-out: ${above.length} cards are priced above their lowest nonfoil printing.`);
      const ancestorRows = await tx<{ tag: string; ancestors: string[] }[]>`
        select tc.descendant_id::text as tag, array_agg(tc.ancestor_id::text order by tc.ancestor_id) as ancestors
        from public.tag_closure tc
        join public.functional_tags d on d.tag_id = tc.descendant_id
        join public.functional_tags a on a.tag_id = tc.ancestor_id
        where tc.depth > 0
        group by tc.descendant_id
        order by 1`;
      const labelRows = await tx<{ id: string; label: string }[]>`
        select t.id::text as id, t.label from public.tags t join public.functional_tags f on f.tag_id = t.id order by 1`;
      const takenAt = new Date().toISOString();
      const data: GradeDataFile = {
        takenAt,
        prices: Object.fromEntries(
          priceRows.filter((r) => r.cheapest_usd !== null).map((r) => [String(r.card_id), r.cheapest_usd as number]),
        ),
        ancestors: Object.fromEntries(ancestorRows.map((r) => [r.tag, r.ancestors])),
        labels: Object.fromEntries(labelRows.map((r) => [r.id, r.label])),
      };
      const dir = path.join(DATA_DIR, 'eval-cache');
      mkdirSync(dir, { recursive: true });
      const out = path.join(dir, `grade-data-${takenAt.slice(0, 10)}.json`);
      writeFileSync(out, JSON.stringify(data));
      console.log(
        `eval:grade: ${Object.keys(data.prices).length.toLocaleString('en-US')} priced cards, ` +
          `${labelRows.length.toLocaleString('en-US')} functional tags, written to ${out}.`,
      );
      return out;
    });
    return file;
  } finally {
    await sql.end();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The probe

/** What the inputs read of the eval's cards. */
export function gradeCards(data: Pick<Data, 'cards' | 'nonland' | 'facts'>): Map<number, GradeCard & { releaseMonth: string | null }> {
  const cards = new Map<number, GradeCard & { releaseMonth: string | null }>();
  for (const [id, card] of data.cards)
    cards.set(id, {
      manaValue: card.summary.manaValue,
      identity: card.colorIdentity,
      legal: card.legal,
      isBasicLand: card.isBasicLand,
      nonland: data.nonland.has(id),
      releaseMonth: data.facts.get(id)?.releaseMonth ?? null,
    });
  return cards;
}

/** Pairs of a kept card against a cut one where the kept card reads higher, a tie counting half. */
export function pairFavour(kept: readonly number[], cut: readonly number[]): { favoured: number; pairs: number } {
  let favoured = 0;
  for (const k of kept) for (const c of cut) favoured += k > c ? 1 : k === c ? EVEN_SPLIT : 0;
  return { favoured, pairs: kept.length * cut.length };
}

/** The stock list's spells an upgraded deck kept and the ones it cut. */
export function keptAndCut(stockSpells: readonly number[], deck: Pick<EvalDeck, 'cardIds'>): { kept: number[]; cut: number[] } {
  const held = new Set(deck.cardIds);
  return { kept: stockSpells.filter((id) => held.has(id)), cut: stockSpells.filter((id) => !held.has(id)) };
}

/**
 * The commander's own decks the reference play rate reads: every counted deck of its key except copies of the stock
 * list and the upgraded decks the probe grades, so the reference doesn't read the answer.
 */
export function referenceDecks(precon: Pick<Precon, 'key' | 'stock' | 'upgraded'>, decks: readonly EvalDeck[]): EvalDeck[] {
  const graded = new Set(precon.upgraded.map((d) => d.id));
  return decks.filter((d) => d.key === precon.key && d.contentHash !== precon.stock.contentHash && !graded.has(d.id));
}

type ProbeInput = keyof GradeInputs | 'commanderRate';

const PROBE_INPUTS: readonly { key: ProbeInput; label: string; readsPlay: string }[] = [
  { key: 'efficiencyBest', label: 'efficiency, best job', readsPlay: "the job's median is play-weighted" },
  { key: 'efficiencyMean', label: 'efficiency, mean over jobs', readsPlay: "the job's median is play-weighted" },
  { key: 'jobShare', label: 'share of its job at its mana value', readsPlay: 'yes' },
  { key: 'jobsAtOnce', label: 'separate jobs (log)', readsPlay: 'no' },
  { key: 'noJob', label: 'no job', readsPlay: 'no' },
  { key: 'logPrice', label: 'price (log)', readsPlay: 'no (price follows play)' },
  { key: 'noPrice', label: 'no price', readsPlay: 'no' },
  { key: 'commanderRate', label: "commander play rate (reference: the commander's other decks)", readsPlay: 'yes' },
];

export interface ProbeOptions {
  snapshotIn: string;
  setsFile: string;
  dataFile: string;
}

interface ProbeRow {
  key: ProbeInput;
  interval: Interval;
  commanders: number;
  pairs: number;
}

/** Runs the probe on the development half and writes the report. Returns its path. */
export function probeGrade({ snapshotIn, setsFile, dataFile }: ProbeOptions): string {
  const snapshot = readSnapshot(snapshotIn);
  const { data, content } = snapshot;
  const e = parseEvalConfig(snapshot.scoring.eval);
  const gradeData = loadGradeData(dataFile);
  const precons = findPrecons(data.decks, loadPreconSets(setsFile), data);
  const development = precons.filter((p) => p.half === 'development');
  const preconKeys = new Set(precons.map((p) => p.key));

  const cards = gradeCards(data);
  const counted = countedDecks(data.decks, snapshot.config);
  // Play rates leave out every precon commander's decks: the upgraded decks are the answer.
  const play = playRates(
    counted.filter((d) => !preconKeys.has(d.key)),
    cards,
    snapshot.config.minDecks,
  );
  const jobs = findJobs({ tagIds: content.tagIds, cardTags: content.cardTags, ancestors: gradeData.ancestors }, cards);
  const read = gradeReader({ cards, jobs, play, prices: gradeData.prices });

  const perInput = new Map<ProbeInput, { shares: number[]; pairs: number }>(PROBE_INPUTS.map((p) => [p.key, { shares: [], pairs: 0 }]));
  for (const precon of development) {
    const stockSpells = [...new Set(precon.stock.cardIds.filter((id) => data.nonland.has(id)))];
    const inputs = new Map(stockSpells.map((id) => [id, read(id, precon.stock.identity)]));
    const reference = referenceDecks(precon, counted);
    const rate = new Map<number, number>();
    for (const deck of reference) for (const id of new Set(deck.cardIds)) rate.set(id, (rate.get(id) ?? 0) + 1 / reference.length);
    for (const { key } of PROBE_INPUTS) {
      if (key === 'commanderRate' && reference.length === 0) continue;
      const value = (id: number) => (key === 'commanderRate' ? (rate.get(id) ?? 0) : (inputs.get(id)?.[key] ?? 0));
      let favoured = 0;
      let pairs = 0;
      for (const deck of precon.upgraded) {
        const { kept, cut } = keptAndCut(stockSpells, deck);
        const f = pairFavour(kept.map(value), cut.map(value));
        favoured += f.favoured;
        pairs += f.pairs;
      }
      const slot = perInput.get(key);
      if (slot && pairs > 0) {
        slot.shares.push(favoured / pairs);
        slot.pairs += pairs;
      }
    }
  }
  const rows: ProbeRow[] = PROBE_INPUTS.map(({ key }) => {
    const slot = perInput.get(key) ?? { shares: [], pairs: 0 };
    return { key, interval: bootstrapMean(slot.shares, e.bootstrapResamples, e.seed), commanders: slot.shares.length, pairs: slot.pairs };
  });

  const lines = [
    `# Card grade probe (T131 Task 5)`,
    '',
    `Snapshot of ${snapshot.takenAt.slice(0, 10)}, seed ${e.seed}. ${count(development.length)} precon commanders of the development half ` +
      `(no commander of the final half is read), ${count(development.reduce((n, p) => n + p.upgraded.length, 0))} upgraded decks. ` +
      `Play rates read ${count(counted.length - counted.filter((d) => preconKeys.has(d.key)).length)} counted decks, ` +
      `every precon commander's decks left out. ${count(jobs.isJob.size)} jobs: functional tags held by ` +
      `${count(THEME_TAG_MIN_CARDS)} to ${count(THEME_TAG_MAX_CARDS)} legal spells.`,
    '',
    'For each upgraded precon, every stock spell the player kept is paired with every one they cut. A row is the share of ' +
      'those pairs where the kept card reads higher on the input (a tie counts half), per commander, then the mean over ' +
      `commanders with its 95% interval from ${e.bootstrapResamples} resamples. Above 0.5: players keep the cards reading higher.`,
    '',
    '| Input | Reads play | Kept reads higher | 95% interval | Commanders | Pairs | Says |',
    '|---|---|---|---|---|---|---|',
    ...rows.map((r) => {
      const meta = PROBE_INPUTS.find((p) => p.key === r.key);
      return `| ${meta?.label ?? r.key} | ${meta?.readsPlay ?? ''} | ${r.interval.mean.toFixed(3)} | ${r.interval.low.toFixed(3)}–${r.interval.high.toFixed(3)} | ${count(r.commanders)} | ${count(r.pairs)} | ${verdict(r.interval)} |`;
    }),
    '',
    `Separates kept from cut: ${listOr(rows.filter((r) => verdict(r.interval) !== "doesn't separate").map(labelOf))}.`,
    `Doesn't separate: ${listOr(rows.filter((r) => verdict(r.interval) === "doesn't separate").map(labelOf))}.`,
    'No input is dropped here: the fit (Task 6) sets every weight, and one that earns nothing stays at 0.',
    '',
    ...workedExample(WORKED_EXAMPLE, data, content.tagIds, gradeData, jobs, play, read),
  ];
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `grade-probe-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(file, lines.join('\n'));
  console.log(lines.join('\n'));
  console.log(`eval:grade: report in ${file}`);
  return file;
}

const count = (n: number) => n.toLocaleString('en-US');

function verdict(i: Interval): string {
  if (i.low > EVEN_SPLIT) return 'kept read higher';
  if (i.high < EVEN_SPLIT) return 'kept read lower';
  return "doesn't separate";
}

const labelOf = (r: ProbeRow) => PROBE_INPUTS.find((p) => p.key === r.key)?.label ?? r.key;
const listOr = (labels: readonly string[]) => (labels.length > 0 ? labels.join('; ') : 'none');

/** One card's jobs, laid out: what it does, how it compares in each job under its own colours. */
function workedExample(
  name: string,
  data: Pick<Data, 'cards'>,
  tagIds: readonly string[],
  gradeData: GradeData,
  jobs: Jobs,
  play: ReadonlyMap<number, number>,
  read: (cardId: number, identity: number) => GradeInputs,
): string[] {
  const found = [...data.cards].find(([, c]) => c.summary.name === name);
  if (!found) return [`## Worked example`, '', `${name} is not in the snapshot.`];
  const [id, card] = found;
  const identity = card.colorIdentity;
  const colours = maskToColors(identity).join('') || 'colourless';
  const own = jobs.cardJobs.get(id) ?? [];
  const labelOfTag = (t: number) => gradeData.labels[tagIds[t] ?? ''] ?? tagIds[t] ?? String(t);
  const nameOf = (cardId: number) => data.cards.get(cardId)?.summary.name ?? String(cardId);
  const inputs = read(id, identity);
  const lines = [
    `## Worked example: ${name}`,
    '',
    `Mana value ${card.summary.manaValue}, read under its own colours (${colours}). Jobs: ${own.map(labelOfTag).join(', ') || 'none'}. ` +
      `Separate jobs: ${Math.round(Math.expm1(inputs.jobsAtOnce))}. Efficiency ${inputs.efficiencyBest.toFixed(1)} at its best job, ` +
      `${inputs.efficiencyMean.toFixed(1)} on average; share of its job at its mana value ${inputs.jobShare.toFixed(3)}; ` +
      (inputs.noPrice ? 'no price.' : `price $${Math.exp(inputs.logPrice).toFixed(2)}.`),
    '',
  ];
  for (const job of own) {
    const peers = (jobs.cardsByJob.get(job) ?? []).filter((c) => {
      const other = data.cards.get(c);
      return other && (other.colorIdentity & ~identity) === 0 && other.summary.manaValue === card.summary.manaValue;
    });
    const sorted = peers.sort((a, b) => (play.get(b) ?? 0) - (play.get(a) ?? 0)).slice(0, EXAMPLE_PEERS);
    const inColours = (jobs.cardsByJob.get(job) ?? []).filter((c) => ((data.cards.get(c)?.colorIdentity ?? 0) & ~identity) === 0);
    const median = weightedMedian(
      inColours.map((c) => data.cards.get(c)?.summary.manaValue ?? 0),
      inColours.map((c) => play.get(c) ?? 0),
    );
    lines.push(
      `- **${labelOfTag(job)}** (${count(inColours.length)} cards in these colours, play-weighted median mana value ${median}): ` +
        `at mana value ${card.summary.manaValue}, ` +
        `${count(peers.length)} of them; most played: ${sorted.map((c) => `${nameOf(c)} ${((play.get(c) ?? 0) * 100).toFixed(1)}%`).join(', ')}.`,
    );
  }
  return lines;
}
