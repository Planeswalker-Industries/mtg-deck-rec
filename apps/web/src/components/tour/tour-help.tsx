"use client";

import { useEffect } from "react";
import { CircleHelp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PHONE_HIT_AREA } from "@/lib/constants";
import type { TourId } from "@/lib/tours";
import { useTour } from "./tour-provider";

/**
 * A page's tutorial, on request: a small (?) that runs it, seen before or not. For the screens a new visitor passes on
 * the way to a first deck, where nothing opens by itself; everywhere else a page starts its own with `PageTour`.
 */
export function TourHelp({ id, className }: { id: TourId; className?: string }) {
  const { open, release } = useTour();
  useEffect(() => () => release(id), [id, release]);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={className ? `${PHONE_HIT_AREA} ${className}` : PHONE_HIT_AREA}
      aria-label="Show the tutorial"
      title="Show the tutorial"
      onClick={() => open(id)}
    >
      <CircleHelp aria-hidden />
    </Button>
  );
}
