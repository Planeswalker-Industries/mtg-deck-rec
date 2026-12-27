import Link from "next/link";
import type { Route } from "next";
import { ChevronLeft } from "lucide-react";
import { FOCUS_RING_ON_DARK } from "@/lib/constants";

/**
 * The way back to a page's list, laid in the top left corner of its art plate. An onyx label like the art's credit, so
 * the light ink reads over any painting, and 44 px to the thumb. Inside the plate's frame, and flush with the page's corner
 * in the book, where there is none. Only over art: on paper, use a `TEXT_LINK`.
 */
export function ArtBackLink({ href, children }: { href: Route; children: string }) {
  return (
    <Link
      href={href}
      className={`absolute top-0.5 left-0.5 z-10 lg:top-0 lg:left-0 flex min-h-11 min-w-11 items-center gap-1 bg-(--wood-bar)/80 pr-3 pl-2 text-sm font-semibold text-(--wood-ink) hover:bg-(--wood-bar) ${FOCUS_RING_ON_DARK}`}
    >
      <ChevronLeft aria-hidden className="size-4" />
      {children}
    </Link>
  );
}
