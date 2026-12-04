# Admin dashboard plan

Status on 2026-12-04, branch `ccr-f1d5b610-6hrqc0`. Items 1–7 are committed. Item 8 is half built and uncommitted in the working tree.

## Done (committed)

1. **Latest sync runs in one request:** `admin_latest_sync_runs()`, `GET /api/admin/sync-runs/latest`.
2. **Users list counts only the page's rows:** `admin_list_users`.
3. **Auto-refresh:** the home polls while a run waits or runs.
4. **Crawls, Reports and Errors inside the SPA,** with a grouped menu and open-count badges.
5. **A crawl deck search reads decks only;** sources come from a separate request.
6. **Rate limit and admin check run in parallel** (`beginAdminRequest`).
7. **Email alerts and a daily digest:** `admin_alerts_*`, `dispatchAdminAlerts`, a worker call on each pass and a Vercel cron fallback.
   - **Production needs:** `WEB_APP_URL` and `REVALIDATE_SECRET` on the VPS worker, and Vercel crons switched back on.

## 8. Audit log screen (in progress, uncommitted)

Already written:
- Migration `20261204000400_admin_audit_log.sql`, applied locally: three indexes and `admin_list_audit_log(p_action, p_user_id, p_before_id, p_limit)`.
  - A trailing dot in `p_action` selects a family of actions.
  - `p_user_id` matches the actor or `payload.user_id`.
  - Paging is keyset on `id`.
- Types, schema, `listAdminAuditLog`, `GET /api/admin/audit-log`, `getAuditLog` in the data provider.
- `components/admin/audit-log.tsx` (`AuditLogView`): an action filter and a `?user=` filter, both in the URL, plus a "More" button.

Still to do:
- [ ] `<Route path="/audit-log" element={<AuditLogView />} />` in `admin-app.tsx` `CustomRoutes`.
- [ ] A menu item under People in `admin-layout.tsx` (`ScrollText` icon).
- [ ] An "Audit log" link on `UserShow` to `/audit-log?user=<id>`.
- [ ] The user-filter chip shows the email only when the user is the actor; also look it up from `targetEmail`.
- [ ] Remove the `ACTION_LABEL` entries for actions that don't exist yet (`deck_hide`, `deck_rename`, `settings`); add them back with items 9 and 13. Check every label against the actions the code actually writes.
- [ ] SQL checks in `supabase/tests/admin-dashboard.sql`:
  - a non-admin is refused;
  - the family filter works;
  - the user filter matches the actor and the target;
  - keyset paging neither repeats nor skips a row.
- [ ] Add `/api/admin/audit-log` to `ADMIN_API` in `e2e/admin.spec.ts`.
- [ ] Run typecheck, lint, prettier on the new files, and the e2e admin spec; then commit.

## 9. Public deck moderation

- [ ] `admin_list_decks(search, public_only, before)`.
- [ ] `admin_hide_deck(id)` makes a deck private; `admin_rename_deck(id, name)`. Both are security definer and audited (`admin.deck_hide`, `admin.deck_rename`).
- [ ] A Decks screen: search, a public filter, and hide and rename with a confirm. Link each deck to its owner's user page.
- [ ] State in the UI that hiding a deck does not remove it from the aggregates.

## 10. Trends

- [ ] A daily series function covering signups, journeys started, accepts, saves and errors over the last 30 or 90 days.
- [ ] Home: sparklines beside each stat, and a journey → accept → save funnel.
- [ ] Accept rate over time on the Accept rate screen.
- [ ] Consider a two-column home on desktop.

## 11. Error triage

- [ ] Filters by level, source (server or client) and area; sort by last seen or by occurrences.
- [ ] Bulk resolve with checkboxes.
- [ ] Mute an area or code: it records events without alerting and hides them by default.
- [ ] An event's `userId` links to `/users/<id>/show`.

## 12. Search index and recommendation health

- [ ] Typesense: last `sync:typesense` run, document count against the catalog, the search API's health.
- [ ] How often `fromIndex` fell back to Postgres. Needs a counter or a warning ticket.
- [ ] Recommendation latency, p50 and p95 per route. Needs timing to be recorded.

## 13. Settings editor

- [ ] Edit, in `app_config`:
  - the worker schedule (T115);
  - scoring weights;
  - `rate_limits`;
  - `serving_limits`;
  - `admin_alerts`.
- [ ] Validate each with a zod schema per key; show a diff before saving.
- [ ] Every save goes through an audited `admin_set_config(key, value)` (`admin.settings`).

## 14. Small additions

- [ ] A banned-only filter on Users.
- [ ] A report links to the error tickets for its page and time.
- [ ] A "Revalidate this page" button that calls the revalidate route for a path.

## 15. Safer account delete

- [ ] Move Delete away from Save, into its own danger section at the bottom of the user page.
- [ ] Ask the admin to type the account's email to confirm.
- [ ] Never test account deletion.

## 16. Crawl source filters from data

- [ ] Build the source filter on the crawls screen from the sources endpoint, not a hardcoded list: drop moxfield and add TopDeck.

## 17. Cleanup

- [ ] Share one `tabular` and one `ago()` helper among the admin components.
- [ ] Fix the stale comment in `data-provider.ts`.

## Finish

- [ ] `git push -u origin ccr-f1d5b610-6hrqc0`. No PR unless asked.
