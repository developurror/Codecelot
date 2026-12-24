package main

// Write/run agent tools, permissions, approvals, browser check jobs, and
// tool events. One boundary serves the direct API loop and the harness MCP
// wrapper: every call is classed (read, runChecks, write, runProject,
// destructive), checked against the user's allow/ask/deny table, confined
// to one project, and refused for secret files. Writes checkpoint through
// the agent sidecar first; without a checkpoint they do not happen.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// permissionClasses is the table Settings shows. Outside-project and
// secret files are not classes: they are always refused.
var permissionClasses = []map[string]any{
	{"id": "read", "label": "Read", "description": "List and read files, blocks, tests, rules, errors, and performance."},
	{"id": "runChecks", "label": "Run checks", "description": "Run unit tests, check rules, and run graph chains in the editor."},
	{"id": "write", "label": "Write files", "description": "Edit or write project files directly. A checkpoint is made first. Proposals always wait for your Accept."},
	{"id": "runProject", "label": "Build / Run", "description": "Install dependencies and run project or terminal commands inside the agent container. A checkpoint is made first."},
	{"id": "destructive", "label": "Destructive", "description": "Delete files (including rm-style terminal commands), stop processes, and restore checkpoints."},
}

func defaultPermissions() map[string]string {
	return map[string]string{
		"read": "allow", "runChecks": "allow", "write": "allow",
		"runProject": "allow", "destructive": "ask",
	}
}

// toolClass maps every agent tool to its permission class.
var toolClass = map[string]string{
	"list_files": "read", "read_file": "read", "search_code": "read",
	"list_blocks": "read", "read_block": "read", "block_wires": "read",
	"relationships": "read", "list_tests": "read", "list_rules": "read", "rule_templates": "read",
	"network_errors": "read", "runtime_errors": "read", "live_events": "read",
	"performance_report": "read", "network_performance": "read",
	"project_status": "read", "list_checkpoints": "read", "monitor_health": "read",
	"git_status": "read", "git_diff": "read", "git_log": "read",
	"file_history": "read", "list_skills": "read",
	"run_tests": "runChecks", "run_native_tests": "runChecks", "check_rules": "runChecks", "run_chain": "runChecks", "verify_app": "runChecks",
	"list_native_tests": "read", "set_plan": "read", "update_plan": "read",
	"proof_obligation": "read",
	"edit_file":        "write", "write_file": "write", "propose_change": "write",
	"apply_change": "write", "propose_skill_change": "write",
	"git_stage": "write", "git_unstage": "write", "git_commit": "write",
	"git_branch": "write", "git_init": "write",
	"install_project": "runProject", "run_command": "runProject",
	"run_terminal_command": "runProject",
	"delete_file":          "destructive", "stop_command": "destructive",
	"restore_checkpoint": "destructive",
}

func boolArgSchema(description string) map[string]any {
	return map[string]any{"type": "boolean", "description": description}
}

func stringListSchema(description string) map[string]any {
	return map[string]any{
		"type": "array", "description": description,
		"items": map[string]any{"type": "string"},
	}
}

// agentToolDefinitions is the full tool surface: read tools plus
// write/run tools, each stamped with its permission class.
func agentToolDefinitions() []readToolDef {
	defs := readToolDefinitions()
	pathArg := stringArg("Project-relative file path")
	fileArg := stringArg("Optional project-relative file")
	blockArg := stringArg("Optional block name")
	writeAnnotations := map[string]any{
		"readOnlyHint": false, "destructiveHint": false,
		"idempotentHint": false, "openWorldHint": false,
	}
	destructiveAnnotations := map[string]any{
		"readOnlyHint": false, "destructiveHint": true,
		"idempotentHint": false, "openWorldHint": false,
	}
	runAnnotations := map[string]any{
		"readOnlyHint": false, "destructiveHint": false,
		"idempotentHint": false, "openWorldHint": true,
	}
	checkAnnotations := map[string]any{
		"readOnlyHint": false, "destructiveHint": false,
		"idempotentHint": true, "openWorldHint": false,
	}
	proposalProperties := map[string]any{
		"title": stringArg("Short title for the change, one short phrase"),
		"file":  pathArg, "path": pathArg,
		"blockName":     stringArg("Block the change targets or adds"),
		"mode":          stringArg("append, replace, or file (whole file)"),
		"newCode":       stringArg("Complete new code for the block, append, or whole file"),
		"content":       stringArg("Complete whole-file content"),
		"oldText":       stringArg("Existing text to replace; whitespace differences are matched when unique"),
		"newText":       stringArg("Text that replaces oldText"),
		"contextBefore": stringArg("Optional exact text before the edit, to pin which occurrence"),
		"contextAfter":  stringArg("Optional exact text after the edit, to pin which occurrence"),
		"description":   stringArg("One short sentence: what the change does. Never repeat tool or draft instructions"),
		"rule":          ruleProposalSchema(),
	}
	defs = append(defs,
		readToolDef{Name: "edit_file", Annotations: writeAnnotations,
			Description: "Replace text in one project file. Exact oldText first; indentation, trailing whitespace, blank-line, or line-ending differences still match if the region is unique, and newText is reindented (result says so). contextBefore/After anchors pin repeated oldText. Checkpoint first; result carries the diff. Secret files refused. Tests go in the matching test file beside the source, never in-source.",
			InputSchema: toolSchema(map[string]any{
				"path": pathArg, "oldText": stringArg("Existing text to replace"),
				"newText":             stringArg("Replacement text"),
				"expectedOccurrences": intArg("How many times oldText must occur, default 1"),
				"contextBefore":       stringArg("Optional exact text before the edit, to pin which occurrence"),
				"contextAfter":        stringArg("Optional exact text after the edit, to pin which occurrence"), "insertAfter": stringArg("Insert newText after this exact unique anchor instead of replacing oldText"), "insertBefore": stringArg("Insert newText before this exact unique anchor"),
			}, "path", "newText")},
		readToolDef{Name: "write_file", Annotations: destructiveAnnotations,
			Description: "Write a whole project file, creating folders as needed. A checkpoint is made before writing and the result carries the diff. Secret files are refused. Tests go in the matching test file beside the source, never in-source (see test placement contract).",
			InputSchema: toolSchema(map[string]any{
				"path": pathArg, "content": stringArg("Complete file content"),
				"createOnly": boolArgSchema("Refuse when the file already exists"),
			}, "path", "content")},
		readToolDef{Name: "propose_change", Annotations: writeAnnotations,
			Description: "Propose a change for the user to Accept or Reject in chat, with a diff. Nothing is written until the user accepts. Use file+mode+newCode, path+content, or path+oldText+newText. For a rule, file is .codecelot/rules, mode append, newCode is the rule text, and rule is the structured rule object (kind, pattern, pre/post/invariant, domain, model, cases, seed); Accept stores it in .codecelot/project.json, shows it in the Rules list, and checks it. Poorly defined rules (empty domain, clause/model identifiers outside the domain, missing promise/model) are refused with plain fixes to redraft. Tests go in the matching test file beside the source, never in-source (see test placement contract).",
			InputSchema: toolSchema(proposalProperties)},
		readToolDef{Name: "apply_change", Annotations: writeAnnotations,
			Description: "Apply a change now: file+mode+newCode, path+content, or path+oldText+newText. A checkpoint is made before writing and the result carries the diff. Rules are the exception: use propose_change with file .codecelot/rules and a structured rule object, so Accept stores and checks the rule in the editor. Tests go in the matching test file beside the source, never in-source (see test placement contract).",
			InputSchema: toolSchema(proposalProperties)},
		readToolDef{Name: "delete_file", Annotations: destructiveAnnotations,
			Description: "Delete one project file. A checkpoint is made first. Secret files are refused. Use this tool to delete files, never rm or another terminal command: terminal deletes are classed destructive and ask the same way, without the diff.",
			InputSchema: toolSchema(map[string]any{"path": pathArg}, "path")},
		readToolDef{Name: "run_tests", Annotations: checkAnnotations,
			Description: "Run the project's unit tests in the editor (same runner as the Unit tests tab), optionally for one file or block. Results light the graph.",
			InputSchema: toolSchema(map[string]any{"file": fileArg, "block": blockArg})},
		readToolDef{Name: "run_native_tests", Annotations: checkAnnotations,
			Description: "Run the project's native test suite in the agent container (same runner/choice as the Unit tests panel): Vitest, Jest, pytest, go, cargo, or custom. No arguments runs the chosen suite from list_native_tests; never guess a runner. Optional runner plus dir, or command for custom. Returns counts and failure names; exit code decides pass/fail.",
			InputSchema: toolSchema(map[string]any{
				"runner":  stringArg("Optional runner override: vitest, jest, pytest, go, cargo, or custom"),
				"dir":     stringArg("Optional project-relative folder for the override"),
				"command": stringArg("Custom command line when runner is custom, run as words without a shell"),
			})},
		readToolDef{Name: "check_rules", Annotations: checkAnnotations,
			Description: "Check the project's rules in the editor (same checker as the Rules tab), optionally for one file or block. Saved counterexamples replay first and new ones are saved on the rule. Broken results carry structured locations (file, line, column, snippet) to fix from. Poorly defined rules do not run; they return validationIssues with plain fixes and count as unchecked. Contract rules return evidence: cases run, seed, shrunk counterexample, drift guard, or the SMT obligation. Generated cases are never a proof; only a Z3 unsat earns a proof label: proof checked (code subset) when a simple pure JavaScript/TypeScript/Vue body was translated, proof checked (model) for a stated model, and a model that disagrees with the block is a stale-model failure. Rules may carry a language scope (javascript/typescript/vue/python/go/rust); promises a language cannot express are definition errors.",
			InputSchema: toolSchema(map[string]any{"file": fileArg, "block": blockArg})},
		readToolDef{Name: "proof_obligation", Annotations: checkAnnotations,
			Description: "Export SMT-LIB proof obligations for contract-proof rules in the editor, optionally for one file or block. Exporting is not proving; check_rules runs Z3: a simple pure JavaScript/TypeScript/Vue body is translated first (proof checked, code subset), otherwise unsat proves the stated result model with the generated drift guard, sat returns a counterexample, drift means the model is stale.",
			InputSchema: toolSchema(map[string]any{"file": fileArg, "block": blockArg})},
		readToolDef{Name: "run_chain", Annotations: checkAnnotations,
			Description: "Run a graph chain in the editor debugger: blocks in order, each output feeding the next input, with mocks or captured real inputs. One block is a chain of one. Debugger depth: breakpoints (block or line, optional safe-expression condition, optional logpoint message), watches (safe expressions), evaluate (safe expressions against the last snapshot), and pauseOnError. Agent runs record breakpoint hits, logpoints, per-block plain-data snapshots, watch values, and the lit call path, then continue — only the editor UI holds a pause. Pauses are between blocks; a line breakpoint pauses before its containing block, not mid-line. Expressions name input fields plus input/result/output/instance/previous and length()/contains(); no project calls, no mutation, no locals from inside a running block.",
			InputSchema: toolSchema(map[string]any{
				"blocks": map[string]any{
					"type": "array", "description": "Blocks to run, in order",
					"items": map[string]any{
						"type": "object",
						"properties": map[string]any{
							"file": stringArg("Project-relative file"),
							"name": stringArg("Block name"),
						},
						"required": []string{"name"}, "additionalProperties": false,
					},
				},
				"input": map[string]any{"type": "object", "description": "Input values for the first block", "additionalProperties": true},
				"breakpoints": map[string]any{
					"type": "array", "description": "Breakpoints to record hits for (max 50): {file, blockName or block, line for a line breakpoint, condition, logpoint, enabled}",
					"items": map[string]any{
						"type": "object",
						"properties": map[string]any{
							"file": stringArg("Project-relative file"), "blockName": stringArg("Block name"),
							"block": stringArg("Block name (alias)"), "line": intArg("Whole-file line for a line breakpoint"),
							"kind": stringArg("block or line"), "condition": stringArg("Safe expression; pause only when true"),
							"logpoint": stringArg("Message template with {expression} parts; prints instead of pausing"),
							"enabled":  boolArgSchema("False records nothing"),
						},
						"additionalProperties": false,
					},
				},
				"watches": map[string]any{
					"type": "array", "description": "Watch expressions evaluated per snapshot (max 20), strings or {expression, label}",
					"items": map[string]any{"type": []string{"string", "object"}},
				},
				"evaluate":     stringListSchema("Safe expressions evaluated against the last snapshot (max 20)"),
				"pauseOnError": boolArgSchema("Record an error snapshot and call path when a block fails"),
			}, "blocks")},
		readToolDef{Name: "project_status", Annotations: checkAnnotations,
			Description: "Project run status: processes running in the agent container and recent checkpoints.",
			InputSchema: toolSchema(map[string]any{})},
		readToolDef{Name: "install_project", Annotations: runAnnotations,
			Description: "Install project dependencies in the agent container (manager from the lockfile). A checkpoint is made first. Waits up to waitSeconds for the install to finish.",
			InputSchema: toolSchema(map[string]any{
				"dir":         stringArg("Folder holding package.json, empty for project root"),
				"waitSeconds": intArg("Seconds to wait for completion, default 120, max 540"),
			})},
		readToolDef{Name: "run_command", Annotations: runAnnotations,
			Description: "Run a project command in the agent container: a package script (script, optional dir), a manual command line (command), or an argv list (argv, no shell). A checkpoint is made first. Scripts and manual commands keep running unless waitSeconds waits for exit. Destructive commands (rm, git clean, truncating redirection, and similar) are classed destructive and ask first; delete files with delete_file instead. Never print/search files here (cat, grep, node -e readFileSync slices are refused): use read_file/search_code.",
			InputSchema: toolSchema(map[string]any{
				"script":         stringArg("package.json script name"),
				"command":        stringArg("Manual command line"),
				"argv":           stringListSchema("Command words, run without a shell"),
				"dir":            stringArg("Project-relative folder to run in"),
				"waitSeconds":    intArg("Seconds to wait for exit, default 0 for scripts, max 540"),
				"timeoutSeconds": intArg("Kill an argv command after this long, default 60, max 300"),
			})},
		readToolDef{Name: "run_terminal_command", Annotations: runAnnotations,
			Description: "Run one argv command without a shell inside the agent container, confined to the project. A checkpoint is made first. Destructive commands (rm, git clean, and similar) are classed destructive and ask first; delete files with delete_file instead.",
			InputSchema: toolSchema(map[string]any{
				"argv":           stringListSchema("Command words, for example [\"npm\", \"test\"]"),
				"dir":            stringArg("Project-relative folder to run in"),
				"timeoutSeconds": intArg("Kill after this long, default 60, max 300"),
			}, "argv")},
		readToolDef{Name: "stop_command", Annotations: destructiveAnnotations,
			Description: "Stop one running project process by the id project_status or run_command returned.",
			InputSchema: toolSchema(map[string]any{"id": intArg("Process id")}, "id")},
		readToolDef{Name: "verify_app", Annotations: checkAnnotations,
			Description: "Verify the running app: health check plus a self-cleaning CRUD smoke cycle (create, list, toggle, rename, delete a marked item, confirm gone) against its API. Use after starting the app; a pass is verification evidence and closes matching plan items. Localhost only.",
			InputSchema: toolSchema(map[string]any{
				"url":            stringArg("Localhost app URL, for example http://localhost:3000"),
				"collectionPath": stringArg("Optional API collection path, default discover /api/todos, /api/items, /api/tasks"),
				"crud":           boolArgSchema("Run the CRUD cycle, default true; false is health only"),
			}, "url")},
		readToolDef{Name: "monitor_health", Annotations: checkAnnotations,
			Description: "Check whether the user's app answers on a localhost URL (Monitor). Only localhost-style hosts are polled.",
			InputSchema: toolSchema(map[string]any{"url": stringArg("Localhost URL, for example http://localhost:5173")}, "url")},
		readToolDef{Name: "list_checkpoints", Annotations: checkAnnotations,
			Description: "List checkpoints for this project, newest last. Restore undoes everything since one.",
			InputSchema: toolSchema(map[string]any{})},
		readToolDef{Name: "restore_checkpoint", Annotations: destructiveAnnotations,
			Description: "Restore the project to one checkpoint by id, undoing changes made since it.",
			InputSchema: toolSchema(map[string]any{"id": stringArg("Checkpoint id")}, "id")},
		readToolDef{Name: "git_status", Annotations: checkAnnotations,
			Description: "Git status for the project: branch, staged/unstaged/untracked files, branches, recent log. Local only; there are no remote, push, or pull tools and no credentials are used.",
			InputSchema: toolSchema(map[string]any{})},
		readToolDef{Name: "git_diff", Annotations: checkAnnotations,
			Description: "Unified diff for one project file: working tree by default, staged index with staged true. Untracked files diff against empty.",
			InputSchema: toolSchema(map[string]any{
				"path":   pathArg,
				"staged": boolArgSchema("Diff the staged index instead of the working tree"),
			}, "path")},
		readToolDef{Name: "git_log", Annotations: checkAnnotations,
			Description: "Recent Git commits for the project (hash, author, date, subject).",
			InputSchema: toolSchema(map[string]any{
				"limit": intArg("How many commits, default 30, max 100"),
			})},
		readToolDef{Name: "file_history", Annotations: checkAnnotations,
			Description: "Timeline snapshots Codecelot saved for one file (on save and before agent writes), newest first. With id, returns that snapshot's diff against the current file. Restoring is a user action in the History tab.",
			InputSchema: toolSchema(map[string]any{
				"path": pathArg,
				"id":   stringArg("Optional snapshot id from a previous file_history call"),
			}, "path")},
		readToolDef{Name: "git_stage", Annotations: writeAnnotations,
			Description: "Stage project files for the next commit (git add). Secret files are refused.",
			InputSchema: toolSchema(map[string]any{
				"paths": stringListSchema("Project-relative file paths to stage"),
			}, "paths")},
		readToolDef{Name: "git_unstage", Annotations: writeAnnotations,
			Description: "Unstage project files, keeping their working-tree content (git restore --staged).",
			InputSchema: toolSchema(map[string]any{
				"paths": stringListSchema("Project-relative file paths to unstage"),
			}, "paths")},
		readToolDef{Name: "git_commit", Annotations: writeAnnotations,
			Description: "Commit the staged files with a message. Hooks and signing are not run. Identity comes from authorName/authorEmail or the repo's local git config; no credentials, no push.",
			InputSchema: toolSchema(map[string]any{
				"message":     stringArg("Commit message"),
				"authorName":  stringArg("Commit author name, when the repo has none configured"),
				"authorEmail": stringArg("Commit author email, when the repo has none configured"),
			}, "message")},
		readToolDef{Name: "git_branch", Annotations: writeAnnotations,
			Description: "Create a branch, or switch to an existing one. Give name plus create true to create (and switch with switch true), or name alone to switch. Git refuses a switch that would overwrite local changes.",
			InputSchema: toolSchema(map[string]any{
				"name":   stringArg("Branch name"),
				"create": boolArgSchema("Create the branch"),
				"switch": boolArgSchema("Switch to it after creating"),
			}, "name")},
		readToolDef{Name: "list_skills", Annotations: checkAnnotations,
			Description: "List the project's agent skills with whether each is enabled for loading. Four bundled skills always appear as virtual entries (CODECELOT.md editor skill, RULE.md rules skill, TDD.md tests-and-rules-first skill, and TEACHER.md teacher-mode skill, which is off by default and only loads while teacher mode is on; bundled true, written false; read_file cannot open them — their text is already in your instructions when enabled). A written file with the same name is its customized copy (copy true, same group); bundled and copy never load together. Other written files (SKILLS.md, AGENTS.md, CLAUDE.md, Cursor rules, Copilot instructions, skills/*.md) can be read with read_file. The user toggles loading in the Skills tab.",
			InputSchema: toolSchema(map[string]any{})},
		readToolDef{Name: "propose_skill_change", Annotations: writeAnnotations,
			Description: "Propose an improvement to one agent skill file for the user to Accept or Reject in chat, with a diff. Path must be a skill file (CODECELOT.md, RULE.md, TDD.md, TEACHER.md, SKILLS.md, AGENTS.md, CLAUDE.md, .cursor/rules/*.md, .github/muse-instructions.md, skills/*.md). Nothing is written until the user accepts; accepting takes a checkpoint first. Use path+content or path+oldText+newText.",
			InputSchema: toolSchema(map[string]any{
				"title":       stringArg("Short title for the improvement"),
				"path":        pathArg,
				"content":     stringArg("Complete new skill file content"),
				"oldText":     stringArg("Exact existing text to replace"),
				"newText":     stringArg("Text that replaces oldText"),
				"description": stringArg("What the improvement does and why"),
			}, "path")},
		readToolDef{Name: "set_plan", Annotations: checkAnnotations,
			Description: "Record the plan for this task BEFORE changing anything: one item per part of the user's request (for a todo app: add, edit, delete, toggle done, list rendering, persistence, tests). The server keeps the plan; every write/check result reports what remains, and the turn cannot finish cleanly with open items. A small fix gets a one-item plan. Re-call to replace the plan when the request changes.",
			InputSchema: toolSchema(map[string]any{
				"items": map[string]any{"type": "array", "description": "Plan items, strings or {id, text}", "items": map[string]any{}},
			}, "items")},
		readToolDef{Name: "update_plan", Annotations: checkAnnotations,
			Description: "Move one plan item to todo, doing, done, or blocked. Done requires evidence naming what proves it (the check that ran and its result, the file, observed behaviour); blocked requires the exact blocker. Update items as you finish each part, not all at the end.",
			InputSchema: toolSchema(map[string]any{
				"id": stringArg("Plan item id from set_plan"), "status": stringArg("todo, doing, done, or blocked"),
				"evidence": stringArg("Required for done/blocked: what proves it, or the blocker"),
			}, "id", "status")},
		readToolDef{Name: "git_init", Annotations: writeAnnotations,
			Description: "Start a Git repository in the project folder (git init -b main), when it is not in one yet.",
			InputSchema: toolSchema(map[string]any{})},
	)
	for index := range defs {
		defs[index].Permission = toolClass[defs[index].Name]
	}
	return defs
}

func isAgentTool(name string) bool {
	_, ok := toolClass[name]
	return ok
}

// --- permission table -------------------------------------------------------

func (config serverConfig) permissionsPath() string {
	dir := config.configDir
	if dir == "" {
		dir = configDirPath()
	}
	return filepath.Join(dir, "agent-permissions.json")
}

type agentContextKey string

const agentIDContextKey agentContextKey = "agentID"

func withAgentID(ctx context.Context, agentID string) context.Context {
	if agentID == "" {
		return ctx
	}
	return context.WithValue(ctx, agentIDContextKey, agentID)
}

func agentIDFromContext(ctx context.Context) string {
	agentID, _ := ctx.Value(agentIDContextKey).(string)
	return agentID
}

type permissionsFile struct {
	Permissions map[string]string            `json:"permissions"`
	Agents      map[string]map[string]string `json:"agents,omitempty"`
}

func (config serverConfig) readPermissionsFile() permissionsFile {
	data, err := os.ReadFile(config.permissionsPath())
	if err != nil {
		return permissionsFile{}
	}
	var file permissionsFile
	if json.Unmarshal(data, &file) != nil {
		return permissionsFile{}
	}
	return file
}

// loadPermissions reads the saved table over the defaults. A missing or
// unreadable file means defaults; bad values never widen access.
func (config serverConfig) loadPermissions() map[string]string {
	return config.loadPermissionsFor("")
}

func (config serverConfig) loadPermissionsFor(agentID string) map[string]string {
	permissions := defaultPermissions()
	if config.headless {
		// Operator-set env table wins over any saved UI table: the
		// swarm's boundary is what was launched, not what a browser
		// session once clicked.
		for class, mode := range config.headlessPermissions {
			permissions[class] = mode
		}
		if len(config.headlessPermissions) > 0 {
			return permissions
		}
	}
	file := config.readPermissionsFile()
	for class, mode := range file.Permissions {
		if _, known := permissions[class]; known && validPermissionMode(mode) {
			permissions[class] = mode
		}
	}
	for class, mode := range file.Agents[agentID] {
		if _, known := permissions[class]; known && validPermissionMode(mode) {
			permissions[class] = mode
		}
	}
	return permissions
}

func validPermissionMode(mode string) bool {
	return mode == "allow" || mode == "ask" || mode == "deny"
}

func (config serverConfig) savePermissions(permissions map[string]string) error {
	return config.savePermissionsFor("", permissions)
}

func (config serverConfig) savePermissionsFor(agentID string, permissions map[string]string) error {
	path := config.permissionsPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	file := config.readPermissionsFile()
	if agentID == "" {
		file.Permissions = permissions
	} else {
		if file.Agents == nil {
			file.Agents = map[string]map[string]string{}
		}
		file.Agents[agentID] = permissions
	}
	data, err := json.MarshalIndent(file, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, append(data, '\n'), 0o600)
}

func permissionsView(permissions map[string]string) map[string]any {
	classes := []map[string]any{}
	for _, class := range permissionClasses {
		row := map[string]any{}
		for key, value := range class {
			row[key] = value
		}
		row["mode"] = permissions[class["id"].(string)]
		classes = append(classes, row)
	}
	return map[string]any{"permissions": permissions, "classes": classes}
}

func (config serverConfig) handlePermissions(response http.ResponseWriter, request *http.Request) {
	writeJSON(response, http.StatusOK, permissionsView(config.loadPermissionsFor(request.URL.Query().Get("agentId"))))
}

func (config serverConfig) handleSavePermissions(response http.ResponseWriter, request *http.Request) {
	var body struct {
		AgentID     string            `json:"agentId"`
		Permissions map[string]string `json:"permissions"`
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	permissions := config.loadPermissionsFor(body.AgentID)
	for class, mode := range body.Permissions {
		if _, known := permissions[class]; !known {
			writeError(response, http.StatusBadRequest, fmt.Errorf("unknown permission class %q", class))
			return
		}
		if !validPermissionMode(mode) {
			writeError(response, http.StatusBadRequest, fmt.Errorf("permission for %s must be allow, ask, or deny", class))
			return
		}
		permissions[class] = mode
	}
	if err := config.savePermissionsFor(body.AgentID, permissions); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	// A changed table ends earlier "allow for this session" grants, so
	// the new setting is the one that decides the next call.
	agentToolState.clearSessionGrants()
	writeJSON(response, http.StatusOK, permissionsView(permissions))
}

// --- approvals, browser jobs, tool events -----------------------------------
// In-memory on purpose: an approval or job only matters while the agent
// turn that asked for it is still waiting.

var (
	approvalTimeout   = 9 * time.Minute
	browserJobTimeout = 3 * time.Minute
)

type approvalRequest struct {
	ID        int64  `json:"id"`
	Project   string `json:"project"`
	Tool      string `json:"tool"`
	Class     string `json:"class"`
	Summary   string `json:"summary"`
	Detail    string `json:"detail,omitempty"`
	Diff      string `json:"diff,omitempty"`
	CreatedAt string `json:"createdAt"`
	done      chan struct{}
	decision  string
	key       string
	waiters   int
}

type browserJob struct {
	ID        int64          `json:"id"`
	Project   string         `json:"project"`
	Tool      string         `json:"tool"`
	Arguments map[string]any `json:"arguments"`
	CreatedAt string         `json:"createdAt"`
	outcome   chan jobOutcome
}

type jobOutcome struct {
	result readToolResult
	err    error
}

type toolEvent struct {
	ID         int64      `json:"id"`
	Project    string     `json:"project"`
	Tool       string     `json:"tool"`
	Summary    string     `json:"summary"`
	Blocks     []blockRef `json:"blocks,omitempty"`
	Files      []string   `json:"files,omitempty"`
	Edited     bool       `json:"edited,omitempty"`
	Checkpoint any        `json:"checkpoint,omitempty"`
	Diff       string     `json:"diff,omitempty"`
	Proposal   *proposal  `json:"proposal,omitempty"`
	CreatedAt  string     `json:"createdAt"`
}

type agentToolsState struct {
	mu            sync.Mutex
	nextID        int64
	approvals     map[int64]*approvalRequest
	approvalByKey map[string]*approvalRequest
	jobs          map[int64]*browserJob
	events        []toolEvent
	sessionGrants map[string]bool
}

var agentToolState = &agentToolsState{
	approvals:     map[int64]*approvalRequest{},
	approvalByKey: map[string]*approvalRequest{},
	jobs:          map[int64]*browserJob{},
	sessionGrants: map[string]bool{},
}

func (state *agentToolsState) clearSessionGrants() {
	state.mu.Lock()
	defer state.mu.Unlock()
	state.sessionGrants = map[string]bool{}
}

// resetAgentToolState clears pending state; tests use it between cases.
func resetAgentToolState() {
	agentToolState.mu.Lock()
	defer agentToolState.mu.Unlock()
	agentToolState.approvals = map[int64]*approvalRequest{}
	agentToolState.approvalByKey = map[string]*approvalRequest{}
	agentToolState.jobs = map[int64]*browserJob{}
	agentToolState.events = nil
	agentToolState.sessionGrants = map[string]bool{}
}

// getApproval copies one pending request, for approval surfaces
// (the editor UI, Discord buttons) to describe what they decided.
func getApproval(id int64) (approvalRequest, bool) {
	agentToolState.mu.Lock()
	defer agentToolState.mu.Unlock()
	item, ok := agentToolState.approvals[id]
	if !ok {
		return approvalRequest{}, false
	}
	return *item, true
}

// decideApproval records the first decision for one request and wakes
// its waiters. Later decisions lose: the prompt is already answered.
func decideApproval(id int64, decision string) bool {
	agentToolState.mu.Lock()
	defer agentToolState.mu.Unlock()
	item, ok := agentToolState.approvals[id]
	if !ok || item.decision != "" {
		return false
	}
	item.decision = decision
	if decision == "allow_session" {
		agentToolState.sessionGrants[item.Project+"|"+item.Class] = true
	}
	delete(agentToolState.approvals, item.ID)
	delete(agentToolState.approvalByKey, item.key)
	close(item.done)
	return true
}

// checkPermission applies the table for one call. Allow passes, deny
// refuses plainly, ask pauses until the user answers in the UI or on
// Discord (or a session grant from an earlier answer covers this
// class and project). Headless without a Discord approval surface
// still refuses ask: nobody can answer it.
func (config serverConfig) checkPermission(ctx context.Context, project, tool, class, summary, detail, diff string) error {
	mode := config.loadPermissionsFor(agentIDFromContext(ctx))[class]
	if mode == "allow" {
		return nil
	}
	if mode == "deny" {
		recordPermissionDenied(project, class, tool+" ("+summary+")")
		return fmt.Errorf("refused: %s tools are set to deny in Settings ▸ Agent ▸ Tool permissions, so %s did not run. "+
			"This is terminal: do not retry it or find another route to the same result; "+
			"mark the plan item blocked with this refusal as evidence, finish independent parts, and report the blocker", class, tool)
	}
	notify := approvalNotifierFromContext(ctx)
	if config.headless {
		if config.headlessAsk == "allow" {
			return nil
		}
		discordCanAnswer := config.discord &&
			(notify != nil || config.discordApprovalChannelID != "")
		if !discordCanAnswer {
			recordPermissionDenied(project, class, tool+" ("+summary+")")
			return fmt.Errorf("refused: %s tools are set to ask, and headless mode has no UI to answer, so %s did not run. Set CODECELOT_HEADLESS_PERMISSIONS=%s=allow, CODECELOT_HEADLESS_ASK=allow to treat ask as allow, or run Discord mode with CODECELOT_DISCORD_APPROVAL_CHANNEL_ID so a human can approve there", class, tool, class)
		}
	}
	grantKey := project + "|" + class
	// Identical pending requests share one prompt. A model asking
	// four times to stop the same process must not make the user
	// answer four identical approvals.
	key := strings.Join([]string{project, tool, class, summary, detail, capText(diff, 20000)}, "\x00")
	agentToolState.mu.Lock()
	if agentToolState.sessionGrants[grantKey] {
		agentToolState.mu.Unlock()
		return nil
	}
	if agentToolState.approvalByKey == nil {
		agentToolState.approvalByKey = map[string]*approvalRequest{}
	}
	request := agentToolState.approvalByKey[key]
	created := request == nil
	if created {
		agentToolState.nextID++
		request = &approvalRequest{
			ID: agentToolState.nextID, Project: project, Tool: tool, Class: class,
			Summary: summary, Detail: detail, Diff: capText(diff, 20000),
			CreatedAt: time.Now().UTC().Format(time.RFC3339),
			done:      make(chan struct{}), key: key,
		}
		agentToolState.approvals[request.ID] = request
		agentToolState.approvalByKey[key] = request
	}
	request.waiters++
	agentToolState.mu.Unlock()
	if created {
		// Post the prompt where a human can answer: the Discord
		// command's private follow-up, else the approval channel.
		// The editor UI polls pending approvals, so it needs none.
		post := notify
		if post == nil && config.discord && config.discordApprovalChannelID != "" {
			post = config.postDiscordApproval
		}
		if post != nil {
			if err := post(ctx, request); err != nil {
				decideApproval(request.ID, "deny")
				return fmt.Errorf("refused: the approval prompt could not be posted, so %s did not run (%v)", tool, err)
			}
		}
	}
	leave := func() {
		agentToolState.mu.Lock()
		request.waiters--
		if request.waiters <= 0 && request.decision == "" {
			delete(agentToolState.approvals, request.ID)
			delete(agentToolState.approvalByKey, request.key)
		}
		agentToolState.mu.Unlock()
	}
	select {
	case <-request.done:
		agentToolState.mu.Lock()
		decision := request.decision
		agentToolState.mu.Unlock()
		switch decision {
		case "allow_once", "allow_session":
			clearPermissionDenied(project, class)
			return nil
		default:
			recordPermissionDenied(project, class, tool+" ("+summary+")")
			return fmt.Errorf("refused: the user denied %s (%s). "+
				"This is terminal: do not retry it or find another route to the same result; "+
				"mark the plan item blocked with this denial as evidence, finish independent parts, and report the blocker", tool, summary)
		}
	case <-ctx.Done():
		leave()
		return fmt.Errorf("%s was cancelled while waiting for permission", tool)
	case <-time.After(approvalTimeout):
		leave()
		recordPermissionDenied(project, class, tool+" ("+summary+")")
		return fmt.Errorf("refused: nobody answered the permission prompt for %s in time, so it did not run. "+
			"Mark the plan item blocked with this as evidence and report the blocker instead of retrying", tool)
	}
}

func capText(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	return text[:limit] + "\n[trimmed]"
}

func (config serverConfig) handleApprovals(response http.ResponseWriter, request *http.Request) {
	project := request.URL.Query().Get("project")
	agentToolState.mu.Lock()
	approvals := []*approvalRequest{}
	for _, item := range agentToolState.approvals {
		if project == "" || item.Project == project {
			approvals = append(approvals, item)
		}
	}
	agentToolState.mu.Unlock()
	sort.Slice(approvals, func(left, right int) bool { return approvals[left].ID < approvals[right].ID })
	writeJSON(response, http.StatusOK, map[string]any{"approvals": approvals})
}

func (config serverConfig) handleApprovalDecision(response http.ResponseWriter, request *http.Request) {
	id, err := strconv.ParseInt(request.PathValue("id"), 10, 64)
	if err != nil {
		writeError(response, http.StatusBadRequest, errors.New("bad approval id"))
		return
	}
	var body struct {
		Decision string `json:"decision"`
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if body.Decision != "allow_once" && body.Decision != "allow_session" && body.Decision != "deny" {
		writeError(response, http.StatusBadRequest, errors.New("decision must be allow_once, allow_session, or deny"))
		return
	}
	if !decideApproval(id, body.Decision) {
		writeError(response, http.StatusNotFound, errors.New("that approval is no longer waiting"))
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"ok": true})
}

// handlePermissionCheck lets the sidecar ask the same table about a
// native harness tool call, so one setting governs both routes.
func (config serverConfig) handlePermissionCheck(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Project string `json:"project"`
		Tool    string `json:"tool"`
		Class   string `json:"class"`
		Summary string `json:"summary"`
		Detail  string `json:"detail"`
		Diff    string `json:"diff"`
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if _, known := defaultPermissions()[body.Class]; !known {
		writeError(response, http.StatusBadRequest, fmt.Errorf("unknown permission class %q", body.Class))
		return
	}
	if body.Project == "" || body.Summary == "" {
		writeError(response, http.StatusBadRequest, errors.New("project and summary are required"))
		return
	}
	if body.Class == "runProject" {
		if reason := destructiveShellReason(body.Summary+" "+body.Detail, nil); reason != "" {
			body.Class = "destructive"
			body.Detail = strings.TrimSpace(body.Detail + " Destructive command: " + reason + ".")
		}
	}
	err := config.checkPermission(request.Context(), body.Project, body.Tool, body.Class, body.Summary, body.Detail, body.Diff)
	if err != nil {
		writeJSON(response, http.StatusOK, map[string]any{"allowed": false, "reason": err.Error()})
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"allowed": true})
}

// runBrowserJob hands one check tool to the open editor, which runs it
// with the same runner the tabs use, and waits for its result.
func (config serverConfig) runBrowserJob(ctx context.Context, project, tool string, args map[string]any) (readToolResult, error) {
	if config.headless {
		if tool == "run_native_tests" {
			projectRoot, err := resolveProjectRoot(config.workspaceRoot, project)
			if err != nil {
				return readToolResult{}, err
			}
			return config.runHeadlessNativeTests(ctx, project, projectRoot, args)
		}
		return readToolResult{}, fmt.Errorf(
			"%s needs the open editor and does not run in headless mode. Verify headless with run_native_tests (list_native_tests names the suite) and verify_app, or open the %s project in Codecelot",
			tool, project)
	}
	agentToolState.mu.Lock()
	agentToolState.nextID++
	job := &browserJob{
		ID: agentToolState.nextID, Project: project, Tool: tool, Arguments: args,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
		outcome:   make(chan jobOutcome, 1),
	}
	agentToolState.jobs[job.ID] = job
	agentToolState.mu.Unlock()
	defer func() {
		agentToolState.mu.Lock()
		delete(agentToolState.jobs, job.ID)
		agentToolState.mu.Unlock()
	}()
	timeout := browserJobTimeout
	if tool == "run_native_tests" {
		// Native suites get the full command window plus pickup time.
		timeout = browserJobTimeout + 4*time.Minute
	}
	select {
	case outcome := <-job.outcome:
		return outcome.result, outcome.err
	case <-ctx.Done():
		return readToolResult{}, fmt.Errorf("%s was cancelled while waiting for the editor", tool)
	case <-time.After(timeout):
		return readToolResult{}, fmt.Errorf("%s did not run: the editor did not pick it up. Open the %s project in Codecelot and try again", tool, project)
	}
}

func (config serverConfig) handleToolJobs(response http.ResponseWriter, request *http.Request) {
	project := request.URL.Query().Get("project")
	agentToolState.mu.Lock()
	jobs := []*browserJob{}
	for _, job := range agentToolState.jobs {
		if project == "" || job.Project == project {
			jobs = append(jobs, job)
		}
	}
	agentToolState.mu.Unlock()
	sort.Slice(jobs, func(left, right int) bool { return jobs[left].ID < jobs[right].ID })
	writeJSON(response, http.StatusOK, map[string]any{"jobs": jobs})
}

// decodeToolJSONBody reads one tool-boundary JSON body, capped higher
// than provider bodies because file content rides through it.
func decodeToolJSONBody(request *http.Request, target any) error {
	data, err := io.ReadAll(io.LimitReader(request.Body, 4<<20))
	if err != nil {
		return err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return errors.New("empty request")
	}
	return json.Unmarshal(data, target)
}

func (config serverConfig) handleToolJobResult(response http.ResponseWriter, request *http.Request) {
	id, err := strconv.ParseInt(request.PathValue("id"), 10, 64)
	if err != nil {
		writeError(response, http.StatusBadRequest, errors.New("bad job id"))
		return
	}
	var body struct {
		Result *readToolResult `json:"result"`
		Error  string          `json:"error"`
	}
	if err := decodeToolJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	agentToolState.mu.Lock()
	job, ok := agentToolState.jobs[id]
	agentToolState.mu.Unlock()
	if !ok {
		writeError(response, http.StatusNotFound, errors.New("that job is no longer waiting"))
		return
	}
	outcome := jobOutcome{}
	if body.Error != "" {
		outcome.err = errors.New(body.Error)
	} else if body.Result != nil {
		outcome.result = *body.Result
		outcome.result.Tool = job.Tool
		if outcome.result.Summary == "" {
			outcome.result.Summary = job.Tool + " finished"
		}
	} else {
		writeError(response, http.StatusBadRequest, errors.New("give a result or an error"))
		return
	}
	select {
	case job.outcome <- outcome:
	default:
	}
	writeJSON(response, http.StatusOK, map[string]any{"ok": true})
}

// recordToolEvent stores one finished call for the UI poll: graph
// lighting, file reload after harness writes, proposal cards.
func recordToolEvent(project string, result readToolResult) int64 {
	agentToolState.mu.Lock()
	defer agentToolState.mu.Unlock()
	agentToolState.nextID++
	event := toolEvent{
		ID: agentToolState.nextID, Project: project, Tool: result.Tool,
		Summary: result.Summary, Blocks: result.Blocks, Files: result.Files,
		Edited: result.Edited, Checkpoint: result.Checkpoint,
		Diff: capText(result.Diff, 20000), Proposal: result.Proposal,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	agentToolState.events = append(agentToolState.events, event)
	if len(agentToolState.events) > 200 {
		agentToolState.events = agentToolState.events[len(agentToolState.events)-200:]
	}
	return event.ID
}

func (config serverConfig) handleToolEvents(response http.ResponseWriter, request *http.Request) {
	project := request.URL.Query().Get("project")
	since, _ := strconv.ParseInt(request.URL.Query().Get("since"), 10, 64)
	agentToolState.mu.Lock()
	events := []toolEvent{}
	latest := since
	for _, event := range agentToolState.events {
		if event.ID > latest {
			latest = event.ID
		}
		if event.ID > since && (project == "" || event.Project == project) {
			events = append(events, event)
		}
	}
	agentToolState.mu.Unlock()
	writeJSON(response, http.StatusOK, map[string]any{"events": events, "latest": latest})
}

// --- unified diff -----------------------------------------------------------
// Line diff with three context lines, shared by proposal cards, approval
// prompts, write results, and checkpoint diffs. Common prefix/suffix are
// trimmed first; the middle uses a longest-common-subsequence table with a
// size cap, past which the middle reads as one replace block.

func splitDiffLines(text string) []string {
	if text == "" {
		return []string{}
	}
	lines := strings.Split(text, "\n")
	if lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return lines
}

type diffLine struct {
	kind string // " ", "-", "+"
	text string
}

func diffMiddle(oldLines, newLines []string) []diffLine {
	if len(oldLines)*len(newLines) > 640000 {
		out := []diffLine{}
		for _, line := range oldLines {
			out = append(out, diffLine{"-", line})
		}
		for _, line := range newLines {
			out = append(out, diffLine{"+", line})
		}
		return out
	}
	// lengths[i][j] = LCS length of oldLines[i:] and newLines[j:].
	lengths := make([][]int, len(oldLines)+1)
	for index := range lengths {
		lengths[index] = make([]int, len(newLines)+1)
	}
	for i := len(oldLines) - 1; i >= 0; i-- {
		for j := len(newLines) - 1; j >= 0; j-- {
			if oldLines[i] == newLines[j] {
				lengths[i][j] = lengths[i+1][j+1] + 1
			} else if lengths[i+1][j] >= lengths[i][j+1] {
				lengths[i][j] = lengths[i+1][j]
			} else {
				lengths[i][j] = lengths[i][j+1]
			}
		}
	}
	out := []diffLine{}
	i, j := 0, 0
	for i < len(oldLines) && j < len(newLines) {
		switch {
		case oldLines[i] == newLines[j]:
			out = append(out, diffLine{" ", oldLines[i]})
			i++
			j++
		case lengths[i+1][j] >= lengths[i][j+1]:
			out = append(out, diffLine{"-", oldLines[i]})
			i++
		default:
			out = append(out, diffLine{"+", newLines[j]})
			j++
		}
	}
	for ; i < len(oldLines); i++ {
		out = append(out, diffLine{"-", oldLines[i]})
	}
	for ; j < len(newLines); j++ {
		out = append(out, diffLine{"+", newLines[j]})
	}
	return out
}

// unifiedDiff renders old -> new for one path. Empty when identical.
func unifiedDiff(path, oldText, newText string) string {
	if oldText == newText {
		return ""
	}
	oldLines := splitDiffLines(oldText)
	newLines := splitDiffLines(newText)
	prefix := 0
	for prefix < len(oldLines) && prefix < len(newLines) && oldLines[prefix] == newLines[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < len(oldLines)-prefix && suffix < len(newLines)-prefix &&
		oldLines[len(oldLines)-1-suffix] == newLines[len(newLines)-1-suffix] {
		suffix++
	}
	lines := []diffLine{}
	for _, line := range oldLines[:prefix] {
		lines = append(lines, diffLine{" ", line})
	}
	lines = append(lines, diffMiddle(
		oldLines[prefix:len(oldLines)-suffix],
		newLines[prefix:len(newLines)-suffix],
	)...)
	for _, line := range oldLines[len(oldLines)-suffix:] {
		lines = append(lines, diffLine{" ", line})
	}
	// Group into hunks: changed lines plus three context lines each side,
	// merging hunks whose context would touch.
	const contextLines = 3
	type hunk struct{ start, end int }
	hunks := []hunk{}
	for index, line := range lines {
		if line.kind == " " {
			continue
		}
		start := index - contextLines
		if start < 0 {
			start = 0
		}
		end := index + contextLines + 1
		if end > len(lines) {
			end = len(lines)
		}
		if len(hunks) > 0 && start <= hunks[len(hunks)-1].end {
			if end > hunks[len(hunks)-1].end {
				hunks[len(hunks)-1].end = end
			}
		} else {
			hunks = append(hunks, hunk{start, end})
		}
	}
	var out strings.Builder
	fmt.Fprintf(&out, "--- a/%s\n+++ b/%s\n", path, path)
	oldNumber, newNumber := 1, 1
	position := 0
	for _, item := range hunks {
		for position < item.start {
			if lines[position].kind != "+" {
				oldNumber++
			}
			if lines[position].kind != "-" {
				newNumber++
			}
			position++
		}
		oldCount, newCount := 0, 0
		for _, line := range lines[item.start:item.end] {
			if line.kind != "+" {
				oldCount++
			}
			if line.kind != "-" {
				newCount++
			}
		}
		fmt.Fprintf(&out, "@@ -%d,%d +%d,%d @@\n", oldNumber, oldCount, newNumber, newCount)
		for position < item.end {
			line := lines[position]
			out.WriteString(line.kind + line.text + "\n")
			if line.kind != "+" {
				oldNumber++
			}
			if line.kind != "-" {
				newNumber++
			}
			position++
		}
	}
	return capText(out.String(), 120000)
}

// --- guarded file changes ---------------------------------------------------

// protectedToolPath refuses paths no write tool may touch: secret files,
// VCS and Codecelot metadata, dependency folders.
func protectedToolPath(path string) error {
	clean := filepath.ToSlash(filepath.Clean("/" + strings.ReplaceAll(path, "\\", "/")))
	clean = strings.TrimPrefix(clean, "/")
	if clean == "" || clean == "." {
		return errors.New("missing file path")
	}
	if secretFileName(clean) {
		return fmt.Errorf("refused: %s looks like a secret file; agent tools never read or write those", clean)
	}
	for _, segment := range strings.Split(clean, "/") {
		if segment == ".git" || segment == ".codecelot" || segment == "node_modules" {
			return fmt.Errorf("refused: agent tools do not write inside %s", segment)
		}
	}
	return nil
}

func rawArgString(args map[string]any, key string) (string, bool) {
	value, ok := args[key].(string)
	return value, ok
}

func argBool(args map[string]any, key string) bool {
	value, _ := args[key].(bool)
	return value
}

func argStringList(args map[string]any, key string) []string {
	raw, ok := args[key].([]any)
	if !ok {
		return nil
	}
	out := []string{}
	for _, item := range raw {
		text, ok := item.(string)
		if !ok || text == "" {
			return nil
		}
		out = append(out, text)
	}
	return out
}

// fileChange is one prepared whole-file result plus what it replaces.
type fileChange struct {
	path    string
	oldText string
	newText string
	exists  bool
	diff    string
	note    string // how the edit matched, when not plain exact
}

// readChangeTarget loads the current file, or reports it missing.
func readChangeTarget(projectRoot, path string) (string, bool, error) {
	if err := protectedToolPath(path); err != nil {
		return "", false, err
	}
	absolute, err := resolveProjectPath(projectRoot, path)
	if err != nil {
		return "", false, err
	}
	// The resolved target counts too: a symlink to .env is a secret
	// file whatever the link itself is called.
	if secretFileName(absolute) {
		return "", false, fmt.Errorf("refused: %s looks like a secret file; agent tools never read or write those", path)
	}
	content, err := readLimitedFile(absolute)
	if errors.Is(err, fs.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if bytes.ContainsRune(content, '\x00') {
		return "", false, fmt.Errorf("%s looks like a binary file; agent tools only edit text", path)
	}
	return string(content), true, nil
}

func checkNewText(path, text string) error {
	if len(text) > maxFileBytes {
		return fmt.Errorf("refused: new content for %s is larger than the 2 MiB editor limit", path)
	}
	if strings.ContainsRune(text, '\x00') {
		return fmt.Errorf("refused: new content for %s contains binary bytes", path)
	}
	return nil
}

// editChange computes an exact-text replacement.
func editChange(projectRoot string, args map[string]any) (fileChange, error) {
	path := argString(args, "path")
	if path == "" {
		path = argString(args, "file")
	}
	oldText, hasOld := rawArgString(args, "oldText")
	newText, hasNew := rawArgString(args, "newText")
	if !hasNew {
		// Models mix the proposal shape into edits (mode:"edit",
		// newCode instead of newText); accept the alias instead of
		// failing a correct fix and bouncing the turn.
		newText, hasNew = rawArgString(args, "newCode")
	}
	insertAfter, _ := rawArgString(args, "insertAfter")
	insertBefore, _ := rawArgString(args, "insertBefore")
	if path == "" || !hasNew || (oldText == "" && insertAfter == "" && insertBefore == "") {
		return fileChange{}, errors.New("edit needs path, newText, and oldText or insertAfter/insertBefore anchor")
	}
	_ = hasOld
	current, exists, err := readChangeTarget(projectRoot, path)
	if err != nil {
		return fileChange{}, err
	}
	if !exists {
		return fileChange{}, fmt.Errorf("%s does not exist yet; use write_file to create it", path)
	}
	expected := argInt(args, "expectedOccurrences", 1, 1, 1000)
	before, _ := rawArgString(args, "contextBefore")
	after, _ := rawArgString(args, "contextAfter")
	var next, note string
	if insertAfter != "" || insertBefore != "" {
		anchor := insertAfter
		if anchor == "" {
			anchor = insertBefore
		}
		if strings.Count(current, anchor) != 1 {
			return fileChange{}, fmt.Errorf("insert anchor occurs %d times in %s, expected exactly 1; copy exact anchor text from read_file", strings.Count(current, anchor), path)
		}
		if insertAfter != "" {
			next = strings.Replace(current, anchor, anchor+"\n"+newText, 1)
		} else {
			next = strings.Replace(current, anchor, newText+"\n"+anchor, 1)
		}
		note = "Inserted at anchor; no oldText match needed."
	} else {
		next, note, err = resolveEdit(current, path, oldText, newText, expected, before, after)
	}
	if err != nil {
		return fileChange{}, err
	}
	if err := checkNewText(path, next); err != nil {
		return fileChange{}, err
	}
	if err := validateTestPlacementChange(projectRoot, path, addedLines(oldText, newText), next); err != nil {
		return fileChange{}, err
	}
	return fileChange{path: path, oldText: current, newText: next, exists: true,
		diff: unifiedDiff(path, current, next), note: note}, nil
}

// wholeFileChange computes a write_file / content replacement.
func wholeFileChange(projectRoot string, args map[string]any) (fileChange, error) {
	path := argString(args, "path")
	if path == "" {
		path = argString(args, "file")
	}
	content, hasContent := rawArgString(args, "content")
	if !hasContent {
		content, hasContent = rawArgString(args, "newCode")
	}
	if path == "" || !hasContent {
		return fileChange{}, errors.New("write needs path and content")
	}
	if err := checkNewText(path, content); err != nil {
		return fileChange{}, err
	}
	current, exists, err := readChangeTarget(projectRoot, path)
	if err != nil {
		return fileChange{}, err
	}
	if exists && argBool(args, "createOnly") {
		return fileChange{}, fmt.Errorf("%s already exists and createOnly was set", path)
	}
	if err := validateTestPlacementChange(projectRoot, path, addedLines(current, content), content); err != nil {
		return fileChange{}, err
	}
	return fileChange{path: path, oldText: current, newText: content, exists: exists,
		diff: unifiedDiff(path, current, content)}, nil
}

// appendToText mirrors the editor: Vue/Svelte code lands inside the last
// script section, never after the closing tag.
func appendToText(path, current, code string) string {
	trimmed := strings.TrimRight(code, "\n")
	if strings.HasSuffix(path, ".vue") || strings.HasSuffix(path, ".svelte") {
		if index := strings.LastIndex(current, "</script>"); index >= 0 {
			before := current[:index]
			separator := "\n\n"
			if strings.HasSuffix(before, "\n\n") {
				separator = ""
			} else if strings.HasSuffix(before, "\n") {
				separator = "\n"
			}
			return before + separator + trimmed + "\n" + current[index:]
		}
	}
	separator := ""
	switch {
	case current == "":
	case strings.HasSuffix(current, "\n\n"):
	case strings.HasSuffix(current, "\n"):
		separator = "\n"
	default:
		separator = "\n\n"
	}
	return current + separator + trimmed + "\n"
}

// proposalChange computes the whole-file result of a proposal-shaped
// change (append / replace / file) and the proposal object itself.
func proposalChange(projectRoot string, args map[string]any) (fileChange, proposal, error) {
	path := argString(args, "file")
	if path == "" {
		path = argString(args, "path")
	}
	newCode, hasCode := rawArgString(args, "newCode")
	mode := strings.ToLower(argString(args, "mode"))
	blockName := argString(args, "blockName")
	if path == ".codecelot/rules" && (!hasCode || strings.TrimSpace(newCode) == "") {
		if rule := ruleProposalFromArgs(args, ""); rule != nil {
			newCode, hasCode = rule.Text, true
		}
	}
	if path == "" || !hasCode || strings.TrimSpace(newCode) == "" {
		return fileChange{}, proposal{}, errors.New("change needs file and newCode (or path with content, or path with oldText and newText)")
	}
	if mode == "" {
		mode = "append"
	}
	if mode != "append" && mode != "replace" && mode != "file" {
		return fileChange{}, proposal{}, fmt.Errorf("mode must be append, replace, or file, not %q", mode)
	}
	if path == ".codecelot/rules" {
		// A rule proposal writes no file: Accept stores the structured
		// rule in .codecelot/project.json and checks it in the editor.
		rule := ruleProposalFromArgs(args, newCode)
		if rule == nil {
			return fileChange{}, proposal{}, errors.New("rule proposal needs a structured rule object (text and kind, plus pattern or contract fields) or plain rule text in newCode")
		}
		encoded, _ := json.MarshalIndent(rule, "", "  ")
		diff := unifiedDiff(".codecelot/project.json", "", string(encoded)+"\n")
		title := argString(args, "title")
		if title == "" {
			title = rule.Text
		}
		change := fileChange{path: path, newText: string(encoded) + "\n", diff: diff}
		item := proposal{
			Title: title, File: path, BlockName: blockName, Mode: "append",
			NewCode: rule.Text, Description: argString(args, "description"),
			Diff: diff, Rule: rule, RuleIssues: validateRuleProposal(rule, blockName),
		}
		sanitizeProposalText(&item)
		return change, item, nil
	}
	current, exists, err := readChangeTarget(projectRoot, path)
	if err != nil {
		return fileChange{}, proposal{}, err
	}
	var next string
	switch mode {
	case "file":
		next = newCode
	case "append":
		next = appendToText(path, current, newCode)
	case "replace":
		if !exists {
			return fileChange{}, proposal{}, fmt.Errorf("%s does not exist yet; use mode file or append to create it", path)
		}
		if blockName == "" {
			return fileChange{}, proposal{}, errors.New("mode replace needs blockName")
		}
		var target *toolBlock
		blocks := parseToolBlocks(path, current)
		for index := range blocks {
			if blocks[index].Name == blockName && blocks[index].Kind != "component" {
				target = &blocks[index]
				break
			}
		}
		if target == nil {
			return fileChange{}, proposal{}, fmt.Errorf("block %q not found in %s; list_blocks shows what exists", blockName, path)
		}
		lines := strings.Split(current, "\n")
		start := target.StartLine - 1
		end := target.EndLine
		if start < 0 || end > len(lines) || start >= end {
			return fileChange{}, proposal{}, fmt.Errorf("block %q range in %s is not usable", blockName, path)
		}
		kept := append([]string{}, lines[:start]...)
		kept = append(kept, strings.Split(strings.TrimRight(newCode, "\n"), "\n")...)
		kept = append(kept, lines[end:]...)
		next = strings.Join(kept, "\n")
	}
	if err := checkNewText(path, next); err != nil {
		return fileChange{}, proposal{}, err
	}
	added := newCode
	if mode == "file" {
		added = addedLines(current, next)
	}
	if err := validateTestPlacementChange(projectRoot, path, added, next); err != nil {
		return fileChange{}, proposal{}, err
	}
	change := fileChange{path: path, oldText: current, newText: next, exists: exists,
		diff: unifiedDiff(path, current, next)}
	title := argString(args, "title")
	if title == "" {
		title = "Proposed change to " + path
	}
	item := proposal{
		Title: title, File: path, BlockName: blockName, Mode: mode,
		NewCode: newCode, Description: argString(args, "description"),
		Diff: change.diff,
	}
	sanitizeProposalText(&item)
	return change, item, nil
}

// changeFromArgs picks the shape the caller used: exact edit, whole
// content, or proposal shape. Returns the proposal object when the
// shape carries one (or a synthesized file proposal for propose_change).
func changeFromArgs(projectRoot string, args map[string]any) (fileChange, *proposal, error) {
	if _, hasOld := args["oldText"]; hasOld || strings.EqualFold(argString(args, "mode"), "edit") {
		change, err := editChange(projectRoot, args)
		if err != nil {
			return fileChange{}, nil, err
		}
		title := argString(args, "title")
		if title == "" {
			title = "Proposed change to " + change.path
		}
		item := proposal{
			Title: title, File: change.path, Mode: "file",
			NewCode: change.newText, Description: argString(args, "description"),
			Diff: change.diff,
		}
		sanitizeProposalText(&item)
		return change, &item, nil
	}
	if _, hasContent := args["content"]; hasContent {
		change, err := wholeFileChange(projectRoot, args)
		if err != nil {
			return fileChange{}, nil, err
		}
		title := argString(args, "title")
		if title == "" {
			title = "Proposed change to " + change.path
		}
		item := proposal{
			Title: title, File: change.path, Mode: "file",
			NewCode: change.newText, Description: argString(args, "description"),
			Diff: change.diff,
		}
		sanitizeProposalText(&item)
		return change, &item, nil
	}
	change, item, err := proposalChange(projectRoot, args)
	if err != nil {
		return fileChange{}, nil, err
	}
	return change, &item, nil
}

// touchedBlocks names the graph blocks in the new text, for lighting.
func touchedBlocks(path, text string) []blockRef {
	if !isSourcePath(path) {
		return nil
	}
	return blockRefs(parseToolBlocks(path, text), 40)
}

// applyFileChange checkpoints, re-checks the file did not move under
// the approval, then writes atomically keeping the old mode.
func (config serverConfig) applyFileChange(ctx context.Context, project, projectRoot string, change fileChange, reason string) (readToolResult, error) {
	checkpoint, err := config.createCheckpoint(ctx, project, reason)
	if err != nil {
		return readToolResult{}, err
	}
	current, exists, err := readChangeTarget(projectRoot, change.path)
	if err != nil {
		return readToolResult{}, err
	}
	if exists != change.exists || current != change.oldText {
		return readToolResult{}, fmt.Errorf("%s changed while waiting; nothing was written. Read it again and retry", change.path)
	}
	absolute, err := resolveProjectPath(projectRoot, change.path)
	if err != nil {
		return readToolResult{}, err
	}
	if err := os.MkdirAll(filepath.Dir(absolute), 0o755); err != nil {
		return readToolResult{}, err
	}
	absolute, err = resolveProjectPath(projectRoot, change.path)
	if err != nil {
		return readToolResult{}, err
	}
	if secretFileName(absolute) {
		return readToolResult{}, fmt.Errorf("refused: %s looks like a secret file; agent tools never read or write those", change.path)
	}
	mode := os.FileMode(0o644)
	if info, err := os.Stat(absolute); err == nil {
		mode = info.Mode().Perm()
	}
	if err := writeFileAtomic(absolute, []byte(change.newText), mode); err != nil {
		return readToolResult{}, err
	}
	// Read back before reporting applied: a write that cannot be
	// verified in the file must not be claimed as done.
	verified, err := os.ReadFile(absolute)
	if err != nil || string(verified) != change.newText {
		if err != nil {
			return readToolResult{}, fmt.Errorf("wrote %s but could not verify it afterwards: %w", change.path, err)
		}
		return readToolResult{}, fmt.Errorf("wrote %s but the file does not contain the applied change; not reporting it as applied", change.path)
	}
	// Timeline snapshots bracket the agent write, same as a user save:
	// the state before and the state after both stay restorable.
	if change.exists {
		config.snapshotFileHistory(project, change.path, change.oldText, "before agent write")
	}
	config.snapshotFileHistory(project, change.path, change.newText, "agent write")
	verb := "Wrote"
	if !change.exists {
		verb = "Created"
	}
	summary := fmt.Sprintf("%s %s (%d bytes) and verified it there. Checkpoint %s made first; Restore undoes it.",
		verb, change.path, len(change.newText), checkpointID(checkpoint))
	if change.note != "" {
		summary += " " + change.note
	}
	return readToolResult{
		Summary: summary,
		Data: map[string]any{
			"path": change.path, "created": !change.exists,
			"bytes": len(change.newText), "verified": true, "checkpoint": checkpoint, "diff": change.diff,
			"matchNote": change.note, "hash": func() string { h := sha256.Sum256([]byte(change.newText)); return hex.EncodeToString(h[:])[:12] }(), "context": func() string {
				lines := strings.Split(change.newText, "\n")
				if len(lines) > 30 {
					lines = lines[:30]
				}
				return strings.Join(lines, "\n")
			}(), "note": "Edit verified on disk; diff+context above are proof, no re-read needed.",
		},
		Blocks: touchedBlocks(change.path, change.newText),
		Files:  []string{change.path}, Edited: true,
		Checkpoint: checkpoint, Diff: change.diff,
	}, nil
}

func checkpointID(checkpoint any) string {
	if entry, ok := checkpoint.(map[string]any); ok {
		if id, ok := entry["id"].(string); ok {
			return id
		}
	}
	return ""
}

// --- sidecar calls ----------------------------------------------------------

// sidecarCall posts/gets JSON on the agent sidecar. Agent container down
// is one plain error every caller can show as-is.
func (config serverConfig) sidecarCall(ctx context.Context, method, path string, body any, timeout time.Duration) (map[string]any, error) {
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(encoded)
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, method, agentURL()+path, reader)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/json")
	reply, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, errors.New(agentNotRunning + ". Writes and project commands need it for checkpoints and the container boundary")
	}
	defer reply.Body.Close()
	data, err := io.ReadAll(io.LimitReader(reply.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	var parsed map[string]any
	if json.Unmarshal(data, &parsed) != nil {
		return nil, fmt.Errorf("agent container answered in an unexpected shape (HTTP %d)", reply.StatusCode)
	}
	if reply.StatusCode < 200 || reply.StatusCode >= 300 {
		if message, ok := parsed["error"].(string); ok && message != "" {
			return nil, errors.New(message)
		}
		return nil, fmt.Errorf("agent container refused the request (HTTP %d)", reply.StatusCode)
	}
	return parsed, nil
}

// createCheckpoint snapshots the project through the sidecar. A write
// that cannot checkpoint does not happen.
func (config serverConfig) createCheckpoint(ctx context.Context, project, reason string) (any, error) {
	reply, err := config.sidecarCall(ctx, http.MethodPost, "/checkpoints/create",
		map[string]any{"project": project, "reason": reason}, 2*time.Minute)
	if err != nil {
		return nil, fmt.Errorf("checkpoint failed, so nothing was changed: %w. Start the agent container, or use propose_change so the user can accept the change instead", err)
	}
	checkpoint := reply["checkpoint"]
	if checkpoint == nil {
		return nil, errors.New("checkpoint failed, so nothing was changed: agent container returned no checkpoint")
	}
	return checkpoint, nil
}

// waitForProcess polls the sidecar process list until one process ends
// or the wait runs out. Returns the last view seen.
func (config serverConfig) waitForProcess(ctx context.Context, project string, id float64, waitSeconds int) (map[string]any, bool) {
	deadline := time.Now().Add(time.Duration(waitSeconds) * time.Second)
	var last map[string]any
	for {
		reply, err := config.sidecarCall(ctx, http.MethodGet, "/process?project="+url.QueryEscape(project), nil, 10*time.Second)
		if err == nil {
			if processes, ok := reply["processes"].([]any); ok {
				for _, raw := range processes {
					entry, ok := raw.(map[string]any)
					if ok && entry["id"] == id {
						last = entry
					}
				}
			}
		}
		if last != nil && last["status"] != "running" {
			return last, true
		}
		if waitSeconds <= 0 || time.Now().After(deadline) {
			return last, false
		}
		select {
		case <-ctx.Done():
			return last, false
		case <-time.After(500 * time.Millisecond):
		}
	}
}

func processSummary(label string, process map[string]any, finished bool) string {
	if process == nil {
		return label + " started"
	}
	status, _ := process["status"].(string)
	if finished {
		if code, ok := process["exitCode"].(float64); ok {
			return fmt.Sprintf("%s %s (exit %d)", label, status, int(code))
		}
		return fmt.Sprintf("%s %s", label, status)
	}
	return fmt.Sprintf("%s is %s (process %v); project_status shows logs, stop_command stops it",
		label, status, process["id"])
}

func tailText(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	return "[earlier output trimmed]\n" + text[len(text)-limit:]
}

// installManager picks the package manager the way the Build tab
// does: packageManager field first, then the lockfile.
func installManager(dir string) string {
	if data, err := os.ReadFile(filepath.Join(dir, "package.json")); err == nil {
		var manifest struct {
			PackageManager string `json:"packageManager"`
		}
		if json.Unmarshal(data, &manifest) == nil && manifest.PackageManager != "" {
			name := strings.Split(manifest.PackageManager, "@")[0]
			switch name {
			case "npm", "pnpm", "yarn", "bun":
				return name
			}
		}
	}
	for lockfile, manager := range map[string]string{
		"pnpm-lock.yaml": "pnpm", "yarn.lock": "yarn",
		"bun.lockb": "bun", "bun.lock": "bun",
	} {
		if _, err := os.Stat(filepath.Join(dir, lockfile)); err == nil {
			return manager
		}
	}
	return "npm"
}

// findPackageDir resolves where install runs: the given folder, else the
// project root, else the only nested package.json within three levels.
func findPackageDir(projectRoot, dir string) (string, error) {
	if dir != "" {
		absolute, err := resolveProjectPath(projectRoot, dir)
		if err != nil {
			return "", err
		}
		if _, err := os.Stat(filepath.Join(absolute, "package.json")); err != nil {
			return "", fmt.Errorf("no package.json in %s", dir)
		}
		return dir, nil
	}
	if _, err := os.Stat(filepath.Join(projectRoot, "package.json")); err == nil {
		return "", nil
	}
	found := []string{}
	_ = filepath.WalkDir(projectRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		relative, relErr := filepath.Rel(projectRoot, path)
		if relErr != nil {
			return nil
		}
		depth := len(strings.Split(filepath.ToSlash(relative), "/"))
		if entry.IsDir() {
			if (path != projectRoot && skippedToolDirs[entry.Name()]) || depth > 3 {
				return filepath.SkipDir
			}
			return nil
		}
		if entry.Name() == "package.json" && depth <= 4 {
			found = append(found, filepath.ToSlash(filepath.Dir(relative)))
		}
		return nil
	})
	sort.Strings(found)
	if len(found) == 1 {
		return found[0], nil
	}
	if len(found) == 0 {
		return "", errors.New("no package.json in this project, so there is nothing to install")
	}
	return "", fmt.Errorf("several package.json folders (%s); give dir to pick one", strings.Join(found, ", "))
}

// --- tool execution ---------------------------------------------------------

type preparedTool struct {
	summary        string
	detail         string
	diff           string
	class          string // permission class override, empty keeps the tool class
	skipPermission bool   // already-done idempotent work needs no prompt
	run            func() (readToolResult, error)
}

// prepareAgentTool validates one non-read call and describes it for the
// approval prompt before anything runs.
func (config serverConfig) prepareAgentTool(ctx context.Context, project, projectRoot, name string, args map[string]any) (preparedTool, error) {
	switch name {
	case "edit_file", "write_file", "apply_change":
		if name == "apply_change" {
			target := argString(args, "file")
			if target == "" {
				target = argString(args, "path")
			}
			if target == ".codecelot/rules" {
				return preparedTool{}, errors.New("rules are not applied as files: use propose_change with file .codecelot/rules and a structured rule object; the user's Accept stores it in .codecelot/project.json, shows it in the Rules list, and checks it")
			}
		}
		var change fileChange
		var err error
		if name == "edit_file" {
			change, err = editChange(projectRoot, args)
		} else if name == "write_file" {
			change, err = wholeFileChange(projectRoot, args)
		} else {
			change, _, err = changeFromArgs(projectRoot, args)
		}
		if err != nil {
			return preparedTool{}, err
		}
		verb := "Write"
		if !change.exists {
			verb = "Create"
		}
		return preparedTool{
			summary: fmt.Sprintf("%s %s", verb, change.path),
			detail:  "A checkpoint is made before writing. Restore undoes it.",
			diff:    change.diff,
			run: func() (readToolResult, error) {
				result, err := config.applyFileChange(ctx, project, projectRoot, change,
					"before "+name+": "+change.path)
				result.Tool = name
				return result, err
			},
		}, nil

	case "delete_file":
		path := argString(args, "path")
		current, exists, err := readChangeTarget(projectRoot, path)
		if err != nil {
			return preparedTool{}, err
		}
		if !exists {
			return preparedTool{}, fmt.Errorf("%s does not exist", path)
		}
		change := fileChange{path: path, oldText: current, exists: true,
			diff: unifiedDiff(path, current, "")}
		return preparedTool{
			summary: "Delete " + path,
			detail:  "A checkpoint is made before deleting. Restore brings the file back.",
			diff:    change.diff,
			run: func() (readToolResult, error) {
				checkpoint, err := config.createCheckpoint(ctx, project, "before delete_file: "+path)
				if err != nil {
					return readToolResult{}, err
				}
				now, stillExists, err := readChangeTarget(projectRoot, path)
				if err != nil {
					return readToolResult{}, err
				}
				if !stillExists || now != current {
					return readToolResult{}, fmt.Errorf("%s changed while waiting; nothing was deleted", path)
				}
				absolute, err := resolveProjectPath(projectRoot, path)
				if err != nil {
					return readToolResult{}, err
				}
				if secretFileName(absolute) {
					return readToolResult{}, fmt.Errorf("refused: %s looks like a secret file; agent tools never read or write those", path)
				}
				if err := os.Remove(absolute); err != nil {
					return readToolResult{}, err
				}
				config.snapshotFileHistory(project, path, current, "before agent delete")
				return readToolResult{
					Tool: name,
					Summary: fmt.Sprintf("Deleted %s. Checkpoint %s made first; Restore brings it back.",
						path, checkpointID(checkpoint)),
					Data:   map[string]any{"path": path, "checkpoint": checkpoint, "diff": change.diff},
					Blocks: touchedBlocks(path, current), Files: []string{path},
					Edited: true, Checkpoint: checkpoint, Diff: change.diff,
				}, nil
			},
		}, nil

	case "run_tests", "run_native_tests", "check_rules", "run_chain", "proof_obligation":
		summary := map[string]string{
			"run_tests": "Run unit tests", "run_native_tests": "Run native test suite", "check_rules": "Check rules", "proof_obligation": "Export proof obligations",
			"run_chain": "Run graph chain",
		}[name]
		if file := argString(args, "file"); file != "" {
			summary += " in " + file
		}
		if block := argString(args, "block"); block != "" {
			summary += " for " + block
		}
		if name == "run_native_tests" {
			runner := argString(args, "runner")
			dir := argString(args, "dir")
			command := argString(args, "command")
			if runner != "" {
				if _, known := nativeRunnerLabels[runner]; !known {
					return preparedTool{}, fmt.Errorf("run_native_tests: runner must be vitest, jest, pytest, go, cargo, or custom; call list_native_tests for the detected and chosen suite")
				}
				summary += ": " + nativeRunnerLabels[runner]
			}
			if dir != "" && (strings.HasPrefix(dir, "/") || strings.Contains(dir, "..")) {
				return preparedTool{}, fmt.Errorf("run_native_tests: dir must stay inside the project")
			}
			if command != "" && runner != "custom" {
				return preparedTool{}, fmt.Errorf("run_native_tests: command is only for runner custom; omit both to run the chosen suite")
			}
			if runner == "custom" && command == "" {
				// The editor falls back to the user's saved custom command.
				summary += " (saved custom command)"
			}
		}
		if name == "run_chain" {
			blocks, err := chainBlockArgs(args)
			if err != nil {
				return preparedTool{}, err
			}
			if err := chainDebugArgs(args); err != nil {
				return preparedTool{}, err
			}
			names := []string{}
			for _, block := range blocks {
				names = append(names, block.Name)
			}
			summary = "Run graph chain: " + strings.Join(names, " → ")
		}
		class, detail := "", "Runs in the open editor, same runner as the tabs. Results light the graph."
		if name == "run_native_tests" {
			if reason := destructiveShellReason(argString(args, "command"),
				projectPathExists(projectRoot, argString(args, "dir"))); reason != "" {
				class = "destructive"
				detail = "Destructive command: " + reason + ". Delete files with delete_file instead of a terminal command."
			}
		}
		return preparedTool{
			summary: summary,
			detail:  detail, class: class,
			run: func() (readToolResult, error) {
				result, err := config.runBrowserJob(ctx, project, name, args)
				if err != nil {
					return readToolResult{}, err
				}
				result.Tool = name
				return result, nil
			},
		}, nil

	case "project_status", "list_checkpoints":
		return preparedTool{
			summary: "Read project status",
			run: func() (readToolResult, error) {
				processes, err := config.sidecarCall(ctx, http.MethodGet,
					"/process?project="+url.QueryEscape(project), nil, 10*time.Second)
				if err != nil {
					return readToolResult{}, err
				}
				checkpoints, err := config.sidecarCall(ctx, http.MethodGet,
					"/checkpoints?project="+url.QueryEscape(project), nil, 10*time.Second)
				if err != nil {
					return readToolResult{}, err
				}
				running := 0
				if list, ok := processes["processes"].([]any); ok {
					for _, raw := range list {
						if entry, ok := raw.(map[string]any); ok && entry["status"] == "running" {
							running++
						}
					}
				}
				count := 0
				if list, ok := checkpoints["checkpoints"].([]any); ok {
					count = len(list)
				}
				return readToolResult{
					Tool:    name,
					Summary: fmt.Sprintf("%d processes running, %d checkpoints", running, count),
					Data: map[string]any{
						"processes":   processes["processes"],
						"checkpoints": checkpoints["checkpoints"],
					},
				}, nil
			},
		}, nil

	case "verify_app":
		url := argString(args, "url")
		parsed, err := validateMonitorURL(url)
		if err != nil {
			return preparedTool{}, err
		}
		collection := argString(args, "collectionPath")
		crud := true
		if value, ok := args["crud"].(bool); ok {
			crud = value
		}
		return preparedTool{
			summary: "Verify app at " + url,
			run: func() (readToolResult, error) {
				data := runVerifyApp(ctx, parsed, collection, crud)
				summary := url + " is not answering"
				if up, _ := data["up"].(bool); up {
					summary = url + " answers"
					if passed, _ := data["crudPassed"].(bool); passed {
						summary += "; CRUD smoke passed (create/list/toggle/rename/delete)"
						if closed := autoClosePlanFromSmoke(project, summary); len(closed) > 0 {
							data["closedPlanItems"] = closed
							summary += "; closed plan items " + strings.Join(closed, ", ")
						}
					} else if checked, _ := data["crudChecked"].(bool); checked {
						summary += "; CRUD smoke did not pass (see steps)"
					}
				}
				return readToolResult{Tool: name, Summary: summary, Data: data}, nil
			},
		}, nil

	case "monitor_health":
		url := argString(args, "url")
		parsed, err := validateMonitorURL(url)
		if err != nil {
			return preparedTool{}, err
		}
		return preparedTool{
			summary: "Check " + url,
			run: func() (readToolResult, error) {
				health := checkProjectHealth(parsed)
				summary := url + " is not answering"
				if up, _ := health["up"].(bool); up {
					summary = fmt.Sprintf("%s answers (HTTP %v, %v ms)", url, health["status"], health["latencyMs"])
				}
				return readToolResult{Tool: name, Summary: summary, Data: health}, nil
			},
		}, nil

	case "install_project":
		dir, err := findPackageDir(projectRoot, argString(args, "dir"))
		if err != nil {
			return preparedTool{}, err
		}
		absolute := projectRoot
		if dir != "" {
			absolute, _ = resolveProjectPath(projectRoot, dir)
		}
		manager := installManager(absolute)
		command := manager + " install"
		waitSeconds := argInt(args, "waitSeconds", 120, 0, 540)
		label := command
		if dir != "" {
			label += " in " + dir
		}
		return preparedTool{
			summary: "Install dependencies: " + label,
			detail:  "Runs inside the agent container. A checkpoint is made first.",
			run: func() (readToolResult, error) {
				return config.startProjectProcess(ctx, project, name, dir, "", command, label, waitSeconds)
			},
		}, nil

	case "run_command", "run_terminal_command":
		argv := argStringList(args, "argv")
		script := argString(args, "script")
		command := argString(args, "command")
		dir := argString(args, "dir")
		if dir != "" {
			if _, err := resolveProjectPath(projectRoot, dir); err != nil {
				return preparedTool{}, err
			}
		}
		if name == "run_terminal_command" && len(argv) == 0 {
			return preparedTool{}, errors.New("run_terminal_command needs argv, like [\"npm\", \"test\"]")
		}
		if len(argv) > 0 {
			if len(argv) > 32 {
				return preparedTool{}, errors.New("argv is limited to 32 words")
			}
			if reason := secretTerminalReason(projectRoot, dir, argv, ""); reason != "" {
				return preparedTool{}, fmt.Errorf("refused: %s, which looks like a secret file; agent tools never read or write those", reason)
			}
			timeoutSeconds := argInt(args, "timeoutSeconds", 60, 1, 300)
			label := strings.Join(argv, " ")
			class, detail := "", "Runs without a shell inside the agent container. A checkpoint is made first."
			if reason := runCommandDestructiveReason(projectRoot, dir, argv, "", ""); reason != "" {
				class = "destructive"
				detail = "Destructive command: " + reason + ". A checkpoint is made first. Delete files with delete_file instead of a terminal command."
			}
			return preparedTool{
				summary: "Run command: " + label,
				detail:  detail, class: class,
				run: func() (readToolResult, error) {
					reply, err := config.sidecarCall(ctx, http.MethodPost, "/run", map[string]any{
						"project": project, "command": argv, "dir": dir,
						"timeoutMs": timeoutSeconds * 1000,
					}, time.Duration(timeoutSeconds+30)*time.Second)
					if err != nil {
						return readToolResult{}, err
					}
					stdout, _ := reply["stdout"].(string)
					stderr, _ := reply["stderr"].(string)
					return readToolResult{
						Tool: name,
						Summary: fmt.Sprintf("%s finished (exit %v). Checkpoint %s made first.",
							label, reply["code"], checkpointID(reply["checkpoint"])),
						Data: map[string]any{
							"argv": argv, "dir": dir, "code": reply["code"],
							"stdout": tailText(stdout, 8000), "stderr": tailText(stderr, 8000),
							"checkpoint": reply["checkpoint"],
						},
						Checkpoint: reply["checkpoint"],
					}, nil
				},
			}, nil
		}
		if script == "" && command == "" {
			return preparedTool{}, errors.New("run_command needs script, command, or argv")
		}
		if script != "" && command != "" {
			return preparedTool{}, errors.New("give either script or command, not both")
		}
		if command != "" {
		if reason := secretTerminalReason(projectRoot, dir, nil, command); reason != "" {
			return preparedTool{}, fmt.Errorf("refused: %s, which looks like a secret file; agent tools never read or write those", reason)
		}
		if reason := terminalFilePrintReason(nil, command); reason != "" {
			return preparedTool{}, fmt.Errorf(filePrintRedirect, reason)
		}
	}
	waitSeconds := argInt(args, "waitSeconds", 0, 0, 540)
		label := command
		if script != "" {
			label = "npm run " + script
		}
		if dir != "" {
			label += " in " + dir
		}
		class, detail := "", "Runs inside the agent container. A checkpoint is made first."
		if reason := runCommandDestructiveReason(projectRoot, dir, nil, script, command); reason != "" {
			class = "destructive"
			detail = "Destructive command: " + reason + ". A checkpoint is made first. Delete files with delete_file instead of a terminal command."
		}
		return preparedTool{
			summary: "Run command: " + label,
			detail:  detail, class: class,
			run: func() (readToolResult, error) {
				return config.startProjectProcess(ctx, project, name, dir, script, command, label, waitSeconds)
			},
		}, nil

	case "stop_command":
		id := argInt(args, "id", 0, 1, 1000000)
		if id == 0 {
			return preparedTool{}, errors.New("stop_command needs the process id from project_status")
		}
		// Preflight before asking permission: an unknown or already
		// stopped process needs no approval prompt, and the prompt
		// for a real one names the command being stopped.
		listed, err := config.sidecarCall(ctx, http.MethodGet,
			"/process?project="+url.QueryEscape(project), nil, 10*time.Second)
		if err != nil {
			return preparedTool{}, err
		}
		var found map[string]any
		if processes, ok := listed["processes"].([]any); ok {
			for _, raw := range processes {
				if entry, ok := raw.(map[string]any); ok && entry["id"] == float64(id) {
					found = entry
				}
			}
		}
		if found == nil {
			return preparedTool{}, fmt.Errorf("process %d is not running in the agent container for %s, so there is nothing for stop_command to stop. Call project_status for current ids; a server started on the host (Run tab copy-paste command or your own terminal) can only be stopped there. Do not retry stop_command with the same id", id, project)
		}
		label, _ := found["command"].(string)
		if script, _ := found["script"].(string); script != "" {
			label = "npm run " + script
		}
		if label == "" {
			label = fmt.Sprintf("process %d", id)
		}
		status, _ := found["status"].(string)
		if status != "running" {
			return preparedTool{
				summary:        fmt.Sprintf("Process %d already %s", id, status),
				skipPermission: true,
				run: func() (readToolResult, error) {
					return readToolResult{
						Tool:    name,
						Summary: fmt.Sprintf("Process %d (%s) was already %s; nothing to stop.", id, label, status),
						Data:    map[string]any{"process": found, "stopped": true, "alreadyStopped": true},
					}, nil
				},
			}, nil
		}
		return preparedTool{
			summary: fmt.Sprintf("Stop process %d: %s", id, label),
			detail:  "Stops the whole process group in the agent container (SIGTERM, then SIGKILL if it ignores it) and verifies it exited.",
			run: func() (readToolResult, error) {
				reply, err := config.sidecarCall(ctx, http.MethodPost, "/process/stop",
					map[string]any{"id": id}, 20*time.Second)
				if err != nil {
					return readToolResult{}, err
				}
				process, _ := reply["process"].(map[string]any)
				stoppedStatus, _ := process["status"].(string)
				if stoppedStatus == "running" || stoppedStatus == "stopping" {
					return readToolResult{}, fmt.Errorf("process %d (%s) is still %s after SIGTERM and SIGKILL; check project_status logs before retrying", id, label, stoppedStatus)
				}
				return readToolResult{
					Tool:    name,
					Summary: fmt.Sprintf("Stopped process %d (%s) and verified it exited.", id, label),
					Data:    map[string]any{"process": reply["process"], "stopped": true},
				}, nil
			},
		}, nil

	case "restore_checkpoint":
		id := argString(args, "id")
		if id == "" {
			return preparedTool{}, errors.New("restore_checkpoint needs the checkpoint id")
		}
		return preparedTool{
			summary: "Restore checkpoint " + id,
			detail:  "Undoes file changes made since that checkpoint.",
			run: func() (readToolResult, error) {
				reply, err := config.sidecarCall(ctx, http.MethodPost, "/checkpoints/restore",
					map[string]any{"project": project, "id": id}, 2*time.Minute)
				if err != nil {
					return readToolResult{}, err
				}
				return readToolResult{
					Tool:    name,
					Summary: "Restored checkpoint " + id,
					Data:    map[string]any{"restored": reply["restored"]},
					Edited:  true, Checkpoint: reply["restored"],
				}, nil
			},
		}, nil

	case "list_skills":
		return preparedTool{
			summary: "List agent skill files",
			run: func() (readToolResult, error) {
				skills := config.agentSkillsFor(project, projectRoot)
				enabled := 0
				files := []string{}
				for _, skill := range skills {
					if skill.Enabled {
						enabled++
					}
					if skill.Written {
						files = append(files, skill.Path)
					}
				}
				return readToolResult{
					Tool:    name,
					Summary: fmt.Sprintf("%d agent skills, %d enabled for loading", len(skills), enabled),
					Data:    map[string]any{"skills": skills},
					Files:   files,
				}, nil
			},
		}, nil

	case "git_status", "git_log":
		return preparedTool{
			summary: "Read Git status",
			run: func() (readToolResult, error) {
				status, err := config.gitStatus(ctx, project)
				if err != nil {
					return readToolResult{}, err
				}
				if name == "git_log" {
					limit := argInt(args, "limit", 30, 1, 100)
					entries := status.Log
					if len(entries) > limit {
						entries = entries[:limit]
					}
					return readToolResult{
						Tool:    name,
						Summary: fmt.Sprintf("%d recent commits on %s", len(entries), status.Branch),
						Data:    map[string]any{"branch": status.Branch, "log": entries},
					}, nil
				}
				summary := status.Note
				if status.IsRepo {
					summary = fmt.Sprintf("On %s: %d changed files", status.Branch, len(status.Files))
				}
				return readToolResult{Tool: name, Summary: summary, Data: status}, nil
			},
		}, nil

	case "git_diff":
		path := argString(args, "path")
		if path == "" {
			return preparedTool{}, errors.New("git_diff needs path")
		}
		staged := argBool(args, "staged")
		return preparedTool{
			summary: "Read Git diff for " + path,
			run: func() (readToolResult, error) {
				diff, err := config.gitDiff(ctx, project, path, staged)
				if err != nil {
					return readToolResult{}, err
				}
				summary := "No diff for " + path
				if diff != "" {
					summary = "Diff for " + path
				}
				return readToolResult{
					Tool: name, Summary: summary,
					Data:  map[string]any{"path": path, "staged": staged, "diff": diff},
					Files: []string{path}, Diff: diff,
				}, nil
			},
		}, nil

	case "file_history":
		path := argString(args, "path")
		if path == "" {
			return preparedTool{}, errors.New("file_history needs path")
		}
		id := argString(args, "id")
		return preparedTool{
			summary: "Read timeline history for " + path,
			run: func() (readToolResult, error) {
				if id != "" {
					entry, diff, err := config.fileHistoryEntry(project, projectRoot, path, id)
					if err != nil {
						return readToolResult{}, err
					}
					return readToolResult{
						Tool:    name,
						Summary: fmt.Sprintf("Snapshot %s of %s (%s)", entry.ID, path, entry.Reason),
						Data: map[string]any{
							"path": path, "id": entry.ID, "at": entry.At,
							"reason": entry.Reason, "diff": diff,
						},
						Files: []string{path}, Diff: diff,
					}, nil
				}
				entries, err := config.fileHistoryList(project, path)
				if err != nil {
					return readToolResult{}, err
				}
				return readToolResult{
					Tool:    name,
					Summary: fmt.Sprintf("%d timeline snapshots for %s", len(entries), path),
					Data:    map[string]any{"path": path, "entries": entries},
					Files:   []string{path},
				}, nil
			},
		}, nil

	case "git_stage", "git_unstage":
		paths := argStringList(args, "paths")
		if len(paths) == 0 {
			return preparedTool{}, errors.New(name + " needs paths: [\"src/main.js\", ...]")
		}
		action := "stage"
		verb := "Stage"
		if name == "git_unstage" {
			action = "unstage"
			verb = "Unstage"
		}
		return preparedTool{
			summary: verb + " " + strings.Join(paths, ", "),
			detail:  "Local Git only. Nothing is pushed; no credentials are used.",
			run: func() (readToolResult, error) {
				summary, err := config.gitAction(ctx, project, action, paths, "", "", "", "")
				if err != nil {
					return readToolResult{}, err
				}
				return readToolResult{
					Tool: name, Summary: summary,
					Data:  map[string]any{"paths": paths},
					Files: paths, Edited: true,
				}, nil
			},
		}, nil

	case "git_commit":
		message := strings.TrimSpace(argString(args, "message"))
		if message == "" {
			return preparedTool{}, errors.New("git_commit needs a message")
		}
		authorName := argString(args, "authorName")
		authorEmail := argString(args, "authorEmail")
		return preparedTool{
			summary: "Commit staged files: " + message,
			detail:  "Hooks and signing are not run. Nothing is pushed; no credentials are used.",
			run: func() (readToolResult, error) {
				summary, err := config.gitAction(ctx, project, "commit", nil,
					message, "", authorName, authorEmail)
				if err != nil {
					return readToolResult{}, err
				}
				return readToolResult{
					Tool: name, Summary: summary,
					Data: map[string]any{"message": message}, Edited: true,
				}, nil
			},
		}, nil

	case "git_branch":
		branch := strings.TrimSpace(argString(args, "name"))
		if branch == "" {
			return preparedTool{}, errors.New("git_branch needs name")
		}
		create := argBool(args, "create")
		alsoSwitch := argBool(args, "switch")
		action := "branch-switch"
		summary := "Switch to branch " + branch
		if create && alsoSwitch {
			action = "branch-create-switch"
			summary = "Create and switch to branch " + branch
		} else if create {
			action = "branch-create"
			summary = "Create branch " + branch
		}
		return preparedTool{
			summary: summary,
			detail:  "Local Git only. Git refuses a switch that would overwrite local changes.",
			run: func() (readToolResult, error) {
				result, err := config.gitAction(ctx, project, action, nil, "", branch, "", "")
				if err != nil {
					return readToolResult{}, err
				}
				return readToolResult{
					Tool: name, Summary: result,
					Data: map[string]any{"branch": branch}, Edited: true,
				}, nil
			},
		}, nil

	case "git_init":
		return preparedTool{
			summary: "Start a Git repository in this project",
			detail:  "Creates .git in the project folder. No remote is added.",
			run: func() (readToolResult, error) {
				summary, err := config.gitAction(ctx, project, "init", nil, "", "", "", "")
				if err != nil {
					return readToolResult{}, err
				}
				return readToolResult{Tool: name, Summary: summary, Edited: true}, nil
			},
		}, nil
	}
	return preparedTool{}, fmt.Errorf("tool %q is not a Codecelot agent tool", name)
}

// chainBlockArgs validates run_chain blocks before asking permission.
func chainBlockArgs(args map[string]any) ([]blockRef, error) {
	raw, ok := args["blocks"].([]any)
	if !ok || len(raw) == 0 {
		return nil, errors.New("run_chain needs blocks: [{file, name}, ...] in run order")
	}
	if len(raw) > 20 {
		return nil, errors.New("run_chain is limited to 20 blocks")
	}
	blocks := []blockRef{}
	for _, item := range raw {
		entry, ok := item.(map[string]any)
		if !ok {
			return nil, errors.New("each run_chain block needs {file, name}")
		}
		name, _ := entry["name"].(string)
		file, _ := entry["file"].(string)
		if strings.TrimSpace(name) == "" {
			return nil, errors.New("each run_chain block needs a name")
		}
		blocks = append(blocks, blockRef{File: file, Name: name})
	}
	return blocks, nil
}

// chainDebugArgs validates run_chain debugger options before a job
// exists: caps and shapes only. Expression parsing happens in the
// editor's safe evaluator, which reports unreadable expressions plainly.
func chainDebugArgs(args map[string]any) error {
	if raw, present := args["breakpoints"]; present {
		list, ok := raw.([]any)
		if !ok {
			return errors.New("run_chain breakpoints must be an array of {file, blockName, line, condition, logpoint}")
		}
		if len(list) > 50 {
			return errors.New("run_chain is limited to 50 breakpoints")
		}
		for _, item := range list {
			entry, ok := item.(map[string]any)
			if !ok {
				return errors.New("each run_chain breakpoint needs {file, blockName} or {file, line}")
			}
			file, _ := entry["file"].(string)
			blockName, _ := entry["blockName"].(string)
			if blockName == "" {
				blockName, _ = entry["block"].(string)
			}
			_, hasLine := entry["line"].(float64)
			if strings.TrimSpace(file) == "" || (strings.TrimSpace(blockName) == "" && !hasLine) {
				return errors.New("each run_chain breakpoint needs {file, blockName} or {file, line}")
			}
			for _, field := range []string{"condition", "logpoint"} {
				if value, present := entry[field]; present {
					text, ok := value.(string)
					if !ok || len(text) > 500 {
						return fmt.Errorf("run_chain breakpoint %s must be text up to 500 characters", field)
					}
				}
			}
		}
	}
	for _, field := range []string{"watches", "evaluate"} {
		raw, present := args[field]
		if !present {
			continue
		}
		list, ok := raw.([]any)
		if !ok || len(list) > 20 {
			return fmt.Errorf("run_chain %s must be an array of at most 20 expressions", field)
		}
		for _, item := range list {
			switch value := item.(type) {
			case string:
				if len(value) > 500 {
					return fmt.Errorf("run_chain %s expressions are limited to 500 characters", field)
				}
			case map[string]any:
				if field == "evaluate" {
					return errors.New("run_chain evaluate entries must be expression strings")
				}
				expression, _ := value["expression"].(string)
				if strings.TrimSpace(expression) == "" || len(expression) > 500 {
					return errors.New("each run_chain watch needs an expression up to 500 characters")
				}
			default:
				return fmt.Errorf("run_chain %s entries must be expression strings", field)
			}
		}
	}
	if raw, present := args["pauseOnError"]; present {
		if _, ok := raw.(bool); !ok {
			return errors.New("run_chain pauseOnError must be true or false")
		}
	}
	return nil
}

// startProjectProcess starts one script/manual command through the
// sidecar registry (which checkpoints first) and optionally waits.
func (config serverConfig) startProjectProcess(ctx context.Context, project, tool, dir, script, command, label string, waitSeconds int) (readToolResult, error) {
	reply, err := config.sidecarCall(ctx, http.MethodPost, "/process/start", map[string]any{
		"project": project, "dir": dir, "script": script, "command": command,
	}, 2*time.Minute)
	if err != nil {
		return readToolResult{}, err
	}
	process, _ := reply["process"].(map[string]any)
	checkpoint := reply["checkpoint"]
	alreadyRunning, _ := reply["alreadyRunning"].(bool)
	finished := false
	if waitSeconds > 0 && process != nil && !alreadyRunning {
		if id, ok := process["id"].(float64); ok {
			if waited, done := config.waitForProcess(ctx, project, id, waitSeconds); waited != nil {
				process = waited
				finished = done
			}
		}
	}
	if process != nil {
		if logs, ok := process["logs"].(string); ok {
			process["logs"] = tailText(logs, 8000)
		}
	}
	if alreadyRunning {
		// Reuse is success, not a failed check, and no checkpoint
		// was made: the process may predate the latest edits, so
		// say how to restart it instead of claiming verification.
		id := any(nil)
		if process != nil {
			id = process["id"]
		}
		return readToolResult{
			Tool: tool,
			Summary: fmt.Sprintf("%s is already running (process %v); reusing it, no new process or checkpoint. "+
				"It may predate your latest edits: stop_command %v then run again to restart with new code, "+
				"or verify_app/monitor_health to check what it serves now.", label, id, id),
			Data: map[string]any{
				"process": process, "finished": false, "alreadyRunning": true,
			},
		}, nil
	}
	return readToolResult{
		Tool: tool,
		Summary: processSummary(label, process, finished) +
			fmt.Sprintf(" Checkpoint %s made first.", checkpointID(checkpoint)),
		Data: map[string]any{
			"process": process, "checkpoint": checkpoint, "finished": finished,
		},
		Checkpoint: checkpoint,
	}, nil
}

// executeAgentTool is the one boundary both routes call. It classes the
// call, applies permissions, runs it, and records a UI tool event.
func (config serverConfig) executeAgentTool(ctx context.Context, project, name string, args map[string]any) (readToolResult, error) {
	class, known := toolClass[name]
	if !known {
		return readToolResult{}, fmt.Errorf("tool %q is not a Codecelot agent tool; available tools are listed by tools/list", name)
	}
	if config.headless && class != "read" {
		defer lockHeadlessProject(project)()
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
	if checkThrashBlocked(project, name) {
		// Deterministic anti-thrash: the same check failed twice
		// with no edit since. Refuse the repeat and name the check
		// that fits this project instead of burning another round.
		return readToolResult{}, fmt.Errorf(
			"%s already failed twice with no edit since; re-running it unchanged proves nothing. Either edit the cause first, or %s",
			name, verifyGuidance(projectRoot, name))
	}
	finish := func(result readToolResult, err error) (readToolResult, error) {
		if err != nil {
			recordToolEvent(project, readToolResult{
				Tool: name, Summary: name + " failed: " + err.Error(),
			})
			return readToolResult{}, err
		}
		result.Tool = name
		if result.Edited {
			recordAgentEdit(project)
			clearReadCache(project)
		}
		if verificationTools[name] && !resultAlreadyRunning(result) {
			if passed, why := checkPassed(name, result); passed {
				result.Status = "passed"
			} else if strings.Contains(why, "nothing was checked") {
				result.Status = "unchecked"
				result.Summary = "NOT VERIFIED: " + result.Summary
			} else {
				result.Status = "failed"
				result.Summary = "FAILED: " + result.Summary
			}
		}
		if failures := recordAgentVerify(project, name, result); failures >= 2 {
			result.Summary += fmt.Sprintf(
				" This check has failed %d times with no edit between; do not run it again unchanged — %s.",
				failures, verifyGuidance(projectRoot, name))
		}
		if result.Edited || verificationTools[name] || name == "set_plan" || name == "update_plan" {
			report := agentWorkReport(project)
			result.Plan = planSummaryLine(project)
			verified := report.Verified
			result.Verified = &verified
		}
		result.EventID = recordToolEvent(project, result)
		return result, nil
	}
	// Wrong-check substitution: run_native_tests with no detected
	// suite (or a command arg without runner custom) while a
	// verify item is open is the thrash from the live test — two
	// failed rounds, verify_app never chosen. The server runs
	// verify_app instead and says so in the summary.
	if name == "run_native_tests" && planVerifyOpen(project) {
		suites := detectNativeSuites(projectRoot)
		chosen, _, _ := chosenNativeSuite(projectRoot, suites)
		validCustom := argString(args, "runner") == "custom" && argString(args, "command") != ""
		if chosen == nil && !validCustom {
			if result, ran, note := config.autoVerifyApp(ctx, project, projectRoot); ran {
				result.Summary = "run_native_tests has no suite to run in this project; " +
					"server ran verify_app instead: " + result.Summary
				return result, nil
			} else if note != "" {
				return finish(readToolResult{}, fmt.Errorf(
					"run_native_tests: no native test suite detected, and server auto-verify could not run (%s). "+
						"Do not guess a runner or retry run_native_tests; %s",
					note, verifyGuidance(projectRoot, name)))
			}
		}
	}
	if name == "set_plan" || name == "update_plan" {
		var items []planItem
		var planErr error
		duplicate := false
		if name == "set_plan" {
			before := agentPlan(project)
			items, planErr = setAgentPlan(project, args["items"])
			duplicate = planErr == nil && len(before) > 0 &&
				fmt.Sprint(before) == fmt.Sprint(items)
		} else {
			// Duplicate update_plan (same item, same status) is
			// idempotent: keep the first evidence, say so, and
			// do not manufacture another round of bookkeeping.
			id, status := argString(args, "id"), strings.ToLower(strings.TrimSpace(argString(args, "status")))
			for _, item := range agentPlan(project) {
				if item.ID == id && item.Status == status && status != "" {
					duplicate = true
					items = agentPlan(project)
					break
				}
			}
			if !duplicate {
				items, planErr = updateAgentPlan(project, id, status,
					argString(args, "evidence"))
			}
		}
		if planErr != nil {
			return finish(readToolResult{}, planErr)
		}
		summary := planSummaryLine(project)
		data := map[string]any{"plan": items}
		if duplicate {
			summary = "Duplicate " + name + " ignored; already recorded. " + summary
			data["duplicate"] = true
		}
		// Only verification remains and edits are unverified: the
		// server proves it now instead of spending model rounds
		// choosing a check.
		if report := agentWorkReport(project); onlyVerifyOpen(project) &&
			report.Edits > 0 && !report.Verified {
			if result, ran, note := config.autoVerifyApp(ctx, project, projectRoot); ran {
				summary += " " + result.Summary + " " + planSummaryLine(project)
				data["autoVerify"] = result.Data
				data["plan"] = agentPlan(project)
			} else if note != "" {
				summary += " Server auto-verify could not run: " + note + "."
				data["autoVerifyNote"] = note
			}
		}
		return finish(readToolResult{Summary: summary, Data: data}, nil)
	}
	if isReadTool(name) {
		if err := config.checkPermission(ctx, project, name, class, "Read with "+name, "", ""); err != nil {
			return finish(readToolResult{}, err)
		}
		if name == "read_file" {
			if entry, ok := lookupReadCache(project, args); ok {
				// Revalidate hash server-side (free); unchanged
				// repeat returns cached, never a counted failure.
				if fresh, err := config.executeReadTool(ctx, project, name, args); err == nil {
					if data, _ := fresh.Data.(map[string]any); data["hash"] == entry.hash {
						cached := entry.result
						cached.Summary += " (cached, hash unchanged — trust this read, do not re-read)"
						return finish(cached, nil)
					}
					storeReadCache(project, args, fresh)
					return finish(fresh, nil)
				}
			}
		}
		result, err := config.executeReadTool(ctx, project, name, args)
		if err == nil && name == "read_file" {
			storeReadCache(project, args, result)
		}
		return finish(result, err)
	}
	if name == "propose_change" || name == "propose_skill_change" {
		// A proposal writes nothing; the user's Accept is the permission.
		// Only a deny on writes stops proposals too.
		if config.loadPermissionsFor(agentIDFromContext(ctx))["write"] == "deny" {
			recordPermissionDenied(project, "write", name)
			return finish(readToolResult{}, errors.New(
				"refused: write tools are set to deny in Settings ▸ Agent ▸ Tool permissions, so no proposal was made. "+
					"Mark the plan item blocked with this refusal as evidence and report the blocker instead of retrying"))
		}
		if name == "propose_skill_change" {
			skillPath := cleanHistoryPath(argString(args, "path"))
			if _, _, ok := classifyAgentSkillPath(skillPath); !ok {
				return finish(readToolResult{}, fmt.Errorf(
					"refused: %s is not an agent skill file; propose_skill_change only edits CODECELOT.md, RULE.md, TDD.md, TEACHER.md, SKILLS.md, AGENTS.md, CLAUDE.md, Cursor rules, Copilot instructions, or skills/*.md", skillPath))
			}
			args["path"] = skillPath
		}
		change, item, err := changeFromArgs(projectRoot, args)
		if err != nil {
			return finish(readToolResult{}, err)
		}
		if item != nil && len(ruleValidationErrors(item.RuleIssues)) > 0 {
			return finish(readToolResult{}, fmt.Errorf(
				"rule definition needs fixing; no proposal was made. %s Redraft the structured rule with those fixes and propose again",
				formatRuleValidationIssues(ruleValidationErrors(item.RuleIssues))))
		}
		return finish(readToolResult{
			Tool:    name,
			Summary: fmt.Sprintf("Proposal ready for %s — not applied yet. The user accepts or rejects it in chat.", change.path),
			Data: map[string]any{
				"proposal": item, "diff": change.diff, "path": change.path,
			},
			Blocks: touchedBlocks(change.path, change.newText),
			Files:  []string{change.path}, Diff: change.diff, Proposal: item,
		}, nil)
	}
	prepared, err := config.prepareAgentTool(ctx, project, projectRoot, name, args)
	if err != nil {
		return finish(readToolResult{}, err)
	}
	if !prepared.skipPermission {
		if prepared.class != "" {
			class = prepared.class
		}
		if err := config.checkPermission(ctx, project, name, class, prepared.summary, prepared.detail, prepared.diff); err != nil {
			return finish(readToolResult{}, err)
		}
	}
	result, err := prepared.run()
	return finish(result, err)
}

// handleAgentTools lists every tool with its class, plus the table.
func (config serverConfig) handleAgentTools(response http.ResponseWriter, request *http.Request) {
	permissions := config.loadPermissions()
	writeJSON(response, http.StatusOK, map[string]any{
		"tools":       agentToolDefinitions(),
		"permissions": permissions,
		"classes":     permissionsView(permissions)["classes"],
	})
}

// handleAgentToolCall runs one tool for the MCP wrapper.
func (config serverConfig) handleAgentToolCall(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Project   string         `json:"project"`
		Name      string         `json:"name"`
		Arguments map[string]any `json:"arguments"`
	}
	if err := decodeToolJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	result, err := config.executeAgentTool(request.Context(), body.Project, body.Name, body.Arguments)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	writeJSON(response, http.StatusOK, result)
}
