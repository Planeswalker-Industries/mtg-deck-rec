import { createHash } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import v8 from 'node:v8';
import { DATA_DIR } from './config';

/**
 * Saved progress for the long offline evaluations, which take many minutes and write nothing until their report: a run that
 * is stopped (out of memory, a restart) continues from its last finished part when the same command runs again.
 *
 * A run is cut into named parts (`unit`), each a function of the run's inputs and of the parts before it. A finished
 * part's result is appended to one file per command, and a run that finds it there takes it instead of doing the work,
 * in the same order, so everything counted across parts comes out as in a run that never stopped.
 *
 * A part is reused only when the command and every input (`inputs`: files by content, the code) are the same: each line
 * carries a checksum over both, so a line of another run, a cut-off one or a damaged one is never read. The files hold
 * third-party deck ids and real collections' builds: they stay under MTG_DATA_DIR.
 */

export const PROGRESS_DIR = path.join(DATA_DIR, 'eval-cache', 'progress');
/** Progress nobody continued for this long is abandoned: evaluation code rarely stands still for a week. */
export const PROGRESS_KEEP_DAYS = 7;
const MS_PER_DAY = 86_400_000;
const PROGRESS_SUFFIX = '.progress';
/** Characters of the command's hash in the file name: enough to tell a few commands apart. */
const FILE_HASH_LENGTH = 16;
/** Bytes hashed at a time: a snapshot is about 500 MB, and is never held whole for its hash. */
const HASH_CHUNK_BYTES = 4 * 1024 * 1024;

export interface Progress {
  /** The same for two runs only when their command and inputs are; null when nothing is saved. */
  run: string | null;
  /** Finished parts found from a stopped run, and when it saved the last one; null for a run from the start. */
  resumed: { units: number; savedAt: string } | null;
  /** Whether a stopped run saved the part, so what only its `work` needs can be left out before `unit`. */
  has(name: string): boolean;
  /** The part's saved result, or `work`'s, saved once done. Names are unique within a run. */
  unit<T>(name: string, work: () => T): T;
  /** Drops the saved parts: the run's report is written. */
  finish(): void;
}

/** No saving: every part is worked out. */
export const NO_PROGRESS: Progress = {
  run: null,
  resumed: null,
  has: () => false,
  unit: (_name, work) => work(),
  finish: () => {},
};

export interface ProgressInput {
  /** The command as typed, without the flag that starts over. */
  command: readonly string[];
  /** Everything else that decides the result, by the name a message gives it. */
  inputs: Readonly<Record<string, string>>;
  /** Ignores what was saved. */
  startOver?: boolean;
  dir?: string;
  log?: (line: string) => void;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Opens the command's progress: continues a stopped run of the same command and inputs, and otherwise starts one, saying why. */
export function openProgress({ command, inputs, startOver = false, dir = PROGRESS_DIR, log = console.log }: ProgressInput): Progress {
  mkdirSync(dir, { recursive: true });
  dropAbandoned(dir);
  const run = sha256(JSON.stringify([command, inputs]));
  const checkOf = (payload: string) => sha256(`${run}\n${payload}`);
  // One file per command and checkout, so a branch's run leaves another branch's progress alone.
  const file = path.join(dir, sha256(JSON.stringify([command, import.meta.dirname])).slice(0, FILE_HASH_LENGTH) + PROGRESS_SUFFIX);

  const saved = new Map<string, unknown>();
  let resumed: Progress['resumed'] = null;
  const text = existsSync(file) ? readFileSync(file, 'utf8') : null;
  const refusal = text === null ? null : startOver ? '--start-over' : changedInputs(text, inputs);
  if (text !== null && refusal === null) {
    let damaged = 0;
    for (const line of text.split('\n').slice(1)) {
      if (line === '') continue;
      const [check, payload] = line.split(' ');
      if (!payload || check !== checkOf(payload)) {
        damaged++;
        continue;
      }
      const { name, value } = v8.deserialize(Buffer.from(payload, 'base64')) as { name: string; value: unknown };
      saved.set(name, value);
    }
    if (damaged > 0) log(`progress: ${damaged} damaged line(s) in ${file} ignored; those parts are worked out again.`);
    if (saved.size > 0) resumed = { units: saved.size, savedAt: statSync(file).mtime.toISOString() };
    // A line cut off by the stop is closed, so the next one starts on its own.
    if (!text.endsWith('\n')) appendFileSync(file, '\n');
  }
  // A new run's first line, written with its first saved part: one refused before that leaves the earlier progress as it was.
  let header = text !== null && refusal === null ? '' : `${JSON.stringify({ inputs })}\n`;

  if (refusal !== null) log(`progress: starting over (${refusal}); the first part saved replaces the earlier progress.`);
  if (resumed)
    log(
      `progress: continuing a stopped run: ${resumed.units} finished parts reused, the last saved ${resumed.savedAt} (--start-over ignores them).`,
    );
  else log(`progress: saved as the run goes in ${file}; after a stop, the same command continues from it.`);

  let saving = true;
  return {
    run,
    resumed,
    has: (name) => saved.has(name),
    unit<T>(name: string, work: () => T): T {
      if (saved.has(name)) return saved.get(name) as T;
      const value = work();
      if (saving)
        try {
          const payload = v8.serialize({ name, value }).toString('base64');
          const line = `${checkOf(payload)} ${payload}\n`;
          if (header) writeFileSync(file, header + line);
          else appendFileSync(file, line);
          header = '';
        } catch (error) {
          // A full disk never costs the run itself, only what a stop would now lose.
          saving = false;
          log(`progress: no longer saved (${error instanceof Error ? error.message : String(error)}); the run goes on.`);
        }
      return value;
    },
    finish: () => rmSync(file, { force: true }),
  };
}

/** Why saved progress can't be used under these inputs, naming each that changed; null when it can. */
function changedInputs(text: string, inputs: ProgressInput['inputs']): string | null {
  let before: Record<string, string>;
  try {
    before = (JSON.parse(text.slice(0, text.indexOf('\n'))) as { inputs: Record<string, string> }).inputs;
    if (typeof before !== 'object' || before === null) throw new Error('no inputs');
  } catch {
    return 'the saved progress is unreadable';
  }
  const changed = [...new Set([...Object.keys(before), ...Object.keys(inputs)])].filter((name) => before[name] !== inputs[name]);
  return changed.length === 0 ? null : `changed since: ${changed.join(', ')}`;
}

/** Deletes progress files no run has touched for `PROGRESS_KEEP_DAYS`. */
function dropAbandoned(dir: string): void {
  const oldest = Date.now() - PROGRESS_KEEP_DAYS * MS_PER_DAY;
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (name.endsWith(PROGRESS_SUFFIX) && statSync(file).mtimeMs < oldest) rmSync(file, { force: true });
  }
}

/** What a resumed run's report says after its description; empty for a run from the start. */
export const resumedNote = ({ resumed }: Pick<Progress, 'resumed'>): string =>
  resumed
    ? ` **Resumed:** ${resumed.units} finished parts come from a run of the same command, inputs and code stopped after ${resumed.savedAt}; the times below are the last stretch's alone.`
    : '';

/** A file's content as a hash. */
export function fileHash(file: string): string {
  const hash = createHash('sha256');
  const chunk = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  const fd = openSync(file, 'r');
  try {
    for (let read = readSync(fd, chunk); read > 0; read = readSync(fd, chunk)) hash.update(chunk.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

/** Each input file's hash by its flag and its path as typed: files that share a flag or a name keep their own. */
export const inputHashes = (files: readonly (readonly [flag: string, file: string | undefined])[]): Record<string, string> =>
  Object.fromEntries(files.flatMap(([flag, file]) => (file ? [[`${flag} ${file}`, fileHash(file)]] : [])));

/** Tests can't change a result: editing one keeps the progress. */
const TEST_FILE = /\.test\.ts$/;

/**
 * The code a run is made of, as a hash of the files on disk, committed or not: the worker's and core's sources, and the
 * lockfile for what they import. Take it as the run starts, before an edit made meanwhile can stand for the code loaded.
 */
export function codeHash(
  roots: readonly string[] = [
    path.resolve(import.meta.dirname, '..'),
    path.dirname(createRequire(import.meta.url).resolve('@mtg/core')),
    path.resolve(import.meta.dirname, '../../../../yarn.lock'),
  ],
): string {
  const hash = createHash('sha256');
  for (const root of roots) {
    const names = statSync(root).isDirectory() ? (readdirSync(root, { recursive: true }) as string[]).sort() : [''];
    for (const name of names) {
      const file = path.join(root, name);
      if (TEST_FILE.test(name) || statSync(file).isDirectory()) continue;
      hash.update(`${name}\n${fileHash(file)}\n`);
    }
  }
  return hash.digest('hex');
}
