"use client";

import { useState } from "react";
import Image from "next/image";
import { cn } from "cn";
import { CARD_SHAPE } from "@/lib/constants";

/**
 * The card back art in public/, at its own pixel size: Scryfall's `normal` size (488×680), enough for a back up to
 * 244 px wide at 2x. Its corners are transparent. Next resizes it per `sizes`, so one source covers every use.
 */
const CARD_BACK = { src: "/card_back.webp", width: 488, height: 680 } as const;

/**
 * A card seen from the back, at card proportions and rounded like one. Until its art is in, or when it never comes, it is
 * a plain back in the art's colours (`card-back-plain`).
 */
export function CardBack({
  sizes = "112px",
  /** For backs that show the moment they mount, like the shuffling deck: lazy ones start as empty card outlines. */
  eager = false,
  className,
}: {
  sizes?: string;
  eager?: boolean;
  className?: string;
}) {
  // A failed image would show the browser's broken-picture mark over the plain back.
  const [failed, setFailed] = useState(false);
  const look = cn(`${CARD_SHAPE} card-back-plain w-full object-cover shadow-card-edge`, className);
  if (failed) return <div aria-hidden className={look} />;
  return (
    <Image
      src={CARD_BACK.src}
      alt=""
      aria-hidden
      width={CARD_BACK.width}
      height={CARD_BACK.height}
      sizes={sizes}
      loading={eager ? "eager" : "lazy"}
      fetchPriority={eager ? "high" : "auto"}
      onError={() => setFailed(true)}
      className={look}
    />
  );
}
