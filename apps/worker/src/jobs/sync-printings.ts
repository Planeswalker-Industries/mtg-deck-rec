import { createHash } from 'node:crypto';
import { downloadBulk, getBulkIndex } from '../lib/bulk';
import { connect, reserve } from '../lib/db';
import { readJsonl, type JsonlStats } from '../lib/jsonl';
import { printingAliases, type PrintingAliasKind } from '../lib/printing-aliases';
import {
  isThemeCard,
  NON_DECK_LAYOUTS,
  rarityCode,
  TOKEN_PRINTING_COLUMNS,
  toTokenPrintingRow,
  type ScryfallPrinting,
  type TokenPrintingRow,
} from '../lib/scryfall-card';
import { finishRun, heartbeat, startRun } from '../lib/sync-runs';
import { MEMORABILIA_SET_TYPE } from '@mtg/core/worker';

interface PrintingRow {
  id: string;
  oracle_id: string;
  set_code: string;
  set_name: string;
  set_type: string;
  collector_number: string;
  lang: string;
  finishes: string[];
  promo: boolean;
  oversized: boolean;
  tcgplayer_id: number | null;
  tcgplayer_etched_id: number | null;
  usd: string | null;
  usd_foil: string | null;
  usd_etched: string | null;
  released_at: string | null;
  artist: string | null;
  /** public.printings.rarity (`rarityCode`). */
  rarity: number | null;
  content_hash: Buffer;
}

const PRINTING_COLUMNS = [
  'id',
  'oracle_id',
  'set_code',
  'set_name',
  'set_type',
  'collector_number',
  'lang',
  'finishes',
  'promo',
  'oversized',
  'tcgplayer_id',
  'tcgplayer_etched_id',
  'usd',
  'usd_foil',
  'usd_etched',
  'released_at',
  'artist',
  'rarity',
  'content_hash',
] as const satisfies readonly (keyof PrintingRow)[];

const BATCH_SIZE = 2000;
const HEARTBEAT_EVERY = 50_000;
const MAX_COUNT_DRIFT = 0.05;
const MAX_PARSE_ERROR_RATE = 0.001;
// Joins oracle id, kind and name into one Set key; no Scryfall name contains a NUL.
const ALIAS_KEY_SEPARATOR = '\0';

/** Rows counted per alias kind (`select kind, count(*) … group by kind`) as a record with every kind present. */
function countsByKind(rows: { kind: PrintingAliasKind; n: number }[]): Record<PrintingAliasKind, number> {
  const counts: Record<PrintingAliasKind, number> = { flavor: 0, printed: 0 };
  for (const r of rows) counts[r.kind] = r.n;
  return counts;
}

/**
 * All Cards → public.printings, public.card_stats, cheapest-printing prices on cards, and flavor and printed-name aliases
 * (`printingAliases`). Tokens and emblems → public.token_printings, which only collections read.
 * Paper printings only (collections are physical), and English only: other languages were ~81% of the rows on a 500 MB
 * database, and decks and recommendations are oracle-level. A collection row naming another language still resolves
 * to the card through the English printing, and keeps its own language. Run after sync:catalog.
 *
 * Staple score: ln(1 + Commander precons + 0.25 × product sets) / ln(31), capped at 1, counting English non-promo
 * printings in real products. Collated across functional twins, so a new rename of a staple inherits the staple's
 * score. Same failure model as the other syncs: stage, sanity-check, merge in one transaction.
 */
export async function syncPrintings({ force = false }: { force?: boolean } = {}): Promise<void> {
  const index = await getBulkIndex();
  const entry = index.find((e) => e.type === 'all_cards');
  if (!entry) throw new Error('all_cards is missing from the Scryfall bulk index');

  const sql = connect();
  let runId: number | null = null;
  const stats: JsonlStats = { lines: 0, parseErrors: 0 };

  try {
    const [catalog] = await sql<{ n: number }[]>`select count(*)::int as n from public.cards where deleted_at is null`;
    if (!catalog?.n) throw new Error('The card catalog is empty. Run sync:catalog first.');

    const start = await startRun(sql, 'scryfall_printings', { uri: entry.jsonl_download_uri, updatedAt: entry.updated_at }, force);
    if (start.kind === 'skipped') {
      console.log(`scryfall_printings: unchanged since the last successful run (${entry.updated_at}). Use --force to re-run.`);
      return;
    }
    runId = start.runId;
    const { filePath } = await downloadBulk(entry);

    const db = await reserve(sql);
    try {
      await db`
        create temp table stg_printings (
          id uuid primary key,
          oracle_id uuid not null,
          set_code text not null,
          set_name text not null,
          set_type text not null,
          collector_number text not null,
          lang text not null,
          finishes text[] not null,
          promo boolean not null,
          oversized boolean not null,
          tcgplayer_id integer,
          tcgplayer_etched_id integer,
          usd numeric(10, 2),
          usd_foil numeric(10, 2),
          usd_etched numeric(10, 2),
          released_at date,
          artist text,
          rarity smallint,
          content_hash bytea not null
        )
      `;
      await db`
        create temp table stg_token_printings (
          id uuid primary key,
          name text not null,
          type_line text not null,
          set_code text not null,
          collector_number text not null,
          finishes text[] not null,
          tcgplayer_id integer,
          images jsonb not null,
          content_hash bytea not null
        )
      `;
      await db`create temp table stg_printing_aliases (oracle_id uuid not null, kind text not null, name_normalized text not null)`;

      let rows: PrintingRow[] = [];
      let tokenRows: TokenPrintingRow[] = [];
      const aliasKeys = new Set<string>();
      let skipped = 0;
      const flush = async () => {
        if (rows.length > 0) await db`insert into stg_printings ${db(rows, ...PRINTING_COLUMNS)} on conflict (id) do nothing`;
        rows = [];
        if (tokenRows.length > 0) {
          await db`insert into stg_token_printings ${db(tokenRows, ...TOKEN_PRINTING_COLUMNS)} on conflict (id) do nothing`;
        }
        tokenRows = [];
      };

      for await (const p of readJsonl<ScryfallPrinting>(filePath, stats)) {
        if (stats.lines % HEARTBEAT_EVERY === 0) await heartbeat(sql, runId, stats.lines);
        const token = toTokenPrintingRow(p);
        if (token) {
          tokenRows.push(token);
          if (tokenRows.length >= BATCH_SIZE) await flush();
          continue;
        }
        const oracleId = p.oracle_id ?? p.card_faces?.[0]?.oracle_id;
        if (
          !oracleId ||
          NON_DECK_LAYOUTS.has(p.layout) ||
          isThemeCard(p.type_line) ||
          p.digital ||
          p.lang !== 'en' ||
          !(p.games ?? []).includes('paper')
        ) {
          skipped++;
          continue;
        }

        rows.push({
          id: p.id,
          oracle_id: oracleId,
          set_code: p.set.toUpperCase(),
          set_name: p.set_name,
          set_type: p.set_type,
          collector_number: p.collector_number,
          lang: p.lang,
          finishes: p.finishes,
          promo: p.promo,
          oversized: p.oversized,
          tcgplayer_id: p.tcgplayer_id ?? null,
          tcgplayer_etched_id: p.tcgplayer_etched_id ?? null,
          usd: p.prices.usd,
          usd_foil: p.prices.usd_foil,
          usd_etched: p.prices.usd_etched,
          released_at: p.released_at ?? null,
          // A double-faced printing may carry its artist on the faces only; the front face's is the one its art shows.
          artist: p.artist ?? p.card_faces?.[0]?.artist ?? null,
          rarity: rarityCode(p.rarity),
          content_hash: createHash('sha1')
            .update(
              JSON.stringify([
                p.set,
                p.collector_number,
                p.lang,
                p.finishes,
                p.tcgplayer_id,
                p.tcgplayer_etched_id,
                p.released_at,
                p.artist ?? p.card_faces?.[0]?.artist ?? null,
                rarityCode(p.rarity),
              ]),
            )
            .digest(),
        });
        // Only here, past the paper-English filter: printed_name on any other language is the translated name.
        for (const a of printingAliases(p)) aliasKeys.add([oracleId, a.kind, a.name_normalized].join(ALIAS_KEY_SEPARATOR));
        if (rows.length >= BATCH_SIZE) await flush();
      }
      await flush();

      const aliasRows = [...aliasKeys].map((key) => {
        const [oracle_id = '', kind = '', name_normalized = ''] = key.split(ALIAS_KEY_SEPARATOR);
        return { oracle_id, kind, name_normalized };
      });
      for (let i = 0; i < aliasRows.length; i += BATCH_SIZE) {
        await db`insert into stg_printing_aliases ${db(aliasRows.slice(i, i + BATCH_SIZE), 'oracle_id', 'kind', 'name_normalized')}`;
      }

      const [staged] = await db<{ n: number }[]>`select count(*)::int as n from stg_printings`;
      const stagedPrintings = staged?.n ?? 0;
      const [stagedTokenRows] = await db<{ n: number }[]>`select count(*)::int as n from stg_token_printings`;
      const stagedTokens = stagedTokenRows?.n ?? 0;
      const errorRate = stats.lines > 0 ? stats.parseErrors / stats.lines : 1;
      // Keyed `englishPrintings` since the English-only change: the old `printings` count included every language, so
      // comparing against it would trip the drift gate once for an intended drop.
      const previous = start.previousMetrics?.englishPrintings;
      const drift = previous ? Math.abs(stagedPrintings - previous) / previous : 0;
      const previousTokens = start.previousMetrics?.tokenPrintings;
      const tokenDrift = previousTokens ? Math.abs(stagedTokens - previousTokens) / previousTokens : 0;
      const metrics = {
        englishPrintings: stagedPrintings,
        tokenPrintings: stagedTokens,
        skipped,
        flavorNames: aliasRows.filter((r) => r.kind === 'flavor').length,
        printedNames: aliasRows.filter((r) => r.kind === 'printed').length,
        parseErrors: stats.parseErrors,
      };

      const countsOff = stagedPrintings === 0 || stagedTokens === 0 || drift > MAX_COUNT_DRIFT || tokenDrift > MAX_COUNT_DRIFT;
      if (!force && (countsOff || errorRate > MAX_PARSE_ERROR_RATE)) {
        const error = `sanity gate: ${stagedPrintings} printings (previous ${previous ?? 'none'}, drift ${(drift * 100).toFixed(1)}%), ${stagedTokens} tokens (previous ${previousTokens ?? 'none'}, drift ${(tokenDrift * 100).toFixed(1)}%), parse error rate ${(errorRate * 100).toFixed(3)}%`;
        await finishRun(sql, runId, 'failed_sanity', { rowsRead: stats.lines, metrics, error });
        console.error(`scryfall_printings: ${error}. Live tables unchanged; re-run with --force if this is expected.`);
        process.exitCode = 1;
        return;
      }

      await db`begin`;
      try {
        const [changed] = await db<{ n: number }[]>`
          with upserted as (
            insert into public.printings as p (
              id, card_id, set_code, collector_number, lang, finishes, is_digital,
              tcgplayer_id, tcgplayer_etched_id, usd, usd_foil, usd_etched, prices_as_of, released_at, artist, rarity, content_hash, deleted_at
            )
            select
              s.id, c.id, s.set_code, s.collector_number, s.lang, s.finishes, false,
              s.tcgplayer_id, s.tcgplayer_etched_id, s.usd, s.usd_foil, s.usd_etched, ${entry.updated_at}::timestamptz,
              s.released_at, s.artist, s.rarity, s.content_hash, null
            from stg_printings s
            join public.cards c on c.oracle_id = s.oracle_id and c.deleted_at is null
            on conflict (id) do update set
              card_id = excluded.card_id,
              set_code = excluded.set_code,
              collector_number = excluded.collector_number,
              lang = excluded.lang,
              finishes = excluded.finishes,
              tcgplayer_id = excluded.tcgplayer_id,
              tcgplayer_etched_id = excluded.tcgplayer_etched_id,
              usd = excluded.usd,
              usd_foil = excluded.usd_foil,
              usd_etched = excluded.usd_etched,
              prices_as_of = excluded.prices_as_of,
              released_at = excluded.released_at,
              artist = excluded.artist,
              rarity = excluded.rarity,
              content_hash = excluded.content_hash,
              deleted_at = null
            -- Rewrite only printings that changed. Updating all ~500k rows every run roughly doubled the table on
            -- disk, and nothing reads printings.prices_as_of, so it records when the price last changed.
            where p.content_hash is distinct from excluded.content_hash
               or p.card_id is distinct from excluded.card_id
               or p.usd is distinct from excluded.usd
               or p.usd_foil is distinct from excluded.usd_foil
               or p.usd_etched is distinct from excluded.usd_etched
               or p.deleted_at is not null
            returning 1
          )
          select count(*)::int as n from upserted
        `;

        await db`
          update public.printings p set deleted_at = now()
          where p.deleted_at is null and not exists (select 1 from stg_printings s where s.id = p.id)
        `;

        const [tokensWritten] = await db<{ n: number }[]>`
          with upserted as (
            insert into public.token_printings as t (
              id, name, type_line, set_code, collector_number, finishes, tcgplayer_id, images, content_hash, deleted_at
            )
            select id, name, type_line, set_code, collector_number, finishes, tcgplayer_id, images, content_hash, null
            from stg_token_printings
            on conflict (id) do update set
              name = excluded.name,
              type_line = excluded.type_line,
              set_code = excluded.set_code,
              collector_number = excluded.collector_number,
              finishes = excluded.finishes,
              tcgplayer_id = excluded.tcgplayer_id,
              images = excluded.images,
              content_hash = excluded.content_hash,
              deleted_at = null
            where t.content_hash is distinct from excluded.content_hash or t.deleted_at is not null
            returning 1
          )
          select count(*)::int as n from upserted
        `;
        const [tokensDropped] = await db<{ n: number }[]>`
          with dropped as (
            update public.token_printings t set deleted_at = now()
            where t.deleted_at is null and not exists (select 1 from stg_token_printings s where s.id = t.id)
            returning 1
          )
          select count(*)::int as n from dropped
        `;

        // card_stats, cheapest prices and flavor aliases are computed in full, but only rows that change are written:
        // rewriting every row leaves a dead version of each behind.
        await db`
          create temp table stg_card_stats_resolved as
          with per_card as (
            select
              c.id as card_id,
              count(*)::int as paper_printings,
              count(distinct s.set_code)::int as paper_sets,
              min(s.released_at) as first_printed_at,
              count(distinct s.set_code) filter (
                where s.lang = 'en' and not s.promo and not s.oversized
                  and s.set_type in ('expansion', 'core', 'masters', 'commander', 'draft_innovation', 'duel_deck',
                                     'eternal', 'starter', 'box', 'planechase', 'archenemy', 'arsenal', 'spellbook',
                                     'from_the_vault', 'premium_deck')
              )::int as product_sets,
              count(distinct s.set_code) filter (where s.set_type = 'commander' and not s.oversized)::int as commander_products
            from stg_printings s
            join public.cards c on c.oracle_id = s.oracle_id and c.deleted_at is null
            group by c.id
          ),
          cheapest as (
            select distinct on (c.id) c.id as card_id, s.id as printing_id, x.usd, x.finish
            from stg_printings s
            join public.cards c on c.oracle_id = s.oracle_id and c.deleted_at is null
            cross join lateral (values (s.usd, 'nonfoil', 0), (s.usd_foil, 'foil', 1), (s.usd_etched, 'etched', 2)) as x (usd, finish, preference)
            -- A printing no deck plays (Collectors' Edition, gold borders) is never the price to buy a card at.
            where x.usd is not null and s.set_type <> ${MEMORABILIA_SET_TYPE}
            -- The printing id breaks price ties, so a rerun picks the same printing and writes nothing.
            order by c.id, x.preference, x.usd, s.id
          ),
          grouped as (
            select
              coalesce(c.equivalence_base_id, c.id) as group_id,
              sum(p.product_sets)::int as product_sets,
              sum(p.commander_products)::int as commander_products
            from per_card p
            join public.cards c on c.id = p.card_id
            group by coalesce(c.equivalence_base_id, c.id)
          ),
          -- Commander precon inclusions are the main signal; plain reprints add a little. Log-scaled and capped so
          -- an old core-set common (many reprints, no precons) doesn't look like a Commander staple.
          scored as (
            select group_id, least(1, ln(1 + commander_products + 0.25 * product_sets) / ln(31))::real as staple_score
            from grouped
          )
          select
            p.card_id, p.paper_printings, p.paper_sets, g.commander_products, p.first_printed_at,
            ch.usd as cheapest_usd, ch.finish as cheapest_finish, ch.printing_id as cheapest_printing_id, sc.staple_score
          from per_card p
          join public.cards c on c.id = p.card_id
          join grouped g on g.group_id = coalesce(c.equivalence_base_id, c.id)
          join scored sc on sc.group_id = g.group_id
          left join cheapest ch on ch.card_id = p.card_id
        `;
        await db`
          delete from public.card_stats st
          where not exists (select 1 from stg_card_stats_resolved s where s.card_id = st.card_id)
        `;
        const [statsWritten] = await db<{ n: number }[]>`
          with written as (
            insert into public.card_stats as st (
              card_id, paper_printings, paper_sets, commander_products, first_printed_at, cheapest_usd, cheapest_finish,
              cheapest_printing_id, staple_score
            )
            select card_id, paper_printings, paper_sets, commander_products, first_printed_at, cheapest_usd, cheapest_finish,
              cheapest_printing_id, staple_score
            from stg_card_stats_resolved
            on conflict (card_id) do update set
              paper_printings = excluded.paper_printings,
              paper_sets = excluded.paper_sets,
              commander_products = excluded.commander_products,
              first_printed_at = excluded.first_printed_at,
              cheapest_usd = excluded.cheapest_usd,
              cheapest_finish = excluded.cheapest_finish,
              cheapest_printing_id = excluded.cheapest_printing_id,
              staple_score = excluded.staple_score,
              computed_at = now()
            where (st.paper_printings, st.paper_sets, st.commander_products, st.first_printed_at, st.cheapest_usd, st.cheapest_finish,
                   st.cheapest_printing_id, st.staple_score)
              is distinct from
              (excluded.paper_printings, excluded.paper_sets, excluded.commander_products, excluded.first_printed_at,
               excluded.cheapest_usd, excluded.cheapest_finish, excluded.cheapest_printing_id, excluded.staple_score)
            returning 1
          )
          select count(*)::int as n from written
        `;

        // Only cards whose cheapest price changed. prices_as_of records when that happened; the app shows
        // prices_checked_at() (the newest successful price sync) as the as-of date.
        const [pricesWritten] = await db<{ n: number }[]>`
          with written as (
            update public.cards c
            set reference_price_usd = st.cheapest_usd,
                reference_price_finish = st.cheapest_finish,
                prices_as_of = ${entry.updated_at}::timestamptz
            from public.card_stats st
            where st.card_id = c.id
              and (
                c.reference_price_usd is distinct from st.cheapest_usd
                or c.reference_price_finish is distinct from st.cheapest_finish
                or c.prices_as_of is null
              )
            returning 1
          )
          select count(*)::int as n from written
        `;

        // One kind per card and name: a name some printing gives as flavor and another as printed is a flavor alias.
        await db`
          create temp table stg_aliases_resolved as
          select distinct on (c.id, a.name_normalized) c.id as card_id, a.name_normalized, a.kind
          from stg_printing_aliases a
          join public.cards c on c.oracle_id = a.oracle_id and c.deleted_at is null
          order by c.id, a.name_normalized, array_position(array['flavor', 'printed'], a.kind)
        `;
        // This job owns the flavor and printed aliases; sync:catalog owns full, face and alchemy. An alias goes when
        // Scryfall drops it (or now gives it as the other kind), or when the catalog job owns the same name.
        const aliasesDeleted = await db<{ kind: PrintingAliasKind; n: number }[]>`
          with gone as (
            delete from public.card_names n
            where n.kind in ('flavor', 'printed')
              and (
                not exists (
                  select 1 from stg_aliases_resolved a
                  where a.card_id = n.card_id and a.name_normalized = n.name_normalized and a.kind = n.kind
                )
                or exists (
                  select 1 from public.card_names o
                  where o.card_id = n.card_id and o.name_normalized = n.name_normalized and o.kind not in ('flavor', 'printed')
                )
              )
            returning n.kind
          )
          select kind, count(*)::int as n from gone group by kind
        `;
        const aliasesAdded = await db<{ kind: PrintingAliasKind; n: number }[]>`
          with inserted as (
            insert into public.card_names (card_id, name_normalized, kind)
            select a.card_id, a.name_normalized, a.kind
            from stg_aliases_resolved a
            where not exists (
              select 1 from public.card_names n where n.card_id = a.card_id and n.name_normalized = a.name_normalized
            )
            on conflict do nothing
            returning kind
          )
          select kind, count(*)::int as n from inserted group by kind
        `;
        // Set names, types and dates for the collection view, from the printings just staged. Only sets that changed
        // are written.
        const [setsWritten] = await db<{ n: number }[]>`
          with staged as (
            select set_code as code, min(set_name) as name, min(set_type) as set_type, min(released_at) as released_at
            from stg_printings
            group by set_code
          ),
          written as (
            insert into public.sets as t (code, name, set_type, released_at)
            select code, name, set_type, released_at from staged
            on conflict (code) do update
              set name = excluded.name, set_type = excluded.set_type, released_at = excluded.released_at, updated_at = now()
              where (t.name, t.set_type, t.released_at) is distinct from (excluded.name, excluded.set_type, excluded.released_at)
            returning 1
          )
          select count(*)::int as n from written
        `;
        const [withStats] = await db<{ n: number }[]>`select count(*)::int as n from public.card_stats`;
        await db`commit`;

        const added = countsByKind(aliasesAdded);
        const deleted = countsByKind(aliasesDeleted);
        const result = {
          ...metrics,
          changed: changed?.n ?? 0,
          tokensWritten: tokensWritten?.n ?? 0,
          tokensDropped: tokensDropped?.n ?? 0,
          cardsWithStats: withStats?.n ?? 0,
          cardStatsWritten: statsWritten?.n ?? 0,
          pricesWritten: pricesWritten?.n ?? 0,
          flavorAliasesAdded: added.flavor,
          printedAliasesAdded: added.printed,
          flavorAliasesDeleted: deleted.flavor,
          printedAliasesDeleted: deleted.printed,
          setsWritten: setsWritten?.n ?? 0,
        };
        await finishRun(sql, runId, 'succeeded', { rowsRead: stats.lines, rowsChanged: result.changed, metrics: result });
        console.log(
          `scryfall_printings: ${stagedPrintings} English paper printings (${result.changed} new or changed, ${skipped} digital/non-English/non-deck skipped), ` +
            `${stagedTokens} tokens (${result.tokensWritten} new or changed, ${result.tokensDropped} dropped), ` +
            `stats for ${result.cardsWithStats} cards (${result.cardStatsWritten} written), ${result.pricesWritten} card prices changed, ` +
            `aliases added ${added.flavor} flavor / ${added.printed} printed, deleted ${deleted.flavor} flavor / ${deleted.printed} printed, ` +
            `${result.setsWritten} sets written`,
        );
      } catch (err) {
        await db`rollback`.catch(() => {});
        throw err;
      }
    } finally {
      db.release();
    }
  } catch (err) {
    if (runId !== null) {
      await finishRun(sql, runId, 'failed', { rowsRead: stats.lines, error: err instanceof Error ? err.message : String(err) }).catch(
        () => {},
      );
    }
    throw err;
  } finally {
    await sql.end({ timeout: 5 });
  }
}
