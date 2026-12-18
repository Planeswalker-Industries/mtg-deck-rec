"use client";

import { useEffect } from "react";
import { rememberDeckOpen } from "@/lib/recent-decks";

/** Notes in this browser that the owner opened this deck, for the collection page's Recent decks drawer. Renders nothing. */
export function RememberDeckOpen({ code }: { code: string }) {
  useEffect(() => rememberDeckOpen(code), [code]);
  return null;
}
