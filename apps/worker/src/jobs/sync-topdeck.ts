import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { normalizeName, topdeckDeck, topdeckTournaments, type TopdeckCardLine, type TopdeckTournament } from '@mtg/core/parse';
import { connect, type Sql } from '../lib/db';
import { politeFetch, RateLimiter } from '../lib/http';
import { finishRun, heartbeat, startRun, type SyncMetrics } from '../lib/sync-runs';

/** TopDeck's tournament search. Its terms: the key stays server-side, and the data is credited where it shows. */
const SEARCH_URL = 'https://topdeck.gg/api/v2/tournaments';
const GAME = 'Magic: The Gathering';
/** Only what the corpus and a later win-rate study need: never the players' names or ids. */
const COLUMNS = ['decklist', 'wins', 'draws', 'losses'];
const KEY_ENV = 'TOPDECK_API_KEY';

const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const TOO_MANY_REQUESTS = 429;
/** Server errors are retried by politeFetch; 429 is read here, since a spent daily budget waits until UTC midnight. */
const SERVER_ERRORS = new Set([500, 502, 503, 504]);
const PASSED = new Set([UNAUTHORIZED, FORBIDDEN, TOO_MANY_REQUESTS]);
/** A per-minute limit asks for a short wait; anything longer is the daily budget, and the run stops for the day. */
const MAX_RATE_WAIT_S = 120;
const MAX_RATE_RETRIES = 3;

const MS_PER_S = 1000;
const S_PER_DAY = 86_400;
/**
 * A window's tournaments that TopDeck no longer returns are removed only when it returned at least this share of the
 * ones held, so a short answer can't empty a window.
 */
const MIN_RETURNED_SHARE = 0.8;
/** Fewer held tournaments than this never trip the share gate: a few deleted events are ordinary. */
const MIN_HELD_GATED = 10;
/** The unknown card names a run logs, most frequent first: enough to see why lists don't resolve. */
const UNKNOWN_NAMES_LOGGED = 10;

const settingsSchema = z.object({
  format: z.string().min(1),
  participantMin: z.number().int().min(0),
  /** The first day fetched, YYYY-MM-DD. */
  backfillFrom: z.iso.date(),
  windowDays: z.number().int().positive(),
  resyncDays: z.number().int().min(0),
  requestIntervalMs: z.number().int().positive(),
  /** Set when a block switched TopDeck off; only a person clears it. */
  disabledReason: z.string().optional(),
});
type TopdeckSettings = z.infer<typeof settingsSchema>;

async function loadSettings(sql: Sql): Promise<TopdeckSettings> {
  const [row] = await sql<{ value: unknown }[]>`select value from public.app_config where key = 'topdeck'`;
  const parsed = settingsSchema.safeParse(row?.value);
  if (!parsed.success) throw new Error(`app_config.topdeck is missing or malformed: ${parsed.error.message}`);
  return parsed.data;
}

class BlockedError extends Error {}
class BudgetError extends Error {}

/** A refusal switches TopDeck off and says so in the audit log, like a crawl source; a person turns it back on. */
async function disable(sql: Sql, reason: string): Promise<never> {
  await sql`
    update public.app_config set value = value || jsonb_build_object('disabledReason', ${reason}::text), updated_at = now()
    where key = 'topdeck'
  `;
  await sql`insert into public.audit_log (action, payload) values ('topdeck.disabled', ${sql.json({ reason })})`;
  throw new BlockedError(`${reason}: switched TopDeck off (app_config.topdeck.disabledReason). Tell the owner rather than work around it.`);
}

/**
 * How a name can name a card, strongest first: a card's full name beats a face's (Demonic Tutor the card, not the back
 * of Emeritus of Woe // Demonic Tutor), which beats a flavor or Alchemy name.
 */
const NAME_KINDS = ['full', 'face', 'flavor', 'alchemy'] as const;

/** Card names to oracle ids: at the strongest kind that matches, a name counts only when it names one live card. */
async function loadOracleResolver(sql: Sql): Promise<(name: string) => string | null> {
  const rows = await sql<{ name_normalized: string; kind: string; oracle_id: string }[]>`
    select n.name_normalized, n.kind, c.oracle_id::text as oracle_id
    from public.card_names n join public.cards c on c.id = n.card_id
    where c.deleted_at is null
  `;
  const byName = new Map<string, Map<string, Set<string>>>();
  for (const r of rows) {
    let kinds = byName.get(r.name_normalized);
    if (!kinds) byName.set(r.name_normalized, (kinds = new Map()));
    let ids = kinds.get(r.kind);
    if (!ids) kinds.set(r.kind, (ids = new Set()));
    ids.add(r.oracle_id);
  }
  return (name) => {
    const kinds = byName.get(normalizeName(name));
    if (!kinds) return null;
    for (const kind of NAME_KINDS) {
      const ids = kinds.get(kind);
      if (ids) return ids.size === 1 ? ([...ids][0] ?? null) : null;
    }
    return null;
  };
}

type DeckRow = {
  source_deck_id: string;
  commanders: string[];
  card_oracle_ids: string[];
  quantities: number[];
  deck_size: number;
  content_hash: string;
  listed_updated_at: string;
  last_updated_at: string;
  tid: string;
  standing: number;
  wins: number;
  draws: number;
  losses: number;
};

/** Oracle ids and copies, merged by card and sorted; the names that don't resolve go into `missing`. */
function resolveLines(lines: TopdeckCardLine[], resolve: (name: string) => string | null, missing: string[]): Map<string, number> {
  const byOracle = new Map<string, number>();
  for (const line of lines) {
    const oracleId = resolve(line.name);
    if (oracleId === null) missing.push(line.name);
    else byOracle.set(oracleId, (byOracle.get(oracleId) ?? 0) + line.quantity);
  }
  return new Map([...byOracle].sort(([a], [b]) => a.localeCompare(b)));
}

/** An entry still on TopDeck whose list names a card the catalog can't place: kept, and retried after a catalog update. */
type UnresolvedRow = { tid: string; standing: number; unknown_names: string[] };

/** A window's entries: those with a resolved list, and those whose list didn't resolve. */
interface WindowEntries {
  decks: DeckRow[];
  unresolved: UnresolvedRow[];
}

/** Over sorted commanders and card/quantity pairs: a reshuffled list doesn't rewrite the row. */
const contentHash = (commanders: string[], cards: Map<string, number>) =>
  createHash('sha256')
    .update(`${commanders.join(',')}|${[...cards].map(([id, n]) => `${id}:${n}`).join(',')}`)
    .digest('hex');

interface WindowCounts {
  malformed: number;
  tournaments: number;
  otherFormat: number;
  entries: number;
  noDeck: number;
  unresolved: number;
}

/**
 * A tournament's entries: a raw row for each with a full, resolved list, and an unresolved row for each whose hosted
 * list names a card the catalog can't place. An entry with no hosted list (none, or a link) is neither: it has no deck.
 */
function windowEntries(
  t: TopdeckTournament,
  resolve: (name: string) => string | null,
  counts: WindowCounts,
  unknown: Map<string, number>,
  into: WindowEntries,
): void {
  const started = t.startedAt.toISOString();
  for (const entry of t.entries) {
    counts.entries++;
    const deck = topdeckDeck(entry);
    if (!deck) {
      counts.noDeck++;
      continue;
    }
    const missing: string[] = [];
    const commanders = resolveLines(deck.commanders, resolve, missing);
    const cards = resolveLines(deck.cards, resolve, missing);
    if (missing.length > 0) {
      counts.unresolved++;
      for (const name of missing) unknown.set(name, (unknown.get(name) ?? 0) + 1);
      into.unresolved.push({ tid: t.tid, standing: entry.standing, unknown_names: [...new Set(missing)].sort() });
      continue;
    }
    const commanderIds = [...commanders.keys()];
    const size = [...commanders.values(), ...cards.values()].reduce((sum, n) => sum + n, 0);
    into.decks.push({
      source_deck_id: `${t.tid}:${entry.standing}`,
      commanders: commanderIds,
      card_oracle_ids: [...cards.keys()],
      quantities: [...cards.values()],
      deck_size: size,
      content_hash: contentHash(commanderIds, cards),
      listed_updated_at: started,
      last_updated_at: started,
      tid: t.tid,
      standing: entry.standing,
      wins: entry.wins,
      draws: entry.draws,
      losses: entry.losses,
    });
  }
}

const entryKey = (tid: string, standing: number) => `${tid}:${standing}`;

/** One search: the tournaments that started in [from, to). */
async function search(sql: Sql, key: string, settings: TopdeckSettings, limiter: RateLimiter, from: number, to: number): Promise<unknown> {
  const body = JSON.stringify({
    game: GAME,
    format: settings.format,
    start: from,
    end: to - 1,
    participantMin: settings.participantMin,
    columns: COLUMNS,
  });
  for (let attempt = 0; ; attempt++) {
    const res = await politeFetch(SEARCH_URL, {
      limiter,
      method: 'POST',
      body,
      headers: { Authorization: key, 'Content-Type': 'application/json' },
      accept: 'application/json',
      retryStatuses: SERVER_ERRORS,
      passStatuses: PASSED,
    });
    if (res.status === UNAUTHORIZED || res.status === FORBIDDEN) {
      await res.body?.cancel();
      return disable(sql, `TopDeck answered ${res.status} to a tournament search`);
    }
    if (res.status === TOO_MANY_REQUESTS) {
      const retryAfter = Number(res.headers.get('retry-after'));
      await res.body?.cancel();
      if (!Number.isFinite(retryAfter) || retryAfter > MAX_RATE_WAIT_S || attempt >= MAX_RATE_RETRIES) {
        throw new BudgetError(
          `TopDeck's rate limit or daily read budget is spent (Retry-After ${res.headers.get('retry-after') ?? 'none'}): run again later.`,
        );
      }
      limiter.setIntervalMs(limiter.intervalMs * 2);
      await sleep(retryAfter * MS_PER_S);
      continue;
    }
    if (!(res.headers.get('content-type') ?? '').includes('json')) {
      await res.body?.cancel();
      return disable(sql, `TopDeck answered ${res.headers.get('content-type') ?? 'no content type'} instead of JSON`);
    }
    return res.json();
  }
}

/**
 * Writes one window's tournaments and decks, only what changed, and removes what TopDeck no longer returns. An entry
 * whose list didn't resolve is not a removal: its stored deck stays, and it is recorded to retry after a catalog update.
 */
async function writeWindow(
  sql: Sql,
  from: number,
  to: number,
  tournaments: TopdeckTournament[],
  { decks, unresolved }: WindowEntries,
  catalogEpoch: number,
) {
  const tournamentRows = tournaments.map((t) => ({
    tid: t.tid,
    format: t.format,
    started_at: t.startedAt.toISOString(),
    swiss_rounds: t.swissRounds,
    top_cut: t.topCut,
    players: t.entries.length,
  }));
  const tids = tournamentRows.map((t) => t.tid);
  return sql.begin(async (tx) => {
    const [held] = await tx<{ n: number }[]>`
      select count(*)::int as n from topdeck.tournaments
      where started_at >= to_timestamp(${from}) and started_at < to_timestamp(${to})
    `;
    const heldCount = held?.n ?? 0;
    const pruneTournaments = heldCount < MIN_HELD_GATED || tids.length >= heldCount * MIN_RETURNED_SHARE;
    const [tournamentsRemoved] = pruneTournaments
      ? await tx<{ n: number }[]>`
          with removed as (
            delete from topdeck.tournaments
            where started_at >= to_timestamp(${from}) and started_at < to_timestamp(${to}) and not (tid = any (${tids}::text[]))
            returning 1
          )
          select count(*)::int as n from removed
        `
      : [{ n: 0 }];
    const [tournamentsWritten] = await tx<{ n: number }[]>`
      with incoming as (
        select * from jsonb_to_recordset(${tx.json(tournamentRows)}::jsonb)
          as r (tid text, format text, started_at timestamptz, swiss_rounds smallint, top_cut smallint, players integer)
      ),
      written as (
        insert into topdeck.tournaments as t (tid, format, started_at, swiss_rounds, top_cut, players)
        select tid, format, started_at, swiss_rounds, top_cut, players from incoming
        on conflict (tid) do update set
          format = excluded.format, started_at = excluded.started_at, swiss_rounds = excluded.swiss_rounds,
          top_cut = excluded.top_cut, players = excluded.players, fetched_at = now()
        where (t.format, t.started_at, t.swiss_rounds, t.top_cut, t.players)
          is distinct from (excluded.format, excluded.started_at, excluded.swiss_rounds, excluded.top_cut, excluded.players)
        returning 1
      )
      select count(*)::int as n from written
    `;
    // An entry TopDeck no longer lists with a hosted list (a player's deletion, a removed list) leaves here. One whose
    // list is still there but didn't resolve keeps its stored deck.
    const kept = [...decks.map((d) => d.source_deck_id), ...unresolved.map((u) => entryKey(u.tid, u.standing))];
    const [decksRemoved] = await tx<{ n: number }[]>`
      with removed as (
        delete from topdeck.decks
        where tid = any (${tids}::text[]) and not (source_deck_id = any (${kept}::text[]))
        returning 1
      )
      select count(*)::int as n from removed
    `;
    // The retry list: these tournaments' entries that resolve now, or are gone, leave it; the rest are recorded with
    // this attempt's catalog.
    await tx`
      delete from topdeck.unresolved_entries
      where tid = any (${tids}::text[])
        and not ((tid || ':' || standing) = any (${unresolved.map((u) => entryKey(u.tid, u.standing))}::text[]))
    `;
    const [unresolvedWritten] = await tx<{ n: number }[]>`
      with incoming as (
        select * from jsonb_to_recordset(${tx.json(unresolved)}::jsonb) as r (tid text, standing smallint, unknown_names text[])
      ),
      written as (
        insert into topdeck.unresolved_entries as u (tid, standing, unknown_names, catalog_epoch)
        select tid, standing, unknown_names, ${catalogEpoch} from incoming
        on conflict (tid, standing) do update set
          unknown_names = excluded.unknown_names, catalog_epoch = excluded.catalog_epoch, seen_at = now()
        where (u.unknown_names, u.catalog_epoch) is distinct from (excluded.unknown_names, excluded.catalog_epoch)
        returning 1
      )
      select count(*)::int as n from written
    `;
    const [decksWritten] = await tx<{ n: number }[]>`
      with incoming as (
        select * from jsonb_to_recordset(${tx.json(decks)}::jsonb)
          as r (source_deck_id text, commanders uuid[], card_oracle_ids uuid[], quantities smallint[], deck_size integer,
                content_hash text, listed_updated_at timestamptz, last_updated_at timestamptz, tid text, standing smallint,
                wins smallint, draws smallint, losses smallint)
      ),
      written as (
        insert into topdeck.decks as d (
          source_deck_id, commanders, card_oracle_ids, quantities, deck_size, content_hash, listed_updated_at,
          last_updated_at, tid, standing, wins, draws, losses
        )
        select source_deck_id, commanders, card_oracle_ids, quantities, deck_size, content_hash, listed_updated_at,
               last_updated_at, tid, standing, wins, draws, losses
        from incoming
        on conflict (source_deck_id) do update set
          commanders = excluded.commanders, card_oracle_ids = excluded.card_oracle_ids, quantities = excluded.quantities,
          deck_size = excluded.deck_size, content_hash = excluded.content_hash,
          listed_updated_at = excluded.listed_updated_at, last_updated_at = excluded.last_updated_at,
          wins = excluded.wins, draws = excluded.draws, losses = excluded.losses, fetched_at = now()
        where (d.content_hash, d.last_updated_at, d.wins, d.draws, d.losses)
          is distinct from (excluded.content_hash, excluded.last_updated_at, excluded.wins, excluded.draws, excluded.losses)
        returning 1
      )
      select count(*)::int as n from written
    `;
    return {
      tournamentsWritten: tournamentsWritten?.n ?? 0,
      tournamentsRemoved: tournamentsRemoved?.n ?? 0,
      decksWritten: decksWritten?.n ?? 0,
      decksRemoved: decksRemoved?.n ?? 0,
      unresolvedWritten: unresolvedWritten?.n ?? 0,
      pruneSkipped: pruneTournaments ? 0 : 1,
    };
  });
}

const backfillSecond = (settings: TopdeckSettings) => Date.parse(`${settings.backfillFrom}T00:00:00Z`) / MS_PER_S;

/** The first second to read: the backfill start on a first run, else the resync span back from the newest held event. */
async function firstSecond(sql: Sql, settings: TopdeckSettings, now: number): Promise<number> {
  const backfill = backfillSecond(settings);
  const [newest] = await sql<{ at: Date | null }[]>`select max(started_at) as at from topdeck.tournaments`;
  if (!newest?.at) return backfill;
  const resync = now - settings.resyncDays * S_PER_DAY;
  return Math.max(backfill, Math.min(newest.at.getTime() / MS_PER_S, resync));
}

/**
 * The windows to read this run, as [from, to) seconds: first those before `first` holding an unresolved entry last
 * tried on an older catalog (so a list naming a new card resolves once the catalog has it, and a misspelt name costs
 * one search per catalog update, not one per run), then every window from `first` to now.
 */
async function windowsToRead(
  sql: Sql,
  settings: TopdeckSettings,
  first: number,
  now: number,
  catalogEpoch: number,
): Promise<[number, number][]> {
  const backfill = backfillSecond(settings);
  const windowS = settings.windowDays * S_PER_DAY;
  const stale = await sql<{ k: string }[]>`
    select distinct floor((extract(epoch from t.started_at) - ${backfill}) / ${windowS})::bigint::text as k
    from topdeck.unresolved_entries u
    join topdeck.tournaments t using (tid)
    where u.catalog_epoch < ${catalogEpoch} and t.started_at < to_timestamp(${first})
  `;
  const windows: [number, number][] = stale
    .map((r) => backfill + Number(r.k) * windowS)
    .sort((a, b) => a - b)
    .map((from) => [from, Math.min(from + windowS, first)]);
  for (let from = first; from < now; from += windowS) windows.push([from, Math.min(from + windowS, now)]);
  return windows;
}

/**
 * TopDeck's competitive EDH tournaments → topdeck.tournaments, topdeck.decks (T113), with the owner's written
 * permission. Searches a window of start dates at a time (app_config.topdeck), one search every requestIntervalMs,
 * from the backfill date on a first run and from `resyncDays` back on later ones, so an entry a player deleted leaves
 * within a run. Each window is written as it arrives, only where it changed. An entry without a hosted list (none, or
 * a link to another site) has no deck, and a stored one leaves. An entry whose list names a card the catalog can't
 * place keeps its stored deck and goes on topdeck.unresolved_entries; its window is read again after the next catalog
 * update.
 *
 * A 401 or 403, or an answer that isn't JSON, switches TopDeck off. A spent daily budget stops the run; the next
 * starts again where the held tournaments end. `--limit N` reads only the first N windows.
 */
export async function syncTopdeck({ limit }: { limit?: number } = {}): Promise<'succeeded' | 'skipped'> {
  const key = process.env[KEY_ENV];
  if (!key) throw new Error(`${KEY_ENV} is not set: TopDeck's API needs the owner's key in the worker's environment.`);
  const sql = connect();
  let runId: number | null = null;
  let windowsRead = 0;

  try {
    const settings = await loadSettings(sql);
    if (settings.disabledReason) {
      console.log(
        `topdeck_entries: TopDeck is switched off (${settings.disabledReason}). Clear app_config.topdeck.disabledReason to turn it back on.`,
      );
      return 'skipped';
    }
    // TopDeck adds results continuously, so a run is never skipped as unchanged.
    const start = await startRun(sql, 'topdeck_entries', { uri: SEARCH_URL, updatedAt: new Date().toISOString() }, true);
    if (start.kind === 'skipped') return 'skipped';
    runId = start.runId;

    const limiter = new RateLimiter(settings.requestIntervalMs);
    const resolve = await loadOracleResolver(sql);
    const now = Math.floor(Date.now() / MS_PER_S);
    const [epochRow] = await sql<{ epoch: string }[]>`select public.catalog_epoch() as epoch`;
    const catalogEpoch = Number(epochRow?.epoch ?? 0);
    const first = await firstSecond(sql, settings, now);
    const windows = await windowsToRead(sql, settings, first, now, catalogEpoch);
    const unknown = new Map<string, number>();
    const counts: WindowCounts = { tournaments: 0, otherFormat: 0, entries: 0, noDeck: 0, unresolved: 0, malformed: 0 };
    const written = {
      tournamentsWritten: 0,
      tournamentsRemoved: 0,
      decksWritten: 0,
      decksRemoved: 0,
      unresolvedWritten: 0,
      pruneSkipped: 0,
    };
    const retryWindows = windows.filter(([from]) => from < first).length;
    if (retryWindows > 0) {
      console.log(
        `topdeck_entries: ${retryWindows} earlier windows to read again (lists that didn't resolve; the catalog has moved since)`,
      );
    }

    for (const [from, to] of windows) {
      if (limit !== undefined && windowsRead >= limit) break;
      const parsed = topdeckTournaments(await search(sql, key, settings, limiter, from, to));
      if (!parsed) throw new Error('TopDeck answered a tournament search with something other than a list: its API changed.');
      counts.malformed += parsed.malformed;
      // A search is by format already; anything else that comes back is TopDeck's mistake, not a deck for us.
      const tournaments = parsed.tournaments.filter((t) => {
        const ok = t.format === settings.format;
        if (!ok) counts.otherFormat++;
        return ok;
      });
      counts.tournaments += tournaments.length;
      const entries: WindowEntries = { decks: [], unresolved: [] };
      for (const t of tournaments) windowEntries(t, resolve, counts, unknown, entries);
      const result = await writeWindow(sql, from, to, tournaments, entries, catalogEpoch);
      for (const [name, n] of Object.entries(result)) written[name as keyof typeof written] += n;
      windowsRead++;
      await heartbeat(sql, runId, windowsRead);
      console.log(
        `topdeck_entries: ${new Date(from * MS_PER_S).toISOString().slice(0, 10)}: ${tournaments.length} tournaments, ` +
          `${entries.decks.length} decks (${result.decksWritten} written, ${result.decksRemoved} removed), ` +
          `${entries.unresolved.length} unresolved`,
      );
    }

    const metrics: SyncMetrics = { windows: windowsRead, retryWindows, ...counts, ...written, limited: limit === undefined ? 0 : 1 };
    const rowsChanged = written.tournamentsWritten + written.tournamentsRemoved + written.decksWritten + written.decksRemoved;
    await finishRun(sql, runId, 'succeeded', { rowsRead: counts.entries, rowsChanged, metrics });
    console.log(
      `topdeck_entries: ${windowsRead} windows → ${counts.tournaments} tournaments, ${counts.entries} entries ` +
        `(${counts.noDeck} without a list, ${counts.unresolved} with an unknown card); ${written.decksWritten} decks written, ` +
        `${written.decksRemoved} removed, ${written.tournamentsRemoved} tournaments removed`,
    );
    if (unknown.size > 0) {
      const top = [...unknown].sort(([, a], [, b]) => b - a).slice(0, UNKNOWN_NAMES_LOGGED);
      console.log(`topdeck_entries: names the catalog doesn't know, most frequent first: ${top.map(([n, c]) => `${n} (${c})`).join('; ')}`);
    }
    return 'succeeded';
  } catch (err) {
    if (runId !== null) {
      await finishRun(sql, runId, 'failed', { rowsRead: windowsRead, error: err instanceof Error ? err.message : String(err) }).catch(
        () => {},
      );
    }
    if (err instanceof BlockedError || err instanceof BudgetError) process.exitCode = 1;
    throw err;
  } finally {
    await sql.end({ timeout: 5 });
  }
}
