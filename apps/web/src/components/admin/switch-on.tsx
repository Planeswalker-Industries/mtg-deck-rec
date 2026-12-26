"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { adminApi } from "./api";
import { Confirm } from "./console/confirm";
import { useNotice } from "./console/notices";
import { Facts } from "./console/record-sheet";
import { when } from "./format";
import { SOURCE_NAME, nextInWords } from "./jobs";
import { PIPELINE_QUERIES, type OffSource } from "./pipeline";

/** Switches a source that refused us back on, asking first over why and when it stopped. Its schedule does the rest. */
export function SwitchOn({ off, now }: { off: OffSource; now: number }) {
  const queries = useQueryClient();
  const say = useNotice();
  const name = SOURCE_NAME[off.source];
  const [confirming, setConfirming] = useState(false);
  const enable = useMutation({
    mutationFn: () => adminApi.enableSource(off.source),
    onSuccess: ({ changed }) => {
      setConfirming(false);
      say({ text: changed ? `${name} is switched on.` : `${name} was on already.` });
      return Promise.all(PIPELINE_QUERIES.map((queryKey) => queries.invalidateQueries({ queryKey })));
    },
  });
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="lg"
        disabled={enable.isPending}
        onClick={() => setConfirming(true)}
        aria-label={`Switch on ${name}`}
      >
        Switch on
      </Button>
      <Confirm
        open={confirming}
        onClose={() => {
          enable.reset();
          setConfirming(false);
        }}
        title={`Switch ${name} back on?`}
        description={<span className="break-words">{off.reason ?? "No reason recorded."}</span>}
        action="Switch on"
        pending={enable.isPending}
        error={enable.error?.message}
        onConfirm={() => enable.mutate()}
      >
        <Facts
          columns="two"
          facts={[
            ["Stopped", off.stoppedAt ? when(off.stoppedAt) : "Not recorded"],
            off.next !== null && ["Next run", nextInWords(off.next, now)],
          ]}
        />
      </Confirm>
    </>
  );
}
