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
//   - Tool definitions send a small core work set always, situational
//     groups only on matching requests, and everything else through
//     lazy discovery: find_tools(query) enables matching tools for the
//     next round, and a known tool called while unoffered auto-enables
//     and still runs (permission table unchanged). The harness MCP
//     surface keeps every tool.
//   - Old tool results compact to a stub keeping tool, summary,
//     status, plan, verified, files, and error — the evidence the
//     gate reads is server-side anyway — while the newest results
//     stay verbatim as the model's working set. A stubbed read can
//     always be re-read with read_file.
//
// The prefix (system, skills, tools, context, history) is built once
// per turn in a fixed order, so providers with implicit prompt
// caching (Gemini, OpenAI, DeepSeek) can cache it across rounds;
// promptcache.go adds explicit markers where a provider supports
// them (OpenAI prompt_cache_key, Anthropic cache_control).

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
	case strings.HasPrefix(heading, "Answer style"),
		strings.HasPrefix(heading, "Finishing"),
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

func codecelotCoreSection(heading string) bool {
	return strings.HasPrefix(heading, "Answer style") ||
		strings.HasPrefix(heading, "Finishing") ||
		strings.HasPrefix(heading, "Inspect first") ||
		strings.HasPrefix(heading, "Change code") ||
		strings.HasPrefix(heading, "The boundary")
}

// relevantSkillText filters one bundled-group skill (bundled entry or
// written copy) to the sections this turn needs, naming the omitted
// headings in one line so the model knows they exist. TDD.md is
// small and already gated by turn type, so it rides whole.
// distilledCodecelotCore replaces the bundled skill's preamble and
// core sections on tool turns: the same contract in ~1/4 the bytes.
// Situational sections still ride whole when relevant. A written
// copy never gets distilled — user edits are never silently dropped.
const distilledCodecelotCore = "# Working in Codecelot\n" +
	"Text file is truth; the graph is the same code as boxes (function, data, class, component, import) with call/import wires. Only claim a feature when its tool is offered this turn; find_tools(query) discovers and enables more tools (graph, git, history, proof, performance, debug, skills, install). Secret files are always refused; never work around a refusal. Paths are project-relative, never absolute or ..; do not hand-edit .codecelot/project.json unless asked.\n\n" +
	"Answer style: state what is true directly. Save contrast phrasing ('X, not Y', 'everything is in A, not B') for correcting an assumption the user actually made or choosing between options they raised; when they made no assumption, leave the unmentioned alternative out. Inline code for short names and values; a fenced block for a multi-line snippet or a full rule.\n\n" +
	"## Finishing a task (enforced)\n" +
	"Steps in order, once each: set_plan, read, decide, act, verify, one final answer. update_plan done with evidence as each part finishes. After the last edit run a check proving the whole request (tests, rules, or the running app end to end); only a failing check sends you back, and only to fix what it names. Never re-read, re-decide, or re-check a finished step unless a file changed since. Blocked = name the exact blocker.\n\n" +
	"## Inspect first: read tools\n" +
	"list_files, read_file, search_code before asking the user to paste context. Read each file once whole when it fits (numbered lines, hash, complete flag); latest reads stay in context, so trust them and do not re-read or print files via run_command (cat/node -e slices are refused — use read_file/search_code). list_native_tests names the real test runner and placement; never guess one.\n\n" +
	"## Change code: proposals and writes\n" +
	"edit_file/write_file apply with a checkpoint first; propose_change when the user should decide. edit_file oldText must occur the expected number of times; use contextBefore/contextAfter anchors to pin a repeat, and fix from the nearest-snippet error instead of blind retries.\n\n" +
	"## The boundary\n" +
	"Work only inside the project folder. The agent container sees only the workspace; host install/update is ./install.sh and ./update.sh, never from inside.\n"

func relevantSkillText(group, content, hint string, toolsEnabled bool) string {
	return relevantSkillTextBundled(group, content, hint, toolsEnabled, false)
}

func relevantSkillTextBundled(group, content, hint string, toolsEnabled, bundled bool) string {
	if group == "tdd" && bundled {
		// The worked example is the first thing a weak model copies
		// and the least load-bearing; contract sections ride whole.
		_, sections := splitSkillSections(content)
		kept := strings.Builder{}
		preamble, _ := splitSkillSections(content)
		kept.WriteString(preamble)
		for _, section := range sections {
			if !strings.HasPrefix(section.heading, "Example") {
				kept.WriteString(section.body)
			}
		}
		return kept.String()
	}
	if group != "codecelot" && group != "rule" {
		return content
	}
	lowerHint := strings.ToLower(hint)
	preamble, sections := splitSkillSections(content)
	if len(sections) == 0 {
		return content
	}
	distilled := bundled && group == "codecelot" && toolsEnabled
	kept := strings.Builder{}
	if distilled {
		kept.WriteString(distilledCodecelotCore)
	} else {
		kept.WriteString(preamble)
	}
	omitted := []string{}
	for _, section := range sections {
		if distilled && codecelotCoreSection(section.heading) {
			continue // already in the distilled core above
		}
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
	if len(omitted) == 0 && !distilled {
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

// teacherRelevant reports whether TEACHER.md rides this turn: only
// teacher mode on (the chat handler adds the marker to the hint).
// Asking to learn in a message no longer loads it while the switch
// is off, so off costs no tokens and adds no context.
var teacherHintPattern = regexp.MustCompile(`(?i)teacher mode`)

func teacherRelevant(hint string) bool {
	return teacherHintPattern.MatchString(hint)
}

// coreToolNames is the always-offered direct-loop work set: plan,
// inspect, edit, check, run, discover. Graph/rule/proposal tools
// moved out: hint groups below re-add them when the request touches
// them, and find_tools enables anything else on demand. Measured:
// todo-fix tool JSON 9738 -> ~5.5k chars with hint groups, ~4.3k core.
var coreToolNames = map[string]bool{
	"set_plan": true, "update_plan": true, "find_tools": true,
	"list_files": true, "read_file": true, "search_code": true,
	"list_native_tests": true,
	"edit_file":         true, "write_file": true,
	"run_tests": true, "run_native_tests": true,
	"run_command": true, "stop_command": true, "verify_app": true,
	"project_status": true,
}

// toolGroups is the lazy-discovery catalogue find_tools searches.
// Every agent tool belongs to exactly one group (a test asserts it),
// so nothing becomes unreachable when it leaves the core set.
var toolGroups = map[string][]string{
	"graph":       {"list_blocks", "read_block", "block_wires", "relationships"},
	"tests":       {"list_tests", "list_native_tests", "run_tests", "run_native_tests", "verify_app"},
	"rules":       {"list_rules", "check_rules", "proof_obligation", "rule_templates"},
	"edit":        {"edit_file", "write_file", "propose_change", "apply_change", "delete_file"},
	"git":         {"git_status", "git_diff", "git_log", "git_stage", "git_unstage", "git_commit", "git_branch", "git_init"},
	"history":     {"file_history", "list_checkpoints", "restore_checkpoint"},
	"performance": {"performance_report", "network_performance"},
	"debug":       {"network_errors", "runtime_errors", "live_events", "run_chain"},
	"install":     {"install_project", "run_terminal_command"},
	"skills":      {"list_skills", "propose_skill_change"},
	"run":         {"run_command", "stop_command", "monitor_health", "verify_app", "project_status"},
	"plan":        {"set_plan", "update_plan"},
	"inspect":     {"list_files", "read_file", "search_code"},
}

// findTools matches a discovery query against group names, tool
// names, and descriptions. Returns tool names to enable (capped);
// an empty query returns the group catalogue names only via summary
// at the call site. Matching is substring over word pieces so
// "runtime errors" and "git commit" both land.
func findTools(query string) []string {
	lower := strings.ToLower(strings.TrimSpace(query))
	if lower == "" {
		return nil
	}
	matched := map[string]bool{}
	for group, names := range toolGroups {
		if strings.Contains(lower, group) {
			for _, name := range names {
				matched[name] = true
			}
		}
	}
	for _, def := range agentToolDefinitions() {
		haystack := strings.ToLower(def.Name + " " + def.Description)
		for _, piece := range strings.FieldsFunc(lower, func(r rune) bool {
			return r == ' ' || r == '_' || r == '-' || r == ','
		}) {
			if len(piece) >= 3 && strings.Contains(haystack, piece) {
				matched[def.Name] = true
			}
		}
		if strings.Contains(lower, def.Name) {
			matched[def.Name] = true
		}
	}
	out := []string{}
	// Definition order, not map order: stable prefix for caching.
	for _, def := range agentToolDefinitions() {
		if matched[def.Name] && len(out) < 12 {
			out = append(out, def.Name)
		}
	}
	return out
}

// knownToolName reports whether name is a real agent tool (offered
// or not). The loop auto-enables a known unoffered tool instead of
// failing the call: lazy discovery must never cost reliability.
func knownToolName(name string) bool {
	if name == "find_tools" {
		return true
	}
	for _, def := range agentToolDefinitions() {
		if def.Name == name {
			return true
		}
	}
	return false
}

// relevantToolNames picks the direct-loop tool set for one turn.
// Situational groups join on matching request words; anything else
// is one find_tools call away, and the gate only relies on core
// check tools (run_tests/run_native_tests always ride; check_rules
// joins on rule turns and at a gate bounce).
func relevantToolNames(hint string) map[string]bool {
	lowerHint := strings.ToLower(hint)
	names := map[string]bool{}
	for name := range coreToolNames {
		names[name] = true
	}
	add := func(group string) {
		for _, name := range toolGroups[group] {
			names[name] = true
		}
	}
	if hintHas(lowerHint, "block", "graph", "node", "component", "wire", "import", "export", "call", "function", "class") {
		add("graph")
	}
	if hintHas(lowerHint, "test") {
		add("tests")
	}
	if hintHas(lowerHint, "rule", "proof", "law", "invariant", "contract") {
		add("rules")
	}
	if hintHas(lowerHint, "propose", "proposal", "draft", "delete", "remove file") {
		add("edit")
	}
	if hintHas(lowerHint, "git", "commit", "branch", "stage", "unstage") {
		add("git")
	}
	if hintHas(lowerHint, "history", "checkpoint", "restore", "undo", "revert") {
		add("history")
	}
	if hintHas(lowerHint, "performance", "slow", "speed", "latency", "network") {
		add("performance")
	}
	if hintHas(lowerHint, "error", "bug", "fail", "broken", "crash", "debug",
		"preview", "runtime", "network") {
		add("debug")
	}
	if hintHas(lowerHint, "install", "dependencies", "terminal", "setup", "npm", "build") {
		add("install")
	}
	if hintHas(lowerHint, "skill") {
		add("skills")
	}
	return names
}

// --- tool-history compaction -------------------------------------------

// keepFullToolResults is the model's verbatim working set: the
// newest tool results stay whole, older ones stub down.
const keepFullToolResults = 8

// readIdentity copies path/range/hash/totalLines from data into a
// stub/trim so the model can prove what it already read.
func readIdentity(dst, parsed map[string]any) {
	data, _ := parsed["data"].(map[string]any)
	for _, key := range []string{"path", "startLine", "endLine", "totalLines", "hash", "complete"} {
		if value, ok := data[key]; ok {
			dst[key] = value
		}
	}
}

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
	readIdentity(stub, parsed)
	stub["note"] = "older tool result compacted to save tokens; this summary is proof the tool ran; do not re-read an unchanged file"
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
	readIdentity(trimmed, parsed)
	trimmed["preview"] = content[:1800]
	trimmed["note"] = "mid-age tool result trimmed to save tokens; do not re-read unchanged ranges; use search_code/read_block for a new slice"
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

// readRange is one read_file/read_block call's coverage.
type readRange struct {
	path       string
	start, end int // end 0 = to EOF
}

func (r readRange) covers(other readRange) bool {
	if r.path != other.path || r.start > other.start {
		return false
	}
	return r.end == 0 || (other.end != 0 && r.end >= other.end)
}

func parseReadRange(name, arguments string) (readRange, bool) {
	if name != "read_file" && name != "read_block" {
		return readRange{}, false
	}
	var args map[string]any
	if json.Unmarshal([]byte(arguments), &args) != nil {
		return readRange{}, false
	}
	path, _ := args["path"].(string)
	if path == "" {
		path, _ = args["file"].(string)
	}
	if path == "" {
		if name == "read_block" {
			path, _ = args["name"].(string)
		}
	}
	if path == "" {
		return readRange{}, false
	}
	num := func(key string, fallback int) int {
		if value, ok := args[key].(float64); ok && value > 0 {
			return int(value)
		}
		return fallback
	}
	return readRange{path: path, start: num("startLine", 1), end: num("endLine", 0)}, true
}

// protectedReads: newest read results not covered by a later read,
// capped so working set stays bounded. These never trim/stub —
// trimming the latest read after 2 calls caused re-read distrust.
func protectedReads(order []int, ranges map[int]readRange) map[int]bool {
	protected := map[int]bool{}
	for i := len(order) - 1; i >= 0 && len(protected) < keepFullToolResults; i-- {
		index := order[i]
		r, ok := ranges[index]
		if !ok {
			continue
		}
		covered := false
		for _, later := range order[i+1:] {
			if lr, ok := ranges[later]; ok && lr.covers(r) {
				covered = true
				break
			}
		}
		if !covered {
			protected[index] = true
		}
	}
	return protected
}

func compactToolMessages(messages []map[string]any) []map[string]any {
	toolIndexes := []int{}
	readByCall := map[string]readRange{}
	for index, message := range messages {
		if message["role"] == "tool" {
			toolIndexes = append(toolIndexes, index)
		}
		calls, _ := message["tool_calls"].([]any)
		for _, raw := range calls {
			call, _ := raw.(map[string]any)
			function, _ := call["function"].(map[string]any)
			id, _ := call["id"].(string)
			arguments, _ := function["arguments"].(string)
			name, _ := function["name"].(string)
			if r, ok := parseReadRange(name, arguments); ok && id != "" {
				readByCall[id] = r
			}
		}
	}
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
	ranges := map[int]readRange{}
	for _, index := range toolIndexes {
		id, _ := messages[index]["tool_call_id"].(string)
		if r, ok := readByCall[id]; ok {
			ranges[index] = r
		}
	}
	protected := protectedReads(toolIndexes, ranges)
	for rank, index := range toolIndexes {
		if protected[index] {
			continue
		}
		content, _ := messages[index]["content"].(string)
		if content == "" {
			continue
		}
		_, isRead := ranges[index]
		age := len(toolIndexes) - 1 - rank
		switch {
		case isRead:
			messages[index]["content"] = stubToolResult(content)
		case age >= keepFullToolResults:
			messages[index]["content"] = stubToolResult(content)
		case age >= 2:
			messages[index]["content"] = trimToolResult(content)
		}
	}
	return messages
}

func compactResponsesInput(items []any) []any {
	callIndexes := []int{}
	readByCall := map[string]readRange{}
	for index, raw := range items {
		item, _ := raw.(map[string]any)
		if item["type"] == "function_call" {
			callIndexes = append(callIndexes, index)
			id, _ := item["call_id"].(string)
			name, _ := item["name"].(string)
			arguments, _ := item["arguments"].(string)
			if r, ok := parseReadRange(name, arguments); ok && id != "" {
				readByCall[id] = r
			}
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
	ranges := map[int]readRange{}
	for _, index := range outputIndexes {
		item, _ := items[index].(map[string]any)
		id, _ := item["call_id"].(string)
		if r, ok := readByCall[id]; ok {
			ranges[index] = r
		}
	}
	protected := protectedReads(outputIndexes, ranges)
	for rank, index := range outputIndexes {
		if protected[index] {
			continue
		}
		item, _ := items[index].(map[string]any)
		output, _ := item["output"].(string)
		if output == "" {
			continue
		}
		_, isRead := ranges[index]
		age := len(outputIndexes) - 1 - rank
		switch {
		case isRead:
			item["output"] = stubToolResult(output)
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
	return systemPromptForMode(hint, false)
}

// systemPromptForMode: tool turns drop the plain-chat proposal JSON
// contract (propose_change carries its own schema) — it was ~750
// chars resent every round for a shape tool turns never emit.
func systemPromptForMode(hint string, toolsEnabled bool) string {
	lowerHint := strings.ToLower(hint)
	prompt := agentSystemPromptCore
	if toolsEnabled {
		prompt = agentSystemPromptTools
	}
	if hintHas(lowerHint, "test") {
		prompt += testPlacementPrompt + "\n"
	}
	if !toolsEnabled {
		prompt += proposalRulesPrompt
	}
	if hintHas(lowerHint, "rule", "proof", "law", "invariant") {
		prompt += " " + ruleObjectPrompt
	}
	return prompt
}
