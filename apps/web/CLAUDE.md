# apps/web

- Next.js 16.3 differs from older versions: read `node_modules/next/dist/docs/` before writing Next code.
- `notFound()` and `redirect()` inside `<Suspense>` run after the shell has streamed (a 200). Real 404s and redirects happen in `proxy.ts`.
- What a player posts while playing (recommendations, votes, counts) is a Route Handler, because Server Actions run one at a time and a Save would wait behind them.
- A page or sitemap whose query grows with the catalog waits for a request (`await connection()`), or the build runs it.
- Every failure opens a ticket: `logError` on the server, `reportClientError` in the browser. `context` holds plain facts (sizes, ids, steps), never what the player typed or pasted. A refusal that isn't a bug is `level: "warning"`.
- Before any UI change, read [`docs/styleguide.md`](../../docs/styleguide.md).
