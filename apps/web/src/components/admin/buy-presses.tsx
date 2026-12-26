"use client";

import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { BUY_PLACEMENTS } from "@mtg/core/shop";
import { AFFILIATE_STORES } from "@mtg/core/schemas";
import type { AdminBuyRow } from "@/lib/admin/types";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tip";
import { STORE_NAMES } from "@/lib/affiliate";
import { LABEL_TITLE, TIP_TEXT } from "@/lib/constants";
import { adminApi } from "./api";

/** The counts move slowly: kept for a few minutes rather than read on every visit, as the figures beside them are. */
const BUY_COUNTS_STALE_MS = 5 * 60_000;

/** Visits that followed a store link over the Overview's window: a row per part of the site, a column per store. */
export function BuyPresses({ days }: { days: number }) {
  const counts = useQuery({
    queryKey: ["admin", "buy-presses", days],
    queryFn: () => adminApi.getBuyCounts(days),
    staleTime: BUY_COUNTS_STALE_MS,
    placeholderData: (was) => was,
  });

  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-seam pt-4">
      <h2 className={LABEL_TITLE}>
        <Tip
          className={TIP_TEXT}
          content="Visits that followed a store link, each place and store counted once a visit: not every press, and not purchases. The place names are the ones on TCGplayer's affiliate report."
        >
          Buy presses
        </Tip>
      </h2>
      {counts.isError && <ErrorText>{counts.error.message}</ErrorText>}
      {counts.isPending && <Skeleton className="h-64 w-full" />}
      {counts.data && <Table rows={counts.data.rows} />}
    </div>
  );
}

function Table({ rows }: { rows: readonly AdminBuyRow[] }) {
  const sum = (some: (row: AdminBuyRow) => boolean) => rows.filter(some).reduce((n, row) => n + row.sessions, 0);
  return (
    <>
      <table className="w-full text-left text-sm">
        <thead className="text-muted-foreground">
          <tr className="border-b border-seam">
            <th className="py-1.5 font-normal">Place</th>
            {AFFILIATE_STORES.map((store) => (
              <th key={store} className="py-1.5 pl-2 text-right font-normal">
                {STORE_NAMES[store]}
              </th>
            ))}
            <th className="py-1.5 pl-2 text-right font-normal">All</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-seam">
          {BUY_PLACEMENTS.map((placement) => (
            <tr key={placement}>
              <th scope="row" className="py-1.5 font-mono font-normal break-all">
                {placement}
              </th>
              {AFFILIATE_STORES.map((store) => (
                <CountCell key={store} value={sum((r) => r.placement === placement && r.store === store)} />
              ))}
              <CountCell value={sum((r) => r.placement === placement)} />
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t border-foreground/35">
          <tr>
            <th scope="row" className="py-1.5 font-semibold">
              All
            </th>
            {AFFILIATE_STORES.map((store) => (
              <CountCell key={store} value={sum((r) => r.store === store)} />
            ))}
            <CountCell value={sum(() => true)} />
          </tr>
        </tfoot>
      </table>
      <p className="text-sm text-muted-foreground">{sum((r) => r.signedIn).toLocaleString()} signed in</p>
    </>
  );
}

function CountCell({ value }: { value: number }) {
  return <td className={cn("py-1.5 pl-2 text-right font-mono", value === 0 && "text-muted-foreground")}>{value.toLocaleString()}</td>;
}
