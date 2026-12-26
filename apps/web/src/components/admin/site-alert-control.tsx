"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Megaphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { TextLimitCount } from "@/components/ui/text-limit";
import { SiteAlertBar } from "@/components/layout/site-alert-bar";
import { SITE_ALERT_MAX_CHARS } from "@/lib/constants";
import { SITE_ALERT_CHOICE, SITE_ALERT_LABEL, SITE_ALERT_LEVELS, type SiteAlert, type SiteAlertLevel } from "@/lib/site-alert";
import { adminApi } from "./api";
import { Confirm } from "./console/confirm";
import { useNotice } from "./console/notices";
import { elapsed } from "./format";

const QUERY = ["admin", "site-alert"] as const;

/**
 * The line every page can show under the site header: whether one is up, and the window that writes, replaces or clears
 * it, with the bar as visitors will see it. `?alert=1` opens the window (the jump palette's "Post a site alert").
 */
export function SiteAlertControl() {
  const [params, setParams] = useSearchParams();
  const alert = useQuery({ queryKey: QUERY, queryFn: () => adminApi.getSiteAlert() });
  const [clearing, setClearing] = useState(false);
  const writing = params.has("alert");
  const live = alert.data ?? null;
  const setWriting = (open: boolean) => setParams(open ? { alert: "1" } : {}, { replace: true });

  return (
    <>
      {live && (
        <>
          <span className="min-w-0 truncate text-sm text-muted-foreground sm:max-w-64">
            {SITE_ALERT_LABEL[live.level]}, up {elapsed(live.setAt)}: <span className="text-foreground">{live.text}</span>
          </span>
          <Button type="button" variant="ghost" size="lg" onClick={() => setClearing(true)}>
            Clear
          </Button>
        </>
      )}
      <Button type="button" variant="outline" size="lg" disabled={alert.isPending} onClick={() => setWriting(true)}>
        <Megaphone aria-hidden />
        {live ? "Replace alert" : "Post an alert"}
      </Button>
      {writing && <Write live={live} onClose={() => setWriting(false)} />}
      <Clear open={clearing} onClose={() => setClearing(false)} />
    </>
  );
}

function Write({ live, onClose }: { live: SiteAlert | null; onClose: () => void }) {
  const queries = useQueryClient();
  const say = useNotice();
  const [level, setLevel] = useState<SiteAlertLevel>("warning");
  const [text, setText] = useState("");
  const [openedAt] = useState(() => new Date().toISOString());
  const draft = text.trim();
  const save = useMutation({
    mutationFn: () => adminApi.setSiteAlert({ level, text: draft }),
    onSuccess: (stored) => {
      queries.setQueryData(QUERY, stored);
      say({ text: "The alert is up. Pages show it on their next load." });
      onClose();
    },
  });

  return (
    <Confirm
      open
      onClose={onClose}
      className="sm:max-w-lg"
      title={live ? "Replace the site alert" : "Post a site alert"}
      description="Every page shows it under the header from its next load, until you clear it."
      action="Post alert"
      disabled={draft === ""}
      pending={save.isPending}
      error={save.error?.message}
      onConfirm={() => save.mutate()}
    >
      <SegmentedControl
        label="Kind of alert"
        options={SITE_ALERT_LEVELS.map((l) => ({ value: l, label: SITE_ALERT_CHOICE[l] }))}
        value={level}
        onChange={setLevel}
      />
      <div className="flex flex-col gap-1">
        <Input
          autoFocus
          aria-label="Alert text"
          placeholder="What visitors should know"
          maxLength={SITE_ALERT_MAX_CHARS}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <TextLimitCount length={text.length} max={SITE_ALERT_MAX_CHARS} />
      </div>
      {draft !== "" && <SiteAlertBar alert={{ level, text: draft, setAt: openedAt }} className="overflow-hidden rounded-lg" />}
    </Confirm>
  );
}

function Clear({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queries = useQueryClient();
  const say = useNotice();
  const clear = useMutation({
    // The level is ignored for an empty text, which clears the alert; the request's shape still asks for one.
    mutationFn: () => adminApi.setSiteAlert({ level: "ok", text: "" }),
    onSuccess: (stored) => {
      queries.setQueryData(QUERY, stored);
      say({ text: "The alert is cleared." });
      onClose();
    },
  });
  return (
    <Confirm
      open={open}
      onClose={onClose}
      title="Clear the site alert?"
      description="It comes off every page on its next load."
      action="Clear alert"
      destructive
      pending={clear.isPending}
      error={clear.error?.message}
      onConfirm={() => clear.mutate()}
    />
  );
}
