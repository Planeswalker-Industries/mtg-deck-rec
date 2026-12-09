"use client";

import Link from "next/link";
import type { Route } from "next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * Offered on every visit to a player with no collection, signed in or not, on the deck tool's opening screens: tell us
 * what you own and the suggestions come from your shelf first. Dismissing it leaves the page as it was for this visit;
 * the import links in the page say the same thing until the next one.
 */
export function CollectionOfferDialog({ importHref, onDismiss }: { importHref: Route; onDismiss: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Hold up — got cards already?</DialogTitle>
          <DialogDescription>
            Tell us what&apos;s in your binder and we&apos;ll build from your shelf first, so the upgrades cost you nothing. Import takes a
            file or a pasted list.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Button type="button" size="lg" className="flex-1" autoFocus asChild>
            <Link href={importHref} onClick={onDismiss}>
              Add collection
            </Link>
          </Button>
          <Button type="button" size="lg" variant="outline" className="flex-1" onClick={onDismiss}>
            Continue
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
