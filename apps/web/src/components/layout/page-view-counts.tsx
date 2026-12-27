"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";

/**
 * Vercel's cookieless page-view counts, without what a player typed: a search is in the address (`/search?q=`), and
 * the count only needs the page.
 */
export function PageViewCounts() {
  return <Analytics beforeSend={withoutSearchText} />;
}

function withoutSearchText(event: BeforeSendEvent): BeforeSendEvent {
  const url = new URL(event.url);
  url.searchParams.delete("q");
  return { ...event, url: url.toString() };
}
