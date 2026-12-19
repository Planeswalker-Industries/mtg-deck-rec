/**
 * Compares `public.app_config` in two databases and prints one line per key: same, differs, or missing on one side.
 * Hosted's rows are the live values and the migrations only seed them (`supabase/CLAUDE.md`), so this is how to see
 * where hosted has moved on from a database built by the migrations, and which seeds have gone stale.
 *
 * Run by hand from `apps/web`, local against hosted through the read-only role:
 *   yarn tsx --env-file=../worker/.env.hosted.readonly scripts/config-parity-check.ts
 *
 * `DATABASE_URL` is the deployment; `LOCAL_DATABASE_URL` is the other side, the local stack when unset. Neither URL is
 * printed. Every read runs in a read-only transaction, so nothing is written whatever the role, and any role that can
 * read `app_config` will do: hosted needs only the read-only one.
 *
 * A row that is private on either side (`is_public = false`, the fitted ranker rows among them) is compared by an md5
 * taken inside each database, so its value never reaches this script: it prints only that the row differs. A public
 * row that differs prints the paths that differ with both values, cut short.
 */
import postgres from "postgres";

/** The local stack's Postgres (supabase/config.toml → [db] port), as the worker's `DATABASE_URL` default. */
const LOCAL_STACK_URL = "postgresql://postgres:postgres@127.0.0.1:56322/postgres";
/** Hosts reached without TLS: the local stack. Anything else is a deployment, which Supabase serves over TLS only. */
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
/** A shown value longer than this is cut, so one line stays readable for a long list such as the tag roots. */
const VALUE_PREVIEW_CHARS = 80;
/** Paths shown per differing public key before the rest are counted, which keeps it to one line. */
const PATHS_SHOWN = 6;
/** Width of the status column, the longest status ("differs") plus a space. */
const STATUS_WIDTH = 8;

type Row = { key: string; is_public: boolean; hash: string; value: unknown };
type Side = { label: string; url: string };

/** Reads every row; a private row's value stays in the database and only its hash comes back. */
async function readConfig({ label, url }: Side): Promise<Map<string, Row>> {
  const host = new URL(url).hostname;
  const sql = postgres(url, { max: 1, prepare: false, ssl: LOCAL_HOSTS.has(host) ? false : "require", onnotice: () => {} });
  try {
    const rows = await sql.begin(
      "read only",
      (tx) => tx<Row[]>`
        select key,
               is_public,
               md5(value::text) as hash,
               case when is_public then value end as value
          from public.app_config
         order by key
      `,
    );
    return new Map(rows.map((row) => [row.key, row]));
  } catch (err) {
    // The driver's message can name the host; the code alone says what failed without saying where.
    const code = (err as { code?: string }).code ?? "unknown error";
    throw new Error(`could not read app_config from ${label} (${code})`);
  } finally {
    await sql.end();
  }
}

const preview = (value: unknown): string => {
  const text = value === undefined ? "(absent)" : JSON.stringify(value);
  return text.length > VALUE_PREVIEW_CHARS ? `${text.slice(0, VALUE_PREVIEW_CHARS)}…` : text;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The leaf paths where two public values differ; arrays are compared whole. */
function differingPaths(a: unknown, b: unknown, path = ""): string[] {
  if (isObject(a) && isObject(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return keys.flatMap((k) => differingPaths(a[k], b[k], path ? `${path}.${k}` : k));
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [`${path || "(whole value)"}: ${preview(a)} → ${preview(b)}`];
}

async function main() {
  const hostedUrl = process.env.DATABASE_URL;
  const localUrl = process.env.LOCAL_DATABASE_URL ?? LOCAL_STACK_URL;
  if (!hostedUrl) {
    console.log("DATABASE_URL is not set: load the deployment's read-only env file (see the header).");
    process.exitCode = 1;
    return;
  }
  if (hostedUrl === localUrl) {
    console.log("DATABASE_URL and LOCAL_DATABASE_URL are the same database, so there is nothing to compare.");
    process.exitCode = 1;
    return;
  }
  const local: Side = { label: "local", url: localUrl };
  const hosted: Side = { label: "hosted", url: hostedUrl };
  const [a, b] = await Promise.all([readConfig(local), readConfig(hosted)]);

  const counts = { same: 0, differs: 0, missing: 0 };
  const line = (status: keyof typeof counts, key: string, detail = "") => {
    counts[status] += 1;
    console.log(`${status.padEnd(STATUS_WIDTH)}${key}${detail ? `  ${detail}` : ""}`);
  };

  console.log(`app_config: ${local.label} (${a.size} keys) against ${hosted.label} (${b.size} keys)\n`);
  for (const key of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const left = a.get(key);
    const right = b.get(key);
    if (!left || !right) {
      line("missing", key, `only in ${left ? local.label : hosted.label}`);
      continue;
    }
    const visibility = left.is_public === right.is_public ? "" : ` (public in ${left.is_public ? local.label : hosted.label} only)`;
    if (left.hash === right.hash) {
      line("same", key, visibility.trim());
      continue;
    }
    if (!left.is_public || !right.is_public) {
      line("differs", key, `private: values not shown${visibility}`);
      continue;
    }
    const paths = differingPaths(left.value, right.value);
    if (paths.length === 0) {
      // jsonb keeps a number as written, so 1 and 1.0 hash apart though they parse alike.
      line("differs", key, "only in how a number is written");
      continue;
    }
    const more = paths.length > PATHS_SHOWN ? `; and ${paths.length - PATHS_SHOWN} more` : "";
    line("differs", key, `${local.label} → ${hosted.label}: ${paths.slice(0, PATHS_SHOWN).join("; ")}${more}`);
  }
  console.log(`\n${counts.same} same, ${counts.differs} differ, ${counts.missing} missing on one side.`);
}

main().catch((err: unknown) => {
  console.log(`FAIL  ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
