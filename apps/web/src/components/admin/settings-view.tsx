"use client";

import { Fragment, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Title, useDataProvider } from "react-admin";
import { Link as RouterLink } from "react-router-dom";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import {
  ADMIN_SETTING_HINTS,
  ADMIN_SETTING_KEYS,
  ADMIN_SETTINGS,
  isPlainObject,
  settingChanges,
  settingProblems,
  type AdminSetting,
  type AdminSettingKey,
  type Json,
} from "@/lib/admin/settings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TEXT_LINK } from "@/lib/constants";
import { ago } from "./crawls-view";
import type { AdminDataProvider } from "./data-provider";

const SECTION = "flex min-w-0 flex-col gap-3 border-t border-seam pt-4 first:border-t-0 first:pt-0";
/** Placeholder blocks while the settings load: one per setting. */
const SKELETON_SECTIONS = 3;
const QUERY_KEY = ["admin", "settings"] as const;
/** Where a path's parts are joined, in labels and in the review. */
const PATH_JOIN = " › ";
/** A list of names is edited as one line, its entries split on commas. */
const LIST_SEPARATOR = ",";

/** One editable value inside a setting: where it is, and what kind of input edits it. */
interface Leaf {
  path: string[];
  kind: "number" | "boolean" | "text" | "list";
  stored: Json;
}

/** Every value a setting holds, in its stored order. Lists are leaves: they are edited whole. */
function leavesOf(value: Json, path: string[] = []): Leaf[] {
  if (isPlainObject(value)) return Object.entries(value).flatMap(([k, v]) => leavesOf(v, [...path, k]));
  const kind = typeof value === "boolean" ? "boolean" : Array.isArray(value) ? "list" : typeof value === "string" ? "text" : "number";
  return [{ path, kind, stored: value }];
}

const pathKey = (path: string[]) => path.join(".");

/** What the input shows for a stored value. */
function draftOf(leaf: Leaf): string | boolean {
  if (leaf.kind === "boolean") return leaf.stored === true;
  if (leaf.kind === "list") return (leaf.stored as Json[]).map(String).join(`${LIST_SEPARATOR} `);
  return leaf.stored === null ? "" : String(leaf.stored);
}

/** The value an input's text stands for: a number where one was, NaN where the text isn't one (the schema says so). */
function valueOf(leaf: Leaf, draft: string | boolean): Json {
  if (leaf.kind === "boolean") return draft === true;
  const text = String(draft).trim();
  if (leaf.kind === "text") return text;
  if (leaf.kind === "list") {
    const entries = text
      .split(LIST_SEPARATOR)
      .map((s) => s.trim())
      .filter(Boolean);
    const numeric = (leaf.stored as Json[]).every((v) => typeof v === "number") && (leaf.stored as Json[]).length > 0;
    return numeric ? entries.map(Number) : entries;
  }
  if (text === "" && leaf.stored === null) return null;
  return text === "" ? Number.NaN : Number(text);
}

/** The stored value with each leaf replaced by its input's value. */
function buildValue(stored: Json, leaves: Leaf[], drafts: Record<string, string | boolean>): Json {
  const next = structuredClone(stored);
  for (const leaf of leaves) {
    let at = next as { [key: string]: Json };
    for (const part of leaf.path.slice(0, -1)) at = at[part] as { [key: string]: Json };
    at[leaf.path.at(-1)!] = valueOf(leaf, drafts[pathKey(leaf.path)] ?? draftOf(leaf));
  }
  return next;
}

const shown = (v: Json) =>
  typeof v === "boolean" ? (v ? "on" : "off") : typeof v === "number" && Number.isNaN(v) ? "—" : JSON.stringify(v);

/**
 * Settings: the few app_config values an admin may change here, each as a form built from its stored value (keys and
 * kinds fixed, values editable). A save shows what moves first, and is refused if someone else saved since the form
 * was read. Every save is recorded in the audit log with the values before and after.
 */
export function SettingsView() {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: () => dataProvider.getSettings() });
  const [saved, setSaved] = useState<AdminSettingKey | null>(null);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Settings" />
      <p className="max-w-prose text-sm text-muted-foreground">
        Every save is recorded in the{" "}
        <RouterLink to="/audit-log?action=admin.settings" className={TEXT_LINK}>
          audit log
        </RouterLink>{" "}
        with the values before and after. Anything not here is changed by a migration.
      </p>
      {settings.isError && <ErrorText>{settings.error.message}</ErrorText>}
      {settings.isPending && (
        <div className="flex flex-col gap-4" role="status" aria-label="Loading settings">
          {Array.from({ length: SKELETON_SECTIONS }, (_, i) => (
            <Skeleton key={i} className="h-32 w-full" />
          ))}
        </div>
      )}
      {settings.data
        ?.toSorted((a, b) => ADMIN_SETTING_KEYS.indexOf(a.key) - ADMIN_SETTING_KEYS.indexOf(b.key))
        .map((setting) => (
          // Keyed by when it last changed, so a save (here or elsewhere, after a reload) starts the form afresh.
          <SettingEditor
            key={`${setting.key}:${setting.updatedAt}`}
            setting={setting}
            saved={saved === setting.key}
            onSaved={() => setSaved(setting.key)}
            onEdit={() => setSaved(null)}
          />
        ))}
    </div>
  );
}

function SettingEditor({
  setting,
  saved,
  onSaved,
  onEdit,
}: {
  setting: AdminSetting;
  /** Whether this setting's last save happened here: the form remounts with the saved value, so its parent remembers. */
  saved: boolean;
  onSaved: () => void;
  onEdit: () => void;
}) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const meta = ADMIN_SETTINGS[setting.key];
  const hints = ADMIN_SETTING_HINTS[setting.key] ?? {};
  const leaves = useMemo(() => leavesOf(setting.value), [setting.value]);
  const [drafts, setDrafts] = useState<Record<string, string | boolean>>({});
  const [reviewing, setReviewing] = useState(false);

  const next = useMemo(() => buildValue(setting.value, leaves, drafts), [setting.value, leaves, drafts]);
  const changes = useMemo(() => settingChanges(setting.value, next), [setting.value, next]);
  const problems = useMemo(() => (changes.length > 0 ? settingProblems(setting.key, setting.value, next) : []), [changes, setting, next]);

  const save = useMutation({
    mutationFn: () => dataProvider.saveSetting({ key: setting.key, value: next as AdminSetting["value"], expected: setting.value }),
    onSuccess: () => {
      setReviewing(false);
      onSaved();
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });

  // Leaves grouped under their parent object, so `rate_limits › recs` reads as one block of its two numbers.
  const groups = useMemo(() => {
    const byParent = new Map<string, Leaf[]>();
    for (const leaf of leaves) {
      const parent = leaf.path.slice(0, -1).join(PATH_JOIN);
      byParent.set(parent, [...(byParent.get(parent) ?? []), leaf]);
    }
    return [...byParent.entries()];
  }, [leaves]);

  const headingId = `setting-${setting.key}`;
  return (
    <section aria-labelledby={headingId} className={SECTION}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id={headingId} className="font-heading text-lg leading-none font-semibold">
          {meta.label}
        </h2>
        <span className="text-xs text-muted-foreground">
          <span className="font-mono">{setting.key}</span> · row changed {ago(setting.updatedAt)}
        </span>
      </div>
      <p className="max-w-prose text-sm text-muted-foreground">{meta.about}</p>
      {setting.key === "scoring.weights" && (
        <p className="flex max-w-prose items-start gap-1.5 text-sm">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>
            <span className="font-semibold text-warning">Evaluate first.</span> Every scoring change goes through{" "}
            <code className="font-mono">cli eval:holdout</code> and its gate, and a new component ships at weight 0 until it passes. This
            screen doesn&apos;t run the gate: save only weights that already passed it.
          </span>
        </p>
      )}

      <div className="flex flex-col gap-3">
        {groups.map(([parent, group]) => (
          <Fragment key={parent || "_"}>
            {parent && <h3 className="font-mono text-sm font-semibold">{parent}</h3>}
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
              {group.map((leaf) => {
                const id = `${headingId}-${pathKey(leaf.path)}`;
                const name = leaf.path.at(-1)!;
                const draft = drafts[pathKey(leaf.path)] ?? draftOf(leaf);
                const changed = changes.some((c) => pathKey(c.path) === pathKey(leaf.path));
                const hint = hints[pathKey(leaf.path)];
                const set = (value: string | boolean) => {
                  onEdit();
                  setDrafts((d) => ({ ...d, [pathKey(leaf.path)]: value }));
                };
                return leaf.kind === "boolean" ? (
                  <label key={id} htmlFor={id} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
                    <input
                      id={id}
                      type="checkbox"
                      checked={draft === true}
                      onChange={(e) => set(e.target.checked)}
                      className="size-5 accent-primary"
                    />
                    <span className={cn("font-mono", changed && "font-semibold")}>{name}</span>
                    {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
                  </label>
                ) : (
                  <div key={id} className="flex min-w-0 flex-col gap-1">
                    <label htmlFor={id} className={cn("font-mono text-sm", changed && "font-semibold")}>
                      {name}
                      {changed && <span className="font-sans text-xs font-normal text-muted-foreground"> (changed)</span>}
                    </label>
                    <Input
                      id={id}
                      value={String(draft)}
                      inputMode={leaf.kind === "number" ? "decimal" : "text"}
                      aria-describedby={hint ? `${id}-hint` : undefined}
                      onChange={(e) => set(e.target.value)}
                      className="bg-sleeve font-mono text-base sm:text-sm"
                    />
                    {hint && (
                      <span id={`${id}-hint`} className="text-xs text-muted-foreground">
                        {hint}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </Fragment>
        ))}
      </div>

      {problems.length > 0 && (
        <div className="flex flex-col gap-1">
          {problems.map((p) => (
            <ErrorText key={p}>{p}</ErrorText>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={changes.length === 0 || problems.length > 0} onClick={() => setReviewing(true)}>
          Review {changes.length > 0 ? `${changes.length} ${changes.length === 1 ? "change" : "changes"}` : "changes"}
        </Button>
        {changes.length > 0 && (
          <Button type="button" variant="outline" onClick={() => setDrafts({})}>
            Undo edits
          </Button>
        )}
        {saved && changes.length === 0 && (
          <span role="status" className="flex items-center gap-1 text-sm font-semibold text-success">
            <CircleCheck aria-hidden className="size-4" />
            Saved
          </span>
        )}
      </div>

      <Dialog
        open={reviewing}
        onOpenChange={(open) => {
          if (open) return;
          save.reset();
          setReviewing(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save {meta.label.toLowerCase()}?</DialogTitle>
            <DialogDescription>
              {changes.length === 1 ? "This value changes" : `These ${changes.length} values change`}. The audit log keeps the old ones.
            </DialogDescription>
          </DialogHeader>
          <table className="w-full text-left text-sm">
            <caption className="sr-only">What changes</caption>
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-1 font-normal">Value</th>
                <th className="py-1 pl-3 font-normal">Now</th>
                <th className="py-1 pl-3 font-normal">After</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-seam">
              {changes.map((c) => (
                <tr key={pathKey(c.path)}>
                  <td className="py-1.5 font-mono break-all">{c.path.join(PATH_JOIN)}</td>
                  <td className="py-1.5 pl-3 font-mono break-all text-muted-foreground">{shown(c.from)}</td>
                  <td className="py-1.5 pl-3 font-mono font-semibold break-all">{shown(c.to)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {save.isError && <ErrorText>{save.error.message}</ErrorText>}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Keep editing
              </Button>
            </DialogClose>
            <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
