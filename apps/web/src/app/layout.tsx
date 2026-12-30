import type { Metadata, Viewport } from "next";
import { AdSlot } from "@/components/layout/ad-slot";
import { ClientErrorListener } from "@/components/layout/client-error-listener";
import { PageViewCounts } from "@/components/layout/page-view-counts";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteAlert } from "@/components/layout/site-alert";
import { SiteHeader } from "@/components/layout/site-header";
import { TourProvider } from "@/components/tour/tour-provider";
import { PasteLimitBubble } from "@/components/ui/paste-limit";
import { DEFAULT_OG_IMAGE, SITE_NAME } from "@/lib/constants";
import { SITE_DESCRIPTION } from "@/lib/seo-text";
import { SITE_URL } from "@/lib/site";
import { body, drama, heading, mono } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_NAME, template: `%s | ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  // No title or description here: link previews fall back to each page's own <title> and description.
  openGraph: { siteName: SITE_NAME, type: "website", images: [DEFAULT_OG_IMAGE] },
  twitter: { card: "summary_large_image", images: [DEFAULT_OG_IMAGE.url] },
  // Dark Reader's documented opt-out. The extension ignores color-scheme: it lightens the ink but leaves the paper
  // textures (background images), and the text vanishes into the sheets. It reads the name alone; the content is
  // only there because Next drops a meta with an empty one.
  other: { "darkreader-lock": "true" },
};

// The browser chrome matches the dark bar over the wood (onyx 950, globals.css --wood-bar).
const THEME_COLOR = "#131111";

export const viewport: Viewport = {
  themeColor: THEME_COLOR,
  // One light theme: keeps phone browsers' auto dark mode off the page from the first byte (globals.css says so too).
  colorScheme: "only light",
  // The page shrinks to the room above the phone's keyboard. Left out, only the view onto it does, and scrolling the
  // browser's bars away leaves a blank strip above the keys.
  interactiveWidget: "resizes-content",
};

/**
 * The sheets' paper tile (globals.css, `.sheet`). Every page opens on a sheet, and on a phone the paper is often its
 * largest paint, but only the stylesheet names the tile: preloaded, the browser fetches it from the first bytes of HTML.
 * A <link> React hoists into <head>, not `preload()`, which only reaches the RSC payload of a prerendered shell.
 */
const PAPER_TEXTURE = "/textures/paper.webp";

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${body.variable} ${heading.variable} ${drama.variable} ${mono.variable} h-full`}>
      <body className="flex min-h-full flex-col">
        <link rel="preload" href={PAPER_TEXTURE} as="image" fetchPriority="high" />
        <TourProvider>
          <SiteHeader />
          <SiteAlert />
          <AdSlot slot="leaderboard" />
          {/* Takes no taps under a loading shuffle (`ShuffleDeck`), nor does the footer; the header stays in reach.
              A round with the docked bar sets the least height (globals.css). */}
          <div data-under-shroud className="page-column flex min-h-(--page-body-min-height,auto) flex-1 gap-6 pt-4 pb-10">
            <main className="min-w-0 flex-1">{children}</main>
            <AdSlot slot="rail" />
          </div>
          <SiteFooter />
          <PasteLimitBubble />
          <ClientErrorListener />
        </TourProvider>
        <PageViewCounts />
      </body>
    </html>
  );
}
