import { readFileSync } from 'node:fs';
import v8 from 'node:v8';
import type { Data } from '../jobs/eval-holdout';
import type { BracketData } from './bracket-data';
import type { CorpusConfig } from './corpus';

/**
 * A snapshot of what the offline evaluations read (`cli eval:ranker --snapshot`): the decks, cards and settings, read
 * once from a database (hosted, through the read-only role) into a file under MTG_DATA_DIR, so `eval:ranker` and
 * `eval:holdout --from` run on the same data, as often as needed, without touching the database. It holds third-party
 * decklists: it never leaves MTG_DATA_DIR.
 */

export const SNAPSHOT_VERSION = 1;

export interface SnapshotContent {
  /** Functional tag ids (uuid), by index. */
  tagIds: string[];
  /** card id → functional tag indices, parents through the hierarchy included. */
  cardTags: Map<number, number[]>;
  /** card id → oracle text of every face, lower case. */
  text: Map<number, string>;
  /** card id → Scryfall keywords, lower case. */
  keywords: Map<number, string[]>;
}

export interface Snapshot {
  version: number;
  takenAt: string;
  /** Whether it came from a database other than local Supabase. Never the address itself. */
  remote: boolean;
  config: CorpusConfig;
  scoring: Record<string, unknown>;
  pairs: unknown;
  pairPoolDepth: number;
  data: Data;
  brackets: BracketData;
  content: SnapshotContent;
}

/** Reads a snapshot, refusing one written by another version of the format. */
export function readSnapshot(file: string): Snapshot {
  const snapshot = v8.deserialize(readFileSync(file)) as Snapshot;
  if (snapshot.version !== SNAPSHOT_VERSION)
    throw new Error(`snapshot version ${snapshot.version}; this run reads ${SNAPSHOT_VERSION}. Take a new one.`);
  return snapshot;
}
