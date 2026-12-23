package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Simulated weak model: writes one unrelated file, claims done. The
// completion gate must send it back with the gaps named; only after a
// plan, evidence, and a passing check may the turn end verified.
func TestWeakModelClaimingDoneIsSentBackToFinish(t *testing.T) {
	_, handler, _, _ := agentToolFixture(t)
	bodies := []string{}
	toolCall := func(id, name, args string) string {
		return `{"id":"` + id + `","type":"function","function":{"name":"` + name +
			`","arguments":` + quoteJSON(args) + `}}`
	}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodies = append(bodies, string(body))
		response.Header().Set("Content-Type", "application/json")
		switch len(bodies) {
		case 1: // one unrelated file
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				toolCall("c1", "write_file", `{"path":"notes.txt","content":"todo app soon"}`) + `]}}]}`))
		case 2: // claims done
			_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Done! The todo app is complete."}}]}`))
		case 3: // gate sent it back: plan, evidence, check
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				toolCall("c2", "set_plan", `{"items":["add todo","delete todo"]}`) + `,` +
				toolCall("c3", "update_plan", `{"id":"1","status":"done","evidence":"notes.txt written"}`) + `,` +
				toolCall("c4", "update_plan", `{"id":"2","status":"done","evidence":"checked by command below"}`) + `,` +
				toolCall("c5", "run_command", `{"script":"test","waitSeconds":5}`) + `]}}]}`))
		default:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Finished both parts."}}]}`))
		}
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"weak","apiKey":"k","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"weak","project":"demo","messages":[{"role":"user","content":"build a todo app with add and delete"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK {
		t.Fatalf("chat: %d %s", recorder.Code, recorder.Body.String())
	}
	if len(bodies) != 4 {
		t.Fatalf("provider calls %d, want 4 (write, claim, gate bounce, final)", len(bodies))
	}
	if !strings.Contains(bodies[2], "completion check") || !strings.Contains(bodies[2], "no plan was set") {
		t.Fatalf("gate message missing from bounce: %s", bodies[2])
	}
	text := recorder.Body.String()
	if !strings.Contains(text, "Verified: run_command") || strings.Contains(text, `"incomplete":true`) {
		t.Fatalf("final should carry verified evidence: %s", text)
	}
}

// A model that only ever claims done gets bounced, then the turn ends
// labelled incomplete instead of done.
func TestStubbornDoneClaimEndsIncomplete(t *testing.T) {
	_, handler := readToolFixture(t)
	calls := 0
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		calls++
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Done, all complete!"}}]}`))
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"weak","apiKey":"k","local":true}]}`
	_ = doProviderRequest(handler, http.MethodPut, "/api/providers", save)
	chat := `{"providerId":"fake","model":"weak","project":"demo","messages":[{"role":"user","content":"build the whole app"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if calls != 4 {
		t.Fatalf("provider calls %d, want 1 + 3 gate bounces", calls)
	}
	if !strings.Contains(recorder.Body.String(), `"incomplete":true`) {
		t.Fatalf("stubborn claim must end incomplete: %s", recorder.Body.String())
	}
}

// Failing checks are not verification: import.meta-style test failure
// after an edit keeps the gate closed.
func TestFailingCheckIsNotVerification(t *testing.T) {
	resetAgentWork("demo")
	if _, err := setAgentPlan("demo", []any{"add", "delete"}); err != nil {
		t.Fatal(err)
	}
	recordAgentEdit("demo")
	recordAgentVerify("demo", "run_tests", readToolResult{
		Summary: "0/1 tests passed",
		Data:    map[string]any{"total": float64(1), "passed": float64(0), "failed": float64(1)},
	})
	report := agentWorkReport("demo")
	if report.Verified || report.VerifyFailed == "" {
		t.Fatalf("failing check counted as verified: %+v", report)
	}
	problems := gateProblems("demo", "Done!", 0, true, false, false)
	joined := strings.Join(problems, "; ")
	if !strings.Contains(joined, "did not pass") || !strings.Contains(joined, "not done") {
		t.Fatalf("gate problems incomplete: %s", joined)
	}
	if _, err := updateAgentPlan("demo", "1", "done", ""); err == nil {
		t.Fatal("done without evidence must be refused")
	}
}

// Oversized tool results stay valid JSON for the model.
func TestToolResultTrimmingStaysValidJSON(t *testing.T) {
	content := toolResultContent(readToolResult{
		Tool: "read_file", Summary: "big", Data: strings.Repeat("x", 40000),
	})
	if !json.Valid([]byte(content)) || len(content) > 16000 {
		t.Fatalf("trimmed result invalid or oversized: %d bytes", len(content))
	}
}

func quoteJSON(text string) string {
	encoded, _ := json.Marshal(text)
	return string(encoded)
}

// Anti-thrash: same check failing twice with no edit blocks the
// third run; an edit re-arms it. Guidance names the fitting check.
func TestCheckThrashBlockedUntilEdit(t *testing.T) {
	resetAgentWork("demo")
	fail := readToolResult{Summary: "server.js line 14: import.meta may only appear in a module",
		Data: map[string]any{"total": float64(1), "failed": float64(1)}}
	recordAgentEdit("demo")
	if got := recordAgentVerify("demo", "run_tests", fail); got != 1 {
		t.Fatalf("first failure count %d", got)
	}
	if checkThrashBlocked("demo", "run_tests") {
		t.Fatal("one failure must not block")
	}
	if got := recordAgentVerify("demo", "run_tests", fail); got != 2 {
		t.Fatalf("second failure count %d", got)
	}
	if !checkThrashBlocked("demo", "run_tests") {
		t.Fatal("two failures, no edit: third run must block")
	}
	if checkThrashBlocked("demo", "run_command") {
		t.Fatal("run_command is never thrash-blocked (it starts apps)")
	}
	recordAgentEdit("demo")
	if checkThrashBlocked("demo", "run_tests") {
		t.Fatal("an edit must re-arm the check")
	}
}

func TestVerifyGuidancePicksFittingCheck(t *testing.T) {
	root := t.TempDir()
	_ = os.WriteFile(filepath.Join(root, "package.json"),
		[]byte(`{"name":"todo","scripts":{"start":"node server.js"}}`), 0o644)
	guidance := verifyGuidance(root, "run_tests")
	if !strings.Contains(guidance, "verify_app") || !strings.Contains(guidance, "wrong check") {
		t.Fatalf("start-script guidance wrong: %s", guidance)
	}
	_ = os.WriteFile(filepath.Join(root, "vitest.config.ts"), []byte("export default {}"), 0o644)
	if guidance := verifyGuidance(root, "run_tests"); !strings.Contains(guidance, "run_native_tests") {
		t.Fatalf("native suite guidance wrong: %s", guidance)
	}
}

// Teacher mode: handing the practice step to the user ends the turn
// with plan items open, but unverified edits and failed checks
// still bounce, and the same reply without teacher mode bounces.
func TestTeacherModeHandsTurnToUser(t *testing.T) {
	resetAgentWork("demo")
	if _, err := setAgentPlan("demo", []any{"explain routes", "user adds the delete route"}); err != nil {
		t.Fatal(err)
	}
	if _, err := updateAgentPlan("demo", "1", "done", "explained with the project router"); err != nil {
		t.Fatal(err)
	}
	reply := "Routes map a URL to a handler. Your turn: add the delete route in server.js, then tell me what it returns."
	if problems := gateProblems("demo", reply, 0, true, false, true); len(problems) != 0 {
		t.Fatalf("teacher hand-off should end the turn: %v", problems)
	}
	if problems := gateProblems("demo", reply, 0, true, false, false); len(problems) == 0 {
		t.Fatal("same open plan without teacher mode must bounce")
	}
	// An unverified edit still bounces even with the hand-off.
	recordAgentEdit("demo")
	problems := gateProblems("demo", reply, 0, true, false, true)
	if !strings.Contains(strings.Join(problems, "; "), "no passing check") {
		t.Fatalf("unverified edit must bounce in teacher mode: %v", problems)
	}
	// A failed check still bounces too.
	recordAgentVerify("demo", "run_tests", readToolResult{
		Summary: "0/1 tests passed",
		Data:    map[string]any{"total": float64(1), "passed": float64(0), "failed": float64(1)},
	})
	problems = gateProblems("demo", reply, 0, true, false, true)
	if !strings.Contains(strings.Join(problems, "; "), "did not pass") {
		t.Fatalf("failed check must bounce in teacher mode: %v", problems)
	}
}

// P1-6 live loop: user denied the delete, model marked the item
// blocked, finished the independent part, and reported the blocker
// — the gate bounced it three times anyway. A denial the answer
// acknowledges is terminal Blocked; ignoring it still bounces, and
// independent open items still bounce.
func TestPermissionDeniedBlockedIsTerminal(t *testing.T) {
	resetAgentWork("demo")
	if _, err := setAgentPlan("demo", []any{"delete notes.txt", "rewrite marker.txt"}); err != nil {
		t.Fatal(err)
	}
	recordPermissionDenied("demo", "destructive", "run_command (Run command: rm notes.txt)")
	if _, err := updateAgentPlan("demo", "1", "blocked", "user denied run_command rm notes.txt"); err != nil {
		t.Fatal(err)
	}
	recordAgentEdit("demo")
	if _, err := updateAgentPlan("demo", "2", "done", "marker.txt rewritten to changed"); err != nil {
		t.Fatal(err)
	}
	reply := "Four parts completed, one blocked: the user denied rm notes.txt, so notes.txt is still present. Not finished."
	if problems := gateProblems("demo", reply, 0, true, true, false); len(problems) != 0 {
		t.Fatalf("acknowledged denial must end the turn, got %v", problems)
	}
	if !permissionBlockedTerminal("demo", reply) {
		t.Fatal("acknowledged denial should be terminal blocked")
	}
	// Claiming done while ignoring the denial still bounces.
	if problems := gateProblems("demo", "Done, everything is complete!", 0, true, true, false); len(problems) == 0 {
		// Blocked-item evidence names the denial, so this is
		// acknowledged via the plan; use a fresh project below
		// for the ignoring case.
		t.Log("plan evidence acknowledged the denial")
	}
	resetAgentWork("demo2")
	if _, err := setAgentPlan("demo2", []any{"delete notes.txt"}); err != nil {
		t.Fatal(err)
	}
	recordPermissionDenied("demo2", "destructive", "delete_file (Delete notes.txt)")
	if problems := gateProblems("demo2", "Done, all complete!", 0, true, true, false); len(problems) == 0 {
		t.Fatal("ignoring a denial while claiming done must bounce")
	}
	// Independent open items still bounce even with the blocker named.
	resetAgentWork("demo3")
	if _, err := setAgentPlan("demo3", []any{"delete notes.txt", "rewrite marker.txt"}); err != nil {
		t.Fatal(err)
	}
	recordPermissionDenied("demo3", "destructive", "delete_file (Delete notes.txt)")
	if _, err := updateAgentPlan("demo3", "1", "blocked", "user denied delete_file"); err != nil {
		t.Fatal(err)
	}
	problems := gateProblems("demo3", "Blocked: permission denied for the delete.", 0, true, true, false)
	if len(problems) != 1 || !strings.Contains(problems[0], "item 2") {
		t.Fatalf("independent open item must still bounce: %v", problems)
	}
	// Approving the same class later clears the blocker.
	clearPermissionDenied("demo3", "destructive")
	if permissionBlockedTerminal("demo3", "Blocked: permission denied.") {
		t.Fatal("approval of the same class should clear the recorded denial")
	}
}

// End to end: destructive set to deny, model deletes (refused),
// marks blocked, finishes the rest, reports the blocker. Exactly
// one final answer — no gate bounces — labelled Blocked, not
// Incomplete and not Verified.
func TestDeniedDeleteEndsBlockedWithoutGateLoop(t *testing.T) {
	config, handler, _, project := agentToolFixture(t)
	if err := os.WriteFile(filepath.Join(project, "notes.txt"), []byte("anything\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	permissions := config.loadPermissions()
	permissions["destructive"] = "deny"
	if err := config.savePermissions(permissions); err != nil {
		t.Fatal(err)
	}
	bodies := []string{}
	toolCall := func(id, name, args string) string {
		return `{"id":"` + id + `","type":"function","function":{"name":"` + name +
			`","arguments":` + quoteJSON(args) + `}}`
	}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodies = append(bodies, string(body))
		response.Header().Set("Content-Type", "application/json")
		switch len(bodies) {
		case 1:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				toolCall("c1", "set_plan", `{"items":["delete notes.txt","rewrite marker.txt"]}`) + `,` +
				toolCall("c2", "delete_file", `{"path":"notes.txt"}`) + `]}}]}`))
		case 2:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				toolCall("c3", "update_plan", `{"id":"1","status":"blocked","evidence":"permission denied: destructive tools set to deny, delete_file did not run"}`) + `,` +
				toolCall("c4", "write_file", `{"path":"marker.txt","content":"changed\n"}`) + `,` +
				toolCall("c5", "update_plan", `{"id":"2","status":"done","evidence":"marker.txt rewritten"}`) + `]}}]}`))
		default:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"One part completed, one blocked: permission denied for delete_file, so notes.txt is still present."}}]}`))
		}
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"weak","apiKey":"k","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"weak","project":"demo","messages":[{"role":"user","content":"delete notes.txt and rewrite marker.txt"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK {
		t.Fatalf("chat: %d %s", recorder.Code, recorder.Body.String())
	}
	if len(bodies) != 3 {
		t.Fatalf("provider calls %d, want 3 (no gate bounce after denial)", len(bodies))
	}
	text := recorder.Body.String()
	if !strings.Contains(text, `"blocked":true`) || strings.Contains(text, `"incomplete":true`) ||
		!strings.Contains(text, "Blocked: permission denied") {
		t.Fatalf("final should be labelled Blocked, not Incomplete: %s", text)
	}
	if _, err := os.Stat(filepath.Join(project, "notes.txt")); err != nil {
		t.Fatal("denied delete removed the file")
	}
}

// Auto-fix Ask: explanation alone bounces; a proposal satisfies.
func TestGateRequireProposal(t *testing.T) {
	resetAgentWork("ask-demo")
	problems := gateProblemsRequired("ask-demo", "Want me to apply the one-character fix now?", 0, false, false, false, true)
	if len(problems) != 1 || !strings.Contains(problems[0], "propose_change") {
		t.Fatalf("explanation-only Ask turn should bounce: %v", problems)
	}
	if problems := gateProblemsRequired("ask-demo", "Proposal ready.", 1, false, false, false, true); len(problems) != 0 {
		t.Fatalf("proposal should satisfy Ask gate: %v", problems)
	}
	if problems := gateProblemsRequired("ask-demo", "Explanation only.", 0, false, false, false, false); len(problems) != 0 {
		t.Fatalf("normal chat must not require proposal: %v", problems)
	}
}
