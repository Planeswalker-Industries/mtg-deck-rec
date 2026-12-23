import type { CollectionTokenEntry, Finish, ResolvedTokenRow, TokenPrinting } from '../contract';

/**
 * Token rows folded to one entry per printing, by name, as the database's `collection_tokens_of` folds an account's: for a
 * collection kept in the browser. A row whose printing isn't among `printings` has no name or image to show and is left out.
 */
export function tokenEntries(rows: readonly ResolvedTokenRow[], printings: readonly TokenPrinting[]): CollectionTokenEntry[] {
  const byPrinting = new Map<string, Map<Finish, number>>();
  for (const { tokenPrintingId, finish, quantity } of rows) {
    const byFinish = byPrinting.get(tokenPrintingId) ?? new Map<Finish, number>();
    byFinish.set(finish, (byFinish.get(finish) ?? 0) + quantity);
    byPrinting.set(tokenPrintingId, byFinish);
  }
  return printings
    .flatMap((token): CollectionTokenEntry[] => {
      const byFinish = byPrinting.get(token.id);
      if (!byFinish) return [];
      const copies = [...byFinish].map(([finish, quantity]) => ({ finish, quantity })).toSorted((a, b) => b.quantity - a.quantity);
      return [{ token, quantity: copies.reduce((n, c) => n + c.quantity, 0), copies }];
    })
    .toSorted(
      ({ token: a }, { token: b }) =>
        a.name.localeCompare(b.name) ||
        a.setCode.localeCompare(b.setCode) ||
        a.collectorNumber.localeCompare(b.collectorNumber, undefined, { numeric: true }),
    );
}
