/** Reading a card's rules text: what more than one journey module needs. */

/** Reminder text describes rules, not this card: cascade's says "costs less", which is no cost reduction. */
export function withoutReminders(text: string): string {
  let out = text;
  let before = '';
  while (before !== out) {
    before = out;
    out = out.replace(/\([^()]*\)/g, '');
  }
  return out.replace(/ +(?=\n|$)/g, '').replace(/ {2,}/g, ' ');
}

/** "an artifact", "an 8/8". */
export const article = (words: string): string => (/^(?:[aei]|8|1[18]\b)/.test(words) ? `an ${words}` : `a ${words}`);
