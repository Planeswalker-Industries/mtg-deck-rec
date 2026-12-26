/**
 * Searches and the real cards they must and must not find. The parser's tests read the searches; the worker's
 * scripts/search-query-check.ts runs them against a catalog. A card's printed facts don't change, so neither should
 * these; a Tagger tag or a price can.
 */

export interface CodeSearchCase {
  q: string;
  /** Cards that must be among the matches. */
  finds: string[];
  /** Cards that must not be. */
  omits: string[];
  /** Ask the results page's function, which shows Commander-legal cards unless asked, rather than every match. */
  results?: true;
  /** Needs what only the next catalog sync fills: printings.rarity, or a double-faced card's colors. */
  needsSync?: true;
}

export const CODE_CASES: CodeSearchCase[] = [
  {
    q: 't:dragon id:gruul mv<=5',
    finds: ['Thunderbreak Regent'],
    omits: ['Shivan Dragon', 'Utvara Hellkite', 'Niv-Mizzet, Parun', 'Dragon Tempest'],
  },
  {
    q: 'id:simic t:creature o:"draw a card"',
    finds: ['Tatyova, Benthic Druid', 'Elvish Visionary'],
    omits: ['Divination', 'Omnath, Locus of Creation', 'Mulldrifter'],
  },
  { q: 'c:wu', finds: ["Dovin's Veto"], omits: ['Counterspell', 'Niv-Mizzet, Parun'] },
  { q: 'id:azorius t:instant', finds: ["Dovin's Veto", 'Counterspell', 'Swords to Plowshares'], omits: ['Lightning Bolt'] },
  { q: 'o:draw name:"krosan tusker"', finds: [], omits: ['Krosan Tusker'] },
  { q: 'o:"basic land card" name:tusker', finds: ['Krosan Tusker'], omits: [] },
  { q: 'o:"when ~ enters"', finds: ['Elvish Visionary', 'Mulldrifter', 'Omnath, Locus of Creation'], omits: ['Divination'] },
  { q: 'm:{u}{u} t:instant', finds: ['Counterspell'], omits: ["Dovin's Veto"] },
  { q: 'm={w}{u}', finds: ["Dovin's Veto"], omits: ['Omnath, Locus of Creation'] },
  { q: 'pow>=12', finds: ['Kozilek, Butcher of Truth'], omits: ['Shivan Dragon'] },
  { q: 'pow=0 t:creature', finds: ['Birds of Paradise', 'Ornithopter', 'Tarmogoyf'], omits: ['Grizzly Bears'] },
  { q: 'tou>pow t:creature', finds: ['Wall of Omens', 'Tarmogoyf', 'Birds of Paradise'], omits: ['Grizzly Bears'] },
  { q: 'kw:flying t:creature id:w', finds: ['Serra Angel'], omits: ['Grizzly Bears', 'Shivan Dragon'] },
  { q: 'is:commander id:r t:goblin', finds: ['Krenko, Mob Boss'], omits: ['Lightning Bolt'] },
  { q: 'is:background', finds: ['Raised by Giants'], omits: ['Krenko, Mob Boss'] },
  { q: 'is:vanilla t:bear', finds: ['Grizzly Bears'], omits: ['Kitchen Finks'] },
  { q: 'banned:commander', finds: ['Mana Crypt'], omits: ['Sol Ring'], results: true },
  { q: 'name:"mana crypt" t:artifact', finds: [], omits: ['Mana Crypt'], results: true },
  { q: 'name:"mana crypt" t:artifact', finds: ['Mana Crypt'], omits: [] },
  { q: 'produces:g t:land', finds: ['Forest', 'Command Tower'], omits: ['Sol Ring', 'Llanowar Elves'] },
  { q: 'otag:removal', finds: ['Swords to Plowshares', 'Lightning Bolt'], omits: ['Llanowar Elves'] },
  { q: 'otag:ramp', finds: ['Cultivate', 'Llanowar Elves', 'Sol Ring'], omits: ['Grizzly Bears'] },
  { q: 't:elf -o:draw', finds: ['Llanowar Elves', 'Elvish Warmaster'], omits: ['Elvish Visionary'] },
  { q: 't:elf (o:draw or o:token)', finds: ['Elvish Visionary', 'Elvish Warmaster'], omits: ['Llanowar Elves'] },
  { q: 'mv:0 -t:land', finds: ['Ornithopter'], omits: ['Forest', 'Command Tower'] },
  { q: 'name:"sol ring" usd<1000 id:c', finds: ['Sol Ring'], omits: [] },
  { q: 'c:c name:"command tower"', finds: ['Command Tower'], omits: [] },
  { q: 'id>=3 t:legendary', finds: ['Omnath, Locus of Creation'], omits: ['Tatyova, Benthic Druid'] },
  { q: 'c:u mv=1 name:delver', finds: ['Delver of Secrets // Insectile Aberration'], omits: [], needsSync: true },
  { q: 's:lea r:rare name:"shivan dragon"', finds: ['Shivan Dragon'], omits: [], needsSync: true },
  { q: 's:lea r:common name:"lightning bolt"', finds: ['Lightning Bolt'], omits: [], needsSync: true },
  { q: 's:lea r>=rare name:"lightning bolt"', finds: [], omits: ['Lightning Bolt'], needsSync: true },
];

/** Names that look like they might hold a code, or are hard in some other way: searched as names, exactly as typed. */
export const NAME_CASES: { q: string; finds: string[] }[] = [
  { q: 'sol ring', finds: ['Sol Ring'] },
  { q: 'lightnig bolt', finds: ['Lightning Bolt'] },
  { q: 'Summon: Anima', finds: ['Summon: Anima'] },
  { q: 'Circle of Protection: Red', finds: ['Circle of Protection: Red'] },
  { q: "Vault 13: Dweller's Journey", finds: ["Vault 13: Dweller's Journey"] },
  { q: 'B.F.M. (Big Furry Monster)', finds: ['B.F.M. (Big Furry Monster)'] },
  { q: '"Brims" Barone, Midway Mobster', finds: ['"Brims" Barone, Midway Mobster'] },
  { q: 'Ur-Dragon', finds: ['The Ur-Dragon'] },
  { q: 'Fire // Ice', finds: ['Fire // Ice'] },
  { q: 'Borrowing 100,000 Arrows', finds: ['Borrowing 100,000 Arrows'] },
];
