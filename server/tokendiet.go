package main

// Token diet for the direct agent loop. A stateless provider call
// resends system prompt, skills, tool definitions, context, history,
// and every tool result so far on every round: the todo fix turn
// measured 131k tokens over ~10 rounds, most of it repetition, not
// new information. Three cuts, each preserving what the completion
// gate and the model actually rely on:
//
//   - Bundled skills send core sections always and situational
//     sections (Git, language support, harness, ...) only when the
//     request touches them. Project skills always load in full:
//     they are the user's own instructions.
//   - Tool definitions send the core work set always and situational
//     groups (git_*, proof, performance, ...) only on matching
//     requests. The harness MCP surface keeps every tool.
//   - Old tool results compact to a stub keeping tool, summary,
//     status, plan, verified, files, and error — the evidence the
//     gate reads is server-side anyway — while the newest results
//     stay verbatim as the model's working set. A stubbed read can
//     always be re-read with read_file.
//
// The prefix (system, skills, tools, context, history) is built once
// per turn in a fixed order, so providers with implicit prompt
// caching (Gemini, OpenAI) can cache it across rounds.

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
)

// hintHas reports whether any keyword appears in the lowercased hint.
func hintHas(lowerHint string, keywords ...string) bool {
	for _, keyword := range keywords {
		if strings.Contains(lowerHint, keyword) {
			return true
		}
	}
	return false
}

// skillSection is one ## section of a bundled skill.
type skillSection struct {
	heading string
	body    string // heading line plus content
}

// splitSkillSections splits markdown at ## headings. Text before the
// first ## (front matter, title, intro) is the preamble, always kept.
func splitSkillSections(content string) (string, []skillSection) {
	lines := strings.SplitAfter(content, "\n")
	preamble := strings.Builder{}
	sections := []skillSection{}
	for _, line := range lines {
		if strings.HasPrefix(line, "## ") {
			sections = append(sections, skillSection{
				heading: strings.TrimSpace(strings.TrimPrefix(line, "## ")),
			})
		}
		if len(sections) == 0 {
			preamble.WriteString(line)
		} else {
			sections[len(sections)-1].body += line
		}
	}
	return preamble.String(), sections
}

// codecelotSectionRelevant decides one CODECELOT.md section. Core
// sections (finishing, inspecting, changing, boundary) always ride:
// they carry the completion contract. Unknown headings (a customized
// copy) always ride too — relevance filtering must never silently
// drop user edits.
func codecelotSectionRelevant(heading, lowerHint string, toolsEnabled bool) bool {
	switch {
	case strings.HasPrefix(heading, "Finishing"),
		strings.HasPrefix(heading, "Inspect first"),
		strings.HasPrefix(heading, "Change code"),
		strings.HasPrefix(heading, "The boundary"):
		return true
	case strings.HasPrefix(heading, "Project, blocks"):
		return hintHas(lowerHint, "block", "graph", "node", "metadata", "project.json", "component")
	case strings.HasPrefix(heading, "Check in the editor"):
		// Finishing-a-task already carries the verify contract;
		// this section is the detailed check-tool catalogue.
		return hintHas(lowerHint, "check", "verify", "test", "rule", "debug", "chain")
	case strings.HasPrefix(heading, "Tests, rules"):
		return hintHas(lowerHint, "test", "rule", "proof", "performance", "slow")
	case strings.HasPrefix(heading, "The test harness"):
		return hintHas(lowerHint, "test")
	case strings.HasPrefix(heading, "Build, run"):
		return hintHas(lowerHint, "build", "preview", "install",
			"deploy", "monitor", "port", "localhost")
	case strings.HasPrefix(heading, "Language support"):
		return hintHas(lowerHint, "language", "lsp", "diagnostic", "completion",
			"typescript", "angular", "vue", "react", "python", "rust", "golang", "c++", "gdscript")
	case strings.HasPrefix(heading, "History, checkpoints"):
		return hintHas(lowerHint, "git", "history", "checkpoint", "restore",
			"undo", "revert", "commit", "branch")
	case strings.HasPrefix(heading, "Permissions"):
		return hintHas(lowerHint, "permission", "quota", "setting", "allow", "deny")
	case strings.HasPrefix(heading, "Project skills"):
		return hintHas(lowerHint, "skill")
	case strings.HasPrefix(heading, "Proposal format"):
		// Plain-chat turns (no tools) live by this format; tool turns
		// propose through propose_change instead.
		return !toolsEnabled || hintHas(lowerHint, "propose", "proposal", "draft")
	case strings.HasPrefix(heading, "Direct chat and harness"):
		return hintHas(lowerHint, "harness", "opencode", "mcp")
	}
	return true
}

// ruleSectionRelevant decides one RULE.md section. Rule drafting and
// proof turns keep the whole skill (the structured examples are the
// reliability mechanism there); performance-only turns get the
// ladder, performance, and working loop.
func ruleSectionRelevant(heading, lowerHint string) bool {
	if hintHas(lowerHint, "rule", "proof", "law", "invariant", "contract") {
		return true
	}
	switch {
	case strings.HasPrefix(heading, "The honest ladder"),
		strings.HasPrefix(heading, "Performance"),
		strings.HasPrefix(heading, "Common bug"),
		strings.HasPrefix(heading, "Working loop"),
		strings.HasPrefix(heading, "Consistency"):
		return true
	}
	return false
}

// relevantSkillText filters one bundled-group skill (bundled entry or
// written copy) to the sections this turn needs, naming the omitted
// headings in one line so the model knows they exist. TDD.md is
// small and already gated by turn type, so it rides whole.
func relevantSkillText(group, content, hint string, toolsEnabled bool) string {
	if group != "codecelot" && group != "rule" {
		return content
	}
	lowerHint := strings.ToLower(hint)
	preamble, sections := splitSkillSections(content)
	if len(sections) == 0 {
		return content
	}
	kept := strings.Builder{}
	kept.WriteString(preamble)
	omitted := []string{}
	for _, section := range sections {
		relevant := false
		if group == "codecelot" {
			relevant = codecelotSectionRelevant(section.heading, lowerHint, toolsEnabled)
		} else {
			relevant = ruleSectionRelevant(section.heading, lowerHint)
		}
		if relevant {
			kept.WriteString(section.body)
		} else {
			omitted = append(omitted, section.heading)
		}
	}
	if len(omitted) == 0 {
		return content
	}
	kept.WriteString("\n[Sections omitted this turn to save tokens: " +
		strings.Join(omitted, "; ") +
		". The core contract above still applies; mention the topic and the full section loads next turn.]\n")
	return kept.String()
}

// tddRelevant reports whether TDD.md rides this turn: test/spec work
// and building something new. A plain bug fix no longer drags it in
// on the verb alone; the completion gate still forces verification.
var tddHintPattern = regexp.MustCompile(`(?i)\b(test|tests|tdd|spec|specs)\b|new (component|feature|app|page|file)|build (a|an|the)|create (a|an|the)`)

func tddRelevant(hint string) bool {
	return tddHintPattern.MatchString(hint)
}

// coreToolNames is the always-offered direct-loop work set: plan,
// inspect, edit, check, run. Everything else is situational.
var coreToolNames = map[string]bool{
	"set_plan": true, "update_plan": true,
	"list_files": true, "read_file": true, "search_code": true,
	"list_blocks": true, "read_block": true, "block_wires": true,
	"relationships": true,
	"list_tests":    true, "list_native_tests": true, "list_rules": true,
	"run_tests": true, "run_native_tests": true, "check_rules": true,
	"edit_file": true, "write_file": true, "propose_change": true,
	"apply_change": true, "delete_file": true,
	"run_command": true, "stop_command": true, "monitor_health": true,
	"project_status": true,
}

// relevantToolNames picks the direct-loop tool set for one turn.
// Situational groups join on matching request words; an unmatched
// group is never needed to finish the asked work, and the gate only
// relies on core check tools.
func relevantToolNames(hint string) map[string]bool {
	lowerHint := strings.ToLower(hint)
	names := map[string]bool{}
	for name := range coreToolNames {
		names[name] = true
	}
	add := func(group ...string) {
		for _, name := range group {
			names[name] = true
		}
	}
	if hintHas(lowerHint, "git", "commit", "branch", "stage", "unstage") {
		add("git_status", "git_diff", "git_log", "git_stage",
			"git_unstage", "git_commit", "git_branch", "git_init")
	}
	if hintHas(lowerHint, "history", "checkpoint", "restore", "undo", "revert") {
		add("file_history", "list_checkpoints", "restore_checkpoint")
	}
	if hintHas(lowerHint, "rule", "proof", "law", "invariant", "contract") {
		add("proof_obligation", "rule_templates")
	}
	if hintHas(lowerHint, "performance", "slow", "speed", "latency", "network") {
		add("performance_report", "network_performance")
	}
	if hintHas(lowerHint, "error", "bug", "fail", "broken", "crash", "debug",
		"preview", "runtime", "network", "fix") {
		add("network_errors", "runtime_errors", "live_events", "run_chain")
	}
	if hintHas(lowerHint, "install", "dependencies", "terminal", "setup", "npm", "build") {
		add("install_project", "run_terminal_command")
	}
	if hintHas(lowerHint, "skill") {
		add("list_skills", "propose_skill_change")
	}
	return names
}

// --- tool-history compaction -------------------------------------------

// keepFullToolResults is the model's verbatim working set: the
// newest tool results stay whole, older ones stub down.
const keepFullToolResults = 4

// stubToolResult compacts one old tool result, preserving the
// evidence fields. Small results and parse failures under the cap
// pass through untouched.
func stubToolResult(content string) string {
	if len(content) <= 600 {
		return content
	}
	var parsed map[string]any
	if json.Unmarshal([]byte(content), &parsed) != nil {
		return content[:400] + "\n[older tool result trimmed to save tokens; re-run the tool if you need the rest]"
	}
	if parsed["pruned"] == true {
		return content
	}
	// A failed or unchecked check is evidence; keep it whole unless
	// it is huge, and even then summary/status/error survive below.
	status, _ := parsed["status"].(string)
	if (status == "failed" || status == "unchecked") && len(content) <= 4000 {
		return content
	}
	stub := map[string]any{"pruned": true}
	for _, key := range []string{"tool", "summary", "status", "plan",
		"verified", "files", "edited", "error", "truncated"} {
		if value, ok := parsed[key]; ok {
			stub[key] = value
		}
	}
	stub["note"] = "older tool result compacted to save tokens; re-read the file or re-run the check if you need the full output"
	encoded, err := json.Marshal(stub)
	if err != nil || len(encoded) >= len(content) {
		return content
	}
	return string(encoded)
}

// trimToolResult caps a mid-age result (not newest, not old): the
// model saw it whole once; a head preview plus evidence fields is
// enough to decide whether to re-read.
func trimToolResult(content string) string {
	if len(content) <= 3000 {
		return content
	}
	var parsed map[string]any
	if json.Unmarshal([]byte(content), &parsed) != nil {
		return content[:2000] + "\n[mid-age tool result trimmed; re-run the tool for the rest]"
	}
	if parsed["pruned"] == true || parsed["trimmed"] == true {
		return content
	}
	status, _ := parsed["status"].(string)
	if status == "failed" || status == "unchecked" {
		return content
	}
	trimmed := map[string]any{"trimmed": true}
	for _, key := range []string{"tool", "summary", "status", "plan",
		"verified", "files", "edited", "error"} {
		if value, ok := parsed[key]; ok {
			trimmed[key] = value
		}
	}
	trimmed["preview"] = content[:1800]
	trimmed["note"] = "mid-age tool result trimmed to save tokens; re-read the file for exact text before editing it"
	encoded, err := json.Marshal(trimmed)
	if err != nil || len(encoded) >= len(content) {
		return content
	}
	return string(encoded)
}

// stubCallArguments compacts one old tool call's arguments: large
// payload fields (a written file's whole content, an edit's old/new
// text) become a byte-count note. The file is on disk and the tool
// result already proved the write; resending 18k of HTML every round
// is how the rebuild turn hit 242k tokens. Path/name fields and the
// call id stay, and extra_content (Gemini thought_signature) is
// never touched — only function.arguments changes.
func stubCallArguments(arguments string) string {
	if len(arguments) <= 1200 {
		return arguments
	}
	var parsed map[string]any
	if json.Unmarshal([]byte(arguments), &parsed) != nil {
		return arguments
	}
	changed := false
	for _, key := range []string{"content", "newText", "oldText", "newCode", "text"} {
		if value, ok := parsed[key].(string); ok && len(value) > 800 {
			parsed[key] = "[omitted " + strconv.Itoa(len(value)) +
				" chars already written to disk; re-read the file if you need exact text]"
			changed = true
		}
	}
	if !changed {
		return arguments
	}
	encoded, err := json.Marshal(parsed)
	if err != nil || len(encoded) >= len(arguments) {
		return arguments
	}
	return string(encoded)
}


// compactToolMessages stubs old tool results in chat-style history.
// Assistant tool-call arguments stub too (see stubCallArguments);
// thought signatures in extra_content stay verbatim. A read
// superseded by a later read of the same file stubs even inside
// the working set.
func compactToolMessages(messages []map[string]any) []map[string]any {
	toolIndexes := []int{}
	readPathByCall := map[string]string{}
	for index, message := range messages {
		if message["role"] == "tool" {
			toolIndexes = append(toolIndexes, index)
		}
		calls, _ := message["tool_calls"].([]any)
		for _, raw := range calls {
			call, _ := raw.(map[string]any)
			function, _ := call["function"].(map[string]any)
			if function["name"] != "read_file" && function["name"] != "read_block" {
				continue
			}
			id, _ := call["id"].(string)
			arguments, _ := function["arguments"].(string)
			var args map[string]any
			if json.Unmarshal([]byte(arguments), &args) == nil {
				path, _ := args["path"].(string)
				if path == "" {
					path, _ = args["file"].(string)
				}
				if id != "" && path != "" {
					readPathByCall[id] = path
				}
			}
		}
	}
	// Stub large arguments on all but the newest two assistant
	// tool-call messages, even in a short history: one write_file
	// of an 18k page otherwise replays on every later round.
	callIndexes := []int{}
	for index, message := range messages {
		if calls, _ := message["tool_calls"].([]any); len(calls) > 0 {
			callIndexes = append(callIndexes, index)
		}
	}
	for rank, index := range callIndexes {
		if len(callIndexes)-1-rank < 2 {
			continue
		}
		calls, _ := messages[index]["tool_calls"].([]any)
		for _, raw := range calls {
			call, _ := raw.(map[string]any)
			function, _ := call["function"].(map[string]any)
			if function == nil {
				continue
			}
			if arguments, _ := function["arguments"].(string); arguments != "" {
				function["arguments"] = stubCallArguments(arguments)
			}
		}
	}
	if len(toolIndexes) <= keepFullToolResults {
		return messages
	}
	// Latest read result per path stays; earlier reads of it stub.
	latestReadAt := map[string]int{}
	for _, index := range toolIndexes {
		id, _ := messages[index]["tool_call_id"].(string)
		if path, ok := readPathByCall[id]; ok {
			latestReadAt[path] = index
		}
	}
	for rank, index := range toolIndexes {
		content, _ := messages[index]["content"].(string)
		if content == "" {
			continue
		}
		id, _ := messages[index]["tool_call_id"].(string)
		superseded := false
		if path, ok := readPathByCall[id]; ok && latestReadAt[path] != index {
			superseded = true
		}
		age := len(toolIndexes) - 1 - rank // 0 = newest
		switch {
		case superseded || age >= keepFullToolResults:
			messages[index]["content"] = stubToolResult(content)
		case age >= 2:
			messages[index]["content"] = trimToolResult(content)
		}
	}
	return messages
}

// compactResponsesInput is the Responses-style twin: reasoning
// items replay verbatim, old function_call arguments and
// function_call_output stub.
func compactResponsesInput(items []any) []any {
	callIndexes := []int{}
	for index, raw := range items {
		if item, _ := raw.(map[string]any); item["type"] == "function_call" {
			callIndexes = append(callIndexes, index)
		}
	}
	for rank, index := range callIndexes {
		if len(callIndexes)-1-rank < 2 {
			continue
		}
		item, _ := items[index].(map[string]any)
		if arguments, _ := item["arguments"].(string); arguments != "" {
			item["arguments"] = stubCallArguments(arguments)
		}
	}
	outputIndexes := []int{}
	for index, raw := range items {
		item, _ := raw.(map[string]any)
		if item["type"] == "function_call_output" {
			outputIndexes = append(outputIndexes, index)
		}
	}
	if len(outputIndexes) <= keepFullToolResults {
		return items
	}
	for rank, index := range outputIndexes {
		item, _ := items[index].(map[string]any)
		output, _ := item["output"].(string)
		if output == "" {
			continue
		}
		age := len(outputIndexes) - 1 - rank
		switch {
		case age >= keepFullToolResults:
			item["output"] = stubToolResult(output)
		case age >= 2:
			item["output"] = trimToolResult(output)
		}
	}
	return items
}

// trimHistoryMessage caps one replayed history message, keeping head
// and tail: assistant evidence/incomplete lines live at the tail.
func trimHistoryMessage(content string, limit int) string {
	if len(content) <= limit {
		return content
	}
	head := limit * 2 / 3
	tail := limit - head
	return content[:head] + "\n[trimmed]\n" + content[len(content)-tail:]
}

// systemPromptFor assembles the contract subset for one turn: core
// plus proposal rules always, test-placement only on test turns,
// the structured-rule object only on rule turns.
func systemPromptFor(hint string) string {
	lowerHint := strings.ToLower(hint)
	prompt := agentSystemPromptCore
	if hintHas(lowerHint, "test") {
		prompt += testPlacementPrompt + "\n"
	}
	prompt += proposalRulesPrompt
	if hintHas(lowerHint, "rule", "proof", "law", "invariant") {
		prompt += " " + ruleObjectPrompt
	}
	return prompt
}
