import type { ApiError, DeckLinkSource } from "@mtg/core/contract";
import { classifyShareResponse, DECK_SITES, decodeShareBody, SHARE_SITE_NAMES } from "@mtg/core/parse";
import { logError } from "./error-log";
import { createAdminClient } from "./supabase-admin";
import type { PublicClient } from "./supabase";
import { USER_AGENT } from "@/lib/constants";

const TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 5_000_000;

export type ShareFetchResult = { ok: true; body: string } | { ok: false; error: ApiError };

const failure = (code: ApiError["code"], message: string): ShareFetchResult => ({ ok: false, error: { code, message } });

const isAllowedHost = (source: DeckLinkSource, url: URL) => {
  const { host } = DECK_SITES[source];
  return url.protocol === "https:" && (url.hostname === host || url.hostname.endsWith(`.${host}`));
};

/**
 * Fetches a list for a share link the user pasted: one request, with an honest User-Agent, to a URL the app built for
 * that source's own hosts (never an arbitrary URL, and redirects aren't followed). If the site answers with bot
 * protection, that source's imports are switched off for everyone until someone turns them back on; the app never
 * retries or works around a block.
 */
export async function fetchShareLink(
  db: PublicClient,
  {
    source,
    url,
    expects,
    what,
    json,
  }: {
    source: DeckLinkSource;
    url: string;
    expects: "json" | "html" | "text";
    what: "deck" | "collection";
    /** Sent as a JSON POST body. Only for endpoints the source's own site calls the same way (Archidekt's export). */
    json?: unknown;
  },
): Promise<ShareFetchResult> {
  const name = SHARE_SITE_NAMES[source];
  const target = new URL(url);
  if (!isAllowedHost(source, target)) throw new Error(`Refusing to fetch ${target.hostname} as a ${name} link.`);

  const { data: status, error } = await db.from("share_import_sources").select("enabled").eq("source", source).maybeSingle();
  if (error) throw new Error(`Checking whether ${name} imports are on failed: ${error.message}`);
  // No row is a site nobody has switched off: the code can run before the migration that adds its row, and a block
  // writes the row itself (`switchOff`). Refusing here would turn every new site off until its migration runs.
  if (status && !status.enabled) {
    return failure(
      "UPSTREAM_NOT_AUTHORIZED",
      `Importing ${name} links is switched off right now. Export the ${what} as text in ${name} and paste it here instead.`,
    );
  }

  let res: Response;
  let body: string;
  try {
    res = await fetch(target, {
      method: json === undefined ? "GET" : "POST",
      headers: {
        "User-Agent": USER_AGENT,
        Accept: expects === "json" ? "application/json" : "text/html,text/plain;q=0.9,*/*;q=0.5",
        ...(json === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
      redirect: "manual",
    });
    body = decodeShareBody(await res.arrayBuffer(), res.headers.get("content-type"));
  } catch (err) {
    const shown = `Couldn't reach ${name}. Try again in a moment.`;
    logError({
      area: `shareImport.${source}`,
      error: err,
      level: "warning",
      code: "UPSTREAM_UNAVAILABLE",
      shown,
      context: { what, host: target.hostname },
    });
    return failure("UPSTREAM_UNAVAILABLE", shown);
  }
  if (body.length > MAX_BODY_CHARS) return failure("PAYLOAD_TOO_LARGE", `That ${name} ${what} is too large to import.`);

  switch (classifyShareResponse({ status: res.status, headers: res.headers, body: body.slice(0, 20_000), expects })) {
    case "ok":
      return { ok: true, body };
    case "bot_blocked":
      await switchOff(source, res.status);
      return failure(
        "UPSTREAM_NOT_AUTHORIZED",
        `${name} is blocking automated requests, so importing ${name} links is now switched off. Export the ${what} as text in ${name} and paste it here instead.`,
      );
    case "not_public":
      // An API says "private" in its own JSON. A page's 403 could also be a block we don't recognise, so it is noted.
      if (expects !== "json") {
        logError({
          area: `shareImport.${source}`,
          error: `${name} answered HTTP ${res.status}: not public, or a block we don't recognise`,
          level: "warning",
          code: "NOT_FOUND",
          context: { what, status: res.status },
        });
      }
      return failure("NOT_FOUND", `That ${name} ${what} isn't public, or doesn't exist.`);
    case "not_found":
      return failure("NOT_FOUND", `That ${name} ${what} isn't public, or doesn't exist.`);
    case "moved": {
      const shown = `That ${name} link leads to another page now, or the ${what} isn't public. Open it in your browser, copy the address it ends at, and paste that.`;
      logError({
        area: `shareImport.${source}`,
        error: `${name} answered HTTP ${res.status}, a redirect`,
        level: "warning",
        code: "NOT_FOUND",
        shown,
        context: { what, status: res.status },
      });
      return failure("NOT_FOUND", shown);
    }
    case "rate_limited": {
      const shown = `${name} is busy right now. Wait a minute and try the link again.`;
      logError({
        area: `shareImport.${source}`,
        error: `${name} answered HTTP ${res.status}`,
        level: "warning",
        code: "RATE_LIMITED",
        shown,
        context: { what, status: res.status },
      });
      return failure("RATE_LIMITED", shown);
    }
    default: {
      const shown = `Couldn't load that ${name} ${what}. Try again in a moment.`;
      logError({
        area: `shareImport.${source}`,
        error: `${name} answered HTTP ${res.status} with nothing we could read`,
        code: "UPSTREAM_UNAVAILABLE",
        shown,
        context: { what, status: res.status, contentType: res.headers.get("content-type") },
      });
      return failure("UPSTREAM_UNAVAILABLE", shown);
    }
  }
}

/** Switches a source off and records why. Failing to record it is logged loudly but never hides the block from the user. */
async function switchOff(source: DeckLinkSource, status: number): Promise<void> {
  // An error, not a warning: imports from this source are off until the owner turns them back on (CLAUDE.md).
  logError({
    area: `shareImport.${source}.switchedOff`,
    error: `Bot protection answered HTTP ${status}; ${source} imports are now switched off`,
    code: "UPSTREAM_NOT_AUTHORIZED",
    context: { status },
  });
  try {
    const admin = createAdminClient();
    const now = new Date().toISOString();
    // An upsert, because a site whose migration hasn't run yet has no row to update.
    const { data, error } = await admin
      .from("share_import_sources")
      .upsert({
        source,
        enabled: false,
        disabled_at: now,
        disabled_reason: "bot protection",
        last_blocked_status: status,
        updated_at: now,
      })
      .select("enabled");
    if (error) throw new Error(error.message);
    if (data.length !== 1 || data[0]?.enabled !== false) throw new Error(`${source} was not switched off: ${data.length} rows written`);
    const { error: auditError } = await admin
      .from("audit_log")
      .insert({ action: "share_import_source_disabled", payload: { source, status } });
    if (auditError) logError({ area: "shareImport.auditLog", error: auditError, context: { source } });
  } catch (err) {
    logError({ area: "shareImport.switchOff", error: err, context: { source } });
  }
}
