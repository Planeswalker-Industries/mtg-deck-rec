# Open tasks

Open work, most important first: the order is the priority. A ticket holds only what is left to do. No checked boxes, state snapshots or history: git has those. A closed ticket becomes one sentence in [`tasks_closed.md`](tasks_closed.md). Ids are never reused; the next new id is T152. The admin panel's Tickets screen (`/admin/tickets`) reads both files, so keep the shapes below.

- **Now**: in progress or next up.
- **Next**: ready, after Now.
- **Waiting**: blocked on someone outside the project, or shelved by the owner; each says what unblocks it.
- **Later**: one line each (`- **Tnnn** …`); write a full ticket when one starts.

A ticket is a `### Tnnn: Title` heading, one line `Area · note`, then what is left as `- [ ]` items or a short paragraph.

## Now

### T125: EASE in Add, Swap and Fix

Scoring · Code merged switched off (`app_config.ease.enabled` false); the owner's release steps follow the local runbook `X:/mtg_proj/hosted-sync/t125-runbook.md`

- [ ] Hosted backfill: confirm migration `20261217000200` reached hosted, then `cli:hosted precompute-ease` from the main checkout (Claude watches read-only)
- [ ] Activation: latency check, the v4 row's SQL, `ease.enabled: true`, revalidate `recs`
- [ ] Production check: Gwen Stacy and Rin and Seri at bracket 3 with the ManaBox collection match the local v4 arm (`t146-add-diagnostic.ts`), then the 24-hour watch
- [ ] `ease.scheduled: true` for the VPS worker's monthly refresh
- [ ] Once `20261217000200` is on hosted: let Cuts' `serving_deck_affinity` read skip `deck_ease_payload` (it carries up to 280 KB of rows Cuts ignore for a colour-model deck, about 7 ms); a new argument before then breaks previews on `main`'s schema

### T123: Owner chores

Ops · Owner only: dashboards, superuser and the owner's own files · Absorbs T049, T103 and the open steps of T033, T041 and T105

- [ ] Google's account chooser says "Spell Chasm": verify `spellchasm.com` in Google Search Console as a Domain property (DNS TXT at Namecheap), then Google Auth Platform → Branding (name, logo, home page and privacy URLs on `https://www.spellchasm.com`, authorized domain `spellchasm.com`) and submit it for verification
- [ ] Vercel usage since PR #245 (2026-11-24): `vercel usage --scope steve-briscoes-projects --from 2026-11-24 --to 2026-11-27 --breakdown daily` against 2026-11-23 (FDT $2.08, FOT $1.11; that baseline includes AhrefsBot, blocked since 2026-11-24); if FDT is still high, `vercel metrics vercel.request.fdt_total_bytes -a sum --group-by route`
- [ ] Reply to feedback report 2 ("my collection won't import") from `/admin/reports`: not reproduced, and their four replace imports since have saved (T027)
- [ ] `vacuum full` on hosted `printings` (166 MB against 56 MB locally) and `search_index_queue` (199 MB with no rows) at a quiet time, since it locks the table; note the sizes before and after (database 3,305 MB on 2026-10-20)
- [ ] Re-export the How it works MP4s in `apps/web/public/home` with `-movflags +faststart -an` (each has its index at the end and an empty audio track, so Safari reads the end of the file first); `-an` on the WebMs too
- [ ] `EMAIL_FROM` and `MAILPIT_URL=http://127.0.0.1:56324` in `apps/web/.env.local`, so the reply test in `e2e/feedback.spec.ts` runs instead of skipping

## Next

### T147: Colour sources per bracket group

Scoring · Found by T143 (2026-12-16) · With band targets on, bracket 5 cEDH aims at fewer lands and basics but keeps every group's colour-source minimums, so 26 of the 31 checklist lines worse by 2+ builds were colour sources at 5 cEDH (worst: ManaBox, White sources 18 → 12 of 25)

- [ ] Colour-source minimums read the asked group's land count (or the group's own sources), behind the band-targets switch, judged by the Build checklist

### T149: Pair gate on a confidence bound

Scoring · Owner, 2026-12-16 · Gwen's bracket 4 build from a collection brings back Doc Ock's Henchmen: only 1 of her roughly 65 bracket 4+ decks plays it, which is 1.53% against `pairGatePlayedMin` 0.01; at bracket 3 the same deck is 0.98% and blocked

- [ ] Gate on a confidence bound of the share (one deck in 65 fails, 3 or 4 pass) rather than the raw share, behind a switch, judged by the rebuild test and a blind review as T145 was. Apply the same rule to Add's gate

### T130: Combos at 100 cards

Deck journey · Owner, 2026-12-09: Combos stays when the deck is full; adding a combo card then needs a card to come out

- [ ] **Add Combo at 100:** the buttons are disabled with "no room" (`combos-phase.tsx`). Owner picked an app suggestion: pressing it opens a pair like Fix's, the combo card in and the best card to take out (Fix's engine: the weakest card that keeps every Deck stats line in range, never a piece of a combo the deck holds), ‹ › to browse other cards to take out, ✕ to cancel. One Undo step, like a swap
- [ ] **Full decks never reach Combos:** a deck that starts at 100 has no Add step, so Combos (inside Add) is never shown. Give full decks a way in (e.g. from Fix or Swap)
- [ ] Add reaching 100 moves on to Combos by itself (budget-sync branch); check that hand-off once the above lands

### T135: Rec events log Build's picks as accepted

Recommendations · Owner, 2026-12-09: the app logs every card of a prebuilt deck as accepted, so add, swap and Fix accept rates can't be read; automated picks are never to be logged, only a player's own choices

- [ ] Find where a built or prebuilt deck's cards are recorded as accepted (`record_rec_event` callers) and stop it; check that swipes, swaps and Fix moves still log the player's choices
- [ ] Mark or clear the wrongly logged rows so accept rates read true (a schema or data change, owner approval)

### T128: "Why this card" on learned scores

Recommendations · Found 2026-12-07 reviewing zero-weight score inputs; display only, totals and ranking unchanged

`learnedAddBreakdown` (`learned-adds.ts`) shows a component when its features pushed the card above the fit's average candidate, and stores the card's total in that component rather than the component's own value.

- [ ] **Staple row reads backwards:** the fitted staple weight is negative (v2 −0.018, v3 −0.013), so "Widely printed: turns up in a lot of precons and reprints" shows on cards printed *less* than average (staple score under 0.243); checked with hosted's v2 row. Put the raw staple score in `components.staple` at weight 0 and give staple no row (`FEATURE_COMPONENT['staple score']` null)
- [ ] **Staple tie-break reversed:** `byStaple` (`rank.ts`) reads `components.staple`, which on learned scores is the total or null, so exact ties put the less-printed card first in adds, builds and the journey (`use-deck-journey.ts`); the fix above fixes it
- [ ] Unit tests on the breakdown with a negative-weight feature: no row for it, the raw staple score kept, `byStaple` puts the wider staple first

### T068: Recommendation latency

Backend / Performance · Absorbs T039

2026-10-07: adds 212/243 → 306/400 ms at p50/p95; card pairs cost most, `serving_deck_affinity` 174 ms and 253 KB for an add.

- [ ] Skip the card-pairs read for cuts while `affinity.lowAffinityCuts` is off, and for swaps while their `deck` weight is 0
- [ ] Compare Fix's hosted p95 with Add's (locally Fix runs within about 10% of Add and sends about 30 KB gzipped)
- [ ] The deck tool still asks for cuts on every analysis; only a deck over 100 has a Cut step, so a deck at or under 100 can skip that read
- [ ] Skip `serving_commander_profile` while `skeleton.edhrecPrior` is off
- [ ] The swap ladder's slot rung reads every legal card when there is no collection: about 300 ms locally for a card with no tags (Doc Ock, Sinister Scientist), cached for hours; an index or a stored card category would bring it down
- [ ] Send an add only the pairs that point at its pool and neighbours, each card's row once; or cache each card's corpus pairs for days
- [ ] Votes off the Server Action queue: every swipe's `castVote` and the 2 s `getCommanderRequest` poll delay Finish's Save. `POST /api/votes` with the `vote` rate-limit bucket and `castVoteInputSchema`, after `recs-route.ts` (the contract doesn't change); decide whether the poll moves too; measure Finish's Save after a fast Swap sitting, before and after

### T081: Database storage and hygiene

Database · 8 GB disk · Absorbs T030 and T067

- [ ] `card_substitutes` is 1.15 GB (15.7M rows): one row per card with id and similarity arrays is about a tenth, and the depth (220) no longer binds
- [ ] `rec_events` retention: the owner picks a period, `/privacy` says it, a worker job purges
- [ ] The global pair count peaks at about 1.1 GB locally and grows with the corpus: count in row blocks with a bounded top list per card, or raise `globalMinDecks`
- [ ] Drop the retired rec functions: a migration drops `rec_add_candidates` (both overloads), `rec_swap_candidates`, `rec_card_roles`, `log_rec_timeout`, `rec_timeouts` and the `app_config.recs` row, and `supabase/tests/serving.sql` checks they're gone (no rollback to before PR #140 is wanted)
- [ ] Invalid commander-pair keys: `commander_keys` rows that aren't a legal pair and have no `commander_stats` row render empty commander pages; delete them or mark them missing for pages and `proxy.ts`, writing only those rows, and stop `aggregate:corpus` creating them

### T051: Test gaps

Testing · Absorbs T015

- [ ] `analyzeDeck` in `deck-journey.spec.ts` waits for the recommendations or the lookup sheet before dismissing (Chulane has no local corpus, so the sheet opens late and blocks the page); the specs pass with `E2E_LOCAL_DATA=1` and in CI
- [ ] SQL tests for collection imports, after `supabase/tests/saved-decks.sql`: an owner reads and deletes only their own rows; `start_collection_import`, `save_collection_rows`, `commit_collection_import` (merge and replace); the limits `maxImportRows`, `maxEntries`, `maxOpenImports`

### T043: A crawl database role that is not `service_role`

Security

The search API on the VPS holds `SUPABASE_SERVICE_ROLE_KEY`, which bypasses RLS everywhere (`auth` included), in the process that serves public endpoints.

- [ ] A Postgres role with execute on the `crawl_*` functions only (`20260922000300_deck_crawl_corpus.sql`), and a JWT minted for it (Supabase's secret keys all map to `service_role`) replacing the key (`services/search-api/internal/config/config.go`)
- [ ] `TestLiveStoreRoundTrip` passes with the role, and a direct table read with it is refused
- [ ] The secrets table in `deploy/README.md` updated

### T028: Index public deck pages

Product / SEO · Decided (owner, 2026-10-20): public decks are indexed, behind a name filter

Deck pages are `noindex` today (`robots` in `apps/web/src/app/decks/[commander]/[code]/page.tsx`) because deck names are user-written. Only public decks can be indexed: `loadDeckPage` returns null for missing and not-permitted decks alike, and `proxy.ts` 404s both.

- [ ] A name filter: a deck whose name fails it stays `noindex` and out of the sitemap
- [ ] Other public decks drop `noindex` and join `apps/web/src/app/sitemap.ts`, at today's `/decks/[commander]/[code]` URLs
- [ ] The sitemap's deck list stays off build-time queries that grow with the catalog

### T115: Worker settings editable from the admin panel

Admin · Owner request 2026-12-02

Every worker's settings (`app_config.worker`, `app_config.topdeck`, `app_config.edhrec`, the crawl's pace) editable from the admin home instead of SQL, validated by the same zod schemas the worker reads, audited, platform admins only.

## Waiting

### T044: Moxfield crawl access

Data · Waiting on Moxfield to grant a path

The adapter (`services/search-api/internal/moxfield/`) is built and seeded disabled after Cloudflare's 403 from the VPS (2026-09-22). A block is obeyed, not worked around.

- [ ] Moxfield grants a path, a VPS probe returns 2xx, the parsers are pinned to live fixtures, and `disabled` is cleared

### T034: Lazy rendering for large collections

Frontend / Performance · Tabled (owner, 2026-09-21) until real collections grow

`/collection` renders every card in every open group (`collection-view.tsx`, `pocket-grid.tsx`): 729 cards load in about 0.6 s.

- [ ] Measure a synthetic 10,000-card collection: load, a search keystroke, a colour toggle
- [ ] `content-visibility: auto` per group first; "Show N more" past about 100 cards a group if needed; virtualise only if that fails

### T003: Deck report link destination

Product · Shelved until the public release (owner, 2026-10-19); don't raise it before then

The Report link on deck pages opens the signed-in `/feedback` form. Decide whether signed-out visitors need another way to report a deck for the public release.

## Later

- **T121** How we measure a better recommendation (owner 2026-12-05): decide what "better" means before any ranking sprint (swipe accept rates once traffic allows, a blind review through `/rate`, deck revisions, tournament results). Measure the two journeys players take (a complete pasted deck to improve; a collection building a deck) with the half-finished-deck hold-out kept as a harm guard only; keep deck revisions in the corpus (schema change, owner approval) for a revision test of cuts and swaps; keep near-duplicates of a graded deck out of the rebuild test; pair affinity as on-plan and off-plan learned features.
- **T140** Buy the gap to the bracket (owner 2026-12-12, pinned): when a collection Build asked for a higher bracket can't reach it, offer the singles that would lift it (Game Changers, tutors, a combo's missing pieces the player lacks, e.g. Jeska's Will for Gwen Stacy) as a purchase list with prices, so the deck reaches the bracket; builds on T139's lift cards (`liftIds`) and the under-bracket alert. The alert's Fix Now (owner 2026-12-14) shows T139's power offer for now (the top lift cards, which can still land under); T140 makes it the lowest-cost verified set that reaches the asked bracket.
- **T150** A strength proxy from a rules engine run as an outside tool (Forge; check the licence first), beside T132's deck-health checks.
- **T151** The bracket check's fallback curve (found by T132, 2026-12-17): when a commander's bracket group is too small for its own targets, `--bracket-builds` aims and grades at the commander's own curve, unblended, where the site blends it toward typical decks (`targetsOf` against `servedTargetsOf` in `eval-bracket-builds.ts`). Read the site's lines there too and take a new Build checklist baseline; the 50 most-decked commanders barely move, the smaller-commander strata do.
- **T131** Card grade (owner 2026-12-09): one grade per card for a commander from popularity, efficiency against Tagger role peers, salt (Game Changers, bracket rules), price per improvement and plan fit; every legal card graded in tiers (own data, then colour identity, similar commanders and tags); weights fitted and gated, a new input at weight 0. From T132 (2026-12-18): what players' upgraded precons have over the stock list is earlier plays (a play by turn 2 in 70% of pairs, mana spent by turn 3 in 63%), more shared theme (57%) and more instant-speed answers (58%), which speaks for the efficiency and plan-fit inputs; judge a grade by whether builds made with it read better on `eval:ranker --rebuild --live --health`, recovery as a guard.
- **T133** Deck score and a second Build pass, after T131 and T132: card grades plus pairs, EASE and the plan and role bands; after the greedy build, swap passes that raise the deck score, reported card by card and graded on T132's checks and the rebuild test (`eval:ranker --rebuild --live --health <row>`, the row from `eval:health --fit`). The score Build aims for is fitted here; T132's score only judges and Build never reads it (owner 2026-12-17). What T132 leaves (2026-12-18): its score tells a damaged deck from an intact one in 98% of pairs but an upgraded precon from stock in only 67%, so between two intact builds read a share near 50% as no difference; the baseline to beat is today's builds, which already score above the player's own deck in 59% to 72% of pairs and differ between the two live scorers by a small lean at most (the learned row's read better on the early turns and instant-speed answers, the blend's on shared theme from a binder); and T132's final half of precon commanders is spent, so a score fitted here needs its own commanders kept aside. Owner, 2026-12-15 (from T144): also try build-then-repair, filling by score with the power package (win route, Game Changers) locked and no card-type or curve quotas, then Fix's engine swapping the weakest cards until types and curve are in range; compare with T144's power-first order on the checklist and bracket reach.
- **T134** Build intent under advanced filters (owner 2026-12-09): Build guesses the plan from the commander (T122's plan model, in the gitignored `experiments/plans-t122/`) and says which; advanced filters let the player pick plan, bracket and budget, read by T131's fit and price inputs.
- **T129** A learned scorer for collection Builds: paused (owner 2026-12-17); the owner decides whether to resume. Its condition was that T132's checks work and show that the scorer moves them. They work (T132, 2026-12-18: the health score picks the upgraded precon over stock in 67% of pairs and the intact deck over a damaged copy in 98%, on commanders kept aside), and the condition is not shown met: between Build's two live scorers (`eval:ranker --rebuild --live --health`) the blend's build scores better than the learned row's in 47% of pairs from a binder (45–50) and 52% from 30 real collections (44–60), no clear difference, and in 42% from all cards (40–45), where the site already runs the learned row. That compares the two live scorers only; a scorer fitted for collection Builds was not tried. Recovery can't decide it: the held-out decks were built before the 2026-12-14 bracket rules, they are also what a scorer is fitted on, and recovery measures likeness to players' decks, not quality; it stays as a guard. If resumed, start with the simpler version: fit the blend's own weights (a Build-only setting) on rebuilt decks, judged by those checks. The pick-by-pick scorer in the local plan `docs/plan_files/2026-12-17-t129-build-ranker.md` comes after that, only if there is clear room left, and has to beat it. Judge owned-only builds from real collections first. EASE stays out of the greedy build; it enters through T133's second pass.
- **T116** TopDeck evaluation and the switch: counting TopDeck decks failed the gate on 2026-12-03 (adds recall −1.75 points, cuts precision +2.4); re-measure after a few weeks of syncs or with TopDeck as its own learned input, and the owner turns on **Count in recommendations** only if a measurement passes. Turning it on first makes Build's band pair gate (T145, `pairGateRate`) skip the cedh band, which would otherwise count TopDeck decks twice.
- **T117** Fix on learned scores: Fix keeps `weights.add` because its balance against deck cards' play scores is unchecked with learned scores (it proposed cutting Sol Ring for Charcoal Diamond); check it through `eval:holdout`'s repair section and the fixtures, then let `getFix` read `scoring.learned`.
- **T075** Evaluation gate fixes: judge buckets on the paired difference; move cuts to m(c | D − c) or record that they keep `scoreCuts`; the clustering holdout hash, bracket-3-only ranking, planted-only cut precision, ungated collection recall and buy list, no check of the TypeScript precompute copy; rare-card pair lift; owned twins pooled per group; the per-key pair pass keyed on what the commander pass merged; mana data in the evaluation (its own baseline); the time split at hosted EDHREC's month; estimator agreement with declared brackets.
- **T137** Board wipes in Build (owner, 2026-12-09): at least one board wipe is standard in a Commander deck, but Build's roles are Ramp, Card advantage, Removal and Protection, and wipes count as Removal. First measure how often builds from the rebuild test hold no wipe (the owner expects play rate fills it anyway); only if many do, add a wipe role or band (target from the commander's decks) and grade it on the rebuild test.
- **T014** Swap votes into scoring: run the `/rate` blind eval (2 raters, 50 cases × 5 commanders, precision@5 and MRR), then read vote counts into `rankSwaps` and pass `eval:holdout`; one candidate measure for T121.
- **T078** Steer Add with the mana shortfall (T046): favour sources of the short colours, at weight 0 until `eval:holdout` passes (owner, 2026-10-23).
- **T079** Zero-deck label (owner, 2026-10-20): when every deck behind the targets is borrowed (own count 0), `stat-targets.ts` reads "First Tymna & Thrasios deck we've seen", with a (?) saying "Targets come from each partner's other decks. Be the first to build it!" "Estimated" stays on the bracket row.
- **T013** k6 load tests for swap, add and cut: p95 uncached swap under 800 ms, add and cut under 1 s at 50 rps.
- **T017** Favorite cards or decks for quick access.
- **T018** Precon import, after checking that MTGJSON's license allows it.
- **T021** Retune `app_config.corpus.partnerPoolWeight` (0.25, set on 4 pairs) when more pair data exists, through `eval:holdout`.
- **T022** Play rate lifts weak tag matches (Reliquary Tower tops Sea Gate Restoration's swaps at a 0.65 tag score): try a tag floor or play-rate dampening against the regression fixtures.
