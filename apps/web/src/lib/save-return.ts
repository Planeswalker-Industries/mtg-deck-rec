/*
 * What `?resume=` asks of the page a player comes back to. Safe in server code; `pending-save.ts` has the deck a save after
 * sign-in finishes with.
 */
export const RESUME_PARAM = "resume";
/** Signed in to save: the page finishes it. */
export const RESUME_SAVE = "save";
/**
 * Back from a trip the deck tool sent the player on (importing their collection): the deck they were working on carries
 * on, where any other fresh link to the tool starts a new deck.
 */
export const RESUME_ROUND = "round";
/** Home's Continue on a deck only this browser holds, as a list or in its round: it is read and its round opens. */
export const RESUME_DECK = "deck";

/** Whether a sign-in's way back finishes a save: the deck then waits in the browser that asked, and nowhere else. */
export function finishesSave(next: string): boolean {
  return new URLSearchParams(next.split("?")[1]).get(RESUME_PARAM) === RESUME_SAVE;
}

/** The address with a save to finish on arrival, the rest of its query kept. */
export function toFinishSave(page: string): string {
  const [path, query] = page.split("?");
  const params = new URLSearchParams(query);
  params.set(RESUME_PARAM, RESUME_SAVE);
  return `${path}?${params}`;
}
