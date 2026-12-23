/**
 * Every way an export names a card's language, onto Scryfall's code for it, which is what a collection row carries.
 * Keys are lower case letters only, so "Chinese - Simplified", "zh_CN" and "zh-CN" need no entries of their own.
 */
const LANGUAGE_CODES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    english: 'en',
    spanish: 'es',
    sp: 'es',
    french: 'fr',
    german: 'de',
    italian: 'it',
    portuguese: 'pt',
    portuguesebrazil: 'pt',
    brazilianportuguese: 'pt',
    ptbr: 'pt',
    // Archidekt and EchoMTG write JP, KR, CS and CT, as the cards themselves do.
    japanese: 'ja',
    jp: 'ja',
    korean: 'ko',
    kr: 'ko',
    russian: 'ru',
    // Moxfield and Deckbox call simplified Chinese just "Chinese".
    chinese: 'zhs',
    simplifiedchinese: 'zhs',
    chinesesimplified: 'zhs',
    zhcn: 'zhs',
    cn: 'zhs',
    cs: 'zhs',
    traditionalchinese: 'zht',
    chinesetraditional: 'zht',
    zhtw: 'zht',
    tw: 'zht',
    ct: 'zht',
    hebrew: 'he',
    latin: 'la',
    ancientgreek: 'grc',
    arabic: 'ar',
    sanskrit: 'sa',
    phyrexian: 'ph',
    quenya: 'qya',
  }),
);

/** A value short enough to be a language code we have no name for; anything longer is a word we can't place. */
const SHORT_CODE = /^[a-z-]{2,5}$/;

/** Scryfall's code for a language as an export writes it ("Japanese", "JP", "zh_CN"); undefined when it names none we know. */
export function languageCode(value: string): string | undefined {
  const lower = value.trim().toLowerCase();
  const letters = lower.replace(/[^a-z]/g, '');
  return LANGUAGE_CODES.get(letters) ?? (SHORT_CODE.test(lower) ? lower : undefined);
}
