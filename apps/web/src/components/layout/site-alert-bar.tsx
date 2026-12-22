import type { CSSProperties } from "react";
import { CircleCheck, CircleX, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { SITE_ALERT_LABEL, type SiteAlert, type SiteAlertLevel } from "@/lib/site-alert";

/** Blank space between one pass of the line and the next, in characters: wide enough that the end of one pass never reads into the start of the next (owner, 2026-12-16). */
const TICKER_GAP_CH = 50;
/** How long one character takes to cross: about 70 px a second at text-sm, easy to read without waiting on it. */
const TICKER_MS_PER_CHAR = 100;
/** About a 2560 px screen in text-sm characters: the track repeats the line until it is that wide plus one more copy. */
const TICKER_FILL_CH = 400;

const LEVEL_ICON: Record<SiteAlertLevel, LucideIcon> = { ok: CircleCheck, warning: TriangleAlert, error: CircleX };
/** The chip's ground in the level's status colour; paper on each passes AA. */
const LEVEL_CHIP: Record<SiteAlertLevel, string> = {
  ok: "bg-(--success)",
  warning: "bg-(--warning)",
  error: "bg-(--destructive)",
};

/**
 * The site alert: one line on the onyx bar under the site header, its level's icon and word in a chip at the left and
 * the text running past like a news ticker, paused while hovered. The track repeats the text with a wide gap so the
 * loop is seamless at any screen width; only the first copy is read out. With reduced motion the line stands still and
 * wraps, so none of it is cut off. In the deck workspace (a round on screen) News is hidden, and Heads up and Problem
 * stand still the same way (owner, 2026-12-21). With `inColumn` (the live bar under the header) the bar stays full width but, from sm,
 * the chip and the line sit in the site column, so they line up with the header and the page.
 */
export function SiteAlertBar({ alert, className, inColumn = false }: { alert: SiteAlert; className?: string; inColumn?: boolean }) {
  const Icon = LEVEL_ICON[alert.level];
  const unitCh = alert.text.length + TICKER_GAP_CH;
  const copies = Math.ceil(TICKER_FILL_CH / unitCh) + 1;
  const track = {
    "--ticker-copies": copies,
    "--ticker-gap": `${TICKER_GAP_CH}ch`,
    animationDuration: `${unitCh * TICKER_MS_PER_CHAR}ms`,
  } as CSSProperties;

  return (
    <aside
      aria-label="Site alert"
      className={cn(
        "flex min-h-9 items-stretch border-b border-(--wood-bar-rule) bg-(--wood-bar)",
        alert.level === "ok" && "in-data-deck-workspace:hidden",
        className,
      )}
    >
      <div className={cn("flex w-full min-w-0 items-stretch", inColumn && "sm:page-column")}>
        <span className={cn("flex shrink-0 items-center gap-1.5 px-3 text-sm font-semibold text-(--paper)", LEVEL_CHIP[alert.level])}>
          <Icon aria-hidden className="size-4" />
          {SITE_ALERT_LABEL[alert.level]}
        </span>
        <div className="flex min-w-0 flex-1 items-center overflow-hidden">
          <div
            style={track}
            className="flex w-max animate-site-alert hover:[animation-play-state:paused] alert-still:w-auto alert-still:animate-none"
          >
            {Array.from({ length: copies }, (_, i) => (
              <span
                key={i}
                aria-hidden={i > 0 || undefined}
                className={cn(
                  "shrink-0 py-1.5 pr-(--ticker-gap) pl-3 text-sm whitespace-nowrap text-(--wood-ink) alert-still:shrink alert-still:pr-3 alert-still:whitespace-normal",
                  i > 0 && "alert-still:hidden",
                )}
              >
                {alert.text}
              </span>
            ))}
          </div>
        </div>
      </div>
    </aside>
  );
}
