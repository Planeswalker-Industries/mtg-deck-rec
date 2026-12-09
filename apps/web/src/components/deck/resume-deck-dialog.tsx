"use client";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * Asked when the tool opens on the deck from the player's last visit: carry on with it (Yes analyzes it) or start a new
 * one (No clears it). Dismissing it leaves the deck in the decklist box, unanalyzed, as before there was a question.
 */
export function ResumeDeckDialog({
  name,
  onYes,
  onNo,
  onDismiss,
}: {
  /** The deck's name, or its commanders'; null for a deck remembered before either was kept. */
  name: string | null;
  onYes: () => void;
  onNo: () => void;
  onDismiss: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Continue with {name ?? "your last deck"}?</DialogTitle>
          <DialogDescription>Your last decklist is still here. Pick up where you left off, or start a new deck.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Button type="button" size="lg" className="flex-1" autoFocus onClick={onYes}>
            Yes
          </Button>
          <Button type="button" size="lg" variant="outline" className="flex-1" onClick={onNo}>
            No
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
