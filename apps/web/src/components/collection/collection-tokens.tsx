"use client";

import { Trash2 } from "lucide-react";
import { cn } from "cn";
import type { CardId, CardSummary, CollectionTokenEntry, OracleId, TokenPrinting } from "@mtg/core/contract";
import { ZoomableCard } from "@/components/cards/card-zoom";
import { CollapsibleGroup } from "@/components/cards/collapsible-group";
import { DealtCard } from "@/components/cards/dealt-card";
import { FoilCard } from "@/components/cards/foil-card";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { displayName } from "@/lib/cards";
import { EDIT_GRID, EDIT_GRID_SIZES, STEP_BUTTON } from "./collection-edit";
import { FinishLabel } from "./finish-label";
import type { TokenEditor } from "./use-token-editor";

const LABEL = "Tokens and emblems";

/**
 * A token as the card components draw one: its own printing's images under its name. It has no card id, page, price or
 * colours, so this never leaves the page: nothing may look it up, count it or send it.
 */
const drawable = ({ name, typeLine, images }: TokenPrinting): CardSummary => ({
  id: 0 as CardId,
  oracleId: "" as OracleId,
  name,
  slug: "",
  manaValue: 0,
  manaCost: "",
  typeLine,
  colorIdentity: "",
  images,
  gameChanger: false,
  keywords: [],
  price: null,
});

const printingOf = ({ setCode, collectorNumber }: TokenPrinting) => `${setCode} #${collectorNumber}`;

/** The finish a tile shows: that of most of its copies. */
const shownFinish = (entry: CollectionTokenEntry) => entry.copies[0]?.finish;

function Caption({ entry }: { entry: CollectionTokenEntry }) {
  return (
    <span className="flex flex-wrap gap-x-2 text-muted-foreground">
      {entry.quantity > 1 && <span className="font-mono">×{entry.quantity}</span>}
      <span className="font-mono">{printingOf(entry.token)}</span>
      <FinishLabel shown={shownFinish(entry)} owned={entry.copies} />
    </span>
  );
}

/**
 * The collection page's last group: a tile per token printing owned, with that printing's own art, as images in either
 * view. Enlarged, a two-faced token turns over as a card does. Tokens have no page, price or owned mark.
 */
export function CollectionTokens({
  tokens,
  open,
  onToggle,
  pending,
  immediateCount,
  editor,
}: {
  tokens: CollectionTokenEntry[];
  open: boolean;
  onToggle: () => void;
  pending: boolean;
  /** Tiles that mount at once (`PocketGrid`). */
  immediateCount: number;
  /** While editing: each tile gets a way to take it out. */
  editor?: TokenEditor | undefined;
}) {
  return (
    <CollapsibleGroup
      id="collection-tokens"
      label={LABEL}
      count={tokens.length.toLocaleString("en-US")}
      open={open}
      onToggle={onToggle}
      pending={pending}
    >
      <p className="mb-3 text-sm text-muted-foreground">Not counted in the totals or used in decks.</p>
      {editor ? (
        <EditableTokens tokens={tokens} editor={editor} />
      ) : (
        <PocketGrid
          zoomable
          label={LABEL}
          immediateCount={immediateCount}
          items={tokens.map((entry) => ({
            id: entry.token.id,
            card: drawable(entry.token),
            finish: shownFinish(entry),
            caption: <Caption entry={entry} />,
          }))}
        />
      )}
    </CollapsibleGroup>
  );
}

/** The tokens while editing, laid out as `EditableCards`: a printing goes whole, with no count to change. */
function EditableTokens({ tokens, editor }: { tokens: CollectionTokenEntry[]; editor: TokenEditor }) {
  return (
    <ul aria-label={LABEL} className={EDIT_GRID}>
      {tokens.map((entry) => {
        const card = drawable(entry.token);
        const removed = editor.removed.has(entry.token.id);
        return (
          // A token taken out stays here, faded, until editing is done, so the grid never shifts under the finger.
          <li key={entry.token.id} className={cn("flex min-w-0 flex-col gap-1", removed && "opacity-50")}>
            <ZoomableCard card={card} finish={shownFinish(entry)}>
              <FoilCard finish={shownFinish(entry)}>
                <DealtCard card={card} variant="normal" alt="" sizes={EDIT_GRID_SIZES} />
              </FoilCard>
            </ZoomableCard>
            <span className="line-clamp-2 text-sm leading-tight font-semibold">
              {removed && <span className="sr-only">Removed: </span>}
              {displayName(card)}
            </span>
            <span className="text-xs leading-snug">
              <Caption entry={entry} />
            </span>
            {!removed && (
              <button
                type="button"
                aria-label={`Remove ${displayName(card)}, ${printingOf(entry.token)}`}
                className={cn(STEP_BUTTON, "mt-auto self-center text-destructive hover:bg-destructive/10")}
                onClick={() => editor.remove(entry)}
              >
                <Trash2 aria-hidden className="size-4" />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
