/**
 * How worn a card is, best first: ManaBox's seven steps, the finest scale an export writes. The five-step scale of
 * TCGplayer, Archidekt and Moxfield (NM, LP, MP, HP, D) sits on near_mint, good, light_played, played and poor.
 */
export type ConditionGrade = 'mint' | 'near_mint' | 'excellent' | 'good' | 'light_played' | 'played' | 'poor';

/** Every way an export writes a condition. Keys are lower case letters only: "Near Mint", "near_mint" and "NearMint" are one. */
const GRADES: ReadonlyMap<string, ConditionGrade> = new Map(
  Object.entries({
    mint: 'mint',
    m: 'mint',
    mt: 'mint',
    nearmint: 'near_mint',
    nm: 'near_mint',
    excellent: 'excellent',
    ex: 'excellent',
    good: 'good',
    gd: 'good',
    // Moxfield's and Deckbox's "Good (Lightly Played)".
    goodlightlyplayed: 'good',
    lightlyplayed: 'good',
    slightlyplayed: 'good',
    lp: 'good',
    sp: 'good',
    // ManaBox's and Dragon Shield's step below Good, not the "Lightly Played" above.
    lightplayed: 'light_played',
    moderatelyplayed: 'light_played',
    mp: 'light_played',
    // Moxfield's and Deckbox's step above Heavily Played. ManaBox's own "played" is told apart by its case, below.
    played: 'light_played',
    heavilyplayed: 'played',
    hp: 'played',
    pl: 'played',
    poor: 'poor',
    po: 'poor',
    damaged: 'poor',
    d: 'poor',
    dm: 'poor',
    dmg: 'poor',
  } satisfies Record<string, ConditionGrade>),
);

/** ManaBox writes its conditions in lower case, and its "played" is the step above poor. */
const MANABOX_PLAYED = 'played';

/** The grade of a condition as the source app wrote it; undefined when it names none ("PSA 10", "Signed"). */
export function conditionGrade(value: string): ConditionGrade | undefined {
  const text = value.trim();
  return text === MANABOX_PLAYED ? 'played' : GRADES.get(text.toLowerCase().replace(/[^a-z]/g, ''));
}
