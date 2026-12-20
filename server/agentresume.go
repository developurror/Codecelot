package main

// Resume state for an interrupted direct-agent turn. A rate limit
// after tool work must not throw away the plan or the exact tool
// history: Continue picks up the same messages, tool results, and
// counters instead of asking a model to reconstruct them from chat
// prose (which is how work got redone or falsely claimed).

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

type agentResumeState struct {
	toolMessages         []map[string]any
	responsesInput       []any
	responsesToolHistory bool
	toolEvents           []map[string]any
	toolProposals        []proposal
	toolRounds           int
	toolCallsMade        int
	gateBounces          int
	limitHit             bool
	lastToolFailed       bool
	repeatCounts         map[string]int
	savedAt              time.Time
}

var agentResume = struct {
	sync.Mutex
	byProject map[string]*agentResumeState
}{byProject: map[string]*agentResumeState{}}

// cloneResumeValue deep-copies JSON-shaped tool history so later
// appends in a resumed turn cannot mutate the saved snapshot.
func cloneResumeValue[T any](value T) T {
	data, err := json.Marshal(value)
	if err != nil {
		return value
	}
	var cloned T
	if json.Unmarshal(data, &cloned) != nil {
		return value
	}
	return cloned
}

func saveAgentResume(project string, state *agentResumeState) {
	if project == "" || state == nil {
		return
	}
	copied := *state
	copied.toolMessages = cloneResumeValue(state.toolMessages)
	copied.responsesInput = cloneResumeValue(state.responsesInput)
	copied.toolEvents = cloneResumeValue(state.toolEvents)
	copied.toolProposals = cloneResumeValue(state.toolProposals)
	copied.repeatCounts = cloneResumeValue(state.repeatCounts)
	copied.savedAt = time.Now().UTC()
	agentResume.Lock()
	agentResume.byProject[project] = &copied
	agentResume.Unlock()
}

func loadAgentResume(project string) *agentResumeState {
	agentResume.Lock()
	defer agentResume.Unlock()
	state := agentResume.byProject[project]
	if state == nil {
		return nil
	}
	// A snapshot is for resuming the interrupted task, not for
	// resurrecting stale tool history days later.
	if time.Since(state.savedAt) > 24*time.Hour {
		delete(agentResume.byProject, project)
		return nil
	}
	copied := *state
	copied.toolMessages = cloneResumeValue(state.toolMessages)
	copied.responsesInput = cloneResumeValue(state.responsesInput)
	copied.toolEvents = cloneResumeValue(state.toolEvents)
	copied.toolProposals = cloneResumeValue(state.toolProposals)
	copied.repeatCounts = cloneResumeValue(state.repeatCounts)
	return &copied
}

func clearAgentResume(project string) {
	agentResume.Lock()
	delete(agentResume.byProject, project)
	agentResume.Unlock()
}

// maxCapacityWait bounds how long one turn waits out a rate limit
// in place. Free-tier per-minute limits usually clear inside this;
// longer limits end incomplete with Continue instead of parking
// the editor.
var maxCapacityWait = 75 * time.Second

// capacityWaitDelay is the actual wait before retrying the same
// model: Retry-After when the provider sends it, otherwise a
// per-minute-window guess. Unlike the cooldown record it is not
// floored at five seconds, so a provider saying "1" means 1.
func capacityWaitDelay(header string, status int, now time.Time) time.Duration {
	delay := 30 * time.Second
	if status == http.StatusTooManyRequests {
		delay = time.Minute
	}
	header = strings.TrimSpace(header)
	if seconds, err := strconv.Atoi(header); err == nil && seconds >= 0 {
		delay = time.Duration(seconds) * time.Second
	} else if when, err := http.ParseTime(header); err == nil && when.After(now) {
		delay = when.Sub(now)
	}
	if delay < time.Second {
		delay = time.Second
	}
	if delay > time.Hour {
		delay = time.Hour
	}
	return delay
}

// waitForCapacity sleeps until a rate limit should clear, or the
// user stops the turn. False means cancelled.
func waitForCapacity(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
