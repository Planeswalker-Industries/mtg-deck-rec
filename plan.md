# Admin dashboard plan

Status on 2026-12-04, branch `ccr-f1d5b610-6hrqc0`. Items 1–8 are committed.

## Done (committed)

1. **Latest sync runs in one request:** `admin_latest_sync_runs()`, `GET /api/admin/sync-runs/latest`.
2. **Users list counts only the page's rows:** `admin_list_users`.
3. **Auto-refresh:** the home polls while a run waits or runs.
4. **Crawls, Reports and Errors inside the SPA,** with a grouped menu and open-count badges.
5. **A crawl deck search reads decks only;** sources come from a separate request.
6. **Rate limit and admin check run in parallel** (`beginAdminRequest`).
7. **Email alerts and a daily digest:** `admin_alerts_*`, `dispatchAdminAlerts`, a worker call on each pass and a Vercel cron fallback.
   - **Production needs:** `WEB_APP_URL` and `REVALIDATE_SECRET` on the VPS worker, and Vercel crons switched back on.
8. **Audit log screen** under People, filtered by kind of action (a family ends in `.` or `_`, matched by prefix) and by account (actor or target), linked from each user page.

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
