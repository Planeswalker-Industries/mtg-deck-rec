import type { CardId, OwnershipInput } from "@mtg/core/contract";
import { ownedCounts } from "@mtg/core/collection";
import type { StoredCollection } from "@/lib/collection-store";

/** A browser collection as a request names it: card ids and their aligned copy counts. */
export function sessionOwnership(collection: StoredCollection): Extract<OwnershipInput, { kind: "session" }> {
  const copies = [...ownedCounts(collection.rows)].sort(([a], [b]) => a - b);
  return {
    kind: "session",
    catalogEpoch: collection.catalogEpoch,
    ownedCardIds: copies.map(([id]): CardId => id),
    quantities: copies.map(([, quantity]) => quantity),
  };
}

/** An ownership input as one comparable value: the same value asks the server the same question. */
export function ownershipKey(ownership: OwnershipInput): string {
  return ownership.kind === "session"
    ? `session:${ownership.catalogEpoch}:${ownership.ownedCardIds.map((id, i) => `${id}x${ownership.quantities?.[i] ?? 1}`).join(",")}`
    : `${ownership.kind}:${ownership.deckId ?? ""}`;
}
