import type { SyncJob } from './sync-runs';

export type CacheTag = 'catalog' | 'corpus' | 'recs';

/** Web app cache tags whose data each job changes (apps/web/src/lib/server/recs-cache.ts assigns them). */
const TAGS_BY_JOB: Record<SyncJob, CacheTag[]> = {
  scryfall_catalog: ['catalog', 'recs'],
  scryfall_printings: ['catalog', 'recs'],
  oracle_tags: ['catalog', 'recs'],
  corpus_aggregate: ['corpus', 'recs'],
  corpus_collate: [], // nothing the web app caches reads corpus; the aggregate that follows refreshes it
  edhrec_stats: [], // the retired import:edhrec; kept for its run history
  edhrec_pages: [], // raw: nothing the web app caches reads it
  spellbook_combos: [], // nor this
  mtgjson_precons: [], // a new precon may wait for the lists' own cache to run out
  precompute_commanders: ['corpus', 'recs'],
  precompute_baseline: ['corpus', 'recs'],
  precompute_scores: ['corpus', 'recs'],
  precompute_substitutes: ['catalog', 'recs'], // card pages (catalog) show a card's alternatives
  precompute_roles: ['recs'],
  precompute_combos: [], // combos are read per request, never cached
  precompute_pairs: [], // so are card pairs
  precompute_global_pairs: [],
  precompute_ease: [], // EASE weights are read per request
  precompute_grade: [], // the grade's inputs are read per request
  topdeck_entries: [], // raw: nothing the web app caches reads it
  manapool_prices: [], // store prices are read per cart, never cached
  cardkingdom_prices: [],
};

const TIMEOUT_MS = 10_000;

/**
 * Tells the web app that a job's committed changes make its cached pages stale. Needs WEB_APP_URL and
 * REVALIDATE_SECRET; without them it logs and does nothing, and caches expire on their own schedule. Never throws: the
 * data is already committed, so a failed refresh only delays when visitors see it.
 */
export async function refreshWebCaches(job: SyncJob): Promise<void> {
  await refreshWebCacheTags(job, TAGS_BY_JOB[job]);
}

/** `refreshWebCaches` for a change that isn't a sync run (an import), by its tags; `label` starts each log line. */
export async function refreshWebCacheTags(label: string, tags: readonly CacheTag[]): Promise<void> {
  const base = process.env.WEB_APP_URL;
  const secret = process.env.REVALIDATE_SECRET;
  if (tags.length === 0) return;
  if (!base || !secret) {
    console.log(`${label}: WEB_APP_URL or REVALIDATE_SECRET isn't set, so web caches (${tags.join(', ')}) weren't refreshed.`);
    return;
  }
  try {
    const res = await fetch(new URL('/api/internal/revalidate', base), {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tags }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    console.log(`${label}: refreshed web caches (${tags.join(', ')}).`);
  } catch (err) {
    console.warn(`${label}: refreshing web caches failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Asks the web app to email the platform admins anything new (a failed or stuck run, a source switched off, a new
 * error or report) and the day's digest when due; the web app holds the email key and the database decides what is
 * new. Same secret and same rules as the cache refresh: without WEB_APP_URL and REVALIDATE_SECRET it does nothing,
 * and it never throws.
 */
export async function requestAdminAlerts(): Promise<void> {
  const base = process.env.WEB_APP_URL;
  const secret = process.env.REVALIDATE_SECRET;
  if (!base || !secret) return;
  try {
    const res = await fetch(new URL('/api/internal/admin-alerts', base), {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { data?: { alerts?: number; digest?: boolean } };
    if (body.data?.alerts || body.data?.digest) {
      console.log(`worker: admin alerts sent (${body.data.alerts ?? 0} new${body.data.digest ? ', and the daily digest' : ''})`);
    }
  } catch (err) {
    console.warn(`worker: asking for admin alerts failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
