import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildTicketBoard } from "@mtg/core/tickets";
import type { AdminTicketBoard } from "@/lib/admin/types";
import { USER_AGENT } from "@/lib/constants";
import { logError } from "./error-log";

/**
 * The repo's docs folder, from the web app's own folder (the working directory locally and on Vercel). The two ticket
 * files ride into the deployment through `outputFileTracingIncludes` in next.config.ts; a moved file breaks the trace.
 */
const DOCS_DIR = path.join(process.cwd(), "..", "..", "docs");
/** `develop` is where tickets change with every merged PR; `main` only moves on a release. The repo is public. */
const LIVE_DOCS_URL = "https://raw.githubusercontent.com/Planeswalker-Industries/mtg-deck-rec/develop/docs";
/** Long enough for GitHub's CDN on a slow day, short enough that the screen falls back without a visible stall. */
const LIVE_FETCH_TIMEOUT_MS = 3_000;

const readDeployed = (name: string) => readFile(path.join(DOCS_DIR, name), "utf8");

async function fetchLive(name: string): Promise<string> {
  const response = await fetch(`${LIVE_DOCS_URL}/${name}`, {
    headers: { "User-Agent": USER_AGENT, Accept: "text/plain" },
    cache: "no-store",
    signal: AbortSignal.timeout(LIVE_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${name}`);
  return response.text();
}

/**
 * The project's ticket list. The markdown files are the record, so this reads them rather than a table: on Vercel
 * from `develop` on GitHub, so a ticket edit shows minutes after it merges instead of at the next release; locally,
 * and whenever GitHub doesn't answer, from the files beside the code.
 */
export async function getTicketBoard(): Promise<AdminTicketBoard> {
  if (process.env.VERCEL) {
    try {
      const [open, closed] = await Promise.all([fetchLive("tasks_open.md"), fetchLive("tasks_closed.md")]);
      return { ...buildTicketBoard(open, closed), source: "develop" };
    } catch (error) {
      logError({ area: "admin.tickets.live", error, level: "warning", context: { fallback: "deploy" } });
    }
  }
  const [open, closed] = await Promise.all([readDeployed("tasks_open.md"), readDeployed("tasks_closed.md")]);
  return { ...buildTicketBoard(open, closed), source: "deploy" };
}
