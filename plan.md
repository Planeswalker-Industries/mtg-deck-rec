# Admin dashboard plan

Status on 2026-12-04, branch `ccr-f1d5b610-6hrqc0`. Items 1–17 are committed and pushed; no PR.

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
9. **Public deck moderation:** a Public decks screen (public decks only; search by name, code or owner) with Rename and Make private, each audited (`admin.deck_rename` keeps the old name). `/privacy` says so.
   - **Open:** the owner can make a hidden deck public again. A hide that sticks needs a flag the owner can't clear.
10. **Trends:** `admin_daily_trends(days, mode)` (UTC days, at most 90). Home: sparklines on users, decks, journeys and new error kinds, a 30/90-day toggle, and a journey → took a suggestion → saved funnel (each step counted on its own). Accept rate screen: the rate per day with a crosshair and a table.
    - Errors are counted as new tickets per day: events are capped per ticket, so an event count undercounts.
    - Two-column home: not done. The sections are lists that read better full width, and the stats grid already has three columns.
11. **Error triage:** filters by level, source and area, sort by last seen or occurrences, pick and resolve many (`admin_resolve_error_tickets`), and mutes (`error_mutes`: an area, or one code in it) that keep recording but leave the alerts, the badge, the digest and the default list. An event's account links to its user page.
12. **Health screen** under Data:
    - the search API's readiness;
    - each index collection's documents against the catalog;
    - the queue and its oldest item;
    - the open `searchIndex.*` fallback tickets;
    - p50/p95 per recommendation route over 24 hours, 7 days or 30 days.

    The worker records the index state (`search_index_status`) after each drain or rebuild, because only it holds the admin key. Each `/api/recs/*` answer adds to an hourly histogram (`rec_latency_hourly`, kept 35 days), so a percentile reads as "at most" its bucket's bound.
13. **Settings screen** under Data, for `worker`, `scoring.weights` (only the weights), `rate_limits`, `serving_limits` and `admin_alerts`.
    - Each setting is a form built from its stored value: keys and value kinds are fixed, values are editable.
    - A zod schema per setting (`lib/admin/settings.ts`) checks values as you type and again on the server.
    - A review dialog lists each changed value before saving.
    - `admin_set_config(key, value, expected)` refuses a save over a value that changed since it was read, and audits `admin.settings` with the values before and after.
    - The scoring section warns that the `eval:holdout` gate isn't run here.
14. **Small additions:**
    - Users has a Banned only switch (`admin_list_users(p_banned_only)`, sent only when on).
    - Each report has "Errors around this report" (`admin_report_error_tickets`): tickets with an event on its page or from its sender, from an hour before to five minutes after. Each links to Error tickets filtered by its area; that list now takes `?area=`, `open=all` and `muted=all`.
    - "Refresh this page's cache" on each report, and a path form on Health (`POST /api/admin/revalidate`, `revalidatePath`).
15. **Safer account delete:**
    - The Edit page's toolbar is Save alone. Deleting lives in a "Delete this account" section under the form.
    - Its dialog wakes only once the account's email (its id when it has none) is typed out.
    - `DELETE /api/admin/users/:id` checks that `confirm` against the stored account before it deletes.
    - React Admin's own delete is refused.
    - Checked without deleting: the check script aborted every DELETE and never pressed the button.
16. **Crawl source filters from data:**
    - Deck crawls offers each crawl source that is on or has decks, and TopDeck on the same rule from its overview. Moxfield (off, no decks) drops out and TopDeck joins.
    - The list route accepts `topdeck`, one of the `crawl.decks` view's sources.
    - A TopDeck.gg credit shows whenever its decks are on screen.
17. **Cleanup:**
    - `ago()` and `tabular` live once, in `components/admin/format.ts`.
    - `data-provider.ts`'s header no longer says only tags and sync runs have their own endpoints: it names the React Admin resources and the screens that read their own routes. Its method groups are regrouped to match.

## Finish

- [x] Pushed to `ccr-f1d5b610-6hrqc0` after each item. No PR unless asked.

## Open

- A deck an admin made private can be made public again by its owner (item 9).
- The release must apply every `20261204*` migration on hosted (000100–001000). The VPS worker must be redeployed so it records the search index state (item 12).
