"use client";

import dynamic from "next/dynamic";

/**
 * The admin app routes in the browser, which needs a window, so it is loaded in the browser only. `ssr: false` is a
 * client-component-only option, which is why this wrapper exists at all.
 */
const AdminApp = dynamic(() => import("./admin-app"), {
  ssr: false,
  loading: () => (
    <p role="status" className="p-6 text-sm text-(--wood-muted)">
      Opening the console…
    </p>
  ),
});

export function AdminShell() {
  return <AdminApp />;
}
