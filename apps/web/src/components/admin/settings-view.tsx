"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";
import { cn } from "cn";
import {
  ADMIN_SETTING_HINTS,
  ADMIN_SETTING_KEYS,
  ADMIN_SETTINGS,
  settingChanges,
  settingProblems,
  type AdminSetting,
  type AdminSettingKey,
  type Json,
} from "@/lib/admin/settings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { FOCAL_TITLE, FOCUS_RING, LABEL_TITLE } from "@/lib/constants";
import { adminApi } from "./api";
import { Board } from "./console/board";
import { Confirm } from "./console/confirm";
import { useNotice } from "./console/notices";
import { ConsolePage } from "./console/page";
import { ListAndSheet, RecordSheet } from "./console/record-sheet";
import { useWide } from "./console/use-wide";
import { ago, capital, plural } from "./format";
import { buildValue, draftOf, gridOf, leavesOf, pathKey, shown, type Drafts, type Leaf, type LeafGrid } from "./setting-leaves";

const QUERY = ["admin", "settings"] as const;
/** Where a path's parts are joined, in labels and in the review. */
const PATH_JOIN = " › ";
const PERCENT = 100;
const NO_DRAFTS: Drafts = {};

const DRAFTS_KEY = ["admin", "settings-drafts"] as const;

/** Edits not saved yet, by setting. They are kept while the console is open, so a look at another screen loses none. */
function useDrafts() {
  const queries = useQueryClient();
  const [drafts, setDrafts] = useState(() => queries.getQueryData<Record<string, Drafts>>(DRAFTS_KEY) ?? {});
  useEffect(() => {
    queries.setQueryDefaults(DRAFTS_KEY, { gcTime: Infinity });
    queries.setQueryData(DRAFTS_KEY, drafts);
  }, [queries, drafts]);
  return [drafts, setDrafts] as const;
}

/**
 * The few app_config values an admin may change here: pick one on the board, edit it on paper. Keys and kinds are fixed
 * and values editable. Edits stay while moving around the console, a save shows what moves first, and it is refused if
 * someone else saved since the form was read. The audit log keeps the values before and after.
 */
export function SettingsView() {
  const navigate = useNavigate();
  const wide = useWide("split");
  const { key } = useParams();
  const settings = useQuery({ queryKey: QUERY, queryFn: () => adminApi.getSettings() });
  // By setting and when it last changed, so a save (here or elsewhere, after a reload) starts its form afresh.
  const [drafts, setDrafts] = useDrafts();
  const all = settings.data?.toSorted((a, b) => ADMIN_SETTING_KEYS.indexOf(a.key) - ADMIN_SETTING_KEYS.indexOf(b.key)) ?? [];
  const open = all.find((s) => s.key === key) ?? (wide ? all[0] : undefined);
  const draftKey = (s: AdminSetting) => `${s.key}:${s.updatedAt}`;
  const changesOf = (s: AdminSetting) => {
    const own = drafts[draftKey(s)];
    return own ? settingChanges(s.value, buildValue(s.value, leavesOf(s.value), own)).length : 0;
  };
  const unsaved = all.reduce((n, s) => n + changesOf(s), 0);

  // Closing the tab on unsaved edits asks first.
  useEffect(() => {
    if (unsaved === 0) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [unsaved]);

  return (
    <ConsolePage
      title="Settings"
      record={Boolean(key)}
      tools={
        <Link to="/audit-log?action=admin.settings" className={buttonVariants({ variant: "ghost", size: "lg" })}>
          Past changes
        </Link>
      }
    >
      {settings.isError && (
        <Board>
          <ErrorText>{settings.error.message}</ErrorText>
        </Board>
      )}
      {settings.isPending && <Skeleton className="h-96 w-full" role="status" aria-label="Loading settings" />}
      {all.length > 0 && (
        <ListAndSheet
          split="form"
          list={
            <Board flush label="Settings">
              <ul>
                {all.map((s) => {
                  const here = s.key === open?.key;
                  const n = changesOf(s);
                  return (
                    <li
                      key={s.key}
                      className={cn(
                        "border-b border-seam last:border-b-0",
                        here ? "paper bg-background shadow-[inset_4px_0_0_var(--primary)]" : "hover:bg-accent/60",
                      )}
                    >
                      <Link
                        to={`/settings/${s.key}`}
                        replace
                        aria-current={here ? "true" : undefined}
                        className={cn(FOCUS_RING, "flex min-h-16 flex-col justify-center px-4 py-2 focus-visible:-outline-offset-2")}
                      >
                        <span className={cn("font-semibold", !here && "text-primary")}>{ADMIN_SETTINGS[s.key].label}</span>
                        <span className={cn("text-sm", n > 0 ? "font-semibold" : "text-muted-foreground")}>
                          {n > 0 ? plural(n, "unsaved change") : `Changed ${ago(s.updatedAt)}`}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Board>
          }
          sheet={
            open && (
              <SettingSheet
                key={draftKey(open)}
                setting={open}
                drafts={drafts[draftKey(open)] ?? NO_DRAFTS}
                onDrafts={(next) => setDrafts((was) => ({ ...was, [draftKey(open)]: next }))}
                onClose={() => void navigate("/settings", { replace: true })}
              />
            )
          }
        />
      )}
    </ConsolePage>
  );
}

function SettingSheet({
  setting,
  drafts,
  onDrafts,
  onClose,
}: {
  setting: AdminSetting;
  drafts: Drafts;
  onDrafts: (next: Drafts) => void;
  onClose: () => void;
}) {
  const queries = useQueryClient();
  const say = useNotice();
  const [reviewing, setReviewing] = useState(false);
  const meta = ADMIN_SETTINGS[setting.key];
  const leaves = useMemo(() => leavesOf(setting.value), [setting.value]);
  const grid = useMemo(() => gridOf(leaves), [leaves]);
  const next = useMemo(() => buildValue(setting.value, leaves, drafts), [setting.value, leaves, drafts]);
  const changes = useMemo(() => settingChanges(setting.value, next), [setting.value, next]);
  const problems = useMemo(() => (changes.length > 0 ? settingProblems(setting.key, setting.value, next) : []), [changes, setting, next]);
  const save = useMutation({
    mutationFn: () => adminApi.saveSetting({ key: setting.key, value: next as AdminSetting["value"], expected: setting.value }),
    onSuccess: () => {
      setReviewing(false);
      say({ text: `Saved ${meta.label.toLowerCase()}.` });
      void queries.invalidateQueries({ queryKey: QUERY });
    },
  });
  const fields: Fields = {
    settingKey: setting.key,
    drafts,
    was: new Map(changes.map((c) => [pathKey(c.path), c.from])),
    set: (leaf, value) => onDrafts({ ...drafts, [pathKey(leaf.path)]: value }),
  };

  return (
    <RecordSheet
      label={meta.label}
      listName="Settings"
      closable={false}
      onClose={onClose}
      foot={
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className={cn(changes.length === 0 && "text-muted-foreground")}>
            {changes.length === 0 ? "No changes" : plural(changes.length, "change")}
          </span>
          <div className="ml-auto flex gap-2">
            {changes.length > 0 && (
              <Button type="button" variant="outline" size="lg" onClick={() => onDrafts(NO_DRAFTS)}>
                Undo edits
              </Button>
            )}
            <Button type="button" size="lg" disabled={changes.length === 0 || problems.length > 0} onClick={() => setReviewing(true)}>
              Review changes
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 className={FOCAL_TITLE}>{meta.label}</h2>
          <p className="max-w-prose">{meta.about}</p>
        </div>
        {setting.key === "scoring.weights" && (
          <Alert variant="warning">
            <AlertDescription>
              <span className="font-semibold">This skips the gate.</span> Use it for an urgent correction, then put the change through{" "}
              <code className="font-mono">cli eval:holdout</code>.
            </AlertDescription>
          </Alert>
        )}
        {problems.map((p) => (
          <ErrorText key={p}>{p}</ErrorText>
        ))}
        {grid ? <Grid grid={grid} fields={fields} /> : <Form leaves={leaves} fields={fields} />}
      </div>
      <Confirm
        open={reviewing}
        onClose={() => {
          save.reset();
          setReviewing(false);
        }}
        className="sm:max-w-lg"
        title={`Save ${meta.label.toLowerCase()}?`}
        description={`${changes.length === 1 ? "This value changes" : `These ${changes.length} values change`}. The audit log keeps the old ones.`}
        action="Save"
        cancel="Keep editing"
        pending={save.isPending}
        error={save.error?.message}
        onConfirm={() => save.mutate()}
      >
        <table className="w-full text-left text-sm">
          <caption className="sr-only">What changes</caption>
          <thead className="text-muted-foreground">
            <tr className="*:py-1 *:pr-3 *:font-normal">
              <th>Value</th>
              <th>Now</th>
              <th>After</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-seam">
            {changes.map((c) => (
              <tr key={pathKey(c.path)} className="font-mono *:py-1.5 *:pr-3 *:break-all">
                <td>{c.path.join(PATH_JOIN)}</td>
                <td className="text-muted-foreground">{shown(c.from)}</td>
                <td>{shown(c.to)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Confirm>
    </RecordSheet>
  );
}

interface Fields {
  settingKey: AdminSettingKey;
  drafts: Drafts;
  /** What each changed value was, by path. */
  was: ReadonlyMap<string, Json>;
  set: (leaf: Leaf, value: string | boolean) => void;
}

const CHANGED = "border-primary ring-1 ring-primary";

/** A list's key in words: "collection_aware" reads as "collection aware". */
const words = (part: string) =>
  part.replaceAll("_", " ").replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);

/** The setting as one table: a column per group, a row per field, each cell its number over a bar of its size. */
function Grid({ grid, fields }: { grid: LeafGrid; fields: Fields }) {
  const draft = (leaf: Leaf) => String(fields.drafts[pathKey(leaf.path)] ?? draftOf(leaf));
  const top = Math.max(1, ...grid.columns.flatMap((c) => grid.rows.map((r) => Number(grid.at(r, c.key)?.stored ?? 0))));
  return (
    <div className="-mx-4 min-w-0 overflow-x-auto sm:-mx-6">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{ADMIN_SETTINGS[fields.settingKey].label}</caption>
        <thead>
          <tr className="border-b-2 border-foreground">
            <th className="max-lg:sticky max-lg:left-0 max-lg:z-10 max-lg:bg-background py-2 pr-3 pl-4 sm:pl-6">
              <span className="sr-only">Input</span>
            </th>
            {grid.columns.map((c) => (
              <th key={c.key} scope="col" className="min-w-28 px-2 py-2 align-bottom font-semibold last:pr-4 sm:last:pr-6">
                {capital(c.path.map(words).join(", "))}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-seam">
          {grid.rows.map((row) => (
            <tr key={row}>
              <th
                scope="row"
                className="max-lg:sticky max-lg:left-0 max-lg:z-10 max-lg:bg-background py-1.5 pr-3 pl-4 font-mono font-normal sm:pl-6"
              >
                {row}
              </th>
              {grid.columns.map((c) => {
                const leaf = grid.at(row, c.key);
                if (!leaf) return <td key={c.key} />;
                const value = draft(leaf);
                const size = Math.max(0, Math.min(1, Number(value) / top || 0));
                const was = fields.was.get(pathKey(leaf.path));
                return (
                  <td key={c.key} className="px-2 py-1.5 last:pr-4 sm:last:pr-6">
                    <span className="flex items-center gap-2">
                      <Input
                        aria-label={`${row}, ${c.path.map(words).join(", ")}`}
                        value={value}
                        inputMode="decimal"
                        onChange={(e) => fields.set(leaf, e.target.value)}
                        className={cn(
                          "w-18 shrink-0 font-mono sm:h-8",
                          was !== undefined && CHANGED,
                          value === "0" && "text-muted-foreground",
                        )}
                      />
                      <span aria-hidden className="h-2 w-full max-w-24 min-w-6 rounded-r-sm bg-foreground/10">
                        <span
                          className={cn(
                            "block h-full rounded-r-sm transition-[width] duration-500 ease-table",
                            was === undefined ? "bg-foreground" : "bg-primary",
                          )}
                          style={{ width: `${size * PERCENT}%` }}
                        />
                      </span>
                    </span>
                    {was !== undefined && <span className="block pt-0.5 text-xs text-muted-foreground">was {shown(was)}</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The setting as a form: its values under the group they sit in, each with what it means where its name doesn't say. */
function Form({ leaves, fields }: { leaves: readonly Leaf[]; fields: Fields }) {
  const hints = ADMIN_SETTING_HINTS[fields.settingKey] ?? {};
  const groups = new Map<string, Leaf[]>();
  for (const leaf of leaves) {
    const parent = leaf.path.slice(0, -1).map(words).join(PATH_JOIN);
    groups.set(parent, [...(groups.get(parent) ?? []), leaf]);
  }
  return (
    <div className={cn("grid gap-x-6 gap-y-5", groups.size > 1 && "sm:grid-cols-2 xl:grid-cols-3")}>
      {[...groups.entries()].map(([parent, group]) => {
        const field = (leaf: Leaf) => <Field key={pathKey(leaf.path)} leaf={leaf} hint={hints[pathKey(leaf.path)]} fields={fields} />;
        if (!parent) {
          return (
            <div key="_" className="col-span-full grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
              {group.map(field)}
            </div>
          );
        }
        return (
          <fieldset key={parent} className="flex min-w-0 flex-col gap-2 border-t border-seam pt-3">
            <legend className="contents">
              <span className={LABEL_TITLE}>{parent}</span>
            </legend>
            <div className="grid grid-cols-2 gap-3">
              {group.map((leaf) => (
                <Fragment key={pathKey(leaf.path)}>{field(leaf)}</Fragment>
              ))}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}

function Field({ leaf, hint, fields }: { leaf: Leaf; hint: string | undefined; fields: Fields }) {
  const key = pathKey(leaf.path);
  const id = `setting-${key}`;
  const name = leaf.path.at(-1)!;
  const draft = fields.drafts[key] ?? draftOf(leaf);
  const was = fields.was.get(key);
  const note = (
    <span id={`${id}-note`} className="text-sm text-muted-foreground">
      {was !== undefined && <span className="block">was {shown(was)}</span>}
      {hint}
    </span>
  );
  if (leaf.kind === "boolean") {
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={id} className="flex min-h-11 items-center gap-2 font-mono text-sm sm:min-h-9">
          <input
            id={id}
            type="checkbox"
            checked={draft === true}
            onChange={(e) => fields.set(leaf, e.target.checked)}
            aria-describedby={`${id}-note`}
            className="size-5 accent-primary"
          />
          {name}
        </label>
        {note}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="font-mono text-sm break-words">
        {name}
      </label>
      <Input
        id={id}
        value={String(draft)}
        inputMode={leaf.kind === "number" ? "decimal" : "text"}
        aria-describedby={`${id}-note`}
        onChange={(e) => fields.set(leaf, e.target.value)}
        className={cn("font-mono sm:h-9", was !== undefined && CHANGED)}
      />
      {note}
    </div>
  );
}
