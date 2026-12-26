import type { AffiliateStore } from "@mtg/core/contract";
import type { BuyPlacement } from "@mtg/core/shop";
import { getApis } from "@/lib/api/client";
import { claimOnce } from "@/lib/once-per-session";

/** sessionStorage: one key per part of the site and store already sent. */
const SENT_KEY_PREFIX = "spellchasm:buy:";

/**
 * Counts a followed store link (v61), once per browser session for each part of the site and store, so the admin home
 * can say which ones lead people to a store. Fire and forget, called inside the link's own click: nothing here awaits,
 * throws or stops the link.
 */
export function countBuyPress(placement: BuyPlacement, store: AffiliateStore): void {
  if (!claimOnce(`${SENT_KEY_PREFIX}${placement}:${store}`)) return;
  void getApis()
    .actions.recordBuyPress({ placement, store })
    .catch(() => undefined);
}
