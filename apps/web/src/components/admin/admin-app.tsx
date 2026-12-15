"use client";

import { Admin, CustomRoutes, Resource } from "react-admin";
import { BrowserRouter, Route } from "react-router-dom";
import { Percent, RefreshCw, ShieldCheck, Tags, Users } from "lucide-react";
import { AdminLayout } from "./admin-layout";
import { adminTheme } from "./theme";
import { createAdminAuthProvider } from "./auth-provider";
import { AcceptRateList } from "./accept-rates";
import { AdminHome } from "./home";
import { adminDataProvider } from "./data-provider";
import { SyncRunList, SyncRunShow } from "./sync-runs";
import { TagEdit, TagList } from "./tags";
import { PlatformAdminList, UserEdit, UserList, UserShow } from "./users";
import { menuIcon } from "./menu-icon";
import { CrawlsView } from "./crawls-view";
import { ErrorsView } from "./errors-view";
import { ReportsView } from "./reports-view";
import { AuditLogView } from "./audit-log";
import { DecksView } from "./decks-view";
import { HealthView } from "./health-view";
import { SettingsView } from "./settings-view";
import { GameChangersView } from "./game-changers-view";
import { BuildExplainerView } from "./build-explainer-view";
import { TicketsView } from "./tickets-view";

/** Each screen's menu icon, made once so React Admin is handed the same component on every render. */
const USERS_ICON = menuIcon(Users);
const ADMINS_ICON = menuIcon(ShieldCheck);
const TAGS_ICON = menuIcon(Tags);
const SYNC_RUNS_ICON = menuIcon(RefreshCw);
const ACCEPT_RATES_ICON = menuIcon(Percent);

/**
 * The admin single-page app.
 *
 * It is Material UI in a site that is otherwise shadcn and Tailwind, but it is not a different-looking product:
 * `theme.ts` restates the site's paper theme (the dark bar on the walnut, the paper sheet, espresso for what can be
 * pressed, the site's faces) as a Material UI theme, so the components React Admin brings are dressed in it. No dark
 * theme is offered, like the rest of the site.
 *
 * The <BrowserRouter> is load-bearing, not decoration. Left to itself React Admin builds a *hash* router, where
 * `basename` has nothing to apply to and every screen resolves to nothing at all — /admin renders an empty page. It
 * only skips building one when it finds a router already in context, so providing the browser router here is what
 * gives the admin area real paths (/admin/users/<id>), which the catch-all route and the proxy's 404 both expect.
 *
 * The basename goes on the router and nowhere else. <Admin basename> is for the case where React Admin is *not*
 * given a router; passing both prefixes every link twice (/admin/admin/users).
 */

export interface AdminAppProps {
  userId: string;
  email: string | null;
}

export default function AdminApp({ userId, email }: AdminAppProps) {
  return (
    <BrowserRouter basename="/admin">
      <Admin
        title="Spell Chasm admin"
        dataProvider={adminDataProvider}
        authProvider={createAdminAuthProvider({ id: userId, fullName: email ?? undefined })}
        layout={AdminLayout}
        dashboard={AdminHome}
        theme={adminTheme}
        darkTheme={null}
        disableTelemetry
      >
        <Resource
          name="users"
          list={UserList}
          show={UserShow}
          edit={UserEdit}
          icon={USERS_ICON}
          recordRepresentation={(record) => record.email ?? record.displayName ?? record.id}
          options={{ label: "Users" }}
        />
        {/* The same records, filtered to the people who can reach this area. Read-only: granting and revoking is an
            edit to the user, so there is one place where it happens. */}
        <Resource name="platform-admins" list={PlatformAdminList} icon={ADMINS_ICON} options={{ label: "Platform admins" }} />
        {/* The kill switch for Tagger tags: switching one off takes it out of recommendations. */}
        <Resource
          name="tags"
          list={TagList}
          edit={TagEdit}
          icon={TAGS_ICON}
          recordRepresentation={(record) => record.label ?? record.id}
          options={{ label: "Tags" }}
        />
        {/* The worker's run history, read-only. */}
        <Resource name="sync-runs" list={SyncRunList} show={SyncRunShow} icon={SYNC_RUNS_ICON} options={{ label: "Sync runs" }} />
        {/* How often suggestions shown in the deck tool are taken, per list and place (T065), read-only. */}
        <Resource name="accept-rates" list={AcceptRateList} icon={ACCEPT_RATES_ICON} options={{ label: "Accept rate" }} />
        {/* Screens that are not resources: read and worked through rather than administered as tables. They are routes
            of this app all the same, so the menu, the cache and the frame stay while moving between them. */}
        <CustomRoutes>
          <Route path="/reports" element={<ReportsView />} />
          <Route path="/errors" element={<ErrorsView />} />
          <Route path="/crawls" element={<CrawlsView />} />
          <Route path="/audit-log" element={<AuditLogView />} />
          <Route path="/public-decks" element={<DecksView />} />
          <Route path="/health" element={<HealthView />} />
          <Route path="/settings" element={<SettingsView />} />
          <Route path="/game-changers" element={<GameChangersView />} />
          <Route path="/how-build-works" element={<BuildExplainerView />} />
          <Route path="/tickets" element={<TicketsView />} />
        </CustomRoutes>
      </Admin>
    </BrowserRouter>
  );
}
