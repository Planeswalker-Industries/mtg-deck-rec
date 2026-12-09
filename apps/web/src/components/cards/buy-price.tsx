"use client";

import type { PriceEstimate } from "@mtg/core/contract";
import { cn } from "cn";
import { Tip } from "@/components/ui/tip";
import { TIP_TEXT } from "@/lib/constants";
import { formatAsOf, formatUsd } from "@/lib/format";

/** A white dotted underline: this number is an estimate, and tapping it says from when. */
/**
 * One card's price as "$4.29": no "~", which reads as a minus in DM Mono (owner, 2026-11-18). A white dotted underline
 * marks it as an estimate, and a tap or click opens its as-of date. `interactive={false}` where the price sits inside
 * something pressable (a pocket that adds its card): plain text, no underline, the date said elsewhere. `lower` writes
 * "no price" for mid-sentence use.
 */
export function PriceTag({
  price,
  className,
  interactive = true,
  lower = false,
}: {
  price: PriceEstimate | null | undefined;
  className?: string;
  interactive?: boolean;
  lower?: boolean;
}) {
  if (!price) return <span className={cn("font-mono", className)}>{lower ? "no price" : "No price"}</span>;
  if (!interactive) return <span className={cn("font-mono", className)}>{formatUsd(price.usd)}</span>;
  return (
    <Tip content={`Estimated price, ${formatAsOf(price.asOf)}`} className={cn("font-mono", TIP_TEXT, className)}>
      {formatUsd(price.usd)}
      <span className="sr-only">, estimated price</span>
    </Tip>
  );
}

/**
 * The price of a card the round suggests buying, centred under its art (Swap): a step larger than the facts beside it
 * so it gets noticed, never larger than the card's name.
 */
export function BuyPrice({ price, className }: { price: PriceEstimate | null | undefined; className?: string }) {
  return (
    <p className={cn("text-center text-sm", className)}>
      <PriceTag price={price} className={price ? "text-foreground" : "text-muted-foreground"} />
    </p>
  );
}
