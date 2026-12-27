import { sessionCopies, type CollectionCopies } from "@mtg/core/collection";
import type { ApiError, CardId, DeckId, OwnershipInput, RecContext, Result } from "@mtg/core/contract";
import { usableBudget } from "@mtg/core/scoring";
import { parseInput, type InputSchema } from "@mtg/core/schemas";
import { accountCollectionCopies, accountOwnedCardIds } from "./account-collection";
import { createAuthClient } from "./auth";
import { checkRateLimit, knownRateLimit, type RateLimitBucket } from "./rate-limit";
import { NotFoundError } from "./recs";
import { createPublicClient, type PublicClient } from "./supabase";
import { visitorKey } from "./visitor";
import { logError } from "./error-log";
import { isOwnRequest } from "./own-traffic";
import { recordRecLatency, type RecOutcome } from "./rec-latency";
import { RECS_ATTEMPT_HEADER, RECS_ATTEMPTS } from "@/lib/constants";

const STATUS: Partial<Record<ApiError["code"], number>> = {
  VALIDATION: 400,
  UNAUTHENTICATED: 401,
  NOT_FOUND: 404,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  UPSTREAM_UNAVAILABLE: 503,
};

/** A failed Result as a JSON response, with the status code (and Retry-After) that fits the error. */
export function errorResponse(error: ApiError): Response {
  return Response.json({ ok: false, error } satisfies Result<never>, {
    status: STATUS[error.code] ?? 500,
    headers: error.retryAfterSec ? { "Retry-After": String(error.retryAfterSec) } : undefined,
  });
}

/**
 * Refuses a body not sent as JSON, for the routes that took over from Server Actions, which refused other origins. A
 * page elsewhere can post a form or plain text unasked, but a JSON body needs a preflight this app never grants.
 */
export function refuseNonJson(request: Request): Response | null {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  return type === "application/json" ? null : errorResponse({ code: "VALIDATION", message: "Send this request as JSON." });
}

/**
 * The request's try number from `RECS_ATTEMPT_HEADER`, read strictly: one digit from 1 to `RECS_ATTEMPTS`. Anything
 * else (no header, another caller) counts as the last try, so its failure is always logged and counted as one the
 * player saw; the header can only keep a failure off the error log, which a visitor gains nothing by doing.
 */
function attemptOf(request: Request): number {
  const raw = request.headers.get(RECS_ATTEMPT_HEADER) ?? "";
  const n = /^[1-9]$/.test(raw) ? Number(raw) : RECS_ATTEMPTS;
  return Math.min(n, RECS_ATTEMPTS);
}

/** Requested limits are capped rather than rejected. */
export const capLimit = (value: number | undefined, max: number) => (value === undefined ? undefined : Math.min(value, max));

/** Card ids in the signed-in visitor's saved collection, or null when nobody is signed in. */
export async function accountOwnedIds(): Promise<CardId[] | null> {
  const db = await createAuthClient();
  const { data } = await db.auth.getClaims();
  if (!data?.claims?.sub) return null;
  return accountOwnedCardIds(db);
}

/** The signed-in visitor's copies and built decks, or null when nobody is signed in. */
async function accountCopies(deckId: DeckId | undefined): Promise<CollectionCopies | null> {
  const db = await createAuthClient();
  const { data } = await db.auth.getClaims();
  if (!data?.claims?.sub) return null;
  return accountCollectionCopies(db, deckId);
}

/**
 * The request with the budget it is run with (`usableBudget`): a $0 card cap is the collection's budget, so a request
 * without a collection drops it rather than be left with nothing but basic lands.
 */
function withUsableBudget<I extends { context: RecContext }>(input: I): I {
  const { budget, ...context } = input.context;
  const usable = usableBudget(budget, context.ownership !== null);
  if (usable === budget) return input;
  return { ...input, context: usable ? { ...context, budget: usable } : context };
}

/**
 * The shared flow for POST /api/recs/*: count the request against the visitor's budget, validate the body, read the
 * collection (a session's from the request, an account's copies and built decks from the database), run, and map
 * failures to status codes.
 *
 * The budget check goes out together with the request's own reads rather than ahead of them, so it costs no round trip
 * of its own (T055). A request over budget throws away what it read, and from then on this instance answers that
 * visitor without the database until the budget renews (`knownRateLimit`). Invalid bodies still count. `bucket` names
 * the budget in `app_config.rate_limits`: the shared one for recommendations unless a route has its own.
 */
export function handleRecsRequest<I extends { context: RecContext }, T>(
  request: Request,
  schema: InputSchema<I>,
  run: (db: PublicClient, input: I, collection: CollectionCopies | null) => Promise<T>,
  unavailableMessage: string,
  bucket: RateLimitBucket = "recs",
): Promise<Response> {
  return handleOwnedRequest(request, schema, (db, input, collection) => run(db, withUsableBudget(input), collection), unavailableMessage, {
    bucket,
    ownershipOf: (input) => input.context.ownership,
    facts: ({ context }) => ({ commanders: context.deck.commanders.length, deckCards: context.deck.cards.length }),
  });
}

/** The flow under `handleRecsRequest`, for a request that names a collection without a deck (Discover). */
export async function handleOwnedRequest<I, T>(
  request: Request,
  schema: InputSchema<I>,
  run: (db: PublicClient, input: I, collection: CollectionCopies | null) => Promise<T>,
  unavailableMessage: string,
  {
    bucket = "recs",
    budgetFirst = false,
    ownershipOf,
    facts,
  }: {
    bucket?: RateLimitBucket;
    /** Wait for the budget check before reading anything, for a request too costly to run and throw away. */
    budgetFirst?: boolean;
    ownershipOf: (input: I) => OwnershipInput | null;
    /** Plain facts for the error ticket of a last try that failed. */
    facts: (input: I) => Record<string, number>;
  },
): Promise<Response> {
  const started = performance.now();
  const route = new URL(request.url).pathname.split("/").pop() ?? "unknown";
  const visitor = visitorKey(request.headers);
  const known = knownRateLimit(bucket, visitor);
  if (known) return errorResponse(known);
  const db = createPublicClient();
  const limit = checkRateLimit(db, bucket, visitor);

  const input = parseInput(schema, await request.json().catch(() => null));
  if (!input.ok) return errorResponse((await limit) ?? input.error);
  const data = input.data;
  if (budgetFirst) {
    const limited = await limit;
    if (limited) return errorResponse(limited);
  }

  // A 401 or a 404 is an answer: the database worked, and the browser doesn't try again.
  let outcome: RecOutcome = "answered";
  // Never rejects: every outcome is a response, so the budget check decides alone whether it is sent.
  const answer = async (): Promise<Response> => {
    try {
      const ownership = ownershipOf(data);
      let collection = sessionCopies(ownership);
      if (ownership?.kind === "account") {
        // The pool or the ranking depends on the collection, so an account collection is read first.
        collection = await accountCopies(ownership.deckId);
        if (!collection) return errorResponse({ code: "UNAUTHENTICATED", message: "Sign in to use your saved collection." });
      }
      return Response.json({ ok: true, data: await run(db, data, collection) } satisfies Result<T>);
    } catch (err) {
      if (err instanceof NotFoundError) return errorResponse({ code: "NOT_FOUND", message: err.message });
      // The browser tries again (`post` in lib/api/real.ts): only a last try that fails opens a ticket.
      const attempt = attemptOf(request);
      outcome = attempt < RECS_ATTEMPTS ? "retried" : "gaveUp";
      if (outcome === "retried") return errorResponse({ code: "UPSTREAM_UNAVAILABLE", message: unavailableMessage });
      logError({
        area: `recs.${route}`,
        error: err,
        code: "UPSTREAM_UNAVAILABLE",
        shown: unavailableMessage,
        context: {
          ownership: ownershipOf(data)?.kind ?? "none",
          ...facts(data),
          attempts: attempt,
        },
      });
      return errorResponse({ code: "UPSTREAM_UNAVAILABLE", message: unavailableMessage });
    }
  };
  const [limited, response] = await Promise.all([limit, answer()]);
  if (limited) return errorResponse(limited);
  // Players' answered requests only: a refusal over budget or a bad body says nothing about how fast recommendations
  // are, and our own scripts and previews nothing about what players got.
  if (!isOwnRequest(request.headers)) recordRecLatency(route, performance.now() - started, outcome);
  return response;
}
