package crawl

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Planeswalker-Industries/mtg-deck-rec/services/search-api/internal/supabase"
)

func TestSlowCallEntry(t *testing.T) {
	got := SlowCallEntry("crawl_seed_commanders")
	if got.Level != "warning" || got.Area != "crawl.db.slowCall" || got.Code != "statement_timeout" {
		t.Fatalf("got %+v", got)
	}
	if got.Message != "crawl_seed_commanders timed out and passed on a retry" {
		t.Fatalf("message %q", got.Message)
	}
	if got.Fingerprint != Fingerprint("crawl.db.slowCall", "crawl_seed_commanders") {
		t.Fatalf("fingerprint should be the area and the call")
	}
	if len(got.Detail) != 1 || got.Detail["rpc"] != "crawl_seed_commanders" {
		t.Fatalf("detail %v, want only the rpc", got.Detail)
	}
}

// The hook writes its ticket through log_error_event; when that write fails it logs and returns, so the call it
// reports still passes.
func TestSlowCallHookWritesTheTicketAndSurvivesAFailedWrite(t *testing.T) {
	var bodies []map[string]any
	fail := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/rest/v1/rpc/log_error_event" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		bodies = append(bodies, body)
		if fail {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	client := supabase.New(server.URL, "service-key", 5*time.Second)
	var logged bytes.Buffer
	hook := SlowCallHook(client, slog.New(slog.NewTextHandler(&logged, nil)))

	hook(context.Background(), "crawl_state")
	if len(bodies) != 1 || bodies[0]["p_level"] != "warning" || bodies[0]["p_area"] != "crawl.db.slowCall" {
		t.Fatalf("got %v", bodies)
	}
	if logged.Len() != 0 {
		t.Fatalf("a ticket that landed should log nothing: %s", logged.String())
	}

	fail = true
	hook(context.Background(), "crawl_state")
	if !strings.Contains(logged.String(), "slow-call ticket") {
		t.Fatalf("a failed ticket write should be logged: %q", logged.String())
	}
}
