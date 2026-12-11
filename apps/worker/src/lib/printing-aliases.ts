import { normalizeName } from '@mtg/core/parse';
import type { ScryfallCard, ScryfallFace } from './scryfall-card';

/** The alias kinds sync:printings owns in `card_names`; sync:catalog owns the rest. */
export const PRINTING_ALIAS_KINDS = ['flavor', 'printed'] as const;

export type PrintingAliasKind = (typeof PRINTING_ALIAS_KINDS)[number];

export interface PrintingAlias {
  kind: PrintingAliasKind;
  name_normalized: string;
}

type PrintingNames = Pick<ScryfallCard, 'name' | 'flavor_name' | 'printed_name'> & {
  card_faces?: Pick<ScryfallFace, 'name' | 'flavor_name' | 'printed_name'>[];
};

/**
 * The names a printing gives its card beyond the catalog's own: flavor names (Godzilla series) and printed names (a
 * Secret Lair's Rick, Steadfast Leader on Greymond, Avacyn's Stalwart), from the card and each face. A name that
 * normalizes to one of the card's own names (Secret Lair's all-caps `VANDALBLAST`) adds nothing and is left out; a name
 * given as both kinds is kept once, as `flavor`, the stronger kind.
 *
 * Read `printed_name` only from English printings: on every other language it is the translated name.
 */
export function printingAliases(printing: PrintingNames): PrintingAlias[] {
  const faces = printing.card_faces ?? [];
  const own = new Set([printing.name, ...faces.map((f) => f.name)].map(normalizeName));
  const aliases = new Map<string, PrintingAliasKind>();
  const add = (name: string | undefined, kind: PrintingAliasKind) => {
    if (!name) return;
    const normalized = normalizeName(name);
    if (!own.has(normalized) && !aliases.has(normalized)) aliases.set(normalized, kind);
  };
  for (const p of [printing, ...faces]) add(p.flavor_name, 'flavor');
  for (const p of [printing, ...faces]) add(p.printed_name, 'printed');
  return [...aliases].map(([name_normalized, kind]) => ({ kind, name_normalized }));
}
