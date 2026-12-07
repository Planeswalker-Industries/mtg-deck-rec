/**
 * The project's ticket list (`docs/tasks_open.md`, `docs/tasks_closed.md`) read into records, for the admin panel's
 * Tickets screen. The markdown files are the only record: nothing here writes, and the database holds no copy. The
 * shapes it reads are the ones the open file's header sets out; anything it can't place is listed in `problems`, so a
 * format slip shows up on the screen and in the test over the real files instead of silently dropping a ticket.
 */

export interface OpenTicket {
  id: string;
  title: string;
  /** The `## ` heading the ticket sits under: Now, Next, Waiting or Later. */
  section: string;
  /** The `Area · note` line under the heading; null for a Later one-liner. */
  meta: string | null;
  /** The `- [ ]` items still to do, without the box. */
  items: string[];
  /** Paragraphs and plain bullets: what the ticket says besides its items. */
  notes: string[];
}

export interface ClosedTicket {
  id: string;
  title: string;
  /** `YYYY-MM-DD`, from the parenthesis after the title; null when the line has none. */
  closedOn: string | null;
  /** What became of it: the text after the closing date. */
  summary: string;
}

export interface TicketSection {
  name: string;
  tickets: OpenTicket[];
}

export interface TicketBoard {
  sections: TicketSection[];
  closed: ClosedTicket[];
  openCount: number;
  /** The id the open file says a new ticket takes. */
  nextId: string | null;
  /** Lines the parser couldn't place and rule breaks (a checked box, an id used twice). Empty when the files are tidy. */
  problems: string[];
}

const SECTION = /^## (.+)$/;
const TICKET = /^### (T\d+): (.+)$/;
const LATER = /^- \*\*(T\d+)\*\* (.+)$/;
const OPEN_ITEM = /^- \[ \] (.+)$/;
const CHECKED_ITEM = /^- \[x\] /i;
const NEXT_ID = /next new id is (T\d+)/;
const CLOSED = /^- \*\*(T\d+)\*\* (.+)$/;
/** `Title (2026-12-03): summary`, `Title (2026-12-05, stopped): summary`, or a title alone. */
const CLOSED_PARTS = /^(.*?) \((\d{4}-\d{2}-\d{2})[^)]*\):? ?(.*)$/;
/** Closed lines start under this heading; the lines above it (shipped without tickets) carry no id. */
const CLOSED_HEADING = '## Tickets';

export function parseOpenTickets(markdown: string): Pick<TicketBoard, 'sections' | 'nextId' | 'problems'> {
  const sections: TicketSection[] = [];
  const problems: string[] = [];
  let nextId: string | null = null;
  let section: TicketSection | null = null;
  let ticket: OpenTicket | null = null;

  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const sectionMatch = SECTION.exec(line);
    if (sectionMatch) {
      section = { name: sectionMatch[1]!, tickets: [] };
      sections.push(section);
      ticket = null;
      continue;
    }
    if (!section) {
      nextId ??= NEXT_ID.exec(line)?.[1] ?? null;
      continue;
    }
    const ticketMatch = TICKET.exec(line);
    if (ticketMatch) {
      if (ticket && ticket.meta === null) problems.push(`${ticket.id} has nothing under its heading`);
      ticket = { id: ticketMatch[1]!, title: ticketMatch[2]!, section: section.name, meta: null, items: [], notes: [] };
      section.tickets.push(ticket);
      continue;
    }
    if (line.startsWith('### ')) {
      problems.push(`A heading without a ticket id: "${line}"`);
      ticket = null;
      continue;
    }
    if (!ticket) {
      const later = LATER.exec(line);
      if (later) section.tickets.push({ id: later[1]!, title: later[2]!, section: section.name, meta: null, items: [], notes: [] });
      else problems.push(`A line outside any ticket in ${section.name}: "${line}"`);
      continue;
    }
    const item = OPEN_ITEM.exec(line);
    if (item) ticket.items.push(item[1]!);
    else if (CHECKED_ITEM.test(line)) problems.push(`${ticket.id} keeps a checked item: done work leaves the open file`);
    else if (ticket.meta === null && ticket.items.length === 0 && ticket.notes.length === 0) ticket.meta = line;
    else ticket.notes.push(line.replace(/^- /, ''));
  }
  return { sections, nextId, problems };
}

export function parseClosedTickets(markdown: string): Pick<TicketBoard, 'closed' | 'problems'> {
  const closed: ClosedTicket[] = [];
  const problems: string[] = [];
  const start = markdown.indexOf(CLOSED_HEADING);
  if (start < 0) return { closed, problems: [`tasks_closed.md has no "${CLOSED_HEADING}" heading`] };
  for (const raw of markdown.slice(start + CLOSED_HEADING.length).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = CLOSED.exec(line);
    if (!match) {
      problems.push(`A closed line without a ticket id: "${line}"`);
      continue;
    }
    const parts = CLOSED_PARTS.exec(match[2]!);
    closed.push(
      parts
        ? { id: match[1]!, title: parts[1]!, closedOn: parts[2]!, summary: parts[3]! }
        : { id: match[1]!, title: match[2]!, closedOn: null, summary: '' },
    );
  }
  return { closed, problems };
}

const idNumber = (id: string) => Number(id.slice(1));

/** Both files as one board, with the checks that need both: an id open and closed at once, or used twice. */
export function buildTicketBoard(openMarkdown: string, closedMarkdown: string): TicketBoard {
  const open = parseOpenTickets(openMarkdown);
  const closed = parseClosedTickets(closedMarkdown);
  const problems = [...open.problems, ...closed.problems];
  const seen = new Set<string>();
  const all = [...open.sections.flatMap((s) => s.tickets.map((t) => t.id)), ...closed.closed.map((t) => t.id)];
  for (const id of all) {
    if (seen.has(id)) problems.push(`${id} is used more than once`);
    seen.add(id);
  }
  if (open.nextId) {
    for (const id of seen) if (idNumber(id) >= idNumber(open.nextId)) problems.push(`${id} is at or past the next new id (${open.nextId})`);
  } else problems.push('tasks_open.md does not say the next new id');
  return {
    sections: open.sections,
    closed: closed.closed.sort((a, b) => idNumber(b.id) - idNumber(a.id)),
    openCount: open.sections.reduce((sum, s) => sum + s.tickets.length, 0),
    nextId: open.nextId,
    problems,
  };
}
