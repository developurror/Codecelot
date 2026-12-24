package main

// Read agent tools: one implementation behind the MCP server the
// harness spawns and the direct API function-calling loop. Every tool is
// class "read" in the permission table (allow by default), confined to
// one project folder, and refuses secret-shaped files. Write/run tools
// live in agenttools.go behind the same boundary.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// readToolDef is one tool definition shared by MCP tools/list and the
// direct-route function definitions.
type readToolDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	Annotations map[string]any `json:"annotations"`
	Permission  string         `json:"permission"` // permission class id
}

type blockRef struct {
	File string `json:"file"`
	Name string `json:"name"`
}

// readToolResult is what both routes hand back. Blocks/Files name what
// the tool touched so the UI can light the graph like a user click.
type readToolResult struct {
	Tool       string     `json:"tool"`
	Summary    string     `json:"summary"`
	Data       any        `json:"data"`
	Blocks     []blockRef `json:"blocks,omitempty"`
	Files      []string   `json:"files,omitempty"`
	Truncated  bool       `json:"truncated,omitempty"`
	Edited     bool       `json:"edited,omitempty"`
	Checkpoint any        `json:"checkpoint,omitempty"`
	Diff       string     `json:"diff,omitempty"`
	Proposal   *proposal  `json:"proposal,omitempty"`
	EventID    int64      `json:"eventId,omitempty"`
	// Plan/Verified ride write and check results: what remains, and
	// whether a passing check ran after the last edit.
	Status   string `json:"status,omitempty"` // passed, failed, or unchecked for check tools
	Plan     string `json:"plan,omitempty"`
	Verified *bool  `json:"verified,omitempty"`
}

func toolSchema(properties map[string]any, required ...string) map[string]any {
	schema := map[string]any{
		"type":                 "object",
		"properties":           properties,
		"additionalProperties": false,
	}
	if len(required) > 0 {
		schema["required"] = required
	}
	return schema
}

func stringArg(description string) map[string]any {
	return map[string]any{"type": "string", "description": description}
}

func intArg(description string) map[string]any {
	return map[string]any{"type": "integer", "description": description}
}

// readToolDefinitions is the whole read surface. Descriptions say what
// the user sees in the UI, so the agent reasons over the same evidence.
func readToolDefinitions() []readToolDef {
	annotations := map[string]any{
		"readOnlyHint": true, "destructiveHint": false,
		"idempotentHint": true, "openWorldHint": false,
	}
	defs := []readToolDef{
		{Name: "list_files", Description: "List project files and folders (Project tree). Optional folder path and limit.",
			InputSchema: toolSchema(map[string]any{"path": stringArg("Project-relative folder, empty for root"), "limit": intArg("Max entries, default 200")})},
		{Name: "read_file", Description: "Read one project file once, whole when it fits: numbered lines, hash, totalLines, complete flag. Optional line range for large files. Latest reads stay in context — trust them, do not re-read unchanged ranges or print files via terminal. Secret files (.env, keys) are refused.",
			InputSchema: toolSchema(map[string]any{"path": stringArg("Project-relative file path"), "startLine": intArg("First line, 1-based"), "endLine": intArg("Last line, inclusive")}, "path")},
		{Name: "search_code", Description: "Search project code for literal text; returns file, line, and the matching line.",
			InputSchema: toolSchema(map[string]any{"query": stringArg("Literal text to find"), "path": stringArg("Optional folder to search under"), "limit": intArg("Max matches, default 50")}, "query")},
		{Name: "list_blocks", Description: "List graph blocks (functions, data, classes, imports, components) in one file, or the whole project.",
			InputSchema: toolSchema(map[string]any{"file": stringArg("Optional project-relative file"), "limit": intArg("Max blocks, default 200")})},
		{Name: "read_block", Description: "Read one graph block: its code, inputs, outputs, calls, description, tests, and rules.",
			InputSchema: toolSchema(map[string]any{"name": stringArg("Block name"), "file": stringArg("Optional file to disambiguate")}, "name")},
		{Name: "block_wires", Description: "Wires between blocks: who a block calls and who calls it. Without a name, all wires in scope.",
			InputSchema: toolSchema(map[string]any{"name": stringArg("Optional block name"), "file": stringArg("Optional file scope")})},
		{Name: "relationships", Description: "File relationships: imports between project files and the blocks each file exports.",
			InputSchema: toolSchema(map[string]any{"file": stringArg("Optional file scope")})},
		{Name: "list_tests", Description: "Unit tests in the project (spec cards and test() calls), optionally for one file or block. Also returns nativeSuites: the project's own test runner detected from package.json/project files (Vitest, Jest, pytest, go test, cargo test) with exact commands, and chosenSuite: the suite the user picked in the Unit tests panel. Use that suite and command; never guess a runner. testPlacement names where tests belong.",
			InputSchema: toolSchema(map[string]any{"file": stringArg("Optional source or test file"), "block": stringArg("Optional block name")})},
		{Name: "list_native_tests", Description: "The project's native test suite: runners detected from package.json/project files (Vitest, Jest, pytest, go test, cargo test) with dir, exact command, and evidence, plus chosenSuite, the suite the user chose in the Unit tests panel (or the detected default). Run it with run_native_tests; never guess a runner or invent a command. testPlacement names where tests belong.",
			InputSchema: toolSchema(map[string]any{})},
		{Name: "list_rules", Description: "Rules blocks must obey, with honest check labels, contract clauses (pre/post/invariant/domain/model), template id, saved counterexamples replayed first, and validationIssues for poorly defined rules (empty domain, identifiers outside the domain, model mismatch) with plain fixes. Project rules plus per-block rules.",
			InputSchema: toolSchema(map[string]any{"file": stringArg("Optional file scope"), "block": stringArg("Optional block name")})},
		{Name: "rule_templates", Description: "List one-click contract rule templates (range, conservation, idempotence, sorted, no-duplicates, never-deletes, sequence-state, string-boundary). With template and optional input name, returns one editable rule object for that block input; templates are starting points, not claims, and adding/saving a rule stays a user/editor action.",
			InputSchema: toolSchema(map[string]any{"template": stringArg("Optional template id"), "input": stringArg("Optional block input name the rule should name")})},
		{Name: "network_errors", Description: "Failed requests from the running app preview (Debugger Network errors): method, path, status, timing. No bodies or headers.",
			InputSchema: toolSchema(map[string]any{"limit": intArg("Max errors, default 20")})},
		{Name: "runtime_errors", Description: "Browser runtime errors from the running app preview: message, source file and line, stack excerpt.",
			InputSchema: toolSchema(map[string]any{"limit": intArg("Max errors, default 20")})},
		{Name: "live_events", Description: "Recent live events from the running app: requests and runtime errors, newest last.",
			InputSchema: toolSchema(map[string]any{"limit": intArg("Max events, default 30")})},
		{Name: "performance_report", Description: "Performance evidence from saved graph/chain/test runs: per-block calls, self-time average/total/last/p95/max, share and heat, baseline regression, budget breaches, errors, and heap delta when the browser measured it (null when not measurable).",
			InputSchema: toolSchema(map[string]any{})},
		{Name: "network_performance", Description: "Network response times per route from live capture: average, p95, max, calls, errors.",
			InputSchema: toolSchema(map[string]any{})},
	}
	for index := range defs {
		defs[index].Annotations = annotations
		defs[index].Permission = "read"
	}
	return defs
}

func isReadTool(name string) bool {
	for _, def := range readToolDefinitions() {
		if def.Name == name {
			return true
		}
	}
	return false
}

// --- argument helpers -------------------------------------------------------

func argString(args map[string]any, key string) string {
	if value, ok := args[key].(string); ok {
		return strings.TrimSpace(value)
	}
	return ""
}

func argInt(args map[string]any, key string, fallback, min, max int) int {
	value := fallback
	switch raw := args[key].(type) {
	case float64:
		value = int(raw)
	case json.Number:
		if parsed, err := raw.Int64(); err == nil {
			value = int(parsed)
		}
	}
	if value < min {
		return min
	}
	if value > max {
		return max
	}
	return value
}

// secretFileName reports files no read tool may open: env files, keys,
// credential stores. The refusal is shown to the agent, never silent.
func secretFileName(path string) bool {
	base := strings.ToLower(filepath.Base(path))
	if base == ".env" || base == ".envrc" || strings.HasPrefix(base, ".env.") ||
		strings.HasSuffix(base, ".env") {
		return true
	}
	for _, suffix := range []string{".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".ppk", ".kdbx"} {
		if strings.HasSuffix(base, suffix) {
			return true
		}
	}
	for _, prefix := range []string{"id_rsa", "id_ed25519", "id_ecdsa", "id_dsa", "credentials", "service-account"} {
		if strings.HasPrefix(base, prefix) {
			return true
		}
	}
	switch base {
	case ".npmrc", ".netrc", ".pgpass", ".git-credentials",
		"secrets.json", "secret.json", "token.json", "auth.json":
		return true
	}
	return false
}

// secretToolFile is secretFileName plus the symlink target: a link with
// an innocent name pointing at .env is still a secret file. Resolving
// also confines the path to the project; unresolvable means not secret
// here (the caller's own resolve reports that error).
func secretToolFile(projectRoot, relative string) bool {
	if secretFileName(relative) {
		return true
	}
	resolved, err := resolveProjectPath(projectRoot, relative)
	return err == nil && secretFileName(resolved)
}

var skippedToolDirs = generatedDirs

var sourceExtensions = map[string]bool{
	".js": true, ".jsx": true, ".ts": true, ".tsx": true, ".mjs": true,
	".cjs": true, ".vue": true, ".svelte": true,
}

func isSourcePath(path string) bool {
	return sourceExtensions[strings.ToLower(filepath.Ext(path))] &&
		!strings.HasSuffix(strings.ToLower(path), ".min.js")
}

// toolProjectFiles walks the project once, skipping dependency/build
// folders. Returns project-relative slash paths, sorted.
func toolProjectFiles(projectRoot string) []string {
	files := []string{}
	ignore := loadGitignore(projectRoot)
	_ = filepath.WalkDir(projectRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		relative, relErr := filepath.Rel(projectRoot, path)
		if relErr == nil && path != projectRoot && ignore.ignored(filepath.ToSlash(relative), entry.IsDir()) {
			if entry.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if entry.IsDir() {
			if path != projectRoot && skippedToolDirs[entry.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if relErr == nil {
			files = append(files, filepath.ToSlash(relative))
		}
		if len(files) >= maxListedEntries {
			return fs.SkipAll
		}
		return nil
	})
	sort.Strings(files)
	return files
}

func readToolFile(projectRoot, relative string) (string, error) {
	if secretToolFile(projectRoot, relative) {
		return "", fmt.Errorf("refused: %s looks like a secret file; read tools never open those", relative)
	}
	absolute, err := resolveProjectPath(projectRoot, relative)
	if err != nil {
		return "", err
	}
	content, err := readLimitedFile(absolute)
	if err != nil {
		return "", err
	}
	return string(content), nil
}

// --- block parsing (Go mirror of the graph parser's shape) ------------------
// Heuristic like src/blocks.ts: top-level declarations become blocks.
// The UI parser stays the richer one; tools only need names, ranges,
// inputs, and call edges, and say so.

type toolBlock struct {
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	File      string   `json:"file"`
	StartLine int      `json:"startLine"`
	EndLine   int      `json:"endLine"`
	Inputs    []string `json:"inputs,omitempty"`
	Outputs   []string `json:"outputs,omitempty"`
	Exported  bool     `json:"exported,omitempty"`
	Members   []string `json:"members,omitempty"`
	Source    string   `json:"source,omitempty"`
	Calls     []string `json:"calls,omitempty"`
	Code      string   `json:"code,omitempty"`
}

var (
	toolImportPattern   = regexp.MustCompile(`^import\s+(?:type\s+)?(?:(.+?)\s+from\s+)?["']([^"']+)["']`)
	toolFunctionPattern = regexp.MustCompile(`^(export\s+)?(?:default\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)`)
	toolClassPattern    = regexp.MustCompile(`^(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)`)
	toolVariablePattern = regexp.MustCompile(`^(export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(.*)$`)
	toolTypePattern     = regexp.MustCompile(`^(export\s+)?(interface|type|enum)\s+([A-Za-z_$][\w$]*)`)
	toolCallPattern     = regexp.MustCompile(`\b([A-Za-z_$][\w$]*)\s*\(`)
	toolScriptPattern   = regexp.MustCompile(`(?s)<script[^>]*>(.*?)</script>`)
)

var callKeywords = map[string]bool{
	"if": true, "for": true, "while": true, "switch": true, "catch": true,
	"return": true, "function": true, "typeof": true, "new": true,
}

// stripLineNoise blanks strings and line comments for brace counting.
func stripLineNoise(line string) string {
	var out strings.Builder
	for index := 0; index < len(line); index++ {
		character := line[index]
		if character == '/' && index+1 < len(line) && line[index+1] == '/' {
			break
		}
		if character == '"' || character == '\'' || character == '`' {
			index++
			for index < len(line) && line[index] != character {
				if line[index] == '\\' {
					index++
				}
				index++
			}
			out.WriteString(`""`)
			continue
		}
		out.WriteByte(character)
	}
	return out.String()
}

func parameterNamesTool(text string) []string {
	names := []string{}
	depth := 0
	current := ""
	flush := func() {
		name := strings.TrimSpace(current)
		name = strings.TrimPrefix(name, "...")
		if cut := strings.IndexAny(name, "=:"); cut >= 0 {
			name = strings.TrimSpace(name[:cut])
		}
		if name != "" {
			names = append(names, name)
		}
		current = ""
	}
	for _, character := range text {
		if strings.ContainsRune("([{<", character) {
			depth++
		}
		if strings.ContainsRune(")]}>", character) {
			depth--
		}
		if character == ',' && depth == 0 {
			flush()
			continue
		}
		current += string(character)
	}
	flush()
	return names
}

// parseToolBlocks extracts top-level blocks from one source file. Vue and
// Svelte files parse their <script> sections with whole-file line numbers
// and gain a component block named after the file.
func parseToolBlocks(file, text string) []toolBlock {
	blocks := []toolBlock{}
	sections := []struct {
		text       string
		lineOffset int
	}{{text, 0}}
	if strings.HasSuffix(file, ".vue") || strings.HasSuffix(file, ".svelte") {
		base := strings.TrimSuffix(filepath.Base(file), filepath.Ext(file))
		blocks = append(blocks, toolBlock{
			Name: base, Kind: "component", File: file,
			StartLine: 1, EndLine: strings.Count(text, "\n") + 1, Exported: true,
		})
		sections = sections[:0]
		for _, match := range toolScriptPattern.FindAllStringSubmatchIndex(text, -1) {
			sections = append(sections, struct {
				text       string
				lineOffset int
			}{text[match[2]:match[3]], strings.Count(text[:match[2]], "\n")})
		}
	}
	for _, section := range sections {
		blocks = append(blocks, parseToolSection(file, section.text, section.lineOffset)...)
	}
	// Call edges: names this block calls that are blocks somewhere in file.
	names := map[string]bool{}
	for _, block := range blocks {
		names[block.Name] = true
	}
	for index := range blocks {
		calls := []string{}
		seen := map[string]bool{}
		for _, match := range toolCallPattern.FindAllStringSubmatch(blocks[index].Code, -1) {
			name := match[1]
			if callKeywords[name] || name == blocks[index].Name || seen[name] {
				continue
			}
			seen[name] = true
			calls = append(calls, name)
		}
		sort.Strings(calls)
		blocks[index].Calls = calls
	}
	return blocks
}

func parseToolSection(file, text string, lineOffset int) []toolBlock {
	lines := strings.Split(text, "\n")
	depths := make([]int, len(lines))
	depth := 0
	for index, line := range lines {
		depths[index] = depth
		for _, character := range stripLineNoise(line) {
			if character == '{' {
				depth++
			}
			if character == '}' && depth > 0 {
				depth--
			}
		}
	}
	endOf := func(start int) int {
		sawBrace := false
		for index := start; index < len(lines); index++ {
			stripped := stripLineNoise(lines[index])
			if strings.Contains(stripped, "{") {
				sawBrace = true
			}
			depthAfter := 0
			if index+1 < len(lines) {
				depthAfter = depths[index+1]
			}
			if sawBrace && depthAfter == 0 {
				return index
			}
			if !sawBrace && strings.Contains(stripped, ";") {
				return index
			}
			if !sawBrace && index > start && strings.TrimSpace(lines[index]) == "" {
				return index - 1
			}
		}
		return len(lines) - 1
	}
	blocks := []toolBlock{}
	for index := 0; index < len(lines); index++ {
		if depths[index] != 0 {
			continue
		}
		trimmed := strings.TrimSpace(lines[index])
		var block *toolBlock
		if match := toolImportPattern.FindStringSubmatch(trimmed); match != nil {
			members := []string{}
			if named := regexp.MustCompile(`\{([^}]*)\}`).FindStringSubmatch(match[1]); named != nil {
				for _, part := range strings.Split(named[1], ",") {
					local := strings.TrimSpace(part)
					if asParts := strings.Split(local, " as "); len(asParts) > 1 {
						local = strings.TrimSpace(asParts[len(asParts)-1])
					}
					if local != "" {
						members = append(members, local)
					}
				}
			}
			if def := regexp.MustCompile(`^([A-Za-z_$][\w$]*)\s*(?:,|$)`).FindStringSubmatch(strings.TrimSpace(match[1])); def != nil {
				members = append([]string{def[1]}, members...)
			}
			name := match[2]
			if len(members) > 0 {
				name = members[0]
			}
			block = &toolBlock{Name: name, Kind: "import", Members: members, Source: match[2]}
		} else if match := toolFunctionPattern.FindStringSubmatch(trimmed); match != nil {
			block = &toolBlock{Name: match[3], Kind: "function", Exported: match[1] != "", Inputs: parameterNamesTool(match[4])}
		} else if match := toolClassPattern.FindStringSubmatch(trimmed); match != nil {
			block = &toolBlock{Name: match[2], Kind: "class", Exported: match[1] != ""}
		} else if match := toolTypePattern.FindStringSubmatch(trimmed); match != nil {
			block = &toolBlock{Name: match[3], Kind: "data", Exported: match[1] != ""}
		} else if match := toolVariablePattern.FindStringSubmatch(trimmed); match != nil {
			kind := "data"
			inputs := []string{}
			rest := strings.TrimSpace(match[4])
			if arrow := regexp.MustCompile(`^(?:async\s*)?\(([^)]*)\)\s*(?::[^=]+)?=>`).FindStringSubmatch(rest); arrow != nil {
				kind = "function"
				inputs = parameterNamesTool(arrow[1])
			} else if single := regexp.MustCompile(`^(?:async\s*)?([A-Za-z_$][\w$]*)\s*=>`).FindStringSubmatch(rest); single != nil {
				kind = "function"
				inputs = []string{single[1]}
			}
			block = &toolBlock{Name: match[3], Kind: kind, Exported: match[1] != "", Inputs: inputs}
		}
		if block == nil {
			continue
		}
		end := endOf(index)
		block.File = file
		block.StartLine = lineOffset + index + 1
		block.EndLine = lineOffset + end + 1
		block.Code = strings.Join(lines[index:end+1], "\n")
		if strings.Contains(block.Code, "return") && block.Kind == "function" {
			block.Outputs = []string{"result"}
		}
		if block.Kind == "class" {
			for _, member := range regexp.MustCompile(`(?m)^\s*(?:async\s+|static\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{`).FindAllStringSubmatch(block.Code, -1) {
				if !callKeywords[member[1]] {
					block.Members = append(block.Members, member[1])
				}
			}
		}
		blocks = append(blocks, *block)
		index = end
	}
	return blocks
}

// projectToolBlocks parses every source file (or one file) in scope.
func projectToolBlocks(projectRoot, onlyFile string) ([]toolBlock, []string) {
	files := toolProjectFiles(projectRoot)
	blocks := []toolBlock{}
	used := []string{}
	for _, file := range files {
		if onlyFile != "" && file != onlyFile {
			continue
		}
		if !isSourcePath(file) || strings.Contains(file, ".test.") {
			continue
		}
		text, err := readToolFile(projectRoot, file)
		if err != nil {
			continue
		}
		used = append(used, file)
		blocks = append(blocks, parseToolBlocks(file, text)...)
	}
	return blocks, used
}

func blockRefs(blocks []toolBlock, limit int) []blockRef {
	refs := []blockRef{}
	seen := map[string]bool{}
	for _, block := range blocks {
		key := block.File + "::" + block.Name
		if seen[key] {
			continue
		}
		seen[key] = true
		refs = append(refs, blockRef{File: block.File, Name: block.Name})
		if len(refs) >= limit {
			break
		}
	}
	return refs
}

// projectMetadata reads .codecelot/project.json (descriptions, rules,
// performance). Missing or corrupt metadata reads as empty, like the UI.
func projectMetadata(projectRoot string) map[string]any {
	raw, err := os.ReadFile(filepath.Join(projectRoot, ".codecelot", "project.json"))
	if err != nil {
		return map[string]any{}
	}
	var parsed map[string]any
	if json.Unmarshal(raw, &parsed) != nil {
		return map[string]any{}
	}
	return parsed
}

// fetchLiveEvents asks the sidecar for its preview event ring buffer.
// Agent container down is a plain note in the result, not a tool failure.
func (config serverConfig) fetchLiveEvents(ctx context.Context) ([]map[string]any, string) {
	ctx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, agentURL()+"/preview-events?since=0", nil)
	if err != nil {
		return nil, "live capture unavailable"
	}
	reply, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, "agent container not running, so no live capture yet: start it with docker compose --profile agent up, run the project, and open the agent preview"
	}
	defer reply.Body.Close()
	var parsed struct {
		Events []map[string]any `json:"events"`
	}
	if json.NewDecoder(io.LimitReader(reply.Body, 4<<20)).Decode(&parsed) != nil {
		return nil, "live capture answered in an unexpected shape"
	}
	return parsed.Events, ""
}

// slimLiveEvent keeps the evidence, drops bodies and headers: tokens and
// privacy both argue against shipping captured payloads to the model.
func slimLiveEvent(event map[string]any) map[string]any {
	slim := map[string]any{}
	for _, key := range []string{"method", "path", "query", "status", "durationMs", "at", "port", "source", "kind", "runtimeKind", "message", "sourceFile", "line", "column"} {
		if value, ok := event[key]; ok {
			slim[key] = value
		}
	}
	if stack, ok := event["stack"].(string); ok && stack != "" {
		if len(stack) > 1200 {
			stack = stack[:1200] + "\n[stack trimmed]"
		}
		slim["stack"] = stack
	}
	return slim
}

func eventStatus(event map[string]any) int {
	if status, ok := event["status"].(float64); ok {
		return int(status)
	}
	return 0
}

// executeReadTool runs one read tool against one project. Write/run
// names go through executeAgentTool, which classes and permissions them.
func (config serverConfig) executeReadTool(ctx context.Context, project, name string, args map[string]any) (readToolResult, error) {
	if !isReadTool(name) {
		return readToolResult{}, fmt.Errorf("tool %q is not a Codecelot read tool", name)
	}
	if args == nil {
		args = map[string]any{}
	}
	projectRoot, err := resolveProjectRoot(config.workspaceRoot, project)
	if err != nil {
		return readToolResult{}, err
	}
	if info, err := os.Stat(projectRoot); err != nil || !info.IsDir() {
		return readToolResult{}, fmt.Errorf("project %q not found", project)
	}
	result := readToolResult{Tool: name}

	switch name {
	case "list_files":
		prefix := strings.Trim(argString(args, "path"), "/")
		limit := argInt(args, "limit", 200, 1, 1000)
		entries := []map[string]any{}
		for _, file := range toolProjectFiles(projectRoot) {
			if prefix != "" && file != prefix && !strings.HasPrefix(file, prefix+"/") {
				continue
			}
			entries = append(entries, map[string]any{"path": file, "kind": "file", "secret": secretToolFile(projectRoot, file)})
			if len(entries) >= limit {
				result.Truncated = true
				break
			}
		}
		result.Summary = fmt.Sprintf("%d files in %s", len(entries), project)
		result.Data = map[string]any{"project": project, "entries": entries}

	case "read_file":
		path := argString(args, "path")
		text, err := readToolFile(projectRoot, path)
		if err != nil {
			return readToolResult{}, err
		}
		lines := strings.Split(text, "\n")
		start := argInt(args, "startLine", 1, 1, len(lines)+1)
		end := argInt(args, "endLine", len(lines), start, len(lines))
		if end-start+1 > 400 {
			end = start + 399
			result.Truncated = true
		}
		numbered := make([]string, 0, end-start+1)
		for i := start; i <= end; i++ {
			numbered = append(numbered, fmt.Sprintf("%d| %s", i, lines[i-1]))
		}
		kept := strings.Join(numbered, "\n")
		if len(kept) > 24000 {
			kept = kept[:24000]
			result.Truncated = true
		}
		complete := !result.Truncated && start == 1 && end >= len(lines)
		result.Summary = fmt.Sprintf("%s lines %d-%d of %d", path, start, end, len(lines))
		result.Files = []string{path}
		hash := sha256.Sum256([]byte(text))
		data := map[string]any{"path": path, "startLine": start, "endLine": end, "totalLines": len(lines), "text": kept, "hash": hex.EncodeToString(hash[:])[:12], "truncated": result.Truncated, "complete": complete, "note": fmt.Sprintf("Numbered lines %d-%d of %d, complete=%v. This read stays in context; do not re-read while hash is unchanged.", start, end, len(lines), complete)}
		if end < len(lines) {
			data["nextStartLine"] = end + 1
		}
		result.Data = data

	case "search_code":
		query := argString(args, "query")
		if query == "" {
			return readToolResult{}, errors.New("search_code needs a query")
		}
		prefix := strings.Trim(argString(args, "path"), "/")
		limit := argInt(args, "limit", 50, 1, 200)
		matches := []map[string]any{}
		lowerQuery := strings.ToLower(query)
		for _, file := range toolProjectFiles(projectRoot) {
			if prefix != "" && !strings.HasPrefix(file, prefix+"/") && file != prefix {
				continue
			}
			if secretToolFile(projectRoot, file) {
				continue
			}
			text, err := readToolFile(projectRoot, file)
			if err != nil || strings.ContainsRune(text, '\x00') {
				continue
			}
			for index, line := range strings.Split(text, "\n") {
				if !strings.Contains(strings.ToLower(line), lowerQuery) {
					continue
				}
				trimmed := strings.TrimSpace(line)
				if len(trimmed) > 240 {
					trimmed = trimmed[:240]
				}
				matches = append(matches, map[string]any{"file": file, "line": index + 1, "text": trimmed})
				if !containsString(result.Files, file) {
					result.Files = append(result.Files, file)
				}
				if len(matches) >= limit {
					result.Truncated = true
					break
				}
			}
			if len(matches) >= limit {
				break
			}
		}
		result.Summary = fmt.Sprintf("%d matches for %q", len(matches), query)
		result.Data = map[string]any{"query": query, "matches": matches}

	case "list_blocks":
		blocks, used := projectToolBlocks(projectRoot, argString(args, "file"))
		limit := argInt(args, "limit", 200, 1, 500)
		listed := []toolBlock{}
		for _, block := range blocks {
			block.Code = ""
			listed = append(listed, block)
			if len(listed) >= limit {
				result.Truncated = true
				break
			}
		}
		result.Summary = fmt.Sprintf("%d blocks in %d files", len(listed), len(used))
		result.Blocks = blockRefs(listed, 40)
		result.Files = used
		result.Data = map[string]any{"blocks": listed}

	case "read_block":
		blockName := argString(args, "name")
		blocks, _ := projectToolBlocks(projectRoot, argString(args, "file"))
		var found *toolBlock
		matches := []toolBlock{}
		for index := range blocks {
			if blocks[index].Name == blockName {
				matches = append(matches, blocks[index])
			}
		}
		if len(matches) == 0 {
			return readToolResult{}, fmt.Errorf("block %q not found; list_blocks shows what exists", blockName)
		}
		found = &matches[0]
		if len(found.Code) > 12000 {
			found.Code = found.Code[:12000]
			result.Truncated = true
		}
		metadata := projectMetadata(projectRoot)
		meta := map[string]any{}
		if all, ok := metadata["blocks"].(map[string]any); ok {
			if entry, ok := all[found.File+"::"+found.Name].(map[string]any); ok {
				meta = entry
			}
		}
		tests := collectToolTests(projectRoot, found.File, found.Name)
		rules := collectToolRules(metadata, found.File, found.Name)
		callers := []blockRef{}
		for _, block := range blocks {
			if containsString(block.Calls, found.Name) && block.Name != found.Name {
				callers = append(callers, blockRef{File: block.File, Name: block.Name})
			}
		}
		result.Summary = fmt.Sprintf("%s (%s) in %s lines %d-%d", found.Name, found.Kind, found.File, found.StartLine, found.EndLine)
		result.Blocks = append([]blockRef{{File: found.File, Name: found.Name}}, callers...)
		result.Files = []string{found.File}
		result.Data = map[string]any{
			"block": found, "description": meta["description"], "metadata": meta,
			"tests": tests, "rules": rules, "callers": callers,
			"sameNameElsewhere": len(matches) - 1,
		}

	case "block_wires", "relationships":
		blocks, used := projectToolBlocks(projectRoot, argString(args, "file"))
		byName := map[string][]toolBlock{}
		for _, block := range blocks {
			byName[block.Name] = append(byName[block.Name], block)
		}
		wires := []map[string]any{}
		focus := argString(args, "name")
		for _, block := range blocks {
			for _, call := range block.Calls {
				targets := byName[call]
				if len(targets) == 0 {
					continue
				}
				target := targets[0]
				for _, candidate := range targets {
					if candidate.File == block.File {
						target = candidate
						break
					}
				}
				if focus != "" && block.Name != focus && target.Name != focus {
					continue
				}
				wires = append(wires, map[string]any{
					"from": blockRef{File: block.File, Name: block.Name},
					"to":   blockRef{File: target.File, Name: target.Name},
				})
				if len(wires) >= 300 {
					result.Truncated = true
					break
				}
			}
		}
		imports := []map[string]any{}
		exports := map[string][]string{}
		for _, block := range blocks {
			if block.Kind == "import" {
				imports = append(imports, map[string]any{"file": block.File, "source": block.Source, "names": block.Members})
			}
			if block.Exported {
				exports[block.File] = append(exports[block.File], block.Name)
			}
		}
		result.Summary = fmt.Sprintf("%d wires, %d imports across %d files", len(wires), len(imports), len(used))
		result.Blocks = blockRefs(blocks, 40)
		result.Files = used
		result.Data = map[string]any{"wires": wires, "imports": imports, "exports": exports}

	case "list_tests":
		tests := collectToolTests(projectRoot, argString(args, "file"), argString(args, "block"))
		result.Summary = fmt.Sprintf("%d unit tests", len(tests))
		for _, test := range tests {
			if file, ok := test["file"].(string); ok && !containsString(result.Files, file) {
				result.Files = append(result.Files, file)
			}
			if block, ok := test["block"].(string); ok && block != "" {
				result.Blocks = append(result.Blocks, blockRef{File: test["file"].(string), Name: block})
			}
		}
		nativeData, nativeSummary := nativeSuitesData(projectRoot)
		result.Summary += "; " + nativeSummary
		listData := map[string]any{
			"tests":        tests,
			"nativeSuites": nativeData["nativeSuites"],
			"chosenSuite":  nativeData["chosenSuite"],
			"choice":       nativeData["choice"],
		}
		if note, ok := nativeData["note"]; ok {
			listData["nativeNote"] = note
		}
		result.Data = listData

	case "list_native_tests":
		data, summary := nativeSuitesData(projectRoot)
		result.Summary = summary
		result.Data = data

	case "list_rules":
		rules := collectToolRules(projectMetadata(projectRoot), argString(args, "file"), argString(args, "block"))
		result.Summary = fmt.Sprintf("%d rules (labelled by check strength; generated cases are not a proof)", len(rules))
		result.Data = map[string]any{"rules": rules}

	case "rule_templates":
		templates, err := ruleTemplatesTool(argString(args, "template"), argString(args, "input"))
		if err != nil {
			return result, err
		}
		if argString(args, "template") != "" {
			result.Summary = "1 rule template (editable starting point, not a claim)"
		} else {
			result.Summary = fmt.Sprintf("%d rule templates (editable starting points, not claims)", len(templates))
		}
		result.Data = map[string]any{"templates": templates}

	case "network_errors", "runtime_errors", "live_events":
		events, note := config.fetchLiveEvents(ctx)
		limit := argInt(args, "limit", 20, 1, 100)
		if name == "live_events" && args["limit"] == nil {
			limit = 30
		}
		kept := []map[string]any{}
		for _, event := range events {
			isRuntime := event["kind"] == "runtime"
			status := eventStatus(event)
			switch name {
			case "network_errors":
				if isRuntime || !(status >= 400 || status == 0) {
					continue
				}
			case "runtime_errors":
				if !isRuntime {
					continue
				}
			}
			kept = append(kept, slimLiveEvent(event))
		}
		if len(kept) > limit {
			kept = kept[len(kept)-limit:]
			result.Truncated = true
		}
		result.Summary = fmt.Sprintf("%d %s", len(kept), strings.ReplaceAll(name, "_", " "))
		if note != "" {
			result.Summary = note
		}
		result.Data = map[string]any{"events": kept, "note": note}

	case "performance_report":
		metadata := projectMetadata(projectRoot)
		rows, summary, data := performanceReportData(metadata)
		result.Summary = summary
		result.Data = data
		for _, row := range rows {
			result.Blocks = append(result.Blocks, blockRef{
				File: row["file"].(string), Name: row["block"].(string),
			})
		}

	case "network_performance":
		events, note := config.fetchLiveEvents(ctx)
		type routeTotals struct {
			durations []float64
			errors    int
		}
		byRoute := map[string]*routeTotals{}
		for _, event := range events {
			if event["kind"] == "runtime" {
				continue
			}
			method, _ := event["method"].(string)
			path, _ := event["path"].(string)
			if method == "" || path == "" {
				continue
			}
			route := method + " " + routePattern(path)
			entry := byRoute[route]
			if entry == nil {
				entry = &routeTotals{}
				byRoute[route] = entry
			}
			if duration, ok := event["durationMs"].(float64); ok {
				entry.durations = append(entry.durations, duration)
			}
			if status := eventStatus(event); status >= 400 || status == 0 {
				entry.errors++
			}
		}
		rows := []map[string]any{}
		for route, entry := range byRoute {
			sort.Float64s(entry.durations)
			row := map[string]any{"route": route, "calls": len(entry.durations), "errors": entry.errors}
			if len(entry.durations) > 0 {
				sum := 0.0
				for _, duration := range entry.durations {
					sum += duration
				}
				p95Index := int(math.Ceil(0.95*float64(len(entry.durations)))) - 1
				if p95Index < 0 {
					p95Index = 0
				}
				row["averageMs"] = round2(sum / float64(len(entry.durations)))
				row["p95Ms"] = round2(entry.durations[p95Index])
				row["maxMs"] = round2(entry.durations[len(entry.durations)-1])
			}
			rows = append(rows, row)
		}
		sort.Slice(rows, func(left, right int) bool {
			leftAvg, _ := rows[left]["averageMs"].(float64)
			rightAvg, _ := rows[right]["averageMs"].(float64)
			return leftAvg > rightAvg
		})
		result.Summary = fmt.Sprintf("%d routes from live capture", len(rows))
		if note != "" {
			result.Summary = note
		}
		result.Data = map[string]any{"routes": rows, "note": note}
	}
	return result, nil
}

func containsString(values []string, wanted string) bool {
	for _, value := range values {
		if value == wanted {
			return true
		}
	}
	return false
}

// perfNumber reads a finite JSON number, else the fallback.
func perfNumber(value any, fallback float64) float64 {
	number, ok := value.(float64)
	if !ok || math.IsNaN(number) || math.IsInf(number, 0) {
		return fallback
	}
	return number
}

// performanceReportData mirrors src/performance.ts summarizePerformance:
// legacy timings read as one call, new block samples carry calls and
// self time, baselines may be the legacy number map or the new object,
// and budgets/regressions check the last run.
func performanceReportData(metadata map[string]any) ([]map[string]any, string, map[string]any) {
	performance, _ := metadata["performance"].(map[string]any)
	rawRuns, _ := performance["runs"].([]any)
	type sample struct {
		calls, errors               int
		totalMs, inclusiveMs, maxMs float64
		memoryDelta                 float64
		hasMemory                   bool
	}
	type runData struct {
		at, source string
		blocks     map[string]sample
		memory     map[string]any
	}
	runs := []runData{}
	for _, rawRun := range rawRuns {
		run, _ := rawRun.(map[string]any)
		blocks := map[string]sample{}
		rawBlocks, _ := run["blocks"].(map[string]any)
		for key, rawSample := range rawBlocks {
			entry, _ := rawSample.(map[string]any)
			if entry == nil {
				continue
			}
			total := math.Max(0, perfNumber(entry["totalMs"], 0))
			calls := int(math.Max(1, math.Round(perfNumber(entry["calls"], 1))))
			item := sample{
				calls: calls, totalMs: total,
				inclusiveMs: math.Max(0, perfNumber(entry["inclusiveMs"], total)),
				maxMs:       math.Max(0, perfNumber(entry["maxMs"], total/float64(calls))),
				errors:      int(math.Max(0, math.Round(perfNumber(entry["errors"], 0)))),
			}
			if memory, ok := entry["memoryDeltaBytes"].(float64); ok {
				item.memoryDelta, item.hasMemory = memory, true
			}
			blocks[key] = item
		}
		timings, _ := run["timings"].(map[string]any)
		for key, rawValue := range timings {
			if _, exists := blocks[key]; exists {
				continue
			}
			ms := math.Max(0, perfNumber(rawValue, 0))
			blocks[key] = sample{calls: 1, totalMs: ms, inclusiveMs: ms, maxMs: ms}
		}
		if len(blocks) == 0 {
			continue
		}
		at, _ := run["at"].(string)
		source, _ := run["source"].(string)
		memory, _ := run["memory"].(map[string]any)
		runs = append(runs, runData{at: at, source: source, blocks: blocks, memory: memory})
	}
	if len(runs) > 50 {
		runs = runs[len(runs)-50:]
	}

	// Baseline: legacy {key: ms} or new {savedAt, blocks:{key:{...}}}.
	baseline := map[string]map[string]float64{}
	baselineSavedAt := ""
	rawBaseline, _ := performance["baseline"].(map[string]any)
	baselineSource := rawBaseline
	if nested, ok := rawBaseline["blocks"].(map[string]any); ok {
		baselineSource = nested
		baselineSavedAt, _ = rawBaseline["savedAt"].(string)
	}
	for key, rawValue := range baselineSource {
		if key == "savedAt" {
			continue
		}
		if legacy, ok := rawValue.(float64); ok {
			baseline[key] = map[string]float64{
				"averageMs": math.Max(0, legacy), "calls": 1, "totalMs": math.Max(0, legacy),
			}
			continue
		}
		entry, _ := rawValue.(map[string]any)
		if entry == nil {
			continue
		}
		average := math.Max(0, perfNumber(entry["averageMs"], 0))
		calls := math.Max(1, math.Round(perfNumber(entry["calls"], 1)))
		baseline[key] = map[string]float64{
			"averageMs": average, "calls": calls,
			"totalMs": math.Max(0, perfNumber(entry["totalMs"], average*calls)),
		}
	}
	budgets := map[string]map[string]float64{}
	rawBudgets, _ := performance["budgets"].(map[string]any)
	for key, rawValue := range rawBudgets {
		entry, _ := rawValue.(map[string]any)
		if entry == nil {
			continue
		}
		budget := map[string]float64{}
		for _, field := range []string{"maxAverageMs", "maxCalls", "maxTotalMs"} {
			if limit := perfNumber(entry[field], 0); limit > 0 {
				budget[field] = limit
			}
		}
		if len(budget) > 0 {
			budgets[key] = budget
		}
	}

	byBlock := map[string][]sample{}
	for _, run := range runs {
		for key, item := range run.blocks {
			byBlock[key] = append(byBlock[key], item)
		}
	}
	var lastRun *runData
	lastTotal := 0.0
	if len(runs) > 0 {
		lastRun = &runs[len(runs)-1]
		for _, item := range lastRun.blocks {
			lastTotal += item.totalMs
		}
	}
	rows := []map[string]any{}
	regressions, overBudget := 0, 0
	for key, samples := range byBlock {
		file, blockName, _ := strings.Cut(key, "::")
		calls, totalMs, maxMs, errors := 0, 0.0, 0.0, 0
		averages := []float64{}
		memoryDelta, hasMemory := 0.0, false
		for _, item := range samples {
			calls += item.calls
			totalMs += item.totalMs
			maxMs = math.Max(maxMs, item.maxMs)
			errors += item.errors
			averages = append(averages, item.totalMs/float64(item.calls))
			if item.hasMemory {
				memoryDelta += item.memoryDelta
				hasMemory = true
			}
		}
		sort.Float64s(averages)
		p95 := averages[int(math.Min(float64(len(averages)-1), math.Ceil(0.95*float64(len(averages)))-1))]
		last := samples[len(samples)-1]
		inLast := false
		if lastRun != nil {
			if item, ok := lastRun.blocks[key]; ok {
				last, inLast = item, true
			}
		}
		lastAverage := last.totalMs / float64(last.calls)
		share := 0.0
		if inLast && lastTotal > 0 {
			share = last.totalMs / lastTotal
		}
		heat := 0.0
		if share > 0 {
			heat = math.Min(1, math.Log10(1+share*99)/2)
		}
		row := map[string]any{
			"file": file, "block": blockName, "runs": len(samples),
			"calls": calls, "lastCalls": last.calls,
			"averageMs":     round2(totalMs / float64(calls)),
			"lastAverageMs": round2(lastAverage),
			"totalMs":       round2(totalMs), "lastMs": round2(last.totalMs),
			"slowestMs": round2(maxMs), "maxMs": round2(maxMs),
			"p95AverageMs": round2(p95),
			"share":        round2(share), "heat": round2(heat),
			"errors": errors,
		}
		if hasMemory {
			row["memoryDeltaBytes"] = math.Round(memoryDelta)
		} else {
			row["memoryDeltaBytes"] = nil
		}
		reasons := []string{}
		if base, ok := baseline[key]; ok {
			row["baselineMs"] = round2(base["averageMs"])
			row["baseline"] = map[string]any{
				"averageMs": round2(base["averageMs"]),
				"calls":     int(base["calls"]), "totalMs": round2(base["totalMs"]),
			}
			delta := lastAverage - base["averageMs"]
			if base["averageMs"] > 0 {
				row["deltaPercent"] = round2(delta / base["averageMs"] * 100)
			}
			worse, better := false, false
			if base["averageMs"] > 0 && delta > math.Max(0.1, base["averageMs"]*0.2) {
				worse = true
				reasons = append(reasons, fmt.Sprintf("avg +%d%% vs baseline",
					int(math.Round(delta/base["averageMs"]*100))))
			} else if base["averageMs"] > 0 && -delta > math.Max(0.1, base["averageMs"]*0.2) {
				better = true
				reasons = append(reasons, fmt.Sprintf("avg %d%% vs baseline",
					int(math.Round(delta/base["averageMs"]*100))))
			}
			if float64(last.calls) > base["calls"]*1.2 && float64(last.calls)-base["calls"] >= 2 {
				worse = true
				reasons = append(reasons, fmt.Sprintf("calls %d -> %d", int(base["calls"]), last.calls))
			}
			switch {
			case worse:
				row["regression"] = "regression"
				regressions++
			case better:
				row["regression"] = "improved"
			default:
				row["regression"] = "steady"
			}
			row["regressionReasons"] = reasons
		}
		if budget, ok := budgets[key]; ok {
			budgetRow := map[string]any{}
			for field, limit := range budget {
				budgetRow[field] = limit
			}
			row["budget"] = budgetRow
			breaches := []string{}
			if limit, ok := budget["maxAverageMs"]; ok && lastAverage > limit {
				breaches = append(breaches, fmt.Sprintf("avg %.2f ms > %g ms budget", lastAverage, limit))
			}
			if limit, ok := budget["maxCalls"]; ok && float64(last.calls) > limit {
				breaches = append(breaches, fmt.Sprintf("%d calls > %g budget", last.calls, limit))
			}
			if limit, ok := budget["maxTotalMs"]; ok && last.totalMs > limit {
				breaches = append(breaches, fmt.Sprintf("total %.2f ms > %g ms budget", last.totalMs, limit))
			}
			row["budgetBreaches"] = breaches
			if len(breaches) > 0 {
				overBudget++
			}
		}
		rows = append(rows, row)
	}
	sort.Slice(rows, func(left, right int) bool {
		if rows[left]["lastMs"].(float64) != rows[right]["lastMs"].(float64) {
			return rows[left]["lastMs"].(float64) > rows[right]["lastMs"].(float64)
		}
		return rows[left]["totalMs"].(float64) > rows[right]["totalMs"].(float64)
	})
	if len(rows) > 0 && rows[0]["lastMs"].(float64) > 0 {
		rows[0]["slowest"] = true
	}
	summary := fmt.Sprintf("%d saved runs, %d timed blocks", len(runs), len(rows))
	if regressions > 0 {
		summary += fmt.Sprintf(", %d regressions", regressions)
	}
	if overBudget > 0 {
		summary += fmt.Sprintf(", %d over budget", overBudget)
	}
	data := map[string]any{
		"runs": len(runs), "blocks": rows,
		"regressions": regressions, "overBudget": overBudget,
		"note": "Self time per block; nested measured calls count on the called block. Heap delta is null when the browser does not expose it.",
	}
	if baselineSavedAt != "" {
		data["baselineSavedAt"] = baselineSavedAt
	}
	if lastRun != nil {
		lastCalls := 0
		for _, item := range lastRun.blocks {
			lastCalls += item.calls
		}
		last := map[string]any{
			"at": lastRun.at, "source": lastRun.source,
			"calls": lastCalls, "totalMs": round2(lastTotal),
		}
		if lastRun.memory != nil {
			before := perfNumber(lastRun.memory["beforeBytes"], 0)
			after := perfNumber(lastRun.memory["afterBytes"], 0)
			source, _ := lastRun.memory["source"].(string)
			last["memory"] = map[string]any{
				"beforeBytes": before, "afterBytes": after,
				"deltaBytes": after - before, "source": source,
			}
		} else {
			last["memory"] = nil
		}
		data["lastRun"] = last
	}
	return rows, summary, data
}

func round2(value float64) float64 {
	return math.Round(value*100) / 100
}

// routePattern folds id-like path segments: /api/posts/42 -> /api/posts/:id.
func routePattern(path string) string {
	parts := strings.Split(path, "/")
	for index, part := range parts {
		if part == "" {
			continue
		}
		if matched, _ := regexp.MatchString(`^(\d+|[0-9a-fA-F-]{16,})$`, part); matched {
			parts[index] = ":id"
		}
	}
	return strings.Join(parts, "/")
}

var (
	specTestPattern  = regexp.MustCompile(`test\(\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']`)
	plainTestPattern = regexp.MustCompile(`test\(\s*["']([^"']+)["']\s*,`)
)

// collectToolTests reads spec cards test("block","title",{...}) and plain
// test("name", ...) calls from test files.
func collectToolTests(projectRoot, onlyFile, onlyBlock string) []map[string]any {
	tests := []map[string]any{}
	for _, file := range toolProjectFiles(projectRoot) {
		if !strings.Contains(file, ".test.") {
			continue
		}
		if onlyFile != "" && file != onlyFile &&
			strings.TrimSuffix(file, ".test.js") != strings.TrimSuffix(onlyFile, ".js") &&
			!strings.HasPrefix(file, strings.TrimSuffix(onlyFile, filepath.Ext(onlyFile))) {
			continue
		}
		text, err := readToolFile(projectRoot, file)
		if err != nil {
			continue
		}
		seen := map[int]bool{}
		for _, match := range specTestPattern.FindAllStringSubmatchIndex(text, -1) {
			block := text[match[2]:match[3]]
			title := text[match[4]:match[5]]
			if onlyBlock != "" && block != onlyBlock {
				continue
			}
			seen[match[0]] = true
			tests = append(tests, map[string]any{
				"file": file, "block": block, "title": title,
				"line": strings.Count(text[:match[0]], "\n") + 1, "kind": "spec",
			})
		}
		for _, match := range plainTestPattern.FindAllStringSubmatchIndex(text, -1) {
			if seen[match[0]] {
				continue
			}
			title := text[match[2]:match[3]]
			block := title
			if dot := strings.Index(title, "."); dot > 0 {
				block = title[:dot]
			}
			if onlyBlock != "" && block != onlyBlock && title != onlyBlock {
				continue
			}
			tests = append(tests, map[string]any{
				"file": file, "block": block, "title": title,
				"line": strings.Count(text[:match[0]], "\n") + 1, "kind": "test",
			})
		}
	}
	return tests
}

var ruleLabelsTool = map[string]string{
	"static-contains": "static check", "static-forbids": "static check",
	"runtime-no-throw": "runtime check", "generated-no-throw": "generated cases",
	"contract-generated": "generated cases", "contract-bounded": "bounded exhaustive",
	"contract-proof": "proof obligation",
}

// collectToolRules flattens project and per-block rules from metadata.
func collectToolRules(metadata map[string]any, onlyFile, onlyBlock string) []map[string]any {
	rules := []map[string]any{}
	appendRules := func(scope, file, block string, raw any) {
		list, _ := raw.([]any)
		for _, item := range list {
			rule, _ := item.(map[string]any)
			kind, _ := rule["kind"].(string)
			label := ruleLabelsTool[kind]
			if label == "" {
				label = "not checked yet"
			}
			enabled, present := rule["enabled"].(bool)
			if !present {
				enabled = true // rules saved before the switch existed
			}
			if !enabled {
				label = "disabled"
			}
			entry := map[string]any{
				"scope": scope, "file": file, "block": block,
				"text": rule["text"], "kind": kind, "pattern": rule["pattern"],
				"enabled": enabled,
				"pre":     rule["pre"], "post": rule["post"], "invariant": rule["invariant"],
				"domain": rule["domain"], "model": rule["model"],
				"seed": rule["seed"], "cases": rule["cases"],
				"template": rule["template"], "language": rule["language"],
				"savedCounterexamples": rule["savedCounterexamples"],
				"label":                label,
			}
			if encoded, err := json.Marshal(rule); err == nil {
				var parsed ruleProposal
				if json.Unmarshal(encoded, &parsed) == nil {
					if issues := validateRuleProposal(&parsed, block); len(issues) > 0 {
						entry["validationIssues"] = issues
					}
				}
			}
			rules = append(rules, entry)
		}
	}
	if onlyBlock == "" {
		appendRules("project", "", "", metadata["projectRules"])
	}
	if blockRules, ok := metadata["blockRules"].(map[string]any); ok {
		keys := []string{}
		for key := range blockRules {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			file, block, _ := strings.Cut(key, "::")
			if onlyFile != "" && file != onlyFile {
				continue
			}
			if onlyBlock != "" && block != onlyBlock {
				continue
			}
			appendRules("block", file, block, blockRules[key])
		}
	}
	return rules
}
