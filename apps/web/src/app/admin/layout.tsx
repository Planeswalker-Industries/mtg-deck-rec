import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { AdminShell } from "@/components/admin/admin-shell";
import { requirePlatformAdmin } from "@/lib/server/admin";

/**
 * The admin console, around /admin and every path under it. It is the layout rather than the page because the app routes
 * on the client: each address it moves to is a new page to Next, and a `router.refresh()` there (the site header's
 * counts, after a ticket is resolved) would mount the console afresh and lose its lists and filters. The layout stays.
 *
 * Three locks on the same door, because this one matters:
 *  - `proxy.ts` decides the response a non-admin gets: sign in when signed out, a real 404 otherwise. It has to be
 *    there rather than here, because this streams and its shell is already sent by the time the check below
 *    runs;
 *  - this check refuses to render the shell at all, in case the proxy is ever bypassed. It can only answer with a
 *    streamed not-found body, which is why the proxy exists — but nothing of the admin area reaches the browser;
 *  - every /api/admin route checks for itself, which is the check that actually protects the data — the page is
 *    only a shell, and all of its data comes from there.
 */
export const metadata: Metadata = {
  title: "Admin",
  robots: { index: false, follow: false },
};

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    // Full-bleed: the console brings its own layout and shouldn't be squeezed into the site's reading column. The
    // negative top margin cancels the column's `pt-4` (root layout), so its rail meets the site header with no strip of
    // wood between the two.
    <div className="mx-[calc(50%-50vw)] -mt-4 w-[100vw]">
      <Suspense
        fallback={
          <p role="status" className="p-6 text-sm text-(--wood-muted)">
            Checking your access…
          </p>
        }
      >
        <AdminArea />
      </Suspense>
      {children}
    </div>
  );
}

async function AdminArea() {
  const session = await requirePlatformAdmin();
  if ("error" in session) notFound();
  return <AdminShell />;
}
