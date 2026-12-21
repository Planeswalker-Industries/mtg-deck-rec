import { cardKingdomPriceList, manaPoolPriceList, type StorePriceList } from '@mtg/core/parse';
import { connect, reserve, type Sql } from '../lib/db';
import { HttpError, politeFetch } from '../lib/http';
import { MEMORABILIA_SET_TYPE, MIN_STORE_PRICES_MINUTES } from '@mtg/core/worker';
import { finishRun, startRun, WORKER_ID, type SyncJob, type SyncMetrics } from '../lib/sync-runs';

/**
 * The stores' price lists → public.store_prices: per card, the lowest in-stock non-foil English price at Mana Pool and
 * at Card Kingdom, for the Buy dropdown's cart totals (owner, 2026-12-20), with that printing's product page there for
 * a single card's Buy (T156). One request per store a run. Card Kingdom
 * asks that its list be downloaded at most once an hour and queried from our own server, never per visitor; the
 * worker's schedule (`app_config.worker.storePricesEveryMinutes`) keeps to that. Both lists are fetched conditionally
 * (Card Kingdom by Last-Modified, Mana Pool by its ETag), so an unchanged list costs a 304. Same failure model as the
 * other syncs: stage, sanity-check, merge only the rows that differ in one transaction.
 */

export type Store = 'manapool' | 'cardkingdom';

interface StoreSource {
  job: SyncJob;
  url: string;
  read: (json: unknown) => StorePriceList;
}

const SOURCES: Record<Store, StoreSource> = {
  // Documented public API, no key: https://docs.manapool.com/ (robots.txt allows /api/).
  manapool: { job: 'manapool_prices', url: 'https://manapool.com/api/v1/prices/singles', read: manaPoolPriceList },
  // Given to the owner by Card Kingdom with the affiliate agreement (2026-12-20).
  cardkingdom: { job: 'cardkingdom_prices', url: 'https://api.cardkingdom.com/api/pricelist', read: cardKingdomPriceList },
};

export const STORES = Object.keys(SOURCES) as Store[];

/** HTTP's answer to a conditional request when nothing changed. */
const NOT_MODIFIED = 304;
/** Statuses that mean the store refused us: a block, or a welcome withdrawn. The store is switched off, never retried. */
const REFUSED = new Set([401, 403]);
/**
 * Statuses retried within a run: server errors only. A 429 is not retried here: the run fails and the next try waits
 * for the schedule (an hour), as Card Kingdom asks.
 */
const RETRY_IN_RUN = new Set([500, 502, 503, 504]);
/** A list that hasn't arrived after this long is given up on, so a stalled store never holds the worker. */
const FETCH_TIMEOUT_MS = 120_000;

/** Thrown when a store refused us; the store is switched off until the owner clears its reason. */
class StoreRefusedError extends Error {}

/** The store's switch-off reason (`app_config.store_prices.<store>.disabledReason`), or null while it is on. */
export async function storeDisabledReason(sql: Sql, store: Store): Promise<string | null> {
  const [row] = await sql<{ reason: string | null }[]>`
    select nullif(value -> ${store} ->> 'disabledReason', '') as reason from public.app_config where key = 'store_prices'
  `;
  return row?.reason ?? null;
}

/** Switches a store off after it refused us; a person turns it back on by clearing the reason. */
async function switchOff(sql: Sql, store: Store, reason: string): Promise<void> {
  await sql`
    insert into public.app_config (key, value) values ('store_prices', '{}'::jsonb) on conflict (key) do nothing
  `;
  await sql`
    update public.app_config
       set value = jsonb_set(value, array[${store}::text],
                             coalesce(value -> ${store}, '{}'::jsonb) || jsonb_build_object('disabledReason', ${reason}::text)),
           updated_at = now()
     where key = 'store_prices'
  `;
}

/** Records a run that failed before it could open (the download, or reading the list), so the schedule counts it. */
async function recordFailedFetch(sql: Sql, job: SyncJob, uri: string, error: string): Promise<void> {
  await sql`
    insert into public.sync_runs (job, status, source_uri, worker_id, finished_at, error)
    values (${job}, 'failed', ${uri}, ${WORKER_ID}, now(), ${error})
  `;
}

/** Whether any run of the job, of any outcome, started within the last `minutes`. */
async function ranWithin(sql: Sql, job: SyncJob, minutes: number): Promise<boolean> {
  const [row] = await sql<{ ran: boolean }[]>`
    select exists (
      select 1 from public.sync_runs where job = ${job}::public.sync_job and started_at > now() - make_interval(mins => ${minutes})
    ) as ran
  `;
  return row?.ran ?? false;
}
/** A store's list must price at least this share of the cards it priced last time, so a truncated list can't wipe them. */
const MIN_CARD_SHARE = 0.9;
/** More unreadable rows than this share means the list changed shape. */
const MAX_MALFORMED_SHARE = 0.01;
const BATCH_SIZE = 10_000; // rows per staging insert; three columns stays far under Postgres's 65,535 parameters

/** What the last successful run kept: the list's own date, and Mana Pool's ETag in the checkpoint. */
interface LastRun {
  sourceUpdatedAt: Date | null;
  etag: string | null;
  metrics: SyncMetrics | null;
}

async function lastRun(sql: Sql, job: SyncJob): Promise<LastRun | null> {
  const [row] = await sql<{ source_updated_at: Date | null; checkpoint: { etag?: unknown } | null; metrics: SyncMetrics | null }[]>`
    select source_updated_at, checkpoint, metrics
    from public.sync_runs
    where job = ${job} and status = 'succeeded'
    order by started_at desc
    limit 1
  `;
  if (!row) return null;
  return {
    sourceUpdatedAt: row.source_updated_at,
    etag: typeof row.checkpoint?.etag === 'string' ? row.checkpoint.etag : null,
    metrics: row.metrics,
  };
}

/** One store's list, merged into store_prices. */
export async function syncStorePrices(
  store: Store,
  { force = false }: { force?: boolean } = {},
): Promise<'succeeded' | 'skipped' | 'failed_sanity'> {
  const source = SOURCES[store];
  const sql = connect();
  let runId: number | null = null;
  let rowsRead = 0;
  try {
    const disabled = await storeDisabledReason(sql, store);
    if (disabled) {
      console.log(`${source.job}: switched off (${disabled}). Clear app_config.store_prices.${store}.disabledReason to turn it back on.`);
      return 'skipped';
    }
    // Card Kingdom allows one download an hour; a manual run inside that needs --force, and even then sends a
    // conditional request.
    if (!force && (await ranWithin(sql, source.job, MIN_STORE_PRICES_MINUTES))) {
      console.log(`${source.job}: ran within the last ${MIN_STORE_PRICES_MINUTES} minutes. Use --force to run again.`);
      return 'skipped';
    }
    const last = await lastRun(sql, source.job);
    const conditional: Record<string, string> = {};
    if (last?.etag) conditional['If-None-Match'] = last.etag;
    else if (last?.sourceUpdatedAt) conditional['If-Modified-Since'] = last.sourceUpdatedAt.toUTCString();

    let list: StorePriceList;
    let res: Response;
    try {
      res = await politeFetch(source.url, {
        accept: 'application/json',
        headers: conditional,
        passStatuses: new Set([NOT_MODIFIED]),
        retryStatuses: RETRY_IN_RUN,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.status === NOT_MODIFIED) {
        await res.body?.cancel();
        await sql`
          insert into public.sync_runs (job, status, source_uri, source_updated_at, worker_id, finished_at)
          values (${source.job}, 'skipped_unchanged', ${source.url}, ${last?.sourceUpdatedAt ?? null}, ${WORKER_ID}, now())
        `;
        console.log(`${source.job}: unchanged since the last run.`);
        return 'skipped';
      }
      // A challenge page or a truncated body fails here, as a failed run the schedule waits an hour after.
      list = source.read(await res.json());
    } catch (err) {
      if (err instanceof HttpError && REFUSED.has(err.status)) {
        const reason = `${err.message} (${new Date().toISOString().slice(0, 10)})`;
        // The run first, so the schedule counts the attempt even if the switch can't be written.
        await recordFailedFetch(sql, source.job, source.url, `${reason}: switched off`);
        await switchOff(sql, store, reason);
        throw new StoreRefusedError(
          `${source.job}: ${reason}. Switched off (app_config.store_prices.${store}.disabledReason); tell the owner rather than work around it.`,
        );
      }
      await recordFailedFetch(sql, source.job, source.url, err instanceof Error ? err.message : String(err));
      throw err;
    }

    rowsRead = list.rows;
    const lastModified = res.headers.get('last-modified');
    const updatedAt = list.asOf ?? (lastModified ? new Date(lastModified).toISOString() : new Date().toISOString());
    const etag = res.headers.get('etag');

    const start = await startRun(sql, source.job, { uri: source.url, updatedAt }, force);
    if (start.kind === 'skipped') {
      console.log(`${source.job}: the list is unchanged since the last successful run. Use --force to re-run.`);
      return 'skipped';
    }
    runId = start.runId;

    const db = await reserve(sql);
    let written = { cards: 0, changed: 0, removed: 0 };
    let metrics: SyncMetrics;
    try {
      await db`begin`;
      try {
        // Staged inside the transaction, so a rollback or commit drops them with it.
        await db`
          create temp table stg_printing_prices (printing_id uuid not null, usd numeric(10, 2) not null, url text) on commit drop
        `;
        const rows = [...list.prices].map(([printing_id, { usd, url }]) => ({ printing_id, usd, url }));
        for (let i = 0; i < rows.length; i += BATCH_SIZE) {
          await db`insert into stg_printing_prices ${db(rows.slice(i, i + BATCH_SIZE), 'printing_id', 'usd', 'url')}`;
        }
        // Per card, the lowest of its printings we know (English only: the catalog holds no others) and that
        // printing's page, leaving out printings no deck plays (Collectors' Edition, gold borders), as the card's
        // TCGplayer price does. Between equal prices, one with a page, then the lowest page, so an unchanged list picks
        // the same printing every run and writes nothing.
        await db`
          create temp table stg_card_prices on commit drop as
          select distinct on (p.card_id) p.card_id, s.usd, s.url
          from stg_printing_prices s
          join public.printings p on p.id = s.printing_id
          left join public.sets st on st.code = p.set_code
          where st.set_type is distinct from ${MEMORABILIA_SET_TYPE}
          order by p.card_id, s.usd, s.url nulls last
        `;
        const [{ n: cards } = { n: 0 }] = await db<{ n: number }[]>`select count(*)::int as n from stg_card_prices`;

        const malformedShare = list.rows > 0 ? list.malformed / list.rows : 1;
        const previousCards = last?.metrics?.cards ?? start.previousMetrics?.cards;
        metrics = { rows: list.rows, printings: list.prices.size, cards, malformed: list.malformed };
        if (!force && (cards === 0 || malformedShare > MAX_MALFORMED_SHARE || (previousCards && cards < previousCards * MIN_CARD_SHARE))) {
          await db`rollback`;
          const error = `sanity gate: ${cards} cards priced (previous ${previousCards ?? 'none'}), malformed ${(malformedShare * 100).toFixed(2)}%`;
          await finishRun(sql, runId, 'failed_sanity', { rowsRead, metrics, error });
          console.error(`${source.job}: ${error}. Prices unchanged; re-run with --force if this is expected.`);
          process.exitCode = 1;
          return 'failed_sanity';
        }

        const [changed] = await db<{ n: number }[]>`
          with written as (
            insert into public.store_prices as sp (store, card_id, usd, url)
            select ${store}, card_id, usd, url from stg_card_prices
            on conflict (store, card_id) do update set usd = excluded.usd, url = excluded.url
            where (sp.usd, sp.url) is distinct from (excluded.usd, excluded.url)
            returning 1
          )
          select count(*)::int as n from written
        `;
        // A card the list no longer prices is out of stock there: it has no row.
        const [removed] = await db<{ n: number }[]>`
          with removed as (
            delete from public.store_prices sp
            where sp.store = ${store} and not exists (select 1 from stg_card_prices s where s.card_id = sp.card_id)
            returning 1
          )
          select count(*)::int as n from removed
        `;
        if (etag) await db`update public.sync_runs set checkpoint = ${db.json({ etag })} where id = ${runId}`;
        await db`commit`;
        written = { cards, changed: changed?.n ?? 0, removed: removed?.n ?? 0 };
      } catch (err) {
        await db`rollback`.catch(() => {});
        throw err;
      }
    } finally {
      db.release();
    }

    await finishRun(sql, runId, 'succeeded', {
      rowsRead,
      rowsChanged: written.changed + written.removed,
      metrics,
      summary:
        `${source.job}: ${list.rows} rows → ${list.prices.size} printings in stock → ${written.cards} cards ` +
        `(${written.changed} written, ${written.removed} removed)` +
        (list.malformed > 0 ? `; ${list.malformed} rows unreadable` : ''),
    });
    return 'succeeded';
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (runId !== null) await finishRun(sql, runId, 'failed', { rowsRead, error: message }).catch(() => {});
    else console.error(`${source.job}: ${message}`);
    throw err;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Every store in turn; one store failing doesn't stop the other. */
export async function syncAllStorePrices({ force = false }: { force?: boolean } = {}): Promise<void> {
  let failed: unknown = null;
  for (const store of STORES) {
    try {
      await syncStorePrices(store, { force });
    } catch (err) {
      failed ??= err;
    }
  }
  if (failed) throw failed;
}
