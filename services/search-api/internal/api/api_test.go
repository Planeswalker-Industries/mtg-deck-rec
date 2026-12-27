package api_test

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/Planeswalker-Industries/mtg-deck-rec/services/search-api/internal/api"
	"github.com/Planeswalker-Industries/mtg-deck-rec/services/search-api/internal/config"
	"github.com/Planeswalker-Industries/mtg-deck-rec/services/search-api/internal/crawl"
	"github.com/Planeswalker-Industries/mtg-deck-rec/services/search-api/internal/typesense"
)

const (
	readToken  = "read-token"
	adminToken = "admin-token"
	cronToken  = "cron-token"
)

// fakeTypesense stands in for the real thing and records what it was asked, so the tests can assert on the requests
// this service builds - the chunking, the filters and the ranking are the parts worth pinning down.
type fakeTypesense struct {
	server *httptest.Server
	// mu guards the records below: the batched reads send their chunks concurrently.
	mu       sync.Mutex
	searches []typesense.SearchParams
	requests []string
	// Each request's method and full URI, query string included: `requests` leaves the query out.
	uris    []string
	respond func(searches []typesense.SearchParams) []typesense.SearchResult
	// fail maps a path to the error status the fake answers it with. Set before the first request.
	fail map[string]int
}

func newFakeTypesense(t *testing.T) *fakeTypesense {
	t.Helper()
	f := &fakeTypesense{}
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.requests = append(f.requests, r.Method+" "+r.URL.Path)
		f.uris = append(f.uris, r.Method+" "+r.URL.RequestURI())
		f.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")

		if status, ok := f.fail[r.URL.Path]; ok {
			w.WriteHeader(status)
			fmt.Fprint(w, `{"message":"the fake was told to fail"}`)
			return
		}
		switch {
		case r.URL.Path == "/operations/snapshot":
			w.WriteHeader(http.StatusCreated)
			fmt.Fprint(w, `{"success":true}`)
		case r.URL.Path == "/health":
			fmt.Fprint(w, `{"ok":true}`)
		case r.URL.Path == "/multi_search":
			var body struct {
				Searches []typesense.SearchParams `json:"searches"`
			}
			payload, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(payload, &body)
			f.mu.Lock()
			f.searches = append(f.searches, body.Searches...)
			f.mu.Unlock()
			results := []typesense.SearchResult{}
			if f.respond != nil {
				results = f.respond(body.Searches)
			} else {
				for range body.Searches {
					results = append(results, typesense.SearchResult{})
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"results": results})
		case strings.HasSuffix(r.URL.Path, "/documents/import"):
			fmt.Fprint(w, "{\"success\":true}\n{\"success\":false,\"error\":\"bad document\"}\n")
		case r.URL.Path == "/collections":
			fmt.Fprint(w, `[{"name":"cards","num_documents":3}]`)
		default:
			fmt.Fprint(w, `{}`)
		}
	}))
	t.Cleanup(f.server.Close)
	return f
}

// recorded returns copies of what the fake was asked, taken under its lock.
func (f *fakeTypesense) recorded() ([]typesense.SearchParams, []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.searches), slices.Clone(f.requests)
}

func (f *fakeTypesense) recordedSearches() []typesense.SearchParams {
	searches, _ := f.recorded()
	return searches
}

func (f *fakeTypesense) recordedRequests() []string {
	_, requests := f.recorded()
	return requests
}

func newApp(t *testing.T, fake *fakeTypesense) *fiber.App {
	t.Helper()
	cfg := config.Config{ReadToken: readToken, AdminToken: adminToken, CronToken: cronToken}
	client := typesense.New(fake.server.URL, "key", 5*time.Second)
	return api.New(cfg, client, discardLogger(), nil)
}

func do(t *testing.T, app *fiber.App, method, path, token, body string) (*http.Response, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := app.Test(req, fiber.TestConfig{Timeout: 10 * time.Second})
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	var decoded map[string]any
	payload, _ := io.ReadAll(res.Body)
	_ = json.Unmarshal(payload, &decoded)
	return res, decoded
}

func hit(document string) typesense.Hit { return typesense.Hit{Document: json.RawMessage(document)} }

func TestAuthorization(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	cases := []struct {
		name, method, path, token string
		want                      int
	}{
		{"health needs no token", http.MethodGet, "/v1/health", "", http.StatusOK},
		{"liveness needs no token", http.MethodGet, "/v1/health/live", "", http.StatusOK},
		{"a read endpoint without a token", http.MethodGet, "/v1/tags", "", http.StatusUnauthorized},
		{"a read endpoint with a wrong token", http.MethodGet, "/v1/tags", "nonsense", http.StatusForbidden},
		{"a read endpoint with the read token", http.MethodGet, "/v1/tags", readToken, http.StatusOK},
		{"an admin endpoint with the read token", http.MethodGet, "/v1/admin/collections", readToken, http.StatusForbidden},
		{"an admin endpoint with the admin token", http.MethodGet, "/v1/admin/collections", adminToken, http.StatusOK},
		{"snapshot without a token", http.MethodPost, "/v1/admin/snapshot", "", http.StatusUnauthorized},
		{"snapshot with the read token", http.MethodPost, "/v1/admin/snapshot", readToken, http.StatusForbidden},
		{"snapshot with the admin token", http.MethodPost, "/v1/admin/snapshot", adminToken, http.StatusOK},
		// The admin token is strictly more privileged, so it may also read.
		{"a read endpoint with the admin token", http.MethodGet, "/v1/tags", adminToken, http.StatusOK},
		// The crawls are a cron/admin affair, deliberately outside /v1. Unconfigured (no runners) they are a 503 for
		// any source, never an anon read.
		{"scrape without a token", http.MethodPost, "/cron/archidekt/scrape", "", http.StatusUnauthorized},
		{"scrape with the read token", http.MethodPost, "/cron/archidekt/scrape", readToken, http.StatusForbidden},
		{"scrape archidekt with the cron token, unconfigured", http.MethodPost, "/cron/archidekt/scrape", cronToken, http.StatusServiceUnavailable},
		{"status with the cron token, unconfigured", http.MethodGet, "/cron/archidekt/status", cronToken, http.StatusServiceUnavailable},
		{"an unknown source is refused the same way, unconfigured", http.MethodPost, "/cron/nope/scrape", cronToken, http.StatusServiceUnavailable},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res, _ := do(t, app, tc.method, tc.path, tc.token, "")
			if res.StatusCode != tc.want {
				t.Fatalf("got %d, want %d", res.StatusCode, tc.want)
			}
		})
	}
}

// Liveness must not depend on Typesense: the container healthcheck asks it, and a dependency outage that marks the
// API unhealthy gets it restart-looped and pulled out of the router over a 503 the app already falls back from.
func TestLivenessIgnoresTypesense(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)
	fake.server.Close() // Typesense is now unreachable.

	res, decoded := do(t, app, http.MethodGet, "/v1/health/live", "", "")
	if res.StatusCode != http.StatusOK || decoded["ok"] != true {
		t.Fatalf("liveness should not care: %d %v", res.StatusCode, decoded)
	}

	ready, _ := do(t, app, http.MethodGet, "/v1/health", "", "")
	if ready.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("readiness should report the outage, got %d", ready.StatusCode)
	}
}

func TestCardsByIDChunksToTypesensePageLimit(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	res, _ := do(t, app, http.MethodPost, "/v1/cards/by-id", readToken, idsBody(600))
	if res.StatusCode != http.StatusOK {
		t.Fatalf("got %d", res.StatusCode)
	}
	// 600 ids over a 250-document page ceiling is three searches, each its own request: Typesense runs the searches
	// of one multi_search one after another, so separate requests are what lets them run at the same time.
	if len(fake.recordedSearches()) != 3 {
		t.Fatalf("got %d searches, want 3", len(fake.recordedSearches()))
	}
	if got := countRequests(fake.recordedRequests(), "POST /multi_search"); got != 3 {
		t.Fatalf("got %d round trips to Typesense, want 3", got)
	}
	if !slices.ContainsFunc(fake.recordedSearches(), func(s typesense.SearchParams) bool {
		return strings.HasPrefix(s.FilterBy, "card_id:[1,2,3,")
	}) {
		t.Fatalf("no chunk starts at the first id: %v", fake.recordedSearches())
	}
}

// The chunks answer in whatever order Typesense finishes them; the cards come back in the order they were asked for.
func TestCardsByIDKeepsChunkOrder(t *testing.T) {
	fake := newFakeTypesense(t)
	fake.respond = firstIDPerChunk(func(first int) {
		if first == 1 {
			time.Sleep(50 * time.Millisecond) // The first chunk finishes last.
		}
	})
	app := newApp(t, fake)

	_, decoded := do(t, app, http.MethodPost, "/v1/cards/by-id", readToken, idsBody(600))
	cards, _ := decoded["cards"].([]any)
	got := make([]float64, 0, len(cards))
	for _, card := range cards {
		got = append(got, card.(map[string]any)["card_id"].(float64))
	}
	if !slices.Equal(got, []float64{1, 251, 501}) {
		t.Fatalf("got %v, want [1 251 501]", got)
	}
}

// A caller names the fields it reads, and only those come back from Typesense.
func TestCardsByIDPassesTheFieldsAsked(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodPost, "/v1/cards/by-id", readToken, `{"ids":[1,2],"fields":["card_id","tag_ids"]}`)
	if len(fake.recordedSearches()) != 1 || fake.recordedSearches()[0].IncludeFields != "card_id,tag_ids" {
		t.Fatalf("got %+v", fake.recordedSearches())
	}

	fake.mu.Lock()
	fake.searches = nil
	fake.mu.Unlock()
	do(t, app, http.MethodPost, "/v1/cards/by-id", readToken, `{"ids":[1,2]}`)
	if len(fake.recordedSearches()) != 1 || fake.recordedSearches()[0].IncludeFields != "" {
		t.Fatalf("no fields asked means the whole document: %+v", fake.recordedSearches())
	}
}

func TestCardsByIDRefusesAFieldThatIsNotAName(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	res, _ := do(t, app, http.MethodPost, "/v1/cards/by-id", readToken, `{"ids":[1],"fields":["card_id","name&filter_by=x"]}`)
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("got %d, want 400", res.StatusCode)
	}
	if len(fake.recordedSearches()) != 0 {
		t.Fatal("nothing should have reached Typesense")
	}
}

// An empty list would reach Typesense as include_fields="", which means every field.
func TestCardsByIDRefusesAnEmptyFieldList(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	res, _ := do(t, app, http.MethodPost, "/v1/cards/by-id", readToken, `{"ids":[1],"fields":[]}`)
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("got %d, want 400", res.StatusCode)
	}
}

// A 200 with fewer results than searches is a partial pool; it has to fail so the app falls back.
func TestCardsByIDFailsOnAShortAnswer(t *testing.T) {
	fake := newFakeTypesense(t)
	fake.respond = func(searches []typesense.SearchParams) []typesense.SearchResult { return nil }
	app := newApp(t, fake)

	res, _ := do(t, app, http.MethodPost, "/v1/cards/by-id", readToken, idsBody(10))
	if res.StatusCode != http.StatusBadGateway {
		t.Fatalf("got %d, want 502", res.StatusCode)
	}
}

// The hops travel with the answer, so the app can tell a slow engine from a slow network.
func TestReadsSendServerTiming(t *testing.T) {
	fake := newFakeTypesense(t)
	fake.respond = func(searches []typesense.SearchParams) []typesense.SearchResult {
		return []typesense.SearchResult{{Found: 1, SearchTimeMS: 7, Hits: []typesense.Hit{hit(`{"card_id":1}`)}}}
	}
	app := newApp(t, fake)

	res, _ := do(t, app, http.MethodPost, "/v1/cards/by-id", readToken, `{"ids":[1]}`)
	got := res.Header.Get("Server-Timing")
	if !strings.Contains(got, "typesense;dur=") || !strings.Contains(got, "search;dur=7") || !strings.Contains(got, "encode;dur=") {
		t.Fatalf("Server-Timing %q", got)
	}
}

// One failed chunk fails the whole answer: half a pool is worse than the app's Postgres fallback.
func TestCardsByIDFailsWhenOneChunkFails(t *testing.T) {
	fake := newFakeTypesense(t)
	fake.respond = func(searches []typesense.SearchParams) []typesense.SearchResult {
		if strings.HasPrefix(searches[0].FilterBy, "card_id:[251,") {
			return []typesense.SearchResult{{Code: http.StatusServiceUnavailable, Error: "not ready"}}
		}
		return []typesense.SearchResult{{Found: 1, Hits: []typesense.Hit{hit(`{"card_id":1}`)}}}
	}
	app := newApp(t, fake)

	res, _ := do(t, app, http.MethodPost, "/v1/cards/by-id", readToken, idsBody(600))
	if res.StatusCode != http.StatusBadGateway {
		t.Fatalf("got %d, want 502", res.StatusCode)
	}
}

// A 500-card answer is most of a megabyte of JSON that compresses about six to one.
func TestResponsesAreCompressed(t *testing.T) {
	fake := newFakeTypesense(t)
	fake.respond = func(searches []typesense.SearchParams) []typesense.SearchResult {
		hits := make([]typesense.Hit, 0, typesense.MaxPerPage)
		for i := range typesense.MaxPerPage {
			hits = append(hits, hit(fmt.Sprintf(`{"card_id":%d,"image":"https://cards.scryfall.io/normal/front/7/0/70b2cdc5.jpg"}`, i)))
		}
		return []typesense.SearchResult{{Found: len(hits), Hits: hits}}
	}
	app := newApp(t, fake)

	req := httptest.NewRequest(http.MethodPost, "/v1/cards/by-id", strings.NewReader(idsBody(250)))
	req.Header.Set("Authorization", "Bearer "+readToken)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept-Encoding", "gzip")
	res, err := app.Test(req, fiber.TestConfig{Timeout: 10 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if enc := res.Header.Get("Content-Encoding"); enc != "gzip" {
		t.Fatalf("Content-Encoding %q, want gzip", enc)
	}
	reader, err := gzip.NewReader(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Cards []json.RawMessage `json:"cards"`
	}
	if err := json.NewDecoder(reader).Decode(&decoded); err != nil || len(decoded.Cards) != typesense.MaxPerPage {
		t.Fatalf("decoded %d cards, err %v", len(decoded.Cards), err)
	}
}

func idsBody(n int) string {
	ids := make([]int, n)
	for i := range ids {
		ids[i] = i + 1
	}
	body, _ := json.Marshal(map[string]any{"ids": ids})
	return string(body)
}

// firstIDPerChunk answers each by-id chunk with one card: the chunk's first id. wait runs before answering.
func firstIDPerChunk(wait func(first int)) func([]typesense.SearchParams) []typesense.SearchResult {
	return func(searches []typesense.SearchParams) []typesense.SearchResult {
		results := make([]typesense.SearchResult, 0, len(searches))
		for _, search := range searches {
			first, _, _ := strings.Cut(strings.TrimPrefix(search.FilterBy, "card_id:["), ",")
			id, _ := strconv.Atoi(first)
			wait(id)
			results = append(results, typesense.SearchResult{Found: 1, Hits: []typesense.Hit{hit(fmt.Sprintf(`{"card_id":%d}`, id))}})
		}
		return results
	}
}

func TestCardsByIDRejectsAnAbsurdRequest(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	ids := make([]int, 2001)
	body, _ := json.Marshal(map[string]any{"ids": ids})
	res, decoded := do(t, app, http.MethodPost, "/v1/cards/by-id", readToken, string(body))
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("got %d, want 400", res.StatusCode)
	}
	if !strings.Contains(fmt.Sprint(decoded["error"]), "2000") {
		t.Fatalf("the error should say the limit: %v", decoded["error"])
	}
	if len(fake.recordedSearches()) != 0 {
		t.Fatal("nothing should have reached Typesense")
	}
}

func TestCardsSearchRanking(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=smothering&limit=5", readToken, "")
	if len(fake.recordedSearches()) != 1 {
		t.Fatalf("got %d searches", len(fake.recordedSearches()))
	}
	got := fake.recordedSearches()[0]
	// name_head above name above names is the "starts with beats contains" tier; without it Typesense scores by
	// token and not by position, and Rug of Smothering ties with Smothering Abomination.
	if got.QueryBy != "name_head,name,names" || got.QueryByWeights != "5,3,1" {
		t.Fatalf("ranking fields changed: %s / %s", got.QueryBy, got.QueryByWeights)
	}
	if got.SortBy != "_text_match:desc,commander_deck_count:desc,staple_score:desc" {
		t.Fatalf("sort changed: %s", got.SortBy)
	}
	if got.FilterBy != "" {
		t.Fatalf("no commander filter was asked for: %s", got.FilterBy)
	}
	// Limit/Offset rather than PerPage/Page: the endpoint pages by row offset now, because the deckbuilder's
	// "More cards" asks for the next twenty from where it got to.
	if got.Limit != 5 {
		t.Fatalf("limit not honoured: %d", got.Limit)
	}
}

// The results page says how many cards match, not how many came back.
func TestCardsSearchFound(t *testing.T) {
	fake := newFakeTypesense(t)
	fake.respond = func(searches []typesense.SearchParams) []typesense.SearchResult {
		return []typesense.SearchResult{{Found: 41, Hits: []typesense.Hit{hit(`{"card_id":1}`)}}}
	}
	app := newApp(t, fake)

	_, decoded := do(t, app, http.MethodGet, "/v1/cards/search?q=angel&limit=1&offset=24", readToken, "")
	if decoded["found"] != float64(41) {
		t.Fatalf("found = %v, want 41", decoded["found"])
	}
	got := fake.recordedSearches()[0]
	// A later page of a name search keeps the picker's ranking: only builder=1 ranks by play rate.
	if got.Offset != 24 || got.SortBy != "_text_match:desc,commander_deck_count:desc,staple_score:desc" {
		t.Fatalf("offset %d, sort %s", got.Offset, got.SortBy)
	}

	_, short := do(t, app, http.MethodGet, "/v1/cards/search?q=a", readToken, "")
	if short["found"] != float64(0) {
		t.Fatalf("found = %v, want 0", short["found"])
	}
}

func TestCardsSearchCommanderOnly(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=atraxa&commanderOnly=1", readToken, "")
	if fake.recordedSearches()[0].FilterBy != "can_be_commander:=true && legal_commander:=legal" {
		t.Fatalf("got %q", fake.recordedSearches()[0].FilterBy)
	}
}

func TestPageExists(t *testing.T) {
	fake := newFakeTypesense(t)
	fake.respond = func(searches []typesense.SearchParams) []typesense.SearchResult {
		if strings.Contains(searches[0].FilterBy, "sol-ring") {
			return []typesense.SearchResult{{Found: 1, Hits: []typesense.Hit{hit(`{"slug":"sol-ring"}`)}}}
		}
		return []typesense.SearchResult{{Found: 0}}
	}
	app := newApp(t, fake)

	_, found := do(t, app, http.MethodGet, "/v1/pages/card/sol-ring", readToken, "")
	if found["exists"] != true {
		t.Fatalf("expected the card to exist: %v", found)
	}

	_, missing := do(t, app, http.MethodGet, "/v1/pages/card/not-a-card", readToken, "")
	if missing["exists"] != false {
		t.Fatalf("expected a miss: %v", missing)
	}

	// A slug the catalog could never produce is answered without asking Typesense at all, so no caller input
	// reaches a filter expression.
	for _, odd := range []string{
		"Sol-Ring",                 // uppercase: slugs are lower-case
		"sol%20ring",               // a space
		"sol-ring%20%26%26%20true", // an attempt at a second filter clause
	} {
		before := len(fake.recordedSearches())
		_, decoded := do(t, app, http.MethodGet, "/v1/pages/card/"+odd, readToken, "")
		if decoded["exists"] != false {
			t.Fatalf("%q: expected a miss, got %v", odd, decoded)
		}
		if len(fake.recordedSearches()) != before {
			t.Fatalf("%q reached Typesense", odd)
		}
	}

	res, _ := do(t, app, http.MethodGet, "/v1/pages/spaceship/sol-ring", readToken, "")
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("an unknown kind should be refused, got %d", res.StatusCode)
	}
}

func TestAllTagsPagesUntilItHasThemAll(t *testing.T) {
	fake := newFakeTypesense(t)
	total := 600
	fake.respond = func(searches []typesense.SearchParams) []typesense.SearchResult {
		page := searches[0].Page
		remaining := total - (page-1)*250
		size := min(250, max(remaining, 0))
		hits := make([]typesense.Hit, size)
		for i := range hits {
			hits[i] = hit(fmt.Sprintf(`{"id":"tag-%d"}`, (page-1)*250+i))
		}
		return []typesense.SearchResult{{Found: total, Hits: hits}}
	}
	app := newApp(t, fake)

	_, decoded := do(t, app, http.MethodGet, "/v1/tags", readToken, "")
	tags, _ := decoded["tags"].([]any)
	if len(tags) != total {
		t.Fatalf("got %d tags, want %d", len(tags), total)
	}
}

func TestCommanderCardsTopIsOrderedAndDeduplicated(t *testing.T) {
	fake := newFakeTypesense(t)
	fake.respond = func(searches []typesense.SearchParams) []typesense.SearchResult {
		// The same card played by two commander keys comes back twice; the answer is a ranked list of cards.
		return []typesense.SearchResult{{
			Found: 3,
			Hits:  []typesense.Hit{hit(`{"card_id":7}`), hit(`{"card_id":3}`), hit(`{"card_id":7}`)},
		}}
	}
	app := newApp(t, fake)

	_, decoded := do(t, app, http.MethodGet, "/v1/commander-cards/top?keyIds=1,2&limit=10", readToken, "")
	ids, _ := decoded["cardIds"].([]any)
	if len(ids) != 2 || ids[0].(float64) != 7 || ids[1].(float64) != 3 {
		t.Fatalf("got %v, want [7 3]", ids)
	}
	if fake.recordedSearches()[0].SortBy != "inclusion_shrunk:desc" {
		t.Fatalf("got %q", fake.recordedSearches()[0].SortBy)
	}
	if fake.recordedSearches()[0].IncludeFields != "card_id" {
		t.Fatalf("only the id is needed: %q", fake.recordedSearches()[0].IncludeFields)
	}
}

// A 500-card list is two pages; they run at the same time and still come back page 1 first.
func TestCommanderCardsTopKeepsPageOrder(t *testing.T) {
	fake := newFakeTypesense(t)
	fake.respond = func(searches []typesense.SearchParams) []typesense.SearchResult {
		results := make([]typesense.SearchResult, 0, len(searches))
		for _, search := range searches {
			if search.Page == 1 {
				time.Sleep(50 * time.Millisecond) // Page 1 finishes last.
			}
			results = append(results, typesense.SearchResult{Found: 2, Hits: []typesense.Hit{hit(fmt.Sprintf(`{"card_id":%d}`, search.Page*100))}})
		}
		return results
	}
	app := newApp(t, fake)

	_, decoded := do(t, app, http.MethodGet, "/v1/commander-cards/top?keyIds=1&limit=500", readToken, "")
	ids, _ := decoded["cardIds"].([]any)
	if len(ids) != 2 || ids[0].(float64) != 100 || ids[1].(float64) != 200 {
		t.Fatalf("got %v, want [100 200]", ids)
	}
	if got := countRequests(fake.recordedRequests(), "POST /multi_search"); got != 2 {
		t.Fatalf("got %d round trips to Typesense, want 2", got)
	}
}

func TestImportReportsRejectedDocuments(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	// The import endpoint answers 200 with one JSON object per line, so a rejected document passes silently
	// unless the body is read line by line.
	_, decoded := do(t, app, http.MethodPost, "/v1/admin/collections/cards/import", adminToken,
		"{\"id\":\"1\"}\n{\"id\":\"2\"}\n")
	if decoded["imported"].(float64) != 1 {
		t.Fatalf("got %v imported", decoded["imported"])
	}
	failures, _ := decoded["failures"].([]any)
	if len(failures) != 1 || failures[0] != "bad document" {
		t.Fatalf("got %v", failures)
	}
}

func TestAdminRejectsNamesThatCouldEscapeAPath(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	for _, name := range []string{"../aliases/cards", "cards/documents", "cards%2Fx"} {
		res, _ := do(t, app, http.MethodDelete, "/v1/admin/collections/"+name, adminToken, "")
		if res.StatusCode == http.StatusOK {
			t.Fatalf("%q was accepted", name)
		}
	}
}

// The worker escapes every path segment, so a commander_cards key ("22:11555") arrives as "22%3A11555".
func TestDeleteDocumentAcceptsAnEscapedCommanderCardKey(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	res, _ := do(t, app, http.MethodDelete, "/v1/admin/collections/commander_cards/documents/22%3A11555", adminToken, "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status %d, want 200", res.StatusCode)
	}
	if countRequests(fake.recordedRequests(), "DELETE /collections/commander_cards/documents/22:11555") != 1 {
		t.Fatalf("Typesense saw %v", fake.recordedRequests())
	}
}

// A snapshot_path would export a full copy of the index to disk; the route must reach Typesense with no query at all,
// whatever the caller tacks on.
func TestSnapshotSendsNoPath(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	res, decoded := do(t, app, http.MethodPost, "/v1/admin/snapshot?snapshot_path=/data/copy", adminToken, "")
	if res.StatusCode != http.StatusOK || decoded["success"] != true {
		t.Fatalf("status %d, body %v; want 200 with Typesense's answer", res.StatusCode, decoded)
	}
	fake.mu.Lock()
	uris := slices.Clone(fake.uris)
	fake.mu.Unlock()
	if !slices.Equal(uris, []string{"POST /operations/snapshot"}) {
		t.Fatalf("Typesense saw %v, want exactly one bare POST /operations/snapshot", uris)
	}
}

func TestSnapshotPassesAnUpstreamFailureOn(t *testing.T) {
	fake := newFakeTypesense(t)
	fake.fail = map[string]int{"/operations/snapshot": http.StatusInternalServerError}
	app := newApp(t, fake)

	res, decoded := do(t, app, http.MethodPost, "/v1/admin/snapshot", adminToken, "")
	if res.StatusCode != http.StatusBadGateway {
		t.Fatalf("status %d, want 502", res.StatusCode)
	}
	if decoded["success"] != nil || decoded["error"] == nil {
		t.Fatalf("a failed snapshot must answer an error, got %v", decoded)
	}
}

func countRequests(requests []string, want string) int {
	n := 0
	for _, r := range requests {
		if r == want {
			n++
		}
	}
	return n
}

// The log is the only way to answer "is anything calling this?" from outside: a successful request is otherwise
// indistinguishable from no request at all.
func TestRequestsAreLogged(t *testing.T) {
	var buf bytes.Buffer
	fake := newFakeTypesense(t)
	cfg := config.Config{ReadToken: readToken, AdminToken: adminToken}
	app := api.New(cfg, typesense.New(fake.server.URL, "key", 5*time.Second),
		slog.New(slog.NewJSONHandler(&buf, nil)), nil)

	res, err := app.Test(httptest.NewRequest(http.MethodGet, "/v1/tags", nil))
	if err == nil {
		_ = res.Body.Close()
	}
	logged := buf.String()
	if !strings.Contains(logged, `"msg":"request"`) || !strings.Contains(logged, `"path":"/v1/tags"`) {
		t.Fatalf("a served request should be logged: %s", logged)
	}

	// A read records its hops in the same line.
	buf.Reset()
	req := httptest.NewRequest(http.MethodPost, "/v1/cards/by-id", strings.NewReader(idsBody(600)))
	req.Header.Set("Authorization", "Bearer "+readToken)
	if res, err := app.Test(req); err == nil {
		_ = res.Body.Close()
	}
	for _, field := range []string{`"typesense_ms":`, `"search_ms":`, `"chunks":3`, `"encode_ms":`, `"compress_ms":`, `"bytes":`, `"wire_bytes":`} {
		if !strings.Contains(buf.String(), field) {
			t.Fatalf("the request line should carry %s: %s", field, buf.String())
		}
	}

	// A search term is the person's words and must not be in the log.
	buf.Reset()
	req = httptest.NewRequest(http.MethodGet, "/v1/cards/search?q=sol+ring", nil)
	req.Header.Set("Authorization", "Bearer "+readToken)
	if res, err := app.Test(req); err == nil {
		_ = res.Body.Close()
	}
	if strings.Contains(buf.String(), "sol") {
		t.Fatalf("the query string must not reach the log: %s", buf.String())
	}

	// Health probes arrive every few seconds; a log that is mostly health checks is one nobody reads.
	buf.Reset()
	if res, err := app.Test(httptest.NewRequest(http.MethodGet, "/v1/health/live", nil)); err == nil {
		_ = res.Body.Close()
	}
	if strings.Contains(buf.String(), `"msg":"request"`) {
		t.Fatalf("health probes should not be logged: %s", buf.String())
	}
}

// The deckbuilder's search, which used to be a Postgres function. Each of these pins one thing the app depends on:
// the colour rule, the type filter that needed a new field, the mana bar, paging, and the browse with no name.

func TestCardsSearchBuilderColours(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=angel&colors=WB&builder=1", readToken, "")
	got := fake.recordedSearches()[0]
	// Typesense has no bitwise operators, so the Postgres condition `(color_identity & ~mask) = 0` is written as the
	// colours a card may not carry. Green, blue and red are out; colourless cards pass because their array is empty.
	if !strings.Contains(got.FilterBy, "colors:!=[U,R,G]") {
		t.Fatalf("identity filter wrong: %q", got.FilterBy)
	}
	if !strings.Contains(got.FilterBy, "legal_commander:=legal") {
		t.Fatalf("commander legality is not optional: %q", got.FilterBy)
	}
	// The deckbuilder breaks ties on play rate, not on how often the card leads a deck.
	if got.SortBy != "_text_match:desc,baseline_rate:desc,name:asc" {
		t.Fatalf("builder sort changed: %s", got.SortBy)
	}
}

func TestCardsSearchColourlessIsNotAbsent(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	// A colourless deck sends an empty `colors`, which a query string cannot tell from an absent one - hence the flag.
	do(t, app, http.MethodGet, "/v1/cards/search?q=sol&colors=&colorless=1", readToken, "")
	if !strings.Contains(fake.recordedSearches()[0].FilterBy, "colors:!=[W,U,B,R,G]") {
		t.Fatalf("a colourless deck must exclude every colour: %q", fake.recordedSearches()[0].FilterBy)
	}
}

func TestCardsSearchFiveColoursFilterNothing(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=sol&colors=WUBRG", readToken, "")
	if strings.Contains(fake.recordedSearches()[0].FilterBy, "colors:") {
		t.Fatalf("a five-colour deck excludes nothing: %q", fake.recordedSearches()[0].FilterBy)
	}
}

func TestCardsSearchCategoryAndManaValue(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=&colors=WB&type=creature&mv=3", readToken, "")
	got := fake.recordedSearches()[0].FilterBy
	if !strings.Contains(got, "card_types:=creature") {
		t.Fatalf("type filter missing: %q", got)
	}
	// mana_value is a float, so a whole-number bar is a half-open range rather than an equality.
	if !strings.Contains(got, "(mana_value:>=3 && mana_value:<4)") {
		t.Fatalf("mana bar wrong: %q", got)
	}
}

func TestCardsSearchNameSortReplacesRanking(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=&colors=WB&type=legendary,creature&sort=name_desc", readToken, "")
	got := fake.recordedSearches()[0]
	if got.SortBy != "name:desc" {
		t.Fatalf("Z-A must replace the browse order: %q", got.SortBy)
	}
	if !strings.Contains(got.FilterBy, "card_types:=legendary && card_types:=creature") {
		t.Fatalf("legendary is a type filter like the others: %q", got.FilterBy)
	}

	do(t, app, http.MethodGet, "/v1/cards/search?q=angel&colors=WB&builder=1&sort=name_asc", readToken, "")
	if fake.recordedSearches()[1].SortBy != "name:asc" {
		t.Fatalf("A-Z must replace the best-match order: %q", fake.recordedSearches()[1].SortBy)
	}
}

func TestCardsSearchTypesNarrowManaValuesWiden(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=&colors=WB&type=creature,artifact&mv=2,4,7", readToken, "")
	got := fake.recordedSearches()[0].FilterBy
	// Every type named must be on the card: two clauses joined by the outer &&.
	if !strings.Contains(got, "card_types:=creature && card_types:=artifact") {
		t.Fatalf("types must all apply: %q", got)
	}
	// Any bar will do: one clause of alternatives.
	want := "((mana_value:>=2 && mana_value:<3) || (mana_value:>=4 && mana_value:<5) || mana_value:>=7)"
	if !strings.Contains(got, want) {
		t.Fatalf("mana bars must be alternatives: %q", got)
	}
}

func TestCardsSearchManaValueTopIsOrMore(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=&colors=WB&mv=7", readToken, "")
	if !strings.Contains(fake.recordedSearches()[0].FilterBy, "mana_value:>=7") {
		t.Fatalf("the last bar of the curve means 7 or more: %q", fake.recordedSearches()[0].FilterBy)
	}
	if strings.Contains(fake.recordedSearches()[0].FilterBy, "mana_value:<") {
		t.Fatalf("7+ has no upper bound: %q", fake.recordedSearches()[0].FilterBy)
	}
}

func TestCardsSearchBrowseHasNoQueryToScore(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=&colors=WB&limit=20", readToken, "")
	got := fake.recordedSearches()[0]
	if got.Q != "*" {
		t.Fatalf("a browse asks for every document: %q", got.Q)
	}
	// No text match to rank by, so play rate is the whole ranking - and the name breaks ties so paging is stable.
	if got.SortBy != "baseline_rate:desc,name:asc" {
		t.Fatalf("browse sort changed: %s", got.SortBy)
	}
	if got.QueryBy != "" {
		t.Fatalf("nothing to query by when there is no name: %q", got.QueryBy)
	}
}

func TestCardsSearchPages(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=&colors=WB&limit=20&offset=40", readToken, "")
	if fake.recordedSearches()[0].Offset != 40 || fake.recordedSearches()[0].Limit != 20 {
		t.Fatalf("paging not passed through: offset %d limit %d", fake.recordedSearches()[0].Offset, fake.recordedSearches()[0].Limit)
	}
}

func TestCardsSearchRejectsBadFilters(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	for _, query := range []string{"q=sol&type=wizard", "q=sol&type=creature,wizard", "q=sol&mv=99", "q=sol&mv=abc", "q=sol&mv=2,", "q=sol&sort=price", "q=&colors=WB&offset=100000"} {
		res, _ := do(t, app, http.MethodGet, "/v1/cards/search?"+query, readToken, "")
		if res.StatusCode != http.StatusBadRequest {
			t.Fatalf("%s: got %d, want 400", query, res.StatusCode)
		}
	}
	if len(fake.recordedSearches()) != 0 {
		t.Fatal("a bad filter must never reach Typesense as a silently dropped condition")
	}
}

func TestCardsSearchNoNameAndNoFiltersIsEmpty(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	// Otherwise this is "the whole catalog by play rate", which nothing asks for and the engine should not prove.
	do(t, app, http.MethodGet, "/v1/cards/search?q=", readToken, "")
	if len(fake.recordedSearches()) != 0 {
		t.Fatal("nothing should have reached Typesense")
	}
}

func TestCardsSearchMatchesMidWord(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=bolt", readToken, "")
	// Without this, "bolt" finds Guiding Bolt and stops: Typesense matches whole tokens, so General Thunderbolt Ross
	// is invisible. Postgres matched `%bolt%` and found it, and the deckbuilder's search moved off Postgres.
	if fake.recordedSearches()[0].Infix != "off,always,always" {
		t.Fatalf("mid-word matching lost: %q", fake.recordedSearches()[0].Infix)
	}
}

func TestCardsBrowseHasNoInfix(t *testing.T) {
	fake := newFakeTypesense(t)
	app := newApp(t, fake)

	do(t, app, http.MethodGet, "/v1/cards/search?q=&colors=WB", readToken, "")
	// A browse has no query_by at all, and an infix value without one is a request Typesense rejects.
	if fake.recordedSearches()[0].Infix != "" {
		t.Fatalf("a browse has nothing to match inside: %q", fake.recordedSearches()[0].Infix)
	}
}

// --- the crawl cron's preflight ---
//
// A scrape answers 202 and then crawls detached, so a configuration failure used to be indistinguishable from a
// healthy start: the cron saw 202, the database saw nothing, and the only evidence was a line in the container log.
// These pin the one read that now happens before the answer.

// stubStore embeds the interface, so any method these tests do not define panics if the handler calls it. That is the
// assertion: a scrape must touch the database exactly once before it answers, and a busy one not at all.
type stubStore struct {
	crawl.Store
	policyErr error
	calls     *int32
}

func (s stubStore) Policy(context.Context) (crawl.Policy, error) {
	atomic.AddInt32(s.calls, 1)
	return crawl.Policy{}, s.policyErr
}

// The run's second call. It errors so a background crawl started by the success case ends immediately instead of
// trying to fetch anything: these tests are about what happens before the answer, not about crawling.
func (stubStore) CrawlState(context.Context) (crawl.CrawlState, error) {
	return crawl.CrawlState{}, errors.New("stub: the run stops here")
}

type stubSource struct{ crawl.Source }

func (stubSource) Name() string { return "archidekt" }

type stubGetter struct{ crawl.Getter }

func (stubGetter) SetPolicy(crawl.Policy) {}

func newCrawlApp(t *testing.T, fake *fakeTypesense, policyErr error) (*fiber.App, *int32) {
	t.Helper()
	var calls int32
	runner := crawl.NewRunner(stubSource{}, stubGetter{}, stubStore{policyErr: policyErr, calls: &calls}, discardLogger(), "test")
	cfg := config.Config{ReadToken: readToken, AdminToken: adminToken, CronToken: cronToken}
	client := typesense.New(fake.server.URL, "key", 5*time.Second)
	return api.New(cfg, client, discardLogger(), map[string]*crawl.Runner{"archidekt": runner}), &calls
}

func TestScrapeRefusesWhenTheDatabaseDoesNotAnswer(t *testing.T) {
	app, calls := newCrawlApp(t, newFakeTypesense(t), errors.New("supabase: HTTP 401: invalid api key"))

	res, body := do(t, app, http.MethodPost, "/cron/archidekt/scrape", cronToken, "")
	// 502, not 202: Vercel records a failed cron, so a crawl that cannot start stops being silence.
	if res.StatusCode != http.StatusBadGateway {
		t.Fatalf("got %d, want 502", res.StatusCode)
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "no crawl was started") {
		t.Fatalf("the answer should say nothing was started: %q", msg)
	}
	if atomic.LoadInt32(calls) != 1 {
		t.Fatalf("preflight should be exactly one read, got %d", *calls)
	}
}

func TestScrapeStartsWhenTheDatabaseAnswers(t *testing.T) {
	app, calls := newCrawlApp(t, newFakeTypesense(t), nil)

	res, body := do(t, app, http.MethodPost, "/cron/archidekt/scrape", cronToken, "")
	if res.StatusCode != http.StatusAccepted {
		t.Fatalf("got %d, want 202", res.StatusCode)
	}
	if started, _ := body["started"].(bool); !started {
		t.Fatalf("a reachable database should start a crawl: %v", body)
	}
	if atomic.LoadInt32(calls) < 1 {
		t.Fatal("the preflight read should have happened")
	}
}

// busyStore keeps a crawl running until release closes: its run waits on the database.
type busyStore struct {
	stubStore
	release chan struct{}
}

func (s busyStore) CrawlState(context.Context) (crawl.CrawlState, error) {
	<-s.release
	return crawl.CrawlState{}, errors.New("stub: the run stops here")
}

// One crawl a source in this process, whatever the database says of the claim. The worker asks for a crawl when a claim
// goes stale, and a claim can go stale under a crawl that is alive: one of a version that marks its run less often than the
// database expects. Two at once would break the one-request-a-second promise to the source.
func TestScrapeRefusesASecondCrawlWithoutAskingTheDatabase(t *testing.T) {
	var calls int32
	store := busyStore{stubStore{calls: &calls}, make(chan struct{})}
	defer close(store.release)
	runner := crawl.NewRunner(stubSource{}, stubGetter{}, store, discardLogger(), "test")
	cfg := config.Config{ReadToken: readToken, AdminToken: adminToken, CronToken: cronToken}
	client := typesense.New(newFakeTypesense(t).server.URL, "key", 5*time.Second)
	app := api.New(cfg, client, discardLogger(), map[string]*crawl.Runner{"archidekt": runner})

	if _, body := do(t, app, http.MethodPost, "/cron/archidekt/scrape", cronToken, ""); body["started"] != true {
		t.Fatalf("the first crawl should start: %v", body)
	}
	// The run reads the policy again before it waits, so the count settles at two.
	for deadline := time.Now().Add(5 * time.Second); atomic.LoadInt32(&calls) < 2; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the first crawl never ran")
		}
	}
	for range 3 {
		res, body := do(t, app, http.MethodPost, "/cron/archidekt/scrape", cronToken, "")
		if res.StatusCode != http.StatusAccepted || body["started"] != false || body["reason"] != "already running" {
			t.Fatalf("a second crawl should be refused: %d %v", res.StatusCode, body)
		}
	}
	if got := atomic.LoadInt32(&calls); got != 2 {
		t.Fatalf("a refusal should not touch the database: %d reads", got)
	}
}

func TestFailedPreflightLeavesTheSourceStartable(t *testing.T) {
	// The in-memory "already running" flag is set before the preflight, so a failure that did not clear it would wedge
	// the source until the container restarted - turning a transient outage into a permanent one.
	app, _ := newCrawlApp(t, newFakeTypesense(t), errors.New("supabase: HTTP 401"))

	for i := range 3 {
		res, body := do(t, app, http.MethodPost, "/cron/archidekt/scrape", cronToken, "")
		if res.StatusCode != http.StatusBadGateway {
			t.Fatalf("attempt %d: got %d, want 502 every time", i+1, res.StatusCode)
		}
		if reason, _ := body["reason"].(string); reason == "already running" {
			t.Fatalf("attempt %d: the source was left claimed by a failed preflight", i+1)
		}
	}
}
