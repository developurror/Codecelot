package main

// Headless MCP-only mode: no web UI, no editor. The same agent tool
// boundary (executeAgentTool) is served over MCP on stdio or HTTP, so
// external agents and subagent swarms get Codecelot's tools, permission
// classes, project confinement, secret refusal, and checkpoints without
// a browser. "ask" permissions have nobody to answer, so they refuse
// plainly unless the operator explicitly opts into treating ask as
// allow, or Discord mode (server/discord.go) posts the prompt to a
// human there. Editor-only checks (run_tests, check_rules, run_chain,
// proof_obligation) refuse immediately with the headless alternative
// named; run_native_tests runs server-side through the agent container.

import (
	"bufio"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

var mcpProtocolVersions = []string{"2024-11-05", "2025-03-26", "2025-06-18"}

// parseHeadlessPermissions reads CODECELOT_HEADLESS_PERMISSIONS like
// "read=allow,write=deny,destructive=deny". Unknown classes or modes are
// a startup error: a typo must never silently widen access.
func parseHeadlessPermissions(text string) (map[string]string, error) {
	permissions := map[string]string{}
	if strings.TrimSpace(text) == "" {
		return permissions, nil
	}
	for _, pair := range strings.Split(text, ",") {
		class, mode, found := strings.Cut(strings.TrimSpace(pair), "=")
		class, mode = strings.TrimSpace(class), strings.TrimSpace(mode)
		if !found || class == "" {
			return nil, fmt.Errorf("CODECELOT_HEADLESS_PERMISSIONS entry %q must look like write=deny", pair)
		}
		if _, known := defaultPermissions()[class]; !known {
			return nil, fmt.Errorf("CODECELOT_HEADLESS_PERMISSIONS: unknown permission class %q (read, runChecks, write, runProject, destructive)", class)
		}
		if !validPermissionMode(mode) {
			return nil, fmt.Errorf("CODECELOT_HEADLESS_PERMISSIONS: %s must be allow, ask, or deny, not %q", class, mode)
		}
		permissions[class] = mode
	}
	return permissions, nil
}

// headlessBindNeedsToken reports whether an HTTP bind address reaches
// beyond this machine. An empty host binds every interface.
func headlessBindNeedsToken(address string) bool {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return true
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		return true
	}
	ip := net.ParseIP(host)
	return ip == nil || !ip.IsLoopback()
}

// validateHeadless refuses unsafe headless setups at startup, plainly.
func (config serverConfig) validateHeadless(stdio bool) error {
	if config.headlessAsk != "" && config.headlessAsk != "deny" && config.headlessAsk != "allow" {
		return fmt.Errorf("CODECELOT_HEADLESS_ASK must be deny or allow, not %q", config.headlessAsk)
	}
	if !stdio && config.mcpToken == "" && headlessBindNeedsToken(config.address) {
		return fmt.Errorf("headless HTTP on %s reaches beyond this machine, so CODECELOT_MCP_TOKEN must be set (clients send it as Authorization: Bearer <token>); or bind loopback with CODECELOT_ADDR=127.0.0.1:8080", config.address)
	}
	return nil
}

// Per-project write lock: swarm agents sharing one project serialize
// write/run/destructive calls so edits cannot interleave mid-tool.
// Reads stay parallel. One plan per project is still shared state, so
// one project (or worktree) per agent remains the clean swarm shape.
var headlessProjectLocks sync.Map // project -> *sync.Mutex

func lockHeadlessProject(project string) func() {
	mutex, _ := headlessProjectLocks.LoadOrStore(project, &sync.Mutex{})
	lock := mutex.(*sync.Mutex)
	lock.Lock()
	return lock.Unlock
}

type mcpRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

// handleMCPMessage answers one JSON-RPC message. Notifications (no id)
// return nil. project is the connection's default project; a tools/call
// may override it with params.project.
func (config serverConfig) handleMCPMessage(ctx context.Context, project string, raw []byte) []byte {
	var request mcpRequest
	if json.Unmarshal(raw, &request) != nil {
		return mcpError(nil, -32700, "parse error")
	}
	if len(request.ID) == 0 {
		return nil // notification
	}
	switch request.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(request.Params, &params)
		version := mcpProtocolVersions[len(mcpProtocolVersions)-1]
		for _, supported := range mcpProtocolVersions {
			if params.ProtocolVersion == supported {
				version = supported
			}
		}
		askNote := "ask refuses because nobody can answer, deny refuses plainly. "
		if config.discord && config.discordApprovalChannelID != "" {
			askNote = "ask posts an Approve/Deny prompt to the operator's Discord channel and waits for a human, deny refuses plainly. "
		}
		return mcpResult(request.ID, map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo":      map[string]any{"name": "codecelot-headless", "version": "0.0.1"},
			"instructions": "Codecelot headless: MCP tools only, no editor UI. " +
				"Permission classes (read, runChecks, write, runProject, destructive) are set by the operator; " +
				askNote + "Writes and commands checkpoint " +
				"first through the agent container. Secret files are always refused. Editor-only checks " +
				"(run_tests, check_rules, run_chain, proof_obligation) do not run headless; verify with " +
				"run_native_tests (list_native_tests names the suite) and verify_app. Record a plan with " +
				"set_plan and do not claim done with open items or unverified edits.",
		})
	case "ping":
		return mcpResult(request.ID, map[string]any{})
	case "tools/list":
		tools := []map[string]any{}
		for _, def := range agentToolDefinitions() {
			tools = append(tools, map[string]any{
				"name": def.Name, "description": def.Description,
				"inputSchema": def.InputSchema, "annotations": def.Annotations,
			})
		}
		return mcpResult(request.ID, map[string]any{"tools": tools})
	case "tools/call":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
			Project   string         `json:"project"`
		}
		if json.Unmarshal(request.Params, &params) != nil || params.Name == "" {
			return mcpError(request.ID, -32602, "tools/call needs params.name and params.arguments")
		}
		callProject := params.Project
		if callProject == "" {
			callProject = project
		}
		if callProject == "" {
			return mcpResult(request.ID, mcpToolError(
				"no project named: set CODECELOT_PROJECT, send X-Codecelot-Project, or pass params.project"))
		}
		result, err := config.executeAgentTool(ctx, callProject, params.Name, params.Arguments)
		if err != nil {
			return mcpResult(request.ID, mcpToolError(err.Error()))
		}
		return mcpResult(request.ID, mcpToolResult(result))
	default:
		return mcpError(request.ID, -32601, "method not found: "+request.Method)
	}
}

func mcpResult(id json.RawMessage, result any) []byte {
	encoded, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
	return encoded
}

func mcpError(id json.RawMessage, code int, message string) []byte {
	if len(id) == 0 {
		id = json.RawMessage("null")
	}
	encoded, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": id,
		"error": map[string]any{"code": code, "message": message},
	})
	return encoded
}

func mcpToolError(text string) map[string]any {
	return map[string]any{
		"content": []map[string]any{{"type": "text", "text": text}},
		"isError": true,
	}
}

// mcpToolResult mirrors the harness wrapper: capped text envelope plus
// the full structured result; failed/unchecked checks are tool errors.
func mcpToolResult(result readToolResult) map[string]any {
	encoded, _ := json.Marshal(result)
	text := string(encoded)
	if len(text) > 16000 {
		trimmed, _ := json.Marshal(map[string]any{
			"tool": result.Tool, "status": result.Status, "summary": result.Summary,
			"plan": result.Plan, "verified": result.Verified, "files": result.Files,
			"edited": result.Edited, "truncated": true,
			"note":    "result trimmed; narrow the request to see the rest",
			"preview": text[:12000],
		})
		text = string(trimmed)
	}
	out := map[string]any{
		"content":           []map[string]any{{"type": "text", "text": text}},
		"structuredContent": result,
	}
	if result.Status == "failed" || result.Status == "unchecked" {
		out["isError"] = true
	}
	return out
}

// runMCPStdio serves MCP newline-delimited on stdin/stdout. Stdout is
// protocol only; logs go to stderr. Messages run in order.
func (config serverConfig) runMCPStdio(ctx context.Context, input io.Reader, output io.Writer) error {
	scanner := bufio.NewScanner(input)
	scanner.Buffer(make([]byte, 0, 64<<10), 8<<20)
	writer := bufio.NewWriter(output)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		// Batch arrays are not current MCP; answering each entry
		// keeps older clients working, same as the harness wrapper.
		messages := [][]byte{[]byte(line)}
		if strings.HasPrefix(line, "[") {
			var batch []json.RawMessage
			if json.Unmarshal([]byte(line), &batch) == nil {
				messages = messages[:0]
				for _, entry := range batch {
					messages = append(messages, entry)
				}
			}
		}
		for _, message := range messages {
			if reply := config.handleMCPMessage(ctx, config.defaultProject, message); reply != nil {
				_, _ = writer.Write(append(reply, '\n'))
				_ = writer.Flush()
			}
		}
	}
	return scanner.Err()
}

// newHeadlessHandler is the stripped HTTP surface: health plus MCP,
// plus Discord interactions when Discord mode pairs with it. No UI,
// no file API, no provider keys. Approvals arrive as signed Discord
// button clicks, never as an unauthenticated approvals endpoint.
func (config serverConfig) newHeadlessHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(response http.ResponseWriter, request *http.Request) {
		mode := "headless"
		if config.discord {
			mode = "discord-headless"
		}
		writeJSON(response, http.StatusOK, map[string]any{
			"status": "ok", "mode": mode,
			"workspace": workspaceBase(config.workspaceRoot),
		})
	})
	mux.HandleFunc("POST /mcp", config.handleMCPHTTP)
	if config.discord {
		mux.HandleFunc("POST /discord/interactions", config.handleDiscordInteraction)
	}
	mux.HandleFunc("/", func(response http.ResponseWriter, request *http.Request) {
		surface := "POST /mcp (and GET /api/health)"
		if config.discord {
			surface = "POST /mcp and POST /discord/interactions (and GET /api/health)"
		}
		writeError(response, http.StatusNotFound, errors.New(
			"headless mode serves "+surface+". There is no web UI or file API in this mode"))
	})
	return mux
}

func workspaceBase(root string) string {
	parts := strings.Split(strings.TrimRight(root, "/"), "/")
	return parts[len(parts)-1]
}

// handleMCPHTTP is streamable-HTTP shaped, stateless: one JSON-RPC
// message (or batch) per POST, JSON reply, no server-sent events.
func (config serverConfig) handleMCPHTTP(response http.ResponseWriter, request *http.Request) {
	// A visited page must not drive /mcp in loopback no-token mode;
	// MCP clients send no Origin, local inspectors a loopback one.
	if crossOriginBrowserRequest(request, false) {
		writeError(response, http.StatusForbidden,
			errors.New("refused: cross-origin browser request to the local MCP endpoint"))
		return
	}
	if config.mcpToken != "" {
		given := strings.TrimPrefix(request.Header.Get("Authorization"), "Bearer ")
		if subtle.ConstantTimeCompare([]byte(given), []byte(config.mcpToken)) != 1 {
			writeError(response, http.StatusUnauthorized, errors.New(
				"missing or wrong MCP token: send Authorization: Bearer <CODECELOT_MCP_TOKEN>"))
			return
		}
	}
	body, err := io.ReadAll(io.LimitReader(request.Body, 8<<20))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	project := request.Header.Get("X-Codecelot-Project")
	if project == "" {
		project = request.URL.Query().Get("project")
	}
	if project == "" {
		project = config.defaultProject
	}
	trimmed := strings.TrimSpace(string(body))
	messages := [][]byte{body}
	if strings.HasPrefix(trimmed, "[") {
		var batch []json.RawMessage
		if json.Unmarshal(body, &batch) == nil {
			messages = messages[:0]
			for _, entry := range batch {
				messages = append(messages, entry)
			}
		}
	}
	replies := []json.RawMessage{}
	for _, message := range messages {
		if reply := config.handleMCPMessage(request.Context(), project, message); reply != nil {
			replies = append(replies, reply)
		}
	}
	if len(replies) == 0 {
		response.WriteHeader(http.StatusAccepted)
		return
	}
	response.Header().Set("Content-Type", "application/json")
	if len(replies) == 1 {
		_, _ = response.Write(replies[0])
		return
	}
	encoded, _ := json.Marshal(replies)
	_, _ = response.Write(encoded)
}

// runHeadlessNativeTests runs the chosen native suite server-side
// through the agent container, for headless mode where no editor can
// pick up the browser job. Exit code decides pass/fail.
func (config serverConfig) runHeadlessNativeTests(ctx context.Context, project, projectRoot string, args map[string]any) (readToolResult, error) {
	suites := detectNativeSuites(projectRoot)
	runner := argString(args, "runner")
	dir := argString(args, "dir")
	command := argString(args, "command")
	var suite *nativeSuite
	if runner == "custom" {
		argv, err := splitNativeCommand(command)
		if err != nil {
			return readToolResult{}, fmt.Errorf("run_native_tests: %w", err)
		}
		suite = &nativeSuite{ID: "custom", Runner: "custom", Label: "Custom command", Dir: dir, Command: argv, Evidence: "given by the agent"}
	} else if runner != "" {
		for index := range suites {
			if suites[index].Runner == runner && (dir == "" || suites[index].Dir == dir) {
				suite = &suites[index]
				break
			}
		}
		if suite == nil {
			return readToolResult{}, fmt.Errorf(
				"run_native_tests: no %s suite detected in this project; call list_native_tests and use the chosen suite", runner)
		}
	} else {
		chosen, _, _ := chosenNativeSuite(projectRoot, suites)
		suite = chosen
	}
	if suite == nil {
		return readToolResult{}, errors.New(
			"run_native_tests: no native test suite detected and no custom command saved. Do not guess a runner; check package.json/project files or ask the user")
	}
	if suite.Dir != "" {
		if _, err := resolveProjectPath(projectRoot, suite.Dir); err != nil {
			return readToolResult{}, err
		}
	}
	reply, err := config.sidecarCall(ctx, http.MethodPost, "/run", map[string]any{
		"project": project, "command": suite.Command, "dir": suite.Dir,
		"timeoutMs": 300000,
	}, 330*time.Second)
	if err != nil {
		return readToolResult{}, err
	}
	code, _ := reply["code"].(float64)
	stdout, _ := reply["stdout"].(string)
	stderr, _ := reply["stderr"].(string)
	summary := fmt.Sprintf("%s (%s) finished with exit code %v in headless mode. Checkpoint %s made first.",
		suite.Label, strings.Join(suite.Command, " "), reply["code"], checkpointID(reply["checkpoint"]))
	return readToolResult{
		Tool: "run_native_tests", Summary: summary,
		Data: map[string]any{
			"runner": suite.Runner, "label": suite.Label, "dir": suite.Dir,
			"command": suite.Command, "exitCode": code,
			"stdout": tailText(stdout, 8000), "stderr": tailText(stderr, 8000),
			"checkpoint": reply["checkpoint"], "headless": true,
		},
		Checkpoint: reply["checkpoint"],
	}, nil
}

// headlessFromEnv fills headless fields from the environment where set;
// empty variables leave config-file values alone. Flags in main win.
func (config *serverConfig) headlessFromEnv() error {
	if value := os.Getenv("CODECELOT_HEADLESS"); value == "1" || strings.EqualFold(value, "true") {
		config.headless = true
	}
	if value := os.Getenv("CODECELOT_MCP_TOKEN"); value != "" {
		config.mcpToken = value
	}
	if value := os.Getenv("CODECELOT_HEADLESS_ASK"); value != "" {
		config.headlessAsk = strings.ToLower(strings.TrimSpace(value))
	}
	if value := os.Getenv("CODECELOT_PROJECT"); value != "" {
		config.defaultProject = value
	}
	if value := os.Getenv("CODECELOT_HEADLESS_PERMISSIONS"); value != "" {
		permissions, err := parseHeadlessPermissions(value)
		if err != nil {
			return err
		}
		config.headlessPermissions = permissions
	}
	return nil
}
