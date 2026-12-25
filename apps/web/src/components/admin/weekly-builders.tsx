"use client";

import { useQuery } from "@tanstack/react-query";
import { useDataProvider } from "react-admin";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import type { AdminBuilderWeek } from "@/lib/admin/types";
import { SUBSECTION_TITLE } from "@/lib/constants";
import type { AdminDataProvider } from "./data-provider";
import { Stat } from "./stat";

const WEEKLY_BUILDERS_QUERY = ["admin", "weekly-builders"] as const;
/** A weekly count: nobody watches it live. */
const WEEKLY_BUILDERS_STALE_MS = 5 * 60_000;

const ofBuilders = (week: AdminBuilderWeek) => `of ${week.builders.toLocaleString()} who worked on a deck`;

/** How many players came back and worked on a deck: last week's number, and the running week so far. */
export function WeeklyBuilders({ className }: { className: string }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const weeks = useQuery<AdminBuilderWeek[]>({
    queryKey: WEEKLY_BUILDERS_QUERY,
    queryFn: () => dataProvider.getWeeklyBuilders(),
    staleTime: WEEKLY_BUILDERS_STALE_MS,
  });
  const running = weeks.data?.at(-1);
  // The running week is left out of the trend: part of a week beside whole ones would read as a fall.
  const whole = weeks.data?.slice(0, -1) ?? [];
  const last = whole.at(-1);

  return (
    <section aria-labelledby="home-weekly-builders" className={className}>
      <h2 id="home-weekly-builders" className={SUBSECTION_TITLE}>
        Returning deck builders
      </h2>
      <p className="text-sm text-muted-foreground">
        Signed-in players who took a suggested card or saved a new deck, and had done so on an earlier day. Hand edits to a saved deck and
        admins aren&apos;t counted. Weeks start on Monday, UTC. Card choices are only on record from December 21, 2026, so weeks before it
        count saved decks alone.
      </p>
      {weeks.isError && <ErrorText>{weeks.error.message}</ErrorText>}
      {weeks.isPending && <Skeleton className="h-20 w-full max-w-md" role="status" aria-label="Loading the weekly count" />}
      {running && last && (
        <ul className="grid max-w-md grid-cols-2 gap-x-6">
          <Stat
            label="Last week"
            value={last.returning}
            detail={ofBuilders(last)}
            trend={{ days: whole.map((w) => w.week), values: whole.map((w) => w.returning) }}
            trendLabel="Returning deck builders per week"
          />
          <Stat label="This week so far" value={running.returning} detail={ofBuilders(running)} />
        </ul>
      )}
    </section>
  );
}
