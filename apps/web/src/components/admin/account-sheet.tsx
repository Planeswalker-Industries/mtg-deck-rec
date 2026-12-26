"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Ban, ChevronRight, Layers, Mail, Pencil, ScrollText, ShieldCheck, Trash2 } from "lucide-react";
import { cn } from "cn";
import { MAX_ADMIN_NOTE_CHARS, MAX_ADMIN_USER_DECKS, MAX_DISPLAY_NAME_CHARS, type AdminUser } from "@/lib/admin/types";
import { Button, buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { FOCAL_TITLE, FOCUS_RING, SUBSECTION_TITLE } from "@/lib/constants";
import { AccountCollection } from "./account-collection";
import { USERS_QUERY } from "./accounts-view";
import { adminApi, type AdminUserEdit } from "./api";
import { Confirm } from "./console/confirm";
import { useNotice } from "./console/notices";
import { Facts, RecordSheet } from "./console/record-sheet";
import { day, when } from "./format";
import { ONE_LOOK } from "./one-look";

export type AccountTab = "account" | "decks" | "collection" | "edit";

/** One account on paper: who it is and what it did, its decks, its collection, and the form for what an admin may change. */
export function AccountSheet({
  id,
  tab,
  onTab,
  onClose,
}: {
  id: string;
  tab: AccountTab;
  onTab: (tab: AccountTab) => void;
  onClose: () => void;
}) {
  const query = useQuery({ queryKey: [...USERS_QUERY, "one", id], queryFn: () => adminApi.getUser(id) });
  const user = query.data;
  return (
    <RecordSheet label={user?.email ?? "Account"} listName="Accounts" onClose={onClose}>
      {query.isError && <ErrorText>{query.error.message}</ErrorText>}
      {query.isPending && <Skeleton className="h-64 w-full" role="status" aria-label="Loading the account" />}
      {user && (
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 className={cn(FOCAL_TITLE, "break-words")}>{user.displayName ?? user.email ?? "No name"}</h2>
            {user.email && user.displayName && <p className="break-all">{user.email}</p>}
            <div className="flex flex-wrap gap-x-4 text-sm font-semibold">
              {user.isAdmin && (
                <span className="flex items-center gap-1.5">
                  <ShieldCheck aria-hidden className="size-4" />
                  Platform admin
                </span>
              )}
              {user.banned && (
                <span className="flex items-center gap-1.5 text-destructive">
                  <Ban aria-hidden className="size-4" />
                  Banned
                </span>
              )}
            </div>
          </div>
          <SegmentedControl<AccountTab>
            label="Part of the account"
            options={[
              { value: "account", label: "Account" },
              { value: "decks", label: `Decks ${user.deckCount.toLocaleString()}` },
              { value: "collection", label: `Cards ${user.copiesOwned.toLocaleString()}` },
            ]}
            value={tab}
            onChange={onTab}
          />
          {tab === "account" && <Account user={user} onEdit={() => onTab("edit")} />}
          {tab === "edit" && (
            <EditAccount
              key={JSON.stringify([user.displayName, user.isAdmin, user.adminNote, user.banned])}
              user={user}
              onDone={() => onTab("account")}
              onDeleted={onClose}
            />
          )}
          {tab === "decks" && <AccountDecks userId={user.id} />}
          {tab === "collection" && <AccountCollection userId={user.id} />}
        </div>
      )}
    </RecordSheet>
  );
}

function Account({ user, onEdit }: { user: AdminUser; onEdit: () => void }) {
  const n = (value: number) => value.toLocaleString();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="lg" onClick={onEdit}>
          <Pencil aria-hidden />
          Edit
        </Button>
        <Link to={`/audit-log?user=${user.id}`} className={buttonVariants({ variant: "outline", size: "lg" })}>
          <ScrollText aria-hidden />
          Audit log
        </Link>
        {user.email && (
          <a href={`mailto:${user.email}`} className={buttonVariants({ variant: "outline", size: "lg" })}>
            <Mail aria-hidden />
            Email
          </a>
        )}
      </div>
      <Facts
        columns="two"
        facts={[
          ["Last seen", user.lastSeenAt ? when(user.lastSeenAt) : "Never"],
          ["Joined", when(user.createdAt)],
          ["Email confirmed", user.emailConfirmedAt ? when(user.emailConfirmedAt) : "Not yet"],
          user.isAdmin && ["Admin since", user.adminSince ? when(user.adminSince) : "Unknown"],
          user.isAdmin && ["Why", user.adminNote ?? "No reason recorded"],
          ["Decks", `${n(user.deckCount)}, ${n(user.privateDeckCount)} private`],
          ["Collection", `${n(user.copiesOwned)} cards in ${n(user.collectionCount)} entries`],
          ["Collection link", user.collectionShared ? "Shared" : "Not shared"],
          ["Last import", user.lastImportAt ? when(user.lastImportAt) : "Never"],
          ["Journeys started", `${n(user.journeysPasted)} pasted, ${n(user.journeysBuilt)} built`],
          ["Cards judged", n(user.cardsJudged)],
          ["Errors hit", n(user.errorCount)],
        ]}
      />
      <p className="text-sm text-muted-foreground">
        Account id <span className="font-mono break-all select-all">{user.id}</span>
      </p>
    </div>
  );
}

const LOADING_ROWS = 4;

/** Every deck the account saved, public and private. Each opens in full, whoever may see its page. */
function AccountDecks({ userId }: { userId: string }) {
  const decks = useQuery({ queryKey: ["admin", "user-decks", userId], queryFn: () => adminApi.getUserDecks(userId), ...ONE_LOOK });
  if (decks.isError) return <ErrorText>{decks.error.message}</ErrorText>;
  if (!decks.data) {
    return (
      <div role="status" aria-label="Loading the decks" className="flex flex-col gap-3">
        {Array.from({ length: LOADING_ROWS }, (_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }
  if (decks.data.length === 0) {
    return (
      <p className="flex items-center gap-2 py-4 text-muted-foreground">
        <Layers aria-hidden className="size-5" />
        No saved decks.
      </p>
    );
  }
  return (
    <>
      <ul className="divide-y divide-seam border-y border-seam">
        {decks.data.map((deck) => (
          <li key={deck.id}>
            <Link
              to={`/decks/${deck.id}`}
              className={cn(FOCUS_RING, "group flex min-h-14 items-center gap-3 py-2 focus-visible:-outline-offset-2")}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-primary group-hover:underline">{deck.name}</span>
                {deck.commanderNames.join(" and ") !== deck.name && (
                  <span className="block truncate text-sm text-muted-foreground">
                    {deck.commanderNames.join(" and ") || "No commander"}
                  </span>
                )}
              </span>
              <span className="shrink-0 text-right text-sm">
                <span className="block">
                  {deck.isPublic ? "Public" : "Private"}
                  {deck.isBuilt && ", built"}
                </span>
                <span className="block text-muted-foreground">
                  {deck.cardCount} cards, {day(deck.updatedAt)}
                </span>
              </span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-primary" />
            </Link>
          </li>
        ))}
      </ul>
      {decks.data.length === MAX_ADMIN_USER_DECKS && <p className="text-sm text-muted-foreground">The newest {MAX_ADMIN_USER_DECKS}.</p>}
      <Recorded what="these decks" />
    </>
  );
}

/** Says a look was recorded, where one was: the player was promised it would be. */
export const Recorded = ({ what }: { what: string }) => (
  <p className="text-sm text-muted-foreground">Opening {what} was recorded in the audit log.</p>
);

/** The three things an admin can change: the name, admin access and a ban. Everything else belongs to the account's owner. */
function EditAccount({ user, onDone, onDeleted }: { user: AdminUser; onDone: () => void; onDeleted: () => void }) {
  const queries = useQueryClient();
  const say = useNotice();
  const before: AdminUserEdit = { displayName: user.displayName, isAdmin: user.isAdmin, adminNote: user.adminNote, banned: user.banned };
  const [draft, setDraft] = useState<AdminUserEdit>(before);
  const [deleting, setDeleting] = useState(false);
  const edited = (Object.keys(before) as (keyof AdminUserEdit)[]).some((key) => (draft[key] ?? "") !== (before[key] ?? ""));
  const save = useMutation({
    mutationFn: () => adminApi.updateUser(user.id, draft, before),
    onSuccess: async (saved) => {
      queries.setQueryData([...USERS_QUERY, "one", user.id], saved);
      await queries.invalidateQueries({ queryKey: USERS_QUERY });
      say({ text: `Saved ${saved.email ?? "the account"}.` });
      onDone();
    },
  });
  const toggle = (key: "isAdmin" | "banned", label: string, note: string) => (
    <div className="flex items-start gap-3">
      <Switch
        id={`edit-${key}`}
        className="mt-1"
        checked={draft[key]}
        onCheckedChange={(on) => setDraft({ ...draft, [key]: on })}
        aria-describedby={`edit-${key}-note`}
      />
      <div>
        <Label htmlFor={`edit-${key}`}>{label}</Label>
        <p id={`edit-${key}-note`} className="text-sm text-muted-foreground">
          {note}
        </p>
      </div>
    </div>
  );

  return (
    <>
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="edit-name">Display name</Label>
          <Input
            id="edit-name"
            value={draft.displayName ?? ""}
            maxLength={MAX_DISPLAY_NAME_CHARS}
            onChange={(e) => setDraft({ ...draft, displayName: e.target.value })}
          />
          <p className="text-sm text-muted-foreground">Shown on their public decks. Empty removes it.</p>
        </div>
        {toggle(
          "isAdmin",
          "Platform admin",
          "Full access to this console. You can't remove your own, and the last admin can't be removed.",
        )}
        {draft.isAdmin && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-note">Why they have it</Label>
            <Input
              id="edit-note"
              value={draft.adminNote ?? ""}
              maxLength={MAX_ADMIN_NOTE_CHARS}
              onChange={(e) => setDraft({ ...draft, adminNote: e.target.value })}
            />
          </div>
        )}
        {toggle("banned", "Banned", "Blocks sign-in until it is lifted. Their decks and collection stay. Remove admin access first.")}
        {save.isError && <ErrorText>{save.error.message}</ErrorText>}
        <div className="flex gap-2">
          <Button type="submit" size="lg" disabled={!edited || save.isPending}>
            Save
          </Button>
          <Button type="button" variant="outline" size="lg" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
      <section aria-labelledby="delete-account" className="flex flex-col items-start gap-2 border-t border-seam pt-4">
        <h3 id="delete-account" className={SUBSECTION_TITLE}>
          Delete this account
        </h3>
        <p className="text-sm text-muted-foreground">
          Removes the sign-in, decks, collection and profile for good. A ban is the reversible choice. An admin&apos;s access has to be
          removed first, and you can&apos;t delete your own account here.
        </p>
        <Button type="button" variant="destructive" size="lg" onClick={() => setDeleting(true)}>
          <Trash2 aria-hidden />
          Delete account
        </Button>
      </section>
      {deleting && <DeleteAccount user={user} onClose={() => setDeleting(false)} onDeleted={onDeleted} />}
    </>
  );
}

/** Asks for the account's email typed out (its id when it has none) before the button wakes; the server checks it again. */
function DeleteAccount({ user, onClose, onDeleted }: { user: AdminUser; onClose: () => void; onDeleted: () => void }) {
  const queries = useQueryClient();
  const say = useNotice();
  const [typed, setTyped] = useState("");
  const expected = user.email ?? user.id;
  const remove = useMutation({
    mutationFn: () => adminApi.deleteUser(user.id, typed.trim()),
    onSuccess: () => {
      say({ text: `Deleted ${expected}.` });
      onDeleted();
      void queries.invalidateQueries({ queryKey: USERS_QUERY });
    },
  });
  return (
    <Confirm
      open
      onClose={onClose}
      title="Delete this account for good?"
      description={
        <>
          Type <span className="font-mono break-all text-foreground">{expected}</span> to confirm. The audit log keeps who deleted it and
          its address.
        </>
      }
      action="Delete account"
      cancel="Keep the account"
      destructive
      disabled={typed.trim().toLowerCase() !== expected.toLowerCase()}
      pending={remove.isPending}
      error={remove.error?.message}
      onConfirm={() => remove.mutate()}
    >
      <Input
        aria-label={user.email ? "The account's email" : "The account's id"}
        autoComplete="off"
        spellCheck={false}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        className="font-mono"
      />
    </Confirm>
  );
}
