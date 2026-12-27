package crawl

import (
	"context"
	"log/slog"
	"runtime/debug"
	"sync"
	"time"
)

// markEvery is how often a running crawl marks its run (crawl_run_progress). The database calls a claim stale after ten
// minutes without a mark (crawl.stale_after), so a few lost marks never look like a dead crawl.
const markEvery = time.Minute

// liveRun is a claimed run's counters and the marks that say its process is alive. A visit can take over twenty minutes
// and a backoff many more, so the marks come from a goroutine of their own, whatever the crawl is waiting for.
//
// The crawl's goroutine alone reads and changes the embedded summary; the marks send the copy share last made.
type liveRun struct {
	RunSummary

	store Store
	log   *slog.Logger
	runID int64

	mu     sync.Mutex // guards shared
	shared RunSummary
	// One write at a time, so a mark that was slow to land never puts older counters over newer ones.
	writing sync.Mutex

	cancel  context.CancelFunc
	stopped chan struct{}
}

// startLiveRun marks the run every markEvery until stop. The marks outlive ctx: a cancelled
// crawl still has a visit to close, and is alive until it has.
func startLiveRun(ctx context.Context, store Store, log *slog.Logger, runID int64) *liveRun {
	marks, cancel := context.WithCancel(context.WithoutCancel(ctx))
	l := &liveRun{
		RunSummary: RunSummary{State: "running"},
		store:      store, log: log, runID: runID,
		cancel: cancel, stopped: make(chan struct{}),
	}
	go func() {
		defer close(l.stopped)
		ticker := time.NewTicker(markEvery)
		defer ticker.Stop()
		for {
			select {
			case <-marks.Done():
				return
			case <-ticker.C:
				l.markSafely(marks)
			}
		}
	}()
	return l
}

// markSafely is a mark from the ticker's goroutine, outside the reach of the run's own recover: a panic there would end
// the whole service, search included, so it is logged and the next mark tries again.
func (l *liveRun) markSafely(ctx context.Context) {
	defer func() {
		if p := recover(); p != nil {
			l.log.Error("marking a crawl run crashed", "run", l.runID, "panic", p, "stack", string(debug.Stack()))
		}
	}()
	l.mark(ctx)
}

// share hands the counters as they stand to the marks.
func (l *liveRun) share() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.shared = l.RunSummary
}

// report shares the counters and marks the run with them now. Only the crawl's goroutine calls it.
func (l *liveRun) report(ctx context.Context) {
	l.share()
	l.mark(ctx)
}

// mark writes the shared counters. A mark that fails is logged: the next one is a minute away.
func (l *liveRun) mark(ctx context.Context) {
	l.writing.Lock()
	defer l.writing.Unlock()
	l.mu.Lock()
	summary := l.shared
	l.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, finishTimeout)
	defer cancel()
	// A mark cut short by stop is no failure: the run's closing write follows it.
	if err := l.store.RunProgress(ctx, l.runID, summary); err != nil && ctx.Err() != context.Canceled {
		l.log.Error("writing crawl progress", "run", l.runID, "err", err)
	}
}

// stop ends the marks and waits for one still being written, so none follows the run's closing write.
func (l *liveRun) stop() {
	l.cancel()
	<-l.stopped
}
