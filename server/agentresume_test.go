package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func resumeToolCall(id, name, args string) string {
	return `{"id":"` + id + `","type":"function","function":{"name":"` + name +
		`","arguments":` + quoteJSON(args) + `}}`
}

func saveFakeProvider(t *testing.T, handler http.Handler, url string) {
	t.Helper()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + url + `/v1","model":"weak","apiKey":"k","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
}

// A short 429 after tool work is waited out in place and the same
// model resumes with the exact tool history, instead of the turn
// dying incomplete or restarting on a weaker fallback.
func TestRateLimitAfterToolWorkWaitsAndRetriesSameModel(t *testing.T) {
	_, handler, _, _ := agentToolFixture(t)
	bodies := []string{}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodies = append(bodies, string(body))
		response.Header().Set("Content-Type", "application/json")
		switch len(bodies) {
		case 1:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				resumeToolCall("c1", "set_plan", `{"items":["add todo"]}`) + `,` +
				resumeToolCall("c2", "update_plan", `{"id":"1","status":"done","evidence":"checked"}`) + `]}}]}`))
		case 2:
			response.Header().Set("Retry-After", "1")
			response.WriteHeader(http.StatusTooManyRequests)
			_, _ = response.Write([]byte(`{"error":{"message":"quota"}}`))
		default:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Here is the recorded todo state."}}]}`))
		}
	}))
	defer fake.Close()
	saveFakeProvider(t, handler, fake.URL)
	chat := `{"providerId":"fake","model":"weak","project":"demo","fallbacks":[{"providerId":"fake","model":"lite","tier":"light"}],"messages":[{"role":"user","content":"build a todo app"}]}`
	started := time.Now()
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK {
		t.Fatalf("chat: %d %s", recorder.Code, recorder.Body.String())
	}
	if time.Since(started) < time.Second {
		t.Fatal("rate limit was not waited out")
	}
	if len(bodies) != 3 {
		t.Fatalf("provider calls %d, want tool, 429, retry", len(bodies))
	}
	if !strings.Contains(bodies[2], `"model":"weak"`) || !strings.Contains(bodies[2], "Plan: 1/1 done") {
		t.Fatalf("retry lost model or tool history: %s", bodies[2])
	}
	if strings.Contains(recorder.Body.String(), `"incomplete":true`) {
		t.Fatalf("waited-out turn must not end incomplete: %s", recorder.Body.String())
	}
}

// A long 429 after tool work falls back carrying the same plan and
// tool history; the fallback never restarts from the bare request.
func TestLongRateLimitFallsBackWithToolHistory(t *testing.T) {
	_, handler, _, _ := agentToolFixture(t)
	bodies := []string{}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodies = append(bodies, string(body))
		response.Header().Set("Content-Type", "application/json")
		switch {
		case strings.Contains(string(body), `"model":"lite"`):
			_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Here is the recorded state."}}]}`))
		case len(bodies) == 1:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				resumeToolCall("c1", "set_plan", `{"items":["add todo"]}`) + `,` +
				resumeToolCall("c2", "update_plan", `{"id":"1","status":"done","evidence":"checked"}`) + `]}}]}`))
		default:
			response.Header().Set("Retry-After", "3600")
			response.WriteHeader(http.StatusTooManyRequests)
			_, _ = response.Write([]byte(`{"error":{"message":"quota"}}`))
		}
	}))
	defer fake.Close()
	saveFakeProvider(t, handler, fake.URL)
	chat := `{"providerId":"fake","model":"weak","project":"demo","fallbacks":[{"providerId":"fake","model":"lite","tier":"light"}],"messages":[{"role":"user","content":"build a todo app"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK {
		t.Fatalf("chat: %d %s", recorder.Code, recorder.Body.String())
	}
	if len(bodies) != 3 || !strings.Contains(bodies[2], `"model":"lite"`) ||
		!strings.Contains(bodies[2], "Plan: 1/1 done") {
		t.Fatalf("fallback did not carry tool history: %v", bodies)
	}
}

// Continue after an interrupted turn preserves the plan and exact
// tool history: update_plan on the old item still works, and the
// model sees the earlier tool results instead of redoing them.
func TestContinuePreservesPlanAndToolHistory(t *testing.T) {
	config, handler, _, _ := agentToolFixture(t)
	bodies := []string{}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodies = append(bodies, string(body))
		response.Header().Set("Content-Type", "application/json")
		switch len(bodies) {
		case 1:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				resumeToolCall("c1", "set_plan", `{"items":["add todo","delete todo"]}`) + `,` +
				resumeToolCall("c2", "update_plan", `{"id":"1","status":"done","evidence":"add works"}`) + `]}}]}`))
		case 2:
			response.Header().Set("Retry-After", "3600")
			response.WriteHeader(http.StatusTooManyRequests)
			_, _ = response.Write([]byte(`{"error":{"message":"quota"}}`))
		case 3:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				resumeToolCall("c3", "update_plan", `{"id":"2","status":"done","evidence":"delete checked"}`) + `]}}]}`))
		default:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Finished both parts."}}]}`))
		}
	}))
	defer fake.Close()
	saveFakeProvider(t, handler, fake.URL)
	chat := `{"providerId":"fake","model":"weak","project":"demo","messages":[{"role":"user","content":"build a todo app with add and delete"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusBadGateway ||
		!strings.Contains(recorder.Body.String(), `"incomplete":true`) ||
		!strings.Contains(recorder.Body.String(), `"retryAt"`) {
		t.Fatalf("interrupted turn: %d %s", recorder.Code, recorder.Body.String())
	}
	// The user waits out the limit, then sends Continue.
	config.clearCooldown("fake", "weak")
	resume := `{"providerId":"fake","model":"weak","project":"demo","resume":true,"messages":[{"role":"user","content":"build a todo app with add and delete"},{"role":"assistant","content":"rate-limited, incomplete"},{"role":"user","content":"Continue"}]}`
	recorder = doProviderRequest(handler, http.MethodPost, "/api/chat", resume)
	if recorder.Code != http.StatusOK {
		t.Fatalf("resume chat: %d %s", recorder.Code, recorder.Body.String())
	}
	if len(bodies) != 4 {
		t.Fatalf("provider calls %d, want 4", len(bodies))
	}
	if !strings.Contains(bodies[2], "Continue the interrupted task") ||
		!strings.Contains(bodies[2], "Plan: 1/2 done") ||
		!strings.Contains(bodies[2], "add todo") {
		t.Fatalf("resume lost plan or tool history: %s", bodies[2])
	}
	if strings.Contains(recorder.Body.String(), `"incomplete":true`) ||
		!strings.Contains(recorder.Body.String(), "Plan: 2/2 done") {
		t.Fatalf("resumed turn should finish verified: %s", recorder.Body.String())
	}
}

// Four identical stop requests share one approval prompt.
func TestIdenticalApprovalsShareOnePrompt(t *testing.T) {
	config, handler, _, _ := agentToolFixture(t)
	var wait sync.WaitGroup
	errs := make([]error, 4)
	for index := range errs {
		wait.Add(1)
		go func() {
			defer wait.Done()
			errs[index] = config.checkPermission(context.Background(), "demo",
				"stop_command", "destructive", "Stop process 7: npm run start",
				"Stops the whole process group.", "")
		}()
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		recorder := doProviderRequest(handler, http.MethodGet, "/api/agent/approvals?project=demo", "")
		if strings.Count(recorder.Body.String(), `"tool":"stop_command"`) == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("approvals not coalesced: %s", recorder.Body.String())
		}
		time.Sleep(20 * time.Millisecond)
	}
	answerApproval(t, handler, "allow_once")
	wait.Wait()
	for index, err := range errs {
		if err != nil {
			t.Fatalf("waiter %d: %v", index, err)
		}
	}
}

// Stop preflight: already-stopped needs no approval, unknown ids
// explain themselves instead of prompting then failing.
func TestStopCommandPreflight(t *testing.T) {
	config, _, fake, _ := agentToolFixture(t)
	ctx := context.Background()
	fake.processStatus = "exited"
	result, err := config.executeAgentTool(ctx, "demo", "stop_command", map[string]any{"id": float64(7)})
	if err != nil || !strings.Contains(result.Summary, "already exited") {
		t.Fatalf("already stopped: %+v %v", result, err)
	}
	agentToolState.mu.Lock()
	pending := len(agentToolState.approvals)
	agentToolState.mu.Unlock()
	if pending != 0 {
		t.Fatalf("already-stopped process asked for approval (%d pending)", pending)
	}
	if _, err := config.executeAgentTool(ctx, "demo", "stop_command", map[string]any{"id": float64(99)}); err == nil ||
		!strings.Contains(err.Error(), "Do not retry stop_command") {
		t.Fatalf("unknown process should explain itself: %v", err)
	}
}

// Accept-between-turns sync: a proposal the user applied while the
// turn sat Incomplete must reach the resumed agent as applied, drop
// out of the restored pending proposals, and reopen the plan item
// that was blocked only on Accept — once, not per Continue.
func TestProposalAcceptSyncOnResume(t *testing.T) {
	resetAgentWork("demo")
	clearAgentResume("demo")
	if _, err := setAgentPlan("demo", []any{"fix fetch typo", "verify after the edit is applied"}); err != nil {
		t.Fatal(err)
	}
	if _, err := updateAgentPlan("demo", "2", "blocked",
		"proposals are not applied until the user accepts them; do not claim done"); err != nil {
		t.Fatal(err)
	}
	code := "async function api(path) { return fetch(path); }"
	states := sanitizeProposalStates([]proposalStateSync{{
		Title: "Fix typo: feeeetch to fetch in api()", File: "public/app.js",
		Mode: "file", State: "applied", Summary: "Unit tests 15/15 passed.",
		CodeHash: proposalCodeHash(code),
	}, {Title: "junk", File: "", State: "applied"}})
	if len(states) != 1 {
		t.Fatalf("sanitize kept %d states, want 1", len(states))
	}
	note := proposalStateNote(states)
	if !strings.Contains(note, "already applied and verified on disk") ||
		!strings.Contains(note, "do not reapply") {
		t.Fatalf("sync note does not forbid reapply: %s", note)
	}
	kept := dropSettledProposals([]proposal{
		{Title: "Fix typo: feeeetch to fetch in api()", File: "public/app.js", Mode: "file", NewCode: code},
		{Title: "Other", File: "public/app.js", Mode: "append", NewCode: "function extra() {}"},
	}, states)
	if len(kept) != 1 || kept[0].Title != "Other" {
		t.Fatalf("settled proposal not dropped: %+v", kept)
	}
	syncProposalStates("demo", states)
	report := agentWorkReport("demo")
	if report.Edits != 1 {
		t.Fatalf("accept recorded %d edits, want 1", report.Edits)
	}
	for _, item := range report.Plan {
		if item.ID == "2" && item.Status != "todo" {
			t.Fatalf("verify item still %s after accept sync", item.Status)
		}
	}
	// A second Continue resends the same states: no second edit.
	syncProposalStates("demo", states)
	if report := agentWorkReport("demo"); report.Edits != 1 {
		t.Fatalf("resent sync recorded %d edits, want 1", report.Edits)
	}
}
