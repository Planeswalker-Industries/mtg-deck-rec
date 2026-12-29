import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BACKUP_TABLES, LEFT_OUT } from '../lib/backup/tables';
import { lostRows } from './backup';

describe('what is backed up', () => {
  it('is every table the inventory says only a backup brings back, or a reason why not', () => {
    const inventory = JSON.parse(readFileSync(new URL('../../../../docs/data/inventory.json', import.meta.url), 'utf8')) as Record<
      string,
      { rebuild: string }
    >;
    const needed = Object.entries(inventory).flatMap(([name, { rebuild }]) =>
      /^backup only|only from a backup/.test(rebuild) || /ids only from a backup/.test(rebuild) ? [name] : [],
    );
    const covered = new Set([...BACKUP_TABLES.map(({ name }) => name), ...Object.keys(LEFT_OUT)]);
    expect(needed.filter((name) => !covered.has(name))).toEqual([]);
  });
});

describe('lostRows', () => {
  it('names a table that lost over a fifth of its rows, however whole the copy is', () => {
    const before = { bytes: 9, 'rows.public.decks': 100, 'rows.public.error_mutes': 4 };
    expect(lostRows({ bytes: 1, 'rows.public.decks': 79, 'rows.public.error_mutes': 0 }, before)).toEqual([
      'public.decks has 79 rows, from 100',
    ]);
    expect(lostRows({ 'rows.public.decks': 80 }, before)).toEqual([]);
    expect(lostRows({}, before)).toEqual(['public.decks has 0 rows, from 100']);
    expect(lostRows({ 'rows.public.decks': 5 }, null)).toEqual([]);
  });
});
