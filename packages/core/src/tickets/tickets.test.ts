import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildTicketBoard, parseClosedTickets, parseOpenTickets } from './index';

const OPEN = `# Open tasks

Rules. The next new id is T010.

## Now

### T007: Fix the thing

Area · Owner, 2026-12-06

Why it matters.

- [ ] First step
- [ ] Second step

## Later

- **T003** One line.
`;

const CLOSED = `# Closed tasks

## Shipped without tickets

- **2026-09-22:** no id here.

## Tickets

- **T001** Done thing (2026-09-21): it shipped.
- **T002** Stopped thing (2026-12-05, stopped): it didn't.
- **T004** Never assigned.
`;

describe('parseOpenTickets', () => {
  it('reads sections, tickets, their meta line, items and notes, and Later one-liners', () => {
    const { sections, nextId, problems } = parseOpenTickets(OPEN);
    expect(problems).toEqual([]);
    expect(nextId).toBe('T010');
    expect(sections.map((s) => s.name)).toEqual(['Now', 'Later']);
    expect(sections[0]!.tickets[0]).toEqual({
      id: 'T007',
      title: 'Fix the thing',
      section: 'Now',
      meta: 'Area · Owner, 2026-12-06',
      items: ['First step', 'Second step'],
      notes: ['Why it matters.'],
    });
    expect(sections[1]!.tickets[0]).toMatchObject({ id: 'T003', title: 'One line.', meta: null });
  });

  it('lists a checked item and a stray line as problems', () => {
    const { problems } = parseOpenTickets(`${OPEN.replace('- [ ] First step', '- [x] First step')}\n## Waiting\n\nstray\n`);
    expect(problems).toHaveLength(2);
  });
});

describe('parseClosedTickets', () => {
  it('reads the id, title, date and summary, with or without a date', () => {
    expect(parseClosedTickets(CLOSED)).toEqual({
      closed: [
        { id: 'T001', title: 'Done thing', closedOn: '2026-09-21', summary: 'it shipped.' },
        { id: 'T002', title: 'Stopped thing', closedOn: '2026-12-05', summary: "it didn't." },
        { id: 'T004', title: 'Never assigned.', closedOn: null, summary: '' },
      ],
      problems: [],
    });
  });
});

describe('buildTicketBoard', () => {
  it('counts open tickets and flags an id used twice or past the next id', () => {
    const board = buildTicketBoard(OPEN, CLOSED);
    expect(board.openCount).toBe(2);
    expect(board.problems).toEqual([]);
    expect(board.closed[0]!.id).toBe('T004');
    const clash = buildTicketBoard(OPEN, `${CLOSED}- **T007** Also here (2026-12-01): clash.\n- **T011** Too new (2026-12-01): no.\n`);
    expect(clash.problems).toEqual(['T007 is used more than once', 'T011 is at or past the next new id (T010)']);
  });

  // The real files, so CI catches a format slip or a reused id before the admin screen shows a half-read list.
  it('reads docs/tasks_open.md and docs/tasks_closed.md without a problem', () => {
    const doc = (name: string) => readFileSync(fileURLToPath(new URL(`../../../../docs/${name}`, import.meta.url)), 'utf8');
    const board = buildTicketBoard(doc('tasks_open.md'), doc('tasks_closed.md'));
    expect(board.problems).toEqual([]);
    expect(board.openCount).toBeGreaterThan(0);
    expect(board.closed.length).toBeGreaterThan(0);
  });
});
