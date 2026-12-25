"use client";

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useDataProvider } from "react-admin";
import { Info } from "lucide-react";
import { PLAYER_STEPS, type PlayerStep } from "@mtg/core/contract";
import { ADMIN_TREND_DAYS, type AdminReturnCohort, type AdminStepCounts, type AdminStepRow } from "@/lib/admin/types";
import { LABEL_TITLE, SUBSECTION_TITLE } from "@/lib/constants";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tip";
import type { AdminDataProvider } from "./data-provider";
import { Stat } from "./stat";

const STEP_COUNTS_QUERY = ["admin", "step-counts"] as const;
/** The counts move through the day but nobody watches them live: kept for a few minutes, as the trends are. */
const STEP_COUNTS_STALE_MS = 5 * 60_000;
const PERCENT = 100;

/** Each step's name, and whether a pick from Discover can lead to it, so its share from there means something. */
const STEPS: Record<PlayerStep, { label: string; splitByDiscovery: boolean }> = {
  discover_opened: { label: "Opened Discover", splitByDiscovery: false },
  import_started: { label: "Started an import", splitByDiscovery: true },
  import_succeeded: { label: "Imported a collection", splitByDiscovery: true },
  matches_viewed: { label: "Saw commander matches", splitByDiscovery: false },
  commander_selected: { label: "Picked a commander", splitByDiscovery: true },
  build_finished: { label: "Finished a build", splitByDiscovery: true },
  deck_saved: { label: "Saved a deck", splitByDiscovery: true },
  collection_returned: { label: "Came back to a browser collection", splitByDiscovery: false },
  game_night_dealt: { label: "Dealt a Game Night", splitByDiscovery: false },
  game_night_saved: { label: "Saved a Game Night", splitByDiscovery: false },
  game_night_opened: { label: "Guest opened a Game Night", splitByDiscovery: false },
  seat_picked: { label: "Guest picked a deck", splitByDiscovery: false },
};

const GROUPS: { group: AdminReturnCohort["group"]; label: string }[] = [
  { group: "imported", label: "Imported a collection" },
  { group: "saved", label: "Saved a deck" },
  { group: "both", label: "Did both" },
];
/** The waits the signed-in figures are kept for, in days (`admin_step_counts`). */
const RETURN_WAIT_DAYS = [7, 30] as const;

/** "3 of 12 (25%)": the counts always with the rate. */
function returnedOf(returned: number, cohort: number): string {
  if (cohort === 0) return "0 of 0";
  return `${returned.toLocaleString()} of ${cohort.toLocaleString()} (${Math.round((returned / cohort) * PERCENT)}%)`;
}

const sessionsIn = (rows: AdminStepRow[]) => rows.reduce((sum, row) => sum + row.sessions, 0);

/**
 * Sessions that reached each step from a collection to a saved deck, and who came back. Each step is counted on its
 * own, so no rate is drawn from one count to another; only the signed-in figures follow one group.
 */
export function StepPanel({ className }: { className: string }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const [days, setDays] = useState<(typeof ADMIN_TREND_DAYS)[number]>(ADMIN_TREND_DAYS[0]);
  const counts = useQuery({
    queryKey: [...STEP_COUNTS_QUERY, days],
    queryFn: () => dataProvider.getStepCounts(days),
    staleTime: STEP_COUNTS_STALE_MS,
    placeholderData: (previous) => previous,
  });

  return (
    <section aria-labelledby="home-steps" className={className}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="home-steps" className={SUBSECTION_TITLE}>
          Collection to deck
        </h2>
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Steps over</span>
          <SegmentedControl
            label="Step count window"
            options={ADMIN_TREND_DAYS.map((d) => ({ value: d, label: `${d} days` }))}
            value={days}
            onChange={setDays}
          />
        </div>
      </div>
      {counts.isError && <ErrorText>{counts.error.message}</ErrorText>}
      {counts.isPending && (
        <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4" role="status" aria-label="Loading the step counts">
          {PLAYER_STEPS.map((step) => (
            <Skeleton key={step} className="h-14 w-full" />
          ))}
        </div>
      )}
      {counts.data && (
        <>
          <p className="text-sm text-muted-foreground">
            Visits that reached each step, each counted on its own: not one group followed from step to step.
          </p>
          <Steps data={counts.data} />
          <Returns returns={counts.data.returns} />
        </>
      )}
    </section>
  );
}

function Steps({ data }: { data: AdminStepCounts }) {
  return (
    <ol className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
      {PLAYER_STEPS.map((step) => {
        const { label, splitByDiscovery } = STEPS[step];
        const rows = data.rows.filter((row) => row.step === step);
        const signedIn = `${sessionsIn(rows.filter((row) => row.signedIn)).toLocaleString()} signed in`;
        const discovery = `${sessionsIn(rows.filter((row) => row.fromDiscovery)).toLocaleString()} from Discover`;
        return (
          <Stat
            key={step}
            label={label}
            value={sessionsIn(rows)}
            detail={splitByDiscovery ? `${discovery} · ${signedIn}` : signedIn}
            trend={{ days: data.dates, values: data.dates.map((day) => sessionsIn(rows.filter((row) => row.day === day))) }}
            trendLabel={`${label} per day`}
          />
        );
      })}
    </ol>
  );
}

function Returns({ returns }: { returns: AdminStepCounts["returns"] }) {
  const { signedOut, signedIn, windowDays } = returns;
  const cell = (group: AdminReturnCohort["group"], afterDays: number) => {
    const found = signedIn.find((c) => c.group === group && c.afterDays === afterDays);
    return found ? returnedOf(found.returned, found.cohort) : "–";
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h3 className={LABEL_TITLE}>Came back, last {windowDays} days</h3>
      <div className="flex min-w-0 flex-col gap-1">
        <Heading tip="Browser collections used on a later day, beside signed-out imports: two counts, not one group, so no rate. Recent imports may still return, and signing in first takes a visit out of the count.">
          Signed out
        </Heading>
        <dl className="grid w-full max-w-md grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Within 7 days</dt>
          <dd className="text-right font-mono">
            {signedOut.returned.toLocaleString()} returns, {signedOut.imported.toLocaleString()} imports
          </dd>
          <dt className="text-muted-foreground">30 days</dt>
          <dd className="text-right">Not measured: a browser keeps a collection 7 days</dd>
        </dl>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <Heading tip="Accounts seen again at least that long after their first import or saved deck (both: the later of the two). Cards added by hand and deleted decks aren't counted.">
          Signed in
        </Heading>
        <table className="w-full max-w-md text-left text-sm tabular-nums">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-1 font-normal">Accounts that</th>
              {RETURN_WAIT_DAYS.map((wait) => (
                <th key={wait} className="py-1 text-right font-normal">
                  After {wait} days
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-seam">
            {GROUPS.map(({ group, label }) => (
              <tr key={group}>
                <th scope="row" className="py-1 font-normal">
                  {label}
                </th>
                {RETURN_WAIT_DAYS.map((wait) => (
                  <td key={wait} className="py-1 text-right font-mono">
                    {cell(group, wait)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** A return figure's name with what it can't tell, in a tip beside it. */
function Heading({ tip, children }: { tip: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1">
      <h4 className="text-sm font-semibold">{children}</h4>
      <Tip content={tip} aria-label="What this counts" className="inline-flex size-11 items-center justify-center rounded-full sm:size-7">
        <Info aria-hidden className="size-4 text-muted-foreground" />
      </Tip>
    </div>
  );
}
