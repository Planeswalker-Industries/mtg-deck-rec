"use client";

import { useQuery } from "@tanstack/react-query";
import { adminApi } from "./api";

/** The ticket list changes only with a commit, so the navigation's count and the screen share one read for this long. */
const TICKETS_STALE_MS = 300_000;

/** The project's ticket board (docs/tasks_open.md and docs/tasks_closed.md), for the Tickets screen and its count. */
export const useTicketBoard = () =>
  useQuery({ queryKey: ["admin", "tickets"], queryFn: () => adminApi.getTickets(), staleTime: TICKETS_STALE_MS });
