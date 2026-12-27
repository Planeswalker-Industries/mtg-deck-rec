import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drainSearchIndexQuietly } from '../jobs/sync-search-index';
import type { Sql } from './db';
import { finishRun } from './sync-runs';
import { refreshWebCaches } from './web-app';

// How a run ends, without a database: a stand-in for `public.sync_runs` with one row, which changes only as the query's
// own `where` allows. What follows a success is spied on.

vi.mock('../jobs/sync-search-index', () => ({ drainSearchIndexQuietly: vi.fn(() => Promise.resolve()) }));
vi.mock('./web-app', () => ({ refreshWebCaches: vi.fn(() => Promise.resolve()) }));

const RUN_ID = 7;

function runTable(status: string) {
  const run = { job: 'scryfall_catalog', status };
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    if (text.startsWith('update')) {
      if (text.includes("and status = 'running'") && run.status !== 'running') return Promise.resolve([]);
      run.status = String(values[0]);
    }
    return Promise.resolve([{ ...run }]);
  };
  return { run, sql: Object.assign(tag, { json: (value: unknown) => value }) as unknown as Sql };
}

beforeEach(() => {
  vi.mocked(drainSearchIndexQuietly).mockClear();
  vi.mocked(refreshWebCaches).mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('finishRun', () => {
  it('closes an open run and refreshes what a success changed', async () => {
    const { run, sql } = runTable('running');
    await finishRun(sql, RUN_ID, 'succeeded', { rowsRead: 3 });
    expect(run.status).toBe('succeeded');
    expect(drainSearchIndexQuietly).toHaveBeenCalledWith(sql, 'scryfall_catalog');
    expect(refreshWebCaches).toHaveBeenCalledWith('scryfall_catalog');
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('leaves an abandoned run abandoned, says so, and still refreshes what the job wrote', async () => {
    const { run, sql } = runTable('abandoned');
    await finishRun(sql, RUN_ID, 'succeeded', { rowsRead: 3 });
    expect(run.status).toBe('abandoned');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('already closed as abandoned'));
    expect(drainSearchIndexQuietly).toHaveBeenCalledTimes(1);
    expect(refreshWebCaches).toHaveBeenCalledTimes(1);
  });

  it('refreshes nothing for an abandoned run whose job then failed', async () => {
    const { run, sql } = runTable('abandoned');
    await finishRun(sql, RUN_ID, 'failed', { rowsRead: 0, error: 'gone' });
    expect(run.status).toBe('abandoned');
    expect(drainSearchIndexQuietly).not.toHaveBeenCalled();
    expect(refreshWebCaches).not.toHaveBeenCalled();
  });
});
