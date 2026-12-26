"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { usePathname, useSearchParams as useSiteSearch } from "next/navigation";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { Frame } from "./console/frame";
import { Notices } from "./console/notices";
import { AcceptRatesView } from "./accept-rates-view";
import { AccountsView } from "./accounts-view";
import { AuditLogView } from "./audit-log-view";
import { BuildExplainerView } from "./build-explainer-view";
import { DeckView } from "./deck-view";
import { DecksView } from "./decks-view";
import { ErrorsView } from "./errors-view";
import { GameChangersView } from "./game-changers-view";
import { JobsView } from "./jobs-view";
import { OverviewView } from "./overview-view";
import { ReportsView } from "./reports-view";
import { SettingsView } from "./settings-view";
import { SourcesView } from "./sources-view";
import { SpeedView } from "./speed-view";
import { TagsView } from "./tags-view";
import { TicketsView } from "./tickets-view";

const BASE = "/admin";
/** Enough for a blip; a read that times out waits twice, not four times, before it says so. */
const READ_RETRIES = 1;

/**
 * The admin single-page app: its own router under /admin (real paths, which the catch-all route serves), its own query
 * cache, and the console around every screen. An open record is part of the path, so it can be linked to and Back closes
 * it. Paths from before the console still lead where they did: emails, the audit log and old tabs hold them.
 */
export default function AdminApp() {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: READ_RETRIES } } }));
  return (
    <QueryClientProvider client={queries}>
      {/* No transitions: the address and the search box that wrote it must change in one render. */}
      <BrowserRouter basename={BASE} useTransitions={false}>
        <FollowSiteLinks />
        <Notices>
          <Frame>
            <Routes>
              <Route path="/" element={<OverviewView />} />
              <Route path="/errors/:id?" element={<ErrorsView />} />
              <Route path="/reports/:id?" element={<ReportsView />} />
              <Route path="/sync-runs/:id?/:show?" element={<JobsView />} />
              <Route path="/crawls/:id?" element={<SourcesView />} />
              <Route path="/health" element={<SpeedView />} />
              <Route path="/users/:id?/:show?/:tab?" element={<AccountsView />} />
              <Route path="/decks" element={<DecksView />} />
              <Route path="/decks/:id" element={<DeckView />} />
              <Route path="/audit-log" element={<AuditLogView />} />
              <Route path="/accept-rates" element={<AcceptRatesView />} />
              <Route path="/tags/:id?" element={<TagsView />} />
              <Route path="/game-changers" element={<GameChangersView />} />
              <Route path="/how-build-works" element={<BuildExplainerView />} />
              <Route path="/settings/:key?" element={<SettingsView />} />
              <Route path="/tickets/:id?" element={<TicketsView />} />
              <Route path="/platform-admins/*" element={<Navigate to="/users?show=admins" replace />} />
              <Route path="/public-decks" element={<Navigate to="/decks" replace />} />
              <Route path="*" element={<Elsewhere />} />
            </Routes>
          </Frame>
        </Notices>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

/**
 * Follows the site's own links into the console (the header's Admin, its error and report counts). Next moves those with
 * `history.pushState`, which this router never hears, so without this the address would change and the screen would not.
 */
function FollowSiteLinks() {
  const site = `${usePathname()}?${useSiteSearch().toString()}`;
  const here = useLocation();
  const navigate = useNavigate();
  // The address bar decides, not Next's own path: that one follows the console's moves a moment late, and answering it
  // could undo the newer of two quick ones.
  const follow = useEffectEvent(() => {
    const { pathname, search } = window.location;
    if (pathname !== BASE && !pathname.startsWith(`${BASE}/`)) return;
    const to = pathname.slice(BASE.length) || "/";
    if (to !== here.pathname || search !== here.search) void navigate({ pathname: to, search }, { replace: true });
  });
  useEffect(() => follow(), [site]);
  return null;
}

/** A path no screen answers: the overview, rather than an empty console. */
function Elsewhere() {
  return <Navigate to="/" replace />;
}
