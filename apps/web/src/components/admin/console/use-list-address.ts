"use client";

import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import type { Sorting } from "./table";

/**
 * A list's search, sorting, scope and page, kept in the address: Back steps through them, a sorted list can be linked
 * to, and a record opened from the list comes back to it as it was. What matches the defaults stays out of the address.
 */
export function useListAddress<S extends string, Scope extends string>(
  defaults: Sorting<S> & { scope: Scope },
  sorts: readonly S[],
  scopes: readonly Scope[],
) {
  const [params, setParams] = useSearchParams();
  const sort = sorts.find((s) => s === params.get("sort")) ?? defaults.sort;
  const order = params.get("order");
  const list = {
    search: params.get("q") ?? "",
    scope: scopes.find((s) => s === params.get("show")) ?? defaults.scope,
    sort,
    ascending: order === null ? (sort === defaults.sort ? defaults.ascending : false) : order === "asc",
    offset: Math.max(0, Number(params.get("from") ?? 0) || 0),
  };
  const { search, scope, ascending } = list;

  const change = useCallback(
    (next: Partial<{ search: string; scope: Scope; sort: S; ascending: boolean; offset: number }>) => {
      // Anything but a page turn starts from the first page.
      const all = { search, scope, sort, ascending, offset: 0, ...next };
      const to = new URLSearchParams();
      if (all.search) to.set("q", all.search);
      if (all.scope !== defaults.scope) to.set("show", all.scope);
      if (all.sort !== defaults.sort || all.ascending !== defaults.ascending) {
        to.set("sort", all.sort);
        to.set("order", all.ascending ? "asc" : "desc");
      }
      if (all.offset > 0) to.set("from", String(all.offset));
      setParams(to, { replace: true });
    },
    [search, scope, sort, ascending, defaults, setParams],
  );
  return { list, change, address: params.size > 0 ? `?${params}` : "" };
}
