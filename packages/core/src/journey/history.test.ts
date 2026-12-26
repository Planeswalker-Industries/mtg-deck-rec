import { describe, expect, it } from 'vitest';
import { recordEdit, startHistory, stepHistory, type History } from './history';

const LIMIT = 100;
const shown = <T>(history: History<T>) => history.revisions[history.index]!.value;
const edits = (...names: string[]) => names.reduce((h, name) => recordEdit(h, name, `adding ${name}`, LIMIT), startHistory('opened'));
const back = <T>(history: History<T>) => stepHistory(history, -1)!;

describe('edit history', () => {
  it('has nothing to undo or redo as it opens', () => {
    const opened = startHistory('opened');
    expect(stepHistory(opened, -1)).toBeNull();
    expect(stepHistory(opened, 1)).toBeNull();
  });

  it('steps back through the edits and forward again, each with its words', () => {
    const two = edits('a', 'b');
    expect(shown(two)).toBe('b');
    expect(two.revisions[two.index]!.edit).toBe('adding b');
    const undone = back(two);
    expect(shown(undone)).toBe('a');
    expect(shown(stepHistory(undone, 1)!)).toBe('b');
    expect(shown(back(undone))).toBe('opened');
  });

  it('forgets the branch an edit after Undo replaces', () => {
    const branched = recordEdit(back(edits('a', 'b')), 'c', 'adding c', LIMIT);
    expect(shown(branched)).toBe('c');
    expect(stepHistory(branched, 1)).toBeNull();
    expect(shown(back(branched))).toBe('a');
  });

  it('keeps only the last edits of the limit to undo', () => {
    let history = startHistory(0);
    for (let n = 1; n <= 5; n++) history = recordEdit(history, n, `edit ${n}`, 3);
    expect(history.revisions.map((r) => r.value)).toEqual([2, 3, 4, 5]);
    expect(history.index).toBe(3);
  });
});
