package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Token diet: relevance filtering and tool-history compaction must
// cut the repeated prefix/results hard without dropping the core
// contract, core tools, or check evidence.

const todoFixHint = "chat fix the todo app: adding works but edit delete and mark done do not, fix these issues Project: todo-crud Open file: server.js"

func TestRelevantSkillTextKeepsCoreDropsSituational(t *testing.T) {
	filtered := relevantSkillText("codecelot", bundledCodecelotSkill, todoFixHint, true)
	for _, want := range []string{
		"Finishing a task", "Inspect first", "Change code", "The boundary",
		"Sections omitted",
	} {
		if !strings.Contains(filtered, want) {
			t.Fatalf("filtered CODECELOT.md missing %q", want)
		}
	}
	for _, unwanted := range []string{
		"## Language support", "## History, checkpoints",
		"## Direct chat and harness", "## The test harness",
	} {
		if strings.Contains(filtered, unwanted) {
			t.Fatalf("filtered CODECELOT.md still carries %q", unwanted)
		}
	}
	if len(filtered) > len(bundledCodecelotSkill)*2/3 {
		t.Fatalf("filtered skill %d bytes, full %d: cut too small", len(filtered), len(bundledCodecelotSkill))
	}
	// A git/test/rule turn pulls those sections back in.
	full := relevantSkillText("codecelot", bundledCodecelotSkill,
		"commit the git branch, add a test and a rule, check language support in the harness", true)
	for _, want := range []string{"## History, checkpoints", "## The test harness", "## Language support"} {
		if !strings.Contains(full, want) {
			t.Fatalf("relevant turn missing %q", want)
		}
	}
	// Plain chat (no tools) keeps the proposal format.
	plain := relevantSkillText("codecelot", bundledCodecelotSkill, "hello", false)
	if !strings.Contains(plain, "## Proposal format") {
		t.Fatal("plain chat lost the proposal format section")
	}
	// Unknown headings in a customized copy always ride.
	custom := "# Mine\n\n## Finishing a task (enforced)\ncore\n\n## My own section\nCUSTOM-MARKER\n"
	if got := relevantSkillText("codecelot", custom, "hello", true); !strings.Contains(got, "CUSTOM-MARKER") {
		t.Fatal("customized copy section was dropped")
	}
}

func TestTeacherGating(t *testing.T) {
	if teacherRelevant("fix the delete bug") {
		t.Fatal("plain bug fix should not drag TEACHER.md in")
	}
	if !teacherRelevant("teacher mode teach learn build a todo app") {
		t.Fatal("TEACHER should ride a teacher-mode turn")
	}
	for _, hint := range []string{"teach me how routes work", "I want to learn this codebase", "walk me through it step by step"} {
		if teacherRelevant(hint) {
			t.Fatalf("TEACHER must not ride %q while teacher mode is off", hint)
		}
	}
}

func TestRuleAndTddGating(t *testing.T) {
	if tddRelevant("fix the delete bug") {
		t.Fatal("plain bug fix should not drag TDD.md in")
	}
	for _, hint := range []string{"add tests for this", "build a card gallery", "create a new component"} {
		if !tddRelevant(hint) {
			t.Fatalf("TDD should ride %q", hint)
		}
	}
	// Performance-only RULE.md: ladder + performance, no contract examples.
	perf := relevantSkillText("rule", bundledRuleSkill, "this page is slow, check performance", true)
	if !strings.Contains(perf, "## Performance") || strings.Contains(perf, "## Sending a rule") {
		t.Fatal("performance turn should get performance sections only")
	}
	// Rule drafting keeps the whole skill.
	rule := relevantSkillText("rule", bundledRuleSkill, "add a rule that page never below 1", true)
	if rule != bundledRuleSkill {
		t.Fatal("rule turn must keep RULE.md whole")
	}
}

func TestRelevantToolNamesCoreAlwaysSituationalGated(t *testing.T) {
	names := relevantToolNames(todoFixHint)
	for _, core := range []string{"set_plan", "update_plan", "find_tools", "read_file",
		"edit_file", "run_tests", "run_native_tests",
		"run_command", "stop_command"} {
		if !names[core] {
			t.Fatalf("core tool %s missing", core)
		}
	}
	for _, gated := range []string{"git_commit", "proof_obligation",
		"performance_report", "list_skills", "install_project"} {
		if names[gated] {
			t.Fatalf("situational tool %s rode a todo fix turn", gated)
		}
	}
	// Error turns keep debug tools; a plain fix discovers them.
	if errNames := relevantToolNames("fix the runtime error"); !errNames["runtime_errors"] || !errNames["run_chain"] {
		t.Fatal("error turn lost debug tools")
	}
	gitNames := relevantToolNames("commit this to git and push the branch")
	if !gitNames["git_commit"] || !gitNames["git_branch"] {
		t.Fatal("git turn lost git tools")
	}
	if len(directToolDefinitionsFor(names)) >= len(directToolDefinitions()) {
		t.Fatal("relevant tool set is not smaller than the full set")
	}
}

func toolResultJSON(tool, summary, data string) string {
	encoded, _ := json.Marshal(map[string]any{
		"tool": tool, "summary": summary, "data": data,
		"plan": "1/2 done", "verified": false, "files": []string{"server.js"},
	})
	return string(encoded)
}

func TestCompactToolMessagesStubsOldKeepsEvidence(t *testing.T) {
	big := strings.Repeat("x", 8000)
	messages := []map[string]any{
		{"role": "system", "content": "sys"},
		{"role": "user", "content": "fix it"},
	}
	for index := 0; index < 8; index++ {
		messages = append(messages, map[string]any{
			"role": "tool", "tool_call_id": fmt.Sprintf("c%d", index),
			"name": "read_file", "content": toolResultJSON("read_file", fmt.Sprintf("read file %d", index), big),
		})
	}
	// A failed check stays whole: it is the evidence to fix from.
	failed, _ := json.Marshal(map[string]any{
		"tool": "run_tests", "summary": "FAILED: 0/5", "status": "failed",
		"data": strings.Repeat("y", 2000), "plan": "1/2 done", "verified": false,
	})
	messages = append(messages, map[string]any{
		"role": "tool", "tool_call_id": "cf", "name": "run_tests", "content": string(failed),
	})
	compacted := compactToolMessages(messages)
	old := compacted[2]["content"].(string)
	if len(old) > 700 || !strings.Contains(old, `"pruned":true`) ||
		!strings.Contains(old, "read file 0") || !strings.Contains(old, `"plan":"1/2 done"`) {
		t.Fatalf("old result not stubbed with evidence kept: %s", old)
	}
	newest := compacted[len(compacted)-2]["content"].(string)
	if len(newest) < 8000 {
		t.Fatal("newest results must stay verbatim (working set)")
	}
	if got := compacted[len(compacted)-1]["content"].(string); got != string(failed) {
		t.Fatal("failed check result must stay whole")
	}
}

// TestTokenDietSimulation replays a todo-fix-shaped turn (10 rounds,
// file reads, edits, a gate bounce) and measures total input chars
// resent, before (full skills/tools/results) vs after the diet.
func TestTokenDietSimulation(t *testing.T) {
	rounds := 10
	resultSizes := []int{6000, 3000, 9000, 4000, 1200, 2500, 1800, 3500, 2200, 900}
	mkResults := func() []map[string]any {
		messages := []map[string]any{{"role": "system", "content": "sys"}, {"role": "user", "content": "fix"}}
		for index, size := range resultSizes {
			messages = append(messages, map[string]any{
				"role": "tool", "tool_call_id": fmt.Sprintf("c%d", index),
				"name": "read_file",
				"content": toolResultJSON("read_file", fmt.Sprintf("read %d", index),
					strings.Repeat("x", size)),
			})
		}
		return messages
	}
	fullTools, _ := json.Marshal(directToolDefinitions())
	dietTools, _ := json.Marshal(directToolDefinitionsFor(relevantToolNames(todoFixHint)))
	fullSkills := bundledCodecelotSkill + bundledTDDSkill // fix verb used to drag TDD in
	dietSkills := relevantSkillTextBundled("codecelot", bundledCodecelotSkill, todoFixHint, true, true)
	if tddRelevant(todoFixHint) {
		dietSkills += bundledTDDSkill
	}
	contextChars, historyChars := 6500, 9000

	// Before: prefix + all results so far, resent every round.
	before := 0
	results := mkResults()
	for round := 0; round < rounds; round++ {
		before += len(agentSystemPrompt) + len(fullSkills) + len(fullTools) + contextChars + historyChars
		for index := 0; index <= round && index < len(resultSizes); index++ {
			before += len(results[2+index]["content"].(string))
		}
	}
	// After: filtered prefix, capped context/history, compacted results.
	after := 0
	for round := 0; round < rounds; round++ {
		after += len(systemPromptForMode(todoFixHint, true)) + len(dietSkills) + len(dietTools) + 6500 + 6000
		partial := mkResults()[:2+round+1]
		for _, message := range compactToolMessages(partial) {
			if message["role"] == "tool" {
				after += len(message["content"].(string))
			}
		}
	}
	t.Logf("simulated input chars over %d rounds: before %d (~%dk tok), after %d (~%dk tok)",
		rounds, before, before/4000, after, after/4000)
	if after > before*55/100 {
		t.Fatalf("diet cut too small: before %d after %d", before, after)
	}
}

// Old write_file arguments stub down; signature and path survive,
// newest calls stay verbatim.
func TestCompactStubsOldWriteArgumentsKeepsSignature(t *testing.T) {
	big := strings.Repeat("x", 9000)
	args, _ := json.Marshal(map[string]string{"path": "public/index.html", "content": big})
	messages := []map[string]any{{"role": "user", "content": "build"}}
	for index := 0; index < 4; index++ {
		messages = append(messages, map[string]any{
			"role": "assistant",
			"tool_calls": []any{map[string]any{
				"id": "c" + fmt.Sprint(index), "type": "function",
				"function":      map[string]any{"name": "write_file", "arguments": string(args)},
				"extra_content": map[string]any{"google": map[string]any{"thought_signature": "sig"}},
			}},
		}, map[string]any{
			"role": "tool", "tool_call_id": "c" + fmt.Sprint(index),
			"name": "write_file", "content": toolResultJSON("write_file", "wrote", "ok"),
		})
	}
	compacted := compactToolMessages(messages)
	oldCall := compacted[1]["tool_calls"].([]any)[0].(map[string]any)
	oldArgs := oldCall["function"].(map[string]any)["arguments"].(string)
	if len(oldArgs) > 400 || !strings.Contains(oldArgs, "public/index.html") ||
		!strings.Contains(oldArgs, "omitted 9000 chars") {
		t.Fatalf("old arguments not stubbed: %s", oldArgs[:min(200, len(oldArgs))])
	}
	if oldCall["extra_content"] == nil {
		t.Fatal("thought signature dropped")
	}
	newestCall := compacted[len(compacted)-2]["tool_calls"].([]any)[0].(map[string]any)
	if got := newestCall["function"].(map[string]any)["arguments"].(string); got != string(args) {
		t.Fatal("newest call arguments must stay verbatim")
	}
}

// Lazy discovery: every agent tool is in a group, find_tools lands
// group and keyword queries, and the always-offered core stays small.
func TestFindToolsAndGroupCoverage(t *testing.T) {
	grouped := map[string]bool{}
	for _, names := range toolGroups {
		for _, name := range names {
			grouped[name] = true
		}
	}
	for _, def := range agentToolDefinitions() {
		if !grouped[def.Name] {
			t.Fatalf("tool %s in no discovery group; unreachable when unoffered", def.Name)
		}
		if !knownToolName(def.Name) {
			t.Fatalf("knownToolName misses %s", def.Name)
		}
	}
	for query, want := range map[string]string{
		"git": "git_commit", "graph blocks": "list_blocks",
		"runtime errors": "runtime_errors", "check_rules": "check_rules",
		"performance": "performance_report",
	} {
		found := findTools(query)
		ok := false
		for _, name := range found {
			if name == want {
				ok = true
			}
		}
		if !ok {
			t.Fatalf("findTools(%q) = %v, want %s", query, found, want)
		}
		if len(found) > 12 {
			t.Fatalf("findTools(%q) uncapped: %d", query, len(found))
		}
	}
	if len(coreToolNames) > 15 {
		t.Fatalf("core tool set grew to %d", len(coreToolNames))
	}
	coreJSON, _ := json.Marshal(directToolDefinitionsFor(relevantToolNames(todoFixHint)))
	if len(coreJSON) > 6500 {
		t.Fatalf("todo-fix tool JSON %d chars, want <= 6500 (was 9738)", len(coreJSON))
	}
}

// Bundled skill distills on tool turns; a written copy never does.
func TestDistilledBundledSkill(t *testing.T) {
	distilled := relevantSkillTextBundled("codecelot", bundledCodecelotSkill, todoFixHint, true, true)
	for _, want := range []string{"Finishing a task", "Inspect first", "Change code", "The boundary", "find_tools"} {
		if !strings.Contains(distilled, want) {
			t.Fatalf("distilled core missing %q", want)
		}
	}
	if len(distilled) > 3200 {
		t.Fatalf("distilled skill %d chars, want <= 3200 (filtered was 5523)", len(distilled))
	}
	copyText := relevantSkillTextBundled("codecelot", bundledCodecelotSkill, todoFixHint, true, false)
	if len(copyText) <= len(distilled) {
		t.Fatal("written copy must not be distilled")
	}
	plain := relevantSkillTextBundled("codecelot", bundledCodecelotSkill, "hello", false, true)
	if !strings.Contains(plain, "## Proposal format") {
		t.Fatal("plain chat lost proposal format")
	}
	if strings.Contains(systemPromptForMode(todoFixHint, true), "fenced json") {
		t.Fatal("tool-turn system prompt still carries proposal JSON contract")
	}
}

// Lazy discovery in the loop: find_tools enables git tools for the
// next round, and a known unoffered tool auto-enables and runs
// instead of failing. Neither may break the completion gate.
func TestLazyToolDiscoveryInLoop(t *testing.T) {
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
		case 1: // git tools are not in the core set for this hint
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				toolCall("c1", "find_tools", `{"query":"git"}`) + `]}}]}`))
		case 2: // now offered; also call an unoffered known tool
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				toolCall("c2", "git_status", `{}`) + `,` +
				toolCall("c3", "list_blocks", `{}`) + `]}}]}`))
		default:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Checked the project state."}}]}`))
		}
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"weak","apiKey":"k","local":true}]}`
	_ = doProviderRequest(handler, http.MethodPut, "/api/providers", save)
	chat := `{"providerId":"fake","model":"weak","project":"demo","messages":[{"role":"user","content":"what state is this project in?"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK {
		t.Fatalf("chat: %d %s", recorder.Code, recorder.Body.String())
	}
	if strings.Contains(bodies[0], `"git_status"`) && !strings.Contains(bodies[0], "find_tools") {
		t.Fatal("first round should offer find_tools, not every tool")
	}
	if !strings.Contains(bodies[1], `"name":"git_status"`) {
		t.Fatal("find_tools did not enable git_status for the next round")
	}
	if !strings.Contains(bodies[2], "git_status") || strings.Contains(bodies[2], "not a Codecelot") {
		t.Fatalf("unoffered list_blocks should auto-enable and run: %s", bodies[2][:min(600, len(bodies[2]))])
	}
}

// Latest non-covered reads never trim; different ranges of same file
// both survive; covered earlier read stubs with identity.
func TestCompactProtectsLatestReadsByRange(t *testing.T) {
	big := strings.Repeat("x", 8000)
	mk := func(id, args string) []map[string]any {
		return []map[string]any{
			{"role": "assistant", "tool_calls": []any{map[string]any{"id": id, "type": "function",
				"function": map[string]any{"name": "read_file", "arguments": args}}}},
			{"role": "tool", "tool_call_id": id, "name": "read_file",
				"content": toolResultJSON("read_file", "read "+id, big)},
		}
	}
	messages := []map[string]any{{"role": "user", "content": "fix"}}
	messages = append(messages, mk("a", `{"path":"app.js","startLine":1,"endLine":60}`)...)
	messages = append(messages, mk("b", `{"path":"app.js","startLine":61,"endLine":120}`)...)
	for i := 0; i < 10; i++ {
		messages = append(messages, map[string]any{"role": "tool",
			"tool_call_id": fmt.Sprintf("x%d", i), "name": "run_command",
			"content": toolResultJSON("run_command", "ran", big)})
	}
	out := compactToolMessages(messages)
	if len(out[2]["content"].(string)) < 8000 || len(out[4]["content"].(string)) < 8000 {
		t.Fatal("non-covered range reads must stay verbatim")
	}
}
