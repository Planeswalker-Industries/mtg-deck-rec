import Image from "next/image";
import Link from "next/link";
import { cn } from "cn";
import { FeedbackLink } from "@/components/feedback/feedback-link";
import { FOCUS_RING, PHONE_HIT_AREA, SUPPORT_URL, TEXT_LINK } from "@/lib/constants";

/** Ko-fi's own button image (their brand assets, beige), served from here: no script and no request to Ko-fi. */
const KOFI_BUTTON = { src: "/ko-fi-button.png", width: 980, height: 198 } as const;

/**
 * One row of links and the Wizards notice, kept to two lines, with the Ko-fi button beside them (under them on phones).
 * The data credits and the full Fan Content wording live in "Credits and legal" on /privacy, which the middle link opens.
 */
export function SiteFooter() {
  return (
    // Takes no taps under a loading shuffle (`ShuffleDeck`).
    <footer data-under-shroud className="wood border-t border-(--wood-bar-rule) text-xs text-muted-foreground">
      <div className="page-column flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className="flex flex-wrap gap-x-4 gap-y-1">
            <a href="https://scryfall.com" className={TEXT_LINK}>
              Scryfall
            </a>
            <Link href="/commanders" className={TEXT_LINK}>
              Commanders
            </Link>
            <Link href="/privacy#credits" className={TEXT_LINK}>
              Credits and legal
            </Link>
            <Link href="/privacy" className={TEXT_LINK}>
              Privacy policy
            </Link>
            <FeedbackLink />
          </p>
          <p>Unofficial Fan Content. Not approved/endorsed by Wizards. ©Wizards of the Coast LLC.</p>
        </div>
        <a
          href={SUPPORT_URL}
          target="_blank"
          rel="noreferrer"
          className={cn(FOCUS_RING, PHONE_HIT_AREA, "shrink-0 self-start rounded-full transition-opacity hover:opacity-90 sm:self-center")}
        >
          <Image {...KOFI_BUTTON} alt="Support me on Ko-fi" unoptimized className="h-8 w-auto" />
        </a>
      </div>
    </footer>
  );
}
