"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDataProvider } from "react-admin";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TextLimitCount } from "@/components/ui/text-limit";
import { SiteAlertBar } from "@/components/layout/site-alert-bar";
import { LABEL_TITLE, NATIVE_SELECT, SITE_ALERT_MAX_CHARS, SUBSECTION_TITLE } from "@/lib/constants";
import { SITE_ALERT_CHOICE, SITE_ALERT_LEVELS, type SiteAlert, type SiteAlertLevel } from "@/lib/site-alert";
import type { AdminDataProvider } from "./data-provider";
import { ago } from "./format";

const QUERY_KEY = ["admin", "site-alert"] as const;

/** What the confirmation is about to do: show the drafted alert, or take the live one down. */
type Pending = { kind: "set"; alert: SiteAlert } | { kind: "clear" };

/**
 * The admin home's Site alert: the line every page shows under the header (an outage, a release). A type, up to
 * SITE_ALERT_MAX_CHARS of text, and Set or Clear, each behind a confirmation that shows what visitors will see. Pages
 * pick the change up on their next load.
 */
export function SiteAlertSection({ className }: { className?: string }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const current = useQuery({ queryKey: QUERY_KEY, queryFn: () => dataProvider.getSiteAlert() });
  const [level, setLevel] = useState<SiteAlertLevel>("warning");
  const [text, setText] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);

  const save = useMutation({
    mutationFn: (next: Pending) =>
      dataProvider.setSiteAlert(next.kind === "set" ? { level: next.alert.level, text: next.alert.text } : { level, text: "" }),
    onSuccess: (stored) => {
      queryClient.setQueryData(QUERY_KEY, stored);
      setText("");
    },
  });

  const draft = text.trim();
  const live = current.data ?? null;

  return (
    <section aria-labelledby="home-site-alert" className={className}>
      <h2 id="home-site-alert" className={SUBSECTION_TITLE}>
        Site alert
      </h2>

      <div className="flex min-w-0 flex-col gap-1.5">
        <span className={LABEL_TITLE}>Showing now</span>
        {current.isPending && <Skeleton className="h-9 w-full" />}
        {current.isError && <ErrorText>{current.error.message}</ErrorText>}
        {current.isSuccess &&
          (live ? (
            <>
              <SiteAlertBar alert={live} className="overflow-hidden rounded-lg" />
              <span className="text-xs text-muted-foreground">Set {ago(live.setAt)}</span>
            </>
          ) : (
            <span className="text-sm text-muted-foreground">No alert.</span>
          ))}
      </div>

      <form
        className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft) setPending({ kind: "set", alert: { level, text: draft, setAt: new Date().toISOString() } });
        }}
      >
        <select
          aria-label="Alert type"
          className={NATIVE_SELECT}
          value={level}
          onChange={(e) => setLevel(e.target.value as SiteAlertLevel)}
        >
          {SITE_ALERT_LEVELS.map((l) => (
            <option key={l} value={l}>
              {SITE_ALERT_CHOICE[l]}
            </option>
          ))}
        </select>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Input
            aria-label="Alert text"
            placeholder="What visitors should know"
            maxLength={SITE_ALERT_MAX_CHARS}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="max-sm:min-h-11"
          />
          <TextLimitCount length={text.length} max={SITE_ALERT_MAX_CHARS} />
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="destructive"
            size="lg"
            disabled={!live || save.isPending}
            onClick={() => setPending({ kind: "clear" })}
          >
            Clear
          </Button>
          <Button type="submit" size="lg" disabled={!draft || save.isPending}>
            Submit
          </Button>
        </div>
      </form>
      {save.isError && <ErrorText>{save.error.message}</ErrorText>}

      <Dialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{pending?.kind === "clear" ? "Clear the site alert?" : "Show this alert to everyone?"}</DialogTitle>
            <DialogDescription>
              {pending?.kind === "clear"
                ? "The alert comes off every page on its next load."
                : "Every page shows it under the header from its next load, until you clear it."}
            </DialogDescription>
          </DialogHeader>
          {pending?.kind === "set" && <SiteAlertBar alert={pending.alert} className="overflow-hidden rounded-lg" />}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="button"
              variant={pending?.kind === "clear" ? "destructive" : "default"}
              onClick={() => {
                if (pending) save.mutate(pending);
                setPending(null);
              }}
            >
              {pending?.kind === "clear" ? "Clear" : "Submit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
