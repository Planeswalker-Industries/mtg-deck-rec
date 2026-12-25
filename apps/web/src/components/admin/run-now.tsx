"use client";

import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { adminApi } from "./api";
import { Confirm } from "./console/confirm";
import { useNotice } from "./console/notices";
import { dutyCost, dutyLabel } from "./jobs";
import { SCHEDULE_QUERY } from "./pipeline";

/**
 * How long Run now stays off after an ask. The worker takes an ask within seconds and its run then shows; a minute
 * keeps a second press (or a second admin's stale page) from queueing the same duty again behind it.
 */
const COOLDOWN_MS = 60_000;

/** Asks the worker for one run of a duty, saying first what it costs. `strong` where the duty is the thing to act on. */
export function RunNow({ duty, asked, strong = false }: { duty: string; asked: boolean; strong?: boolean }) {
  const queries = useQueryClient();
  const say = useNotice();
  const label = dutyLabel(duty);
  const [confirming, setConfirming] = useState(false);
  const [cooling, setCooling] = useState(false);
  const ask = useMutation({
    mutationFn: () => adminApi.requestWorkerRun(duty),
    onSuccess: () => {
      setConfirming(false);
      setCooling(true);
      say({ text: `Asked the worker to run ${label}.` });
      return queries.invalidateQueries({ queryKey: SCHEDULE_QUERY });
    },
  });
  useEffect(() => {
    if (!cooling) return;
    const timer = setTimeout(() => setCooling(false), COOLDOWN_MS);
    return () => clearTimeout(timer);
  }, [cooling]);

  const waiting = asked || cooling;
  return (
    <>
      <Button
        type="button"
        variant={strong ? "outline" : "ghost"}
        size="lg"
        disabled={waiting || ask.isPending}
        onClick={() => setConfirming(true)}
        aria-label={waiting ? `${label}: asked` : `Run ${label} now`}
      >
        {waiting ? "Asked" : "Run now"}
      </Button>
      <Confirm
        open={confirming}
        onClose={() => {
          ask.reset();
          setConfirming(false);
        }}
        title={`Run ${label} now?`}
        description={dutyCost(duty)}
        action="Run now"
        pending={ask.isPending}
        error={ask.error?.message}
        onConfirm={() => ask.mutate()}
      />
    </>
  );
}
