import { ringRange, type StatLine } from "@mtg/core/journey";
import { ArrowDown, ArrowUp, EyeOff } from "lucide-react";
import { cn } from "cn";
import { Tip } from "@/components/ui/tip";
import { PHONE_HIT_AREA, TIP_TEXT } from "@/lib/constants";
import { offCost } from "./line-meta";

/** The axis runs this far past the larger of the range's top and the count, so neither sits on the end. */
const AXIS_HEADROOM = 1.15;
/** A position along the axis as a share of the whole. */
const PERCENT = 100;

/**
 * Where a line stands, in words: in its range, below it, above it, or set aside. The verdict is the line's own `state`
 * (a colour row is judged on its exact sources), never a comparison of the shown numbers; only the side of an off line
 * is read from them, as `reviewIssues` reads it.
 */
export type LineStatus = "in" | "below" | "above" | "ignored";

export function lineStatus(line: Pick<StatLine, "state" | "group" | "value" | "target">): LineStatus {
  if (line.state === "ignored") return "ignored";
  if (line.state === "ok") return "in";
  return line.group !== "colours" && line.value > line.target ? "above" : "below";
}

/** "Target range 8–12", or a minimum line's "need 19". */
export function rangeLabel(target: number, minimum = false): string {
  const { low, high } = ringRange(target, minimum);
  return high === null ? `need ${low}` : `Target range ${low}–${high}`;
}

/**
 * "6 in your deck · Target range 10–13", a colour row's "17 sources · need 20": the count beside what it should be.
 * `range` off where "3 short" stands beside a minimum, which says it already.
 */
export function LineTally({ line, range = true }: { line: Pick<StatLine, "value" | "target" | "group">; range?: boolean }) {
  const minimum = line.group === "colours";
  return (
    <>
      <span className="font-mono">{line.value}</span> {minimum ? "sources" : "in your deck"}
      {range && ` · ${rangeLabel(line.target, minimum)}`}
    </>
  );
}

/** The words for a line that is out of its range. */
export const statusWords = (status: "below" | "above", minimum: boolean): string =>
  status === "above" ? "Above the target range" : minimum ? "Below what the deck needs" : "Below the target range";

/**
 * "4 short", "3 over": whole cards from the edge of the range the line passes in, on Review and in Deck stats alike. An off
 * line is never "0 short": a colour line shows its sources rounded down but is judged on the exact count, so it can be
 * just under a target it seems to meet.
 */
export function offWords(value: number, target: number, over: boolean, minimum = false): string {
  const { low, high } = ringRange(target, minimum);
  return over ? `${Math.max(1, value - (high ?? low))} over` : `${Math.max(1, low - value)} short`;
}

/**
 * How far out of its range a line is, in the status's colour, with what that can cost behind it (`offCost`). `icon` off
 * where the row already has the arrow. Nothing for a line in range or ignored.
 */
export function OffNote({ line, icon = true }: { line: StatLine; icon?: boolean }) {
  const status = lineStatus(line);
  if (status !== "below" && status !== "above") return null;
  const above = status === "above";
  const cost = offCost(line.key, above);
  const words = offWords(line.value, line.target, above, line.group === "colours");
  const Icon = above ? ArrowUp : ArrowDown;
  return (
    <span className={cn("inline-flex items-baseline gap-1 text-sm font-normal", above ? "text-warning" : "text-destructive")}>
      {icon && <Icon aria-hidden className="size-3.5 shrink-0 self-center" />}
      {cost ? (
        <Tip content={cost} className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm")}>
          {words}
        </Tip>
      ) : (
        words
      )}
    </span>
  );
}

/** A line's status beside its name: an icon and words when it is off or set aside, and only spoken when it is in range. */
export function StatusNote({ line }: { line: Pick<StatLine, "state" | "group" | "value" | "target"> }) {
  const status = lineStatus(line);
  if (status === "in") return <span className="sr-only">In range</span>;
  if (status === "ignored") {
    return (
      <span className="flex items-center gap-1 text-xs text-muted-foreground sm:text-sm">
        <EyeOff aria-hidden className="size-3.5 shrink-0" />
        Ignored
      </span>
    );
  }
  const Icon = status === "above" ? ArrowUp : ArrowDown;
  return (
    <span className={cn("flex items-baseline gap-1 text-xs sm:text-sm", status === "above" ? "text-warning" : "text-destructive")}>
      <Icon aria-hidden className="size-3.5 shrink-0 self-center" />
      {offWords(line.value, line.target, status === "above", line.group === "colours")}
    </span>
  );
}

/**
 * The marker: in range a brass diamond in a dark edge, which carries its contrast against the track and the band; off or
 * ignored, the status's own colour in a paper rim.
 */
const DIAMOND: Record<LineStatus, string> = {
  in: "size-4 border-2 border-foreground bg-brass-light",
  below: "size-3.5 border border-(--paper-raised) bg-destructive",
  above: "size-3.5 border border-(--paper-raised) bg-warning",
  ignored: "size-3.5 border border-(--paper-raised) bg-muted-foreground",
};

/**
 * A count against its target on an axis from 0: the shaded, edged part is exactly the pass band (`ringRange`), the tick
 * is the target and the diamond the deck. A minimum line (colour sources) has a mark at its minimum and no band. The
 * drawing is for the eye; the words under it and the count beside it say the same. A minimum that is short has no
 * words under it: every row that draws one says "6 short" beside its name already (owner, 2026-12-26).
 */
export function RangeBar({
  value,
  target,
  status,
  minimum = false,
  caption = true,
}: Pick<StatLine, "value" | "target"> & {
  status: LineStatus;
  minimum?: boolean;
  /** Off where the words beside the bar already give the range (Review's "To review"). */
  caption?: boolean;
}) {
  const { low, high } = ringRange(target, minimum);
  const axisMax = Math.max(1, Math.ceil(Math.max(high ?? low, value, target) * AXIS_HEADROOM));
  const at = (n: number) => Math.min(PERCENT, Math.max(0, (n / axisMax) * PERCENT));
  /** Where the words sit: under the middle of the band, or under a minimum's mark. */
  const labelAt = high === null ? at(low) : (at(low) + at(high)) / 2;
  return (
    <span className="flex flex-col gap-0.5">
      {/* The padding is half the turned diamond, so it is whole at either end of the axis. */}
      <span aria-hidden className="block px-2 py-1">
        {/* The track is a hollow of ink rather than a tan fill, which reads as one of the paper's stains. The band is the
            green of a check that passes, laid in it; its edge carries the contrast. */}
        <span className="well relative block h-3 rounded-full">
          {high !== null && (
            <span
              className="absolute inset-y-0 rounded-xs border border-success bg-success/45"
              style={{ left: `${at(low)}%`, width: `${at(high) - at(low)}%` }}
            />
          )}
          <span
            className="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 bg-foreground/70"
            style={{ left: `${at(high === null ? low : target)}%` }}
          />
          {/* The deck's marker stands proud of the track. */}
          <span
            className={cn("absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rotate-45 shadow-card-edge", DIAMOND[status])}
            style={{ left: `${at(value)}%` }}
          />
        </span>
      </span>
      {/* Shifted by the same share of its own width as of the track's, so it sits under what it names and never runs
          past either end, however narrow the band. */}
      {caption && !(minimum && status === "below") && (
        <span className="block px-2">
          <span
            className="relative block w-max max-w-full text-xs text-muted-foreground sm:text-sm lg:text-xs"
            style={{ left: `${labelAt}%`, translate: `-${labelAt}%` }}
          >
            {rangeLabel(target, minimum)}
          </span>
        </span>
      )}
    </span>
  );
}
