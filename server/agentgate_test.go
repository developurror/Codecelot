package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"io"
	"net/http"
	"net/http/httptest"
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
