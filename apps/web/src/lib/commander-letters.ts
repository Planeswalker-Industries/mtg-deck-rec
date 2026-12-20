/**
 * The /commanders A–Z index's letters, kept free of server imports: the proxy (which runs on every request) checks a
 * letter page's path against them.
 */

/** The A–Z index's buckets: a slug's first letter, or "other" for a slug that starts with anything else. */
export const INDEX_LETTERS = [
  "a",
  "b",
  "c",
  "d",
  "e",
  "f",
  "g",
  "h",
  "i",
  "j",
  "k",
  "l",
  "m",
  "n",
  "o",
  "p",
  "q",
  "r",
  "s",
  "t",
  "u",
  "v",
  "w",
  "x",
  "y",
  "z",
  "other",
] as const;
export type IndexLetter = (typeof INDEX_LETTERS)[number];

export const isIndexLetter = (value: string): value is IndexLetter => (INDEX_LETTERS as readonly string[]).includes(value);

/** The bucket a commander slug files under. */
export function indexLetterOf(slug: string): IndexLetter {
  const first = slug.charAt(0);
  return isIndexLetter(first) && first !== "other" ? first : "other";
}
