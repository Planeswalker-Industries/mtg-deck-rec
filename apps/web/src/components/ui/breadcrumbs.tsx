import type { Route } from "next";
import Link from "next/link";
import { cn } from "cn";
import { PHONE_HIT_AREA, TEXT_LINK } from "@/lib/constants";

export interface Crumb {
  label: string;
  href: Route;
}

/**
 * The trail above a page's title, its parents only (the title says where you are): "Commanders / A". Plain links, so
 * crawlers and people climb from any page to its index.
 */
export function Breadcrumbs({ crumbs, className }: { crumbs: readonly Crumb[]; className?: string }) {
  return (
    <nav aria-label="Breadcrumb" className={cn("text-sm", className)}>
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {crumbs.map((crumb, i) => (
          <li key={crumb.href} className="flex items-center gap-2">
            {i > 0 && (
              <span aria-hidden className="text-muted-foreground">
                /
              </span>
            )}
            <Link href={crumb.href} className={cn(TEXT_LINK, PHONE_HIT_AREA)}>
              {crumb.label}
            </Link>
          </li>
        ))}
      </ol>
    </nav>
  );
}
