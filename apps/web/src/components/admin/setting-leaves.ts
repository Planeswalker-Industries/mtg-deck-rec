import { isPlainObject, type Json } from "@/lib/admin/settings";

/** A setting's value as the fields that edit it, and back. */

/** A list of names is edited as one line, its entries split on commas. */
const LIST_SEPARATOR = ",";

/** One editable value inside a setting: where it is, and what kind of input edits it. */
export interface Leaf {
  path: string[];
  kind: "number" | "boolean" | "text" | "list";
  stored: Json;
}
export type Draft = string | boolean;
export type Drafts = Record<string, Draft>;

export const pathKey = (path: readonly string[]) => path.join(".");

/** Every value a setting holds, in its stored order. Lists are leaves: they are edited whole. */
export function leavesOf(value: Json, path: string[] = []): Leaf[] {
  if (isPlainObject(value)) return Object.entries(value).flatMap(([k, v]) => leavesOf(v, [...path, k]));
  const kind = typeof value === "boolean" ? "boolean" : Array.isArray(value) ? "list" : typeof value === "string" ? "text" : "number";
  return [{ path, kind, stored: value }];
}

/** What the input shows for a stored value. */
export function draftOf(leaf: Leaf): Draft {
  if (leaf.kind === "boolean") return leaf.stored === true;
  if (leaf.kind === "list") return (leaf.stored as Json[]).map(String).join(`${LIST_SEPARATOR} `);
  return leaf.stored === null ? "" : String(leaf.stored);
}

/** The value an input's text stands for: a number where one was, NaN where the text isn't one (the schema says so). */
function valueOf(leaf: Leaf, draft: Draft): Json {
  if (leaf.kind === "boolean") return draft === true;
  const text = String(draft).trim();
  if (leaf.kind === "text") return text;
  if (leaf.kind === "list") {
    const entries = text
      .split(LIST_SEPARATOR)
      .map((s) => s.trim())
      .filter(Boolean);
    const stored = leaf.stored as Json[];
    return stored.length > 0 && stored.every((v) => typeof v === "number") ? entries.map(Number) : entries;
  }
  if (text === "" && leaf.stored === null) return null;
  return text === "" ? Number.NaN : Number(text);
}

/** The stored value with each leaf replaced by its input's value. */
export function buildValue(stored: Json, leaves: readonly Leaf[], drafts: Drafts): Json {
  const next = structuredClone(stored);
  for (const leaf of leaves) {
    let at = next as { [key: string]: Json };
    for (const part of leaf.path.slice(0, -1)) at = at[part] as { [key: string]: Json };
    at[leaf.path.at(-1)!] = valueOf(leaf, drafts[pathKey(leaf.path)] ?? draftOf(leaf));
  }
  return next;
}

/** A value as the review shows it. */
export const shown = (v: Json) =>
  typeof v === "boolean" ? (v ? "on" : "off") : typeof v === "number" && Number.isNaN(v) ? "not a number" : JSON.stringify(v);

/** A grid's rows and columns, when every group of a setting holds the same kind of numbers: the groups across, their fields down. */
export interface LeafGrid {
  columns: { key: string; path: string[] }[];
  rows: string[];
  at: (row: string, column: string) => Leaf | undefined;
}

/** The fewest groups that read better side by side than one under another. */
const MIN_GRID_COLUMNS = 3;

/**
 * A setting as one grid, when it is a table in all but name: several groups of numbers that share their fields, as the
 * scoring weights are (each list's weight per input). Null when it isn't, and the setting is drawn as a form.
 */
export function gridOf(leaves: readonly Leaf[]): LeafGrid | null {
  if (leaves.some((l) => l.kind !== "number" || l.path.length < 2)) return null;
  const columns = [...new Map(leaves.map((l) => [pathKey(l.path.slice(0, -1)), l.path.slice(0, -1)])).entries()].map(([key, path]) => ({
    key,
    path,
  }));
  const rows = [...new Set(leaves.map((l) => l.path.at(-1)!))];
  // Mostly filled, or the grid would be more holes than numbers.
  if (columns.length < MIN_GRID_COLUMNS || leaves.length < (columns.length * rows.length) / 2) return null;
  const byKey = new Map(leaves.map((l) => [pathKey(l.path), l]));
  return { columns, rows, at: (row, column) => byKey.get(`${column}.${row}`) };
}
