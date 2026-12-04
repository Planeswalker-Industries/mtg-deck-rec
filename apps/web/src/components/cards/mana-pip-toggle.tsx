import type { ReactNode } from "react";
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
