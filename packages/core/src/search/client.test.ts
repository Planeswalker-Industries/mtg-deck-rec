import { afterEach, describe, expect, it, vi } from 'vitest';
import { SearchClient, SearchError } from './client';

const client = () => new SearchClient({ url: 'https://search.test', token: 't', timeoutMs: 1_000 });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SearchClient.cardsByID', () => {
  it('names the fields it reads, and sends none when asked for whole documents', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ cards: [{ card_id: 1 }] }));
      }),
    );
    await client().cardsByID([1, 2], ['card_id', 'tag_ids']);
    await client().cardsByID([1, 2]);
    expect(bodies).toEqual([{ ids: [1, 2], fields: ['card_id', 'tag_ids'] }, { ids: [1, 2] }]);
  });
});

describe('SearchClient.searchCardsPage', () => {
  it('reads how many cards match, and says null for a search API that does not tell', async () => {
    const answers = ['{"cards":[{"card_id":1}],"found":41}', '{"cards":[{"card_id":1}]}', '{"cards":[{"card_id":1}],"found":41}'];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(answers.shift())),
    );
    expect(await client().searchCardsPage({ q: 'angel' })).toEqual({ cards: [{ card_id: 1 }], found: 41 });
    expect(await client().searchCardsPage({ q: 'angel' })).toEqual({ cards: [{ card_id: 1 }], found: null });
    expect(await client().searchCards({ q: 'angel' })).toEqual([{ card_id: 1 }]);
  });
});

describe('SearchClient.snapshot', () => {
  it('posts to the admin route with no body, and a failed answer throws with its status', async () => {
    const calls: { url: string; method: string | undefined; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, method: init.method, body: init.body });
        return calls.length === 1
          ? new Response('{"success":true}')
          : new Response('{"error":"the search service could not answer"}', { status: 500 });
      }),
    );
    await client().snapshot();
    expect(calls).toEqual([{ url: 'https://search.test/v1/admin/snapshot', method: 'POST', body: undefined }]);

    const failure = await client()
      .snapshot()
      .catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(SearchError);
    expect((failure as SearchError).status).toBe(500);
  });
});

describe('SearchClient failures', () => {
  it('reports a download that fails after the headers as a SearchError with its timing', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, { headers: { 'server-timing': 'typesense;dur=12.0' } })),
    );

    const failure = await client()
      .cardsByID([1])
      .catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(SearchError);
    expect((failure as SearchError).timing).toMatchObject({ phase: 'body', serverTiming: 'typesense;dur=12.0' });
  });

  it('reports a request with no answer as the response phase', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }),
    );
    const failure = await client()
      .cardsByID([1])
      .catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(SearchError);
    expect((failure as SearchError).timing?.phase).toBe('response');
  });
});
