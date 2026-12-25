"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { EyeOff, Pencil } from "lucide-react";
import { MAX_DECK_NAME_CHARS } from "@mtg/core/schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AdminDeck, AdminUserDeck } from "@/lib/admin/types";
import { adminApi } from "./api";
import { Confirm } from "./console/confirm";
import { useNotice } from "./console/notices";

/** The list of decks, and every deck read by its id under it. */
export const DECKS_QUERY = ["admin", "decks"] as const;

/** The two things an admin can do to a public deck: rename it, or take it off the site. Both are in the audit log. */
export function DeckActions({ deck }: { deck: Pick<AdminDeck, "id" | "name" | "isPublic"> }) {
  const [asking, setAsking] = useState<"rename" | "hide" | null>(null);
  if (!deck.isPublic) return null;
  return (
    <>
      <Button type="button" variant="outline" size="lg" onClick={() => setAsking("rename")}>
        <Pencil aria-hidden />
        Rename
      </Button>
      <Button type="button" variant="outline" size="lg" onClick={() => setAsking("hide")}>
        <EyeOff aria-hidden />
        Make private
      </Button>
      {asking === "rename" && <Rename deck={deck} onClose={() => setAsking(null)} />}
      {asking === "hide" && <Hide deck={deck} onClose={() => setAsking(null)} />}
    </>
  );
}

function useDone(onClose: () => void) {
  const queries = useQueryClient();
  const say = useNotice();
  return (text: string, change: Partial<Pick<AdminUserDeck, "name" | "isPublic" | "path">>, id: string) => {
    // An account's own list of decks is one recorded look: corrected where it is held, not read again.
    queries.setQueriesData<AdminUserDeck[]>({ queryKey: ["admin", "user-decks"] }, (decks) =>
      decks?.map((d) => (d.id === id ? { ...d, ...change } : d)),
    );
    void queries.invalidateQueries({ queryKey: DECKS_QUERY });
    say({ text });
    onClose();
  };
}

function Rename({ deck, onClose }: { deck: Pick<AdminDeck, "id" | "name">; onClose: () => void }) {
  const done = useDone(onClose);
  const [name, setName] = useState(deck.name);
  const rename = useMutation({
    mutationFn: () => adminApi.renameDeck(deck.id, name),
    onSuccess: (saved) => done(`Renamed to “${saved.name}”.`, { name: saved.name }, deck.id),
  });
  return (
    <Confirm
      open
      onClose={onClose}
      title="Rename this deck?"
      description="The new name shows on its page and in its owner's list. The audit log keeps the old one."
      action="Rename"
      disabled={name.trim() === "" || name.trim() === deck.name}
      pending={rename.isPending}
      error={rename.error?.message}
      onConfirm={() => rename.mutate()}
    >
      <Input aria-label="Deck name" value={name} maxLength={MAX_DECK_NAME_CHARS} onChange={(e) => setName(e.target.value)} />
    </Confirm>
  );
}

function Hide({ deck, onClose }: { deck: Pick<AdminDeck, "id" | "name">; onClose: () => void }) {
  const done = useDone(onClose);
  const hide = useMutation({
    mutationFn: () => adminApi.hideDeck(deck.id),
    onSuccess: () => done(`“${deck.name}” is private now.`, { isPublic: false, path: null }, deck.id),
  });
  return (
    <Confirm
      open
      onClose={onClose}
      title={`Make “${deck.name}” private?`}
      description="Its page answers “not found” to everyone but its owner, and it leaves the homepage. It still counts toward play rates, and its owner can make it public again."
      action="Make private"
      pending={hide.isPending}
      error={hide.error?.message}
      onConfirm={() => hide.mutate()}
    />
  );
}
