"use client";

import { useState, type CSSProperties } from "react";
import { cn } from "cn";
import { CARD_SHAPE } from "@/lib/constants";

/**
 * The card back art in public/, at its own pixel size: Scryfall's `normal` size (488×680), enough for a back up to
 * 244 px wide at 2x. Its corners are transparent. Browsers keep it for a year without asking again (`next.config.ts`).
 */
const CARD_BACK = { src: "/card_back.webp", width: 488, height: 680 } as const;

/**
 * A card seen from the back, at card proportions and rounded like one. Until its art is in, or when it never comes, it is
 * a plain back in the art's colours (`card-back-plain`).
 */
export function CardBack({ className, style }: { className?: string; style?: CSSProperties }) {
  // A failed image would show the browser's broken-picture mark over the plain back.
  const [failed, setFailed] = useState(false);
  const look = cn(`${CARD_SHAPE} card-back-plain w-full object-cover shadow-card-edge`, className);
  if (failed) return <div aria-hidden className={look} style={style} />;
  return (
    // One address for every screen, so the art is fetched once. next/image would give each width its own, and each
    // release another (it adds the deployment's id even to an `unoptimized` picture).
    // eslint-disable-next-line @next/next/no-img-element
    <img
      // An image from the server's HTML may have failed before React was there to hear of it.
      ref={(img) => {
        if (img?.complete && img.naturalWidth === 0) setFailed(true);
      }}
      src={CARD_BACK.src}
      alt=""
      aria-hidden
      width={CARD_BACK.width}
      height={CARD_BACK.height}
      fetchPriority="high"
      onError={() => setFailed(true)}
      className={look}
      style={style}
    />
  );
}
