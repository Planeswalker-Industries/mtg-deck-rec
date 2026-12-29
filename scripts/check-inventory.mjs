#!/usr/bin/env node
// Every table the migrations leave standing has a line in docs/data/inventory.json that says who writes it, who reads it,
// how it is rebuilt and how long its rows are kept; and no line outlives its table.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { blankSql } from "./check-rules.mjs";

const FIELDS = ["kind", "writers", "readers", "rebuild", "keep"];
const TABLE = String.raw`(?:"?(\w+)"?\.)?"?(\w+)"?`;
const STATEMENT = new RegExp(
  [
    String.raw`create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?${TABLE}`,
    String.raw`drop\s+table\s+(?:if\s+exists\s+)?([^;]+?)(?:\s+cascade|\s+restrict)?\s*;`,
    String.raw`alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${TABLE}\s+rename\s+to\s+"?(\w+)"?`,
    String.raw`alter\s+table\s+(?:if\s+exists\s+)?${TABLE}\s+set\s+schema\s+"?(\w+)"?`,
  ].join("|"),
  "gi",
);
const named = (schema, table) => `${schema ?? "public"}.${table}`.toLowerCase();

/** The tables standing after these migrations, in order. Function bodies are skipped: what they create is temporary. */
export function standingTables(migrations) {
  const tables = new Set();
  for (const sql of migrations) {
    for (const m of blankSql(sql).matchAll(STATEMENT)) {
      if (m[2]) tables.add(named(m[1], m[2]));
      else if (m[3])
        for (const one of m[3].split(",")) tables.delete(named(...(/^\s*(?:"?(\w+)"?\.)?"?(\w+)"?/.exec(one) ?? []).slice(1, 3)));
      else if (m[6]) {
        tables.delete(named(m[4], m[5]));
        tables.add(named(m[4], m[6]));
      } else if (m[9]) {
        tables.delete(named(m[7], m[8]));
        tables.add(named(m[9], m[8]));
      }
    }
  }
  return tables;
}

/** What is wrong with the inventory, one line each. */
export function inventoryFindings(tables, inventory) {
  const findings = [];
  for (const table of tables)
    if (!inventory[table]) findings.push(`${table} has no line: say who writes and reads it, how it is rebuilt and how long rows are kept`);
  for (const [table, line] of Object.entries(inventory)) {
    if (!tables.has(table)) findings.push(`${table} is gone from the migrations: remove its line`);
    for (const field of FIELDS) if (!line[field]) findings.push(`${table} has no "${field}"`);
  }
  return findings;
}

function main() {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const dir = join(root, "supabase/migrations");
  const migrations = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(join(dir, file), "utf8"));
  const inventory = JSON.parse(readFileSync(join(root, "docs/data/inventory.json"), "utf8"));
  const findings = inventoryFindings(standingTables(migrations), inventory);
  for (const finding of findings) console.log(`docs/data/inventory.json  data-inventory  ${finding}`);
  if (findings.length > 0) process.exitCode = 1;
}

const runAsScript = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (runAsScript) main();
