"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { motion, useInView, useReducedMotion } from "motion/react";
import type { CardId, CardSummary } from "@mtg/core/contract";
import { limitOver, type BracketLimitUse } from "@mtg/core/commander";
import {
  BRACKET_LINE,
  CURVE_LINE,
  KARSTEN_ARTICLE_URL,
  stateFlips,
  towardTarget,
  type DeckStatsReport,
  type StatLine,
} from "@mtg/core/journey";
import { ArrowRight, Check, ChevronDown, CircleHelp, TriangleAlert, X } from "lucide-react";
import { movedStats, StatsSummary } from "./stats-summary";
import { cn } from "cn";
import { DealtCard } from "@/components/cards/dealt-card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { PHONE_HIT_AREA, TEXT_LINK, TIP_TEXT, FOCUS_RING, SUBSECTION_TITLE } from "@/lib/constants";
import { LevelBadge, Mark } from "./level";
import { BudgetButton, type RoundBudget } from "./budget-row";
import { StatRings } from "./stat-ring";
import { TopDeckCredit } from "../topdeck-credit";
import { Tip } from "@/components/ui/tip";

/** The stripes on a previewed piece of a curve column: the card on screen would add it, or take it away. */
const STRIPES = "repeating-linear-gradient(135deg, currentColor 0 2px, transparent 2px 4px)";

/** A whole in percent: a curve column's full height, a chance of 1. */
const PERCENT = 100;
/** Room above the tallest bar or tick, so a tick at the curve's maximum stays inside the box. */
const COLUMN_HEADROOM = 1.15;
/** How long a curve column takes to grow in, and how far behind the one to its left it starts. */
const CURVE_GROW_S = 0.5;
const CURVE_STAGGER_S = 0.06;
/** How long a ring picked from the summary glows: the `stat-flash` animation's length in globals.css. */
const STAT_FLASH_MS = 1400;
/** Hard-to-cast cards shown before "Show all" (owner, 2026-11-02). */
const HARD_TO_CAST_SHOWN = 5;
/** Rendered width of a hard-to-cast thumbnail (w-10), for CardImage's sizes. */
const THUMB_SIZES = "40px";

const columnPct = (n: number, scale: number) => `${Math.max(0, Math.min(PERCENT, (n / scale) * PERCENT))}%`;

export interface StatAction {
  label: string;
  onSelect: () => void;
}

/** "6 short", "3 over": whole cards against the target as shown. */
export function offBy(value: number, target: number): string {
  const delta = value - Math.round(target);
  return delta < 0 ? `${-delta} short` : `${delta} over`;
}

function ActionLink({ action, className }: { action: StatAction; className?: string }) {
  return (
    <button type="button" className={cn(TEXT_LINK, PHONE_HIT_AREA, "cursor-pointer", className)} onClick={action.onSelect}>
      {action.label}
    </button>
  );
}

/** "4 of 6 on target": a section's stats that count, against how many count. */
function Tally({ lines }: { lines: readonly StatLine[] }) {
  const counted = lines.filter((l) => l.state !== "ignored");
  if (counted.length === 0) return null;
  const ok = counted.filter((l) => l.state === "ok").length;
  return (
    <span className="shrink-0 text-sm text-muted-foreground">
      {ok === counted.length ? (
        <span className="inline-flex items-center gap-1.5 text-success">
          <Check aria-hidden className="size-3.5" strokeWidth={2.75} />
          All on target
        </span>
      ) : (
        <>
          <span className="font-mono text-foreground">{ok}</span> of <span className="font-mono text-foreground">{counted.length}</span> on
          target
        </>
      )}
    </span>
  );
}

/**
 * A part of Deck stats (owner, 2026-12-16): its heading, how many of its stats are on target, and one plain line on what
 * it measures, ruled off from the part above. `stat` is the key a summary chip finds it by (the curve, the bracket).
 */
function Section({
  title,
  aside,
  blurb,
  tour,
  stat,
  children,
}: {
  title: string;
  aside?: ReactNode;
  blurb: ReactNode;
  tour?: string;
  stat?: string;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <section data-tour={tour} data-stat={stat} aria-labelledby={heading} className="flex flex-col gap-3 border-t border-seam pt-4">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h3 id={heading} className={cn(SUBSECTION_TITLE, "flex-1")}>
            {title}
          </h3>
          {aside}
        </div>
        <p className="text-sm text-muted-foreground">{blurb}</p>
      </div>
      {children}
    </section>
  );
}

/** A part the card on screen leaves alone fades back, as its rings do. */
const DIMMED = "opacity-35";
const FADES = "transition-opacity duration-200 motion-reduce:transition-none";

/** The last curve bar holds that mana value and up. */
const barLabel = (manaValue: number, last: boolean) => (last ? `${manaValue}+` : String(manaValue));

/**
 * Curve bars as small columns: the deck's count with the target as a tick, a fainter, narrower tick where the bar stood
 * when the round started, mana value under each. With a card on screen, a striped piece shows where each bar would go
 * (green toward its target, red away), and the curve's state when the card flips it.
 */
function CurveRows({
  report,
  action,
  after,
  flip,
  dimmed,
}: {
  report: DeckStatsReport;
  action: StatAction | null;
  after: DeckStatsReport | null;
  flip: Flip | undefined;
  dimmed: boolean;
}) {
  const bars = report.curve.bars;
  const lastIndex = bars.length - 1;
  const moved = bars.map((b, i) => (after?.curve.bars[i]?.value ?? b.value) - b.value);
  const scale = Math.max(1, ...bars.flatMap((b, i) => [b.value + Math.max(0, moved[i]!), b.target, b.start])) * COLUMN_HEADROOM;
  const off = bars.filter((b) => !b.ok).map((b) => barLabel(b.manaValue, b.manaValue === lastIndex));
  const ignored = report.curve.state === "ignored";
  // The line passes with a few cards out of place (T144), so an OK curve can still have a bar off: the tip says how many.
  // Rounded up: targets are fractional, and 9.3 out of place is over the line's limit of 9.
  const outOfPlace = Math.ceil(report.curve.cardsOff);
  const placed = `${outOfPlace} ${outOfPlace === 1 ? "card" : "cards"} out of place`;
  const offAt = off.length > 0 ? ` at ${off.join(", ")}` : "";
  const status = report.curve.ok
    ? off.length === 0
      ? "OK"
      : `OK · ${placed}, off${offAt}`
    : `${ignored ? "Ignored · off" : "Off"}${offAt} · ${placed}`;
  const reduceMotion = useReducedMotion() ?? false;
  const columns = useRef<HTMLDivElement>(null);
  const inView = useInView(columns, { once: true });
  return (
    <div className={cn("flex flex-col gap-2", FADES, dimmed && DIMMED)}>
      <div className={cn("flex items-center gap-2 text-sm", ignored && "text-muted-foreground")}>
        <Mark state={report.curve.state} />
        {/* One word, with which bars are off behind it: the whole list beside the label ran over it on a phone (owner,
            2026-12-14). */}
        <Tip content={status} aria-label={`Mana curve: ${status}`} className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm")}>
          {report.curve.ok ? "On target" : ignored ? "Ignored" : "Off target"}
        </Tip>
        {flip && <FlipTag to={flip} />}
        <span className="flex-1" />
        {action && <ActionLink action={action} className="text-sm" />}
      </div>
      <div ref={columns} aria-hidden className="flex h-24 items-end gap-1.5 border-b border-seam pt-4">
        {bars.map((b, i) => (
          <div key={b.manaValue} className="relative flex h-full flex-1 items-end">
            {/* Each column grows in as the curve comes into view, left to right (owner, 2026-11-23: a nice-to-have). */}
            <motion.div
              className={cn("w-full rounded-t-sm", b.ok || ignored ? "bg-foreground/45" : "bg-warning/80")}
              initial={reduceMotion ? false : { height: 0 }}
              animate={{ height: inView || reduceMotion ? columnPct(b.value, scale) : 0 }}
              transition={{ duration: reduceMotion ? 0 : CURVE_GROW_S, delay: reduceMotion ? 0 : i * CURVE_STAGGER_S, ease: "easeOut" }}
            />
            {moved[i] !== 0 && (
              <div
                className={cn("absolute inset-x-0", towardTarget(b.value, b.target, moved[i]!) ? "text-success" : "text-destructive")}
                style={{
                  bottom: columnPct(Math.min(b.value, b.value + moved[i]!), scale),
                  height: columnPct(Math.abs(moved[i]!), scale),
                  backgroundImage: STRIPES,
                }}
              />
            )}
            <div className="absolute -inset-x-0.5 h-0.5 bg-foreground" style={{ bottom: columnPct(b.target, scale) }} />
            {b.start !== b.value && (
              <div className="absolute inset-x-1 h-0.5 bg-muted-foreground/60" style={{ bottom: columnPct(b.start, scale) }} />
            )}
            {/* The count over its bar, clear of the target tick. */}
            <span
              className="absolute inset-x-0 text-center font-mono text-xs leading-none text-muted-foreground"
              style={{ bottom: `calc(${columnPct(Math.max(b.value + Math.max(0, moved[i]!), b.target), scale)} + 0.25rem)` }}
            >
              {b.value}
            </span>
          </div>
        ))}
      </div>
      <div aria-hidden className="flex gap-1.5 text-center font-mono text-xs">
        {bars.map((b, i) => (
          <span key={b.manaValue} className="flex-1">
            {barLabel(b.manaValue, i === lastIndex)}
          </span>
        ))}
      </div>
      <p aria-hidden className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-3 bg-foreground" />
          Target
        </span>
        {bars.some((b) => b.start !== b.value) && (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 bg-muted-foreground/60" />
            At the start
          </span>
        )}
        <span className="ml-auto">Mana value</span>
      </p>
      {/* sr-only on a wrapper, not the table: a table's caption sits outside the box the clip hides, and some desktop
          browsers drew it over the curve's status row, fixed to the rail (owner, 2026-12-18). */}
      <div className="sr-only">
        <table>
          <caption>Mana curve against the target</caption>
          <tbody>
            {bars.map((b, i) => (
              <tr key={b.manaValue}>
                <th scope="row">Mana value {barLabel(b.manaValue, i === lastIndex)}</th>
                <td>
                  {b.value} of {Math.round(b.target)}
                  {b.start !== b.value && ` (was ${b.start})`}
                  {moved[i] !== 0 && `, ${b.value + moved[i]!} with this card`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const pct = (chance: number) => `${Math.round(chance * PERCENT)}%`;

/** The Lands line's key: its tip carries the odds of hitting land drops. */
const LANDS_LINE = "lands";

/** "Odds: 3 lands by turn 3 93% · 4 by turn 4 80% · …", for the Lands ring's tip; undefined without odds. */
const landOdds = (byTurn: DeckStatsReport["mana"]["byTurn"]) =>
  byTurn.length === 0
    ? undefined
    : `Odds: ${byTurn.map((b, i) => `${b.turn}${i === 0 ? " lands" : ""} by turn ${b.turn} ${pct(b.chance)}`).join(" · ")}.`;

/** What the colour estimate rests on, behind a (?) so the group stays short. */
function ColoursHelp() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className={PHONE_HIT_AREA} aria-label="About the colour estimate">
          <CircleHelp aria-hidden />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Colour estimate</DialogTitle>
          <DialogDescription>
            Sources needed come from Frank Karsten&apos;s 2022 tables for 99-card decks. Odds assume you keep a 7-card hand with 2 to 5
            lands and draw on turn one. Mana rocks, dorks and ramp count partly, as he counts them.
          </DialogDescription>
        </DialogHeader>
        <a href={KARSTEN_ARTICLE_URL} target="_blank" rel="noreferrer" className={cn(TEXT_LINK, PHONE_HIT_AREA, "self-start text-sm")}>
          Karsten&apos;s article
        </a>
      </DialogContent>
    </Dialog>
  );
}

/** The state a line would end in with the card on screen answered, when that differs from now. */
type Flip = "ok" | "off";

/**
 * "→ OK" or "→ Off": the state a line would end in with the card on screen answered, when the card flips it. These are
 * the lines that move the score beside the level badge.
 */
function FlipTag({ to }: { to: Flip }) {
  const Icon = to === "ok" ? Check : X;
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-semibold">
      <ArrowRight aria-hidden className="size-3 text-muted-foreground" />
      <span className="sr-only">With this card: </span>
      <span className={cn("inline-flex items-center gap-0.5", to === "ok" ? "text-success" : "text-destructive")}>
        <Icon aria-hidden className="size-3" strokeWidth={2.75} />
        {to === "ok" ? "OK" : "Off"}
      </span>
    </span>
  );
}

/**
 * The cards least likely to be cast on curve, worst first, each with its image. Folded by default behind its count, so
 * the Colours group stays short (owner, 2026-11-23).
 */
function HardToCast({ report, cards }: { report: DeckStatsReport; cards: ReadonlyMap<CardId, CardSummary> }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const panelId = useId();
  // Every card shown shows its image: one the panel can't find is left out.
  const listed = report.mana.hardToCast.filter((h) => cards.has(h.cardId));
  if (listed.length === 0) return null;
  const shown = all ? listed : listed.slice(0, HARD_TO_CAST_SHOWN);
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((o) => !o)}
        className={`${FOCUS_RING} flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md text-left text-sm text-primary`}
      >
        Hard to cast ({listed.length}){/* At the right edge, as Budget's. */}
        <ChevronDown aria-hidden className={cn("ml-auto size-4 shrink-0 transition-transform", !open && "-rotate-90")} />
      </button>
      {open && <HardToCastList id={panelId} listed={listed} shown={shown} cards={cards} all={all} onAll={() => setAll(true)} />}
    </div>
  );
}

function HardToCastList({
  id,
  listed,
  shown,
  cards,
  all,
  onAll,
}: {
  id: string;
  listed: DeckStatsReport["mana"]["hardToCast"];
  shown: DeckStatsReport["mana"]["hardToCast"];
  cards: ReadonlyMap<CardId, CardSummary>;
  all: boolean;
  onAll: () => void;
}) {
  return (
    <div id={id} className="flex flex-col gap-2">
      <ul aria-label="Hard to cast on curve" className="flex flex-col gap-2">
        {shown.map((h) => {
          const card = cards.get(h.cardId)!;
          return (
            <li key={h.cardId} className="flex items-center gap-2 text-sm">
              <DealtCard card={card} variant="small" alt="" sizes={THUMB_SIZES} frameClassName="w-10 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {card.name}
                {h.commander && <span className="text-xs text-muted-foreground"> · Commander</span>}
              </span>
              <span className="shrink-0 font-mono text-xs">
                {pct(h.chance)} · turn {h.turn}
              </span>
            </li>
          );
        })}
      </ul>
      {listed.length > HARD_TO_CAST_SHOWN && !all && (
        <Button type="button" variant="ghost" className={cn(PHONE_HIT_AREA, "self-start text-xs")} onClick={onAll}>
          Show all ({listed.length})
        </Button>
      )}
    </div>
  );
}

/** "Permanent Fast Mana 1 of 0": each bracket limit the deck uses, against the bracket chosen (T141). */
function BracketLimitRows({ uses }: { uses: readonly BracketLimitUse[] }) {
  return (
    <ul aria-label="Bracket limits" className="flex flex-col divide-y divide-seam border-y border-seam text-sm">
      {uses.map((use) => {
        const over = limitOver(use);
        return (
          <li key={use.key} className="flex min-h-9 items-center gap-2">
            <Mark state={over ? "off" : "ok"} />
            <span className="flex-1">{use.label}</span>
            <span className={cn("font-mono", over && "text-destructive")}>
              {use.count}
              {use.limit !== null && <span className="text-muted-foreground"> of {use.limit}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function DeckStatsPanel({
  report,
  cards,
  actionFor,
  curveAction,
  bracketAction,
  combosAction,
  after = null,
  money = null,
}: {
  /** The round's money and the budget's fields (T091): the Budget gear in the summary's corner. */
  money?: RoundBudget | null;
  report: DeckStatsReport;
  /** Names for combo pieces. */
  cards: ReadonlyMap<CardId, CardSummary>;
  /** What an off stat offers: "Fix", opening Fix at that stat. */
  actionFor?: (stat: StatLine) => StatAction | null;
  curveAction?: StatAction | null;
  bracketAction?: StatAction | null;
  /** "Find combos": opens the Combos step, in the deck tool when the deck has any. */
  combosAction?: StatAction | null;
  /**
   * The deck graded with the card on screen answered (`reportWithMoves`), when one is on screen: the stats it would flip
   * and the curve it would leave. Only its values and states are read.
   */
  after?: DeckStatsReport | null;
}) {
  const flips = after ? stateFlips(report, after) : null;
  const under = report.bracket.state === "under";
  const bracketFlip = flips?.get(BRACKET_LINE);
  const mana = report.stats.filter((s) => s.group === "mana");
  const roles = report.stats.filter((s) => s.group === "roles");
  const types = report.stats.filter((s) => s.group === "types");
  const colours = report.stats.filter((s) => s.group === "colours");
  // Each ring moves to its stat in the deck as the card on screen would leave it.
  const afterByKey = after ? new Map(after.stats.map((s) => [s.key, s])) : null;
  const afterFor = (line: StatLine) => afterByKey?.get(line.key);
  const actionNode = (line: StatLine) => {
    const action = actionFor?.(line);
    return action ? <ActionLink action={action} /> : null;
  };
  // The spotlight: with a card on screen, what it leaves alone fades back. The curve counts as moved when any bar moves.
  const moved = after ? movedStats(report, after) : null;
  const spotlight = moved ? new Set(moved.map((c) => c.key)) : null;
  if (spotlight && after && report.curve.bars.some((b, i) => after.curve.bars[i]?.value !== b.value)) spotlight.add(CURVE_LINE);
  const bracketMoved =
    after !== null && (bracketFlip !== undefined || after.bracket.limits.some((l, i) => l.count !== report.bracket.limits[i]?.count));
  const fadeBracket = spotlight !== null && !bracketMoved;

  // A summary chip scrolls to its ring, which glows once.
  const root = useRef<HTMLDivElement>(null);
  const reduceMotion = useReducedMotion() ?? false;
  const [flashKey, setFlashKey] = useState<string | null>(null);
  useEffect(() => {
    if (flashKey === null) return;
    const timer = setTimeout(() => setFlashKey(null), STAT_FLASH_MS);
    return () => clearTimeout(timer);
  }, [flashKey]);
  const pick = (key: string) => {
    const target = root.current?.querySelector(`[data-stat="${CSS.escape(key)}"]`);
    target?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    setFlashKey(null);
    // A fresh frame, so picking the same ring twice glows twice.
    requestAnimationFrame(() => setFlashKey(key));
  };
  const flashes = (key: string) => flashKey === key && "animate-stat-flash rounded-lg";
  const rings = { afterFor, actionFor: actionNode, spotlight, flashKey };

  return (
    <div ref={root} className="flex flex-col gap-4">
      <StatsSummary report={report} after={after} corner={money ? <BudgetButton money={money} /> : undefined} onPick={pick} />
      {/* The tournament group's targets come from TopDeck.gg's decks (T143): credited beside them. */}
      {report.tournamentTargets && <TopDeckCredit />}
      <Section
        title="Mana and roles"
        tour="deck-stats.rings"
        aside={<Tally lines={[...mana, ...roles]} />}
        blurb={<>The lands and the jobs every deck needs, against {report.label}.</>}
      >
        <StatRings
          label="Mana and roles"
          lines={[...mana, ...roles]}
          size="lg"
          {...rings}
          tipExtraFor={(line) => (line.key === LANDS_LINE ? landOdds(report.mana.byTurn) : undefined)}
        />
      </Section>
      {(colours.length > 0 || report.mana.hardToCast.length > 0) && (
        <Section
          title="Colours"
          aside={
            <span className="flex items-center gap-1">
              <Tally lines={colours} />
              <ColoursHelp />
            </span>
          }
          blurb="Sources of each colour, to cast your spells on curve. An estimate."
        >
          <StatRings label="Colour sources" lines={colours} size="mana" {...rings} />
          <HardToCast report={report} cards={cards} />
        </Section>
      )}
      <Section title="Mana curve" stat={CURVE_LINE} blurb="Cards at each mana value, against the usual spread.">
        <div className={cn(flashes(CURVE_LINE))}>
          <CurveRows
            report={report}
            action={curveAction ?? null}
            after={after}
            flip={flips?.get(CURVE_LINE)}
            dimmed={spotlight !== null && !spotlight.has(CURVE_LINE)}
          />
        </div>
      </Section>
      {types.length > 0 && (
        <Section title="Card types" aside={<Tally lines={types} />} blurb="The mix of creatures, spells and permanents.">
          <StatRings label="Types" lines={types} size="sm" {...rings} />
        </Section>
      )}
      <Section
        title="Bracket"
        stat={BRACKET_LINE}
        aside={<span className="text-xs text-muted-foreground">Estimated</span>}
        blurb="Where the deck stands against the bracket you picked."
      >
        <div className={cn("flex flex-col gap-3", FADES, fadeBracket && DIMMED, flashes(BRACKET_LINE))}>
          <div className="flex items-center gap-2">
            {under ? (
              <TriangleAlert role="img" aria-label="Warning" className="size-5 shrink-0 text-warning" />
            ) : report.bracket.ok ? (
              <Check role="img" aria-label="OK" className="size-5 shrink-0 text-success" strokeWidth={2.75} />
            ) : (
              <X role="img" aria-label="Off" className="size-5 shrink-0 text-destructive" strokeWidth={2.75} />
            )}
            <span className="flex-1 text-base font-semibold">
              {/* Never "plays like N" (owner, 2026-12-14): the row says where the deck stands against the bracket asked. */}
              {under ? "Under" : report.bracket.ok ? "Fits" : "Over"} bracket {report.bracket.chosen}
            </span>
            {bracketFlip && <FlipTag to={bracketFlip} />}
          </div>
          {report.bracket.limits.length > 0 && <BracketLimitRows uses={report.bracket.limits} />}
          {/* "Under" is the power reading, from TopDeck.gg's tournament decks. */}
          {under && !report.tournamentTargets && <TopDeckCredit />}
          {!report.bracket.ok && bracketAction && <ActionLink action={bracketAction} className="self-start text-sm" />}
          {report.bracket.combos.length > 0 && (
            <ul aria-label="Combos" className="flex flex-col divide-y divide-seam text-sm">
              {report.bracket.combos.map((combo) => (
                <li key={combo.id} className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
                  <span className="font-semibold">{combo.results[0] ?? "Combo"}</span>
                  <span className="text-xs text-muted-foreground">
                    {combo.pieceIds.map((id) => cards.get(id)?.name ?? "Unknown card").join(" + ")}
                    {combo.alsoNeeded.length > 0 ? ` + ${combo.alsoNeeded.join(", ")}` : ""}
                  </span>
                  <a href={combo.url} target="_blank" rel="noreferrer" className={cn(TEXT_LINK, PHONE_HIT_AREA, "self-start text-xs")}>
                    Commander Spellbook
                  </a>
                </li>
              ))}
            </ul>
          )}
          {combosAction && <ActionLink action={combosAction} className="self-start text-sm" />}
        </div>
      </Section>
    </div>
  );
}

export { LevelBadge };
