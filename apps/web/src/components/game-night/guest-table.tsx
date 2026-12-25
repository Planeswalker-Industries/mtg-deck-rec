"use client";

import { useEffect, useRef, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { CircleCheck, Share2 } from "lucide-react";
import { cn } from "cn";
import { buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { commanderShortName } from "@/lib/cards";
import { GAME_NIGHT_HREF, PAGE_TITLE, SEAL_BUTTON, SEAL_OUTLINE_BUTTON, SECTION_TITLE } from "@/lib/constants";
import { tableHref, type Seat } from "@/lib/game-night";
import { countStep } from "@/lib/steps";
import { SeatDetails, SeatPicker } from "./seat-picker";

/** A seat as the page hands it over: the picker's part, and the deck's own page. */
export interface TableSeat extends Seat {
  code: string;
  deckPath: string;
  /** False only for the host, who still sees a deck they have made private. */
  isPublic: boolean;
}

type Sent = "shared" | "copied" | "failed";

/** Phones share into the chat the link came from; elsewhere the message is copied. Null when the player closes the sheet. */
async function send(text: string, url: string): Promise<Sent | null> {
  if (typeof navigator.share === "function" && window.matchMedia("(pointer: coarse)").matches) {
    try {
      await navigator.share({ text, url });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return null;
    }
  }
  try {
    await navigator.clipboard.writeText(`${text} ${url}`);
    return "copied";
  } catch {
    return "failed";
  }
}

const COPIED = { host: "Link copied. Paste it in your group chat.", guest: "Copied. Paste it in your group chat." };
const SHARED = { host: "Link sent.", guest: "Sent. See you at the table." };

/**
 * A saved table. A guest picks a deck and tells the group; the host, whose decks they are, sends the link. Nothing is
 * reserved: the group's own chat settles two people wanting one deck.
 */
export function GuestTable({ seats, isHost, missing }: { seats: readonly TableSeat[]; isHost: boolean; missing: number }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [sent, setSent] = useState<{ key: string | null; how: Sent } | null>(null);
  const details = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isHost) countStep("game_night_opened");
  }, [isHost]);

  const open = seats.filter((seat) => seat.isPublic);
  const hidden = seats.filter((seat) => !seat.isPublic);
  const shown = seats.find((seat) => seat.key === picked) ?? null;
  const voice = isHost ? "host" : "guest";
  const url = (path: string) => `${window.location.origin}${path}`;

  async function shareTable() {
    const how = await send("Pick your deck for game night:", url(tableHref(open.map((seat) => seat.code))));
    if (how) setSent({ key: null, how });
  }
  async function claim(seat: TableSeat) {
    const how = await send(`I'm playing ${seat.name}.`, url(seat.deckPath));
    if (!how) return;
    // Counted once the group has been told, or could be: a share sheet closed again is no pick.
    if (how !== "failed") countStep("seat_picked");
    setSent({ key: seat.key, how });
  }
  const result = sent && (isHost ? sent.key === null : sent.key === shown?.key) ? sent.how : null;
  const status = result && (
    <div role="status">
      {result === "failed" ? (
        <ErrorText>Couldn&apos;t copy the link. Copy this page&apos;s address instead.</ErrorText>
      ) : (
        <p className="flex items-center gap-1.5 text-sm">
          <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
          {result === "copied" ? COPIED[voice] : SHARED[voice]}
        </p>
      )}
    </div>
  );

  return (
    <div className={SHEET_STACK}>
      <Sheet padding="wide" aria-labelledby="table-heading" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 id="table-heading" className={PAGE_TITLE}>
            {isHost ? "Your table is set" : "Pick your deck for game night"}
          </h1>
          {isHost && open.length > 0 && (
            <button type="button" onClick={() => void shareTable()} className={cn(SEAL_BUTTON, "max-sm:w-full")}>
              Send the link to your friends
            </button>
          )}
        </div>
        {isHost && status}
        {hidden.length > 0 && (
          <p>
            Your friends won&apos;t see {hidden.map((seat) => seat.name).join(", ")}:{" "}
            {hidden.length === 1 ? "that deck is" : "those decks are"} private.
          </p>
        )}
        {missing > 0 && (
          <p className="text-sm text-muted-foreground">{missing === 1 ? "One deck is" : `${missing} decks are`} no longer shared.</p>
        )}
        <SeatPicker
          label="Decks at the table"
          seats={seats}
          picked={shown?.key ?? null}
          onPick={(key) => {
            setPicked(key);
            // The details open under the cards: on a phone that is below the screen's foot.
            requestAnimationFrame(() => details.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
          }}
        />
        <div ref={details} className="scroll-mb-4">
          {shown && (
            <SeatDetails seat={shown}>
              <div className="flex flex-wrap items-center gap-3 max-sm:w-full">
                {!isHost && (
                  <button type="button" onClick={() => void claim(shown)} className={cn(SEAL_BUTTON, "max-sm:w-full")}>
                    <Share2 aria-hidden className="mr-2 inline size-4 shrink-0" />
                    I&apos;m playing {commanderShortName(shown.commanders) || "this"}
                  </button>
                )}
                {isHost && (
                  <Link href={`${shown.deckPath}/assemble` as Route} className={buttonVariants({ size: "lg", variant: "outline" })}>
                    Assemble
                  </Link>
                )}
                <Link href={shown.deckPath as Route} className={buttonVariants({ size: "lg", variant: "outline" })}>
                  See the decklist
                </Link>
              </div>
              {!isHost && status}
            </SeatDetails>
          )}
        </div>
      </Sheet>
      {!isHost && (
        <Sheet padding="page" aria-labelledby="own-heading" className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="own-heading" className={SECTION_TITLE}>
            What could your cards build?
          </h2>
          <Link href={GAME_NIGHT_HREF} className={cn(SEAL_OUTLINE_BUTTON, "max-sm:w-full")}>
            Deal your own table
          </Link>
        </Sheet>
      )}
    </div>
  );
}
