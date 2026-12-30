import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { politeFetch } from '../lib/http';
import { finishRun, startRun } from '../lib/sync-runs';
import { syncPrecons } from './sync-precons';

// Whole runs without a database or a download: the archive is built here, and `connect` hands out a table in memory that
// does what each of the job's queries asks. What a run leaves in the table is what is tested, run after run.

interface Row {
  slug: string;
  set_code: string;
  card_ids: number[];
  quantities: number[];
}

let table: Map<string, Row>;
let staged: Row[] = [];
/** Oracle ids the catalog doesn't have yet. */
let notInCatalog = new Set<string>();
const cardIds = new Map<string, number>();
const idOf = (oracleId: string) => cardIds.get(oracleId) ?? cardIds.set(oracleId, cardIds.size + 1).get(oracleId)!;

function answer(text: string, values: unknown[]): unknown[] {
  if (/^select slug, .* from public.mtgjson_precons/.test(text)) return [...table.values()];
  if (/from public.cards/.test(text))
    return (values[0] as string[]).filter((id) => !notInCatalog.has(id)).map((id) => ({ id: idOf(id), oracle_id: id }));
  if (/^insert into stg_precons/.test(text)) staged = (values[0] as { rows: Row[] }).rows;
  if (/insert into public.mtgjson_precons/.test(text)) {
    const changed = staged.filter((row) => JSON.stringify(table.get(row.slug)) !== JSON.stringify(row));
    for (const row of changed) table.set(row.slug, row);
    return [{ n: changed.length }];
  }
  if (/delete from public.mtgjson_precons/.test(text)) {
    const stay = new Set([...staged.map((row) => row.slug), ...(values[0] as string[])]);
    const gone = [...table.keys()].filter((slug) => !stay.has(slug));
    for (const slug of gone) table.delete(slug);
    return [{ n: gone.length }];
  }
  return [];
}
function memory() {
  const tag = (strings: TemplateStringsArray | Row[], ...values: unknown[]) =>
    'raw' in strings ? Promise.resolve(answer(strings.join('?').replace(/\s+/g, ' ').trim(), values)) : { rows: strings };
  return Object.assign(tag, { end: () => Promise.resolve(), release: () => {} });
}

vi.mock('../lib/db', () => ({ connect: () => memory(), reserve: (sql: unknown) => Promise.resolve(sql) }));
vi.mock('../lib/http', () => ({ politeFetch: vi.fn() }));
vi.mock('../lib/sync-runs', () => ({ startRun: vi.fn(), finishRun: vi.fn(() => Promise.resolve()), heartbeat: vi.fn() }));

const tarEntry = (name: string, body: string) => {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write(Buffer.byteLength(body).toString(8).padStart(11, '0'), 124);
  header.write('0', 156);
  return Buffer.concat([header, Buffer.from(body), Buffer.alloc((512 - (Buffer.byteLength(body) % 512)) % 512)]);
};
const card = (oracleId: string, count = 1) => ({ name: oracleId, count, identifiers: { scryfallOracleId: oracleId } });
type Files = Record<string, unknown>;
/** A precon's file: 100 cards, two of them its own. */
const deck = (n: number, over: Record<string, unknown> = {}) => ({
  data: {
    name: `Deck ${n}`,
    code: 'TST',
    type: 'Commander Deck',
    releaseDate: '2026-11-13',
    commander: [card(`commander-${n}`)],
    mainBoard: [card(`only-${n}`), card('forest', 98)],
    ...over,
  },
});
const fileOf = (n: number) => `AllDeckFiles/Deck${n}_TST.json`;
const slugOf = (n: number) => `deck-${n}-tst`;
const DECKS = 20;
const archive = (changes: Files = {}): Files => ({
  ...Object.fromEntries(Array.from({ length: DECKS }, (_, i) => [fileOf(i + 1), deck(i + 1)])),
  ...changes,
});

/** One run over an archive of these files; a string is a file's raw text, undefined leaves it out. */
async function run(files: Files) {
  const entries = Object.entries(files).filter(([, body]) => body !== undefined);
  const tar = Buffer.concat([
    ...entries.map(([name, body]) => tarEntry(name, typeof body === 'string' ? body : JSON.stringify(body))),
    Buffer.alloc(1024),
  ]);
  vi.mocked(politeFetch).mockResolvedValueOnce(new Response(gzipSync(tar)));
  vi.mocked(startRun).mockResolvedValueOnce({ kind: 'started', runId: 1, previousMetrics: { precons: table.size } });
  return syncPrecons();
}
const metrics = () => vi.mocked(finishRun).mock.lastCall?.[3]?.metrics;

beforeEach(async () => {
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  table = new Map();
  notInCatalog = new Set();
  await run(archive());
  expect(table.size).toBe(DECKS);
});
afterEach(() => {
  process.exitCode = 0;
  vi.restoreAllMocks();
});

describe('syncPrecons', () => {
  it.each<[string, unknown]>([
    ['a card without an id', deck(1, { mainBoard: [{ name: 'No id', count: 99 }] })],
    ['too few cards', deck(1, { mainBoard: [card('forest', 40)] })],
    ['no name', deck(1, { name: null })],
    ['no type', deck(1, { type: null })],
    ['no deck at all', {}],
    ['text that is no JSON', '{"data": {"type": "Commander Deck", '],
  ])('keeps the row of a precon whose file has %s', async (_, broken) => {
    const before = table.get(slugOf(1));
    expect(await run(archive({ [fileOf(1)]: broken }))).toBe('succeeded');
    expect(table.get(slugOf(1))).toEqual(before);
    expect(table.size).toBe(DECKS);
    expect(metrics()).toMatchObject({ precons: DECKS - 1, malformed: 1, kept: 1 });
  });

  it('still writes the readable decks of a partly broken archive', async () => {
    const changed = deck(2, { mainBoard: [card('only-2'), card('forest', 97), card('new')] });
    await run(archive({ [fileOf(1)]: {}, [fileOf(2)]: changed, [fileOf(21)]: deck(21) }));
    expect(table.get(slugOf(2))?.card_ids).toContain(idOf('new'));
    expect(table.has(slugOf(21))).toBe(true);
    expect(table.has(slugOf(1))).toBe(true);
  });

  it('knows a deck by what its file says when the file has another name', async () => {
    const changed = deck(1, { mainBoard: [card('only-1'), card('forest', 97), card('new')] });
    await run(archive({ [fileOf(1)]: undefined, 'AllDeckFiles/renamed.json': changed, [fileOf(2)]: {} }));
    expect(table.get(slugOf(1))?.card_ids).toContain(idOf('new'));
    expect(metrics()).toMatchObject({ precons: DECKS - 1, kept: 1 });
  });

  it('removes a precon whose file is gone from an archive that reads whole', async () => {
    await run(archive({ [fileOf(1)]: undefined }));
    expect(table.has(slugOf(1))).toBe(false);
    expect(table.size).toBe(DECKS - 1);
  });

  it("doesn't trust a missing file while others can't be read, and removes it once they can", async () => {
    await run(archive({ [fileOf(1)]: undefined, [fileOf(2)]: {} }));
    expect(table.size).toBe(DECKS);
    await run(archive({ [fileOf(1)]: undefined }));
    expect([...table.keys()]).not.toContain(slugOf(1));
    expect(table.has(slugOf(2))).toBe(true);
  });

  it.each(['Theme Deck', 'Commander Deck (Reprint)'])(
    'keeps a precon whose file turns up typed "%s", and follows it once it reads again',
    async (type) => {
      const before = table.get(slugOf(1));
      await run(archive({ [fileOf(1)]: deck(1, { type }) }));
      expect(table.get(slugOf(1))).toEqual(before);
      expect(table.size).toBe(DECKS);
      expect(metrics()).toMatchObject({ precons: DECKS - 1, malformed: 1, kept: 1 });

      await run(archive({ [fileOf(1)]: deck(1, { mainBoard: [card('only-1'), card('forest', 97), card('fixed')] }) }));
      expect(table.get(slugOf(1))?.card_ids).toContain(idOf('fixed'));
      expect(metrics()).toMatchObject({ precons: DECKS, malformed: 0, kept: 0 });
    },
  );

  it('still passes over another product it never held', async () => {
    await run(archive({ [fileOf(21)]: deck(21, { type: 'Theme Deck', name: 'Commander Deck' }) }));
    expect(table.size).toBe(DECKS);
    expect(metrics()).toMatchObject({ malformed: 0, kept: 0 });
  });

  it('takes the new list when a broken file reads again', async () => {
    await run(archive({ [fileOf(1)]: {} }));
    await run(archive({ [fileOf(1)]: deck(1, { mainBoard: [card('only-1'), card('forest', 97), card('fixed')] }) }));
    expect(table.get(slugOf(1))?.card_ids).toContain(idOf('fixed'));
    expect(metrics()).toMatchObject({ precons: DECKS, malformed: 0, kept: 0 });
  });

  it("doesn't put a Collector's Edition beside the plain deck it repeats", async () => {
    const collector = { 'AllDeckFiles/Deck1CollectorsEdition_TST.json': deck(1, { name: "Deck 1 Collector's Edition" }) };
    await run(archive({ ...collector, [fileOf(1)]: {} }));
    expect([...table.keys()].filter((slug) => slug.startsWith('deck-1-'))).toEqual([slugOf(1)]);
  });

  it('keeps the row of a deck that waits for the catalog, in a clean archive too', async () => {
    const before = table.get(slugOf(1));
    notInCatalog.add('unknown');
    await run(
      archive({ [fileOf(1)]: deck(1, { mainBoard: [card('unknown', 99)] }), [fileOf(21)]: deck(21, { commander: [card('unknown')] }) }),
    );
    expect(table.get(slugOf(1))).toEqual(before);
    expect(table.has(slugOf(21))).toBe(false);
    expect(metrics()).toMatchObject({ waiting: 2, malformed: 0 });
  });

  it('changes nothing when more than a tenth of the precons held are unreadable, week after week', async () => {
    const broken = Object.fromEntries([1, 2, 3].map((n) => [fileOf(n), {}]));
    for (let week = 0; week < 2; week++) expect(await run(archive(broken))).toBe('failed_sanity');
    expect(table.size).toBe(DECKS);
  });
});
