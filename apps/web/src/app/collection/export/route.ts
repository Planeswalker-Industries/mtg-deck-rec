import type { NextRequest } from "next/server";
import { collectionExportFileName, collectionExportTarget } from "@/lib/collection-export";
import { EXPORT_CONTENT_TYPE } from "@/lib/export-content-type";
import { accountCollectionExportRows } from "@/lib/server/account-collection";
import { createAuthClient } from "@/lib/server/auth";
import { logError } from "@/lib/server/error-log";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { createPublicClient } from "@/lib/server/supabase";
import { visitorKey } from "@/lib/server/visitor";

/**
 * The signed-in player's saved collection as a downloadable file: `?format=` names a destination of
 * `COLLECTION_EXPORT_TARGETS`. `csv` is for our own import and for spreadsheets (every printing, finish, condition and
 * language as we store them), `txt` is one line per printing and finish, and a site's has that site's columns and words.
 * A collection kept in the browser is exported there instead; the server never holds it.
 */
export async function GET(request: NextRequest) {
  const target = collectionExportTarget(request.nextUrl.searchParams.get("format"));
  if (!target) return new Response("Unknown export format.", { status: 400 });

  const limited = await checkRateLimit(createPublicClient(), "collection", visitorKey(request.headers));
  if (limited) return new Response(limited.message, { status: 429 });

  const db = await createAuthClient();
  const { data } = await db.auth.getClaims();
  if (!data?.claims?.sub) return new Response("Sign in to export your collection.", { status: 401 });

  try {
    const rows = await accountCollectionExportRows(db);
    return new Response(target.format(rows), {
      headers: {
        "Content-Type": EXPORT_CONTENT_TYPE[target.extension],
        "Content-Disposition": `attachment; filename="${collectionExportFileName(target)}"`,
        // A collection is personal: never in a shared cache.
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex",
      },
    });
  } catch (err) {
    const shown = "Couldn't export your collection. Try again in a moment.";
    logError({ area: "collection.export", error: err, code: "UPSTREAM_UNAVAILABLE", shown, context: { format: target.id } });
    return new Response(shown, { status: 503 });
  }
}
