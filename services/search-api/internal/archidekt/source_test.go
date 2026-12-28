package archidekt

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/Planeswalker-Industries/mtg-deck-rec/services/search-api/internal/crawl"
)

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	body, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return body
}

// deckBody writes a deck-detail body with `filler` one-copy cards, so a test can say what it is about (the
// qualification rule, the categories) without spelling out a hundred entries.
func deckBody(t *testing.T, header string, entries []string, filler int) []byte {
	t.Helper()
	all := append([]string(nil), entries...)
	for i := range filler {
		all = append(all, fmt.Sprintf(
			`{"quantity":1,"categories":["Ramp"],"card":{"oracleCard":{"uid":"filler-%d","name":"Filler %d"}}}`, i, i))
	}
	return []byte(fmt.Sprintf(`{%s,"cards":[%s]}`, header, strings.Join(all, ",")))
}

const publicCommanderDeck = `"updatedAt":"2026-09-22T00:00:00Z","deckFormat":3,"private":false,"unlisted":false`

func TestParseListFromLiveFixture(t *testing.T) {
	page, err := ParseList(fixture(t, "list-page.json"))
	if err != nil {
		t.Fatal(err)
	}
	entries := page.Entries
	if len(entries) != 6 {
		t.Fatalf("got %d entries, want 6", len(entries))
	}
	// The fixture's first deck is the one the crawl would hit first.
	if entries[0].ID != "22698906" {
		t.Fatalf("first id: %s", entries[0].ID)
	}
	if entries[1].ID == "" {
		t.Fatal("ids should not be empty")
	}
	// The listed update time is what lets a revisit step over a held deck without fetching it.
	if want := time.Date(2026, 5, 18, 19, 9, 15, 692138000, time.UTC); !entries[0].UpdatedAt.Equal(want) {
		t.Fatalf("listed update time: %v, want %v", entries[0].UpdatedAt, want)
	}
	// The view count is what ends a commander's list at the crawl's floor.
	if entries[0].Views != 141 || entries[5].Views != 43 {
		t.Fatalf("views: %d and %d, want 141 and 43", entries[0].Views, entries[5].Views)
	}
	if page.HasNext {
		t.Fatal("the fixture is a commander's last page")
	}
}

func TestParseListSeesTheNextPage(t *testing.T) {
	page, err := ParseList([]byte(`{"count":61,"next":"http://archidekt.com/api/decks/v3/?page=2","results":[{"id":1,"viewCount":0}]}`))
	if err != nil || !page.HasNext {
		t.Fatalf("want a next page: %+v %v", page, err)
	}
}

// Read as 0 views, a list that lost its counts would end every commander's list at its first deck without an error.
func TestParseListRejectsAResultWithoutAViewCount(t *testing.T) {
	_, err := ParseList([]byte(`{"count":1,"next":null,"results":[{"id":1}]}`))
	var shape *crawl.ShapeError
	if !errors.As(err, &shape) {
		t.Fatalf("want a ShapeError, got %v", err)
	}
}

// A commander with no decks is an empty page, not a broken list: the run records it as not found and moves on.
func TestParseListEmptyResultsIsAnEmptyPage(t *testing.T) {
	page, err := ParseList([]byte(`{"count":0,"next":null,"results":[]}`))
	if err != nil {
		t.Fatalf("an empty list should parse: %v", err)
	}
	if len(page.Entries) != 0 || page.HasNext {
		t.Fatalf("want an empty last page: %+v", page)
	}
}

// The commander's name is escaped into the query: names carry commas, apostrophes and spaces.
func TestListURLSearchesOneCommanderByViews(t *testing.T) {
	got := source{}.ListURL("Liesa, Forgotten Archangel", 2)
	want := "https://archidekt.com/api/decks/v3/?deckFormat=3&size=100&orderBy=-viewCount" +
		"&commanderName=Liesa%2C+Forgotten+Archangel&page=2"
	if got != want {
		t.Fatalf("list URL:\n got %s\nwant %s", got, want)
	}
}

func TestParseListRejectsABodyThatIsNotDeckList(t *testing.T) {
	_, err := ParseList([]byte("not json at all"))
	var shape *crawl.ShapeError
	if !errors.As(err, &shape) {
		t.Fatalf("want a ShapeError, got %v", err)
	}
	_, err = ParseList([]byte(`{"error":"no collection found"}`))
	if !errors.As(err, &shape) {
		t.Fatalf("a JSON body without results should quarantine, got %v", err)
	}
}

// The fixture is a live response trimmed to a handful of card entries, so it pins the wire shape and nothing else -
// which is why this reads the parse rather than ParseDeck, whose size rule the trimming breaks (see below).
func TestParseDeckFromLiveFixture(t *testing.T) {
	deck, meta, err := parseDeckBody(fixture(t, "deck-page.json"), "26657848")
	if err != nil {
		t.Fatal(err)
	}
	if len(deck.Commanders) != 1 || deck.Commanders[0] != "02598a35-1b11-4abe-89cd-fc44c8c36c15" {
		t.Fatalf("commanders: %v", deck.Commanders)
	}
	if len(deck.CommanderNames) != 1 || deck.CommanderNames[0] != "Winota, Joiner of Forces" {
		t.Fatalf("commander names: %v", deck.CommanderNames)
	}
	if deck.UpdatedAt.IsZero() {
		t.Fatal("no update time")
	}
	if len(deck.Cards) == 0 {
		t.Fatal("the fixture has in-deck cards")
	}
	if meta.Format != commanderFormat || meta.Private || meta.Unlisted {
		t.Fatalf("the fixture is a public Commander deck: %+v", meta)
	}
}

func TestParseDeckRejectsATrimmedFixtureOnSize(t *testing.T) {
	_, err := ParseDeck(fixture(t, "deck-page.json"), "26657848")
	var unqualified *crawl.NotQualified
	if !errors.As(err, &unqualified) || unqualified.Reason != "not a 100-card deck" {
		t.Fatalf("a six-card body is not a Commander deck: %v", err)
	}
}

// The browse feed's filters are not a guarantee: it lists decks that are not Commander, not public, and not a
// hundred cards. Each of those is an ordinary skip, never a quarantine.
func TestParseDeckQualification(t *testing.T) {
	commander := `{"quantity":1,"categories":["Commander"],"card":{"oracleCard":{"uid":"cmd","name":"Com"}}}`
	for _, tc := range []struct {
		name   string
		header string
		filler int
		reason string
	}{
		{"a 100-card public Commander deck", publicCommanderDeck, 99, ""},
		{"another format", `"updatedAt":"2026-09-22T00:00:00Z","deckFormat":1`, 99, "not Commander format"},
		{"a private deck", `"updatedAt":"2026-09-22T00:00:00Z","deckFormat":3,"private":true`, 99, "not public"},
		{"an unlisted deck", `"updatedAt":"2026-09-22T00:00:00Z","deckFormat":3,"unlisted":true`, 99, "not public"},
		{"a deck mid-edit", publicCommanderDeck, 60, "not a 100-card deck"},
		{"a deck over 100", publicCommanderDeck, 120, "not a 100-card deck"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			deck, err := ParseDeck(deckBody(t, tc.header, []string{commander}, tc.filler), "x")
			if tc.reason == "" {
				if err != nil {
					t.Fatalf("should qualify: %v", err)
				}
				if deck.Size != 100 {
					t.Fatalf("size: %d", deck.Size)
				}
				return
			}
			var unqualified *crawl.NotQualified
			if !errors.As(err, &unqualified) {
				t.Fatalf("want NotQualified, got %v", err)
			}
			if unqualified.Reason != tc.reason {
				t.Fatalf("reason %q, want %q", unqualified.Reason, tc.reason)
			}
		})
	}
}

// An empty deck is a real deck - just created, or emptied - and an ordinary skip. Run 7 (2026-10-03) quarantined on
// one when an empty card list read as a changed shape.
func TestParseDeckSkipsAnEmptyDeck(t *testing.T) {
	for _, body := range []string{
		`{` + publicCommanderDeck + `,"cards":[]}`,
		`{` + publicCommanderDeck + `,"cards":null}`,
		// Every entry removed or on a board outside the deck leaves nothing in it either.
		`{` + publicCommanderDeck + `,"cards":[{"quantity":1,"categories":["Maybeboard"],"card":{"oracleCard":{"uid":"a"}}}]}`,
	} {
		_, err := ParseDeck([]byte(body), "x")
		var unqualified *crawl.NotQualified
		if !errors.As(err, &unqualified) || unqualified.Reason != "empty deck" {
			t.Fatalf("want an empty-deck skip for %s, got %v", body, err)
		}
	}
}

func TestParseDeckQuarantinesOnAChangedShape(t *testing.T) {
	var shape *crawl.ShapeError
	for _, body := range []string{
		`not json`,
		`{"deckFormat":3,"cards":[]}`,   // no updatedAt
		`{` + publicCommanderDeck + `}`, // no card list at all
		`{"deckFormat":3,"cards":[{"quantity":1,"categories":["Ramp"],"card":{"oracleCard":{"uid":"a"}}}]}`, // no updatedAt
		`{"updatedAt":"2026-09-22T00:00:00Z","deckFormat":3,"cards":[{"quantity":1,"categories":["Ramp"],"card":{}}]}`,
	} {
		if _, err := ParseDeck([]byte(body), "x"); !errors.As(err, &shape) {
			t.Fatalf("want a ShapeError for %s, got %v", body, err)
		}
	}
}

// A card nobody has categorised is in the deck. Archidekt leaves new cards uncategorised, so dropping them would
// write back a fraction of the list - and quietly, because the rest of the deck still parses.
// The author's bracket is kept when it is one of WotC's five, and none otherwise; a deck without one is still a deck.
func TestParseDeckReadsTheDeclaredBracket(t *testing.T) {
	commander := []string{`{"quantity":1,"categories":["Commander"],"card":{"oracleCard":{"uid":"cmd","name":"Com"}}}`}
	for _, tc := range []struct {
		header string
		want   int // 0: none
	}{
		{publicCommanderDeck + `,"edhBracket":3`, 3},
		{publicCommanderDeck + `,"edhBracket":null`, 0},
		{publicCommanderDeck, 0},
		{publicCommanderDeck + `,"edhBracket":9`, 0},
		{publicCommanderDeck + `,"edhBracket":0`, 0},
	} {
		deck, err := ParseDeck(deckBody(t, tc.header, commander, 99), "x")
		if err != nil {
			t.Fatal(err)
		}
		got := 0
		if deck.DeclaredBracket != nil {
			got = *deck.DeclaredBracket
		}
		if got != tc.want {
			t.Fatalf("%s: bracket %d, want %d", tc.header, got, tc.want)
		}
	}
}

func TestParseDeckKeepsUncategorisedCards(t *testing.T) {
	entries := []string{
		`{"quantity":1,"categories":["Commander"],"card":{"oracleCard":{"uid":"cmd","name":"Com"}}}`,
		`{"quantity":1,"categories":[],"card":{"oracleCard":{"uid":"uncategorised","name":"Uncategorised"}}}`,
		`{"quantity":1,"card":{"oracleCard":{"uid":"no-key","name":"No categories key"}}}`,
	}
	deck, err := ParseDeck(deckBody(t, publicCommanderDeck, entries, 97), "x")
	if err != nil {
		t.Fatal(err)
	}
	if deck.Cards["uncategorised"] != 1 || deck.Cards["no-key"] != 1 {
		t.Fatalf("uncategorised cards belong to the deck: %v", deck.Cards)
	}
	if deck.Size != 100 {
		t.Fatalf("size: %d", deck.Size)
	}
}

func TestParseDeckExcludesSideboardAndRemoved(t *testing.T) {
	entries := []string{
		`{"quantity":1,"categories":["Commander"],"card":{"oracleCard":{"uid":"cmd","name":"Com"}}}`,
		`{"quantity":1,"categories":["Ramp"],"card":{"oracleCard":{"uid":"in","name":"In"}}}`,
		`{"quantity":1,"categories":["Sideboard"],"card":{"oracleCard":{"uid":"out","name":"Out"}}}`,
		`{"quantity":1,"categories":["Ramp"],"deletedAt":"2026-09-22T00:00:01Z","card":{"oracleCard":{"uid":"gone","name":"Gone"}}}`,
	}
	header := publicCommanderDeck + `,"categories":[{"name":"Commander","includedInDeck":true},{"name":"Sideboard","includedInDeck":false}]`
	deck, err := ParseDeck(deckBody(t, header, entries, 98), "x")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := deck.Cards["out"]; ok {
		t.Fatalf("a sideboard card is not in the deck: %v", deck.Cards)
	}
	if _, ok := deck.Cards["gone"]; ok {
		t.Fatalf("a removed card is not in the deck: %v", deck.Cards)
	}
	if deck.Cards["in"] != 1 || deck.Size != 100 {
		t.Fatalf("cards %v size %d", deck.Cards, deck.Size)
	}
}

// A deck can file a card under a board it never declared in its category metadata.
func TestParseDeckExcludesUndeclaredBoards(t *testing.T) {
	entries := []string{
		`{"quantity":1,"categories":["Commander"],"card":{"oracleCard":{"uid":"cmd","name":"Com"}}}`,
		`{"quantity":1,"categories":["Maybeboard"],"card":{"oracleCard":{"uid":"maybe","name":"Maybe"}}}`,
	}
	deck, err := ParseDeck(deckBody(t, publicCommanderDeck, entries, 99), "x")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := deck.Cards["maybe"]; ok {
		t.Fatalf("an undeclared maybeboard is still a maybeboard: %v", deck.Cards)
	}
}

// Quantities are the point: thirty Forests are not one Forest, and the 100-card rule cannot be checked without them.
func TestParseDeckKeepsQuantities(t *testing.T) {
	entries := []string{
		`{"quantity":1,"categories":["Commander"],"card":{"oracleCard":{"uid":"cmd","name":"Com"}}}`,
		`{"quantity":30,"categories":["Land"],"card":{"oracleCard":{"uid":"mountain","name":"Mountain"}}}`,
		`{"quantity":2,"categories":["Land"],"card":{"oracleCard":{"uid":"mountain","name":"Mountain"}}}`,
	}
	deck, err := ParseDeck(deckBody(t, publicCommanderDeck, entries, 67), "x")
	if err != nil {
		t.Fatal(err)
	}
	// Two entries for the same card are the same card: the quantities add rather than one winning.
	if deck.Cards["mountain"] != 32 {
		t.Fatalf("copies should add: %v", deck.Cards)
	}
	if deck.Size != 100 {
		t.Fatalf("size: %d", deck.Size)
	}
}

// Archidekt indexes commanders without accents, so the list is asked for the folded name: the accented one finds
// nothing (Éowyn, Shieldmaiden had no decks on 2026-11-25; Eowyn, Shieldmaiden had a thousand).
func TestListURLFoldsAccents(t *testing.T) {
	for _, tc := range []struct{ name, want string }{
		{"Éowyn, Shieldmaiden", "Eowyn, Shieldmaiden"},
		{"Lord of the Nazgûl", "Lord of the Nazgul"},
		{"Lim-Dûl the Necromancer", "Lim-Dul the Necromancer"},
		{"Æther Snap", "Aether Snap"},
		{"Bøgga Ølson", "Bogga Olson"},
		{"Ratonhnhaké꞉ton", "Ratonhnhake꞉ton"}, // U+A789 is a letter of its own, not a mark: it stays
		{"Liesa, Forgotten Archangel", "Liesa, Forgotten Archangel"},
	} {
		if got := foldName(tc.name); got != tc.want {
			t.Errorf("foldName(%q) = %q, want %q", tc.name, got, tc.want)
		}
	}
	want := "https://archidekt.com/api/decks/v3/?deckFormat=3&size=100&orderBy=-viewCount" +
		"&commanderName=Eowyn%2C+Shieldmaiden&page=1"
	if got := listURL("Éowyn, Shieldmaiden", 1); got != want {
		t.Fatalf("listURL: %s\nwant      %s", got, want)
	}
}
