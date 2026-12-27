import { describe, expect, it } from 'vitest';
import type { CardId } from '../contract';
import {
  editsSettled,
  enterCount,
  finishWrite,
  startEdits,
  startWrite,
  undoRemoval,
  waitingCards,
  type CollectionEdits,
} from './card-edits';

const SOL = 7 as CardId;
const RING = 9 as CardId;

/** A card with foils, and the plain copies a hand edit adds. */
interface Item {
  quantity: number;
  foils: number;
}
const foils = (n: number): Item => ({ quantity: n, foils: n });

/** As the page does it: copies taken away can take foils, and copies added are plain. */
const at = (quantity: number) => (base: Item | null) => ({ quantity, foils: Math.min(base?.foils ?? 0, quantity) });

/** The page: what the map says, and what each card shows. */
function page(shown: [CardId, Item][] = [], starting = false) {
  let edits: CollectionEdits<Item> = startEdits(starting);
  const screen = new Map(shown);
  const show = (id: CardId, item: Item | null) => (item ? screen.set(id, item) : screen.delete(id));
  return {
    get edits() {
      return edits;
    },
    card: (id: CardId) => screen.get(id) ?? null,
    state: (id: CardId) => edits.cards.get(id)?.state ?? 'idle',
    set(id: CardId, quantity: number) {
      const entered = enterCount(edits, id, screen.get(id) ?? null, quantity, at(quantity));
      if (!entered) return null;
      edits = entered.edits;
      show(id, entered.waiting.item);
      return entered.waiting;
    },
    undo(id: CardId) {
      const undone = undoRemoval(edits, id);
      if (!undone) return null;
      edits = undone.edits;
      show(id, undone.item);
      return undone;
    },
    write(id: CardId) {
      const started = startWrite(edits, id);
      if (started) edits = started.edits;
      return started?.item ?? null;
    },
    finish(id: CardId, ok: boolean) {
      const finished = finishWrite(edits, id, ok);
      edits = finished.edits;
      if (finished.rollBack) show(id, finished.rollBack.to);
      return finished;
    },
  };
}

describe('entering a count', () => {
  it('collapses consecutive edits to one write, derived from the original printings', () => {
    const p = page([[SOL, foils(3)]]);
    p.set(SOL, 1);
    p.set(SOL, 2);
    p.set(SOL, 3);
    // Derived from the count of 1, two of the three foils would have become plain copies.
    expect(p.write(SOL)).toEqual({ quantity: 3, foils: 3 });
    expect(p.write(SOL)).toBeNull();
  });

  it('derives from the originals after a removal too', () => {
    const p = page([[SOL, foils(3)]]);
    p.set(SOL, 0);
    expect(p.state(SOL)).toBe('removed');
    p.set(SOL, 2);
    expect(p.state(SOL)).toBe('waiting');
    expect(p.card(SOL)).toEqual({ quantity: 2, foils: 2 });
  });

  it('does nothing at the count already shown', () => {
    const p = page([[SOL, foils(3)]]);
    expect(p.set(SOL, 3)).toBeNull();
    expect(p.set(RING, 0)).toBeNull();
    expect(editsSettled(p.edits)).toBe(true);
  });
});

describe('undoing a removal', () => {
  it('puts the item back and writes nothing', () => {
    const p = page([[SOL, foils(3)]]);
    p.set(SOL, 0);
    expect(p.undo(SOL)).toMatchObject({ item: foils(3), waits: false });
    expect(p.card(SOL)).toEqual(foils(3));
    expect(p.state(SOL)).toBe('idle');
  });

  it('waits again with a count entered just before the removal', () => {
    const p = page([[SOL, foils(3)]]);
    p.set(SOL, 2);
    p.set(SOL, 0);
    expect(p.undo(SOL)).toMatchObject({ item: foils(2), waits: true });
    expect(p.write(SOL)).toEqual(foils(2));
    p.finish(SOL, false);
    expect(p.card(SOL)).toEqual(foils(3));
  });

  it('waits again with a new card that was never written', () => {
    const p = page();
    p.set(SOL, 1);
    p.set(SOL, 0);
    expect(p.undo(SOL)).toMatchObject({ waits: true });
    expect(p.write(SOL)).toMatchObject({ quantity: 1 });
  });

  it('does nothing once the removal is being written, or a newer count replaced it', () => {
    const p = page([[SOL, foils(3)]]);
    p.set(SOL, 0);
    p.write(SOL);
    expect(p.undo(SOL)).toBeNull();
    p.set(SOL, 1);
    expect(p.undo(SOL)).toBeNull();
    expect(p.card(SOL)).toMatchObject({ quantity: 1 });
  });

  it('leaves the count being written ahead of the removal alone', () => {
    const p = page([[SOL, foils(3)]]);
    p.set(SOL, 2);
    p.write(SOL);
    p.set(SOL, 0);
    expect(p.undo(SOL)).toMatchObject({ item: foils(2), waits: false });
    expect(p.state(SOL)).toBe('writing');
    p.finish(SOL, false);
    expect(p.card(SOL)).toEqual(foils(3));
  });

  it('writes the count again when its write failed behind the removal', () => {
    const p = page([[SOL, foils(3)]]);
    p.set(SOL, 2);
    p.write(SOL);
    p.set(SOL, 0);
    p.finish(SOL, false);
    expect(p.undo(SOL)).toMatchObject({ item: foils(2), waits: true });
  });
});

describe('a write that ends', () => {
  it('leaves the card idle once saved, and puts it back when it failed', () => {
    const p = page([[SOL, foils(3)]]);
    p.set(SOL, 2);
    p.write(SOL);
    expect(p.finish(SOL, true).rollBack).toBeNull();
    expect(p.state(SOL)).toBe('idle');
    p.set(SOL, 1);
    p.write(SOL);
    expect(p.finish(SOL, false).rollBack).toEqual({ to: foils(2) });
    expect(p.state(SOL)).toBe('idle');
  });

  it('takes a new card off the screen when it could not be saved', () => {
    const p = page();
    p.set(SOL, 1);
    p.write(SOL);
    expect(p.finish(SOL, false).rollBack).toEqual({ to: null });
    expect(p.card(SOL)).toBeNull();
  });

  it('rolls back on the last failure only, to the last count that saved', () => {
    const p = page([[SOL, foils(4)]]);
    p.set(SOL, 3);
    p.write(SOL);
    p.set(SOL, 2);
    p.write(SOL);
    p.set(SOL, 1);
    p.write(SOL);
    expect(p.finish(SOL, true).rollBack).toBeNull();
    expect(p.finish(SOL, false).rollBack).toBeNull();
    expect(p.card(SOL)).toEqual(foils(1));
    expect(p.finish(SOL, false).rollBack).toEqual({ to: foils(3) });
  });

  it('keeps the screen when the first of two writes fails and the second saves', () => {
    const p = page([[SOL, foils(4)]]);
    p.set(SOL, 3);
    p.write(SOL);
    p.set(SOL, 2);
    p.write(SOL);
    p.finish(SOL, false);
    expect(p.finish(SOL, true).rollBack).toBeNull();
    expect(p.card(SOL)).toEqual(foils(2));
  });

  it('keeps a newer change on screen when it fails, and moves the restore point', () => {
    const p = page([[SOL, foils(4)]]);
    p.set(SOL, 3);
    p.write(SOL);
    p.set(SOL, 2);
    expect(p.finish(SOL, false).rollBack).toBeNull();
    expect(p.card(SOL)).toEqual(foils(2));
    expect(p.state(SOL)).toBe('waiting');
    p.write(SOL);
    expect(p.finish(SOL, false).rollBack).toEqual({ to: foils(4) });
  });
});

describe('what the page may do', () => {
  it('takes a reloaded collection only when nothing waits or is being written', () => {
    const p = page([
      [SOL, foils(3)],
      [RING, foils(1)],
    ]);
    p.set(SOL, 2);
    expect(editsSettled(p.edits)).toBe(false);
    p.write(SOL);
    expect(editsSettled(p.edits)).toBe(false);
    p.set(RING, 0);
    p.finish(SOL, true);
    expect(editsSettled(p.edits)).toBe(false);
    p.undo(RING);
    expect(editsSettled(p.edits)).toBe(true);
  });

  it('flushes every waiting change on leaving: counts, removals and those behind a write', () => {
    const p = page([
      [SOL, foils(3)],
      [RING, foils(1)],
    ]);
    p.set(SOL, 2);
    p.write(SOL);
    expect(waitingCards(p.edits)).toEqual([]);
    p.set(SOL, 1);
    p.set(RING, 0);
    expect(waitingCards(p.edits)).toEqual([SOL, RING]);
    for (const id of waitingCards(p.edits)) p.write(id);
    expect(waitingCards(p.edits)).toEqual([]);
    expect(editsSettled(p.edits)).toBe(false);
  });
});

describe('the first card of a collection', () => {
  it('is announced once every pause and write has settled, even when the last one failed', () => {
    const p = page([], true);
    p.set(SOL, 1);
    p.set(RING, 1);
    p.write(SOL);
    expect(p.finish(SOL, true).announce).toBe(false);
    expect(p.edits.start).toBe('unannounced');
    p.write(RING);
    expect(p.finish(RING, false).announce).toBe(true);
    expect(p.edits.start).toBe('announced');
  });

  it('is not announced when nothing was saved, and there is still no collection', () => {
    const p = page([], true);
    p.set(SOL, 1);
    p.write(SOL);
    expect(p.finish(SOL, false).announce).toBe(false);
    expect(p.edits.start).toBe('none');
  });

  it('writes nothing for a card taken out before its write, which Undo could still bring back', () => {
    const p = page([], true);
    p.set(SOL, 1);
    p.set(SOL, 0);
    expect(p.state(SOL)).toBe('removed');
    expect(p.undo(SOL)).toMatchObject({ waits: true });
    p.set(SOL, 0);
    expect(p.write(SOL)).toBeNull();
    expect(editsSettled(p.edits)).toBe(true);
    expect(p.edits.start).toBe('none');
  });

  it('still announces another card saved after one was taken out unwritten', () => {
    const p = page([], true);
    p.set(SOL, 1);
    p.set(RING, 1);
    p.write(RING);
    p.set(SOL, 0);
    expect(p.write(SOL)).toBeNull();
    expect(p.finish(RING, true).announce).toBe(true);
  });

  it('writes the removal of a first card already on its way', () => {
    const p = page([], true);
    p.set(SOL, 1);
    p.write(SOL);
    p.set(SOL, 0);
    expect(p.write(SOL)).toMatchObject({ quantity: 0 });
  });

  it('is announced again when a card saves after the first time', () => {
    const p = page([], true);
    for (const id of [SOL, RING]) {
      p.set(id, 1);
      p.write(id);
      expect(p.finish(id, true).announce).toBe(true);
    }
  });

  it('is never announced for a collection that was there already', () => {
    const p = page([[SOL, foils(1)]]);
    p.set(SOL, 2);
    p.write(SOL);
    expect(p.finish(SOL, true).announce).toBe(false);
    expect(p.edits.start).toBe('existing');
  });
});
