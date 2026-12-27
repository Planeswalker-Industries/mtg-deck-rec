"use client";

import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
// eslint-disable-next-line no-restricted-imports -- the palette stands at the top of the window, which Dialog doesn't do
import { Dialog as DialogPrimitive } from "radix-ui";
import { CornerDownLeft, Keyboard, Layers, Library, Megaphone, Search, User, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { adminApi } from "../api";
import { plural } from "../format";
import { AREAS } from "./areas";
import { useListKeysOn } from "./use-keys";
import { useSettled } from "./use-settled";

/** A name search needs this many letters; one would match nearly every account. */
const MIN_ACCOUNT_CHARS = 2;
/** Accounts offered for a search: each brings three places to go, so more would push the screens off the list. */
const ACCOUNTS_SHOWN = 4;

interface Place {
  key: string;
  group: string;
  label: string;
  detail?: string;
  icon: LucideIcon;
  /** Where it leads; an action without one does its work here. */
  to?: string;
  run?: () => void;
}

const SCREENS: readonly (Place & { words: string })[] = AREAS.flatMap((area) =>
  area.screens.map((s) => ({
    key: s.to,
    group: area.label,
    label: s.label,
    icon: area.icon,
    to: s.to,
    words: `${area.label} ${s.label} ${s.words ?? ""}`.toLowerCase(),
  })),
);
const ACTIONS: readonly (Place & { words: string })[] = [
  {
    key: "alert",
    group: "Do",
    label: "Post a site alert",
    icon: Megaphone,
    to: "/?alert=1",
    words: "post a site alert banner outage news",
  },
];

/**
 * Jump to anything from anywhere (Ctrl K): a screen, an account by its email or name, or straight to that account's
 * decks or collection. On phones it is also the menu, behind More.
 */
export function Jump({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed top-4 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 flex-col border border-seam bg-popover text-popover-foreground shadow-lift outline-none sm:top-24 sm:max-h-[70dvh]"
        >
          <DialogPrimitive.Title className="sr-only">Jump to</DialogPrimitive.Title>
          <Palette onClose={onClose} />
        </DialogPrimitive.Content>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}

function Palette({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const listId = useId();
  const [keysOn, setKeysOn] = useListKeysOn();
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const typed = text.trim().toLowerCase();
  const search = useSettled(text.trim());
  const wanted = search.length >= MIN_ACCOUNT_CHARS;
  const accounts = useQuery({
    queryKey: ["admin", "jump-accounts", search],
    queryFn: () => adminApi.getUsers({ search, scope: "all", sort: "last_seen_at", ascending: false, offset: 0, limit: ACCOUNTS_SHOWN }),
    enabled: wanted,
  });

  const places = useMemo(() => {
    const keys: Place & { words: string } = {
      key: "keys",
      group: "Do",
      label: keysOn ? "Switch off the J, K and E keys" : "Switch on the J, K and E keys",
      icon: Keyboard,
      run: () => setKeysOn(!keysOn),
      words: "switch turn off on list keys keyboard shortcuts j k e",
    };
    const named = [...SCREENS, ...ACTIONS, keys].filter((p) => typed === "" || typed.split(/\s+/).every((word) => p.words.includes(word)));
    const people: Place[] = (wanted && typed !== "" ? (accounts.data?.users ?? []) : []).flatMap((u) => {
      const who = u.email ?? u.displayName ?? u.id;
      const base = `/users/${u.id}/show`;
      return [
        { key: u.id, group: "Accounts", label: who, ...(u.displayName ? { detail: u.displayName } : {}), icon: User, to: base },
        { key: `${u.id}-decks`, group: "Accounts", label: who, detail: plural(u.deckCount, "deck"), icon: Layers, to: `${base}/decks` },
        {
          key: `${u.id}-cards`,
          group: "Accounts",
          label: who,
          detail: plural(u.copiesOwned, "card"),
          icon: Library,
          to: `${base}/collection`,
        },
      ];
    });
    return [...named, ...people];
  }, [typed, wanted, accounts.data, keysOn, setKeysOn]);
  const current = Math.min(at, places.length - 1);

  function go(place: Place | undefined) {
    if (!place) return;
    onClose();
    place.run?.();
    if (place.to) void navigate(place.to);
  }

  function keys(e: KeyboardEvent) {
    if (e.key === "ArrowDown") setAt(Math.min(places.length - 1, current + 1));
    else if (e.key === "ArrowUp") setAt(Math.max(0, current - 1));
    else if (e.key === "Enter") go(places[current]);
    else return;
    e.preventDefault();
  }

  return (
    <>
      <div className="flex items-center gap-3 border-b border-seam px-4">
        <Search aria-hidden className="size-5 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={places[current] ? `${listId}-${current}` : undefined}
          aria-label="Jump to a screen or an account"
          placeholder="A screen, or an account's email or name"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setAt(0);
          }}
          onKeyDown={keys}
          className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
      </div>
      <ul id={listId} role="listbox" aria-label="Places" className="min-h-0 overflow-y-auto p-2">
        {places.length === 0 && (
          <li role="presentation" className="px-3 py-6 text-sm text-muted-foreground">
            {accounts.isFetching || search !== text.trim() ? "Looking…" : "Nothing by that name."}
          </li>
        )}
        {places.map((place, i) => {
          const Icon = place.icon;
          return (
            <li key={place.key} role="presentation">
              {place.group !== places[i - 1]?.group && (
                <div role="presentation" className="px-3 pt-3 pb-1 text-xs text-muted-foreground">
                  {place.group}
                </div>
              )}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === current}
                ref={(el) => {
                  if (i === current) el?.scrollIntoView({ block: "nearest" });
                }}
                onPointerMove={() => setAt(i)}
                onClick={() => go(place)}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-3 text-primary sm:min-h-10",
                  i === current && "bg-muted/70",
                )}
              >
                <Icon aria-hidden className="size-4 shrink-0" />
                <span className="min-w-0 truncate">{place.label}</span>
                {place.detail && <span className="shrink-0 text-sm text-muted-foreground">{place.detail}</span>}
                {i === current && <CornerDownLeft aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground" />}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
