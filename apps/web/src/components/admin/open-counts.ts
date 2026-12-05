"use client";

import { useQuery } from "@tanstack/react-query";
import { useDataProvider } from "react-admin";
import type { AdminDataProvider } from "./data-provider";

/** The menu's inbox badges: refreshed when a report or ticket is resolved, and every few minutes while open. */
export const OPEN_COUNTS_QUERY = ["admin", "open-counts"] as const;

/** A new report or ticket shows in the menu within this long of arriving, without a reload. */
const OPEN_COUNTS_POLL_MS = 120_000;

export function useOpenCounts() {
  const dataProvider = useDataProvider<AdminDataProvider>();
  return useQuery({ queryKey: OPEN_COUNTS_QUERY, queryFn: () => dataProvider.getOpenCounts(), refetchInterval: OPEN_COUNTS_POLL_MS });
}
