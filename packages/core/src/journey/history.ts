/** One state the player can return to, and the words for the edit that made it. */
export interface Revision<T> {
  value: T;
  edit: string;
}

/** The states an editor has been through, oldest first, and which one is on screen: what Undo and Redo step over. */
export interface History<T> {
  revisions: readonly Revision<T>[];
  index: number;
}

export const startHistory = <T>(value: T): History<T> => ({ revisions: [{ value, edit: '' }], index: 0 });

/**
 * A new edit on the state on screen. The states undone past are dropped, so Redo cannot bring back a discarded branch,
 * and only the last `limit` edits can be undone.
 */
export function recordEdit<T>(history: History<T>, value: T, edit: string, limit: number): History<T> {
  const kept = history.revisions.slice(Math.max(0, history.index + 1 - limit), history.index + 1);
  return { revisions: [...kept, { value, edit }], index: kept.length };
}

/** One step back (-1) or forward (1), or null with nothing that way. */
export function stepHistory<T>(history: History<T>, offset: -1 | 1): History<T> | null {
  const index = history.index + offset;
  return history.revisions[index] ? { revisions: history.revisions, index } : null;
}
