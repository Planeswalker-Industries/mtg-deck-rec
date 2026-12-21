import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError, politeFetch } from '../lib/http';
import { finishRun, startRun } from '../lib/sync-runs';
import { syncStorePrices } from './sync-store-prices';

// The sync's failure paths without a database: `connect` and `reserve` hand out a recorder that answers each query by
// its text, the store's answer is stubbed, and the run bookkeeping is spied on. What a path must do is read from the
// queries it sent.

/** One query as sent: its text with `?` for each value, and the values. */
interface Sent {
  text: string;
  values: unknown[];
}

/** Answers to queries, matched on their text; a query nothing matches gets no rows. */
type Answers = [RegExp, unknown[]][];

const sent: Sent[] = [];
let answers: Answers = [];

function recorder() {
  const tag = (strings: TemplateStringsArray | unknown[], ...values: unknown[]) => {
    // `db(rows, 'col', …)`: a postgres.js insert helper, a value inside another query.
    if (!Array.isArray(strings) || !('raw' in strings)) return { helper: strings };
    const text = (strings as TemplateStringsArray).join('?').replace(/\s+/g, ' ').trim();
    sent.push({ text, values });
    const answer = answers.find(([pattern]) => pattern.test(text));
    return Promise.resolve(answer ? answer[1] : []);
  };
  return Object.assign(tag, {
    end: vi.fn(() => Promise.resolve()),
    json: (value: unknown) => value,
    release: vi.fn(),
  });
}

vi.mock('../lib/db', () => ({ connect: () => recorder(), reserve: (sql: unknown) => Promise.resolve(sql) }));
vi.mock('../lib/http', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/http')>()), politeFetch: vi.fn() }));
vi.mock('../lib/sync-runs', () => ({
  WORKER_ID: 'test',
  startRun: vi.fn(() => Promise.resolve({ kind: 'started', runId: 7, previousMetrics: null })),
  finishRun: vi.fn(() => Promise.resolve()),
}));

const MP_URL = 'https://manapool.com/api/v1/prices/singles';
const PRINTING = 'a363bc91-8278-448e-9d5c-564e4b51eb62';

/** A Mana Pool export with `rows` priced printings (all the same one) and `bad` unreadable rows. */
function manaPoolList(rows: number, bad = 0) {
  const good = { scryfall_id: PRINTING, price_cents: 125, url: 'https://manapool.com/card/4ed/117/abomination' };
  return {
    meta: { as_of: '2026-12-20T17:00:00Z' },
    data: [...Array.from({ length: rows }, () => good), ...Array.from({ length: bad }, () => ({ scryfall_id: 'x', price_cents: 1 }))],
  };
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } });

const textOf = (pattern: RegExp) => sent.filter((q) => pattern.test(q.text));

beforeEach(() => {
  sent.length = 0;
  answers = [];
  vi.mocked(politeFetch).mockReset();
  vi.mocked(startRun).mockClear();
  vi.mocked(finishRun).mockClear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('syncStorePrices', () => {
  it('fetches nothing from a store that is switched off', async () => {
    answers = [[/disabledReason/, [{ reason: 'HTTP 403 (2026-12-20)' }]]];
    await expect(syncStorePrices('manapool')).resolves.toBe('skipped');
    expect(politeFetch).not.toHaveBeenCalled();
  });

  it('waits out the hour unless forced', async () => {
    answers = [[/make_interval/, [{ ran: true }]]];
    await expect(syncStorePrices('cardkingdom')).resolves.toBe('skipped');
    expect(politeFetch).not.toHaveBeenCalled();
  });

  it('asks with the last ETag and records an unchanged list as skipped, opening no run', async () => {
    answers = [
      [
        /from public\.sync_runs where job = \? and status = 'succeeded'/,
        [{ source_updated_at: null, checkpoint: { etag: '"v1"' }, metrics: null }],
      ],
    ];
    vi.mocked(politeFetch).mockResolvedValue(new Response(null, { status: 304 }));
    await expect(syncStorePrices('manapool')).resolves.toBe('skipped');
    expect(vi.mocked(politeFetch).mock.calls[0]?.[1]).toMatchObject({ headers: { 'If-None-Match': '"v1"' } });
    expect(textOf(/'skipped_unchanged'/)).toHaveLength(1);
    expect(startRun).not.toHaveBeenCalled();
  });

  it('asks by date when the store gives no ETag', async () => {
    const at = new Date('2026-12-20T15:00:00Z');
    answers = [
      [/from public\.sync_runs where job = \? and status = 'succeeded'/, [{ source_updated_at: at, checkpoint: null, metrics: null }]],
    ];
    vi.mocked(politeFetch).mockResolvedValue(new Response(null, { status: 304 }));
    await syncStorePrices('cardkingdom');
    expect(vi.mocked(politeFetch).mock.calls[0]?.[1]).toMatchObject({ headers: { 'If-Modified-Since': at.toUTCString() } });
  });

  it('records a failed download as a failed run, so the schedule counts it, and stays on', async () => {
    vi.mocked(politeFetch).mockRejectedValue(new HttpError(503, MP_URL));
    await expect(syncStorePrices('manapool')).rejects.toThrow('HTTP 503');
    const failed = textOf(/insert into public\.sync_runs .* values \(\?, 'failed'/);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.values).toContain('HTTP 503 for ' + MP_URL);
    expect(textOf(/update public\.app_config/)).toHaveLength(0);
    expect(startRun).not.toHaveBeenCalled();
  });

  it('records a list that is not JSON (a challenge page) as a failed run', async () => {
    vi.mocked(politeFetch).mockResolvedValue(new Response('<html>Just a moment…</html>', { status: 200 }));
    await expect(syncStorePrices('manapool')).rejects.toThrow();
    expect(textOf(/insert into public\.sync_runs .* values \(\?, 'failed'/)).toHaveLength(1);
  });

  it.each([401, 403])('switches the store off after a %i and says to tell the owner', async (status) => {
    vi.mocked(politeFetch).mockRejectedValue(new HttpError(status, MP_URL));
    await expect(syncStorePrices('manapool')).rejects.toThrow(/Switched off .*tell the owner/);
    // The failed run first, then the switch.
    const runAt = sent.findIndex((q) => /insert into public\.sync_runs .* values \(\?, 'failed'/.test(q.text));
    const switchAt = sent.findIndex((q) => /update public\.app_config .*disabledReason/.test(q.text));
    expect(runAt).toBeGreaterThanOrEqual(0);
    expect(switchAt).toBeGreaterThan(runAt);
    expect(sent[switchAt]?.values).toContain('manapool');
  });

  it('keeps the prices when the list prices far fewer cards than last time', async () => {
    answers = [
      [
        /from public\.sync_runs where job = \? and status = 'succeeded'/,
        [{ source_updated_at: null, checkpoint: null, metrics: { cards: 100 } }],
      ],
      [/select count\(\*\)::int as n from stg_card_prices/, [{ n: 80 }]],
    ];
    vi.mocked(politeFetch).mockResolvedValue(json(manaPoolList(3)));
    await expect(syncStorePrices('manapool')).resolves.toBe('failed_sanity');
    expect(textOf(/^rollback$/)).toHaveLength(1);
    expect(textOf(/insert into public\.store_prices/)).toHaveLength(0);
    expect(textOf(/delete from public\.store_prices/)).toHaveLength(0);
    expect(vi.mocked(finishRun).mock.calls[0]?.[2]).toBe('failed_sanity');
    expect(process.exitCode).toBe(1);
  });

  it('keeps the prices when too many rows are unreadable', async () => {
    answers = [[/select count\(\*\)::int as n from stg_card_prices/, [{ n: 50 }]]];
    vi.mocked(politeFetch).mockResolvedValue(json(manaPoolList(98, 2)));
    await expect(syncStorePrices('manapool')).resolves.toBe('failed_sanity');
    expect(textOf(/insert into public\.store_prices/)).toHaveLength(0);
  });

  it('writes a list that passes: price and page, only where either changed, and keeps the ETag', async () => {
    answers = [[/select count\(\*\)::int as n from stg_card_prices/, [{ n: 1 }]]];
    vi.mocked(politeFetch).mockResolvedValue(json(manaPoolList(2), { etag: '"v2"' }));
    await expect(syncStorePrices('manapool')).resolves.toBe('succeeded');
    const staged = textOf(/insert into stg_printing_prices/)[0]?.values[0] as { helper: unknown[] };
    expect(staged.helper).toEqual([{ printing_id: PRINTING, usd: 1.25, url: 'https://manapool.com/card/4ed/117/abomination' }]);
    expect(
      textOf(/insert into public\.store_prices .*where \(sp\.usd, sp\.url\) is distinct from \(excluded\.usd, excluded\.url\)/),
    ).toHaveLength(1);
    expect(textOf(/update public\.sync_runs set checkpoint/)[0]?.values[0]).toEqual({ etag: '"v2"' });
    expect(textOf(/^commit$/)).toHaveLength(1);
    expect(vi.mocked(finishRun).mock.calls[0]?.[2]).toBe('succeeded');
  });
});
