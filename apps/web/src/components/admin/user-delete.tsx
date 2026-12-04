"use client";

import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { useDataProvider, useNotify, useRecordContext, useRedirect } from "react-admin";
import { Trash2 } from "lucide-react";
import type { AdminUser } from "@/lib/admin/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import type { AdminDataProvider } from "./data-provider";

/**
 * The account's danger section, at the foot of its Edit page and away from Save: deleting is for good, so it asks for
 * the account's email typed out (its id when it has none) before the button wakes, and the server checks it again.
 * Banning is the reversible choice and stays on the form above.
 */
export function UserDangerZone() {
  const record = useRecordContext<AdminUser>();
  const [open, setOpen] = useState(false);
  if (!record) return null;

  return (
    <section aria-labelledby="user-danger" className="mx-4 mb-4 flex max-w-3xl flex-col gap-2 border-t border-seam pt-4">
      <h2 id="user-danger" className="font-heading text-lg leading-none font-semibold">
        Delete this account
      </h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        Deletes the sign-in and everything saved to it (decks, collection, profile) for good. It can&apos;t be undone: a ban is the
        reversible choice. A platform admin&apos;s access has to be removed first, and you can&apos;t delete your own account here.
      </p>
      <Button type="button" variant="destructive" className="h-11 gap-1.5 self-start px-4 sm:h-9" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden className="size-4" />
        Delete account…
      </Button>
      <DeleteDialog user={record} open={open} onClose={() => setOpen(false)} />
    </section>
  );
}

function DeleteDialog({ user, open, onClose }: { user: AdminUser; open: boolean; onClose: () => void }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const notify = useNotify();
  const redirect = useRedirect();
  const [typed, setTyped] = useState("");
  const expected = user.email ?? user.id;
  const matches = typed.trim().toLowerCase() === expected.toLowerCase();

  const remove = useMutation({
    mutationFn: () => dataProvider.deleteUser(user.id, typed.trim()),
    onSuccess: () => {
      notify(`Deleted ${expected}.`, { type: "info" });
      redirect("list", "users");
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (matches) remove.mutate();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        remove.reset();
        setTyped("");
        onClose();
      }}
    >
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Delete this account for good?</DialogTitle>
            <DialogDescription>
              Type <span className="font-mono font-semibold break-all text-foreground">{expected}</span> to confirm. The audit log keeps who
              deleted it and its address.
            </DialogDescription>
          </DialogHeader>
          <Input
            aria-label={user.email ? "The account's email" : "The account's id"}
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="bg-sleeve font-mono text-base sm:text-sm"
          />
          {remove.isError && <ErrorText>{remove.error.message}</ErrorText>}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Keep the account
              </Button>
            </DialogClose>
            <Button type="submit" variant="destructive" disabled={!matches || remove.isPending}>
              Delete account
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
