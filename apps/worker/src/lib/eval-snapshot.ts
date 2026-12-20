import { readFileSync } from 'node:fs';
import v8 from 'node:v8';
import { parseLearnedRanker } from '@mtg/core/scoring';
import type { Data } from '../jobs/eval-holdout';
import type { BracketData } from './bracket-data';
import type { CorpusConfig } from './corpus';
import type { Sql } from './db';

/**
 * A snapshot of what the offline evaluations read (`cli eval:ranker --snapshot`): the decks, cards and settings, read
 * once from a database (hosted, through the read-only role) into a file under MTG_DATA_DIR, so `eval:ranker` and
 * `eval:holdout --from` run on the same data, as often as needed, without touching the database. It holds third-party
 * decklists: it never leaves MTG_DATA_DIR.
 */

/** 2: every source's decks and copies, declared brackets from corpus.decks, the learned_ranker row (T116). */
export const SNAPSHOT_VERSION = 2;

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
  /** app_config.corpus, the TopDeck switch included. */
  config: CorpusConfig;
  /** app_config.scoring as stored, without the learned row. */
  scoring: Record<string, unknown>;
  /** app_config.learned_ranker as stored, null without one: what `withLearned` folds into the scoring. */
  learnedRanker: unknown;
  /** app_config.learned_ranker_build as stored (T131), null without one; absent from snapshots taken before it. */
  buildRanker?: unknown;
  pairs: unknown;
  pairPoolDepth: number;
  data: Data;
  brackets: BracketData;
  content: SnapshotContent;
}

/**
 * Version 3 (written by the unmerged T119 branch) adds Tagger's "cares" tags after the functional ones, with each tag's
 * kind in `tagKind`; everything else is version 2. Read with only its functional tags, it is a version 2 snapshot.
 */
const CARES_SNAPSHOT_VERSION = 3;

/** A version 3 snapshot's content with its "cares" tags dropped: the functional tags alone, as version 2 holds them. */
function functionalContent(content: SnapshotContent & { tagKind?: string[] }): SnapshotContent {
  const kinds = content.tagKind ?? [];
  const does = kinds.filter((k) => k === 'does').length;
  if (kinds.slice(0, does).some((k) => k !== 'does')) throw new Error('snapshot version 3: the functional tags are not first.');
  const cardTags = new Map<number, number[]>();
  for (const [id, tags] of content.cardTags) {
    const kept = tags.filter((t) => t < does);
    if (kept.length > 0) cardTags.set(id, kept);
  }
  return { tagIds: content.tagIds.slice(0, does), cardTags, text: content.text, keywords: content.keywords };
}

/** Reads a snapshot, refusing one written by another version of the format (a version 3 one reads as version 2). */
export function readSnapshot(file: string): Snapshot {
  const snapshot = v8.deserialize(readFileSync(file)) as Snapshot;
  if (snapshot.version === CARES_SNAPSHOT_VERSION)
    return { ...snapshot, version: SNAPSHOT_VERSION, content: functionalContent(snapshot.content) };
  if (snapshot.version !== SNAPSHOT_VERSION)
    throw new Error(`snapshot version ${snapshot.version}; this run reads ${SNAPSHOT_VERSION}. Take a new one.`);
  return snapshot;
}

/** app_config.scoring, app_config.learned_ranker and Build's app_config.learned_ranker_build (T131) as stored. */
export async function loadScoringRows(
  sql: Sql,
): Promise<{ scoring: Record<string, unknown> | undefined; learnedRanker: unknown; buildRanker: unknown }> {
  const rows = await sql<{ key: string; value: Record<string, unknown> }[]>`
    select key, value from public.app_config where key in ('scoring', 'learned_ranker', 'learned_ranker_build')
  `;
  const value = (key: string) => rows.find((r) => r.key === key)?.value;
  return { scoring: value('scoring'), learnedRanker: value('learned_ranker') ?? null, buildRanker: value('learned_ranker_build') ?? null };
}

/**
 * The scoring the app serves: app_config.scoring with app_config.learned_ranker folded in as `learned`, and Build's
 * app_config.learned_ranker_build as `buildLearned` when given, as the web's loaders do
 * (`apps/web/src/lib/server/scoring-config.ts`). Without the row, adds and builds use `weights.add`. A malformed row is
 * an error.
 */
export function withLearned(
  scoring: Record<string, unknown> | undefined,
  learnedRanker: unknown,
  buildRanker: unknown = null,
): Record<string, unknown> | undefined {
  const learned = parseLearnedRanker(learnedRanker);
  const buildLearned = parseLearnedRanker(buildRanker);
  return scoring ? { ...scoring, ...(learned ? { learned } : {}), ...(buildLearned ? { buildLearned } : {}) } : scoring;
}
