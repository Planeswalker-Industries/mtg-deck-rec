import type { CardDocument, CollectionSchema, TagDocument } from './documents';

/**
 * Client for the search API (services/search-api), which is the only thing that talks to Typesense.
 *
 * Nothing here knows Typesense's REST API. The endpoints are shaped around the questions this project asks — "these
 * 500 cards", "does this slug have a page", "the play rates for these keys and cards" — so chunking, paging and the
 * search ranking live on the far side, in one place, instead of being rebuilt by every caller.
 *
 * Ours rather than a generated client for the same reason `parse/csv.ts` is ours: a dozen endpoints and a JSON wire
 * format. It also keeps `@mtg/core` dependency-free, which matters because the contract package is imported into
 * the browser bundle.
 *
 * Every call has a timeout. Reads never retry — the caller falls back to Postgres, which is always faster than
 * waiting twice. Writes never retry either: the queue the worker drains is the retry.
 */

/**
 * Where a failed read was when it failed, for the error ticket. `response` means no headers arrived; `body` means
 * they did and the download did not finish, which is a network or size problem rather than a slow engine.
 * `serverTiming` is the search API's own account (Typesense, encode) when its headers got here.
 */
export interface SearchFailureTiming {
  phase: 'response' | 'body';
  elapsedMs: number;
  serverTiming?: string;
}

export class SearchError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly timing?: SearchFailureTiming,
  ) {
    super(message);
    this.name = 'SearchError';
  }
}

export interface SearchClientConfig {
  /** The search API's base URL. */
  url: string;
  /** The read token for the app, or the admin token for the worker. */
  token: string;
  /** Reads sit on a request path with its own budget, so this is short on purpose. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 2_000;
/** Bulk imports and rebuilds are patient; they run after a sync has already committed. */
const WRITE_TIMEOUT_MS = 120_000;
/** Above the search API's own one-minute limit on a snapshot (typesense.SnapshotTimeout), so its answer arrives first. */
const SNAPSHOT_TIMEOUT_MS = 75_000;

export class SearchClient {
  private readonly base: string;
  private readonly token: string;
  private readonly timeoutMs: number;

  constructor({ url, token, timeoutMs = DEFAULT_TIMEOUT_MS }: SearchClientConfig) {
    this.base = url.replace(/\/+$/, '');
    this.token = token;
    this.timeoutMs = timeoutMs;
  }

  private async request<T>(
    path: string,
    {
      timeoutMs,
      body,
      method = 'GET',
      contentType = 'application/json',
    }: {
      timeoutMs?: number;
      body?: string;
      method?: string;
      contentType?: string;
    } = {},
  ): Promise<T> {
    const started = Date.now();
    let response: Response;
    try {
      response = await fetch(`${this.base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { 'content-type': contentType }),
        },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
        cache: 'no-store',
      });
    } catch (err) {
      // A timeout and a refused connection are the same answer to the caller: use Postgres.
      throw new SearchError(errorMessage(err), null, { phase: 'response', elapsedMs: Date.now() - started });
    }
    const serverTiming = response.headers.get('server-timing') ?? undefined;
    let text: string;
    try {
      // The timeout covers the download too, and a large answer can run out of it after the headers arrived.
      text = await response.text();
    } catch (err) {
      throw new SearchError(errorMessage(err), null, {
        phase: 'body',
        elapsedMs: Date.now() - started,
        ...(serverTiming === undefined ? {} : { serverTiming }),
      });
    }
    if (!response.ok) throw new SearchError(`HTTP ${response.status}: ${text.slice(0, 300)}`, response.status);
    return (text ? JSON.parse(text) : null) as T;
  }

  /** Unauthenticated on the far side, and the one call that says whether the index is usable at all. */
  async health(): Promise<boolean> {
    const result = await this.request<{ ok: boolean }>('/v1/health');
    return result?.ok === true;
  }

  // --- reads ---

  /**
   * The hottest call in the app: a swap pool is 220 cards, an add pool 400, a commander page 500.
   *
   * Name the `fields` you read. A whole document is about 1.7 KB, most callers read a fraction of it, and both the
   * engine's time and the download grow with what is sent. A search API from before `fields` ignores it and sends
   * whole documents, which still carry every field asked for.
   */
  async cardsByID(ids: readonly number[]): Promise<CardDocument[]>;
  async cardsByID<F extends keyof CardDocument>(ids: readonly number[], fields: readonly F[]): Promise<Pick<CardDocument, F>[]>;
  async cardsByID(ids: readonly number[], fields?: readonly (keyof CardDocument)[]): Promise<Partial<CardDocument>[]> {
    if (ids.length === 0) return [];
    const result = await this.request<{ cards: Partial<CardDocument>[] }>('/v1/cards/by-id', {
      method: 'POST',
      body: JSON.stringify(fields === undefined ? { ids: [...ids] } : { ids: [...ids], fields: [...fields] }),
    });
    return result.cards ?? [];
  }

  /**
   * Cards by name, and the deckbuilder's narrowed search.
   *
   * With `colorIdentity`, `cardTypes` or `manaValues` set this is the deckbuilder asking, and an empty `q` means browse
   * the filtered cards by play rate rather than search for nothing. `colorIdentity` is the deck's identity as WUBRG
   * letters, and `""` is a colourless deck — which is why it travels beside a `colorless` flag: an empty string and
   * an absent one are different questions and a query string cannot tell them apart. `cardTypes` must all be on the
   * card; `manaValues` are alternatives. Both travel comma-separated, as `type` and `mv`.
   */
  async searchCards({
    q,
    commanderOnly = false,
    limit = 8,
    colorIdentity,
    cardTypes,
    manaValues,
    offset,
    sort,
    builder = false,
  }: {
    q: string;
    commanderOnly?: boolean;
    limit?: number;
    colorIdentity?: string | undefined;
    cardTypes?: readonly string[] | undefined;
    manaValues?: readonly number[] | undefined;
    offset?: number | undefined;
    /** Alphabetical either way, in place of the ranking. */
    sort?: 'name_asc' | 'name_desc' | undefined;
    builder?: boolean;
  }): Promise<CardDocument[]> {
    const page = await this.searchCardsPage({ q, commanderOnly, limit, colorIdentity, cardTypes, manaValues, offset, sort, builder });
    return page.cards;
  }

  /** `searchCards` with how many cards match in all; null from a search API that doesn't say. */
  async searchCardsPage({
    q,
    commanderOnly = false,
    limit = 8,
    colorIdentity,
    cardTypes,
    manaValues,
    offset,
    sort,
    builder = false,
  }: Parameters<SearchClient['searchCards']>[0]): Promise<{ cards: CardDocument[]; found: number | null }> {
    const query = new URLSearchParams({ q, limit: String(limit) });
    if (commanderOnly) query.set('commanderOnly', '1');
    if (colorIdentity !== undefined) {
      query.set('colors', colorIdentity);
      if (colorIdentity === '') query.set('colorless', '1');
    }
    // The single-value names of old, so a search API from before lists refuses a list (400, and the app falls back)
    // rather than ignoring an unknown parameter and answering unfiltered.
    if (cardTypes !== undefined && cardTypes.length > 0) query.set('type', cardTypes.join(','));
    if (manaValues !== undefined && manaValues.length > 0) query.set('mv', manaValues.join(','));
    if (offset !== undefined && offset > 0) query.set('offset', String(offset));
    if (sort !== undefined) query.set('sort', sort);
    if (builder) query.set('builder', '1');
    const result = await this.request<{ cards: CardDocument[]; found?: number }>(`/v1/cards/search?${query}`);
    return { cards: result.cards ?? [], found: result.found ?? null };
  }

  /** Whether a slug is a real page. A hit is conclusive; the caller decides what a miss means. */
  async pageExists(kind: 'card' | 'commander', slug: string): Promise<boolean> {
    const result = await this.request<{ exists: boolean }>(`/v1/pages/${kind}/${encodeURIComponent(slug)}`);
    return result.exists === true;
  }

  /** Every Tagger tag. Paged on the far side, so this is one request rather than nineteen. */
  async allTags(): Promise<TagDocument[]> {
    const result = await this.request<{ tags: TagDocument[] }>('/v1/tags', { timeoutMs: Math.max(this.timeoutMs, 5_000) });
    return result.tags ?? [];
  }

  /** The cards a commander's decks play most, by shrunk inclusion — ids only; the caller scores them itself. */
  async commanderCardsTop({ keyIds, limit }: { keyIds: readonly number[]; limit: number }): Promise<number[]> {
    if (keyIds.length === 0) return [];
    const query = new URLSearchParams({ keyIds: keyIds.join(','), limit: String(limit) });
    const result = await this.request<{ cardIds: number[] }>(`/v1/commander-cards/top?${query}`);
    return result.cardIds ?? [];
  }

  // --- writes (the worker's admin token only) ---

  async listCollections(): Promise<{ name: string; numDocuments: number }[]> {
    const result = await this.request<{ collections: { name: string; numDocuments: number }[] }>('/v1/admin/collections', {
      timeoutMs: WRITE_TIMEOUT_MS,
    });
    return result.collections ?? [];
  }

  async collectionExists(name: string): Promise<boolean> {
    return (await this.listCollections()).some((c) => c.name === name);
  }

  async createCollection(schema: CollectionSchema): Promise<void> {
    await this.request('/v1/admin/collections', { method: 'POST', body: JSON.stringify(schema), timeoutMs: WRITE_TIMEOUT_MS });
  }

  async dropCollection(name: string): Promise<void> {
    await this.request(`/v1/admin/collections/${encodeURIComponent(name)}`, { method: 'DELETE', timeoutMs: WRITE_TIMEOUT_MS });
  }

  /** Bulk upsert as JSONL, which is what the far side hands Typesense unchanged. */
  async importDocuments(
    collection: string,
    documents: readonly Record<string, unknown>[],
  ): Promise<{ imported: number; failures: string[] }> {
    if (documents.length === 0) return { imported: 0, failures: [] };
    const result = await this.request<{ imported: number; failures: string[] }>(
      `/v1/admin/collections/${encodeURIComponent(collection)}/import`,
      {
        method: 'POST',
        body: documents.map((d) => JSON.stringify(d)).join('\n'),
        contentType: 'application/x-ndjson',
        timeoutMs: WRITE_TIMEOUT_MS,
      },
    );
    return { imported: result.imported ?? 0, failures: result.failures ?? [] };
  }

  /** True when a document was there to delete; false when it was already gone, which is the state the caller wanted. */
  async deleteDocument(collection: string, id: string): Promise<boolean> {
    const result = await this.request<{ deleted: boolean }>(
      `/v1/admin/collections/${encodeURIComponent(collection)}/documents/${encodeURIComponent(id)}`,
      { method: 'DELETE', timeoutMs: WRITE_TIMEOUT_MS },
    );
    return result.deleted === true;
  }

  /** The collection an alias points at, or null when there is no such alias. */
  async resolveAlias(name: string): Promise<string | null> {
    const result = await this.request<{ collectionName: string | null }>(`/v1/admin/aliases/${encodeURIComponent(name)}`, {
      timeoutMs: WRITE_TIMEOUT_MS,
    });
    return result.collectionName ?? null;
  }

  /** Points a stable name at a versioned collection, so a full rebuild is never a window with no index. */
  async upsertAlias(name: string, collectionName: string): Promise<void> {
    await this.request(`/v1/admin/aliases/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: JSON.stringify({ collectionName }),
      timeoutMs: WRITE_TIMEOUT_MS,
    });
  }

  /**
   * Asks Typesense for an internal snapshot, so a restart restores the aliases just moved instead of replaying them
   * from its log. Call it after every alias move. A search API from before the route answers 500: its error handler
   * turns Fiber's unknown-route 404 into one.
   */
  async snapshot(): Promise<void> {
    await this.request('/v1/admin/snapshot', { method: 'POST', timeoutMs: SNAPSHOT_TIMEOUT_MS });
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
