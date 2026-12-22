package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeSidecar stands in for the agent container: checkpoints, processes,
// terminal runs. It records calls and the demo file's content at
// checkpoint time, so tests can prove the checkpoint came first.
type fakeSidecar struct {
	mu             sync.Mutex
	calls          []string
	bodies         []map[string]any
	checkpointAt   string
	processStatus  string
	alreadyRunning bool
	projectFile    string
}

func (fake *fakeSidecar) handler() http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(request.Body).Decode(&body)
		fake.mu.Lock()
		fake.calls = append(fake.calls, request.Method+" "+request.URL.Path)
		fake.bodies = append(fake.bodies, body)
		fake.mu.Unlock()
		write := func(value any) {
			response.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(response).Encode(value)
		}
		switch request.URL.Path {
		case "/checkpoints/create":
			if fake.projectFile != "" {
				content, _ := os.ReadFile(fake.projectFile)
				fake.mu.Lock()
				fake.checkpointAt = string(content)
				fake.mu.Unlock()
			}
			write(map[string]any{"checkpoint": map[string]any{
				"id": "cp-1", "kind": "copy", "reason": body["reason"],
			}})
		case "/checkpoints":
			write(map[string]any{"checkpoints": []any{
				map[string]any{"id": "cp-1", "kind": "copy"},
			}})
		case "/checkpoints/restore":
			write(map[string]any{"restored": map[string]any{"id": body["id"]}})
		case "/process/start":
			write(map[string]any{
				"process": map[string]any{
					"id": float64(7), "status": "running", "logs": "starting\n",
					"script": body["script"], "command": body["command"], "dir": body["dir"],
				},
				"checkpoint":     map[string]any{"id": "cp-2"},
				"alreadyRunning": fake.alreadyRunning,
			})
		case "/process":
			status := fake.processStatus
			if status == "" {
				status = "exited"
			}
			write(map[string]any{"processes": []any{
				map[string]any{"id": float64(7), "status": status, "exitCode": float64(0), "logs": "done\n"},
			}})
		case "/process/stop":
			write(map[string]any{"process": map[string]any{"id": body["id"], "status": "stopped"}})
		case "/run":
			write(map[string]any{
				"code": float64(0), "stdout": "ran\n", "stderr": "",
				"checkpoint": map[string]any{"id": "cp-3"},
			})
		default:
			response.WriteHeader(http.StatusNotFound)
			write(map[string]any{"error": "unknown"})
		}
	})
}

func agentToolFixture(t *testing.T) (serverConfig, http.Handler, *fakeSidecar, string) {
	t.Helper()
	resetAgentToolState()
	config, handler := readToolFixture(t)
	project := filepath.Join(config.workspaceRoot, "demo")
	fake := &fakeSidecar{projectFile: filepath.Join(project, "main.js")}
	sidecar := httptest.NewServer(fake.handler())
	t.Cleanup(sidecar.Close)
	t.Setenv("CODECELOT_AGENT_URL", sidecar.URL)
	return config, handler, fake, project
}

func TestAgentToolDefinitionsAndClasses(t *testing.T) {
	defs := agentToolDefinitions()
	if len(defs) != 48 {
		t.Fatalf("tool count %d, want 48", len(defs))
	}
	byName := map[string]readToolDef{}
	for _, def := range defs {
		byName[def.Name] = def
		if def.Permission == "" || def.Description == "" {
			t.Fatalf("tool %s missing class or description", def.Name)
		}
	}
	for name, class := range map[string]string{
		"read_file": "read", "run_tests": "runChecks", "edit_file": "write",
		"install_project": "runProject", "delete_file": "destructive",
		"git_status": "read", "git_diff": "read", "file_history": "read",
		"git_stage": "write", "git_commit": "write", "git_branch": "write",
		"list_skills": "read", "propose_skill_change": "write", "rule_templates": "read",
		"list_native_tests": "read", "run_native_tests": "runChecks",
	} {
		if byName[name].Permission != class {
			t.Fatalf("%s class %q, want %q", name, byName[name].Permission, class)
		}
	}
	direct := directToolDefinitions()
	// +1: find_tools, the lazy-discovery meta tool (not an agent tool).
	if len(direct) != len(defs)+1 {
		t.Fatalf("direct definitions %d, want %d", len(direct), len(defs)+1)
	}
}

func TestPermissionsTableDefaultsSaveAndValidation(t *testing.T) {
	config, handler, _, _ := agentToolFixture(t)
	if got := config.loadPermissions(); got["destructive"] != "ask" || got["write"] != "allow" {
		t.Fatalf("defaults: %v", got)
	}
	recorder := doProviderRequest(handler, http.MethodPut, "/api/agent/permissions",
		`{"permissions":{"write":"ask","destructive":"deny"}}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("save permissions: %d %s", recorder.Code, recorder.Body.String())
	}
	if got := config.loadPermissions(); got["write"] != "ask" || got["destructive"] != "deny" {
		t.Fatalf("saved permissions: %v", got)
	}
	recorder = doProviderRequest(handler, http.MethodGet, "/api/agent/permissions", "")
	if !strings.Contains(recorder.Body.String(), `"id":"runChecks"`) ||
		!strings.Contains(recorder.Body.String(), `"mode":"ask"`) {
		t.Fatalf("permissions view: %s", recorder.Body.String())
	}
	recorder = doProviderRequest(handler, http.MethodPut, "/api/agent/permissions",
		`{"permissions":{"write":"sometimes"}}`)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("bad mode accepted: %d", recorder.Code)
	}
	info, err := os.Stat(config.permissionsPath())
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("permissions file mode: %v %v", info, err)
	}
}

func TestEditWriteProposeApplyWithCheckpointAndDiff(t *testing.T) {
	config, _, fake, project := agentToolFixture(t)
	ctx := context.Background()

	result, err := config.executeAgentTool(ctx, "demo", "edit_file", map[string]any{
		"path": "main.js", "oldText": "return { posts: [], page };",
		"newText": "return { posts: [], page, total: 0 };",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !result.Edited || checkpointID(result.Checkpoint) != "cp-1" ||
		!strings.Contains(result.Diff, "+  return { posts: [], page, total: 0 };") ||
		!strings.Contains(result.Summary, "Checkpoint cp-1") {
		t.Fatalf("edit result: %+v", result)
	}
	if !strings.Contains(fake.checkpointAt, "return { posts: [], page };") {
		t.Fatalf("checkpoint was not taken before the write: %q", fake.checkpointAt)
	}
	content, _ := os.ReadFile(filepath.Join(project, "main.js"))
	if !strings.Contains(string(content), "total: 0") {
		t.Fatalf("file not edited: %s", content)
	}
	if len(result.Blocks) == 0 || result.EventID == 0 {
		t.Fatalf("edit should light blocks and record an event: %+v", result)
	}

	// Exact-text guard and secret refusal.
	if _, err := config.executeAgentTool(ctx, "demo", "edit_file", map[string]any{
		"path": "main.js", "oldText": "not there", "newText": "x",
	}); err == nil || !strings.Contains(err.Error(), "occurs 0 times") {
		t.Fatalf("occurrence guard: %v", err)
	}
	for _, path := range []string{".env", "../outside.js", ".git/config", "node_modules/x.js"} {
		if _, err := config.executeAgentTool(ctx, "demo", "write_file", map[string]any{
			"path": path, "content": "x",
		}); err == nil {
			t.Fatalf("write to %s must be refused", path)
		}
	}

	// write_file creates folders; createOnly refuses a second write.
	result, err = config.executeAgentTool(ctx, "demo", "write_file", map[string]any{
		"path": "notes/hello.txt", "content": "hello\n", "createOnly": true,
	})
	if err != nil || !strings.Contains(result.Summary, "Created notes/hello.txt") {
		t.Fatalf("create file: %+v %v", result, err)
	}
	if _, err := config.executeAgentTool(ctx, "demo", "write_file", map[string]any{
		"path": "notes/hello.txt", "content": "again\n", "createOnly": true,
	}); err == nil {
		t.Fatal("createOnly must refuse an existing file")
	}

	// propose_change writes nothing and carries a diff + proposal.
	result, err = config.executeAgentTool(ctx, "demo", "propose_change", map[string]any{
		"path": "main.js", "oldText": "total: 0", "newText": "total: 1",
		"title": "Bump total",
	})
	if err != nil || result.Proposal == nil || result.Proposal.Mode != "file" ||
		!strings.Contains(result.Diff, "+  return { posts: [], page, total: 1 };") {
		t.Fatalf("proposal: %+v %v", result, err)
	}
	content, _ = os.ReadFile(filepath.Join(project, "main.js"))
	if strings.Contains(string(content), "total: 1") {
		t.Fatal("proposal must not write")
	}

	// apply_change replace swaps one block; append lands in the Vue script.
	result, err = config.executeAgentTool(ctx, "demo", "apply_change", map[string]any{
		"file": "main.js", "mode": "replace", "blockName": "fetchPage",
		"newCode": "function fetchPage(page) {\n  return { posts: [], page, total: 2 };\n}",
	})
	if err != nil {
		t.Fatal(err)
	}
	if data, ok := result.Data.(map[string]any); !ok || data["verified"] != true || !strings.Contains(result.Summary, "verified it there") {
		t.Fatalf("apply_change must verify persistence: %+v", result)
	}
	content, _ = os.ReadFile(filepath.Join(project, "main.js"))
	if !strings.Contains(string(content), "total: 2") || !strings.Contains(string(content), "loadFeed") {
		t.Fatalf("replace block: %s", content)
	}
	if _, err := config.executeAgentTool(ctx, "demo", "apply_change", map[string]any{
		"file": "Feed.vue", "mode": "append",
		"newCode": "function helper() { return 1; }",
	}); err != nil {
		t.Fatal(err)
	}
	content, _ = os.ReadFile(filepath.Join(project, "Feed.vue"))
	if strings.Index(string(content), "helper") > strings.Index(string(content), "</script>") {
		t.Fatalf("append landed outside the script section: %s", content)
	}
}

func TestWriteWithoutCheckpointDoesNotHappen(t *testing.T) {
	config, _, _, project := agentToolFixture(t)
	t.Setenv("CODECELOT_AGENT_URL", "http://127.0.0.1:1")
	_, err := config.executeAgentTool(context.Background(), "demo", "edit_file", map[string]any{
		"path": "main.js", "oldText": "posts: []", "newText": "posts: [1]",
	})
	if err == nil || !strings.Contains(err.Error(), "checkpoint failed") ||
		!strings.Contains(err.Error(), "propose_change") {
		t.Fatalf("checkpoint failure must refuse plainly: %v", err)
	}
	content, _ := os.ReadFile(filepath.Join(project, "main.js"))
	if strings.Contains(string(content), "posts: [1]") {
		t.Fatal("file changed without a checkpoint")
	}
}

// answerApproval waits for one pending approval and decides it.
func answerApproval(t *testing.T, handler http.Handler, decision string) map[string]any {
	t.Helper()
	for attempt := 0; attempt < 100; attempt++ {
		recorder := doProviderRequest(handler, http.MethodGet, "/api/agent/approvals?project=demo", "")
		var parsed struct {
			Approvals []map[string]any `json:"approvals"`
		}
		_ = json.Unmarshal(recorder.Body.Bytes(), &parsed)
		if len(parsed.Approvals) > 0 {
			approval := parsed.Approvals[0]
			id := int64(approval["id"].(float64))
			body := `{"decision":"` + decision + `"}`
			decided := doProviderRequest(handler, http.MethodPost,
				"/api/agent/approvals/"+strconv.FormatInt(id, 10), body)
			if decided.Code != http.StatusOK {
				t.Fatalf("decide approval: %d %s", decided.Code, decided.Body.String())
			}
			return approval
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("no approval appeared")
	return nil
}

func TestAskDenySessionAndDenyModes(t *testing.T) {
	config, handler, _, project := agentToolFixture(t)
	ctx := context.Background()
	if err := os.WriteFile(filepath.Join(project, "gone.txt"), []byte("bye\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Destructive asks by default: deny keeps the file.
	done := make(chan error, 1)
	go func() {
		_, err := config.executeAgentTool(ctx, "demo", "delete_file", map[string]any{"path": "gone.txt"})
		done <- err
	}()
	approval := answerApproval(t, handler, "deny")
	if approval["class"] != "destructive" || approval["summary"] != "Delete gone.txt" ||
		!strings.Contains(approval["diff"].(string), "-bye") {
		t.Fatalf("approval shape: %v", approval)
	}
	if err := <-done; err == nil || !strings.Contains(err.Error(), "denied") {
		t.Fatalf("deny result: %v", err)
	}
	if _, err := os.Stat(filepath.Join(project, "gone.txt")); err != nil {
		t.Fatal("denied delete removed the file")
	}
	// Allow for session: first delete asks, second does not.
	go func() {
		_, err := config.executeAgentTool(ctx, "demo", "delete_file", map[string]any{"path": "gone.txt"})
		done <- err
	}()
	answerApproval(t, handler, "allow_session")
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(project, "gone2.txt"), []byte("bye\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := config.executeAgentTool(ctx, "demo", "delete_file",
		map[string]any{"path": "gone2.txt"}); err != nil {
		t.Fatalf("session grant should skip the prompt: %v", err)
	}
	// Deny mode refuses writes and proposals without prompting.
	permissions := config.loadPermissions()
	permissions["write"] = "deny"
	if err := config.savePermissions(permissions); err != nil {
		t.Fatal(err)
	}
	if _, err := config.executeAgentTool(ctx, "demo", "edit_file", map[string]any{
		"path": "main.js", "oldText": "posts: []", "newText": "posts: [1]",
	}); err == nil || !strings.Contains(err.Error(), "set to deny") {
		t.Fatalf("write deny: %v", err)
	}
	if _, err := config.executeAgentTool(ctx, "demo", "propose_change", map[string]any{
		"path": "main.js", "content": "x",
	}); err == nil || !strings.Contains(err.Error(), "set to deny") {
		t.Fatalf("proposal deny: %v", err)
	}
}

func TestBrowserCheckJobsAndTimeout(t *testing.T) {
	config, handler, _, _ := agentToolFixture(t)
	type outcome struct {
		result readToolResult
		err    error
	}
	done := make(chan outcome, 1)
	go func() {
		result, err := config.executeAgentTool(context.Background(), "demo", "run_tests",
			map[string]any{"block": "loadFeed"})
		done <- outcome{result, err}
	}()
	var jobID int64
	for attempt := 0; attempt < 100 && jobID == 0; attempt++ {
		recorder := doProviderRequest(handler, http.MethodGet, "/api/agent/tool-jobs?project=demo", "")
		var parsed struct {
			Jobs []struct {
				ID   int64  `json:"id"`
				Tool string `json:"tool"`
			} `json:"jobs"`
		}
		_ = json.Unmarshal(recorder.Body.Bytes(), &parsed)
		if len(parsed.Jobs) > 0 {
			jobID = parsed.Jobs[0].ID
			if parsed.Jobs[0].Tool != "run_tests" {
				t.Fatalf("job tool %q", parsed.Jobs[0].Tool)
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	if jobID == 0 {
		t.Fatal("browser job never appeared")
	}
	recorder := doProviderRequest(handler, http.MethodPost,
		"/api/agent/tool-jobs/"+strconv.FormatInt(jobID, 10)+"/result",
		`{"result":{"summary":"2/2 tests passed","data":{"total":2,"passed":2,"failed":0},`+
			`"blocks":[{"file":"main.js","name":"loadFeed"}],"files":["main.test.js"]}}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("job result: %d %s", recorder.Code, recorder.Body.String())
	}
	got := <-done
	if got.err != nil || got.result.Summary != "2/2 tests passed" || len(got.result.Blocks) != 1 {
		t.Fatalf("job outcome: %+v %v", got.result, got.err)
	}
	// No editor picking up: plain timeout.
	oldTimeout := browserJobTimeout
	browserJobTimeout = 50 * time.Millisecond
	defer func() { browserJobTimeout = oldTimeout }()
	if _, err := config.executeAgentTool(context.Background(), "demo", "check_rules",
		map[string]any{}); err == nil || !strings.Contains(err.Error(), "Open the demo project") {
		t.Fatalf("job timeout: %v", err)
	}
	// Bad chain shape is refused before any job exists.
	if _, err := config.executeAgentTool(context.Background(), "demo", "run_chain",
		map[string]any{"blocks": []any{}}); err == nil {
		t.Fatal("empty chain must be refused")
	}
}

func TestProjectCommandsAndStatus(t *testing.T) {
	config, _, fake, project := agentToolFixture(t)
	ctx := context.Background()
	permissions := config.loadPermissions()
	permissions["destructive"] = "allow"
	if err := config.savePermissions(permissions); err != nil {
		t.Fatal(err)
	}
	// Nested package.json with a pnpm lockfile.
	client := filepath.Join(project, "client")
	if err := os.MkdirAll(client, 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(client, "package.json"),
		[]byte(`{"scripts":{"dev":"vite"}}`), 0o644)
	_ = os.WriteFile(filepath.Join(client, "pnpm-lock.yaml"), []byte("lockfileVersion: 9\n"), 0o644)

	result, err := config.executeAgentTool(ctx, "demo", "install_project", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(result.Summary, "pnpm install in client") ||
		!strings.Contains(result.Summary, "exited (exit 0)") ||
		checkpointID(result.Checkpoint) != "cp-2" {
		t.Fatalf("install result: %+v", result)
	}
	result, err = config.executeAgentTool(ctx, "demo", "run_command", map[string]any{
		"argv": []any{"npm", "test"}, "dir": "client",
	})
	if err != nil || !strings.Contains(result.Summary, "npm test finished (exit 0)") {
		t.Fatalf("argv command: %+v %v", result, err)
	}
	foundRunDir := false
	for _, body := range fake.bodies {
		if body["dir"] == "client" && body["command"] != nil {
			foundRunDir = true
		}
	}
	if !foundRunDir {
		t.Fatalf("run dir not forwarded: %v", fake.bodies)
	}
	result, err = config.executeAgentTool(ctx, "demo", "run_command", map[string]any{
		"script": "dev", "dir": "client",
	})
	if err != nil || !strings.Contains(result.Summary, "npm run dev in client is running") {
		t.Fatalf("script command: %+v %v", result, err)
	}
	// Starting the same script again reuses the live process:
	// success with a restart note, never a FAILED check.
	fake.alreadyRunning = true
	result, err = config.executeAgentTool(ctx, "demo", "run_command", map[string]any{
		"script": "dev", "dir": "client",
	})
	if err != nil || !strings.Contains(result.Summary, "already running (process 7); reusing it") ||
		result.Status == "failed" || strings.Contains(result.Summary, "FAILED") ||
		result.Checkpoint != nil {
		t.Fatalf("already running reuse: %+v %v", result, err)
	}
	fake.alreadyRunning = false
	result, err = config.executeAgentTool(ctx, "demo", "project_status", map[string]any{})
	if err != nil || !strings.Contains(result.Summary, "checkpoints") {
		t.Fatalf("status: %+v %v", result, err)
	}
	fake.processStatus = "running"
	result, err = config.executeAgentTool(ctx, "demo", "stop_command", map[string]any{"id": float64(7)})
	if err != nil || !strings.Contains(result.Summary, "Stopped process 7") || !strings.Contains(result.Summary, "verified") {
		t.Fatalf("stop: %+v %v", result, err)
	}
	result, err = config.executeAgentTool(ctx, "demo", "list_checkpoints", map[string]any{})
	if err != nil || !strings.Contains(result.Summary, "1 checkpoints") {
		t.Fatalf("checkpoints: %+v %v", result, err)
	}
	result, err = config.executeAgentTool(ctx, "demo", "restore_checkpoint", map[string]any{"id": "cp-1"})
	if err != nil || !result.Edited {
		t.Fatalf("restore: %+v %v", result, err)
	}
	// Monitor: localhost answers, anything else is refused before polling.
	app := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		response.WriteHeader(http.StatusOK)
	}))
	defer app.Close()
	result, err = config.executeAgentTool(ctx, "demo", "monitor_health", map[string]any{"url": app.URL})
	if err != nil || !strings.Contains(result.Summary, "answers (HTTP 200") {
		t.Fatalf("monitor: %+v %v", result, err)
	}
	if _, err := config.executeAgentTool(ctx, "demo", "monitor_health",
		map[string]any{"url": "http://example.com:8080"}); err == nil {
		t.Fatal("non-localhost monitor must be refused")
	}
}

func TestNativePermissionCheckEndpoint(t *testing.T) {
	config, handler, _, _ := agentToolFixture(t)
	permissions := config.loadPermissions()
	permissions["write"] = "deny"
	if err := config.savePermissions(permissions); err != nil {
		t.Fatal(err)
	}
	recorder := doProviderRequest(handler, http.MethodPost, "/api/agent/permissions/check",
		`{"project":"demo","tool":"Edit main.js","class":"write","summary":"Edit main.js"}`)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"allowed":false`) {
		t.Fatalf("native check deny: %d %s", recorder.Code, recorder.Body.String())
	}
	recorder = doProviderRequest(handler, http.MethodPost, "/api/agent/permissions/check",
		`{"project":"demo","tool":"Read main.js","class":"read","summary":"Read main.js"}`)
	if !strings.Contains(recorder.Body.String(), `"allowed":true`) {
		t.Fatalf("native check allow: %s", recorder.Body.String())
	}
}

func TestUnifiedDiffHunks(t *testing.T) {
	oldText := "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n"
	newText := "one\ntwo\nTHREE\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n"
	diff := unifiedDiff("a.txt", oldText, newText)
	for _, want := range []string{"--- a/a.txt", "+++ b/a.txt", "-three", "+THREE", "-ten", "+TEN", "@@ -"} {
		if !strings.Contains(diff, want) {
			t.Fatalf("diff missing %q:\n%s", want, diff)
		}
	}
	if unifiedDiff("a.txt", oldText, oldText) != "" {
		t.Fatal("identical text must diff empty")
	}
	created := unifiedDiff("new.txt", "", "hello\n")
	if !strings.Contains(created, "+hello") {
		t.Fatalf("created diff: %s", created)
	}
}

func TestToolEventsPoll(t *testing.T) {
	config, handler, _, _ := agentToolFixture(t)
	if _, err := config.executeAgentTool(context.Background(), "demo", "list_files",
		map[string]any{}); err != nil {
		t.Fatal(err)
	}
	recorder := doProviderRequest(handler, http.MethodGet,
		"/api/agent/tool-events?project=demo&since=0", "")
	if !strings.Contains(recorder.Body.String(), `"tool":"list_files"`) ||
		!strings.Contains(recorder.Body.String(), `"latest":`) {
		t.Fatalf("events: %s", recorder.Body.String())
	}
}

func TestProposeStructuredRuleWritesNothingAndApplyRefuses(t *testing.T) {
	config, _, _, project := agentToolFixture(t)
	ctx := context.Background()
	result, err := config.executeAgentTool(ctx, "demo", "propose_change", map[string]any{
		"file": ".codecelot/rules", "mode": "append",
		"title":       "newCode is the plain-language rule text. Fill every field the request implies.",
		"description": "newCode is the plain-language rule text. Fill every field the request implies.",
		"newCode":     "The page result is never below 1.",
		"rule": map[string]any{
			"text": "The page result is never below 1.", "kind": "contract-generated",
			"post": "result >= 1", "domain": map[string]any{"page": map[string]any{"min": 0, "max": 200}},
			"cases": 100, "seed": 1,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Proposal == nil || result.Proposal.Rule == nil ||
		result.Proposal.Rule.Kind != "contract-generated" ||
		result.Proposal.Rule.Post != "result >= 1" {
		t.Fatalf("rule proposal %+v", result.Proposal)
	}
	if result.Proposal.Title != "The page result is never below 1." || result.Proposal.Description != "" {
		t.Fatalf("verbose tool proposal not trimmed: %+v", result.Proposal)
	}
	if _, err := os.Stat(filepath.Join(project, ".codecelot", "rules")); !os.IsNotExist(err) {
		t.Fatalf("rule proposal must not create .codecelot/rules: %v", err)
	}
	if _, err := config.executeAgentTool(ctx, "demo", "apply_change", map[string]any{
		"file": ".codecelot/rules", "mode": "append", "newCode": "No console.log",
		"rule": map[string]any{"text": "No console.log", "kind": "static-forbids", "pattern": "console.log"},
	}); err == nil || !strings.Contains(err.Error(), "propose_change") {
		t.Fatalf("apply_change rule must refuse plainly: %v", err)
	}
}

func TestChainDebugArgsValidation(t *testing.T) {
	good := map[string]any{
		"breakpoints": []any{map[string]any{
			"file": "main.js", "blockName": "loadFeed",
			"condition": "page > 1", "logpoint": "page={page}",
		}},
		"watches":      []any{"length(result.posts)", map[string]any{"expression": "result.total"}},
		"evaluate":     []any{"length(result.posts)"},
		"pauseOnError": true,
	}
	if err := chainDebugArgs(good); err != nil {
		t.Fatalf("good debugger args refused: %v", err)
	}
	for name, args := range map[string]map[string]any{
		"breakpoint without file": {"breakpoints": []any{map[string]any{"blockName": "x"}}},
		"too many watches":        {"watches": make([]any, 21)},
		"evaluate object":         {"evaluate": []any{map[string]any{"expression": "x"}}},
		"pauseOnError text":       {"pauseOnError": "yes"},
	} {
		if err := chainDebugArgs(args); err == nil {
			t.Fatalf("%s must be refused", name)
		}
	}
	// The run_chain definition advertises the debugger options.
	for _, def := range agentToolDefinitions() {
		if def.Name != "run_chain" {
			continue
		}
		properties, _ := def.InputSchema["properties"].(map[string]any)
		for _, field := range []string{"breakpoints", "watches", "evaluate", "pauseOnError"} {
			if properties[field] == nil {
				t.Fatalf("run_chain schema missing %s", field)
			}
		}
		if !strings.Contains(def.Description, "between blocks") {
			t.Fatal("run_chain description must state the pause limit plainly")
		}
	}
}
