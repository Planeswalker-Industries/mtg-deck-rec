/** The quantity of a row whose own couldn't be read. `splitCollectionRows` reports such a row instead of sending it. */
export const UNREADABLE_QUANTITY = 0;

/** "2", "2x" (Delver Lens), "x2", "2.0" (a spreadsheet) or "1,000". */
const QUANTITY = /^x?\s*(\d+|\d{1,3}(?:,\d{3})+)(?:\.0+)?\s*x?$/i;

/** The whole number a quantity cell holds, zero included; null when it holds something else. */
export function readQuantity(value: string): number | null {
  const digits = QUANTITY.exec(value.trim())?.[1];
  return digits === undefined ? null : Number(digits.replaceAll(',', ''));
}
