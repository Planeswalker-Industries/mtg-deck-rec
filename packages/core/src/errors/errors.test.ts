import { describe, expect, it } from 'vitest';
import { USER_AGENT } from '../index';
import {
  CHUNK_RELOAD_WINDOW_MS,
  MAX_CHUNK_RELOADS,
  MAX_ERROR_CONTEXT_KEYS,
  MAX_ERROR_DETAIL_BYTES,
  MAX_ERROR_MESSAGE_CHARS,
  boundContext,
  describeError,
  errorFingerprintSource,
  fitErrorDetail,
  isChunkLoadError,
  isOwnTraffic,
  nextChunkReload,
  normalizeErrorMessage,
  redactPersonalData,
  sitePath,
} from './index';

describe('normalizeErrorMessage', () => {
  it('makes repeats of one failure read the same', () => {
    expect(normalizeErrorMessage('Import 52 failed after 29,382 rows')).toBe(normalizeErrorMessage('Import 53 failed after 1,204 rows'));
    expect(normalizeErrorMessage('No deck 4f1c2a9e-1b2c-4d3e-8f90-0123456789ab')).toBe('no deck <id>');
    expect(normalizeErrorMessage('invalid input syntax for type uuid: "<user_id from step 1>"')).toBe(
      'invalid input syntax for type uuid: <value>',
    );
    expect(normalizeErrorMessage('GET /api/cards/search?q=sol failed')).toBe('get /api/cards/search?… failed');
  });

  it('keeps different failures apart', () => {
    expect(normalizeErrorMessage('canceling statement due to statement timeout')).not.toBe(
      normalizeErrorMessage('duplicate key value violates unique constraint'),
    );
  });
});

describe('errorFingerprintSource', () => {
  it('ignores what changes between occurrences but not where it happened', () => {
    const a = errorFingerprintSource({
      source: 'server',
      area: 'collection.saveBatch',
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'import 52',
    });
    const b = errorFingerprintSource({
      source: 'server',
      area: 'collection.saveBatch',
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'import 53',
    });
    const c = errorFingerprintSource({
      source: 'client',
      area: 'collection.saveBatch',
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'import 53',
    });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("keeps a visitor's as it was and gives our own failure another", () => {
    const failure = { source: 'server', area: 'recs.build', code: 'UPSTREAM_UNAVAILABLE', message: 'Import 52 failed' } as const;
    const visitor = 'server|recs.build|UPSTREAM_UNAVAILABLE|import <n> failed';
    expect(errorFingerprintSource(failure)).toBe(visitor);
    expect(errorFingerprintSource({ ...failure, origin: 'visitor' })).toBe(visitor);
    expect(errorFingerprintSource({ ...failure, origin: 'own' })).toBe(`own|${visitor}`);
  });
});

describe('isOwnTraffic', () => {
  const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15';
  const live = (headers: Record<string, string>) => isOwnTraffic({ preview: false, headers: new Headers(headers) });

  it('knows our scripts by their user agent, in any version', () => {
    expect(live({ 'user-agent': USER_AGENT })).toBe(true);
    expect(live({ 'User-Agent': 'SpellChasm/2.0' })).toBe(true);
    // The smoke run's browser (apps/web/playwright.config.ts): ours first, then its own.
    expect(live({ 'user-agent': `${USER_AGENT} ${BROWSER}` })).toBe(true);
  });

  it('knows a preview whatever the request says', () => {
    expect(isOwnTraffic({ preview: true, headers: new Headers({ 'user-agent': BROWSER }) })).toBe(true);
    expect(isOwnTraffic({ preview: true, headers: new Headers({ 'user-agent': USER_AGENT, authorization: 'Bearer x' }) })).toBe(true);
    expect(isOwnTraffic({ preview: true, headers: null })).toBe(true);
  });

  it("keeps the worker's and the crawl's calls, which send a secret, as real ones", () => {
    expect(live({ 'user-agent': USER_AGENT, authorization: 'Bearer x' })).toBe(false);
    // Sent but empty (a secret that isn't set) is still their call.
    expect(live({ 'user-agent': USER_AGENT, authorization: '' })).toBe(false);
  });

  it('takes every other user agent as a visitor', () => {
    expect(live({ 'user-agent': BROWSER })).toBe(false);
    expect(live({ 'user-agent': `${BROWSER} SpellChasm/0.1` })).toBe(false);
    expect(live({ 'user-agent': 'SpellChasmFan/1.0' })).toBe(false);
    expect(live({ 'user-agent': '' })).toBe(false);
  });

  it('takes what it cannot read as a visitor', () => {
    expect(live({})).toBe(false);
    expect(isOwnTraffic({ preview: false, headers: null })).toBe(false);
    const broken = {
      get: (): string => {
        throw new Error('no request');
      },
    };
    expect(isOwnTraffic({ preview: false, headers: broken })).toBe(false);
    const halfBroken = {
      get: (name: string) => {
        if (name === 'user-agent') return USER_AGENT;
        throw new Error('no request');
      },
    };
    expect(isOwnTraffic({ preview: false, headers: halfBroken })).toBe(false);
  });
});

describe('describeError', () => {
  it('keeps an error, its database fields and its causes', () => {
    const root = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014', hint: 'try less' });
    const err = new Error('Finishing the collection import failed', { cause: root });
    const described = describeError(err);
    expect(described.name).toBe('Error');
    expect(described.message).toBe('Finishing the collection import failed');
    expect(described.stack).toContain('Finishing the collection import failed');
    expect(described.causes?.[0]).toMatchObject({
      message: 'canceling statement due to statement timeout',
      code: '57014',
      hint: 'try less',
    });
  });

  it('reads a plain error object the way Supabase returns one', () => {
    expect(describeError({ message: 'permission denied', code: '42501', details: null })).toEqual({
      name: 'NonError',
      message: 'permission denied',
      code: '42501',
    });
  });

  it('copes with anything thrown', () => {
    expect(describeError('boom')).toEqual({ name: 'NonError', message: 'boom' });
    expect(describeError(undefined).message).toBe('undefined');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => describeError(circular)).not.toThrow();
    expect(describeError(new Error('x'.repeat(MAX_ERROR_MESSAGE_CHARS * 2))).message).toHaveLength(MAX_ERROR_MESSAGE_CHARS);
  });

  it('follows a cause chain only so far', () => {
    let err = new Error('0');
    for (let i = 1; i < 10; i += 1) err = new Error(String(i), { cause: err });
    expect(describeError(err).causes).toHaveLength(3);
  });
});

describe('boundContext', () => {
  it('keeps scalar facts only, and only so many', () => {
    const many = Object.fromEntries(Array.from({ length: MAX_ERROR_CONTEXT_KEYS + 5 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(boundContext(many) ?? {})).toHaveLength(MAX_ERROR_CONTEXT_KEYS);
    expect(boundContext({ rows: 3, deck: { cards: ['Sol Ring'] }, list: [1], ok: true, none: null, bad: Number.NaN })).toEqual({
      rows: 3,
      ok: true,
      none: null,
      bad: 'NaN',
    });
    expect(boundContext({ deck: {} })).toBeUndefined();
  });
});

describe('sitePath', () => {
  it('keeps the path and drops the rest', () => {
    expect(sitePath('/deck?list=Sol+Ring#top')).toBe('/deck');
    expect(sitePath('https://www.spellchasm.com/collection?x=1')).toBe('/collection');
    expect(sitePath('//evil.test/x')).toBeUndefined();
    expect(sitePath('not a url')).toBeUndefined();
    expect(sitePath(null)).toBeUndefined();
  });
});

describe('fitErrorDetail', () => {
  it('leaves a small detail alone', () => {
    const detail = { error: { name: 'Error', message: 'x' } };
    expect(fitErrorDetail(detail)).toBe(detail);
  });

  it('drops the bulkiest parts until it fits', () => {
    const big = 'x'.repeat(MAX_ERROR_DETAIL_BYTES);
    const fitted = fitErrorDetail({ error: { name: 'Error', message: 'm', stack: big }, context: { a: 1 } });
    expect(fitted).toEqual({ error: { name: 'Error', message: 'm' }, context: { a: 1 }, truncated: true });
    expect(fitErrorDetail({ blob: big })).toEqual({ truncated: true });
  });
});

describe('redactPersonalData', () => {
  it('takes email addresses out', () => {
    expect(redactPersonalData('Email address "player.one+mtg@example.co.uk" is invalid')).toBe('Email address "<email>" is invalid');
    expect(redactPersonalData('no address here @ all')).toBe('no address here @ all');
  });
});

describe('isChunkLoadError', () => {
  it('knows a chunk that failed to load', () => {
    const turbopack = Object.assign(new Error('Failed to load chunk /_next/static/immutable/chunks/269bhp5u2fa-n.js from module 964893'), {
      name: 'ChunkLoadError',
    });
    expect(isChunkLoadError(turbopack)).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 412 failed.'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/a.js'))).toBe(true);
  });

  it('leaves every other error alone', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError('Failed to load chunk')).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe('nextChunkReload', () => {
  const t0 = 1_000_000;

  it(`reloads ${MAX_CHUNK_RELOADS} times in a row, then stops`, () => {
    let state = nextChunkReload(null, '/deck', t0);
    expect(state).toEqual({ path: '/deck', count: 1, at: t0 });
    for (let i = 2; i <= MAX_CHUNK_RELOADS; i++) {
      state = nextChunkReload(state, '/deck', t0 + i);
      expect(state?.count).toBe(i);
    }
    expect(nextChunkReload(state, '/deck', t0 + MAX_CHUNK_RELOADS + 1)).toBeNull();
  });

  it('starts again on another page or after a quiet spell', () => {
    const spent = { path: '/deck', count: MAX_CHUNK_RELOADS, at: t0 };
    expect(nextChunkReload(spent, '/build', t0 + 1)?.count).toBe(1);
    expect(nextChunkReload(spent, '/deck', t0 + CHUNK_RELOAD_WINDOW_MS + 1)?.count).toBe(1);
  });
});
