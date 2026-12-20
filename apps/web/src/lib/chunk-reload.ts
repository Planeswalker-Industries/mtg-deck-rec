import { type ChunkReloads, isChunkLoadError, nextChunkReload } from "@mtg/core/errors";

/**
 * Reloading the page when one of its script chunks failed to load (see MAX_CHUNK_RELOADS), counted in this tab's
 * sessionStorage so the count survives the reloads. Blocked storage means no reload: without a count it could loop.
 */

const STORAGE_KEY = "mtg-deck-rec:chunk-reloads";
const PROBE_KEY = "mtg-deck-rec:chunk-reloads-probe";

function readReloads(): ChunkReloads | null {
  const v = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as Partial<ChunkReloads> | null;
  return v !== null && typeof v.path === "string" && typeof v.count === "number" && typeof v.at === "number"
    ? { path: v.path, count: v.count, at: v.at }
    : null;
}

/** The reload to make for this error, or null: not a chunk error, reloads used up, or no storage to count them in. */
export function plannedChunkReload(error: unknown): ChunkReloads | null {
  if (typeof window === "undefined" || !isChunkLoadError(error)) return null;
  try {
    // A reload is planned only where it can be counted (Safari's private mode can refuse writes).
    sessionStorage.setItem(PROBE_KEY, "1");
    sessionStorage.removeItem(PROBE_KEY);
    return nextChunkReload(readReloads(), window.location.pathname, Date.now());
  } catch {
    return null;
  }
}

/** Records the reload, then reloads the page. */
export function startChunkReload(reload: ChunkReloads): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(reload));
  } catch {
    return; // Writable a moment ago (plannedChunkReload checked); if not now, no reload rather than an uncounted loop.
  }
  window.location.reload();
}

/** Reloads made on this page before giving up, for the error report. */
export function chunkReloadsTried(): number {
  try {
    const reloads = readReloads();
    return reloads?.path === window.location.pathname ? reloads.count : 0;
  } catch {
    return 0;
  }
}
