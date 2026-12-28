import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isIndexLetter } from "@/lib/commander-letters";
import { BUILD_DECK_HREF, BUILT_DECK_HREF, ROUND_DECK_PARAM, ROUND_HREF, UPGRADE_DECK_HREF } from "@/lib/constants";
import { RESUME_BUILD, RESUME_PARAM } from "@/lib/save-return";
import type { Database } from "@/lib/server/database.types";
import { logError, type RequestFacts } from "@/lib/server/error-log";
import { isOwnRequest } from "@/lib/server/own-traffic";
import { fromIndex } from "@/lib/server/search-index";
import { createPublicClient, type PublicClient } from "@/lib/server/supabase";

/**
 * Runs before pages and route handlers:
 * - Real 404s for card and commander pages, and for a /commanders/<letter> page outside the A–Z index. Those pages
 *   stream (Cache Components), so a slug they can't find would otherwise return 200 with noindex. The check only asks
 *   whether the page's row exists; database errors are left to the page.
 * - Keeps a signed-in visitor's session fresh. Server Components can't write cookies, so an expired access token is
 *   refreshed here. Visitors without a session cookie skip this entirely.
 * - The whole status story for /admin: signed-out visitors are redirected to sign in, and a signed-in visitor who
 *   is not a platform admin gets a real 404. Neither can be done from the page, which streams.
 * - Shared collections: a link that isn't shared gets a real 404, and the owner's own link goes to /collection.
 * - The deck tool's old address, /deck, redirects permanently to Build or Upgrade, and `?resume=build` to the built deck's
 *   page and Upgrade's `?deck=` to the round's.
 * - The round's page is rendered without its query (`roundPageResponse`).
 */
export async function proxy(request: NextRequest) {
  const [, section, slug] = request.nextUrl.pathname.split("/");

  // The deck tool's old address (until T154): /deck?start=build was Build, the rest of /deck was Upgrade. Permanent,
  // with the rest of the query kept (?commander=, ?deck=, ?resume=), so bookmarks, indexed links and sign-in returns
  // land on the new addresses. Saved decks are /decks, another section.
  if (section === "deck" && slug === undefined) return legacyDeckToolRedirect(request);
  if (
    (section === "build" || section === "upgrade") &&
    slug === undefined &&
    request.nextUrl.searchParams.get(RESUME_PARAM) === RESUME_BUILD
  )
    return builtDeckRedirect(request);
  if (section === "upgrade" && slug === undefined && request.nextUrl.searchParams.has(ROUND_DECK_PARAM)) return savedRoundRedirect(request);

  // A deck page a signed-out visitor cannot see should be a real 404, not a 200 with an empty shell, so its id
  // cannot be probed. Only for signed-out visitors: the anon client cannot tell a private deck from a missing one,
  // and an owner has every right to their own hidden deck. A signed-in visitor falls through to the page, which
  // renders the not-found body without leaking anything. The code is the third segment, so the deck's own pages
  // (/assemble, /export) get the same answer.
  const code = request.nextUrl.pathname.split("/")[3];

  // The deckbuilder is its owner's alone. Signed out, sign in first: like /admin, a redirect from inside the page's
  // <Suspense> would strand the visitor on the loading state. Signed in, the page itself answers not-found for anyone
  // else's deck.
  if (section === "decks" && request.nextUrl.pathname.split("/")[4] === "edit" && !hasSessionCookie(request)) {
    const signIn = new URL("/sign-in", request.url);
    signIn.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(signIn);
  }
  if (section === "decks" && code && SHARE_CODE.test(code) && !hasSessionCookie(request)) {
    try {
      if (!(await publicDeckExists(code))) {
        return NextResponse.rewrite(new URL("/_missing", request.url));
      }
    } catch (err) {
      logError({ area: "proxy.deckExists", error: err, level: "warning" }, proxyFacts(request));
    }
  }

  // A collection link answers 404 unless it is shared, the same to everyone, so a private collection can't be told
  // from a missing one. Its owner is sent to /collection, where they can edit it.
  if (section === "collection" && slug && SHARE_CODE.test(slug)) {
    try {
      const status = await collectionShareStatus(request, slug);
      if (status === "mine") return NextResponse.redirect(new URL("/collection", request.url));
      if (status !== "shared") return NextResponse.rewrite(new URL("/_missing", request.url));
    } catch (err) {
      // The page asks for the collection itself and says when it can't be found.
      logError({ area: "proxy.collectionShare", error: err, level: "warning" }, proxyFacts(request));
    }
  }

  // /admin streams, so neither of its two answers can come from the page itself: a `redirect()` or a `notFound()`
  // inside its <Suspense> runs after the shell has gone out as HTTP 200 and strands the visitor on the loading
  // state. Both are decided here instead — signed out goes to sign in like /decks does, and a signed-in
  // non-admin gets a real 404, which is also the answer that tells them least. The page and every /api/admin route
  // still check for themselves; this is about which response the visitor gets, not about being the only lock.
  if (section === "admin") {
    if (!hasSessionCookie(request)) {
      const signIn = new URL("/sign-in", request.url);
      signIn.searchParams.set("next", request.nextUrl.pathname);
      return NextResponse.redirect(signIn);
    }
    try {
      if (!(await isPlatformAdmin(request))) {
        return NextResponse.rewrite(new URL("/_missing", request.url));
      }
    } catch (err) {
      // A database hiccup leaves the decision to the page, which refuses rather than guesses.
      logError({ area: "proxy.adminCheck", error: err, level: "warning" }, proxyFacts(request));
    }
  }

  if ((section === "card" || section === "commander") && slug) {
    try {
      if (!(await pageExists(section, decodeURIComponent(slug)))) {
        // A path no route matches renders app/not-found.tsx with a 404 status. Not /_not-found itself: Vercel serves that
        // prerendered page with 200. Underscore folders are private in the app router, so /_missing never becomes a route.
        return NextResponse.rewrite(new URL("/_missing", request.url));
      }
    } catch (err) {
      logError({ area: `proxy.${section}Exists`, error: err, level: "warning" }, proxyFacts(request));
    }
  }

  // The A–Z index's letter pages: a fixed set, so an unknown one is a real 404 without a query.
  if (section === "commanders" && slug && !isIndexLetter(slug)) {
    return NextResponse.rewrite(new URL("/_missing", request.url));
  }

  const isRound = request.nextUrl.pathname === ROUND_HREF && request.nextUrl.search !== "";
  const goOn = isRound ? () => roundPageResponse(request) : () => NextResponse.next({ request });
  return hasSessionCookie(request) ? refreshSession(request, goOn) : goOn();
}

/**
 * The round's page without its query, which only the browser reads. Its steps are history entries of one page
 * (`useStepAddress`), and Next keeps the query a page was rendered for with each: after a reload on `?step=swap`, Back to the
 * entries from before it would count as another page, whose data Next asks for and then waits on for good.
 */
function roundPageResponse(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.search = "";
  return NextResponse.rewrite(url, { request });
}

/** The old deck tool's query: `start=build` opened Build. */
const LEGACY_START_PARAM = "start";
const LEGACY_START_BUILD = "build";
/** Permanent and method-keeping (a 301 may turn a POST into a GET): search engines move the old URL's standing over. */
const PERMANENT_REDIRECT_STATUS = 308;

function legacyDeckToolRedirect(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = url.searchParams.get(LEGACY_START_PARAM) === LEGACY_START_BUILD ? BUILD_DECK_HREF : UPGRADE_DECK_HREF;
  url.searchParams.delete(LEGACY_START_PARAM);
  return NextResponse.redirect(url, PERMANENT_REDIRECT_STATUS);
}

/** The built deck's old address, `?resume=build` on either start. The rest of the query stays (`start=save`). */
function builtDeckRedirect(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = BUILT_DECK_HREF;
  url.searchParams.delete(RESUME_PARAM);
  return NextResponse.redirect(url);
}

/** A saved deck opened in its round, at the address it had while the form and the round were one page. */
function savedRoundRedirect(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = ROUND_HREF;
  return NextResponse.redirect(url);
}

/**
 * Matches decks_code_shape and collection_shares_code_shape in the database, so a path that could never be a code
 * costs no query. /collection/import is too short to match.
 */
const SHARE_CODE = /^[A-Za-z0-9]{8,32}$/;

/** Row-level security limits the anon client to public decks, which is exactly the question being asked. */
async function publicDeckExists(code: string): Promise<boolean> {
  const { data, error } = await createPublicClient().from("decks").select("id").eq("code", code).limit(1);
  if (error) throw new Error(`Checking deck page ${code} failed: ${error.message}`);
  return data.length > 0;
}

/**
 * Does this slug have a page? Asked on every card and commander page view, so it is the one query the proxy can most
 * afford to lose.
 *
 * A **hit** is conclusive and costs no database query. A **miss** is not: the index can be a drain behind a card the
 * catalog sync has just added, and this check has to stay a superset of what the page loaders will find or it would
 * 404 a page that renders. So a miss falls through to the query, which is the answer that matters and is rare
 * (typos and bots, not readers).
 */
async function pageExists(section: "card" | "commander", slug: string): Promise<boolean> {
  if (SLUG.test(slug)) {
    const indexed = await fromIndex(`Checking ${section} page`, (index) => index.pageExists(section, slug));
    if (indexed?.value === true) return true;
  }

  const db = createPublicClient();
  const { data, error } =
    section === "card"
      ? await db.from("cards").select("id").eq("slug", slug).is("deleted_at", null).limit(1)
      : await db.from("commander_keys").select("id").eq("slug", slug).limit(1);
  if (error) throw new Error(`Checking ${section} page ${slug} failed: ${error.message}`);
  return data.length > 0;
}

/**
 * The shape every slug the catalog generates has. Anything else skips the index and goes to the query. The search
 * API checks this too — no caller input should reach a filter expression — but the cheapest place to refuse a path
 * that could never be a page is before the request is made.
 */
const SLUG = /^[a-z0-9-]{1,120}$/;

/**
 * Whether the request carries the session of a platform admin. Reads the cookies without refreshing them: the
 * refresh happens further down for every request, and a token too stale to answer this is one the visitor has to
 * sign in for anyway.
 */
async function isPlatformAdmin(request: NextRequest): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Supabase isn't configured, so the admin check can't run.");

  const supabase = createServerClient<Database>(url, key, {
    cookies: { getAll: () => request.cookies.getAll(), setAll: () => {} },
  });
  const { data, error } = await supabase.rpc("is_platform_admin", {});
  if (error) throw new Error(`Checking platform admin failed: ${error.message}`);
  return data === true;
}

/**
 * 'mine', 'shared' or null for a collection link. Signed out, the anon client asks; signed in, the visitor's own
 * session does, so the database can tell the owner apart. Like the admin check, it reads the cookies without refreshing them.
 */
async function collectionShareStatus(request: NextRequest, code: string): Promise<string | null> {
  let db: PublicClient;
  if (hasSessionCookie(request)) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) throw new Error("Supabase isn't configured, so the collection check can't run.");
    db = createServerClient<Database>(url, key, { cookies: { getAll: () => request.cookies.getAll(), setAll: () => {} } });
  } else {
    db = createPublicClient();
  }
  const { data, error } = await db.rpc("collection_share_status", { p_code: code });
  if (error) throw new Error(`Checking collection page ${code} failed: ${error.message}`);
  return data;
}

/** Supabase stores the session in cookies named sb-<project>-auth-token (split into .0, .1, ... when large). */
const hasSessionCookie = (request: NextRequest) =>
  request.cookies.getAll().some(({ name }) => name.startsWith("sb-") && name.includes("-auth-token"));

/** `goOn`: the request's way on, asked for again once it carries new session cookies. */
async function refreshSession(request: NextRequest, goOn: () => NextResponse): Promise<NextResponse> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  let response = goOn();
  if (!url || !key) return response;

  const supabase = createServerClient<Database>(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (toSet) => {
        for (const { name, value } of toSet) request.cookies.set(name, value);
        response = goOn();
        for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
      },
    },
  });
  try {
    // Reading the claims refreshes an expired access token and writes the new session cookies through setAll.
    await supabase.auth.getClaims();
  } catch (err) {
    logError({ area: "proxy.refreshSession", error: err, level: "warning" }, proxyFacts(request));
  }
  return response;
}

/**
 * What an error ticket needs from a request the proxy holds. Each check above falls back to letting the page decide,
 * so these are warnings: the visitor wasn't stopped, but the check didn't run.
 */
function proxyFacts(request: NextRequest): RequestFacts {
  return {
    pagePath: request.nextUrl.pathname,
    method: request.method,
    routeType: "proxy",
    userAgent: request.headers.get("user-agent") ?? undefined,
    requestId: request.headers.get("x-vercel-id") ?? undefined,
    own: isOwnRequest(request.headers),
    cookieHeader: request.headers.get("cookie") ?? undefined,
  };
}

export const config = {
  // Everything except build assets and images; the proxy returns quickly when there's nothing to do.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
