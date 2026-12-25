"use client";

import { useQuery } from "@tanstack/react-query";
import { adminApi } from "./api";
import type { AreaCount } from "./console/areas";
import { useTicketBoard } from "./tickets-board";

/** The navigation's counts: refreshed when a report or ticket is resolved, and every few minutes while open. */
export const OPEN_COUNTS_QUERY = ["admin", "open-counts"] as const;

/** A new report or ticket shows in the navigation within this long of arriving, without a reload. */
const OPEN_COUNTS_POLL_MS = 120_000;

/** How many wait on each screen that keeps a count; nothing until it is known. */
export function useOpenCounts(): Partial<Record<AreaCount, number>> {
  const open = useQuery({ queryKey: OPEN_COUNTS_QUERY, queryFn: () => adminApi.getOpenCounts(), refetchInterval: OPEN_COUNTS_POLL_MS });
  const tickets = useTicketBoard();
  return {
    ...(open.data ? { errors: open.data.errors, reports: open.data.reports } : {}),
    ...(tickets.data ? { tickets: tickets.data.openCount } : {}),
  };
}
