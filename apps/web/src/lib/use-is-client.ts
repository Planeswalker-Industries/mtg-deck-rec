import { useSyncExternalStore } from "react";

/** Nothing to subscribe to: `useSyncExternalStore` only tells the server render from the client one here. */
const subscribeNothing = () => () => {};
const onClient = () => true;
const onServer = () => false;

/**
 * False in the server render and the hydrating pass, true after: for what only the browser can draw (a portal to
 * <body>, a value read from the window). Never a mount effect's setState.
 */
export function useIsClient(): boolean {
  return useSyncExternalStore(subscribeNothing, onClient, onServer);
}
