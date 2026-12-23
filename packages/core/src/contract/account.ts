import type { TagRef } from './cards';
import type { IsoDateTime } from './ids';

export type FavoriteKind = 'card' | 'commander' | 'deck';

export type ExportFormat = 'text' | 'arena' | 'moxfield' | 'archidekt_csv';

export interface FavoriteRef {
  kind: FavoriteKind;
  refId: string;
}

export interface TagAdminRow {
  tag: TagRef;
  cardCount: number;
  disabled: boolean;
  disabledReason: string | null;
  disabledAt: IsoDateTime | null;
}

/** The tutorials an account has seen, and its Tutorials switch (v58). */
export interface TourPreferences {
  /** Whose they are: the signed-in visitor's own user id. Null when signed out: the browser remembers alone. */
  account: string | null;
  /** Tour ids finished or skipped on any device; empty when signed out. */
  seen: string[];
  /** The switch, or null until the player sets it (and when signed out). */
  on: boolean | null;
}

export interface SyncStatusRow {
  job: string;
  status: string;
  startedAt: IsoDateTime;
  finishedAt: IsoDateTime | null;
  rowsChanged: number;
  error: string | null;
}
