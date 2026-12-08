import { useId, type ReactNode } from "react";
import Image from "next/image";
import { cn } from "cn";
import { MANA_SYMBOL_URL, PIP_LG_PX } from "@/components/deck/color-identity";
import { PHONE_HIT_AREA, PILL_OFF, PILL_ON } from "@/lib/constants";

/**
 * A mana pip that toggles a filter, in a round pill: an espresso rim at rest, a thick espresso edge when on. Every pip
 * toggle on the site is this one, so /decks, Assemble and the collection read alike. `children` is the pip, usually a
 * `ManaSymbol`; it may also hold a small mark positioned against it (the top mana value's "+").
 */
export function ManaPipToggle({
  label,
  on,
  onToggle,
  children,
  className,
}: {
  label: string;
  on: boolean;
  onToggle: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={onToggle}
      className={cn(
        PHONE_HIT_AREA,
        "rounded-full border p-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
        on ? PILL_ON : PILL_OFF,
        className,
      )}
    >
      <span className="relative flex size-6 items-center justify-center">{children}</span>
    </button>
  );
}

/** A Scryfall mana symbol sized for a `ManaPipToggle`; decorative, as the toggle carries the name. */
export function ManaSymbol({ symbol }: { symbol: string }) {
  return <Image src={MANA_SYMBOL_URL(symbol)} alt="" width={PIP_LG_PX} height={PIP_LG_PX} unoptimized className="size-6" />;
}

/** The gold multicolour pip: a gold disc with a sheen across it, ringed in black, as the colour pie's own "M" symbol. */
const GOLD_EDGE = "#cca651";
const GOLD_SHEEN = "#e2d7c3";
/** The ring's middle radius and width, on a disc of radius 256. */
const GOLD_RING_R = 167.75;
const GOLD_RING_W = 55.5;
const GOLD_DISC_R = 256;

/** The multicolour pip at `px` (24 by default, a `ManaSymbol`'s size); decorative, as its button carries the name. */
export function MulticolorSymbol({ px = PIP_LG_PX, className }: { px?: number; className?: string }) {
  const sheen = useId();
  return (
    <svg aria-hidden viewBox="0 0 512 512" width={px} height={px} className={cn("shrink-0", className)}>
      <defs>
        <linearGradient id={sheen} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor={GOLD_EDGE} />
          <stop offset="0.5" stopColor={GOLD_SHEEN} />
          <stop offset="1" stopColor={GOLD_EDGE} />
        </linearGradient>
      </defs>
      <circle cx={GOLD_DISC_R} cy={GOLD_DISC_R} r={GOLD_DISC_R} fill={`url(#${sheen})`} />
      <circle cx={GOLD_DISC_R} cy={GOLD_DISC_R} r={GOLD_RING_R} fill="none" stroke="var(--ink)" strokeWidth={GOLD_RING_W} />
    </svg>
  );
}
