package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// Fake todo API with the exact route shapes from the live test:
// POST/GET /api/todos, PATCH /{id}/toggle, PATCH /{id}/rename,
// DELETE /{id}. verify_app must prove CRUD and clean up its marker.
func fakeTodoAPI(t *testing.T) *httptest.Server {
	t.Helper()
	var mutex sync.Mutex
	todos := map[string]map[string]any{}
	nextID := 1
	return httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		mutex.Lock()
		defer mutex.Unlock()
		response.Header().Set("Content-Type", "application/json")
		path := request.URL.Path
		switch {
		case path == "/":
			_, _ = response.Write([]byte("<html>Material Todos</html>"))
		case path == "/api/todos" && request.Method == http.MethodGet:
			list := []map[string]any{}
			for _, todo := range todos {
				list = append(list, todo)
			}
			_ = json.NewEncoder(response).Encode(list)
		case path == "/api/todos" && request.Method == http.MethodPost:
			var body map[string]any
			_ = json.NewDecoder(request.Body).Decode(&body)
			id := nextID
			nextID++
			todo := map[string]any{"id": id, "title": body["title"], "done": false}
			todos[jsonNumber(id)] = todo
			response.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(response).Encode(todo)
		case strings.HasPrefix(path, "/api/todos/"):
			rest := strings.TrimPrefix(path, "/api/todos/")
			id, action, _ := strings.Cut(rest, "/")
			todo, ok := todos[id]
			if !ok {
				response.WriteHeader(http.StatusNotFound)
				return
			}
			switch {
			case action == "toggle" && request.Method == http.MethodPatch:
				todo["done"] = !(todo["done"].(bool))
			case action == "rename" && request.Method == http.MethodPatch:
				var body map[string]any
				_ = json.NewDecoder(request.Body).Decode(&body)
				todo["title"] = body["title"]
			case action == "" && request.Method == http.MethodDelete:
				delete(todos, id)
			default:
				response.WriteHeader(http.StatusNotFound)
				return
			}
			_ = json.NewEncoder(response).Encode(todo)
		default:
			response.WriteHeader(http.StatusNotFound)
		}
	}))
}

func jsonNumber(id int) string {
	encoded, _ := json.Marshal(id)
	return string(encoded)
}

func TestVerifyAppCRUDSmokeAndCleanup(t *testing.T) {
	app := fakeTodoAPI(t)
	defer app.Close()
	parsed, err := validateMonitorURL(app.URL)
	if err != nil {
		t.Fatal(err)
	}
	data := runVerifyApp(context.Background(), parsed, "", true)
	if data["crudPassed"] != true || data["ok"] != true {
		t.Fatalf("CRUD smoke should pass: %+v", data)
	}
	// Marker cleaned up: list is empty again.
	reply, err := http.Get(app.URL + "/api/todos")
	if err != nil {
		t.Fatal(err)
	}
	defer reply.Body.Close()
	var list []any
	_ = json.NewDecoder(reply.Body).Decode(&list)
	if len(list) != 0 {
		t.Fatalf("smoke item left behind: %v", list)
	}
	// checkPassed treats it as verification evidence.
	passed, why := checkPassed("verify_app", readToolResult{Data: data})
	if !passed {
		t.Fatalf("verify_app pass not counted: %s", why)
	}
	// Dead app: not up, not passed.
	dead, _ := validateMonitorURL("http://127.0.0.1:1")
	data = runVerifyApp(context.Background(), dead, "", true)
	if data["up"] != false || data["ok"] != false {
		t.Fatalf("dead app must not pass: %+v", data)
	}
}

// Stuck after success: verified edits + open plan items is
// already-done bookkeeping; the gate says close items, do not
// re-check, and a stray failed tool after success does not bounce.
func TestAlreadyDoneDetection(t *testing.T) {
	resetAgentWork("demo")
	if _, err := setAgentPlan("demo", []any{"add todo", "delete todo", "write docs"}); err != nil {
		t.Fatal(err)
	}
	recordAgentEdit("demo")
	recordAgentVerify("demo", "verify_app", readToolResult{
		Summary: "CRUD smoke passed",
		Data:    map[string]any{"up": true, "ok": true, "crudChecked": true, "crudPassed": true},
	})
	done, why := alreadyDone("demo")
	if !done || !strings.Contains(why, "bookkeeping") {
		t.Fatalf("already-done not detected: %v %q", done, why)
	}
	problems := gateProblems("demo", "Done!", 0, true, true, false)
	joined := strings.Join(problems, "; ")
	if !strings.Contains(joined, "already done") ||
		!strings.Contains(joined, "Do not edit or re-run checks") ||
		strings.Contains(joined, "last tool call failed") {
		t.Fatalf("gate should give bookkeeping-only bounce: %s", joined)
	}
	// Auto-close only what the smoke proved.
	closed := autoClosePlanFromSmoke("demo", "CRUD smoke passed")
	if len(closed) != 2 {
		t.Fatalf("closed %v, want add+delete only", closed)
	}
	if open := openPlanItems("demo"); len(open) != 1 || open[0].Text != "write docs" {
		t.Fatalf("unrelated item must stay open: %+v", open)
	}
}

// Live thrash regression: plan 3/4, only verify open, model calls
// run_native_tests with no suite and repeats update_plan. The
// server must auto-run verify_app, dedupe plan updates, and close
// the plan without extra model rounds.
func TestAutoVerifyAndPlanDedupe(t *testing.T) {
	config, _, _, project := agentToolFixture(t)
	app := fakeTodoAPI(t)
	defer app.Close()
	port := strings.TrimPrefix(app.URL, "http://127.0.0.1:")
	write := func(name, content string) {
		if err := os.WriteFile(filepath.Join(project, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("package.json", `{"name":"todo-crud","type":"module","scripts":{"start":"node server.js"}}`)
	write("server.js", "import http from 'node:http';\nhttp.createServer((req,res)=>res.end('ok')).listen("+port+");\n")
	if target, ok := discoverAppTarget(project); !ok || target.url != "http://localhost:"+port || target.script != "start" {
		t.Fatalf("app target: %+v %v", target, ok)
	}
	if defaultSegmentTokenBudget != 80000 {
		t.Fatalf("default segment budget %d, want 80000", defaultSegmentTokenBudget)
	}
	ctx := context.Background()
	call := func(name string, args map[string]any) readToolResult {
		result, err := config.executeAgentTool(ctx, "demo", name, args)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		return result
	}
	call("set_plan", map[string]any{"items": []any{
		"Create server.js API", "Create frontend", "Update package.json start", "Verify app functionality and test suite"}})
	recordAgentEdit("demo")
	call("update_plan", map[string]any{"id": "1", "status": "done", "evidence": "server.js written"})
	// Duplicate update: idempotent, first evidence kept.
	dup := call("update_plan", map[string]any{"id": "1", "status": "done", "evidence": "again"})
	if !strings.Contains(dup.Summary, "Duplicate update_plan ignored") {
		t.Fatalf("duplicate update not deduped: %s", dup.Summary)
	}
	if agentPlan("demo")[0].Evidence != "server.js written" {
		t.Fatalf("duplicate overwrote evidence: %+v", agentPlan("demo")[0])
	}
	// Duplicate set_plan keeps progress.
	call("set_plan", map[string]any{"items": []any{
		"Create server.js API", "Create frontend", "Update package.json start", "Verify app functionality and test suite"}})
	if agentPlan("demo")[0].Status != "done" {
		t.Fatalf("duplicate set_plan reset progress: %+v", agentPlan("demo"))
	}
	call("update_plan", map[string]any{"id": "2", "status": "done", "evidence": "index.html written"})
	// Closing item 3 leaves only verify open: server auto-verifies.
	result := call("update_plan", map[string]any{"id": "3", "status": "done", "evidence": "package.json updated"})
	if !strings.Contains(result.Summary, "server auto-ran verify_app") ||
		!strings.Contains(result.Summary, "CRUD smoke passed") ||
		!strings.Contains(result.Summary, "Plan: 4/4 done") {
		t.Fatalf("auto-verify on verify-only failed: %s", result.Summary)
	}
	if report := agentWorkReport("demo"); !report.Verified || len(report.OpenItems) != 0 {
		t.Fatalf("plan should be closed and verified: %+v", report)
	}

	// Wrong-check substitution: run_native_tests, no suite, verify
	// open -> server runs verify_app instead of failing the round.
	resetAgentWork("demo")
	call("set_plan", map[string]any{"items": []any{"Verify app functionality"}})
	recordAgentEdit("demo")
	result = call("run_native_tests", map[string]any{"command": "node --test"})
	if result.Tool != "verify_app" || result.Status != "passed" ||
		!strings.Contains(result.Summary, "server ran verify_app instead") {
		t.Fatalf("native substitution failed: %+v", result)
	}
	if open := openPlanItems("demo"); len(open) != 0 {
		t.Fatalf("verify item should auto-close: %+v", open)
	}
}

// Failing argv codes and error-status health checks are not
// verification evidence.
func TestCheckPassedHonestFailures(t *testing.T) {
	cases := []struct {
		name string
		data map[string]any
		want bool
	}{
		{"run_terminal_command", map[string]any{"code": float64(0)}, true},
		{"run_terminal_command", map[string]any{"code": float64(1)}, false},
		{"run_command", map[string]any{"code": float64(2)}, false},
		{"monitor_health", map[string]any{"up": true, "status": 200}, true},
		{"monitor_health", map[string]any{"up": true, "status": 500}, false},
		{"verify_app", map[string]any{"up": true, "ok": true, "status": float64(200), "crudChecked": false}, true},
		{"verify_app", map[string]any{"up": true, "ok": true, "status": float64(404), "crudChecked": false}, false},
		{"verify_app", map[string]any{"up": true, "ok": true, "status": float64(404), "crudChecked": true, "crudPassed": true}, true},
	}
	for _, tc := range cases {
		if passed, why := checkPassed(tc.name, readToolResult{Data: tc.data}); passed != tc.want {
			t.Errorf("%s %v: passed=%v (%s), want %v", tc.name, tc.data, passed, why, tc.want)
		}
	}
}
