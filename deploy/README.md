# deploy

The search stack on the VPS, as **two independently deployed compose files**.

| Directory | What it runs | Faces the internet |
|---|---|---|
| [`typesense/`](typesense/) | Typesense | No — publishes no port at all |
| [`search-api/`](search-api/) | [`services/search-api`](../services/search-api) | Yes, behind a reverse proxy with TLS |

Two files rather than one because a managed panel treats one compose file as one application, and the two have
different lifecycles: the API is rebuilt whenever its Go code changes, while Typesense is a long-lived stateful
container you only touch to upgrade it.

## They meet on a shared network

**The Typesense stack creates it; the API stack joins it. Deploy Typesense first.** Nothing has to be created by
hand — a panel deploy cannot run `docker network create`, and requiring it is what produced

```
Could not attach to network mtg-search: network mtg-search not found
```

on a first deploy. Get the order wrong and the API refuses to start with `network mtg-search declared as external,
but could not be found`, which at least says what to do.

The Typesense service publishes the alias `typesense` on that network, which is the whole of
`TYPESENSE_URL=http://typesense:8108` in the API's environment.

**To use a network neither stack owns** — a panel's shared network, say — set `SEARCH_NETWORK` to its name and
`SEARCH_NETWORK_EXTERNAL=true` in **both** `.env` files. Then neither tries to create it and the order stops
mattering. Verified working on a network created separately. **On Dokploy this is the path to take** — see the
section below.

> Changing `SEARCH_NETWORK` on a stack that is already up needs `docker compose up -d --force-recreate`. Compose
> reuses a running container and leaves it on the old network, which looks like the API being healthy while
> `/v1/health` reports 503 — it is live, it just cannot see Typesense.

**Once the network exists the two are independent again.** Measured: stop the Typesense stack and the API keeps
running and stays *healthy* — its container probe asks liveness, not readiness — while `/v1/health` honestly returns
503 and the web app falls back to Postgres. Start Typesense again and it recovers on its own, with nothing to
restart.

## Secrets, each able to do less than the last

| Secret | Held by | Can |
|---|---|---|
| `TYPESENSE_ADMIN_KEY` | both stacks, never leaves the VPS | everything Typesense can do |
| `SEARCH_API_ADMIN_TOKEN` | the worker and the sync workflow | read and write the index |
| `SEARCH_API_TOKEN` | Vercel | read only |

`TYPESENSE_ADMIN_KEY` is the one duplicated value: it appears in both `.env` files, because Typesense is told to use
it and the API is told to present it. Changing it means changing it in both places and restarting both. The API
refuses to start if the two tokens match, or if any of the three is empty.

The **deck crawls** add three more to the search API,
all or nothing — with any of them empty the crawl endpoints answer 503 and search is unaffected:

| Secret | Held by | Can |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | the VPS, never Vercel | everything in the database — it bypasses RLS. Narrowing this to a dedicated role is open work (T043) |
| `SEARCH_API_CRON_TOKEN` | the VPS only (the search API and the worker) | trigger a scrape, read a crawl's status |
| `CRON_SECRET` | **Vercel only** | nothing here — it is what the web app's cron route (`/api/cron/admin-alerts`) checks on the way in; no cron route starts a crawl |

`SUPABASE_URL` goes beside them and is not a secret. `SEARCH_API_CRON_TOKEN` is the second duplicated value, for the
same reason as the Typesense key: the worker presents it, the search API checks it.

## Order to stand it up

```sh
cd deploy/typesense  && cp .env.example .env && $EDITOR .env && docker compose up -d   # creates the network
cd ../search-api     && cp .env.example .env && $EDITOR .env && docker compose up -d --build

curl http://127.0.0.1:8090/v1/health          # {"ok":true} — the stack works
curl https://<host>/v1/health                 # {"ok":true} — and the proxy routes to it
```

search-api publishes **127.0.0.1:8090** only. Keep the `127.0.0.1:` prefix: Docker's iptables rules bypass `ufw`, so
`0.0.0.0:8090` would be reachable from the internet whatever the firewall says. Put TLS in front of it with a proxy on
the host (Caddy: `search.example.com { reverse_proxy 127.0.0.1:8090 }`), or with Traefik through the labels the
compose file carries (`TRAEFIK_ENABLE=true`, `TRAEFIK_EXTERNAL=true`, `SEARCH_API_HOST`, and `TRAEFIK_NETWORK` if
Traefik's network has another name; both flags are needed). On a panel, use the section below instead.

### Build the index

Actions → **Search index** → *Run workflow* with **rebuild** ticked. Over the GitHub API (a fine-grained token with
Actions: read and write):

```
POST https://api.github.com/repos/Planeswalker-Industries/mtg-deck-rec/actions/workflows/search-index.yml/dispatches
{ "ref": "main", "inputs": { "rebuild": "true" } }
```

`"true"` is a string: `workflow_dispatch` inputs are strings over the API. A `204` means it started. The job checks out
`main` whichever `ref` starts it, so it always indexes with released code. Or by hand from a checkout of the released
commit:
`SEARCH_API_URL=https://<host> SEARCH_API_ADMIN_TOKEN=... yarn workspace @mtg/worker cli:hosted sync:typesense --rebuild`.

**Memory.** Typesense holds the whole index in RAM. The compose files default `TYPESENSE_MEM_LIMIT` to `4g`; a
value set in the app's environment wins over the default, so raise it there as the index grows. At `1g` a rebuild
runs out of memory. Measured on 2026-12-16, three weeks after the last `--rebuild`
(2026-11-25), with the nightly syncs in between: 35,125 cards, 5,700 commanders, 4,611 tags and 5,760,668
commander_cards documents. `/metrics.json` gave `typesense_memory_resident_bytes` 1.90 GB and
`typesense_memory_allocated_bytes` 1.38 GB; `docker stats` gave 1.83 GiB of the 4 GiB cap. commander_cards drives
the size and grows with the corpus. A `--rebuild` builds each new collection while the old one is still loaded, so
it peaks near twice the resident size (about 3.5 GiB now): keep the cap above twice the resident memory, and check
again after each rebuild.
To read the metrics without printing the key, run inside the container (the image has no curl):
`K=$(tr '\0' '\n' </proc/1/cmdline | sed -n 's/^--api-key=//p')`, then send a `GET /metrics.json` over bash
`/dev/tcp/127.0.0.1/8108` with an `X-TYPESENSE-API-KEY: $K` header.

### Point things at it

| Where | Variables |
|---|---|
| Vercel (Production **and** Preview) | `SEARCH_API_URL`, `SEARCH_API_TOKEN` |
| GitHub Actions secrets (the daily sync) | `SEARCH_API_URL`, `SEARCH_API_ADMIN_TOKEN` |
| The VPS worker | `SEARCH_API_URL`, `SEARCH_API_ADMIN_TOKEN` |
| `apps/worker/.env.hosted` | `SEARCH_API_URL`, `SEARCH_API_ADMIN_TOKEN` |

Unset anywhere is a working configuration: that side reads Postgres. **A generated `*.sslip.io` domain can change when
Dokploy recreates the service**; update every row when it does, or the stale ones get the proxy's plain
`404 page not found`.

### Keeping it in step

Triggers write each changed document's key into `public.search_index_queue`; nothing in Postgres talks to Typesense.
The queue drains after each finished sync (`finishRun`), in the daily workflow, and by hand with
`cli:hosted sync:typesense`. Nothing in the index is a source of truth, so there are no backups: losing it costs one
`--rebuild`.

Each `--rebuild`, and each drain that re-points a lost alias, ends with an internal Typesense snapshot
(`POST /v1/admin/snapshot`, never with a `snapshot_path`), so a restart restores the new aliases instead of replaying
them from the log. A failed snapshot is a `worker.search.snapshot_failed` warning on `/admin/errors`, never a failed
job; Typesense still takes its own hourly one.

| Situation | Do |
|---|---|
| Queue growing, not draining | Run the **Search index** workflow without *rebuild* (or `cli:hosted sync:typesense`) and read the error. It stops rather than looping. |
| Results stale or wrong | `--rebuild`. Safe any time: it builds a versioned collection and moves the alias only when complete. |
| A field added in `@mtg/core/search` | `--rebuild`; a drain cannot add a field. |
| Disk or memory filling up | `--rebuild` drops every stale collection version. `GET /collections` should show exactly four. |
| Upgrading Typesense | Bump the tag in `deploy/typesense/docker-compose.yml`, `docker compose up -d`, then `--rebuild`. |
| `502` from the API, both containers healthy | Typesense answered with an error; `docker compose logs search-api` names it. |
| An alias is missing (`GET /v1/admin/aliases/<name>` answers `null`; reads of that collection 502) | Run `cli:hosted sync:typesense`: the drain points it at the version with the most documents and opens a `worker.search.alias_repaired` ticket. The versions it didn't pick stay until the next `--rebuild`. |
| The API won't start | It refuses an empty key or token, or two identical tokens, and says which. |
| The index is empty after a redeploy | A re-cloned repo replaced the `./data` bind mount. Set `TYPESENSE_DATA_DIR` outside the clone, then `--rebuild`. |
| The VPS is down | Nothing breaks: every read falls back to Postgres. Rebuild when it's back. |

Checks: `yarn workspace @mtg/web tsx scripts/search-index-check.ts` (the app survives a broken index) and
`yarn workspace @mtg/web tsx --env-file=.env.local scripts/search-parity-check.ts` (the index agrees with Postgres).

## On Dokploy: use `deploy/dokploy/`

Dokploy runs each compose file as its own project — `docker compose -p <app> -f <path> up -d --build` — with
Traefik under Swarm. [`deploy/dokploy/`](dokploy/) holds a file per app, shaped for exactly that:

| Dokploy app | Compose path | Variables to set | Domain |
|---|---|---|---|
| Typesense | `deploy/dokploy/typesense.yml` | `TYPESENSE_ADMIN_KEY` | none |
| search API | `deploy/dokploy/search-api.yml` | `TYPESENSE_ADMIN_KEY` (same value), `SEARCH_API_TOKEN`, `SEARCH_API_ADMIN_TOKEN`, and for the deck crawls `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SEARCH_API_CRON_TOKEN` | yes, container port **8080** |
| worker | `deploy/dokploy/worker.yml` | `DATABASE_URL` (Supabase's session pooler), `SEARCH_API_CRON_TOKEN`, `SEARCH_API_ADMIN_TOKEN`, `WEB_APP_URL`, `REVALIDATE_SECRET`, `TOPDECK_API_KEY` | none |

They differ from the generic files above in three ways, each answering something a panel got wrong:

**The shared network is hardcoded to `dokploy-network`, not built from variables.** Compose interpolates the
`networks:` block from a `.env` *beside the compose file* or from the shell — **not** from a `.env` at the repo
root. Measured:

| Where `SEARCH_NETWORK` was set | Reached `networks:`? |
|---|---|
| `.env` at the repo root | **No** — silently stayed at the default |
| `.env` beside the compose file | Yes |
| Shell variable | Yes |

A variable that does not land in the right place leaves the network at its default and the deploy fails with
`Could not attach to network mtg-search: network mtg-search not found`. These files have no variable there to get
wrong.

**The data directory defaults to `/var/lib/mtg-typesense`**, outside the clone. Dokploy re-clones the repo on every
deploy, so a bind mount inside it would take the index with it — recoverable with `sync:typesense --rebuild`, but a
slow surprise.

**There are no Traefik labels**, so nothing of ours can win a label merge and leave the panel's domain without a
router. Add the domain in Dokploy against the search-api app, service `search-api`, container port **8080**.

### When the panel's domain does not produce a router

Symptom: the app deploys and is healthy, but the hostname answers `404 page not found` behind a
`CN=TRAEFIK DEFAULT CERT`. Those are **one problem, not two** — Traefik only requests a certificate for a hostname
it has a router for, so both say the same thing: no router exists.

Check whether the panel wrote any labels at all, on the VPS:

```sh
docker inspect search-api --format '{{json .Config.Labels}}' | tr ',' '\n' | grep traefik
```

Nothing back means the panel's domain never reached this container — most often because a Compose app needs the
domain pointed at a **service name** (`search-api`) and a container port (`8080`), not just a hostname.

If that cannot be made to work, [`search-api-traefik.yml`](dokploy/search-api-traefik.yml) is the same container
carrying our own router labels. Point the app's compose path at it, set `SEARCH_API_HOST` and
`TRAEFIK_CERT_RESOLVER`, and **remove the domain from the panel for that app** so two routers do not compete for one
hostname.

Either way, this is the command that tells you which half is broken:

```sh
curl 127.0.0.1:8090/v1/health    # on the box: {"ok":true} means only the routing is wrong
```

### Pointing the apps at these files

Merging a change that adds these files does not move an existing app onto them — **the compose path is a setting in
the panel**, and an app created earlier keeps pointing at whatever it was given. If a deploy still fails with
`network mtg-search not found` after these files exist, that is the reason: `mtg-search` is the default in
`deploy/search-api/docker-compose.yml`, so the app is still on the old path. Change it to
`deploy/dokploy/search-api.yml` (and `deploy/dokploy/typesense.yml` for the other app) in the app's settings, then
redeploy.

### If a deploy still cannot find the network

Check what compose actually resolved, on the VPS:

```sh
cd /etc/dokploy/compose/<app>/code
docker compose -p <app> -f ./deploy/dokploy/search-api.yml config | grep -A3 '^networks:'
```

It should say `name: dokploy-network`. Confirm that is what Dokploy calls it — `docker network ls | grep dokploy` —
and if not, the name is the one literal in these two files to change.

## Ports

Only one port here can collide with anything: **`SEARCH_API_PORT`**, the host port search-api publishes on loopback
(8090 by default). Change it in `deploy/search-api/.env` if something else on the VPS already has it.

Everything else is inside a container, where it cannot conflict with a host service or with another container
whatever either of them uses — Typesense's 8108 and search-api's `SEARCH_API_CONTAINER_PORT` (8080 by default).
Changing the latter carries the Traefik label and the health probe with it, so a panel asking "which container
port?" wants whatever you set there.

Typesense publishes nothing at all, so it takes no host port.

## Local development is one file, not two

[`docker-compose.search.yml`](../docker-compose.search.yml) at the repo root runs both services together on
56325 and 56326. There is no panel to satisfy on a laptop and you always want both, so one `up` is the right shape
there — the split exists for how the VPS deploys, not for how the stack works. After
`cli sync:typesense --rebuild`, set `SEARCH_API_URL=http://localhost:56326` and `SEARCH_API_TOKEN=mtg-local-read` in
`apps/web/.env.local`; leave them out to work against Postgres alone, as CI does.

## The worker

[`worker/`](worker/) (and [`dokploy/worker.yml`](dokploy/worker.yml)) runs `apps/worker` as one long-running
`cli serve` (T066). Each pass, every `pollSeconds`, it does the following:

- serves deck lookups through the crawl;
- starts each source's daily crawl;
- collates the raw sources;
- rebuilds the corpus stats when `corpus.decks` changed;
- fetches EDHREC weekly.

The schedule is `app_config.worker` in the database, so changing it needs no redeploy. Deploy it after the search API,
which it reaches as `search-api` on the shared network. It publishes no port.

```sh
cd deploy/worker && cp .env.example .env && $EDITOR .env && docker compose up -d --build
docker compose logs -f worker              # "worker: serving", then a started and a done line per rebuild
docker compose run --rm worker collate     # any other worker command, one off, in the same image
```

`DATABASE_URL` must be Supabase's **session** pooler: the jobs stage rows in temp tables, which the transaction
pooler drops between statements. The deck tool shows the collector online while the worker's heartbeat
(`worker_status`) is under 30 s old.

### Memory

The container is capped at `WORKER_MEM_LIMIT` (3g) and Node's heap at `WORKER_HEAP_MB` (1792). The largest duty is
the weekly global pair count: over 212,606 decks (2026-10-23) it needed about 1.3 GB of heap, and its count of every
card pair is a further typed array outside the heap (22,583 cards in 50 or more decks: about 1 GB). That array grows
with the square of the card count, so the need grows as the corpus does. If the logs show `heap out of memory`, raise
both variables together and keep the container limit at least 1.2 GB above the heap.

**EASE models (T125).** `precompute-ease` fits one model per commander with at least `minDecks` decks and one per
colour identity (`app_config.ease`). Once `scheduled` is true the worker refreshes them every `refreshDays`, in the
background slot it shares with the global pair count, so the two never run together. Measured on the dev PC on
2026-12-16 with two fit workers (`MAX_FIT_WORKERS`), over 3,437 models from 497,140 decks: a full refit (a `generation`
bump) took about 18 minutes and peaked at 516 MiB for the whole process; a check with nothing changed took about 30 s.
Expect both to take longer on the VPS and over the pooler. The weights take about 700 MB in `ease_weights` (2.3 million
rows). A refit writes only the rows whose bytes changed. A stop takes effect between models, and the models it didn't
reach stay due for the next run; Ctrl-C on `cli precompute-ease` stops the same way.

### Deploy checklist (Dokploy)

1. **The search API runs with its crawl secrets.** On the VPS, `curl 127.0.0.1:8090/v1/health` answers
   `{"ok":true}`, and the search-api app has `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `SEARCH_API_CRON_TOKEN`.
2. **There is room.** `free -h` and `docker stats --no-stream` on the VPS: the worker may take up to 3 GB, beside
   Typesense's cap (`TYPESENSE_MEM_LIMIT`: 4 GB by default, more if the app's environment sets it).
3. **Create a Compose app** for the repo, branch `main`, compose path `deploy/dokploy/worker.yml`. Add no domain.
4. **Set its environment:**

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | Supabase → Connect → **Session pooler** (port 5432), the same string as the GitHub secret the daily sync uses |
   | `SEARCH_API_CRON_TOKEN` | the same value as on the search-api app |
   | `SEARCH_API_ADMIN_TOKEN` | the same value as on the search-api app |
   | `WEB_APP_URL` | `https://www.spellchasm.com` |
   | `REVALIDATE_SECRET` | the web app's `REVALIDATE_SECRET` in Vercel (Production) |

   `SEARCH_API_URL` defaults to `http://search-api:8080`, the search API on the same server. When the worker runs on
   another server than the search API, set it to the search API's public https URL. Leave `WORKER_MEM_LIMIT` and
   `WORKER_HEAP_MB` unset unless the defaults above need changing.
5. **Deploy, and read the logs.** The first line is `worker: serving`. The first pass then does several things:
   - serves the queued deck lookups;
   - collates and rebuilds the commanders whose decks changed;
   - counts the global pairs (last run 2026-10-07);
   - starts the first EDHREC fetch, which runs in the background for hours;
   - rebuilds substitute lists two minutes at a time between lookups.
6. **Check it on hosted** (Claude can, with the read-only role):
   - `select heartbeat_at from public.worker_status` is under 30 s old;
   - `public.commander_requests` leave `queued`;
   - `public.sync_runs` shows `precompute_global_pairs` succeeded and `edhrec_pages` running, then succeeded;
   - after the daily sync loads `spellbook.*` (10:23 UTC), the next collation fills the combo pieces.
7. **Watch memory during the global pair count:** `docker stats mtg-worker --no-stream`. See *Memory* above if it
   runs out.

The worker redeploys when a merge to `main` changes what its image is built from: `.github/workflows/worker-deploy.yml`
lists the paths and calls the Dokploy app's deploy webhook (the app's own Watch Paths stay empty). The search API
redeploys the same way through `search-api-deploy.yml`. A merge that touches neither list redeploys nothing. A stop lets the duty in hand finish within 45 s; past that the
worker closes the runs it has open as `abandoned` and exits, before Docker's 60 s kill. The schedule
is read from the database, so a restarted worker neither repeats nor skips work, and an interrupted EDHREC fetch is
retried after `retryHours`. Only the worker starts a crawl: Vercel's cron (`apps/web/vercel.json`) runs
`/api/cron/admin-alerts` and nothing else.
