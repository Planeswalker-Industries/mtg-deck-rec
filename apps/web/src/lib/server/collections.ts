import type {
  CardId,
  CardImages,
  CollectionResolveVia,
  CollectionRowInput,
  Finish,
  PrintingId,
  ResolveCollectionResult,
  ResolvedCollectionRow,
  ResolvedTokenRow,
  TokenPrinting,
  TokenPrintingId,
  UnresolvedCollectionRow,
} from "@mtg/core/contract";
import { normalizeName } from "@mtg/core/parse";
import type { PublicClient } from "./supabase";

interface MatchRow {
  row_no: number;
  /** null for a token, whose own id is `printing_id`. */
  card_id: number | null;
  printing_id: string | null;
  lang: string | null;
  finishes: string[] | null;
  via: string;
  set_code: string | null;
}

const VIAS: ReadonlySet<string> = new Set<CollectionResolveVia>(["scryfall_id", "tcgplayer_id", "set_cn_lang", "set_cn", "name_only"]);

/** How the matcher says a row is a token or an emblem: always by its exact printing. */
const TOKEN_VIAS: ReadonlySet<string> = new Set(["token_scryfall_id", "token_tcgplayer_id", "token_set_cn"]);

/**
 * How many rows go into one `resolve_collection_rows` call.
 *
 * PostgREST caps every response at `[api] max_rows` in `supabase/config.toml` (1000, the hosted default),
 * and a set-returning function is no exception: the overflow is dropped silently, so rows past the cap look
 * like they did not match. Each input row yields at most one match, so chunking the input to the cap keeps
 * every response under it. The caller may still send up to `MAX_COLLECTION_ROWS_PER_CALL` in one action.
 */
const MATCH_ROWS_PER_CALL = 1_000;

/** Token ids per read: each is a uuid in the query string, and a thousand would make a URL too long for the API gateway. */
const TOKENS_PER_READ = 200;

const FINISHES: ReadonlySet<string> = new Set<Finish>(["nonfoil", "foil", "etched"]);

const hasIdentifier = (row: CollectionRowInput) =>
  Boolean(row.scryfallId || row.tcgplayerId || (row.setCode && row.collectorNumber) || row.name?.trim());

/** The finish the row asked for, or the printing's usual one: nonfoil when it exists, otherwise its only finish. */
function finishFor(row: CollectionRowInput, printingFinishes: readonly string[] | null): Finish {
  if (row.finish) return row.finish;
  const known = (printingFinishes ?? []).filter((f): f is Finish => FINISHES.has(f));
  return known.includes("nonfoil") || known.length === 0 ? "nonfoil" : (known[0] ?? "nonfoil");
}

/** The token printings named by id, each with its own images. */
async function fetchTokenPrintings(db: PublicClient, ids: readonly string[]): Promise<TokenPrinting[]> {
  const chunks = Array.from({ length: Math.ceil(ids.length / TOKENS_PER_READ) }, (_, i) =>
    ids.slice(i * TOKENS_PER_READ, (i + 1) * TOKENS_PER_READ),
  );
  const reads = await Promise.all(
    chunks.map((chunk) => db.from("token_printings").select("id, name, type_line, set_code, collector_number, images").in("id", chunk)),
  );
  return reads.flatMap(({ data, error }) => {
    if (error) throw new Error(`Loading tokens failed: ${error.message}`);
    return data.map((t): TokenPrinting => ({
      id: t.id as TokenPrintingId,
      name: t.name,
      typeLine: t.type_line,
      setCode: t.set_code,
      collectorNumber: t.collector_number,
      images: t.images as unknown as CardImages,
    }));
  });
}

/**
 * Matches exported collection rows to printings and cards (up to 2,000 per call), most specific identifier first. Rows
 * with nothing to match on are INVALID; rows no identifier matched are NOT_FOUND. Tokens and emblems come back apart,
 * so nothing that counts cards can see one.
 */
export async function resolveCollectionRows(db: PublicClient, rows: readonly CollectionRowInput[]): Promise<ResolveCollectionResult> {
  const epochResult = await db.rpc("catalog_epoch");
  if (epochResult.error) throw new Error(`Loading the catalog version failed: ${epochResult.error.message}`);

  const matches = new Map<number, MatchRow>();
  for (let start = 0; start < rows.length; start += MATCH_ROWS_PER_CALL) {
    const payload = rows.slice(start, start + MATCH_ROWS_PER_CALL).map((row) => ({
      rowNo: row.rowNo,
      scryfallId: row.scryfallId,
      tcgplayerId: row.tcgplayerId,
      setCode: row.setCode,
      collectorNumber: row.collectorNumber,
      lang: row.lang,
      nameNormalized: row.name ? normalizeName(row.name) : undefined,
    }));
    const { data, error } = await db.rpc("resolve_collection_rows", { p_rows: payload });
    if (error) throw new Error(`Matching collection rows failed: ${error.message}`);
    for (const match of (data ?? []) as MatchRow[]) matches.set(match.row_no, match);
  }
  const resolved: ResolvedCollectionRow[] = [];
  const tokens: ResolvedTokenRow[] = [];
  const unresolved: UnresolvedCollectionRow[] = [];

  for (const row of rows) {
    const match = matches.get(row.rowNo);
    const isToken = match !== undefined && TOKEN_VIAS.has(match.via);
    if (!match || !(isToken || VIAS.has(match.via))) {
      unresolved.push({ rowNo: row.rowNo, input: row, reason: hasIdentifier(row) ? "NOT_FOUND" : "INVALID" });
      continue;
    }
    const copy = {
      rowNo: row.rowNo,
      finish: finishFor(row, match.finishes),
      condition: row.condition?.trim() || "NM",
      // The export's own word first: the catalog holds English printings, so a match by id would call every copy English.
      lang: row.lang?.trim().toLowerCase() || (match.lang ?? "en"),
      quantity: row.quantity,
    };
    if (isToken) {
      tokens.push({ ...copy, tokenPrintingId: match.printing_id as TokenPrintingId });
      continue;
    }
    resolved.push({
      ...copy,
      printingId: match.printing_id as PrintingId | null,
      cardId: match.card_id as CardId,
      via: match.via as CollectionResolveVia,
      setCode: match.set_code,
    });
  }

  const tokenPrintings = await fetchTokenPrintings(db, [...new Set(tokens.map((t) => t.tokenPrintingId))]);
  return { catalogEpoch: String(epochResult.data ?? "0"), resolved, tokens, tokenPrintings, unresolved };
}
