import { collectionCsv, collectionText } from "@mtg/core/parse";
import type { NextRequest } from "next/server";
import { COLLECTION_EXPORT_FILE, isCollectionExportFormat, type CollectionExportFormat } from "@/lib/collection-export";
import { accountCollectionExportRows } from "@/lib/server/account-collection";
import { createAuthClient } from "@/lib/server/auth";
import { logError } from "@/lib/server/error-log";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { createPublicClient } from "@/lib/server/supabase";
import { visitorKey } from "@/lib/server/visitor";

const CONTENT_TYPE: Record<CollectionExportFormat, string> = {
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};

/**
 * The signed-in player's saved collection as a downloadable file: `?format=csv` (every printing, finish, condition
 * and language, in columns ManaBox, Moxfield, Archidekt and our own import read) or `?format=txt` (one line per
 * printing). A collection kept in the browser is exported there instead; the server never holds it.
 */
export async function GET(request: NextRequest) {
  const format = request.nextUrl.searchParams.get("format");
  if (!isCollectionExportFormat(format)) return new Response("Unknown export format.", { status: 400 });

  const limited = await checkRateLimit(createPublicClient(), "collection", visitorKey(request.headers));
  if (limited) return new Response(limited.message, { status: 429 });

  const db = await createAuthClient();
  const { data } = await db.auth.getClaims();
  if (!data?.claims?.sub) return new Response("Sign in to export your collection.", { status: 401 });

  try {
    const rows = await accountCollectionExportRows(db);
    const body = format === "csv" ? collectionCsv(rows) : collectionText(rows);
    return new Response(body, {
      headers: {
        "Content-Type": CONTENT_TYPE[format],
        "Content-Disposition": `attachment; filename="${COLLECTION_EXPORT_FILE}.${format}"`,
        // A collection is personal: never in a shared cache.
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex",
      },
    });
  } catch (err) {
    const shown = "Couldn't export your collection. Try again in a moment.";
    logError({ area: "collection.export", error: err, code: "UPSTREAM_UNAVAILABLE", shown, context: { format } });
    return new Response(shown, { status: 503 });
  }
}
