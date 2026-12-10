import type { CardFace, CardId, CardRules } from "@mtg/core/contract";
import type { PublicClient } from "./supabase";

/**
 * Card ids per read: under PostgREST's row cap (`max_rows`, 1000), so a companion check over a large candidate pool
 * never loses rows, and short enough to keep the query string small.
 */
const RULES_IDS_PER_READ = 500;

/** A slim card_faces entry as sync:catalog writes it; faces from before the stats were stored lack them. */
type FaceRow = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** The catalog's card_faces as contract faces, with each face's printed stats. Null for a single-faced card. */
export function toFaces(value: unknown): CardFace[] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  return value.map((face: FaceRow) => ({
    name: text(face.name) ?? "",
    manaCost: text(face.mana_cost) ?? "",
    typeLine: text(face.type_line) ?? "",
    oracleText: text(face.oracle_text) ?? "",
    power: text(face.power),
    toughness: text(face.toughness),
    loyalty: text(face.loyalty),
    defense: text(face.defense),
  }));
}

/**
 * Rules text and printed stats for the cards on screen, in one query per `RULES_IDS_PER_READ` cards (run together). Read
 * from Postgres rather than the search index: the index carries what search and ranking need, and rules text is a cheap
 * primary-key read.
 */
export async function fetchCardRules(db: PublicClient, cardIds: readonly number[]): Promise<CardRules[]> {
  const unique = [...new Set(cardIds)];
  const chunks: number[][] = [];
  for (let i = 0; i < unique.length; i += RULES_IDS_PER_READ) chunks.push(unique.slice(i, i + RULES_IDS_PER_READ));
  const reads = await Promise.all(
    chunks.map((chunk) =>
      db.from("cards").select("id, oracle_text, power, toughness, loyalty, defense, card_faces").in("id", chunk).is("deleted_at", null),
    ),
  );
  const failed = reads.find((read) => read.error);
  if (failed?.error) throw new Error(`Loading card rules failed: ${failed.error.message}`);
  return reads
    .flatMap((read) => read.data ?? [])
    .map((row) => ({
      cardId: row.id as CardId,
      oracleText: row.oracle_text,
      power: row.power,
      toughness: row.toughness,
      loyalty: row.loyalty,
      defense: row.defense,
      faces: toFaces(row.card_faces),
    }));
}

/** Each card's front-face rules text (the whole text for a single-faced card), by card id. */
export async function fetchFrontRulesText(db: PublicClient, cardIds: readonly number[]): Promise<Map<number, string>> {
  const rules = await fetchCardRules(db, cardIds);
  return new Map(rules.map((r) => [r.cardId as number, r.faces?.[0]?.oracleText ?? r.oracleText ?? ""]));
}
