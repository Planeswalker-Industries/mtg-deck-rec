import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config';

/** Where each final-half read of the grade is recorded: a second read needs `--again`. */
export const FINAL_READS_FILE = path.join(DATA_DIR, 'eval-cache', 'final-reads.json');

interface FinalRead {
  key: string;
  at: string;
  note: string;
  /** The run reading it (`Progress.run`), until its report is written: that run continued after a stop is the same read. */
  run?: string;
}

const readsIn = (file: string): FinalRead[] => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as FinalRead[]) : []);

/** Written whole or not at all: a stop never leaves a record that can't be read. */
function writeReads(file: string, reads: readonly FinalRead[]): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(reads, null, 1));
  renameSync(`${file}.tmp`, file);
}

/**
 * Records a read of a final half under `key` and returns the time of an earlier one: refuses a second read unless
 * `again`, so the final half is read once and a second read is on the record. A run stopped before its report showed
 * nobody a result: the same run (`run`: same command, inputs and code) then continues the read it recorded, unless
 * another was recorded since.
 */
export function claimFinalRead(
  { key, note, again, run }: { key: string; note: string; again: boolean; run: string | null },
  file = FINAL_READS_FILE,
): string | null {
  const reads = readsIn(file);
  const ofHalf = reads.filter((r) => r.key === key);
  const earlier = ofHalf[0] ?? null;
  if (run !== null && ofHalf.at(-1)?.run === run) return ofHalf.length > 1 ? earlier!.at : null;
  if (earlier && !again)
    throw new Error(
      `eval:ranker: this final half was read at ${earlier.at} (${earlier.note}); it is read once. --again reads it a second time, and the report says so.`,
    );
  writeReads(file, [...reads, { key, at: new Date().toISOString(), note, ...(run === null ? {} : { run }) }]);
  return earlier?.at ?? null;
}

/** Closes a run's read once its report is written: from here on the same command is a second read. */
export function finishFinalRead(run: string | null, file = FINAL_READS_FILE): void {
  if (run === null) return;
  const reads = readsIn(file);
  if (reads.some((r) => r.run === run))
    writeReads(
      file,
      reads.map((r) => (r.run === run ? { key: r.key, at: r.at, note: r.note } : r)),
    );
}
