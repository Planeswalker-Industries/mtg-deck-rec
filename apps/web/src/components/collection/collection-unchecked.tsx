"use client";

import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { COLLECTION_UNCHECKED, notifyCollectionChanged } from "./use-collection-source";

/**
 * In place of "Import your collection" when the account couldn't be asked for one (`checkFailed`): the player may well
 * have a collection, so the way on is to check again. `retrying`: a check is under way (`refreshing`).
 */
export function CollectionUnchecked({ retrying }: { retrying: boolean }) {
  return (
    <div className="flex flex-col items-start gap-3">
      <ErrorText>{COLLECTION_UNCHECKED}</ErrorText>
      <Button type="button" size="lg" variant="outline" disabled={retrying} onClick={notifyCollectionChanged}>
        Try again
      </Button>
    </div>
  );
}
