import { useId } from "react";
import { CURVE_LINE, shownCardsOff, type DeckStatsReport } from "@mtg/core/journey";
import { Check, EyeOff, TriangleAlert } from "lucide-react";
import { Tip } from "@/components/ui/tip";
import { PHONE_HIT_AREA, REGION_TITLE, TIP_TEXT } from "@/lib/constants";
import { cn } from "cn";
import { FindButton, type Finder } from "./find-button";

/** A column's full height, in percent. */
const PERCENT = 100;
/** Room above the tallest column for its count. */
const COLUMN_HEADROOM = 1.2;

/** The last column holds that mana value and up. */
export const barLabel = (manaValue: number, last: boolean) => (last ? `${manaValue}+` : String(manaValue));

/**
 * The curve's standing in a few words, and which mana values are off behind them. It passes with a few cards out of place,
 * so an on-target curve can still name them.
 */
function curveStatus(curve: DeckStatsReport["curve"]): { words: string; detail: string | null } {
  const { state, bars, ok } = curve;
  if (state === "ignored") return { words: "Ignored", detail: null };
  const last = bars.length - 1;
  const off = bars.filter((b) => !b.ok).map((b) => barLabel(b.manaValue, b.manaValue === last));
  const places = shownCardsOff(curve);
  const at = off.length > 0 ? ` at mana value ${off.join(", ")}` : "";
  return {
    words: ok ? "On target" : `${places} out of place`,
    detail: off.length === 0 ? null : `${places} ${places === 1 ? "card" : "cards"} out of place, off${at}.`,
  };
}

/** Which column is which. Said to screen readers by the table, so both copies are for the eye. */
function Legend({ className }: { className: string }) {
  return (
    <span aria-hidden className={className}>
      <span className="inline-flex items-center gap-1.5">
        <span className="size-3 bg-foreground" />
        Your deck
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="size-3 border border-foreground/60" />
        Average
      </span>
    </span>
  );
}

/** The mana curve: solid columns for the deck, outlines for the average at each mana value. */
export function ReviewCurve({ curve, find }: { curve: DeckStatsReport["curve"]; find: Finder | null }) {
  const heading = useId();
  const { bars, state } = curve;
  const last = bars.length - 1;
  const scale = Math.max(1, ...bars.flatMap((b) => [b.value, b.target])) * COLUMN_HEADROOM;
  const height = (n: number) => `${Math.min(PERCENT, (n / scale) * PERCENT)}%`;
  const Icon = state === "ignored" ? EyeOff : state === "ok" ? Check : TriangleAlert;
  const tone = state === "off" ? "text-warning" : state === "ok" ? "text-success" : "text-muted-foreground";
  const { words, detail } = curveStatus(curve);
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-2 border-t border-seam pt-4 lg:pt-3">
      {/* One line at every width, which keeps the columns on screen. */}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 lg:gap-x-4">
        <h3 id={heading} className={REGION_TITLE}>
          Mana curve
        </h3>
        <p className="flex items-center gap-1.5 text-sm">
          <Icon aria-hidden className={cn("size-4 shrink-0", tone)} strokeWidth={2.75} />
          {detail ? (
            <Tip content={detail} className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm")}>
              {words}
            </Tip>
          ) : (
            words
          )}
        </p>
        {/* From lg up here, where the outlined columns are explained on first sight. */}
        <Legend className="hidden gap-x-3 text-sm lg:ml-auto lg:flex" />
      </div>
      <div aria-hidden className="flex h-36 items-end gap-1.5 border-b border-foreground/45 pt-5 lg:h-32 lg:gap-4">
        {bars.map((b) => (
          <div key={b.manaValue} className="relative h-full flex-1">
            <div
              className="absolute inset-x-0 bottom-0 rounded-t-sm border border-b-0 border-foreground/60"
              style={{ height: height(b.target) }}
            />
            <div className="absolute inset-x-1 bottom-0 bg-foreground" style={{ height: height(b.value) }} />
            <span
              className="absolute inset-x-0 text-center font-mono text-xs sm:text-sm"
              style={{ bottom: `calc(${height(Math.max(b.value, b.target))} + 0.125rem)` }}
            >
              {b.value}
            </span>
          </div>
        ))}
      </div>
      <div aria-hidden className="flex gap-1.5 text-center font-mono text-xs sm:text-sm">
        {bars.map((b, i) => (
          <span key={b.manaValue} className="flex-1">
            {barLabel(b.manaValue, i === last)}
          </span>
        ))}
      </div>
      <p aria-hidden className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground sm:text-sm">
        <Legend className="flex gap-x-3 lg:hidden" />
        <span className="ml-auto">Mana value</span>
      </p>
      {/* sr-only on a wrapper, not the table: a table's caption sits outside the box the clip hides, and some desktop
          browsers drew it over the page (owner, 2026-12-18). */}
      <div className="sr-only">
        <table>
          <caption>Cards at each mana value: your deck and the average</caption>
          <thead>
            <tr>
              <th scope="col">Mana value</th>
              <th scope="col">Your deck</th>
              <th scope="col">Average</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((b, i) => (
              <tr key={b.manaValue}>
                <th scope="row">{barLabel(b.manaValue, i === last)}</th>
                <td>{b.value}</td>
                <td>{Math.round(b.target)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {state === "off" && find && <FindButton find={find} lineKey={CURVE_LINE} label="Find a trade" className="self-start" />}
    </section>
  );
}
