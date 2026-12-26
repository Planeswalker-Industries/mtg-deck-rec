import { isOwnTraffic } from "@mtg/core/errors";

/**
 * Whether a request is our own (`isOwnTraffic`): its failures open tickets marked Ours, and it is left out of the
 * player and speed figures. Pass null when the request can't be read, which only a preview answers with yes.
 */
export function isOwnRequest(headers: { get(name: string): string | null } | null): boolean {
  return isOwnTraffic({ preview: process.env.VERCEL_ENV === "preview", headers });
}
