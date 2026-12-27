# Open tasks

Open work, most important first: the order is the priority. Importance is what a ticket does for players' experience and for affiliate conversions. A ticket holds only what is left to do. No checked boxes, state snapshots or history: git has those. A closed ticket becomes one sentence in [`tasks_closed.md`](tasks_closed.md). Ids are never reused; the next new id is T170. The admin panel's Tickets screen (`/admin/tickets`) reads both files, so keep the shapes below.

- **Now**: in progress or next up.
- **Next**: ready, after Now.
- **Waiting**: blocked on someone outside the project, or shelved by the owner; each says what unblocks it.
- **Later**: one line each (`- **Tnnn** …`); write a full ticket when one starts.

A ticket is a `### Tnnn: Title` heading, one line `Area · note`, then what is left as `- [ ]` items or a short paragraph.

## Now

### T169: A faster, simpler deck tool

Deck journey · Owner, 2026-12-27: one sprint in five parts, one pull request each. Suggestions and the crawl's order don't change

- [ ] **Swap ranks first:** it reads ids and numbers for every candidate, and cards and tag matches for the winners alone
- [ ] **Build's one long query is split**, so a first build for a commander stays clear of the 3 s limit
- [ ] Speed: review, end-to-end tests, pull request
- [ ] **Jobs end once:** an abandoned one can't turn into a success, Run now waits for a running job, a lookup whose rebuild keeps failing ends, and undoing a first collection card at once says nothing
- [ ] **A dead crawl is noticed in 10 minutes**, by one rule that everything reads
- [ ] **A commander's place in the crawl queue has a name**
- [ ] Jobs: review, tests, pull request
- [ ] **The database makes a deck with the id it is given**, private from its first moment
- [ ] **Every new deck's save carries its own id**, so saving twice can't make two decks
- [ ] Deck ids: review, end-to-end tests, pull request
- [ ] **One draft** holds a deck in progress, and reads what browsers keep today
- [ ] The store behind it, with Home and sign-in on it
- [ ] The pasted deck lives in the draft
- [ ] The built deck and its round live in the draft
- [ ] Draft: review, end-to-end tests, pull request
- [ ] **`/build` and `/build/deck`** are two pages
- [ ] **`/upgrade` and `/upgrade/deck`** are two pages; Edit decklist opens the paste page on its own
- [ ] The step is in the address, and Back goes to the step before
- [ ] Old links and sign-in emails land on the new pages
- [ ] Sprint end: review, end-to-end tests, the tours walked, pull request

### T162: Shorter tutorials, kept with the account

Onboarding · Owner, 2026-12-23: a welcome first, then what, why and how in three steps at most; finished ones never come back after a release

- [ ] The signed-in end-to-end cases on a real-data build (CI skips them)
- [ ] The migration is on hosted before or with the code: until then signed-in players see no tutorial

### T161: Tokens in the collection

Decks and collections · Owner, 2026-12-23: save lands and tokens too, each with its own printing's art, for browsing; the builder doesn't change

- [ ] After the merge: the migration is on hosted before the worker's next `sync:printings`, then that sync fills the token catalog
- [ ] Try a collection file with tokens on Moxfield, Archidekt and ManaBox

### T130: Combos at 100 cards

Deck journey · Owner, 2026-12-09: Combos stays when the deck is full; adding a combo card then needs a card to come out

- [ ] **Add Combo at 100:** the buttons are disabled with "no room" (`combos-phase.tsx`). Owner picked an app suggestion: pressing it opens a pair like Fix's, the combo card in and the best card to take out (Fix's engine: the weakest card that keeps every Deck stats line in range, never a piece of a combo the deck holds), ‹ › to browse other cards to take out, ✕ to cancel. One Undo step, like a swap
- [ ] **Full decks never reach Combos:** a deck that starts at 100 has no Add step, so Combos (inside Add) is never shown. Give full decks a way in (e.g. from Fix or Swap)
- [ ] Add reaching 100 moves on to Combos by itself; check that hand-off once the above lands

### T028: Index public deck pages

Product / SEO · Decided (owner, 2026-10-20): public decks are indexed, behind a name filter

Deck pages are `noindex` today (`robots` in `apps/web/src/app/decks/[commander]/[code]/page.tsx`) because deck names are user-written. Only public decks can be indexed: `loadDeckPage` returns null for missing and not-permitted decks alike, and `proxy.ts` 404s both.

- [ ] A name filter: a deck whose name fails it stays `noindex` and out of the sitemap
- [ ] Other public decks drop `noindex` and join the sitemaps (`apps/web/src/lib/server/sitemaps.ts`, a section of their own), at today's `/decks/[commander]/[code]` URLs
- [ ] The sitemap's deck list stays off build-time queries that grow with the catalog

### T154: Search indexing of card and commander pages

Product / SEO · From an audit of the live site, 2026-12-19

- [ ] **Googlebot's metadata in `<head>`:** on Vercel, Googlebot gets each dynamic page's title, description and canonical streamed into the body (Google applies them only after rendering, and ignores a body canonical). Adding Googlebot to `htmlLimitedBots` is not the fix: Vercel then serves it the cached page shell with no metadata at all (it bypasses the cache only for Next's own bot list; checked on the #379 preview, 2026-12-20). Look for a way to get the tags into the shell, e.g. metadata that doesn't wait on request data
- [ ] **Mobile LCP still about 6 s (lab, local build):** what is left is fixed cost, 380 KB of JS and 123 KB of fonts (all five preloaded on every page), and the home hero pile's 20 `normal` images (1.7 MB); commander pages still send 530 KB of HTML (card objects and markup classes); check the Search Console CWV report (field data) before more
- [ ] **Structured data:** WebSite and Organization on home, BreadcrumbList on commander pages (matching their Commanders / letter trail); never Product or Offer for affiliate prices
- [ ] Card image alt text (the card's name); saved deck pages `noindex, follow` until T028; the ticker's five copies of its text; mixed-case `/COMMANDER/...` paths answer 200 "not found"

### T152: Re-export the How it works videos

Home · The recordings in `apps/web/public/home`

- [ ] The MP4s with `-movflags +faststart -an`: each has its index at the end and an empty audio track, so Safari reads the end of the file first
- [ ] `-an` on the WebMs

### T149: Pair gate on a confidence bound

Scoring · Owner, 2026-12-16 · Gwen's bracket 4 build from a collection brings back Doc Ock's Henchmen: only 1 of her roughly 65 bracket 4+ decks plays it, which is 1.53% against `pairGatePlayedMin` 0.01; at bracket 3 the same deck is 0.98% and blocked

- [ ] Gate on a confidence bound of the share (one deck in 65 fails, 3 or 4 pass) rather than the raw share, behind a switch, judged by the rebuild test and a blind review as T145 was. Apply the same rule to Add's gate

### T147: Colour sources per bracket group

Scoring · Found by T143 (2026-12-16) · With band targets on, bracket 5 cEDH aims at fewer lands and basics but keeps every group's colour-source minimums, so 26 of the 31 checklist lines worse by 2+ builds were colour sources at 5 cEDH (worst: ManaBox, White sources 18 → 12 of 25)

- [ ] Colour-source minimums read the asked group's land count (or the group's own sources), behind the band-targets switch, judged by the Build checklist

### T081: Database storage and hygiene

Database · Absorbs T030 and T067

- [ ] `card_substitutes` holds one row per pair and is among the three largest tables: one row per card with id and similarity arrays is about a tenth of the size, and the depth (220) no longer binds
- [ ] `rec_events` retention: the owner picks a period, `/privacy` says it, a worker job purges
- [ ] The global pair count peaks at about 1.1 GB locally and grows with the corpus: count in row blocks with a bounded top list per card, or raise `globalMinDecks`
- [ ] `search_index_queue` keeps its indexes at full size after the queue drains (480 MB on hosted with no rows, 2026-12-18): reindex it on hosted (an owner step) and keep it from growing back
- [ ] Invalid commander-pair keys: `commander_keys` rows that aren't a legal pair and have no `commander_stats` row render empty commander pages; delete them or mark them missing for pages and `proxy.ts`, writing only those rows, and stop `aggregate:corpus` creating them
- [ ] Leftovers of the T153 drops, for the next migration that re-creates each function: `save_deck` still computes `legal`, which nothing reads since `decks.include_in_corpus` went; `serving_swap_candidates` carries a comment naming the dropped `rec_swap_candidates`

### T043: A crawl database role that is not `service_role`

Security

The search API on the VPS holds `SUPABASE_SERVICE_ROLE_KEY`, which bypasses RLS everywhere (`auth` included), in the process that serves public endpoints.

- [ ] A Postgres role with execute on the `crawl_*` functions only (`20260922000300_deck_crawl_corpus.sql`), and a JWT minted for it (Supabase's secret keys all map to `service_role`) replacing the key (`services/search-api/internal/config/config.go`)
- [ ] `TestLiveStoreRoundTrip` passes with the role, and a direct table read with it is refused
- [ ] The secrets table in `deploy/README.md` updated

### T051: Test gaps

Testing · Absorbs T015

- [ ] `analyzeDeck` in `deck-journey.spec.ts` waits for the recommendations or the lookup sheet before dismissing (Chulane has no local corpus, so the sheet opens late and blocks the page); the specs pass with `E2E_LOCAL_DATA=1` and in CI
- [ ] `supabase/tests/collection-import.sql` checks the two limits it leaves out: `maxImportRows` (`save_collection_rows`) and `maxOpenImports` (`start_collection_import`)

### T115: Worker settings editable from the admin panel

Admin · Owner request 2026-12-02

The admin Settings screen (`apps/web/src/lib/admin/settings.ts`) edits `app_config.worker`, validated and audited. Left: `app_config.topdeck`, `app_config.edhrec` and the crawl's pace (`app_config.archidekt`) on the same screen, each with a schema that matches what the worker or the crawl reads.

### T167: SpellChasm in the sign-in emails

Accounts · Owner step, 2026-12-26 · Supabase's hosted templates don't follow the repo, so both emails still say "Spell Chasm"

- [ ] Supabase → Authentication → Emails: paste `supabase/templates/confirm-signup.html` and `sign-in.html` again. After pasting, each must still end in `</html>`
- [ ] Their two subjects, as in `supabase/config.toml`

### T168: SpellChasm as the email sender's name

Accounts · Owner step, 2026-12-26 · Feedback replies go out under the old name

- [ ] Vercel → `EMAIL_FROM`: `SpellChasm <hello@mail.spellchasm.com>`, then a redeploy for it to take effect

## Next

### T159: Coverage and comparison sentences left out of T158

Deck journey · Review and Swap count only mass removal and targeted removal inside Removal, and say a gain or a loss only where the text or tags prove it. Card counts for the tags below are from local data, 2026-12-21

- [ ] **Artifact and enchantment removal:** the tags name both (`removal-artifact` 1,235 cards, `removal-enchantment` 1,074), all inside Removal
- [ ] **Countermagic:** `counterspell` names it (565), but in the tags it is not under Removal (63 are also removal; the tag sits under `blue-effect`)
- [ ] **Mana rocks, mana creatures, land ramp, rituals:** `mana-rock` (400), `mana-dork` (465), `land-ramp` (657, 44 of them lands) and `ritual` (71), all inside Ramp
- [ ] **Draw and impulse draw:** `draw` (4,513) and `impulse` (598), both inside Card advantage; `impulsive-draw` (275) is a second tag for the latter, so decide which count
- [ ] **Recursion:** `recursion` (2,336) is only partly inside Card advantage (886) and includes cards that bring only themselves back (`recursion-self`, 535)
- [ ] **One against many protected:** the tags can't separate them: `protects-all` (305) names many, but 249 of those are also `protects-creature` (997), and `protects-self` (1,396) is not under Protection. Needs the rules text
- [ ] **Untapped, conditional and utility lands:** `tapland` (519) and `conditional-tapland` (189, not a child of `tapland`) name lands that can enter tapped, but no tag says a land enters untapped and a missing tag is no proof; `utility-land` (718 of 1,320 lands, scry taplands among them) is too broad as it stands
- [ ] **Targets** for any of these sub-categories only after they are validated against real decks; until then, counts alone
- [ ] **Comparison sentences left out:** damage that depends on something, overload, other alternative costs, ward
- [ ] **The targets' population as data:** `journey/population.ts` reads it back from the label's wording; have `statTargetsFor` hand it over as structured data
- [ ] **Split `sentences.ts`** into detection, evidence and wording before it grows

### T166: Mana bases the new land order reads a little worse

Scoring · Left by T163 (2026-12-26), measured on the rebuild test's development half; small samples, so confirm on fresh decks before changing anything

- [ ] **Two colors, from a collection:** over 59 builds from real collections the new order's read better than the old one's in 37.5% of pairs (27.7 to 47.6), where 50% is no difference; 25 of the 59 changed. The same builds from the test's binders show no lean (50.6%, 48.7 to 52.5, over 313)
- [ ] **Four and five colors, from all cards:** 15 of 63 builds end with a color short of its sources, from 12. Taking the land that makes the most short colors first left none of the 63 short, but cut shock and check lands in three-color decks to about 28% (players' own 53% and 45%) and put Reflecting Pool, City of Brass and Mana Confluence in over 80% of them (players' own about 10%), so it isn't a rule for every deck

## Waiting

## Later

- **T018** Precon import, after checking that MTGJSON's license allows it.
- **T121** How we measure a better recommendation (owner 2026-12-05): decide what "better" means before any ranking sprint (swipe accept rates once traffic allows, a blind review through `/rate`, deck revisions, tournament results). Measure the two journeys players take (a complete pasted deck to improve; a collection building a deck) with the half-finished-deck hold-out kept as a harm guard only; keep deck revisions in the corpus (schema change, owner approval) for a revision test of cuts and swaps; keep near-duplicates of a graded deck out of the rebuild test; pair affinity as on-plan and off-plan learned features.
- **T133** Deck score and a second Build pass, after T131 and T132: card grades plus pairs, EASE and the plan and role bands; after the greedy build, swap passes that raise the deck score, reported card by card and graded on T132's checks and the rebuild test (`eval:ranker --rebuild --live --health <row>`, the row from `eval:health --fit`). The score Build aims for is fitted here; T132's score only judges and Build never reads it (owner 2026-12-17). What T132 leaves (2026-12-18): its score tells a damaged deck from an intact one in 98% of pairs but an upgraded precon from stock in only 67%, so between two intact builds read a share near 50% as no difference; the baseline to beat is today's builds, which already score above the player's own deck in 59% to 72% of pairs and differ between the two live scorers by a small lean at most (the learned row's read better on the early turns and instant-speed answers, the blend's on shared theme from a binder); and T132's final half of precon commanders is spent, so a score fitted here needs its own commanders kept aside. Owner, 2026-12-15 (from T144): also try build-then-repair, filling by score with the power package (win route, Game Changers) locked and no card-type or curve quotas, then Fix's engine swapping the weakest cards until types and curve are in range; compare with T144's power-first order on the checklist and bracket reach.
- **T155** Card grade refit (from T131's review, 2026-12-20): the shipped HU row was fitted with `game changer × bracket` read in precon kept-against-cut groups, whose bracket the kept stock cards help set; the fit now zeroes it there (`PRECON_ZEROED_FEATURES`). Refit HU with it at the grade's next refit and judge the new row on the rebuild test before it replaces the shipped one (HU's weight on that column came out about a third of H's, which reads no precons).
- **T134** Build intent under advanced filters (owner 2026-12-09): Build guesses the plan from the commander (T122's plan model, in the gitignored `experiments/plans-t122/`) and says which; advanced filters let the player pick plan, bracket and budget, read by T131's fit and price inputs.
- **T137** Board wipes in Build (owner, 2026-12-09): at least one board wipe is standard in a Commander deck, but Build's roles are Ramp, Card advantage, Removal and Protection, and wipes count as Removal. First measure how often builds from the rebuild test hold no wipe (the owner expects play rate fills it anyway); only if many do, add a wipe role or band (target from the commander's decks) and grade it on the rebuild test.
- **T017** Favorite cards or decks for quick access.
- **T079** Zero-deck label (owner, 2026-10-20): when every deck behind the targets is borrowed (own count 0), `stat-targets.ts` reads "First Tymna & Thrasios deck we've seen", with a (?) saying "Targets come from each partner's other decks. Be the first to build it!" "Estimated" stays on the bracket row.
- **T022** Play rate lifts weak tag matches (Reliquary Tower tops Sea Gate Restoration's swaps at a 0.65 tag score): try a tag floor or play-rate dampening against the regression fixtures.
- **T078** Steer Add with the mana shortfall (T046; owner, 2026-10-23): favour sources of the short colours. The blend's `mana` component exists at weight 0, but Add ranks on the learned row, which has no mana input: add the shortfall as an input to that row, at weight 0 until `eval:holdout` passes.
- **T014** Swap votes into scoring: run the `/rate` blind eval (2 raters, 50 cases × 5 commanders, precision@5 and MRR), then read vote counts into `rankSwaps` and pass `eval:holdout`; one candidate measure for T121.
- **T116** TopDeck evaluation and the switch: counting TopDeck decks failed the gate on 2026-12-03 (adds recall −1.75 points, cuts precision +2.4); re-measure after a few weeks of syncs or with TopDeck as its own learned input, and the owner turns on **Count in recommendations** only if a measurement passes. Turning it on first makes Build's band pair gate (T145, `pairGateRate`) skip the cedh band, which would otherwise count TopDeck decks twice.
- **T013** k6 load tests for swap, add and cut: p95 uncached swap under 800 ms, add and cut under 1 s at 50 rps.
- **T075** Evaluation gate fixes: judge buckets on the paired difference; move cuts to m(c | D − c) or record that they keep `scoreCuts`; the clustering holdout hash, bracket-3-only ranking, planted-only cut precision, ungated collection recall and buy list, no check of the TypeScript precompute copy; rare-card pair lift; owned twins pooled per group; the per-key pair pass keyed on what the commander pass merged; mana data in the evaluation (its own baseline); the time split at hosted EDHREC's month; estimator agreement with declared brackets.
- **T151** The bracket check's fallback curve (found by T132, 2026-12-17): when a commander's bracket group is too small for its own targets, `--bracket-builds` aims and grades at the commander's own curve, unblended, where the site blends it toward typical decks (`targetsOf` against `servedTargetsOf` in `eval-bracket-builds.ts`). Read the site's lines there too and take a new Build checklist baseline; the 50 most-decked commanders barely move, the smaller-commander strata do.
- **T150** A strength proxy from a rules engine run as an outside tool (Forge; check the licence first), beside T132's deck-health checks.
- **T021** Retune `app_config.corpus.partnerPoolWeight` (0.25, set on 4 pairs) when more pair data exists, through `eval:holdout`.
