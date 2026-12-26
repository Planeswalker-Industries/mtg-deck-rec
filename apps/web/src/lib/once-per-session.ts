/**
 * Marks `key` done for this browser session, before the work, so two calls at once do it once. False when this session
 * already did it. With sessionStorage blocked nothing is remembered, so it says yes every time.
 */
export function claimOnce(key: string): boolean {
  try {
    if (sessionStorage.getItem(key) !== null) return false;
    sessionStorage.setItem(key, "1");
  } catch {
    // Storage blocked: do it anyway.
  }
  return true;
}
