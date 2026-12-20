package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
	problems := gateProblems("demo", "Done!", 0, true, true)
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
