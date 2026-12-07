import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildTicketBoard, type TicketBoard } from "@mtg/core/tickets";

/**
 * The repo's docs folder, from the web app's own folder (the working directory locally and on Vercel). The two ticket
 * files ride into the deployment through `outputFileTracingIncludes` in next.config.ts; a moved file breaks the trace.
 */
const DOCS_DIR = path.join(process.cwd(), "..", "..", "docs");

/**
 * The project's ticket list as deployed: the markdown files are the record, so this reads them rather than a table.
 * Two small files, read on each request; they only change with a deploy (or an edit, locally).
 */
export async function getTicketBoard(): Promise<TicketBoard> {
  const [open, closed] = await Promise.all([
    readFile(path.join(DOCS_DIR, "tasks_open.md"), "utf8"),
    readFile(path.join(DOCS_DIR, "tasks_closed.md"), "utf8"),
  ]);
  return buildTicketBoard(open, closed);
}
