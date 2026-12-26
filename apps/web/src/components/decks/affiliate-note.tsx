import { cn } from "cn";
import { Tip } from "@/components/ui/tip";
import { affiliateOn } from "@/lib/affiliate";
import { TIP_TEXT } from "@/lib/constants";

/** What store links pay and what they never change: the owner's words (2026-12-26). */
const AFFILIATE_DISCLOSURE =
  "Spellchasm receives a 5% kick if you decide to purchase via this link. We solemnly swear that NONE of your card recommendations were influenced based on what we would receive from card vendors. We will ALWAYS provide the best deck possible and use these funds to pay server costs. Fun over profit. Always. ❤️";

/**
 * The disclosure beside store links, opened from "Support the site". Shown only when the deploy has a tracking link or
 * referral code. Its 44 px on phones is real height, not `PHONE_HIT_AREA`, which would take taps from the Buy above it.
 */
export function AffiliateNote({ align = "start" }: { align?: "start" | "end" }) {
  if (!affiliateOn()) return null;
  return (
    <Tip
      content={AFFILIATE_DISCLOSURE}
      contentClassName="max-w-80"
      className={cn(
        TIP_TEXT,
        "rounded-sm text-left text-xs text-muted-foreground max-sm:-my-1 max-sm:min-h-11",
        align === "end" ? "self-end" : "self-start",
      )}
    >
      Support the site
    </Tip>
  );
}
