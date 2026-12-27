/** Where the player is sent back to after signing in, to finish a save (`pending-save.ts`). Safe in server code. */
export const RESUME_PARAM = "resume";
export const RESUME_SAVE = "save";

/** Whether a sign-in's way back finishes a save: the deck then waits in the browser that asked, and nowhere else. */
export function finishesSave(next: string): boolean {
  return new URLSearchParams(next.split("?")[1]).get(RESUME_PARAM) === RESUME_SAVE;
}
