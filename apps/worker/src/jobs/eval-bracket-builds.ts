import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  cedhRates,
  competitiveShare,
  deckBracket,
  isCheckedComplete,
  powerBracket,
  powerCutsFrom,
  POWER_GROUPS,
  type ComboIndex,
  type PowerCuts,
  type PowerGroup,
} from '@mtg/core/commander';
import type { Bracket } from '@mtg/core/contract';
import type { ScoringConfig } from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import { DATA_DIR } from '../lib/config';
import { TOPDECK_SOURCE } from '../lib/corpus';
import {
  anchoredBrackets,
  aggregate,
  buildFor,
  buildTraining,
  estimateDeck,
  groupBy,
  isPlayerDeck,
  mean,
  pct,
  setModel,
  startClock,
  timings,
  trainingPairs,
  type Data,
  type EvalDeck,
  type Settings,
} from './eval-holdout';

/**
 * The bracket check (`cli eval:ranker --bracket-builds`, T139): does a Build at bracket N play at bracket N?
 *
 * The snapshot's most-decked commanders are built at brackets 2 to 5 (5 with the Tournament switch on and off), from
 * every card and from the owner's ManaBox collection, under the app's own Build settings (`app_config.scoring.build`,
 * the snapshot's learned row or `--row`).
 * Each build is read twice: by our rules (`deckBracket`: Game Changers, mass land denial, extra turns, combos; 2 to 5)
 * and by its power (`powerBracket`: the mean cEDH rate of its nonland cards against cut points from the corpus). The
 * shown reading is the higher one; only an exact shown match succeeds.
 *
 * cEDH rates and cut points come from the base side of the split only (decks up to `--held-after`). Recovery, beside it,
 * is the share of held-out decks' nonland cards the all-card build holds, for the commander's decks at that bracket
 * (TopDeck's for 5 with the switch on, the high group's with it off). Reads only; the report holds aggregates, never a decklist or a collection. Explicit --also builds go in a separate local panel file.
 */

/** Commanders built: the base's most-decked, enough to span colours and plans without one commander outweighing the rest. */
export const BRACKET_BUILD_COMMANDERS = 50;
/** Tagger's `tutor` tag: a card under it (or any tag below it) searches the library. */
const TUTOR_TAG_ID = 'c768d2ec-3264-4a90-a98f-bea8467857d3';
/** Tagger's `tutor-land`, below `tutor`: land searches (Cultivate) are ramp, not the tutors power counts. */
const LAND_TUTOR_TAG_ID = 'cc2644e4-57c6-46f7-a69c-0cd82dbf2e9d';

/** The group a player deck's rules reading of 5 counts in: the high group, as the corpus counts it (`bandOf`). */
const HIGH_GROUP: PowerGroup = 4;

/** What a Build is asked for: brackets 2 to 4, then 5 with the Tournament (cEDH) switch on and with it off (v49). */
interface Ask {
  bracket: PowerGroup;
  competitive: boolean;
  label: string;
}
const ASKS: readonly Ask[] = [
  ...([2, 3, 4] as const).map((bracket) => ({ bracket, competitive: false, label: String(bracket) })),
  { bracket: 5, competitive: true, label: '5, switch on' },
  { bracket: 5, competitive: false, label: '5, switch off' },
];
const sameAsk = (row: Pick<BuildRow, 'asked' | 'competitive'>, ask: Ask) =>
  row.asked === ask.bracket && row.competitive === ask.competitive;

type Mode = 'allCards' | 'collection';
const MODE_TITLE: Record<Mode, string> = { allCards: 'From all cards', collection: 'From the ManaBox collection' };

/** What the check reads from one deck: both brackets, and the signals behind them. */
export interface DeckReading {
  rules: Bracket;
  power: PowerGroup;
  shown: Bracket;
  gameChangers: number;
  tutors: number;
  combos: number;
  share: number;
}

export interface Reader {
  /** The reading of a deck's 99 (basics left out) under its commanders. */
  read: (cardIds: readonly number[], commanderIds: readonly number[]) => DeckReading;
  cuts: PowerCuts;
}

/** Complete, checkable combos the deck holds: every named piece in it, the commander pieces among its commanders. */
export function completeCombos(ids: ReadonlySet<number>, commanders: ReadonlySet<number>, index: ComboIndex): number {
  const seen = new Set<string>();
  for (const id of ids) {
    for (const c of index.get(id) ?? []) {
      if (seen.has(c.variantId) || !isCheckedComplete(c)) continue;
      if (c.pieces.every((p) => ids.has(p)) && c.commanderPieces.every((p) => commanders.has(p))) seen.add(c.variantId);
    }
  }
  return seen.size;
}

export interface BracketBuildsInput {
  data: Data;
  brackets: BracketData;
  /** The base side's counted decks: every rate, pair and cut point comes from them. */
  base: readonly EvalDeck[];
  /** Held-out player decks (recovery at 2 to 4). */
  heldOut: readonly EvalDeck[];
  /** TopDeck's decks on the base side (cEDH rates and the cut for 5) and held out (recovery at 5). */
  topdeckBase: readonly EvalDeck[];
  topdeckHeldOut: readonly EvalDeck[];
  settings: Settings;
  /** Build's scoring as the app reads it: the snapshot's settings with its learned row (or `--row`). */
  scoring: ScoringConfig;
  cardTags: ReadonlyMap<number, readonly number[]>;
  tagIds: readonly string[];
  /** The ManaBox collection's card ids (from `cli eval:collections --manabox`). */
  collection: ReadonlySet<number>;
  /**
   * Commanders built beside the top ones, by the start of a commander's name (case ignored): shown in the per-commander
   * table only, so the reach tables always read the same commanders.
   */
  also?: readonly string[];
  describe: string;
}

interface BuildRow {
  key: string;
  /** Built through `also`: left out of the reach tables. */
  extra: boolean;
  asked: PowerGroup;
  /** The Tournament (cEDH) switch, at 5 only. */
  competitive: boolean;
  mode: Mode;
  reading: DeckReading;
  open: number;
  /** All cards only: the share of the commander's held-out decks at this bracket the build holds; null without any. */
  recovery: number | null;
}

/** Runs the bracket check and writes `bracket-builds-<time>.md` under MTG_DATA_DIR/reports; returns the report's path. */
export function runBracketBuilds(input: BracketBuildsInput): string {
  const { data, base, settings } = input;
  const brackets = anchoredBrackets(input.brackets, base);
  const clock = startClock();
  const isNonland = (id: number) => data.nonland.has(id);
  const isGameChanger = (id: number) => data.gameChangers.has(id);
  const tutorIndex = input.tagIds.indexOf(TUTOR_TAG_ID);
  const landTutorIndex = input.tagIds.indexOf(LAND_TUTOR_TAG_ID);
  if (tutorIndex < 0) throw new Error('eval:ranker --bracket-builds: the snapshot has no Tagger tutor tag.');
  const isTutor = (id: number) => {
    const tags = input.cardTags.get(id);
    return isNonland(id) && !!tags && tags.includes(tutorIndex) && !tags.includes(landTutorIndex);
  };

  const rates = clock.time('cedh', () => cedhRates(input.topdeckBase, (id) => data.facts.get(id)?.identity));
  const cedhRate = (id: number) => rates.get(id) ?? 0;
  const shareOf = (cardIds: readonly number[]) => competitiveShare(cardIds.filter(isNonland), cedhRate);
  const rulesOf = (cardIds: readonly number[], commanderIds: readonly number[]) =>
    deckBracket(cardIds, commanderIds, brackets.combosByCard, isGameChanger, brackets.cards, brackets.rules);

  // The cut points: the median share of the base's player decks per rules group, and of TopDeck's for 5.
  const groupShares: Record<PowerGroup, number[]> = { 2: [], 3: [], 4: [], 5: [] };
  const corpusRows: Record<PowerGroup, DeckReading[]> = { 2: [], 3: [], 4: [], 5: [] };
  const signalsOf = (d: EvalDeck) => {
    const ids = new Set([...d.commanderIds, ...d.cardIds]);
    return {
      gameChangers: [...ids].filter(isGameChanger).length,
      tutors: d.cardIds.filter(isTutor).length,
      combos: completeCombos(ids, new Set(d.commanderIds), brackets.combosByCard),
    };
  };
  const corpusDecks = clock.time('cuts', () => {
    const decks = [...base.filter(isPlayerDeck), ...input.topdeckBase].map((d) => {
      const rules = d.source === TOPDECK_SOURCE ? rulesOf(d.cardIds, d.commanderIds) : estimateDeck(d, data, brackets);
      // Only TopDeck's decks make the tournament group; a player deck our rules read at 5 is a high-group deck.
      const group = (d.source === TOPDECK_SOURCE ? 5 : Math.min(rules, HIGH_GROUP)) as PowerGroup;
      const share = shareOf(d.cardIds);
      groupShares[group].push(share);
      return { d, group, rules, share };
    });
    return decks;
  });
  const cuts = powerCutsFrom(groupShares);
  console.log('Calibrated power cuts', JSON.stringify(cuts));
  const read = (cardIds: readonly number[], commanderIds: readonly number[]): DeckReading => {
    const rules = rulesOf(cardIds, commanderIds);
    const share = shareOf(cardIds);
    const power = powerBracket(share, cuts);
    const ids = new Set([...commanderIds, ...cardIds]);
    return {
      rules,
      power,
      shown: Math.max(rules, power) as Bracket,
      gameChangers: [...ids].filter(isGameChanger).length,
      tutors: cardIds.filter(isTutor).length,
      combos: completeCombos(ids, new Set(commanderIds), brackets.combosByCard),
      share,
    };
  };
  // The corpus's own groups as a yardstick: a sample would do, but every deck is cheap enough.
  clock.time('corpus', () => {
    for (const { d, group, rules, share } of corpusDecks) {
      const power = powerBracket(share, cuts);
      corpusRows[group].push({ rules, power, shown: Math.max(rules, power) as Bracket, share, ...signalsOf(d) });
    }
  });

  const training = clock.time('rates', () => buildTraining(aggregate(base, data, brackets, input.topdeckBase), data));
  const trainingDecks = groupBy(base, (d) => d.key);
  training.pairs = clock.time('pairs', () => trainingPairs(base, trainingDecks, data, settings.pairs));
  const nameOf = (commanderIds: readonly number[]) => commanderIds.map((id) => data.catalog.get(id)?.name ?? `#${id}`).join(' + ');
  const ranked = [...trainingDecks]
    .map(([key, decks]) => ({ key, decks: decks.filter(isPlayerDeck), extra: false }))
    .filter((k) => k.decks.length > 0)
    .sort((a, b) => b.decks.length - a.decks.length || a.key.localeCompare(b.key));
  const top = ranked.slice(0, BRACKET_BUILD_COMMANDERS);
  const panel = new Set<string>();
  const lists: string[] = [];
  const extras = (input.also ?? []).map((prefix) => {
    const found = ranked.find((k) => nameOf(k.decks[0]!.commanderIds).toLowerCase().startsWith(prefix.toLowerCase()));
    if (!found) throw new Error(`eval:ranker --bracket-builds: no base decks for a commander named "${prefix}…".`);
    panel.add(found.key);
    return { ...found, extra: true };
  });
  const keys = [...top, ...extras.filter((x) => !top.some((t) => t.key === x.key))];
  const month = input.heldOut.reduce((latest, d) => (d.month > latest ? d.month : latest), '');
  const heldOutByKey = groupBy(input.heldOut, (d) => d.key);
  const topdeckByKey = groupBy(input.topdeckHeldOut, (d) => d.key);
  const buildSettings: Settings = { ...settings, scoring: input.scoring };

  const plans: string[] = [];
  const rows: BuildRow[] = [];
  const names = new Map<string, string>();
  clock.time('builds', () => {
    for (const { key, decks, extra } of keys) {
      const commanderIds = decks[0]!.commanderIds;
      names.set(key, nameOf(commanderIds));
      const model = setModel(commanderIds, training, settings, data);
      // The commander's held-out decks by our bracket (5 in the high group), TopDeck's for tournament play.
      const answers = new Map<PowerGroup, EvalDeck[]>(POWER_GROUPS.map((g) => [g, []]));
      for (const d of heldOutByKey.get(key) ?? [])
        answers.get(Math.min(estimateDeck(d, data, brackets), HIGH_GROUP) as PowerGroup)?.push(d);
      answers.set(5, topdeckByKey.get(key) ?? []);
      for (const { bracket: asked, competitive } of ASKS) {
        for (const mode of ['allCards', 'collection'] as const) {
          // As `buildDeck` aims: Unlimited (5, switch off) at bracket 4's share with no ceiling, tournament play at 5's.
          const ceiling = asked === 5 ? null : cuts[(asked + 1) as PowerGroup];
          const target = asked === 2 ? 0 : (cuts[asked === 5 && !competitive ? HIGH_GROUP : asked] ?? 0);
          const built = buildFor(
            commanderIds,
            asked,
            model,
            buildSettings,
            data,
            brackets,
            month,
            mode === 'collection' ? input.collection : undefined,
            {
              ...(competitive ? { competitive } : {}),
              ...(input.scoring.corpus.bandMatched ? { powerLimit: { cuts, ceiling: ceiling ?? Infinity, target, rate: cedhRate } } : {}),
            },
          );
          const cardIds = [...built.nonbasic];
          if (input.scoring.corpus.bandMatched && built.estimate !== read(cardIds, commanderIds).shown)
            throw new Error('Build and independent reading differ for ' + names.get(key));
          const plan = built.winPlan;
          if (plan)
            plans.push(
              `| ${extra ? 'extra' : 'top'} | ${names.get(key)} | ${mode} | ${asked} | ${plan.kind} | ${plan.pieces.map((id) => nameOf([id])).join(' + ')} | ${plan.reason} |`,
            );
          if (panel.has(key)) {
            lists.push(
              `## ${names.get(key)} | ${asked} | ${mode}`,
              ...commanderIds.map((id) => '1 ' + nameOf([id])),
              '',
              ...cardIds.map((id) => '1 ' + nameOf([id])),
              ...built.basicCards.map(({ quantity, name }) => `${quantity} ${name}`),
              '',
            );
          }
          const against = answers.get(asked === 5 && !competitive ? HIGH_GROUP : asked)!;
          const recovery =
            mode === 'allCards' && against.length > 0
              ? mean(
                  against.map((d) => {
                    const nonland = d.cardIds.filter(isNonland);
                    return nonland.length === 0 ? 0 : nonland.filter((id) => built.nonbasic.has(id)).length / nonland.length;
                  }),
                )
              : null;
          rows.push({ key, extra, asked, competitive, mode, reading: read(cardIds, commanderIds), open: built.open ?? 0, recovery });
        }
      }
      console.log(`eval:ranker --bracket-builds: ${names.get(key)} built at brackets 2 to 5 (5 with the switch on and off).`);
    }
  });

  const lines = report(rows, corpusRows, cuts, names, input, rates.size);
  if (plans.length)
    lines.push(
      '',
      '## Win routes after role quotas',
      '',
      'Candidate lines only. Board state, sequencing and interaction still matter.',
      '',
      '| Group | Commander | Mode | Asked | Route | Pieces | Setup or limitation |',
      '|---|---|---|---|---|---|---|',
      ...plans,
    );
  lines.push('', `Time: ${timings(clock.ms)}.`, '');
  const text = lines.join('\n');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `bracket-builds-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  if (lists.length) writeFileSync(file.replace('.md', '-panel.txt'), lists.join('\n'));
  writeFileSync(file, text);
  console.log(text);
  return file;
}

const fixed = (n: number) => n.toFixed(1);

const TABLE_HEAD =
  '| Asked | Reach (rules) | Reach (power) | Reach (shown) | Rules reading | Power reading | Game Changers | Tutors | Combos | Competitive share | Open slots | Recovery |';
const CORPUS_HEAD =
  '| Group | Decks | Cut point | Reads (shown) at least the group | Game Changers | Tutors | Combos | Competitive share |';
const ruleFor = (head: string) =>
  `|${head
    .slice(1, -1)
    .split('|')
    .map(() => '---')
    .join('|')}|`;

function report(
  rows: readonly BuildRow[],
  corpus: Readonly<Record<PowerGroup, readonly DeckReading[]>>,
  cuts: PowerCuts,
  names: ReadonlyMap<string, string>,
  input: BracketBuildsInput,
  ratedCards: number,
): string[] {
  const reach = (rs: readonly BuildRow[], pick: (r: DeckReading) => Bracket) =>
    pct(mean(rs.map((r) => (pick(r.reading) >= r.asked ? 1 : 0))));
  const avg = (rs: readonly BuildRow[], pick: (r: BuildRow) => number) => mean(rs.map(pick));
  const recoveries = (rs: readonly BuildRow[]) => rs.flatMap((r) => (r.recovery === null ? [] : [r.recovery]));
  const lines = [
    '# Bracket check: do Builds play at the bracket asked?',
    '',
    `${input.describe}`,
    '',
    `${new Set(rows.filter((r) => !r.extra).map((r) => r.key)).size} commanders, the base's most-decked, each built at brackets 2 to 5 from every card and from the ManaBox collection ` +
      `(${input.collection.size} cards), as the app builds (its Build settings and scorer per mode, no fill). Bracket 5 is built twice: with the ` +
      `Tournament (cEDH) switch on (the cEDH group's rates, its most played cards in the pool, aiming at 5's cut) and off (Unlimited: the high ` +
      `group's rates, aiming at 4's cut, no ceiling). Each build is read by our rules ` +
      `(Game Changers and their categories, mass land denial, extra turns, combos: 2 to 5) and by its power: its competitive share, the mean cEDH rate of its nonland ` +
      `cards, against the cut points below; the shown reading is the higher. **Reach** is the share of builds whose reading is at least the ` +
      `bracket asked.`,
    '',
    `cEDH rate: of ${input.topdeckBase.length.toLocaleString('en-US')} base TopDeck decks, those running the card over those whose colours ` +
      `cover it (${ratedCards.toLocaleString('en-US')} cards). Tutors: nonland cards under Tagger's \`tutor\` (any tag below it), land ` +
      `searches (\`tutor-land\`) left out. Combos: complete Spellbook combos with no template piece. Recovery (all cards only): the share of ` +
      `the commander's held-out decks' nonland cards the build holds, over its decks at that bracket by our rules (TopDeck's held-out decks ` +
      `at 5 with the switch on, the high group's with it off), averaged over commanders with any.`,
    '',
    '## Cut points and the corpus',
    '',
    `Each cut is the median competitive share of the base's decks in that group: player decks by our rules (2 to 4; a player deck our rules ` +
      `read at 5 counts in 4, the high group) and TopDeck decks (5).`,
    '',
    CORPUS_HEAD,
    ruleFor(CORPUS_HEAD),
    ...POWER_GROUPS.map((g) => {
      const rs = corpus[g];
      const a = (pick: (r: DeckReading) => number) => fixed(mean(rs.map(pick)));
      return (
        `| ${g} | ${rs.length.toLocaleString('en-US')} | ${cuts[g] === null ? 'none' : pct(cuts[g])} | ` +
        `${pct(mean(rs.map((r) => (r.shown >= g ? 1 : 0))))} | ${a((r) => r.gameChangers)} | ${a((r) => r.tutors)} | ${a((r) => r.combos)} | ` +
        `${pct(mean(rs.map((r) => r.share)))} |`
      );
    }),
  ];
  for (const mode of ['allCards', 'collection'] as const) {
    const head = '| Asked | Reading | Under | Exact | Over |';
    lines.push(
      '',
      `## ${MODE_TITLE[mode]}`,
      '',
      'Only exact shown matches count as successes. Reach is historical.',
      '',
      head,
      ruleFor(head),
    );
    for (const ask of ASKS) {
      const rs = rows.filter((r) => !r.extra && r.mode === mode && sameAsk(r, ask));
      for (const field of ['rules', 'power', 'shown'] as const) {
        const under = rs.filter((r) => r.reading[field] < ask.bracket).length;
        const over = rs.filter((r) => r.reading[field] > ask.bracket).length;
        lines.push(`| ${ask.label} | ${field} | ${under} | ${rs.length - under - over} | ${over} |`);
      }
    }
    lines.push('', TABLE_HEAD, ruleFor(TABLE_HEAD));
    for (const ask of ASKS) {
      const rs = rows.filter((r) => !r.extra && r.mode === mode && sameAsk(r, ask));
      const rec = recoveries(rs);
      lines.push(
        `| ${ask.label} | ${reach(rs, (r) => r.rules)} | ${reach(rs, (r) => r.power)} | ${reach(rs, (r) => r.shown)} | ` +
          `${fixed(avg(rs, (r) => r.reading.rules))} | ${fixed(avg(rs, (r) => r.reading.power))} | ` +
          `${fixed(avg(rs, (r) => r.reading.gameChangers))} | ${fixed(avg(rs, (r) => r.reading.tutors))} | ${fixed(avg(rs, (r) => r.reading.combos))} | ` +
          `${pct(avg(rs, (r) => r.reading.share))} | ${fixed(avg(rs, (r) => r.open))} | ` +
          `${rec.length === 0 ? '' : `${pct(mean(rec))} (${rec.length})`} |`,
      );
    }
  }
  const PER_HEAD = `| Commander | Mode | ${ASKS.map((a) => a.label).join(' | ')} |`;
  lines.push(
    '',
    '## Per commander',
    '',
    'Each cell: the shown reading (rules / power) and the competitive share of the build at that bracket. Commanders marked * are ' +
      'built beside the top ones (`--also`) and stay out of the tables above.',
    '',
    PER_HEAD,
    ruleFor(PER_HEAD),
  );
  for (const [key, name] of names) {
    for (const mode of ['allCards', 'collection'] as const) {
      const cells = ASKS.map((ask) => {
        const r = rows.find((x) => x.key === key && x.mode === mode && sameAsk(x, ask))!.reading;
        return `${r.shown} (${r.rules}/${r.power}) ${pct(r.share)}`;
      });
      const mark = rows.some((r) => r.key === key && r.extra) ? '*' : '';
      lines.push(`| ${name}${mark} | ${mode === 'allCards' ? 'all cards' : 'collection'} | ${cells.join(' | ')} |`);
    }
  }
  return lines;
}
