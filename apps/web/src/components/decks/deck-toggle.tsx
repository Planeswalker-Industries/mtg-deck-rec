"use client";

import { useState, useTransition, type ReactNode } from "react";
import { Lock } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ErrorText } from "@/components/ui/error-text";
import { Switch } from "@/components/ui/switch";
import { HINT_TEXT } from "@/lib/constants";

/** What a toggle's save reports: nothing when it worked, else the message to show. */
type SaveResult = string | null;

/**
 * A small labelled switch for a saved deck's page ("Public", "Built") or for the collection ("Public"). The label is
 * dotted-underlined and opens what the switch means; only the switch itself flips it, so a tap meant for the
 * explanation never changes who can see something. The switch moves at once and goes back if saving fails.
 *
 * `locked` holds the switch where it is (dimmed, disabled, a lock beside the label) and its label opens why instead
 * of the usual explanation.
 */
export function DeckToggle({
  id,
  label,
  checked,
  onSave,
  helpLabel,
  helpTitle,
  help,
  locked,
}: {
  id: string;
  label: string;
  checked: boolean;
  onSave: (next: boolean) => Promise<SaveResult>;
  /** Read out after the label on the explanation's trigger ("Public: Who can see this deck"). */
  helpLabel: string;
  helpTitle: (on: boolean) => string;
  help: ReactNode;
  /** Why the switch can't be changed, shown in place of `help`; unset when it can. */
  locked?: ReactNode;
}) {
  const [on, setOn] = useState(checked);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div className="flex flex-col items-end">
      <div className="flex min-h-11 items-center gap-3">
        <Dialog>
          <DialogTrigger className={`inline-flex min-h-11 cursor-pointer items-center gap-1 text-sm font-semibold ${HINT_TEXT}`}>
            {label}
            {locked && <Lock aria-hidden className="size-3.5 text-muted-foreground" />}
            <span className="sr-only">
              {locked ? " (locked)" : ""}: {helpLabel}
            </span>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{helpTitle(on)}</DialogTitle>
              <DialogDescription>{locked ?? help}</DialogDescription>
            </DialogHeader>
          </DialogContent>
        </Dialog>
        <Switch
          id={id}
          aria-label={label}
          // The switch's own hit area, now that its label opens the explanation instead: 44 px tall, and the gap keeps it
          // clear of the label's.
          className="after:-inset-y-3.5"
          checked={on}
          disabled={pending || Boolean(locked)}
          onCheckedChange={(next) => {
            const previous = on;
            setOn(next);
            setError(null);
            startTransition(async () => {
              const message = await onSave(next).catch(() => "Couldn't save that. Check your connection and try again.");
              if (message !== null) {
                setOn(previous);
                setError(message);
              }
            });
          }}
        />
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  );
}
