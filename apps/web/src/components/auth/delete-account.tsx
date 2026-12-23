"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { deleteAccountAction } from "@/app/account/actions";
import { callAction } from "@/lib/api/call-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DELETE_CONFIRMATION, DELETE_CONFIRMATION_MAX_CHARS } from "@/lib/account";
import { TEXT_LINK, SECTION_TITLE } from "@/lib/constants";
import { forgetToursAccount } from "@/lib/tour-store";
import { ErrorText } from "@/components/ui/error-text";

/**
 * Account deletion, behind a typed confirmation: it can't be undone, so one click is never enough. Collapsed until
 * asked for, so the account page doesn't lead with it.
 */
export function DeleteAccount() {
  const router = useRouter();
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmed = typed.trim().toLowerCase() === DELETE_CONFIRMATION;

  if (!open) {
    return (
      <div>
        <Button type="button" variant="destructive" className="h-10 px-4" onClick={() => setOpen(true)}>
          Delete account…
        </Button>
      </div>
    );
  }

  return (
    <section aria-labelledby={`${inputId}-heading`} className="flex flex-col gap-3 border-t border-destructive/50 pt-4">
      <h2 id={`${inputId}-heading`} className={SECTION_TITLE}>
        Delete your account
      </h2>
      <p className="text-sm">
        This removes your account, your saved decks (including public ones, whose links stop working) and your collection. It can&apos;t be
        undone.
      </p>
      <p className="text-sm text-muted-foreground">
        We keep your email address on file to prevent abuse, such as banned accounts signing up again. Votes you cast are kept with nothing
        linking them to you, and play-rate statistics never held your name. See the{" "}
        <Link href="/privacy" className={TEXT_LINK}>
          privacy policy
        </Link>
        .
      </p>
      <form
        className="flex flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!confirmed || pending) return;
          setPending(true);
          setError(null);
          const result = await callAction(() => deleteAccountAction({ confirmation: typed }));
          if (!result.ok) {
            setPending(false);
            setError(result.error.message);
            return;
          }
          forgetToursAccount();
          router.replace("/");
          router.refresh();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={inputId}>
            Type <span className="font-semibold">{DELETE_CONFIRMATION}</span> to confirm
          </Label>
          <Input
            id={inputId}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            maxLength={DELETE_CONFIRMATION_MAX_CHARS}
            autoComplete="off"
            spellCheck={false}
            disabled={pending}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="destructive" size="lg" disabled={!confirmed || pending}>
            {pending ? "Deleting…" : "Delete my account"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={pending}
            onClick={() => {
              setOpen(false);
              setTyped("");
              setError(null);
            }}
          >
            Cancel
          </Button>
        </div>
        {error && <ErrorText>{error}</ErrorText>}
      </form>
    </section>
  );
}
