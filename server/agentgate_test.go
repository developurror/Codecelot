package main

import (
	"context"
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
	if !strings.Contains(bodies[2], "completion check") || !strings.Contains(bodies[2], "no passing check") {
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
	if calls != 2 {
		t.Fatalf("provider calls %d, want 1 + 1 bounce, then identical stop", calls)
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
	// The live failure shape: a teaching reply mentioning "done"
	// with no edits and no plan must end the turn, not bounce the
	// agent into doing the task itself.
	resetAgentWork("demo")
	lesson := "When a todo is checked as done, its title gets the .done class. Your turn: add a colour rule for .todo-item.done .todo-title in styles.css."
	if problems := gateProblems("demo", lesson, 0, true, false, true); len(problems) != 0 {
		t.Fatalf("teaching reply should end the turn: %v", problems)
	}
	// No hand-off in teacher mode bounces once, naming Your turn.
	problems = gateProblems("demo", "I changed the colour for you.", 0, true, false, true)
	if !strings.Contains(strings.Join(problems, "; "), "Your turn:") {
		t.Fatalf("teacher reply without hand-off must bounce: %v", problems)
	}
	if !teacherJustDoIt([]chatMessage{{Role: "user", Content: "just do it"}}) ||
		teacherJustDoIt([]chatMessage{{Role: "user", Content: "make the title green"}}) {
		t.Fatal("just-do-it detection wrong")
	}
	if !teacherMutatingTool("edit_file") || teacherMutatingTool("run_tests") || teacherMutatingTool("read_file") {
		t.Fatal("teacher mutating-tool set wrong")
	}
	resetAgentWork("demo")
	if _, err := setAgentPlan("demo", []any{"explain routes"}); err != nil {
		t.Fatal(err)
	}
	recordAgentEdit("demo")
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

// Gate bounces: identical problems never bounce twice, Ask gets
// one bounce, total capped — restating must stop, not loop.
func TestGateBounceCaps(t *testing.T) {
	problems := []string{"auto-fix Ask mode needs a proposal card"}
	signature := gateProblemsSignature(problems)
	if shouldGateBounce(problems, "", 0, true, true) {
		t.Fatal("Ask is one prompt: card or honest stop, never a bounce")
	}
	if shouldGateBounce(problems, signature, 1, false, true) {
		t.Fatal("auto-fix must not bounce for a missing proposal")
	}
	failed := []string{"the last check did not pass: run_tests: 1 failed"}
	if !shouldGateBounce(failed, "", 0, false, true) {
		t.Fatal("auto-fix retries when tests/rules fail")
	}
	if shouldGateBounce(failed, gateProblemsSignature(failed), 1, false, true) {
		t.Fatal("identical check failure must not bounce again")
	}
	if shouldGateBounce([]string{"other"}, signature, maxGateBounces, false, false) {
		t.Fatal("bounce cap must stop the loop")
	}
	if shouldGateBounce([]string{"plan item 2 is todo, not done: delete"}, "", 0, false, false) {
		t.Fatal("plan bookkeeping alone must not bounce a finished answer")
	}
	if shouldGateBounce([]string{"no plan was set: call set_plan"}, "", 0, false, false) {
		t.Fatal("missing plan alone must not bounce")
	}
	if !shouldGateBounce([]string{"no passing check ran after the last edit: run run_tests"}, "", 0, false, false) {
		t.Fatal("unverified edit bounces once to run the check")
	}
	if !shouldGateBounce([]string{"the last check did not pass: check_rules: 1 failed"}, signature, 1, false, false) {
		t.Fatal("a different failed check may bounce within cap")
	}
	if gateProblemsSignature([]string{"b", "a"}) != gateProblemsSignature([]string{"a", "b"}) {
		t.Fatal("signature must be order-independent")
	}
	if strings.Contains(gateMessage(problems), "Re-read the original request") {
		t.Fatal("bounce must not invite restating the whole answer")
	}
}

// propose_change edit alias shape (mode edit + newCode) and
// settled-title: a recurring fix reusing an old title surfaces.
func TestProposeChangeEditAliasAndSettledTitle(t *testing.T) {
	config, _, _, _ := agentToolFixture(t)
	result, err := config.executeAgentTool(context.Background(), "demo", "propose_change", map[string]any{
		"file": "main.js", "mode": "edit",
		"oldText": "posts: []", "newCode": "posts: [1]",
		"title": "Fix fetch typo in api()",
	})
	if err != nil || result.Proposal == nil || !strings.Contains(result.Diff, "posts: [1]") {
		t.Fatalf("edit alias proposal: %+v %v", result, err)
	}
	states := []proposalStateSync{{
		Title: "Fix fetch typo in api()", File: "main.js", State: "applied",
		CodeHash: proposalCodeHash("different code"),
	}}
	if settledProposal(*result.Proposal, states) {
		t.Fatal("same title, different code must not be settled")
	}
	list := appendToolProposal(nil, *result.Proposal, states)
	list = appendToolProposal(list, *result.Proposal, states)
	if len(list) != 1 {
		t.Fatalf("identical proposals dedupe to one card: %d", len(list))
	}
}

// Verified work with open plan bookkeeping: server closes items,
// gate stays silent, no restatement round.
func TestVerifiedBookkeepingClosesWithoutBounce(t *testing.T) {
	resetAgentWork("book-demo")
	if _, err := setAgentPlan("book-demo", []any{"add", "verify"}); err != nil {
		t.Fatal(err)
	}
	recordAgentEdit("book-demo")
	recordAgentVerify("book-demo", "run_tests", readToolResult{
		Summary: "3/3 tests passed",
		Data:    map[string]any{"total": float64(3), "passed": float64(3), "failed": float64(0)},
	})
	if !closeVerifiedBookkeeping("book-demo", "Done, both parts work.") {
		t.Fatal("verified bookkeeping should close server-side")
	}
	if open := openPlanItems("book-demo"); len(open) != 0 {
		t.Fatalf("open items remain: %+v", open)
	}
	if problems := gateProblems("book-demo", "Done, both parts work.", 0, true, false, false); len(problems) != 0 {
		t.Fatalf("verified final must not bounce: %v", problems)
	}
}

// Exact repeated paragraphs in one final answer show once.
func TestDedupeRepeatedBlocks(t *testing.T) {
	para := "The green is one CSS variable, so changing its value restyles every checked todo title at once."
	reply := para + "\n\nStep one is small.\n\n" + para + "\n\nYour turn: try it."
	got := dedupeRepeatedBlocks(reply)
	if strings.Count(got, para) != 1 || !strings.Contains(got, "Your turn:") {
		t.Fatalf("repeated block not deduped: %q", got)
	}
}
