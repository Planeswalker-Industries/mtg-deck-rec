"use client";

import { useQuery } from "@tanstack/react-query";
import { Datagrid, FunctionField, List, NumberField, SelectInput, TopToolbar, useDataProvider, useListContext } from "react-admin";
import { ADMIN_ACCEPT_RATE_DAYS, ADMIN_REC_MODES, type AdminAcceptRate, type AdminRecMode } from "@/lib/admin/types";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import type { AdminDataProvider } from "./data-provider";
import { RateLine } from "./trend-charts";

/**
 * The live accept rate (T065): for each kind of suggestion list and each place in it, how often a card there was shown,
 * taken and passed on, from the deck tool's recorded events. Read-only.
 */

const MODE_LABEL: Record<AdminRecMode, string> = { add: "Cards to add", cut: "Cuts", swap: "Swaps", build: "Builds" };

const filters = [
  <SelectInput
    key="mode"
    source="mode"
    label="List"
    choices={ADMIN_REC_MODES.map((id) => ({ id, name: MODE_LABEL[id] }))}
    emptyText="Every list"
    alwaysOn
  />,
  <SelectInput
    key="days"
    source="days"
    label="Window"
    choices={ADMIN_ACCEPT_RATE_DAYS.map((id) => ({ id, name: `Last ${id} days` }))}
    alwaysOn
  />,
];

/** Counts line up when their figures are the same width, so a column of them can be read down rather than across. */
const tabular = { sx: { fontVariantNumeric: "tabular-nums" } } as const;
const PERCENT = 100;
/** Every row fits one page: a few lists, each down to `ACCEPT_RATE_MAX_POSITION` places. */
const ROWS_PER_PAGE = 100;

export const AcceptRateList = () => (
  <List
    filters={filters}
    filterDefaultValues={{ days: ADMIN_ACCEPT_RATE_DAYS[1] }}
    perPage={ROWS_PER_PAGE}
    pagination={false}
    actions={<TopToolbar />}
    empty={false}
    title="Accept rate"
  >
    <RateOverTime />
    <Datagrid bulkActionButtons={false} rowClick={false}>
      <FunctionField label="List" render={(r: AdminAcceptRate) => MODE_LABEL[r.mode]} sortable={false} />
      <FunctionField label="Place" render={(r: AdminAcceptRate) => r.position + 1} sortable={false} {...tabular} />
      <NumberField source="shown" label="Shown" sortable={false} {...tabular} />
      <NumberField source="accepted" label="Taken" sortable={false} {...tabular} />
      <NumberField source="declined" label="Passed on" sortable={false} {...tabular} />
      <FunctionField
        label="Accept rate"
        render={(r: AdminAcceptRate) => (r.acceptRate === null ? "—" : `${(r.acceptRate * PERCENT).toFixed(1)}%`)}
        sortable={false}
        {...tabular}
      />
    </Datagrid>
  </List>
);

/** The accept rate day by day for the list and window the filters above pick, over the table by place. */
function RateOverTime() {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const { filterValues } = useListContext();
  const days = Number(filterValues.days ?? ADMIN_ACCEPT_RATE_DAYS[1]);
  const mode = ADMIN_REC_MODES.includes(filterValues.mode) ? (filterValues.mode as AdminRecMode) : null;
  const trends = useQuery({
    queryKey: ["admin", "trends", days, mode],
    queryFn: () => dataProvider.getTrends(days, mode),
    placeholderData: (previous) => previous,
  });

  return (
    <section aria-labelledby="accept-rate-over-time" className="flex min-w-0 flex-col gap-2 border-b border-seam p-4">
      <h2 id="accept-rate-over-time" className="text-sm font-semibold">
        Over time{mode ? `: ${MODE_LABEL[mode]}` : ""}
      </h2>
      {trends.isError && <ErrorText>{trends.error.message}</ErrorText>}
      {trends.isPending && <Skeleton className="h-40 w-full" />}
      {trends.data && <RateLine days={trends.data.series} />}
    </section>
  );
}
