/**
 * A commander's trigger families (ranker v3, step 1): what its oracle text reacts to, read by regex. They fill Tagger's
 * gaps for the commander (an untagged enters trigger, say) as inputs of the needs model. A small hand-made list, so
 * they run as their own ablation arm and stay only if they earn it. Applied to commanders only, never to deck cards.
 *
 * Each family comes in two scopes. For events that happen to an object (enters, attacks, dies, sacrifice, counters,
 * graveyard), `self` is the commander itself and `other` any other object. For events a player does (casts, draws,
 * life, tokens), `self` is the commander's controller ("you") and `other` another player.
 *
 * Spec: `docs/plan_files/2026-12-04-plan-value-design.md`, "Inputs X".
 */

export const TRIGGER_FAMILIES = [
  'enters',
  'attacks',
  'dies',
  'casts',
  'sacrifice',
  'counters',
  'graveyard',
  'draws',
  'life',
  'tokens',
] as const;
export type TriggerFamily = (typeof TRIGGER_FAMILIES)[number];
export const TRIGGER_SCOPES = ['self', 'other'] as const;
export type TriggerScope = (typeof TRIGGER_SCOPES)[number];
export type TriggerColumn = `${TriggerFamily}:${TriggerScope}`;
/** The columns, family by family, self before other: the order of the needs model's trigger inputs. */
export const TRIGGER_COLUMNS: readonly TriggerColumn[] = TRIGGER_FAMILIES.flatMap((f) => TRIGGER_SCOPES.map((s) => `${f}:${s}` as const));
const COLUMN_INDEX = new Map(TRIGGER_COLUMNS.map((c, i) => [c, i]));

/** The token every reference to the card itself becomes: its names and "this creature" and the like. */
const SELF = '~';
/** Newer oracle text names the card by its type instead of its name. */
const SELF_PHRASE = /\bthis (?:creature|permanent|artifact|enchantment|planeswalker|vehicle|spell|card)\b/g;
/** A trigger's condition: from "when" or "whenever" to the first comma, stop or line end. */
const CONDITION = /\b(?:when|whenever)\b([^,.;\n]*)/g;
/** Words that put another object in a condition beside the card ("~ or another creature dies"). */
const ANOTHER = /\b(?:another|other)\b/;

/** Events that happen to an object, read in trigger conditions: self when the condition opens on the card. */
const OBJECT_EVENTS: Partial<Record<TriggerFamily, RegExp>> = {
  enters: /\benters?\b/,
  attacks: /\battacks?\b/,
  dies: /\b(?:dies|die)\b|\bput into (?:a|your|an opponent's) graveyard from the battlefield\b/,
};

/** Events a player does, read in trigger conditions: self for "you", other for another player. */
const PLAYER_EVENTS: Partial<Record<TriggerFamily, { self: RegExp; other: RegExp }>> = {
  casts: {
    self: /\byou cast\b/,
    other: /\b(?:an opponent|a player|each opponent|another player|opponents) casts?\b/,
  },
  draws: {
    self: /\byou draw\b/,
    other: /\b(?:an opponent|a player|another player) draws\b/,
  },
  life: {
    self: /\byou gain (?:[\w ]+ )?life\b/,
    other: /\b(?:an opponent|a player|another player) gains (?:[\w ]+ )?life\b/,
  },
  tokens: {
    self: /\byou create\b[^,]*?\btokens?\b|\btokens? you control enters?\b/,
    other: /\b(?:an opponent|a player|another player) creates\b|\btokens? (?:an opponent controls|your opponents control) enters?\b/,
  },
};

/** Sacrificing: the card as a cost ("sacrifice ~:") or other permanents ("sacrifice another permanent"), never an edict. */
const SACRIFICE_SELF = new RegExp(`\\bsacrifice ${SELF}`);
const SACRIFICE_OTHER = /\bsacrifice (?:a|an|another|one or more|x|two|three|any number of|up to)\b/;
/** Counters put on the card, or on other permanents (and proliferate). */
const COUNTERS_SELF = [new RegExp(`\\bcounters? on ${SELF}`), new RegExp(`${SELF} enters with\\b[^.]*\\bcounters?\\b`)];
const COUNTERS_OTHER = [
  /\bcounters? on (?:target|each|another|a|an|up to|one or more|any number of|that|those|other|creatures?|permanents?)\b/,
  /\bproliferate\b/,
];
/** Cards leaving a graveyard: cast or returned from one (the card itself or others), or a "leaves your graveyard" trigger. */
const FROM_GRAVEYARD = /(\S+) from (?:your|a|an opponent's|any|their|target player's) graveyards?\b/g;
const LEAVES_GRAVEYARD = /\bleaves? your graveyard\b/;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every name the text may call the card by: each face's, and each one's short name before a comma, longest first. */
function selfNames(name: string): string[] {
  const out = new Set<string>();
  for (const face of name.toLowerCase().split(' // ')) {
    const full = face.trim();
    if (!full) continue;
    out.add(full);
    const short = full.split(',')[0]?.trim();
    if (short) out.add(short);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** Lower-case text with every reference to the card itself made `~`. */
function normalise(name: string, text: string): string {
  let out = text.toLowerCase();
  for (const n of selfNames(name)) out = out.replace(new RegExp(`(?<![\\w-])${escape(n)}(?![\\w-])`, 'g'), SELF);
  return out.replace(SELF_PHRASE, SELF);
}

/** The trigger families a card's oracle text reads, as `family:scope` columns. */
export function triggerFamilies(card: { name: string; text: string }): Set<TriggerColumn> {
  const text = normalise(card.name, card.text);
  const out = new Set<TriggerColumn>();
  for (const m of text.matchAll(CONDITION)) {
    const condition = (m[1] ?? '').trim();
    for (const [family, verb] of Object.entries(OBJECT_EVENTS) as [TriggerFamily, RegExp][]) {
      if (!verb.test(condition)) continue;
      const opensOnSelf = condition.startsWith(SELF);
      if (opensOnSelf) out.add(`${family}:self`);
      if (!opensOnSelf || ANOTHER.test(condition)) out.add(`${family}:other`);
    }
    for (const [family, p] of Object.entries(PLAYER_EVENTS) as [TriggerFamily, { self: RegExp; other: RegExp }][]) {
      if (p.self.test(condition)) out.add(`${family}:self`);
      if (p.other.test(condition)) out.add(`${family}:other`);
    }
  }
  if (SACRIFICE_SELF.test(text)) out.add('sacrifice:self');
  if (SACRIFICE_OTHER.test(text)) out.add('sacrifice:other');
  if (COUNTERS_SELF.some((r) => r.test(text))) out.add('counters:self');
  if (COUNTERS_OTHER.some((r) => r.test(text))) out.add('counters:other');
  for (const m of text.matchAll(FROM_GRAVEYARD)) out.add(m[1] === SELF ? 'graveyard:self' : 'graveyard:other');
  if (LEAVES_GRAVEYARD.test(text)) out.add('graveyard:other');
  return out;
}

/** The trigger columns of a commander set (both cards of a pair), as sorted indices into `TRIGGER_COLUMNS`. */
export function triggerColumns(cards: readonly { name: string; text: string }[]): number[] {
  const out = new Set<number>();
  for (const c of cards) for (const column of triggerFamilies(c)) out.add(COLUMN_INDEX.get(column) ?? -1);
  out.delete(-1);
  return [...out].sort((a, b) => a - b);
}
