# apps/web

Rules for the web app, on top of the root `CLAUDE.md`. `yarn lint` checks the mechanical bans (`eslint.config.mjs`); its message says what to do instead.

## Web (Next.js 16.3)

APIs differ from older versions. Read `node_modules/next/dist/docs/` before writing Next code.

- `cacheComponents: true`: request-time reads (`useSearchParams`, `params`, cookies) sit inside `<Suspense>`. Pair every `use cache` with `cacheLife`. `revalidateTag` takes a profile argument. `proxy.ts` replaces `middleware.ts`.
- `notFound()` or `redirect()` inside `<Suspense>` runs after the shell streamed (200, or a stranded loading page). Real 404s and redirects happen in `proxy.ts`.
- Recommendations (`POST /api/recs/{swap,add,cut,build,fix,upgrades,discover}`), swipe votes (`/api/votes`), rec events (`/api/rec-events`), step counts (`/api/steps`) and deck coverage (`/api/deck-coverage`) are Route Handlers because Server Actions dispatch serially; everything else is a Server Action.
- Cron routes are authorized by `CRON_SECRET` only.
- **Every failure opens an error ticket** (`/admin/errors`): on the server `logError` (`lib/server/error-log.ts`); in the browser `reportClientError` (`lib/client-error-report.ts`) for what only the browser sees. Give it a dotted `area`, the code and message the visitor got, and `context` of plain facts (sizes, ids, steps), never what the player typed or pasted. A refusal that isn't a bug (a rate limit, a blocked source) is `level: "warning"`; validation errors aren't logged.
- Production builds need a reachable Supabase. Keep build-time prerendering away from queries that grow with the catalog: the sitemaps (`/sitemap.xml` and its `/sitemap-*.xml` files, rewritten to `app/sitemaps/[file]`) are route handlers that wait for a request (`connection()`) for that reason.

## UI

Read [`docs/styleguide.md`](../../docs/styleguide.md) before any UI change: it is the one home for the look (theme, colour, type, surfaces, spacing, layers, motion), which primitive to use for what, and the copy and price rules. Update it in the same change as a new primitive or pattern; a ban a machine can catch goes in `eslint.config.mjs` instead.
