package crawl

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func newFakeRunner(store Store, getter Getter, src Source) *Runner {
	return NewRunner(src, getter, store, slog.New(slog.NewTextHandler(io.Discard, nil)), "test-client")
}

// fakeSource's wire format is trivial so the run loop is what is tested. A list body is one deck per line, either
// "id" or "id@<RFC 3339 listed update time>", and a line "+more" says another page follows. A deck body is JSON with
// commanders, cards and updatedAt. An id starting with "bad-" is a deck that does not qualify; one starting with
// "odd-" is a deck page that no longer parses.
type fakeSource struct {
	name   string
	domain string
}

const moreMarker = "+more"

func (s fakeSource) Name() string { return s.name }
func (s fakeSource) ListURL(commanderName string, page int) string {
	return "https://" + s.domain + "/list?commander=" + url.QueryEscape(commanderName) + "&page=" + strconv.Itoa(page)
}
func (s fakeSource) DeckURL(id string) string { return "https://" + s.domain + "/deck/" + id }

func (s fakeSource) ParseList(body []byte) (ListPage, error) {
	var page ListPage
	for _, line := range strings.Split(strings.TrimSpace(string(body)), "\n") {
		line = strings.TrimSpace(line)
		switch {
		case line == "":
			continue
		case line == moreMarker:
			page.HasNext = true
			continue
		case strings.HasPrefix(line, "<"):
			return ListPage{}, &ShapeError{What: "deck list", Detail: "not a list"}
		}
		line, views, _ := strings.Cut(line, "#")
		id, listed, _ := strings.Cut(line, "@")
		entry := Entry{ID: id}
		if views != "" {
			n, err := strconv.Atoi(views)
			if err != nil {
				return ListPage{}, err
			}
			entry.Views = n
		}
		if listed != "" {
			t, err := time.Parse(time.RFC3339, listed)
			if err != nil {
				return ListPage{}, err
			}
			entry.UpdatedAt = t
		}
		page.Entries = append(page.Entries, entry)
	}
	return page, nil
}

func (s fakeSource) ParseDeck(body []byte, id string) (Deck, error) {
	if strings.HasPrefix(id, "bad-") {
		return Deck{}, &NotQualified{ID: id, Reason: "not a 100-card deck"}
	}
	if strings.HasPrefix(id, "odd-") {
		return Deck{}, &ShapeError{What: "deck", Detail: "a card entry has no oracle id"}
	}
	var d struct {
		Commanders []string       `json:"commanders"`
		Cards      map[string]int `json:"cards"`
		UpdatedAt  time.Time      `json:"updatedAt"`
		Bracket    *int           `json:"bracket"`
	}
	if err := json.Unmarshal(body, &d); err != nil {
		return Deck{}, err
	}
	size := len(d.Commanders)
	for _, n := range d.Cards {
		size += n
	}
	return Deck{ID: id, Commanders: d.Commanders, Cards: d.Cards, Size: size, UpdatedAt: d.UpdatedAt, DeclaredBracket: d.Bracket}, nil
}

func deckBody(updated string, commanders []string, cards map[string]int) []byte {
	payload, _ := json.Marshal(map[string]any{
		"commanders": commanders,
		"cards":      cards,
		"updatedAt":  updated,
	})
	return payload
}

// ledBy is a deck body led by one commander, with one card that makes it distinct.
func ledBy(commanderOracleID, card string) []byte {
	return deckBody("2026-09-20T00:00:00Z", []string{commanderOracleID}, map[string]int{card: 1})
}

// fakeGetter answers known URLs from a fixture map, or stands in for a wall.
type fakeGetter struct {
	pages    map[string][]byte
	blockAll bool
	policy   Policy
	requests map[string]int
	// URLs that answer an HTTP status instead of a body, so a test can stage a deck that has gone since it was
	// listed - the ordinary consequence of crawling at the polite pace.
	statuses map[string]int
	// How many 429s the source has answered. A real Fetcher widens its own pace; this only has to report the count,
	// which is what the run loop reads to record where the pushback happened.
	throttles int
}

func (g *fakeGetter) Get(_ context.Context, rawurl string) ([]byte, error) {
	if g.requests == nil {
		g.requests = map[string]int{}
	}
	g.requests[rawurl]++
	if g.blockAll {
		return nil, &Blocked{URL: rawurl}
	}
	if status, ok := g.statuses[rawurl]; ok {
		return nil, &HTTPError{Status: status, URL: rawurl}
	}
	if body, ok := g.pages[rawurl]; ok {
		return body, nil
	}
	return nil, fmt.Errorf("no fixture for %s", rawurl)
}

func (g *fakeGetter) SetPolicy(p Policy) { g.policy = p }

func (g *fakeGetter) Throttles() int { return g.throttles }

// fakeStore stands in for the database, including the two behaviours the run depends on: the queue leaves out
// commanders this run already finished, and an upsert records the listed update time.
type fakeStore struct {
	policy         Policy
	state          CrawlState
	commanders     []Commander
	finishedBy     map[int]int64 // commander card id -> the run that last finished it
	visits         map[int]CommanderResult
	visitOrder     []int
	seeded         int
	held           map[string]HeldDeck
	upserts        []DeckRow
	unknownCards   map[string]bool // ids the database refuses: decks naming one come back unresolved, not stored
	runID          int64
	created        int
	finished       []RunSummary
	finishCtxErr   error
	claimed        int64 // the run holding the claim, 0 when free
	claimStale     bool  // the store reports the previous claim as stale and hands it over
	claimLoses     bool
	claimRetried   bool // the claim's first try landed but its reply was lost, so the retry finds this run holding it
	probeOK        bool
	cursor         string
	disabledReason string
	progress       []RunSummary // every progress report, in order
	progressAt     []time.Time  // when each came
	calls          []string     // the run-level calls in order, so a test can check what came first
	tickets        []LogEntry   // every error ticket written, in order
	ticketsFail    bool         // log_error_event fails, as when the database is briefly unreachable
	ineligible     map[string]time.Time
	reasons        map[string]string // why each ineligible deck was turned down
	ineligibleErr  error             // the ineligible-deck calls fail, as on a database without the table yet
	versionsErr    error             // crawl_deck_versions fails, as when the database drops the connection
	usedToday      time.Duration     // what crawl_used_today answers: the day's allowance already spent
	usedTodayErr   error
	claimErr       error // crawl_claim fails after the client's retries
}

func newStore(commanders ...Commander) *fakeStore {
	return &fakeStore{policy: Defaults{}.Policy(), commanders: commanders}
}

func (s *fakeStore) Policy(context.Context) (Policy, error)         { return s.policy, nil }
func (s *fakeStore) CrawlState(context.Context) (CrawlState, error) { return s.state, nil }
func (s *fakeStore) SeedCommanders(context.Context) (int, error)    { s.seeded++; return 0, nil }
func (s *fakeStore) NextCommanders(_ context.Context, runID int64, limit int) ([]Commander, error) {
	var out []Commander
	for _, c := range s.commanders {
		if s.finishedBy[c.CardID] == runID || s.visits[c.CardID].Outcome == OutcomeNotFound {
			continue
		}
		if len(out) == limit {
			break
		}
		out = append(out, c)
	}
	return out, nil
}
func (s *fakeStore) FinishCommander(_ context.Context, runID int64, cardID int, result CommanderResult) error {
	if s.finishedBy == nil {
		s.finishedBy, s.visits = map[int]int64{}, map[int]CommanderResult{}
	}
	s.finishedBy[cardID] = runID
	s.visits[cardID] = result
	s.visitOrder = append(s.visitOrder, cardID)
	return nil
}
func (s *fakeStore) DeckVersions(_ context.Context, ids []string) (map[string]HeldDeck, error) {
	if s.versionsErr != nil {
		return nil, s.versionsErr
	}
	out := map[string]HeldDeck{}
	for _, id := range ids {
		if held, ok := s.held[id]; ok {
			out[id] = held
		}
	}
	return out, nil
}
func (s *fakeStore) IneligibleDecks(_ context.Context, ids []string) (map[string]time.Time, error) {
	out := map[string]time.Time{}
	for _, id := range ids {
		if at, ok := s.ineligible[id]; ok {
			out[id] = at
		}
	}
	return out, s.ineligibleErr
}
func (s *fakeStore) SetIneligible(_ context.Context, id, reason string, listedUpdatedAt time.Time) error {
	if s.ineligibleErr != nil {
		return s.ineligibleErr
	}
	if reason == "" {
		delete(s.ineligible, id)
		delete(s.reasons, id)
		return nil
	}
	if s.ineligible == nil {
		s.ineligible, s.reasons = map[string]time.Time{}, map[string]string{}
	}
	s.ineligible[id], s.reasons[id] = listedUpdatedAt, reason
	return nil
}
func (s *fakeStore) UpsertDecks(_ context.Context, rows []DeckRow) ([]UnresolvedDeck, error) {
	if s.held == nil {
		s.held = map[string]HeldDeck{}
	}
	var unresolved []UnresolvedDeck
	for _, row := range rows {
		var missing []string
		for _, id := range row.Commanders {
			if s.unknownCards[id] {
				missing = append(missing, id)
			}
		}
		for id := range row.Cards {
			if s.unknownCards[id] {
				missing = append(missing, id)
			}
		}
		if len(missing) > 0 {
			unresolved = append(unresolved, UnresolvedDeck{DeckID: row.SourceDeckID, Missing: missing})
			continue
		}
		s.held[row.SourceDeckID] = HeldDeck{Hash: row.ContentHash, ListedUpdatedAt: row.ListedUpdatedAt}
		s.upserts = append(s.upserts, row)
	}
	return unresolved, nil
}
func (s *fakeStore) UsedToday(context.Context) (time.Duration, error) {
	return s.usedToday, s.usedTodayErr
}
func (s *fakeStore) CreateRun(context.Context) (int64, error) {
	s.calls = append(s.calls, "create")
	s.created++
	s.runID++
	return s.runID, nil
}
func (s *fakeStore) FinishRun(ctx context.Context, _ int64, summary RunSummary) error {
	s.finishCtxErr = ctx.Err()
	s.finished = append(s.finished, summary)
	return nil
}
func (s *fakeStore) RunProgress(_ context.Context, _ int64, summary RunSummary) error {
	s.calls = append(s.calls, "progress")
	s.progress = append(s.progress, summary)
	s.progressAt = append(s.progressAt, time.Now())
	return nil
}
func (s *fakeStore) CloseStaleRuns(context.Context) (int, error) {
	s.calls = append(s.calls, "sweep")
	return 0, nil
}
func (s *fakeStore) Claim(_ context.Context, runID int64, _ string) (Claim, error) {
	s.calls = append(s.calls, "claim")
	if s.claimErr != nil {
		return Claim{}, s.claimErr
	}
	if s.claimLoses {
		return Claim{Claimed: false, HeldBy: 42}, nil
	}
	if s.claimRetried {
		// What crawl_claim answers when the claim is fresh and held: not claimed, held by the holder (this run).
		s.claimed = runID
		return Claim{Claimed: false, HeldBy: runID}, nil
	}
	tookOver := s.claimStale
	s.claimed = runID
	return Claim{Claimed: true, TookOver: tookOver, HeldBy: runID}, nil
}
func (s *fakeStore) ReleaseClaim(_ context.Context, runID int64) error {
	if s.claimed == runID {
		s.claimed = 0
	}
	return nil
}
func (s *fakeStore) SetCursor(_ context.Context, id string) error { s.cursor = id; return nil }
func (s *fakeStore) SetProbeOK(context.Context) error             { s.probeOK = true; return nil }
func (s *fakeStore) Disable(_ context.Context, reason string) error {
	s.disabledReason = reason
	return nil
}
func (s *fakeStore) LogError(_ context.Context, entry LogEntry) error {
	if s.ticketsFail {
		return fmt.Errorf("log_error_event: connection refused")
	}
	s.tickets = append(s.tickets, entry)
	return nil
}

var src = fakeSource{name: "src", domain: "src.test"}

// liesa is a commander on her first visit; the tests' decks led by her carry her oracle id.
var liesa = Commander{CardID: 1, OracleID: "oc-liesa", Name: "Liesa, Forgotten Archangel"}

func revisit(c Commander) Commander {
	c.Visited = true
	c.QueryName = c.Name
	return c
}

func run(t *testing.T, store *fakeStore, getter *fakeGetter) Result {
	t.Helper()
	res, err := newFakeRunner(store, getter, src).Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return res
}

// Two crons that fire together are settled by the store's claim: the loser crawls nothing and says so.
func TestRunLosesTheClaimIsBusy(t *testing.T) {
	store := newStore(liesa)
	store.claimLoses = true
	res := run(t, store, &fakeGetter{})
	if !res.AlreadyBusy {
		t.Fatalf("should report busy after losing the claim: %+v", res)
	}
	if store.claimed != 0 {
		t.Fatalf("loser must not hold the claim: %d", store.claimed)
	}
	if len(store.finished) != 1 || store.finished[0].State != "failed" {
		t.Fatalf("the loser's own run row should be closed failed: %+v", store.finished)
	}
}

// The store retries a claim whose reply was lost. When the first try had landed, crawl_claim answers the retry with
// "held by" this run: that is this run's claim, and it crawls.
func TestRunKeepsAClaimItsOwnRetryFindsHeld(t *testing.T) {
	store := newStore(liesa)
	store.claimRetried = true
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	res := run(t, store, getter)
	if res.AlreadyBusy {
		t.Fatal("a claim held by this run is not someone else's")
	}
	if res.Summary.State != "succeeded" || res.Summary.DecksWritten != 1 {
		t.Fatalf("the run should crawl under its own claim: %+v", res.Summary)
	}
	if store.claimed != 0 {
		t.Fatalf("the run should release its claim at the end: held by %d", store.claimed)
	}
}

// A crawl whose container died leaves its claim behind. The store hands it over, and the run says so rather than
// waiting for a human to clear the row.
func TestRunTakesOverAStaleClaim(t *testing.T) {
	store := newStore(liesa)
	store.claimStale = true
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	res := run(t, store, getter)
	if res.Summary.State != "succeeded" || res.Summary.DecksWritten != 1 {
		t.Fatalf("a taken-over claim still crawls: %+v", res.Summary)
	}
}

func TestRunDisabledIsANoop(t *testing.T) {
	store := newStore(liesa)
	store.state = CrawlState{Disabled: true, DisabledReason: "Cloudflare"}
	res := run(t, store, &fakeGetter{})
	if store.created != 0 || res.Summary.State != "failed" {
		t.Fatalf("disabled run should create nothing: %+v, created=%d", res, store.created)
	}
}

// The first visit reads page 1 only and writes what it found, and the run records the visit, the probe and where it
// started. The queue is seeded first so a new catalog commander reaches it.
func TestFirstVisitReadsTheFirstPageOnly(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n222\n" + moreMarker + "\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
	}}
	res := run(t, store, getter)
	if res.Summary.State != "succeeded" || res.Summary.DecksWritten != 2 || res.Summary.CommandersVisited != 1 {
		t.Fatalf("summary: %+v", res.Summary)
	}
	if getter.requests[src.ListURL(liesa.Name, 2)] != 0 {
		t.Fatal("a first visit must not read past page 1")
	}
	visit := store.visits[liesa.CardID]
	if visit.Outcome != OutcomeDone || visit.Counted != 2 || visit.QueryName != liesa.Name {
		t.Fatalf("visit: %+v", visit)
	}
	if store.seeded != 1 || !store.probeOK || store.cursor != "111" || store.claimed != 0 {
		t.Fatalf("seeded=%d probe=%v cursor=%q claimed=%d", store.seeded, store.probeOK, store.cursor, store.claimed)
	}
	if got := store.upserts[0].ContentHash; got != contentHash([]string{liesa.OracleID}, map[string]int{"aaa": 1}) {
		t.Fatalf("hash: %s", got)
	}
	if store.upserts[0].DeckSize != 2 {
		t.Fatalf("deck size should be carried: %d", store.upserts[0].DeckSize)
	}
}

// One run works down the queue, one commander after another, until the queue is empty.
func TestRunVisitsCommandersInQueueOrder(t *testing.T) {
	edgar := Commander{CardID: 2, OracleID: "oc-edgar", Name: "Edgar Markov"}
	store := newStore(liesa, edgar)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.ListURL(edgar.Name, 1): []byte("222\n"),
		src.DeckURL("222"):         ledBy(edgar.OracleID, "bbb"),
	}}
	res := run(t, store, getter)
	if res.Summary.CommandersVisited != 2 || fmt.Sprint(store.visitOrder) != "[1 2]" {
		t.Fatalf("visited %v: %+v", store.visitOrder, res.Summary)
	}
}

// The commander search also finds decks that merely run the card. Such a deck is kept - it is a real deck, already
// fetched - but it does not count toward this commander, and a first visit that finds only those is logged.
func TestDecksLedByAnotherCommanderAreKeptNotCounted(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy("oc-someone-else", "aaa"),
	}}
	res := run(t, store, getter)
	visit := store.visits[liesa.CardID]
	if res.Summary.DecksWritten != 1 || visit.Counted != 0 || visit.WrongCommander != 1 {
		t.Fatalf("summary %+v, visit %+v", res.Summary, visit)
	}
	if visit.Outcome != OutcomeNoLedDecks {
		t.Fatalf("a first visit with no decks it leads belongs in the verification log: %+v", visit)
	}
}

// A two-faced commander is tried under its front face when the full name finds nothing, and the name that worked is
// recorded for next time.
func TestNotFoundTriesTheFrontFace(t *testing.T) {
	esika := Commander{CardID: 3, OracleID: "oc-esika", Name: "Esika, Queen of the Hold // The Prismatic Bridge"}
	store := newStore(esika)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(esika.Name, 1):                 []byte(""),
		src.ListURL("Esika, Queen of the Hold", 1): []byte("111\n"),
		src.DeckURL("111"):                         ledBy(esika.OracleID, "aaa"),
	}}
	run(t, store, getter)
	visit := store.visits[esika.CardID]
	// `exhausted`, not `done`: the fixture's list has no second page, so there is nothing more to fetch for this
	// commander. That distinction is worth keeping - it says the source has fewer decks for it than a page holds.
	if visit.Outcome != OutcomeExhausted || visit.QueryName != "Esika, Queen of the Hold" || visit.Counted != 1 {
		t.Fatalf("visit: %+v", visit)
	}
}

// The author's bracket travels with the deck to the store, and a deck without one sends none.
func TestTheDeclaredBracketReachesTheStore(t *testing.T) {
	store := newStore(liesa)
	rated, _ := json.Marshal(map[string]any{
		"commanders": []string{liesa.OracleID}, "cards": map[string]int{"aaa": 1}, "updatedAt": "2026-09-20T00:00:00Z", "bracket": 3,
	})
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n222\n"),
		src.DeckURL("111"):         rated,
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
	}}
	run(t, store, getter)
	brackets := map[string]*int{}
	for _, row := range store.upserts {
		brackets[row.SourceDeckID] = row.DeclaredBracket
	}
	if b := brackets["111"]; b == nil || *b != 3 {
		t.Fatalf("a rated deck lost its bracket: %v", b)
	}
	if b, ok := brackets["222"]; !ok || b != nil {
		t.Fatalf("an unrated deck should send none: %v", b)
	}
}

// A commander the source has nothing for is recorded as not found - the verification log - and the run moves on.
func TestNotFoundIsLoggedAndTheRunMovesOn(t *testing.T) {
	ghost := Commander{CardID: 4, OracleID: "oc-ghost", Name: "Nobody Plays Me"}
	store := newStore(ghost, liesa)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(ghost.Name, 1): []byte(""),
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	res := run(t, store, getter)
	if store.visits[ghost.CardID].Outcome != OutcomeNotFound {
		t.Fatalf("ghost: %+v", store.visits[ghost.CardID])
	}
	if res.Summary.State != "succeeded" || store.visits[liesa.CardID].Counted != 1 {
		t.Fatalf("the run should carry on past a commander with no decks: %+v", res.Summary)
	}
}

// A not_found visit opens one ticket for that commander, keyed so its retries join the same ticket, with the plain
// facts an admin needs to look it up.
func TestNotFoundOpensOneTicketPerCommander(t *testing.T) {
	ghost := Commander{CardID: 4, OracleID: "oc-ghost", Name: "Nobody Plays Me"}
	store := newStore(ghost, liesa)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(ghost.Name, 1): []byte(""),
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	run(t, store, getter)
	if len(store.tickets) != 1 {
		t.Fatalf("want one ticket, got %+v", store.tickets)
	}
	ticket := store.tickets[0]
	if ticket.Area != "crawl.src.not_found" || ticket.Code != OutcomeNotFound || ticket.Level != "error" {
		t.Fatalf("ticket: %+v", ticket)
	}
	if ticket.Fingerprint != Fingerprint("crawl.src.not_found", "4") || len(ticket.Fingerprint) != 64 {
		t.Fatalf("fingerprint should key on the area and card id: %s", ticket.Fingerprint)
	}
	if ticket.Message != "Src lists no decks for Nobody Plays Me" {
		t.Fatalf("message: %s", ticket.Message)
	}
	d := ticket.Detail
	if d["cardId"] != 4 || d["oracleId"] != "oc-ghost" || d["nameTried"] != ghost.Name ||
		d["listUrl"] != src.ListURL(ghost.Name, 1) || d["triedFrontFace"] != false || d["givenUp"] != false {
		t.Fatalf("detail: %+v", d)
	}
	if d["notFoundSince"] == "" || d["notFoundSince"] != d["latestNotFound"] {
		t.Fatalf("a first miss starts its streak now: %+v", d)
	}
}

// A retry that misses again reports when the streak began; the last one says the queue gave the commander up.
func TestTheLastNotFoundTrySaysItGaveUp(t *testing.T) {
	since := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	ghost := Commander{CardID: 4, OracleID: "oc-ghost", Name: "Esika // Bridge", Visited: true,
		NotFoundSince: &since, NotFoundLastTry: true}
	store := newStore(ghost)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(ghost.Name, 1): []byte(""),
		src.ListURL("Esika", 1):    []byte(""),
	}}
	runner := newFakeRunner(store, getter, src)
	runner.now = func() time.Time { return since.Add(300 * 24 * time.Hour) }
	if _, err := runner.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(store.tickets) != 1 {
		t.Fatalf("want one ticket, got %+v", store.tickets)
	}
	ticket := store.tickets[0]
	if ticket.Message != "Src lists no decks for Esika // Bridge; given up after 300 days" {
		t.Fatalf("message: %s", ticket.Message)
	}
	d := ticket.Detail
	if d["notFoundSince"] != "2026-01-01T00:00:00Z" || d["givenUp"] != true || d["triedFrontFace"] != true ||
		d["nameTried"] != "Esika" {
		t.Fatalf("detail: %+v", d)
	}
}

// A ticket that cannot be written costs the crawl nothing: the commander is still recorded and the run goes on.
func TestAFailedTicketWriteDoesNotStopTheRun(t *testing.T) {
	ghost := Commander{CardID: 4, OracleID: "oc-ghost", Name: "Nobody Plays Me"}
	store := newStore(ghost, liesa)
	store.ticketsFail = true
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(ghost.Name, 1): []byte(""),
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	res := run(t, store, getter)
	if store.visits[ghost.CardID].Outcome != OutcomeNotFound || store.visits[liesa.CardID].Counted != 1 ||
		res.Summary.State != "succeeded" {
		t.Fatalf("the run should carry on: %+v %+v", store.visits, res.Summary)
	}
}

// A revisit grows a commander's sample (owner rule 2026-12-28): page 1, then on until it has stored its share of new
// decks. It stops mid-page once it has.
func TestARevisitReadsOnUntilItsShareOfNewDecks(t *testing.T) {
	store := newStore(revisit(liesa))
	store.policy.RevisitNewDecks = 3
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n" + moreMarker + "\n"),
		src.ListURL(liesa.Name, 2): []byte("222\n333\n444\n" + moreMarker + "\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
		src.DeckURL("333"):         ledBy(liesa.OracleID, "ccc"),
		src.DeckURL("444"):         ledBy(liesa.OracleID, "ddd"),
	}}
	run(t, store, getter)
	visit := store.visits[liesa.CardID]
	if visit.Outcome != OutcomeDone || visit.Fetched != 3 || visit.Counted != 3 {
		t.Fatalf("visit: %+v", visit)
	}
	if getter.requests[src.DeckURL("444")] != 0 || getter.requests[src.ListURL(liesa.Name, 3)] != 0 {
		t.Fatal("a revisit went past its share of new decks")
	}
}

// Page 1 is read whole, however many of its decks are new: the share only decides whether to read further.
func TestARevisitReadsAllOfPageOne(t *testing.T) {
	store := newStore(revisit(liesa))
	store.policy.RevisitNewDecks = 1
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n222\n333\n" + moreMarker + "\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
		src.DeckURL("333"):         ledBy(liesa.OracleID, "ccc"),
	}}
	run(t, store, getter)
	visit := store.visits[liesa.CardID]
	if visit.Outcome != OutcomeDone || visit.Fetched != 3 {
		t.Fatalf("visit: %+v", visit)
	}
	if getter.requests[src.ListURL(liesa.Name, 2)] != 0 {
		t.Fatal("a revisit that met its share on page 1 read page 2")
	}
}

// A held deck whose listed time has not moved costs no request, so it does not count toward the share: a revisit whose
// page 1 is all unchanged reads on.
func TestUnchangedDecksDoNotCountTowardTheShare(t *testing.T) {
	store := newStore(revisit(liesa))
	store.policy.RevisitNewDecks = 1
	sept1 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	store.held = map[string]HeldDeck{
		"111": {Hash: contentHash([]string{liesa.OracleID}, map[string]int{"aaa": 1}), ListedUpdatedAt: sept1},
	}
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111@2026-09-01T00:00:00Z\n" + moreMarker + "\n"),
		src.ListURL(liesa.Name, 2): []byte("222\n"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
	}}
	run(t, store, getter)
	visit := store.visits[liesa.CardID]
	if getter.requests[src.DeckURL("111")] != 0 || visit.Fetched != 1 || visit.Counted != 1 {
		t.Fatalf("visit: %+v", visit)
	}
	if visit.Outcome != OutcomeExhausted {
		t.Fatalf("the list ran out before the share: %+v", visit)
	}
}

// A held deck that changed is refreshed and does not count toward the share, however many of them there are.
func TestChangedDecksDoNotCountTowardTheShare(t *testing.T) {
	store := newStore(revisit(liesa))
	store.policy.RevisitNewDecks = 1
	sept1 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	store.held = map[string]HeldDeck{
		"111": {Hash: contentHash([]string{liesa.OracleID}, map[string]int{"old": 1}), ListedUpdatedAt: sept1},
	}
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111@2026-09-10T00:00:00Z\n" + moreMarker + "\n"),
		src.ListURL(liesa.Name, 2): []byte("222\n333\n" + moreMarker + "\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
	}}
	run(t, store, getter)
	visit := store.visits[liesa.CardID]
	if visit.Outcome != OutcomeDone || visit.Written != 2 || getter.requests[src.DeckURL("333")] != 0 {
		t.Fatalf("one refreshed and one new deck, then done: %+v", visit)
	}
}

// The list runs most viewed first, so the first deck under the floor ends it: nothing after it is fetched, no further
// page is read, and the commander waits as one whose list ran out.
func TestTheViewFloorEndsTheList(t *testing.T) {
	store := newStore(revisit(liesa))
	store.policy.MinDeckViews = 100
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111#250\n222#100\n333#99\n444#3\n" + moreMarker + "\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
	}}
	run(t, store, getter)
	visit := store.visits[liesa.CardID]
	if visit.Outcome != OutcomeExhausted || visit.Listed != 2 || visit.Counted != 2 {
		t.Fatalf("visit: %+v", visit)
	}
	if getter.requests[src.DeckURL("333")] != 0 || getter.requests[src.ListURL(liesa.Name, 2)] != 0 {
		t.Fatal("the visit went past the view floor")
	}
}

// Only stored decks count toward the cap: not one that does not qualify, is gone, or was edited with the same cards.
func TestSkippedDecksDoNotCountTowardTheFetchCap(t *testing.T) {
	store := newStore(revisit(liesa))
	store.policy.MaxFetchesPerCommander = 2
	sept1 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	store.held = map[string]HeldDeck{
		"111": {Hash: contentHash([]string{liesa.OracleID}, map[string]int{"aaa": 1}), ListedUpdatedAt: sept1},
		"222": {Hash: contentHash([]string{liesa.OracleID}, map[string]int{"bbb": 1}), ListedUpdatedAt: sept1},
	}
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111@2026-09-01T00:00:00Z\n222@2026-09-10T00:00:00Z\nbad-1\nbad-2\nbad-3\n333\n444\n555\n"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
		src.DeckURL("bad-1"):       []byte("{}"),
		src.DeckURL("bad-2"):       []byte("{}"),
		src.DeckURL("bad-3"):       []byte("{}"),
		src.DeckURL("333"):         ledBy(liesa.OracleID, "ccc"),
		src.DeckURL("444"):         ledBy(liesa.OracleID, "ddd"),
	}}
	res := run(t, store, getter)
	visit := store.visits[liesa.CardID]
	if visit.Outcome != OutcomeFetchCap || visit.Counted != 2 || res.Summary.SkippedUnqualified != 3 {
		t.Fatalf("the cap is two stored decks, past every skipped one: %+v %+v", visit, res.Summary)
	}
	if getter.requests[src.DeckURL("111")] != 0 || getter.requests[src.DeckURL("555")] != 0 {
		t.Fatal("an unchanged deck, or one past the cap, was fetched")
	}
}

// A deck that was turned down is remembered with its reason, and the next visit steps over it without a request.
func TestAnIneligibleDeckIsRememberedAndSteppedOver(t *testing.T) {
	store := newStore(revisit(liesa))
	pages := map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("bad-1@2026-09-01T00:00:00Z\nbad-2\n111\n"),
		src.DeckURL("bad-1"):       []byte("{}"),
		src.DeckURL("bad-2"):       []byte("{}"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}
	first := run(t, store, &fakeGetter{pages: pages})
	if first.Summary.SkippedUnqualified != 2 || store.reasons["bad-1"] != "not a 100-card deck" {
		t.Fatalf("turned down and remembered: %+v %v", first.Summary, store.reasons)
	}
	store.finishedBy = nil
	getter := &fakeGetter{pages: pages}
	second := run(t, store, getter)
	if getter.requests[src.DeckURL("bad-1")] != 0 || getter.requests[src.DeckURL("bad-2")] != 0 {
		t.Fatal("a deck turned down lately was asked for again")
	}
	if second.Summary.SkippedUnqualified != 0 || second.Summary.SkippedUnchanged == 0 {
		t.Fatalf("stepped over, not turned down again: %+v", second.Summary)
	}
}

// An edit since it was turned down is worth another look, and a deck that qualifies now is stored and forgotten.
func TestAnEditedIneligibleDeckIsCheckedAgain(t *testing.T) {
	store := newStore(revisit(liesa))
	sept1 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	store.ineligible = map[string]time.Time{"111": sept1, "bad-1": sept1}
	store.reasons = map[string]string{"111": "no commander", "bad-1": "no commander"}
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111@2026-09-10T00:00:00Z\nbad-1@2026-09-10T00:00:00Z\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("bad-1"):       []byte("{}"),
	}}
	run(t, store, getter)
	if _, still := store.ineligible["111"]; still || store.visits[liesa.CardID].Counted != 1 {
		t.Fatalf("a finished deck should be stored and forgotten: %v %+v", store.ineligible, store.visits)
	}
	if got := store.ineligible["bad-1"]; !got.Equal(sept1.AddDate(0, 0, 9)) || store.reasons["bad-1"] != "not a 100-card deck" {
		t.Fatalf("turned down again, from its new time: %v %v", got, store.reasons)
	}
}

// Remembering ineligible decks saves requests and nothing else: without it the crawl asks again, as it used to.
func TestTheCrawlRunsWithoutItsMemoryOfIneligibleDecks(t *testing.T) {
	store := newStore(revisit(liesa))
	store.ineligibleErr = errors.New("function not found")
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("bad-1\n111\n"),
		src.DeckURL("bad-1"):       []byte("{}"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	res := run(t, store, getter)
	if res.Summary.State != "succeeded" || store.visits[liesa.CardID].Counted != 1 {
		t.Fatalf("the run should carry on: %+v", res.Summary)
	}
}

// A visit stops at the fetch cap. The page cap never bounded the work: sixty decks a page across forty pages is 2,400
// fetches, so without this one commander could take a whole run.
func TestAVisitStopsAtTheFetchCap(t *testing.T) {
	store := newStore(revisit(liesa))
	store.policy.RevisitNewDecks = 100
	store.policy.MaxFetchesPerCommander = 2
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n222\n333\n" + moreMarker + "\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
		src.DeckURL("333"):         ledBy(liesa.OracleID, "ccc"),
	}}
	run(t, store, getter)
	visit := store.visits[liesa.CardID]
	if visit.Outcome != OutcomeFetchCap || visit.Fetched != 2 {
		t.Fatalf("visit: %+v", visit)
	}
	if getter.requests[src.DeckURL("333")] != 0 {
		t.Fatal("the third deck was fetched past the cap")
	}
}

// The fetch cap ends one commander's visit, not the run: the next commander in line gets its own full allowance.
func TestTheRunMovesOnAfterTheFetchCap(t *testing.T) {
	second := Commander{CardID: 4, OracleID: "oc-second", Name: "Next In Line"}
	store := newStore(revisit(liesa), revisit(second))
	store.policy.RevisitNewDecks = 100
	store.policy.MaxFetchesPerCommander = 2
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1):  []byte("111\n222\n333\n" + moreMarker + "\n"),
		src.DeckURL("111"):          ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("222"):          ledBy(liesa.OracleID, "bbb"),
		src.ListURL(second.Name, 1): []byte("444\n555\n666\n" + moreMarker + "\n"),
		src.DeckURL("444"):          ledBy(second.OracleID, "ccc"),
		src.DeckURL("555"):          ledBy(second.OracleID, "ddd"),
	}}
	res := run(t, store, getter)
	a, b := store.visits[liesa.CardID], store.visits[second.CardID]
	if a.Outcome != OutcomeFetchCap || a.Fetched != 2 || b.Outcome != OutcomeFetchCap || b.Fetched != 2 {
		t.Fatalf("each commander should get its own cap: %+v %+v", a, b)
	}
	if res.Summary.State != "succeeded" || res.Summary.CommandersVisited != 2 {
		t.Fatalf("the cap should not end the run: %+v", res.Summary)
	}
}

// Where the source pushed back, not just that it did. A count is a number; "Liesa, Forgotten Archangel page 1" is
// where to look.
func TestARunRecordsWhereItWasThrottled(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	// The fetcher widens its own pace and counts; the run loop only reads the counter around each request.
	getter.throttles = 1
	res := run(t, store, getter)
	if res.Summary.Throttles != 1 {
		t.Fatalf("throttles not carried: %+v", res.Summary)
	}
	if res.Summary.ThrottledPosition != liesa.Name+" page 1" {
		t.Fatalf("position: %q", res.Summary.ThrottledPosition)
	}
}

func TestAQuietRunRecordsNoThrottling(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	res := run(t, store, getter)
	if res.Summary.Throttles != 0 || res.Summary.ThrottledPosition != "" {
		t.Fatalf("summary claims pushback that never happened: %+v", res.Summary)
	}
}

// A held deck whose listed update time has not moved is stepped over without a request. One whose time moved is
// fetched; if its cards are the same it does not count, but its new listed time is recorded so it is not fetched
// again next visit.
func TestRevisitStepsOverHeldDecks(t *testing.T) {
	store := newStore(revisit(liesa))
	sept1 := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	store.held = map[string]HeldDeck{
		"111": {Hash: contentHash([]string{liesa.OracleID}, map[string]int{"aaa": 1}), ListedUpdatedAt: sept1},
		"222": {Hash: contentHash([]string{liesa.OracleID}, map[string]int{"bbb": 1}), ListedUpdatedAt: sept1},
	}
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111@2026-09-10T00:00:00Z\n222@2026-09-01T00:00:00Z\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	res := run(t, store, getter)
	if getter.requests[src.DeckURL("222")] != 0 {
		t.Fatal("a held deck whose listed time has not moved must not be fetched")
	}
	if res.Summary.DecksWritten != 0 || res.Summary.SkippedUnchanged != 2 || store.visits[liesa.CardID].Counted != 0 {
		t.Fatalf("an edit that left the cards alone is not a new deck: %+v", res.Summary)
	}
	if got := store.held["111"].ListedUpdatedAt; !got.Equal(time.Date(2026, 9, 10, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("the new listed time should be recorded: %v", got)
	}
	if store.visits[liesa.CardID].Outcome != OutcomeExhausted {
		t.Fatalf("a revisit that ran out of list is exhausted: %+v", store.visits[liesa.CardID])
	}
}

// A revisit still short of its share stops at the page ceiling rather than taking the run. `page_cap` means the
// absolute ceiling cut a visit short; a visit that got its share is `done`, so the two stay apart in the log.
func TestThePageCeilingCutsAVisitShort(t *testing.T) {
	store := newStore(revisit(liesa))
	store.policy.MaxPagesPerCommander = 1
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n" + moreMarker + "\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	run(t, store, getter)
	if got := store.visits[liesa.CardID].Outcome; got != OutcomePageCap || getter.requests[src.ListURL(liesa.Name, 2)] != 0 {
		t.Fatalf("outcome %s", got)
	}
}

// The ordinary revisit: it got its share of new decks, the list has more, and that is not a limit being hit.
func TestARevisitThatGotItsShareIsDone(t *testing.T) {
	store := newStore(revisit(liesa))
	store.policy.RevisitNewDecks = 1
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n" + moreMarker + "\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	run(t, store, getter)
	if got := store.visits[liesa.CardID].Outcome; got != OutcomeDone {
		t.Fatalf("outcome %s, want done", got)
	}
}

// The run stops when its time is up. The commander it was on is left partial, which brings it back first next run.
func TestRunOutOfTimeLeavesTheCommanderPartial(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n222\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
	}}
	runner := newFakeRunner(store, getter, src)
	// Readings: the deadline, the commander check, then one before each fetch. The clock jumps past the run's
	// length after the first fetch.
	start, readings := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), 0
	runner.now = func() time.Time {
		readings++
		if readings > 3 {
			return start.Add(store.policy.RunDuration)
		}
		return start
	}
	res, err := runner.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	visit := store.visits[liesa.CardID]
	if visit.Outcome != OutcomePartial || visit.Counted != 1 || getter.requests[src.DeckURL("222")] != 0 {
		t.Fatalf("visit %+v", visit)
	}
	if res.Summary.State != "succeeded" {
		t.Fatalf("running out of time is how a run ends, not a failure: %+v", res.Summary)
	}
}

// The allowance is the day's: a run that follows one that crawled five hours today gets the hour that is left.
func TestARunGetsWhatIsLeftOfTheDay(t *testing.T) {
	store := newStore(liesa)
	store.usedToday = store.policy.RunDuration - time.Hour
	runner := newFakeRunner(store, &fakeGetter{}, src)
	// The deadline is read at the clock's start; every later reading is an hour on, the end of what was left.
	start, readings := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), 0
	runner.now = func() time.Time {
		readings++
		if readings > 1 {
			return start.Add(time.Hour)
		}
		return start
	}
	res, err := runner.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(store.visitOrder) != 0 || res.Summary.State != "succeeded" {
		t.Fatalf("an hour on, the day's time is spent: visits %v, summary %+v", store.visitOrder, res.Summary)
	}
}

// Past the day's allowance, a run started for a deck lookup visits the requested commanders (the queue puts them
// first) and stops at the first one nobody asked for.
func TestPastTheBudgetOnlyRequestedCommandersAreVisited(t *testing.T) {
	asked := liesa
	asked.Requested = true
	edgar := Commander{CardID: 2, OracleID: "oc-edgar", Name: "Edgar Markov"}
	store := newStore(asked, edgar)
	store.usedToday = store.policy.RunDuration + time.Minute
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n222\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
		src.ListURL(edgar.Name, 1): []byte("333\n"),
	}}
	res := run(t, store, getter)
	if len(store.visitOrder) != 1 || store.visitOrder[0] != liesa.CardID {
		t.Fatalf("only the requested commander should be visited: %v", store.visitOrder)
	}
	if visit := store.visits[liesa.CardID]; visit.Outcome == OutcomePartial || res.Summary.DecksWritten != 2 {
		t.Fatalf("the requested visit is bounded by its caps, not the spent budget: %+v, summary %+v", visit, res.Summary)
	}
	if getter.requests[src.ListURL(edgar.Name, 1)] != 0 || res.Summary.State != "succeeded" {
		t.Fatalf("the run should end before the unrequested commander: %+v", res.Summary)
	}
}

// A requested visit that starts just before the deadline is not cut short by it: the lookup gets its decks.
func TestARequestedVisitOutlastsTheDeadline(t *testing.T) {
	asked := liesa
	asked.Requested = true
	store := newStore(asked)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n222\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
	}}
	// An hour of the day is left, and the clock reaches its end after the first fetch.
	store.usedToday = store.policy.RunDuration - time.Hour
	runner := newFakeRunner(store, getter, src)
	start, readings := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), 0
	runner.now = func() time.Time {
		readings++
		if readings > 3 {
			return start.Add(time.Hour)
		}
		return start
	}
	if _, err := runner.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if visit := store.visits[liesa.CardID]; visit.Outcome == OutcomePartial || getter.requests[src.DeckURL("222")] != 1 {
		t.Fatalf("the requested visit should finish its page: %+v", visit)
	}
}

// A run that cannot read how much of the day is spent does not crawl: it cannot keep to the allowance.
func TestUnreadableBudgetFailsTheRun(t *testing.T) {
	store := newStore(liesa)
	store.usedTodayErr = fmt.Errorf("read tcp: connection reset by peer")
	res := run(t, store, &fakeGetter{})
	if res.Summary.State != "failed" || len(store.visitOrder) != 0 {
		t.Fatalf("summary %+v, visits %v", res.Summary, store.visitOrder)
	}
	assertRunTicket(t, store, causeDatabase)
}

// A 429 the fetcher could not wait out ends the run: the source is saying no, and the next commander would only ask
// again. Its error starts with the prefix the worker reads to skip that day's resume.
func TestAThrottleEndsTheRun(t *testing.T) {
	edgar := Commander{CardID: 2, OracleID: "oc-edgar", Name: "Edgar Markov"}
	store := newStore(liesa, edgar)
	getter := &fakeGetter{
		statuses: map[string]int{src.ListURL(liesa.Name, 1): http.StatusTooManyRequests},
		pages:    map[string][]byte{src.ListURL(edgar.Name, 1): []byte("111\n")},
	}
	res := run(t, store, getter)
	if res.Summary.State != "failed" || !strings.HasPrefix(res.Summary.Error, throttledErrorPrefix) {
		t.Fatalf("summary: %+v", res.Summary)
	}
	if getter.requests[src.ListURL(edgar.Name, 1)] != 0 {
		t.Fatalf("the run should stop at the throttle, not move on: %v", getter.requests)
	}
	if store.disabledReason != "" {
		t.Fatalf("a throttle is not a block: the source stays on (%q)", store.disabledReason)
	}
	assertRunTicket(t, store, causeThrottled)
}

// A claim that fails after the client's retries closes the run row it was made for, so no open row reads as a live
// run or eats the day's allowance, and opens the run's ticket.
func TestAFailedClaimClosesItsRun(t *testing.T) {
	store := newStore(liesa)
	store.claimErr = fmt.Errorf("read tcp: connection reset by peer")
	_, err := newFakeRunner(store, &fakeGetter{}, src).Run(context.Background())
	if err == nil {
		t.Fatal("a failed claim is an error")
	}
	if len(store.finished) != 1 || store.finished[0].State != "failed" || len(store.visitOrder) != 0 {
		t.Fatalf("finished %+v, visits %v", store.finished, store.visitOrder)
	}
	assertRunTicket(t, store, causeDatabase)
}

// An empty queue is a finished crawl, not a failed one.
func TestRunWithAnEmptyQueueSucceeds(t *testing.T) {
	res := run(t, newStore(), &fakeGetter{})
	if res.Summary.State != "succeeded" || res.Summary.CommandersVisited != 0 {
		t.Fatalf("summary: %+v", res.Summary)
	}
}

// A deck the list showed that is not a deck the corpus wants is counted and stepped over, not a failed run.
func TestRunSkipsDecksThatDoNotQualify(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("bad-111\n222\n"),
		src.DeckURL("bad-111"):     []byte("{}"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
	}}
	res := run(t, store, getter)
	if res.Summary.State != "succeeded" {
		t.Fatalf("an unqualified deck is not a failed run: %+v", res.Summary)
	}
	if res.Summary.SkippedUnqualified != 1 || res.Summary.DecksWritten != 1 {
		t.Fatalf("summary: %+v", res.Summary)
	}
}

// A deck the database refuses (an id in it is not an oracle id) is counted and stepped over: not written, not held (so
// the next visit fetches it again), and not counted toward the commander's target.
func TestRunSkipsDecksTheDatabaseRefuses(t *testing.T) {
	store := newStore(liesa)
	store.unknownCards = map[string]bool{"new-card": true}
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n222\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "new-card"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
	}}
	res := run(t, store, getter)
	if res.Summary.State != "succeeded" {
		t.Fatalf("an unresolved deck is not a failed run: %+v", res.Summary)
	}
	if res.Summary.SkippedUnresolved != 1 || res.Summary.DecksWritten != 1 || res.Summary.DecksFetched != 2 {
		t.Fatalf("summary: %+v", res.Summary)
	}
	if _, held := store.held["111"]; held {
		t.Fatal("an unresolved deck must not be held, or the next visit would step over it")
	}
	if visit := store.visits[liesa.CardID]; visit.Counted != 1 {
		t.Fatalf("only the stored deck counts toward the commander: %+v", visit)
	}
}

func TestProbeBlockDisablesTheSource(t *testing.T) {
	store := newStore(liesa)
	res := run(t, store, &fakeGetter{blockAll: true})
	if store.disabledReason == "" || res.Summary.State != "failed" {
		t.Fatalf("should have disabled: reason=%q summary=%+v", store.disabledReason, res.Summary)
	}
	if store.visits[liesa.CardID].Outcome != OutcomeFailed {
		t.Fatalf("the commander being visited records the failure: %+v", store.visits[liesa.CardID])
	}
	assertRunTicket(t, store, causeBlocked)
}

// assertRunTicket checks that the run opened exactly one failed-run ticket, with the given cause as its code.
func assertRunTicket(t *testing.T, store *fakeStore, cause string) {
	t.Helper()
	var runTickets []LogEntry
	for _, ticket := range store.tickets {
		if ticket.Area == "crawl.src.run" {
			runTickets = append(runTickets, ticket)
		}
	}
	if len(runTickets) != 1 {
		t.Fatalf("want one failed-run ticket, got %+v", runTickets)
	}
	got := runTickets[0]
	if got.Code != cause || got.Level != "error" || got.Fingerprint != Fingerprint("crawl.src.run", cause) {
		t.Fatalf("ticket: %+v", got)
	}
	for _, key := range []string{"runId", "commandersVisited", "decksWritten", "position"} {
		if _, ok := got.Detail[key]; !ok {
			t.Fatalf("ticket detail lacks %s: %+v", key, got.Detail)
		}
	}
}

// A list page that no longer parses fails its commander, and the queue moves on to the next.
func TestAMalformedListFailsOnlyItsCommander(t *testing.T) {
	edgar := Commander{CardID: 2, OracleID: "oc-edgar", Name: "Edgar Markov"}
	store := newStore(liesa, edgar)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("<html><body>Cloudflare error page</body></html>"),
		src.ListURL(edgar.Name, 1): []byte("222\n"),
		src.DeckURL("222"):         ledBy(edgar.OracleID, "bbb"),
	}}
	res := run(t, store, getter)
	if res.Summary.State != "succeeded" || res.Summary.DecksWritten != 1 {
		t.Fatalf("one malformed list costs one commander, not the run: %+v", res.Summary)
	}
	if visit := store.visits[liesa.CardID]; visit.Outcome != OutcomeFailed || visit.Error == "" {
		t.Fatalf("the failed commander records why: %+v", visit)
	}
	if visit := store.visits[edgar.CardID]; visit.Outcome == OutcomeFailed {
		t.Fatalf("the next commander is crawled as usual: %+v", visit)
	}
	if len(store.tickets) != 0 {
		t.Fatalf("a run that succeeded opens no ticket: %+v", store.tickets)
	}
}

// A list page that errors after the fetcher's retries (a 5xx, a dropped connection) is the same: one commander.
func TestAFailedListThenASuccessCarriesOn(t *testing.T) {
	edgar := Commander{CardID: 2, OracleID: "oc-edgar", Name: "Edgar Markov"}
	store := newStore(liesa, edgar)
	getter := &fakeGetter{
		pages: map[string][]byte{
			src.ListURL(edgar.Name, 1): []byte("222\n"),
			src.DeckURL("222"):         ledBy(edgar.OracleID, "bbb"),
		},
		statuses: map[string]int{src.ListURL(liesa.Name, 1): http.StatusBadGateway},
	}
	res := run(t, store, getter)
	if res.Summary.State != "succeeded" || res.Summary.DecksWritten != 1 || res.Summary.CommandersVisited != 2 {
		t.Fatalf("summary: %+v", res.Summary)
	}
	if store.visits[liesa.CardID].Outcome != OutcomeFailed {
		t.Fatalf("visit: %+v", store.visits[liesa.CardID])
	}
}

// queueOf makes n queue entries named "Commander <id>", card ids from first.
func queueOf(first, n int) []Commander {
	out := make([]Commander, n)
	for i := range out {
		id := first + i
		out[i] = Commander{CardID: id, OracleID: fmt.Sprintf("oc-%d", id), Name: fmt.Sprintf("Commander %d", id)}
	}
	return out
}

// A streak of failed commanders is the source or the adapter, not the commanders: the run stops at the policy's
// count instead of failing every commander left in the queue.
func TestFailedCommandersInARowEndTheRun(t *testing.T) {
	queue := queueOf(10, 8)
	store := newStore(queue...)
	statuses := map[string]int{}
	for _, c := range queue {
		statuses[src.ListURL(c.Name, 1)] = http.StatusInternalServerError
	}
	res := run(t, store, &fakeGetter{statuses: statuses})
	if res.Summary.State != "failed" || !strings.Contains(res.Summary.Error, "in a row") {
		t.Fatalf("summary: %+v", res.Summary)
	}
	if want := store.policy.MaxFailedCommandersInRow; len(store.visitOrder) != want {
		t.Fatalf("want the run to stop after %d failed visits, made %d", want, len(store.visitOrder))
	}
	assertRunTicket(t, store, causeAdapter)
}

// Only failures in a row count: a visit that works in between starts the streak again.
func TestASuccessfulVisitResetsTheFailedStreak(t *testing.T) {
	queue := queueOf(10, 9)
	store := newStore(queue...)
	statuses := map[string]int{}
	pages := map[string][]byte{}
	for i, c := range queue {
		if i == 4 {
			pages[src.ListURL(c.Name, 1)] = []byte("444\n")
			pages[src.DeckURL("444")] = ledBy(c.OracleID, "ddd")
			continue
		}
		statuses[src.ListURL(c.Name, 1)] = http.StatusInternalServerError
	}
	res := run(t, store, &fakeGetter{pages: pages, statuses: statuses})
	if res.Summary.State != "succeeded" || res.Summary.CommandersVisited != len(queue) {
		t.Fatalf("four failures, a success, four failures is no streak of five: %+v", res.Summary)
	}
}

// Commanders that failed on their last visit too do not count toward the streak: five of them queued side by side
// must not end the run, while fresh failures around them still count.
func TestCommandersThatFailedBeforeDoNotCountTowardTheStreak(t *testing.T) {
	queue := queueOf(10, 9)
	statuses := map[string]int{}
	for i := range queue {
		statuses[src.ListURL(queue[i].Name, 1)] = http.StatusInternalServerError
		// Six known-bad commanders between two fresh failures, then three more fresh ones: no five fresh in a row.
		queue[i].FailedBefore = i >= 1 && i <= 6
	}
	store := newStore(queue...)
	res := run(t, store, &fakeGetter{statuses: statuses})
	if res.Summary.State != "succeeded" || len(store.visitOrder) != len(queue) {
		t.Fatalf("known-bad commanders ended the run: %+v after %d visits", res.Summary, len(store.visitOrder))
	}

	// The same nine with only the first known-bad: the five fresh failures after it end the run.
	for i := range queue {
		queue[i].FailedBefore = i == 0
	}
	store = newStore(queue...)
	res = run(t, store, &fakeGetter{statuses: statuses})
	if res.Summary.State != "failed" || len(store.visitOrder) != 1+store.policy.MaxFailedCommandersInRow {
		t.Fatalf("fresh failures should still end the run: %+v after %d visits", res.Summary, len(store.visitOrder))
	}
}

// A failed database call still ends the run: a crawl that cannot read what it holds would only spend requests.
func TestADatabaseErrorEndsTheRun(t *testing.T) {
	edgar := Commander{CardID: 2, OracleID: "oc-edgar", Name: "Edgar Markov"}
	store := newStore(liesa, edgar)
	store.versionsErr = fmt.Errorf("read tcp: connection reset by peer")
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.ListURL(edgar.Name, 1): []byte("222\n"),
	}}
	res := run(t, store, getter)
	if res.Summary.State != "failed" || !strings.Contains(res.Summary.Error, "reading held decks") {
		t.Fatalf("summary: %+v", res.Summary)
	}
	if len(store.visitOrder) != 1 {
		t.Fatalf("the run should stop at the first database error: %v", store.visitOrder)
	}
	assertRunTicket(t, store, causeDatabase)
}

// One deck page that no longer parses costs that deck: it is skipped and counted, and the decks around it are crawled.
func TestAMalformedDeckIsSkipped(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\nodd-1\n333\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("odd-1"):       []byte("{}"),
		src.DeckURL("333"):         ledBy(liesa.OracleID, "ccc"),
	}}
	res := run(t, store, getter)
	if res.Summary.State != "succeeded" || res.Summary.SkippedMalformed != 1 || res.Summary.DecksWritten != 2 {
		t.Fatalf("summary: %+v", res.Summary)
	}
	if res.Summary.DecksFetched != 2 {
		t.Fatalf("a malformed deck is not a fetched one: %+v", res.Summary)
	}
}

// Malformed decks past the floor and share are the deck page changing: the run stops as soon as it is sure.
func TestMalformedDecksPastTheFloorFailTheRun(t *testing.T) {
	store := newStore(liesa)
	pages := map[string][]byte{}
	var ids []string
	for i := range 60 {
		id := fmt.Sprintf("odd-%d", i)
		ids = append(ids, id)
		pages[src.DeckURL(id)] = []byte("{}")
	}
	pages[src.ListURL(liesa.Name, 1)] = []byte(strings.Join(ids, "\n") + "\n")
	res := run(t, store, &fakeGetter{pages: pages})
	if res.Summary.State != "failed" || !strings.Contains(res.Summary.Error, "malformed") {
		t.Fatalf("summary: %+v", res.Summary)
	}
	if res.Summary.SkippedMalformed != brokenAdapterFloor {
		t.Fatalf("should stop at the floor, after %d", res.Summary.SkippedMalformed)
	}
	assertRunTicket(t, store, causeAdapter)
}

// Runs that end without failing, or never crawl, open no failed-run ticket.
func TestOnlyAFailedRunOpensARunTicket(t *testing.T) {
	ok := newStore(liesa)
	run(t, ok, &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}})
	busy := newStore(liesa)
	busy.claimLoses = true
	run(t, busy, &fakeGetter{})
	disabled := newStore(liesa)
	disabled.state.Disabled = true
	run(t, disabled, &fakeGetter{})
	for name, store := range map[string]*fakeStore{"succeeded": ok, "busy": busy, "disabled": disabled} {
		if len(store.tickets) != 0 {
			t.Fatalf("%s run opened a ticket: %+v", name, store.tickets)
		}
	}
}

// The writes that close a run have to survive the cancellation that ended it: a run left "running" with its claim
// held is a source wedged until the stale window expires.
func TestRunFinishesEvenWhenItsContextIsCancelled(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{pages: map[string][]byte{src.ListURL(liesa.Name, 1): []byte("111\n")}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	res, err := newFakeRunner(store, getter, src).Run(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if res.Summary.Error != "cancelled" {
		t.Fatalf("summary: %+v", res.Summary)
	}
	if len(store.finished) != 1 {
		t.Fatalf("a cancelled run still records itself: %+v", store.finished)
	}
	if store.finishCtxErr != nil {
		t.Fatalf("the closing writes must not run on the cancelled context: %v", store.finishCtxErr)
	}
	if store.claimed != 0 {
		t.Fatalf("a cancelled run still releases its claim: %d", store.claimed)
	}
	assertRunTicket(t, store, causeCancelled)
}

func TestRunWritesThePolicyToTheGetter(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{}
	store.policy.RequestInterval = 1500 * time.Millisecond
	store.policy.MaxFetchesPerCommander = 90
	run(t, store, getter)
	// No fixtures, so the visit fails at its first list; the policy still had to land first.
	if store.visits[liesa.CardID].Outcome != OutcomeFailed {
		t.Fatalf("visit %+v", store.visits[liesa.CardID])
	}
	if getter.policy.RequestInterval != 1500*time.Millisecond || getter.policy.MaxFetchesPerCommander != 90 {
		t.Fatalf("policy not handed over: %+v", getter.policy)
	}
}

// The hash describes the deck, not the order the source listed it in. An order-sensitive hash rewrites every row
// whenever a site reshuffles its card list.
func TestContentHashIgnoresOrderAndCountsQuantities(t *testing.T) {
	base := contentHash([]string{"a", "b"}, map[string]int{"x": 1, "y": 2})
	if got := contentHash([]string{"b", "a"}, map[string]int{"y": 2, "x": 1}); got != base {
		t.Fatal("the same deck listed in another order is the same deck")
	}
	if got := contentHash([]string{"a", "b"}, map[string]int{"x": 1, "y": 3}); got == base {
		t.Fatal("a different number of copies is a different deck")
	}
}

// A deck that has gone since it was listed. The loop runs at the polite pace, so minutes pass between listing and
// fetching; deletions in that window are ordinary. One of them once ended the whole run - and every run after it,
// since the next run listed the same deck.
func TestRunSkipsDecksThatHaveGone(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{
		pages: map[string][]byte{
			src.ListURL(liesa.Name, 1): []byte("111\n222\n333\n"),
			src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
			src.DeckURL("333"):         ledBy(liesa.OracleID, "ccc"),
		},
		statuses: map[string]int{src.DeckURL("222"): http.StatusNotFound},
	}
	res := run(t, store, getter)
	if res.Summary.State != "succeeded" {
		t.Fatalf("a deck that is gone is not a failed run: %+v", res.Summary)
	}
	if res.Summary.SkippedMissing != 1 {
		t.Fatalf("the missing deck should be counted: %+v", res.Summary)
	}
	// The decks either side of it are still crawled: the run steps over the gap rather than stopping at it.
	if res.Summary.DecksWritten != 2 {
		t.Fatalf("the run should have continued past the gap: %+v", res.Summary)
	}
	// Counted apart, so nobody reads "the list filters are wrong" from a deck that simply no longer exists.
	if res.Summary.SkippedUnqualified != 0 {
		t.Fatalf("a missing deck is not an unqualified one: %+v", res.Summary)
	}
}

// 410 means the same thing as 404 here and is treated the same.
func TestRunSkipsDecksThatAreGone410(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{
		pages: map[string][]byte{
			src.ListURL(liesa.Name, 1): []byte("111\n222\n"),
			src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
		},
		statuses: map[string]int{src.DeckURL("111"): http.StatusGone},
	}
	res := run(t, store, getter)
	if res.Summary.State != "succeeded" || res.Summary.SkippedMissing != 1 || res.Summary.DecksWritten != 1 {
		t.Fatalf("summary: %+v", res.Summary)
	}
}

// The ceiling. Skipping missing decks without one would trade a loud failure for a silent nightly no-op: if the deck
// endpoint moved, every deck would be "gone" and the run would report success over an empty corpus.
func TestRunFailsWhenTheWholeListIsMissing(t *testing.T) {
	store := newStore(liesa)
	var ids []string
	statuses := map[string]int{}
	for i := range 60 {
		id := fmt.Sprintf("%d", 1000+i)
		ids = append(ids, id)
		statuses[src.DeckURL(id)] = http.StatusNotFound
	}
	getter := &fakeGetter{
		pages:    map[string][]byte{src.ListURL(liesa.Name, 1): []byte(strings.Join(ids, "\n") + "\n")},
		statuses: statuses,
	}
	res := run(t, store, getter)
	if res.Summary.State != "failed" {
		t.Fatalf("a list where nothing resolves is a broken adapter, not a quiet success: %+v", res.Summary)
	}
	if !strings.Contains(res.Summary.Error, "missing") {
		t.Fatalf("the run should say why it stopped: %q", res.Summary.Error)
	}
	// It stops as soon as it is sure, rather than walking the whole list proving it.
	if res.Summary.SkippedMissing > brokenAdapterFloor+1 {
		t.Fatalf("stopped too late, after %d misses", res.Summary.SkippedMissing)
	}
}

// A few missing decks in a short run must not trip the ceiling: that is bad luck, not a broken list.
func TestRunToleratesMissingDecksBelowTheFloor(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{
		pages: map[string][]byte{
			src.ListURL(liesa.Name, 1): []byte("111\n222\n333\n"),
			src.DeckURL("333"):         ledBy(liesa.OracleID, "ccc"),
		},
		statuses: map[string]int{
			src.DeckURL("111"): http.StatusNotFound,
			src.DeckURL("222"): http.StatusNotFound,
		},
	}
	res := run(t, store, getter)
	// Two of three missing is past the share but nowhere near the floor, so the run carries on and succeeds.
	if res.Summary.State != "succeeded" || res.Summary.SkippedMissing != 2 || res.Summary.DecksWritten != 1 {
		t.Fatalf("summary: %+v", res.Summary)
	}
}

// A running crawl says how far it has got: once as soon as it holds the claim, then after every commander, so the run
// row reads `running` with live counters instead of `queued` and zeros for six hours.
func TestRunReportsProgress(t *testing.T) {
	edgar := Commander{CardID: 2, OracleID: "oc-edgar", Name: "Edgar Markov"}
	store := newStore(liesa, edgar)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.ListURL(edgar.Name, 1): []byte("222\n"),
		src.DeckURL("222"):         ledBy(edgar.OracleID, "bbb"),
	}}
	run(t, store, getter)
	if len(store.progress) != 3 {
		t.Fatalf("want a report after the claim and after each of two visits, got %d: %+v", len(store.progress), store.progress)
	}
	for i, p := range store.progress {
		if p.State != "running" || p.CommandersVisited != i {
			t.Fatalf("report %d: %+v", i, p)
		}
	}
	if store.progress[2].DecksWritten != 2 {
		t.Fatalf("the last report carries the run's counters: %+v", store.progress[2])
	}
	if i := slices.Index(store.calls, "progress"); i < 0 || i < slices.Index(store.calls, "claim") {
		t.Fatalf("progress before the claim: %v", store.calls)
	}
}

// panickySource panics while parsing a deck: a bug in an adapter, which must not leave the run row open.
type panickySource struct{ fakeSource }

func (panickySource) ParseDeck([]byte, string) (Deck, error) { panic("adapter bug") }

// A panic inside the crawl used to reach the deferred finish with the summary still `running`, which wrote a running
// row with a finished_at. It now closes the run as failed, says why, releases the claim and comes back as an error.
func TestRunClosesPanickedRunAsFailed(t *testing.T) {
	store := newStore(liesa)
	getter := &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
	}}
	res, err := newFakeRunner(store, getter, panickySource{src}).Run(context.Background())
	if err == nil {
		t.Fatal("a crashed run should come back as an error")
	}
	if len(store.finished) != 1 {
		t.Fatalf("the run should be closed once: %+v", store.finished)
	}
	if got := store.finished[0]; got.State != "failed" || !strings.HasPrefix(got.Error, "crashed:") {
		t.Fatalf("finished summary: %+v", got)
	}
	if res.Summary.State != "failed" || res.RunID == 0 {
		t.Fatalf("result: %+v", res)
	}
	if store.claimed != 0 {
		t.Fatalf("a crashed run still releases its claim: %d", store.claimed)
	}
	assertRunTicket(t, store, causeCrashed)
}

// The sweep runs first, so a run left open by a process that died is closed before the next one starts.
func TestRunSweepsStaleRunsFirst(t *testing.T) {
	store := newStore(liesa)
	run(t, store, &fakeGetter{pages: map[string][]byte{src.ListURL(liesa.Name, 1): []byte("")}})
	if len(store.calls) == 0 || store.calls[0] != "sweep" {
		t.Fatalf("the sweep should come before the run is created: %v", store.calls)
	}
}
