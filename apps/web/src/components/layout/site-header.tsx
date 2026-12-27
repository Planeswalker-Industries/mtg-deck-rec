import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { AccountLink, SignedOutNav } from "@/components/auth/account-link";
import { SiteSearch } from "@/components/search/site-search";

export function SiteHeader() {
  return (
    <header className="wood border-b border-(--wood-bar-rule) shadow-[0_6px_18px_-8px_var(--wood-bar)]">
      {/* One flat row, so `order-*` can seat the nav (rendered inside AccountLink) beside the logo on wide screens. */}
      {/* Where very large text leaves a phone no room beside the icons, the logo takes a row of its own, at its size. */}
      <div className="page-column flex h-16 items-center sm:h-[4.5rem] gap-1 sm:gap-2 max-sm:h-auto max-sm:min-h-16 max-sm:flex-wrap max-sm:justify-end">
        <Link
          href="/"
          className="group order-0 mr-auto flex min-h-11 min-w-0 max-sm:max-w-full max-sm:shrink-0 items-center gap-2 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary xl:mr-6"
        >
          {/* Concept: the stacked wordmark (868×251) in place of the typed name. */}
          {/* Wider than the whole row, it scales down; it is never squeezed. */}
          <Image
            src="/logo-stacked.png"
            alt="Spell Chasm"
            width={868}
            height={251}
            priority
            className="h-10 w-auto min-w-0 object-contain object-left sm:h-12"
          />
        </Link>
        <div className="order-2 shrink-0 xl:ml-auto">
          <SiteSearch />
        </div>
        <Suspense fallback={<SignedOutNav />}>
          <AccountLink />
        </Suspense>
      </div>
    </header>
  );
}
