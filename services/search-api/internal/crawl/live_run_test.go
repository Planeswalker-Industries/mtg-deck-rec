package crawl

import (
	"context"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// slowGetter keeps every request waiting, as a long backoff or a source that hardly answers does.
type slowGetter struct {
	*fakeGetter
	wait time.Duration
}

func (g slowGetter) Get(ctx context.Context, rawurl string) ([]byte, error) {
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(g.wait):
		return g.fakeGetter.Get(ctx, rawurl)
	}
}

// twoDecks is one visit of three requests: Liesa's list, then her two decks.
func twoDecks() *fakeGetter {
	return &fakeGetter{pages: map[string][]byte{
		src.ListURL(liesa.Name, 1): []byte("111\n222\n"),
		src.DeckURL("111"):         ledBy(liesa.OracleID, "aaa"),
		src.DeckURL("222"):         ledBy(liesa.OracleID, "bbb"),
	}}
}

// assertMarkedEveryMinute checks that no gap between marks, from the claim to end, was longer than markEvery.
func assertMarkedEveryMinute(t *testing.T, store *fakeStore, start, end time.Time) {
	t.Helper()
	last := start
	for _, at := range append(store.progressAt, end) {
		if gap := at.Sub(last); gap > markEvery {
			t.Fatalf("%v without a mark, %v into the run", gap, last.Sub(start))
		}
		last = at
	}
}

// assertNoMarkAfter lets ten more minutes pass and checks that none brought a mark.
func assertNoMarkAfter(t *testing.T, store *fakeStore) {
	t.Helper()
	marks := len(store.progress)
	time.Sleep(10 * markEvery)
	synctest.Wait()
	if len(store.progress) != marks {
		t.Fatalf("%d marks after the run ended", len(store.progress)-marks)
	}
}

// One visit of seventy-five minutes, all of it spent waiting on the source: the run is marked every minute with the
// counters it has so far, and no longer once it ends.
func TestRunMarksItselfThroughASlowVisit(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		store := newStore(liesa)
		start := time.Now()
		res, err := newFakeRunner(store, slowGetter{twoDecks(), 25 * time.Minute}, src).Run(t.Context())
		if err != nil || res.Summary.DecksWritten != 2 {
			t.Fatalf("run: %+v, %v", res, err)
		}
		if took := time.Since(start); took != 75*time.Minute {
			t.Fatalf("the visit took %v", took)
		}
		assertMarkedEveryMinute(t, store, start, time.Now())
		midVisit := false
		for i, p := range store.progress {
			if p.State != "running" {
				t.Fatalf("mark %d: %+v", i, p)
			}
			midVisit = midVisit || (p.DecksFetched == 1 && p.CommandersVisited == 0)
		}
		if !midVisit {
			t.Fatal("a mark in the middle of a visit carries what the visit did so far")
		}
		assertNoMarkAfter(t, store)
	})
}

// An adapter bug on a deck page, ten minutes in: the marks end with the run.
func TestRunStopsMarkingAfterAPanic(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		store := newStore(liesa)
		if _, err := newFakeRunner(store, slowGetter{twoDecks(), 5 * time.Minute}, panickySource{src}).Run(t.Context()); err == nil {
			t.Fatal("a crashed run should come back as an error")
		}
		if len(store.progress) < 10 || len(store.finished) != 1 {
			t.Fatalf("%d marks, finished %+v", len(store.progress), store.finished)
		}
		assertNoMarkAfter(t, store)
	})
}

// A run told to stop closes itself, and its marks end with it.
func TestRunStopsMarkingWhenCancelled(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		store := newStore(liesa)
		ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
		defer cancel()
		res, err := newFakeRunner(store, slowGetter{twoDecks(), time.Hour}, src).Run(ctx)
		if err != nil || res.Summary.Error != "cancelled" || store.claimed != 0 {
			t.Fatalf("run: %+v, %v, claimed by %d", res, err, store.claimed)
		}
		assertNoMarkAfter(t, store)
	})
}

// stuckStore's marks never land: the database has stopped answering.
type stuckStore struct{ *fakeStore }

func (stuckStore) RunProgress(ctx context.Context, _ int64, _ RunSummary) error {
	<-ctx.Done()
	return ctx.Err()
}

// Marks that hang cost the crawl their timeout at most, and never keep a run from ending.
func TestRunEndsWhileAMarkHangs(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		store := newStore(liesa)
		res, err := newFakeRunner(stuckStore{store}, slowGetter{twoDecks(), 25 * time.Second}, src).Run(t.Context())
		if err != nil || res.Summary.State != "succeeded" || len(store.finished) != 1 || store.claimed != 0 {
			t.Fatalf("run: %+v, %v, finished %+v", res, err, store.finished)
		}
	})
}

// panickyStore's marks crash, all but the first, which the crawl's own goroutine makes.
type panickyStore struct {
	*fakeStore
	marks atomic.Int32
}

func (s *panickyStore) RunProgress(ctx context.Context, runID int64, summary RunSummary) error {
	if n := s.marks.Add(1); n > 1 && n <= 5 {
		panic("mark")
	}
	return s.fakeStore.RunProgress(ctx, runID, summary)
}

// A mark that crashes costs that mark alone: the service stays up, the next mark is made and the run ends as it would.
func TestRunSurvivesAMarkThatPanics(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		store := &panickyStore{fakeStore: newStore(liesa)}
		res, err := newFakeRunner(store, slowGetter{twoDecks(), 5 * time.Minute}, src).Run(t.Context())
		if err != nil || res.Summary.State != "succeeded" || len(store.finished) != 1 || store.claimed != 0 {
			t.Fatalf("run: %+v, %v, finished %+v", res, err, store.finished)
		}
		if len(store.progress) < 10 {
			t.Fatalf("%d marks landed after the crashes", len(store.progress))
		}
	})
}
