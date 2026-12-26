"use client";

import { useEffect } from "react";
import { hasHadDeck } from "@/lib/home-returning";
import type { TourId } from "@/lib/tours";
import { useTour } from "./tour-provider";

/**
 * Starts a page's tour once the page has hydrated (or queues it behind one already running), and lets it go when the
 * page does. Renders nothing; the steps find their elements by `data-tour`. `afterFirstDeck`, for a page a new visitor
 * starts on: nothing opens by itself until this browser has had a deck.
 */
export function PageTour({ id, afterFirstDeck = false }: { id: TourId; afterFirstDeck?: boolean }): null {
  const { request, release } = useTour();
  useEffect(() => {
    if (!afterFirstDeck || hasHadDeck()) request(id);
    return () => release(id);
  }, [id, afterFirstDeck, request, release]);
  return null;
}
