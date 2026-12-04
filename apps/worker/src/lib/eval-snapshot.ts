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

/**
 * 2: every source's decks and copies, declared brackets from corpus.decks, the learned_ranker row (T116).
 * 3: the "cares" tags beside the functional ("does") ones, each tag's kind, slug and family in the hierarchy (T119).
 */
export const SNAPSHOT_VERSION = 3;

/** What a tag is about: what a card does (`public.functional_tags`) or what it cares about (Tagger's payoff tags). */
export type TagKind = 'does' | 'cares';

export interface SnapshotContent {
  /** Tag ids (uuid), by index: every "does" tag first, then every "cares" tag, each by slug. */
  tagIds: string[];
  tagSlugs: string[];
  tagKind: TagKind[];
  /** Per tag, its ancestors and descendants among the snapshot's tags (never itself), by index. */
  tagFamily: number[][];
  /** card id → tag indices of both kinds, parents through the hierarchy included. */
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
  pairs: unknown;
  pairPoolDepth: number;
  data: Data;
  brackets: BracketData;
  content: SnapshotContent;
}

/**
 * The "does" tags alone, as every snapshot before version 3 held them: what the learned ranker's content features
 * (tag profiles, cosine, untagged) read, so adding the "cares" tags changes none of them.
 */
export function doesContent(content: SnapshotContent): SnapshotContent {
  const does = content.tagKind.filter((k) => k === 'does').length;
  const cardTags = new Map<number, number[]>();
  for (const [id, tags] of content.cardTags) {
    const kept = tags.filter((t) => t < does);
    if (kept.length > 0) cardTags.set(id, kept);
  }
  return {
    ...content,
    tagIds: content.tagIds.slice(0, does),
    tagSlugs: content.tagSlugs.slice(0, does),
    tagKind: content.tagKind.slice(0, does),
    tagFamily: content.tagFamily.slice(0, does).map((f) => f.filter((t) => t < does)),
    cardTags,
  };
}

/** Reads a snapshot, refusing one written by another version of the format. */
export function readSnapshot(file: string): Snapshot {
  const snapshot = v8.deserialize(readFileSync(file)) as Snapshot;
  if (snapshot.version !== SNAPSHOT_VERSION)
    throw new Error(`snapshot version ${snapshot.version}; this run reads ${SNAPSHOT_VERSION}. Take a new one.`);
  return snapshot;
}

/** app_config.scoring and app_config.learned_ranker as stored. */
export async function loadScoringRows(sql: Sql): Promise<{ scoring: Record<string, unknown> | undefined; learnedRanker: unknown }> {
  const rows = await sql<{ key: string; value: Record<string, unknown> }[]>`
    select key, value from public.app_config where key in ('scoring', 'learned_ranker')
  `;
  const value = (key: string) => rows.find((r) => r.key === key)?.value;
  return { scoring: value('scoring'), learnedRanker: value('learned_ranker') ?? null };
}

/**
 * The scoring the app serves: app_config.scoring with app_config.learned_ranker folded in as `learned`, as the web's
 * loader does (`apps/web/src/lib/server/scoring-config.ts`). Without the row, adds and builds use `weights.add`. A
 * malformed row is an error.
 */
export function withLearned(scoring: Record<string, unknown> | undefined, learnedRanker: unknown): Record<string, unknown> | undefined {
  const learned = parseLearnedRanker(learnedRanker);
  return scoring && learned ? { ...scoring, learned } : scoring;
}
