package main

import (
	"encoding/json"
	"fmt"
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
	for _, core := range []string{"set_plan", "update_plan", "read_file",
		"edit_file", "run_tests", "run_native_tests", "check_rules",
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
	// Fix turns keep error/debug tools.
	if !names["runtime_errors"] || !names["run_chain"] {
		t.Fatal("fix turn lost error/debug tools")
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
	dietSkills := relevantSkillText("codecelot", bundledCodecelotSkill, todoFixHint, true)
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
		after += len(systemPromptFor(todoFixHint)) + len(dietSkills) + len(dietTools) + 6500 + 6000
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
