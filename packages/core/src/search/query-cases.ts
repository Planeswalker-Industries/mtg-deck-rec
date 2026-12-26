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
  // Rarity runs common, uncommon, rare, special, mythic, bonus.
  // Only digital printings are "bonus", and only paper cards are listed, so nothing is above mythic.
  { q: 'r>mythic name:"black lotus"', finds: [], omits: ['Black Lotus'], needsSync: true },
  { q: 'r>rare r<mythic name:"akroma, angel of wrath"', finds: ['Akroma, Angel of Wrath'], omits: [], needsSync: true },
  // An excluded set rules out printings, not cards; in: asks about every printing.
  { q: '!"Sol Ring" -s:lea', finds: ['Sol Ring'], omits: [] },
  { q: '!"Sol Ring" -in:lea', finds: [], omits: ['Sol Ring'] },
  { q: 'in:lea name:"shivan dragon"', finds: ['Shivan Dragon'], omits: [] },
  { q: '!fireball', finds: ['Fireball'], omits: [] },
  // Anything that can share the command zone; a "partner with" creature that isn't legendary can't.
  {
    q: 'is:partner',
    finds: ['Raised by Giants', 'Wilson, Refined Grizzly', 'Thrasios, Triton Hero', 'The Tenth Doctor'],
    omits: ['Krenko, Mob Boss', 'Blaring Captain'],
  },
  { q: 'fo:"draw a card" name:"krosan tusker"', finds: ['Krosan Tusker'], omits: [] },
  { q: 'pt>=22', finds: ['Kozilek, Butcher of Truth'], omits: ['Shivan Dragon'] },
  { q: 'powtou=4 name:"grizzly bears"', finds: ['Grizzly Bears'], omits: [] },
  { q: 'mv:even name:"grizzly bears"', finds: ['Grizzly Bears'], omits: [] },
  { q: 'mv:odd name:"grizzly bears"', finds: [], omits: ['Grizzly Bears'] },
  { q: 'm<{1}{g} name:"llanowar elves"', finds: ['Llanowar Elves'], omits: [] },
  { q: 'm<{1}{g} name:"grizzly bears"', finds: [], omits: ['Grizzly Bears'] },
  { q: 'm<={1}{g} name:"grizzly bears"', finds: ['Grizzly Bears'], omits: [] },
  { q: 'm>{g} name:"grizzly bears"', finds: ['Grizzly Bears'], omits: [] },
  { q: 'm>{g} name:"llanowar elves"', finds: [], omits: ['Llanowar Elves'] },
  { q: 'is:hybrid', finds: ['Kitchen Finks'], omits: ['Grizzly Bears'] },
  { q: 'is:phyrexian', finds: ['Gitaxian Probe'], omits: ['Counterspell'] },
  { q: 'is:party', finds: ['Soul Warden'], omits: ['Grizzly Bears'] },
  { q: 'is:outlaw', finds: ['Ragavan, Nimble Pilferer'], omits: ['Grizzly Bears'] },
  { q: 'is:bear', finds: ['Grizzly Bears'], omits: ['Kitchen Finks'] },
  { q: 'is:modal', finds: ['Cryptic Command'], omits: ['Counterspell'] },
  // Ward's cost aside, a keyword paid for with mana is an ability, not part of the body.
  {
    q: 'is:frenchvanilla',
    finds: ['Serra Angel', 'Typhoid Rats'],
    omits: ['Grizzly Bears', 'Kitchen Finks', 'Questing Beast', 'Barkhide Mauler'],
  },
  { q: 'not:reserved name:"sol ring"', finds: ['Sol Ring'], omits: [] },
  { q: 'not:reserved name:"black lotus"', finds: [], omits: ['Black Lotus'] },
  // Land nicknames: the cycle, not every land that does something like it.
  { q: 'is:fetchland', finds: ['Polluted Delta'], omits: ['Evolving Wilds', 'Fabled Passage'] },
  { q: 'is:shockland', finds: ['Steam Vents'], omits: ['Multiversal Passage', 'Tundra'] },
  { q: 'is:dual', finds: ['Tundra'], omits: ['Steam Vents'] },
  { q: 'is:checkland', finds: ['Glacial Fortress'], omits: ['Tundra'] },
  { q: 'is:fastland', finds: ['Darkslick Shores'], omits: ['Tundra'] },
  { q: 'is:painland', finds: ['Shivan Reef'], omits: ['City of Brass', 'Talisman of Dominance'] },
  { q: 'is:filterland', finds: ['Mystic Gate', 'Darkwater Catacombs'], omits: ['Crystal Quarry'] },
  { q: 'is:bounceland', finds: ['Simic Growth Chamber', 'Karoo'], omits: ['Tundra'] },
  { q: 'is:karoo', finds: ['Karoo'], omits: ['Tundra'] },
  { q: 'is:gainland', finds: ['Tranquil Cove', 'Akoum Refuge'], omits: ['Radiant Fountain', 'A.I.M. Labs'] },
  { q: 'is:scryland', finds: ['Temple of Mystery'], omits: ['Tundra'] },
  { q: 'is:surveilland', finds: ['Meticulous Archive'], omits: ['Tundra'] },
  { q: 'is:triome', finds: ['Zagoth Triome', "Raffine's Tower"], omits: ['Tundra'] },
  { q: 'is:creatureland', finds: ['Celestial Colonnade', 'Mutavault'], omits: ['Tundra'] },
  { q: 'is:manland', finds: ['Mutavault'], omits: ['Tundra'] },
  { q: 'is:slowland', finds: ['Deserted Beach'], omits: ['Tundra'] },
  { q: 'is:bondland', finds: ['Sea of Clouds'], omits: ['Tundra'] },
  { q: 'is:pathway', finds: ['Clearwater Pathway // Murkwater Pathway'], omits: ['Tundra'] },
  { q: 'is:canopyland', finds: ['Horizon Canopy'], omits: ['Tundra'] },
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
