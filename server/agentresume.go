package main

// Resume state for an interrupted direct-agent turn. A rate limit
// after tool work must not throw away the plan or the exact tool
// history: Continue picks up the same messages, tool results, and
// counters instead of asking a model to reconstruct them from chat
// prose (which is how work got redone or falsely claimed).

import (
	"context"
	"encoding/json"
	"fmt"
	"hash/fnv"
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

// proposalStateSync is one settled proposal as the UI knows it. The
// user accepting a proposal between turns happens outside the agent
// loop: resume restores the saved snapshot (which still says "not
// applied"), so the UI sends these states and they win.
type proposalStateSync struct {
	Title     string `json:"title"`
	File      string `json:"file"`
	BlockName string `json:"blockName,omitempty"`
	Mode      string `json:"mode,omitempty"`
	State     string `json:"state"` // applied or rejected
	Summary   string `json:"summary,omitempty"`
	CodeHash  string `json:"codeHash,omitempty"`
}

// proposalCodeHash matches the frontend FNV-1a hash of the proposed
// code, so a synced state matches its resumed proposal exactly.
func proposalCodeHash(code string) string {
	hash := fnv.New32a()
	_, _ = hash.Write([]byte(code))
	return fmt.Sprintf("%08x", hash.Sum32())
}

func sanitizeProposalStates(raw []proposalStateSync) []proposalStateSync {
	states := []proposalStateSync{}
	for _, state := range raw {
		state.Title = strings.TrimSpace(state.Title)
		state.File = strings.TrimSpace(state.File)
		state.State = strings.ToLower(strings.TrimSpace(state.State))
		if state.File == "" || (state.State != "applied" && state.State != "rejected") {
			continue
		}
		if len(state.Title) > 200 {
			state.Title = state.Title[:200]
		}
		if len(state.Summary) > 500 {
			state.Summary = state.Summary[:500]
		}
		states = append(states, state)
		if len(states) >= 20 {
			break
		}
	}
	return states
}

// proposalStateNote is the authoritative sync line for the model:
// applied means already on disk, never reapply or repropose it.
func proposalStateNote(states []proposalStateSync) string {
	if len(states) == 0 {
		return ""
	}
	lines := []string{"Proposal states from the Codecelot UI (authoritative, supersede any earlier \"not applied yet\" claim above):"}
	for _, state := range states {
		line := fmt.Sprintf("- %s: %q in %s", state.State, state.Title, state.File)
		if state.State == "applied" {
			line += " — already applied and verified on disk; do not reapply, repropose, or rewrite it. Only verify the result if verification is still open."
		} else {
			line += " — rejected by the user; do not reapply or repropose it unchanged."
		}
		if state.Summary != "" {
			line += " Apply result: " + state.Summary
		}
		lines = append(lines, line)
	}
	return strings.Join(lines, "\n")
}

// settledProposal reports a proposal the UI already applied/rejected.
func settledProposal(candidate proposal, states []proposalStateSync) bool {
	for _, state := range states {
		if state.File != candidate.File {
			continue
		}
		if state.CodeHash != "" && state.CodeHash == proposalCodeHash(candidate.NewCode) {
			return true
		}
		// Title alone never settles: a new fix for a recurring typo
		// reuses the old title with different code, and dropping it
		// left Ask mode with no card to Accept. Hash must match.
	}
	return false
}

func dropSettledProposals(proposals []proposal, states []proposalStateSync) []proposal {
	kept := []proposal{}
	for _, candidate := range proposals {
		if !settledProposal(candidate, states) {
			kept = append(kept, candidate)
		}
	}
	return kept
}

// syncProposalStates folds accepted proposals into plan state: an
// item blocked only because a proposal awaited Accept reopens for
// verification, and the accept records one edit (deduped) so the
// gate still wants a passing check after it.
func syncProposalStates(project string, states []proposalStateSync) {
	applied := []proposalStateSync{}
	for _, state := range states {
		if state.State == "applied" {
			applied = append(applied, state)
		}
	}
	if project == "" || len(applied) == 0 {
		return
	}
	work := workState(project)
	agentWork.Lock()
	if work.appliedProposalKeys == nil {
		work.appliedProposalKeys = map[string]bool{}
	}
	newEdits := 0
	for _, state := range applied {
		key := state.File + "|" + state.Mode + "|" + state.BlockName + "|" + state.CodeHash + "|" + state.Title
		if !work.appliedProposalKeys[key] {
			work.appliedProposalKeys[key] = true
			newEdits++
		}
	}
	for index := range work.plan {
		item := &work.plan[index]
		if item.Status != "blocked" {
			continue
		}
		haystack := strings.ToLower(item.Text + " " + item.Evidence)
		if strings.Contains(haystack, "proposal") || strings.Contains(haystack, "accept") ||
			strings.Contains(haystack, "not applied") {
			item.Status = "todo"
			item.Evidence = "Proposal accepted and applied in the UI (" +
				applied[0].Title + " in " + applied[0].File +
				"); verification still required."
		}
	}
	agentWork.Unlock()
	for range newEdits {
		recordAgentEdit(project)
	}
}
