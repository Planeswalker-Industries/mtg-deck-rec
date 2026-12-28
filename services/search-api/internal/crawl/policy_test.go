package crawl

import (
	"encoding/json"
	"testing"
	"time"
)

func TestPolicyFallsBackWhenRowAndDefaultsAbsent(t *testing.T) {
	p, err := ParsePolicy(json.RawMessage("null"), Defaults{})
	if err != nil {
		t.Fatal(err)
	}
	if p.RequestInterval != fallbackRequestInterval || p.FirstVisitPages != fallbackFirstVisitPages {
		t.Fatalf("fallbacks not applied: %+v", p)
	}
	if p.RequestInterval != time.Second {
		t.Fatalf("expected 1s pace: %+v", p)
	}
}

func TestPolicyDefaultsComeFromTheSource(t *testing.T) {
	src := Defaults{RequestInterval: 3 * time.Second, MaxFetchesPerCommander: 100}
	p, err := ParsePolicy(json.RawMessage("null"), src)
	if err != nil {
		t.Fatal(err)
	}
	if p.RequestInterval != 3*time.Second || p.MaxFetchesPerCommander != 100 {
		t.Fatalf("source defaults lost: %+v", p)
	}
}

func TestPolicyOverridesOnlySetFields(t *testing.T) {
	src := Defaults{RequestInterval: 3 * time.Second, MaxPagesPerCommander: 40, FirstVisitPages: 1}
	p, err := ParsePolicy(json.RawMessage(`{"maxPagesPerCommander": 25, "runMinutes": 90, "requestJitterMs": 400}`), src)
	if err != nil {
		t.Fatal(err)
	}
	if p.MaxPagesPerCommander != 25 || p.FirstVisitPages != 1 || p.RequestInterval != 3*time.Second {
		t.Fatalf("partial override wrong: %+v", p)
	}
	if p.RunDuration != 90*time.Minute || p.RequestJitter != 400*time.Millisecond {
		t.Fatalf("runMinutes or requestJitterMs not read: %v, %v", p.RunDuration, p.RequestJitter)
	}
}

// A revisit's share of new or changed decks: 25 unless the row says otherwise (owner rule 2026-10-05).
func TestPolicyRevisitNewDecks(t *testing.T) {
	p, err := ParsePolicy(json.RawMessage("null"), Defaults{})
	if err != nil {
		t.Fatal(err)
	}
	if p.RevisitNewDecks != fallbackRevisitNewDecks {
		t.Fatalf("fallback share: %d", p.RevisitNewDecks)
	}
	p, err = ParsePolicy(json.RawMessage(`{"revisitNewDecks": 40}`), Defaults{MinDeckViews: 100})
	if err != nil {
		t.Fatal(err)
	}
	if p.RevisitNewDecks != 40 {
		t.Fatalf("share from the row: %d", p.RevisitNewDecks)
	}
	if p.MinDeckViews != 100 {
		t.Fatalf("the source's view floor: %d", p.MinDeckViews)
	}
	if p, err = ParsePolicy(json.RawMessage(`{"minDeckViews": 30}`), Defaults{MinDeckViews: 100}); err != nil || p.MinDeckViews != 30 {
		t.Fatalf("view floor from the row: %d %v", p.MinDeckViews, err)
	}
}

func TestPolicyRejectsGarbage(t *testing.T) {
	if _, err := ParsePolicy(json.RawMessage(`{"requestIntervalMs":"soon"}`), Defaults{}); err == nil {
		t.Fatal("a typed row should fail")
	}
}
