# Open tasks

Open work in priority order, most important first. Each ticket holds what it takes to finish it; history is in git, and closed tickets are one line each in [`tasks_closed.md`](tasks_closed.md). Ids are never reused. The next new id is T120.

Everything above T033 comes before the soft launch to a playgroup (owner, 2026-10-23); the rest comes after.

State on **2026-10-23**: `main` at PR #164, contract v29, hosted migrations at `20261022000100` (current). Hosted `corpus.decks` 212,606, last collated and precomputed by hand 2026-10-21.

---

## T119: Plan value: deck needs and content prior (ranker v3, step 1)

**HIGH** · Recommendations · A card's value depends on the deck it joins

Learned v2 knows nothing about what a card or commander does: new cards stay invisible (new-card recall 5.3%) and strategies the crowd hasn't built never surface. Step 1 measures, without serving anything, whether two new inputs beat v2. The first is each deck's needs, predicted from Tagger's "does" and "cares about" tags by a ridge model trained on decks with cards hidden. The second is a content prior for new cards, shrunk in two levels. If the needs model passes, the fitted model gets its storage for step 2.

Sprint "Plan Value" (plan `docs/plan_files/2026-12-03-plan-value.md`, design `docs/plan_files/2026-12-04-plan-value-design.md`):

- [x] Task 1: Tag-needs maths in core
- [x] Task 2: Snapshot v3, the needs fit and the timed dry run. Snapshot `hosted-2026-12-04.v3` (469,398 decks). Columns: 810 tags on 20+ legal nonland cards (568 does, 242 cares); 1,643 inputs. Dry run (`needs-dry-run-2026-12-04T16-01-14-223Z.md`): XᵀX and XᵀY over 322,289 player decks in 114 s (+0.11 GB RSS), the constrained fit in 7 s, σ on 36,324 held-out decks in 16 s; moves cost 45 µs per add and 67 µs per swap (about 18 ms for a 400-card pool); peak RSS 1.70 GB. Projected: stored model about 11 MB as jsonb, production fit about 125 MB of matrices: well inside 12 GB and 16 GB. σ̂ has a median of 0.45 cards, so the 1-card floor holds 698 of 810 tags (for Task 4).
- [x] Task 3: Needs features and arms in eval:ranker. Every `eval:ranker` run fits B, σ and N on the base (four fits: full, no trigger families, does only, and unconstrained, without the hierarchy block; about 6 min) and grades the baseline (v2 + deck tag profile + tag count) against "+ needs", its ablations, a neighbour-vote information arm, the echo guard, partial decks and a surplus diagnostic (`--needs-lambda` sets the ridge). Short dev run, 488 decks (`ranker-2026-12-04T17-13-14-317Z.md`): "+ needs" lifts recall +0.3 (−0.1 to 0.7) and non-staple recall +0.2 (−0.2 to 0.6) points; the echo guard +0.2; partial decks −0.1 at 75% and −0.7 (−1.3 to −0.2) at 50%. The fitted Δshortfall weight is negative (−0.14) and Δsurplus positive (+0.07). Cause, confirmed: the hierarchy block keeps a tag's own count out of its need, so a deck's own lean reads as surplus; hidden cards' within-deck z on Δsurplus climbs from −0.02 to +0.42 across distance quartiles while Δshortfall falls from +0.26 to −0.01. Without the block, Δshortfall turns positive (+0.05), hidden cards sit in shortfall in every quartile (+0.29 to +0.41) and never in surplus, but recall lifts only +0.1 (−0.3 to 0.4): "more of what the deck has" is what the deck tag profile already gives. Without Δsurplus, "+ needs" lifts +0.1, so part of its +0.3 was that echo.
- [x] Task 4: Development half: settle λ, top k and the arms. Dev runs grade 5,011 player decks over 2,076 commanders (`--eval-decks 5000`, owner); every grid point is an arm of one run. Run 1 (λ 1e-4, `ranker-2026-12-04T19-15-52-847Z.md`) and run 2 (λ 1e-2, `ranker-2026-12-04T20-49-49-130Z.md`) settle the grids; run 3 (`ranker-2026-12-04T23-01-17-170Z.md`) grades the settled model with one ablation per choice and the TopDeck checks. Settled (`apps/worker/src/lib/tag-needs-fit.ts`, recall lift over the baseline): `NEEDS_LAMBDA_PER_ROW` 1e-2 (grid 1e-5 +0.0, 1e-4 +0.1, 1e-3 +0.2, 1e-2 +0.3, 1e-1 +0.2, 1 +0.1); `NEEDS_TOP_K` 16 (16 to 256 all +0.2 to +0.3; dense +0.2), ranked by |B[s,t]| × RMS(x_s) with the band rows kept and σ remeasured; σ floor stays 1 card (0.5 +0.2, 1 and 2 +0.3); `NEEDS_HIDING_MIX` 75%, 50%, 30% in B and in the fit set of every needs arm (50%-complete decks went from −0.5 to +0.3; B alone didn't fix them); cares tags in (does only +0.2); the hierarchy block kept (without it +0.2 in run 3, +0.3 in run 2: owner's call, Claude recommends keeping it). Out, by the owner's rule that an extra stays only if it adds dev recall: the commander trigger families (+0.3 with and without) and the curve buckets (+0.4 against +0.3 in run 2, +0.3 with and without in the settled model; the hand-made curve gap fitted at −0.187). Settled model on dev (run 3): recall +0.3 (0.1 to 0.4), non-staple +0.3 (0.1 to 0.4), echo guard +0.5 (0.2 to 0.7), 75% complete +0.3, 50% complete +0.3. TopDeck checks (owner, extra evidence beside recall): with a B that has seen them, tournament decks' tags hang together more tightly (RMS residual 1.17 cards against 1.33 to 1.38 for player decks; 1.35 under the crowd B); training B with TopDeck's 95,271 decks costs player decks' tag fit slightly in every band (1.38 to 1.42 cards) and adds no recall (low +0.3, mid +0.4, high +0.3 against +0.2, +0.4, +0.4), and on 1,912 held-out TopDeck decks (baseline recall 47.3%) neither arm moves recall (+0.1 and −0.1, intervals across zero), so it stays out and a separate high-band B isn't worth building on this evidence.
- [x] Task 5: Final half: the deck-conditioning test. **Passed.** One run on the final half (`ranker-2026-12-05T05-07-15-090Z.md`): 9,807 player decks over 2,781 commanders, baseline (v2 + deck tag profile + tag count) recall 29.5%. "+ needs" lifts recall +0.3 (0.1 to 0.4) and non-staple recall +0.3 (0.1 to 0.4) points: both intervals clear zero. Echo guard (the 2,453 decks farthest from their commander's usual tag profile): +0.4 (0.2 to 0.6) on both, so the gain isn't the crowd's shape relearned. Partial decks: +0.4 at 75% complete, +0.3 at 50%. Ablations: fixed ŷ, self-feedback on, trigger families, unconstrained B, curve columns, B on the hold-out hiding alone and dense B all +0.3; does tags only +0.2, no Δsurplus +0.2, Δshortfall alone +0.1 (−0.0 to 0.2), B with TopDeck decks +0.2. Alone, each needs column ranks far below the baseline (need created 2.2%, Δshortfall 1.9%, Δsurplus 1.3% recall): they work only as corrections on top of it. Neighbour vote (information, not servable): +1.6. The gain is small: the two top-20 lists differ by 1.30 cards per deck on average, and 18.5% of decks get the same list. Adds only; cuts aren't graded here (planted-cut caveat). TopDeck (evidence beside the bar): with a B that has seen them, tournament decks' tags hang together more tightly (RMS residual 1.13 cards against 1.30 to 1.37 for player decks); by band "+ needs" lifts low +0.2, mid +0.2, high +0.2 (−0.1 to 0.5); on 1,810 held-out TopDeck decks (baseline 48.0%) +0.1 (−0.2 to 0.5), and B with TopDeck −0.2. Blind review: 40 final-half decks whose lists differ (14 low, 13 mid, 13 high), page `X:/mtg_proj/reviews/review-2026-12-05T05-07-15-090Z.html`, key beside it. The owner preferred "+ needs" on 17 decks and the baseline on 13, with 10 the same: 57% of the 30 picks (95% Wilson interval 39% to 73%; sign test p = 0.59), so a lean toward the needs model that this sample can't separate from a tie. By band: low 6 to 3, mid 7 to 4, high 4 to 6.
- [x] Task 6: Content prior and release slices in core. `@mtg/core/scoring`: `content-prior.ts` (p_content as a binomial logistic, empirical-Bayes α by beta-binomial marginal likelihood, the two-level shrinkage with the need term, plain global rate or a free slope b₂) and `release-slices.ts` (`releaseSlice`, day-0 and lagged windows, new, graded and hidden cards), 24 tests. Two evaluation calls: the commander's need enters level 2 centred on the card's mean need over commanders, so on day 0 the two levels give p_content exactly instead of counting the need twice; and p_content reads the colour identity's mean baseline in training too, the input a day-0 card has.
- [x] Task 7: Release slices in eval:ranker. `--release-slices [months]`: per release month a day-0 and a lagged arm, each with its own base, fit set, needs fits and content prior, v2 against the prior's ablation ladder on each deck's new cards and 10 older ones. Short run, 2026-08, 500 fit and 500 graded decks per arm (`ranker-slices-2026-12-05T21-19-50-032Z.md`): recount 197 new cards, 30,181 day-0 graded decks over 3,433 commanders. Day 0: new-card recall 0.0% in every arm, so the prior alone never lifts a brand-new card into a top 20 of staples; p_content's weight on Δshortfall_cmdr came out negative (−0.90). Lagged: "+ two levels" lifts new-card recall from 0.1% to 1.1% (+0.9, 0.2 to 1.9); without v2's age inputs (the fit learns −0.30 on "new card" in every arm) it reaches 5.4% (+5.3, 3.5 to 7.3). Older cards: about +1 point with the needs columns.
- Tasks 8–10 skipped; sprint stopped by the owner, 2026-12-05. The day-0 bar fails by design, so the content prior can't ship; the needs model's gain (+0.3 recall, 1.3 of 20 cards changed, blind review 17 to 13) is too small to store and serve. Owner: hidden-card recall grades re-finding a deck's own cards, not better picks, so it can't show the drastic gain this was after. The branch stays unmerged as the record.

## T113: TopDeck tournament decks in the corpus

**HIGH** · Data pipeline · Owner approved 2026-12-02; the deckbuilding session owns the evaluation (T116)

TopDeck.gg's competitive EDH tournament decks as more top-bracket decks for the corpus (`sync:topdeck` → `topdeck.tournaments`, `topdeck.decks` → collate; our ruling for them is bracket 5), standings kept for a later win-rate study and never shown. Shipped in #280: the source, `corpus.decks.declared_bracket` (checks the estimator only, never scores), the admin home's TopDeck panel and the `countTopdeckDecks` switch (off: production counts nothing from TopDeck; checked 2026-12-02, commander stats, scores and every card pair came out identical with and without TopDeck decks), and the unresolved-list retry. Rules (TopDeck Developer Terms): no player names or ids; entries TopDeck removed, or whose hosted list was taken down, leave within `resyncDays`; the key stays server-side; credit with a link wherever its data shows.

Sprint "TopDeck follow-through" (plan `docs/plan_files/2026-12-02-topdeck-followthrough.md`):

- [x] Task 1: TopDeck in the worker schedule, with Run now (weekly, `topdeckEveryDays: 7`)
- [x] Task 2: TopDeck.gg credit while its decks are counted
- [x] Task 3: Hosted release check, then hand the data to the eval lane. Hosted on 2026-12-03 (read-only role): migrations at `20261203000200`; `topdeck.tournaments` 7,580, `topdeck.decks` 110,407, `topdeck.unresolved_entries` 2,508; `corpus.decks` with `source = 'topdeck'` 110,274 (collated 12:46 UTC); backfill `sync_runs` 1473 (`topdeck_entries`, succeeded 11:53 UTC, 208,104 read, 117,987 changed); `countTopdeckDecks` false; `corpus.edhrec_commander_cards` 1,841,420 listings over 6,989 commanders (Demonic Tutor 2,047, Lightning Bolt 1,556, Swords to Plowshares 2,691).
- [x] Task 4: Sprint end (review fixed in #290; mock build and admin e2e passed 2026-12-03)

After the sprint: the owner turns on **Count in recommendations** if T116's measurement passes it.

## T115: Worker settings editable from the admin panel

**LOW** · Admin · Owner request 2026-12-02

Every worker's settings (`app_config.worker`, `app_config.topdeck`, `app_config.edhrec`, the crawl's pace) editable from the admin home instead of SQL, validated by the same zod schemas the worker reads, audited, platform admins only.

## T118: Card names that decklists use but the catalog misses

**MEDIUM** · Data pipeline · Owner request 2026-12-03

The first hosted `sync:topdeck` (2026-12-03) left 2,508 entries unresolved, nearly all on cards the catalog holds under another name. The same names reach Archidekt collation and pasted decklists through the shared resolver (`packages/core/src/parse/name-resolver.ts`, `card_names`). Counts are TopDeck entries.

- [ ] **Spelling:** `________ Goblin` (2,003) is `_____ Goblin`; `With Great Power...` (26) is `With Great Power . . .`. Treat a run of underscores as one blank and `...` as `. . .` when normalising.
- [ ] **One name, two cards:** `Pick Your Poison` (325) names both the Karlov Manor sorcery and the Mystery Booster playtest card, so the resolver refuses it. Prefer the one card that is legal in Commander when exactly one is.
- [ ] **Alternate names:** `Rick, Steadfast Leader` (26) is Greymond, Avacyn's Stalwart; `Will the Wise` (12) is Wernog, Rider's Chaplain; `Lucas, the Sharpshooter` (12, Stranger Things SLD 344); the Through the Omenpaths (OM1) names `Bayo, Irritable Instructor` (34, Electro, Assaulting Battery), `Makdee and Itla, Skysnarers` (14, Spider-Woman, Stunning Savior), `The Terminus of Return` (8, The Soul Stone) and probably `Phenomena Recorder` (27, not found). `card_names` holds 606 flavor names from `sync:printings`, but none of these: find where Scryfall's bulk data keeps them (`flavor_name`, `printed_name`, or a printing the sync skips, such as digital OM1) and store them as `flavor` or `printed` names.
- [ ] After the next catalog sync, TopDeck's unresolved windows are read again (`topdeck.unresolved_entries`); check the count falls.

## T116: TopDeck evaluation

**MEDIUM** · Recommendations · Measures `countTopdeckDecks` for the owner's switch decision

A against B and A against C on a fresh hosted snapshot: A is today (learned v2, TopDeck off), B counts TopDeck with the same v2 weights, C counts TopDeck with v2 refit on it. The gate reads held-out player decks; TopDeck decks are their own slice; player decks are split by our estimated band (the high band is the bracket-4/5 lift). Declared brackets are a yardstick only.

Sprint "TopDeck evaluation" (plan `docs/plan_files/2026-12-03-topdeck-evaluation.md`):

- [x] Task 1: The eval readers honour the switch, and the baseline is what hosted serves
- [x] Task 2: Player-deck gate, TopDeck slice and bracket bands
- [x] Task 3: Hosted snapshot, then A against B and A against C
- [x] Task 4: Regression fixtures for the winner, and the owner's SQL
- [x] Task 5: Sprint end

Measured 2026-12-03 on hosted snapshot `hosted-2026-12-03.v8` (464,752 decks; seeded 10% split, 4,050 commanders, 35,303 held-out player decks, 10,688 TopDeck decks). Training: A 319,142 player decks; B and C 415,005 (TopDeck 95,863 after exact-copy dedupe). A's numbers are identical in both runs. Reports in `X:\mtg_proj\reports`: B `eval-2026-12-03T23-09-27-667Z.md`, C refit `ranker-2026-12-03T23-22-55-232Z.md` (weights `learned-ranker-2026-12-03T23-22-55-231Z.json`), C `eval-2026-12-03T23-54-26-466Z.md`.

| Player decks | A | B | C |
|---|---|---|---|
| Gate | | FAIL | FAIL |
| Adds recall (gate lift) | 30.5% | 28.8% (−1.75) | 29.0% (−1.48) |
| Non-staple recall (gate lift) | 27.5% | 26.1% (−1.45) | 26.5% (−1.08) |
| Bracket-4/5 lift (high band) | 34.1% | −3.3 | −2.8 |
| Middle band / low band lift | | −1.2 / −1.0 | −0.9 / −0.8 |
| Buckets under 10 / 10–49 / 50+ | 28.1 / 30.0 / 31.1% | 24.3 / 27.3 / 29.9% (all fail) | 24.7 / 27.6 / 30.1% (all fail) |
| Cuts precision | 30.1% | 32.5% | 32.5% |
| Collection-mode recall | 50.9% | 48.1% | 49.2% |
| TopDeck slice, adds recall | 65.2% | +7.3 | +6.5 |

Winner: none. Hold-out grades recovery of what players built, not card quality, so it can under-credit TopDeck's stronger picks but not over-credit them. These are not narrow fails, and the high band loses most, so the measure gives no sign of a bracket-4/5 gain. Cuts precision rises 2.4 points in both.

No winner, so Task 4 ran no regression fixtures and wrote no hosted SQL.

Measured before a fix to the gate: B and C bucketed each commander by their own training count, so TopDeck could move a commander up a bucket and the bucket check compared different commanders. The buckets row is only approximate. The adds and non-staple lifts don't depend on buckets and fail on their own, so the verdict stands.

Recommendation: keep `countTopdeckDecks` off. B and C mix tournament decks into the same per-commander play rates as player decks, which pulls a commander's rates toward its tournament shell. The next step is TopDeck as its own learned-ranker input (a tournament rate kept apart from player rates), refit and gated.

- [ ] Re-measure (refit C and the gate) after a few weeks of TopDeck syncs

## T117: Fix on learned scores

**LOW** · Recommendations

Fix keeps `weights.add` while `app_config.learned_ranker` is set, because its balance of add scores against deck cards' play scores hasn't been checked with learned scores. With them, Fix proposed cutting Sol Ring for Charcoal Diamond.

- [ ] Check Fix with learned scores through `eval:holdout`'s repair section and the regression fixtures, and recalibrate the balance if needed
- [ ] Then let Fix read `scoring.learned` (`apps/web/src/lib/server/recs.ts`, `getFix`)

## T068: Recommendation latency (PR #139 review)

**MEDIUM** · Backend / Performance

2026-10-07: adds 212/243 → 306/400 ms at p50/p95; card pairs cost most, `serving_deck_affinity` 174 ms and 253 KB for an add.

- [ ] Skip the card-pairs read for cuts while `affinity.lowAffinityCuts` is off, and for swaps while their `deck` weight is 0
- [ ] After T086 reaches `main`: compare Fix's hosted p95 with Add's. Locally Fix runs within about 10% of Add (64–69 ms against 59–61 ms) and sends about 30 KB gzipped
- [ ] The deck tool still asks for cuts on every analysis; only a deck over 100 has a Cut step (T087), so a deck at or under 100 can skip that read
- [ ] Skip `serving_commander_profile` while `skeleton.edhrecPrior` is off
- [ ] The swap ladder's slot rung (T088) reads every legal card when there is no collection: about 300 ms locally for a card with no tags (Doc Ock, Sinister Scientist), cached for hours per card and commanders; Owned only takes about 36 ms. An index or a stored card category would bring it down
- [ ] Send an add only the pairs that point at its pool and neighbours, each card's row once; or cache each card's corpus pairs for days

## T067: Drop the retired rec functions

**LOW** · Database · Unblocked: no rollback to the build before PR #140 is wanted (owner, 2026-10-23)

A migration drops `rec_add_candidates` (both overloads), `rec_swap_candidates`, `rec_card_roles`, `log_rec_timeout`, `rec_timeouts` and the `app_config.recs` row, and `supabase/tests/serving.sql` checks they're gone.

## T051: Local e2e failures with real data

**LOW** · Testing

- [ ] `analyzeDeck` in `deck-journey.spec.ts` waits for the recommendations or the lookup sheet before dismissing (Chulane has no local corpus, so the sheet opens late and blocks the page)
- [ ] The specs pass with `E2E_LOCAL_DATA=1` and in CI

---

## T033: Custom domain and SMTP

**HIGH** · DevOps / Auth · Absorbs T002, whose dashboard steps are done · `spellchasm.com` bought at Namecheap (owner, 2026-11-16); the app is renamed Spell Chasm

Moxfield's whitelist also wants a production domain (T044). `www.spellchasm.com` is canonical and the apex redirects to it (Vercel's default, kept by the owner on 2026-11-16).

- [x] Vercel (`mtg-app` → Domains) serves `www.spellchasm.com`, the apex redirects to it, and Namecheap DNS holds Vercel's records
- [x] Vercel `NEXT_PUBLIC_SITE_URL` = `https://www.spellchasm.com` (Production), then a redeploy: the value is baked in at build (on 2026-11-16 robots.txt still named `mtg-app-psi.vercel.app`)
- [x] Supabase → Authentication → URL Configuration: Site URL `https://www.spellchasm.com`, and both `https://www.spellchasm.com/**` and `https://spellchasm.com/**` in the redirect list
- [x] Google OAuth: consent screen name, home page, privacy link and authorized domain on `spellchasm.com` (owner, 2026-11-16)
- [ ] Google's account chooser says "Spell Chasm", not the Supabase project domain. Verify `spellchasm.com` in Google Search Console as a Domain property (DNS TXT record at Namecheap), signed in with the Google account that owns the Cloud project
- [ ] Google Cloud → Google Auth Platform → Branding: app name Spell Chasm, logo, home page and privacy policy URLs on `https://www.spellchasm.com`, authorized domain `spellchasm.com`; then submit the branding for verification
- [ ] Once Google approves the branding, signing in on `www.spellchasm.com` shows "to continue to Spell Chasm" in the chooser
- A Supabase custom domain (paid add-on) would also change the chooser's domain; considered and not chosen (owner, 2026-11-16)
- [x] The VPS worker's `WEB_APP_URL` is `https://www.spellchasm.com`; Impact's property URL is the new domain; Archidekt is told the crawl's new User-Agent (`SpellChasm/0.1`) (owner, 2026-11-25)
- [x] `yarn workspace @mtg/web smoke` passes against `https://www.spellchasm.com` (14/14, 2026-11-16)
- [x] Resend (free tier) verifies `mail.spellchasm.com` (DNS at Namecheap, DMARC `p=none` on the apex, the `contact@` forwarder's MX kept), Supabase → Authentication → SMTP sends through it from `noreply@mail.spellchasm.com`, and Rate Limits → emails per hour is 30 (owner, 2026-11-25)
- [x] Hosted Confirm signup template is `supabase/templates/confirm-signup.html` (owner, 2026-11-25)
- [x] Hosted Magic link template is `supabase/templates/sign-in.html`, subject "Your Spell Chasm sign-in code" (owner, 2026-11-25)
- [x] Mail to `contact@spellchasm.com` still arrives through the forwarder after the DNS change (owner, 2026-11-25)
- [x] Sign-in emails arrive through Resend, and `/sign-in` offers the emailed code again below Continue with Google (2026-11-25; e2e signs in through the form)
- [ ] The share-link kill switch activates on 403/409 on hosted (`scripts/share-kill-switch-check.ts` covers it locally)

## T043: A crawl database role that is not `service_role`

**MEDIUM** · Security

The search API on the VPS holds `SUPABASE_SERVICE_ROLE_KEY`, which bypasses RLS everywhere (`auth` included), in the process that serves public endpoints.

- [ ] A Postgres role with execute on the `crawl_*` functions only (`20260922000300_deck_crawl_corpus.sql`), and a JWT minted for it (Supabase's secret keys all map to `service_role`) replacing the key (`services/search-api/internal/config/config.go`)
- [ ] `TestLiveStoreRoundTrip` passes with the role, and a direct table read with it is refused
- [ ] The secrets table in `deploy/README.md` updated

## T028: Index public deck pages

**MEDIUM** · Product / SEO · Decided (owner, 2026-10-20): public decks are indexed, behind a name filter

Deck pages are `noindex` today (`robots` in `apps/web/src/app/decks/[commander]/[code]/page.tsx`) because deck names are user-written. Only public decks can be indexed: `loadDeckPage` returns null for missing and not-permitted decks alike, and `proxy.ts` 404s both.

- [ ] A name filter: a deck whose name fails it stays `noindex` and out of the sitemap
- [ ] Other public decks drop `noindex` and join `apps/web/src/app/sitemap.ts`, at today's `/decks/[commander]/[code]` URLs (owner, 2026-10-20)
- [ ] The sitemap's deck list stays off build-time queries that grow with the catalog

## T032: Search index checks

**MEDIUM** · Infrastructure · Live since 2026-09-23; runbook in `deploy/README.md`

- [ ] `apps/web/scripts/search-parity-check.ts` passes against hosted data (`commanders` and `commander_cards` have never run with real rows)
- [ ] RAM after the first build (`/metrics.json`) recorded in the runbook

## T081: Pipeline storage and evaluation (PR #139 review)

**MEDIUM** · Data / Ops · Split from T068

Evaluation:
- [ ] Once EDHREC is on hosted (a hand `sync:edhrec`), the evaluation on the time split with `--snapshot-month` set to it
- [ ] Estimator agreement with declared brackets in `eval:holdout`'s report (4,449 declared on hosted)

Storage (8 GB disk):
- [ ] `card_substitutes` is 1.15 GB (15.7M rows): one row per card with id and similarity arrays is about a tenth, and the depth (220) no longer binds
- [ ] `rec_events` retention: the owner picks a period, `/privacy` says it, a worker job purges
- [ ] The global pair count peaks at about 1.1 GB locally and grows with the corpus: count in row blocks with a bounded top list per card, or raise `globalMinDecks`

## T075: Evaluation gate fixes

**LOW** · Scoring · From PR #139's review (2026-10-07). Every scoring change must pass the gate, so these come before the next one

- [ ] The gate judges each bucket against the baseline's own interval, so a real drop in a small bucket can pass; judge it on the paired difference
- [ ] Cuts rank by the hand-weighted cut score, not m(c | D − c): move them and gate it (cut precision@10), or record that cuts keep `scoreCuts`
- [ ] The holdout hash (FNV-1a over sequential ids) clusters the split; every deck is ranked as bracket 3; cut precision counts only planted cards; collection recall and the buy list aren't gated; nothing checks the TypeScript copy of the precompute arithmetic against the stored tables
- [ ] The global pair lift barely shrinks rare cards (a third of kept pairs have under 10 decks) and isn't release-aware: fix it or record why
- [ ] Owned twins: copies a built deck holds are matched per card, not pooled across the twin group (`availability.ts`)
- [ ] The per-key pair pass picks keys by `commander_stats.computed_at`; drive it from the keys the commander pass merged
- [ ] The evaluation builds decks from card rows without mana data (`produced_mana`, `fetchable_mana`), so the builder never sees a colour short of sources and its land picks go ungraded (found 2026-11-11; the repair check loads the mana fields for itself). Loading them moves the build numbers: do it as its own baseline change

## T014: Swap votes: blind eval, then scoring

**MEDIUM** · Quality / Scoring · Absorbs T006

The `/rate` rater deals a card's top 6 replacements shuffled, our ranking hidden; votes land in `swap_votes` with their `VoteContext`. Nothing reads them: `rankSwaps` (`packages/core/src/scoring/rank.ts`) passes `votes: null` and `voteCount: 0`, though `app_config.scoring.weights.swap` gives votes 0.1.

- [ ] Recruit 2 raters, run 50 cases × 5 commanders, and record precision@5 and MRR here
- [ ] Then read vote counts per (target, replacement) into `rankSwaps` (`apps/web/src/lib/server/votes.ts` through `recs.ts`), check the ramp in `swap.ts` against the real votes, extend `scoring.test.ts`, and pass `eval:holdout`

## T049: How it works clips: faststart MP4s

**LOW** · Content · Owner

The three tabs play the owner's clips from `apps/web/public/home` (WebM first, MP4 for Safari, a PNG still each; 2026-11-24), only while on screen, and stand still under reduced motion. Left:

- [ ] Re-export the MP4s with `-movflags +faststart -an`: each has its index at the end and an empty audio track, so Safari reads the end of the file before the first frame (the WebMs carry an empty audio track too; `-an` there as well)

## T039: Take votes off the Server Action queue

**LOW** · Frontend / Performance

Server Actions run one at a time per page, so every swipe's `castVote` and the 2 s `getCommanderRequest` poll delay Finish's Save.

- [ ] `POST /api/votes` with the `vote` rate-limit bucket and `castVoteInputSchema`, after `apps/web/src/lib/server/recs-route.ts`; `realActions.castVote` calls it (the contract doesn't change)
- [ ] Decide whether the lookup poll moves too
- [ ] Measure Finish's Save after a fast Swap sitting, before and after

## T034: Lazy rendering for large collections

**LOW** · Frontend / Performance · Tabled (owner, 2026-09-21) until real collections grow

`/collection` renders every card in every open group (`collection-view.tsx`, `pocket-grid.tsx`): 729 cards load in about 0.6 s.

- [ ] Measure a synthetic 10,000-card collection: load, a search keystroke, a colour toggle
- [ ] `content-visibility: auto` per group first; "Show N more" past about 100 cards a group if needed; virtualise only if that fails. Counts stay exact, collapsing works, `e2e/collection.spec.ts` passes

## T027: 10k-row collection import timing

**MEDIUM** · Performance · The 1,000-row path was fixed 2026-09-20 · Raised from LOW by feedback report 2 (2026-11-25)

Report 2 (2026-11-25, 05:58 UTC): "my collection won't import". Hosted `collection_imports` 52 and 53 (06:03 and 06:07) each staged all 29,382 rows of a pasted text import (`replace`) and never committed; 54 (06:10) committed in 7 s. The import that prompted the report was dropped when 54 opened (`maxOpenImports` keeps two). Suspected: `commit_collection_import` running into the API roles' 8 s statement timeout on a cold cache. Unconfirmed, because the only trace was Vercel's console line, which had aged out: from T104 on, a failure here opens a ticket at `/admin/errors` with the database error and its code (`57014` for a timeout).

- [ ] Confirm the cause from the next `collection.saveBatch` ticket, or by timing a ~30,000-row replace import against a cold hosted cache
- [ ] If it is the timeout: raise the statement timeout for `commit_collection_import` alone (`set statement_timeout` on the function), or commit in slices; keep the import all-or-nothing

- [ ] Re-run a 1,000-row import on hosted
- [ ] Time a 10,000-row import end to end locally, extending `apps/web/scripts/collection-resolve-check.ts`: per-batch resolve and commit times, no statement timeout, a responsive browser. Record the numbers beside `app_config.collections`

## T015: SQL tests for collection imports

**LOW** · Testing · Model: `supabase/tests/saved-decks.sql`

- [ ] An owner reads and deletes only their own collection rows
- [ ] `start_collection_import`, `save_collection_rows`, `commit_collection_import` (merge and replace)
- [ ] The limits `maxImportRows`, `maxEntries`, `maxOpenImports`

## T030: Invalid commander-pair keys

**LOW** · Data

Some `commander_keys` rows pair cards that aren't legal partners (companions, misfiled cards). Collation drops their decks (`isValidPartnerPair`), so those keys render empty commander pages.

- [ ] Find the keys that aren't a legal pair and have no `commander_stats` row; delete them, or mark them missing for pages and `proxy.ts`, writing only those rows
- [ ] `aggregate:corpus` (`apps/worker/src/jobs/aggregate-corpus.ts`) stops creating them

## T041: Reclaim dead space on hosted

**LOW** · Database

`vacuum full` on `printings` (166 MB against 56 MB locally) and `search_index_queue` (199 MB with no rows), run by the owner as superuser at a quiet time, since it locks the table. Record the sizes before and after here (database 3,305 MB on 2026-10-20).

## T044: Moxfield crawl access

**LOW** · Data · Blocked on Moxfield

The adapter (`services/search-api/internal/moxfield/`) is built and seeded disabled after Cloudflare's 403 from the VPS (2026-09-22). A block is obeyed, not worked around; the whitelist wants a production domain (T033).

- [ ] Moxfield grants a path, a VPS probe returns 2xx, the parsers are pinned to live fixtures, and `disabled` is cleared

## T066: Background jobs on the VPS

**HIGH** · Worker / Ops · Unshelved 2026-11-17; the worker runs on the owner's Contabo VPS since 2026-11-18 · Absorbs T009

**Plan (owner, 2026-11-17):** the Node worker runs as it is on the owner's own Contabo VPS (12 GB RAM), through `deploy/worker/docker-compose.yml` (no Dokploy). The search API, Typesense and the Archidekt crawl stay on the friend's VPS; the worker reaches the search API over its public URL (`SEARCH_API_URL`) with `SEARCH_API_CRON_TOKEN` and `SEARCH_API_ADMIN_TOKEN` from the host. No Go port. Why now (hosted, 2026-11-17): `corpus.decks` was last collated 2026-10-20, and 85,451 of the 304,157 raw `archidekt.decks` rows were fetched after that, so a month of crawling has not reached recommendations. Watch the load on hosted: the incremental passes go first, the full passes stay monthly at a quiet hour (the reason hand runs moved local on 2026-11-03).

Before the plan above, the Node worker (`apps/worker` `cli serve`, `deploy/dokploy/worker.yml`, memory limits from PR #166) is built and released but not deployed: the VPS host would rather run background jobs in the Go search API than host a second kind of service. Until the owner says otherwise, they run by hand every sync no deployed service runs: `collate`, the precompute passes, the global pair count and `sync:edhrec`. The daily GitHub Actions sync (catalog, printings, tags and, since 2026-10-23, Spellbook) and the Go API's daily crawl keep running. Deck lookups stay unserved meanwhile: 2 hosted `commander_requests` queued since 2026-09-19 and 2026-09-28, and the deck tool shows the collector offline.

What a replacement has to cover, from `apps/worker/src/jobs/serve.ts`:

- The `app_config.worker` schedule, read from the database so a restart neither repeats nor skips work, and the `worker_status` heartbeat (`commander-requests`) the deck tool reads (offline after 30 s).
- Deck lookups (`lookups.ts`): a requested commander goes first in the crawl's queue, a crawl run starts when none is going, and after the visit the commander is collated, precomputed and its request closed.
- Each source's daily crawl, started by the Vercel cron before the worker took it over.
- Incremental collation (`collate.ts`) about every 30 minutes, then the per-commander precompute passes for the commanders whose decks changed.
- The heavy full passes (owner, 2026-10-23: monthly, since big swings come with new sets): every substitute list (2 h 41 min on 2026-10-21), the global pair count and the baseline. EDHREC stays weekly.
- Parity: the precompute's formulas live in `@mtg/core/scoring`, which the web app (`cardPrior`, `servedCardRates`, `commanderShare`, `pickCorpusSources`) and `eval:holdout` also run. A port to Go needs a check that its tables match the TypeScript jobs' on the same corpus.
- Memory (2026-10-24): the global pair count over 212,606 decks needs about 1.3 GB of Node heap, plus a 1 GB count of card pairs (22,583 cards in 50 or more decks) that grows with the square of the card count.

- [x] The design is picked: the Node worker on the owner's own VPS (2026-11-17)
- [x] The Contabo VPS is provisioned and hardened (2026-11-18): Ubuntu 24.04, 12 GB RAM, New Jersey; SSH by key only, `ufw` 22/80/443, unattended-upgrades, fail2ban. Contabo's image ships Dokploy, so the worker runs as a Dokploy Compose app (`deploy/dokploy/worker.yml`, branch `main`, deployed by hand). TCP connect to the `us-east-2` session pooler: 38–55 ms
- [x] The Dokploy panel gets a domain with TLS (`ops.spellchasm.com`), and port 3000 closes (Docker-published ports bypass `ufw`) (2026-11-19)
- [x] The worker runs there with `DATABASE_URL` (session pooler), `SEARCH_API_URL` (PR #212), both search API tokens, `WEB_APP_URL` and `REVALIDATE_SECRET` (in single quotes: Compose expands `$` in an unquoted value); the first collation (86,754 decks) and precompute finished on 2026-11-18 without straining hosted
- [x] Hosted `commander_requests` are consumed and the deck tool sees the heartbeat (both requests `done`, 2026-11-18)
- [ ] The new jobs fill what hand runs do now, on the owner's cadence
- [x] The Vercel cron (`/api/cron/*-scrape`) is off: the owner disabled it in the Vercel dashboard on 2026-11-18, and the worker starts the daily crawl at `crawlHourUtc` (08:00 UTC, 3 AM EST, since 2026-11-23; 10:00 before); its entries left `apps/web/vercel.json` on 2026-11-19
- [x] The worker started the 2026-11-19 and 2026-11-20 crawls (`crawl.runs` 56 at 10:00:03 and 57 at 10:00:06 UTC; 57 succeeded at 16:00 UTC)
- [x] Pushes to `main` redeploy the worker (2026-11-18): the Dokploy `worker` app has Auto Deploy on and Watch Paths empty, its Webhook URL is the `DOKPLOY_WORKER_WEBHOOK_URL` repository secret, and a manual run of `.github/workflows/worker-deploy.yml` got Dokploy's "Compose deployed successfully"

## T103: Vercel usage after the CDN transfer release

**MEDIUM** · Ops · Due 2026-11-27, three full days after PR #245 reached `main` (2026-11-24)

PR #243 (released in #245) cut what crawlers download: share plates as JPEG (about 70–100 KB instead of 1.2–1.5 MB as PNG), cached 30 days at the CDN (saved-deck plates 1 day), `og/hero.jpg`, the image optimizer locked to local files, and `robots.txt` rules for SEO crawlers. A Vercel Firewall rule, "Deny AhrefsBot", has blocked AhrefsBot since 2026-11-24. On 2026-11-24 production served `/card/sol-ring/opengraph-image` as `image/jpeg`, 72,601 B, and a repeat fetch was a CDN HIT.

- [ ] On or after 2026-11-27: `vercel usage --scope steve-briscoes-projects --from 2026-11-24 --to 2026-11-27 --breakdown daily`, and compare each day's Fast Data Transfer and Fast Origin Transfer with 2026-11-23 (FDT $2.08, FOT $1.11)
- [ ] Record the numbers here or in the closing line. The 2026-11-23 baseline includes AhrefsBot (45,716 requests and 25.4 GB of FOT on 2026-11-22/23), so the drop comes from the bot block and the smaller images together
- [ ] If FDT is still high: `vercel metrics vercel.request.fdt_total_bytes -a sum --group-by route` and `--group-by clientUserAgent` (`--scope steve-briscoes-projects -p mtg-app`) to find the next source

## T104: Error tickets

**MEDIUM** · Ops · Built 2026-11-25 (owner asked: every failure opens a ticket in the admin panel, like reports)

Every failure opens or joins a ticket at `/admin/errors` (migration `20261125000100_error_tickets.sql`): server failures through `logError` (`apps/web/src/lib/server/error-log.ts`) and `instrumentation.ts`, browser failures through `reportClientError` (contract v41). One ticket per kind (fingerprint of source, area, code and the message's shape), the newest `app_config.error_tickets.eventsPerTicket` events kept, new kinds past `maxOpenTickets` folded into one overflow ticket.

- [ ] After the release to `main`: confirm hosted `SUPABASE_SECRET_KEY` is set for Production (tickets are written with it; without it they reach the console only, with one line per instance saying so), then trigger a failure and see its ticket
- [ ] Decide how long resolved tickets are kept (none are deleted yet), and whether a nightly job should drop them
- [ ] Watch the first week's volume: noisy warnings (`searchIndex.*`, `timeout.*`, `rateLimit.*`) may need their own filter on the page or a higher bar

## T105: Email replies to feedback reports

**HIGH** · Ops · Built 2026-11-25 (owner asked for a reply button on reports); off until email is set up

`/admin/reports` has Reply by email: the server reads the sender's account address with the service role (`feedback_report_recipient`) and sends through Resend, so the admin never sees it (migration `20261125000200_feedback_replies.sql`, `apps/web/src/lib/server/email.ts`). Until `EMAIL_FROM` and `RESEND_API_KEY` are set, the button is off and says why.

- [x] Resend verifies the sending domain (`mail.spellchasm.com`, 2026-11-25); shared with T033's sign-in SMTP
- [x] Vercel Production: `RESEND_API_KEY`, `EMAIL_FROM` (`Spell Chasm <hello@mail.spellchasm.com>`) and `EMAIL_REPLY_TO` (`contact@spellchasm.com`) set 2026-11-25; live once this branch reaches `main`
- [ ] Reply to report 2 ("my collection won't import") once it works
- [ ] Locally: `EMAIL_FROM` and `MAILPIT_URL=http://127.0.0.1:56324` in `apps/web/.env.local`, then the reply test in `e2e/feedback.spec.ts` runs instead of skipping

## T003: Deck report link destination

**LOW** · Shelved until the public release (owner, 2026-10-19); don't raise it before then

Since T077 the Report link on deck pages opens the signed-in `/feedback` form. Decide whether signed-out visitors need another way to report a deck for the public release.

---

## Later

One line each; write a full ticket when one starts.

- **T078** Steer Add with the mana shortfall (T046): favour sources of the short colours, at weight 0 until `eval:holdout` passes (owner, 2026-10-23).
- **T079** Zero-deck label (owner, 2026-10-20): when every deck behind the targets is borrowed (own count 0), `stat-targets.ts` reads "First Tymna & Thrasios deck we've seen", with a (?) saying "Targets come from each partner's other decks. Be the first to build it!" "Estimated" stays on the bracket row.
- **T013** k6 load tests for swap, add and cut: p95 uncached swap under 800 ms, add and cut under 1 s at 50 rps.
- **T017** Favorite cards or decks for quick access.
- **T018** Precon import, after checking that MTGJSON's license allows it.
- **T021** Retune `app_config.corpus.partnerPoolWeight` (0.25, set on 4 pairs) when more pair data exists, through `eval:holdout`.
- **T022** Play rate lifts weak tag matches (Reliquary Tower tops Sea Gate Restoration's swaps at a 0.65 tag score): try a tag floor or play-rate dampening against the regression fixtures.
