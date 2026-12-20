package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// A/B self-test, same scripted weak model and same todo prompt:
// with Codecelot's loop (plan, gate, tools) vs plain chat (no tools,
// no gate). The weak model writes one file then claims done, exactly
// the Gemini failure. Measured: user turns to a working app, false
// done claims, and estimated input tokens (request bytes/4).
// Simulated model, not Gemini: this proves the loop mechanics, not
// any real model's quality.
func TestTodoPromptWithAndWithoutCodecelotLoop(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not available")
	}
	html := "<!doctype html><title>Todos</title>" + strings.Repeat("<!-- material card -->", 300)
	// The app the server auto-verify smoke will hit (host candidate).
	app := fakeTodoAPI(t)
	defer app.Close()
	appPort := strings.TrimPrefix(app.URL, "http://127.0.0.1:")
	serverJS := "import http from 'node:http';\n" +
		"import { createTodo, listTodos, toggleTodo, renameTodo, deleteTodo } from './main.js';\n" +
		"http.createServer((req, res) => { res.end(JSON.stringify(listTodos())); }).listen(" + appPort + ");\n" +
		"export { createTodo, toggleTodo, renameTodo, deleteTodo };\n"
	pkg := `{"name":"todo-crud","type":"module","scripts":{"start":"node server.js"}}`
	mainJS := "let todos = []; let nextId = 1;\n" +
		"export function createTodo(title) { const todo = { id: nextId++, title, done: false }; todos.push(todo); return todo; }\n" +
		"export function listTodos() { return todos; }\n" +
		"export function toggleTodo(id) { const todo = todos.find(t => t.id === id); if (todo) todo.done = !todo.done; return todo; }\n" +
		"export function renameTodo(id, title) { const todo = todos.find(t => t.id === id); if (todo) todo.title = title; return todo; }\n" +
		"export function deleteTodo(id) { todos = todos.filter(t => t.id !== id); }\n"
	prompt := "there is a simple javascript Todo app in main.js, it lacks a front end and is not a node.js runnable app, write a server.js that serves as an api for the application in main.js, and build a simple material style front end in pure html5 and css, clean and professional, dark mode"

	setup := func(t *testing.T) (http.Handler, string) {
		_, handler, _, project := agentToolFixture(t)
		if err := os.WriteFile(filepath.Join(project, "main.js"), []byte(mainJS), 0o644); err != nil {
			t.Fatal(err)
		}
		return handler, project
	}
	toolCall := func(id, name, args string) string {
		return `{"id":"` + id + `","type":"function","function":{"name":"` + name +
			`","arguments":` + quoteJSON(args) + `}}`
	}
	writeArgs := func(path, content string) string {
		encoded, _ := json.Marshal(map[string]string{"path": path, "content": content})
		return string(encoded)
	}
	workingApp := func(project string) bool {
		for _, name := range []string{"server.js", "package.json", "public/index.html"} {
			if _, err := os.Stat(filepath.Join(project, name)); err != nil {
				return false
			}
		}
		check := exec.Command("node", "--check", "server.js")
		check.Dir = project
		if check.Run() != nil {
			return false
		}
		crud := exec.Command("node", "-e",
			"import('./main.js').then(m=>{const a=m.createTodo('x');m.toggleTodo(a.id);m.renameTodo(a.id,'y');"+
				"if(!m.listTodos()[0].done||m.listTodos()[0].title!=='y')process.exit(1);m.deleteTodo(a.id);"+
				"if(m.listTodos().length)process.exit(1)})")
		crud.Dir = project
		return crud.Run() == nil
	}

	// --- Arm A: Codecelot loop ---
	handlerA, projectA := setup(t)
	bodiesA := []string{}
	fakeA := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodiesA = append(bodiesA, string(body))
		response.Header().Set("Content-Type", "application/json")
		switch len(bodiesA) {
		case 1: // weak model: one file only
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				toolCall("c1", "write_file", writeArgs("public/index.html", html)) + `]}}]}`))
		case 2: // claims done, server missing
			_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Done! The todo app is complete and ready to use."}}]}`))
		case 3: // gate bounced it: plan + remaining files
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				toolCall("c2", "set_plan", `{"items":["frontend","server api","package start","verify crud"]}`) + `,` +
				toolCall("c3", "write_file", writeArgs("server.js", serverJS)) + `,` +
				toolCall("c4", "write_file", writeArgs("package.json", pkg)) + `]}}]}`))
		case 4: // live thrash shape: duplicate update_plan in one
			// batch + run_native_tests with no suite while verify is
			// open. Server dedupes the duplicate and auto-runs
			// verify_app instead of the wrong check.
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				toolCall("c5", "update_plan", `{"id":"1","status":"done","evidence":"public/index.html written"}`) + `,` +
				toolCall("c6", "update_plan", `{"id":"2","status":"done","evidence":"server.js written"}`) + `,` +
				toolCall("c7", "run_native_tests", `{"command":"node --test"}`) + `,` +
				toolCall("c8", "update_plan", `{"id":"3","status":"done","evidence":"package.json start script"}`) + `,` +
				toolCall("c9", "update_plan", `{"id":"3","status":"done","evidence":"package.json start script"}`) + `]}}]}`))
		default:
			_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Finished: frontend, server API, start script, verified."}}]}`))
		}
	}))
	defer fakeA.Close()
	saveA := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fakeA.URL + `/v1","model":"weak","apiKey":"k","local":true}]}`
	_ = doProviderRequest(handlerA, http.MethodPut, "/api/providers", saveA)
	chatA, _ := json.Marshal(map[string]any{
		"providerId": "fake", "model": "weak", "project": "demo",
		"messages": []map[string]string{{"role": "user", "content": prompt}},
	})
	recorderA := doProviderRequest(handlerA, http.MethodPost, "/api/chat", string(chatA))
	tokensA := 0
	for _, body := range bodiesA {
		tokensA += len(body) / 4
	}
	if recorderA.Code != http.StatusOK || !workingApp(projectA) {
		t.Fatalf("arm A should finish a working app in one user turn: %d %s", recorderA.Code, recorderA.Body.String())
	}
	if strings.Contains(recorderA.Body.String(), `"incomplete":true`) {
		t.Fatalf("arm A ended incomplete: %s", recorderA.Body.String())
	}
	if !strings.Contains(recorderA.Body.String(), "duplicate call in same batch ignored") ||
		!strings.Contains(recorderA.Body.String(), "server ran verify_app instead") {
		t.Fatalf("arm A should dedupe duplicate update_plan and substitute verify_app: %s", recorderA.Body.String())
	}
	// Argument compaction: the 6k HTML payload must not replay whole
	// in the last request body.
	if strings.Contains(bodiesA[len(bodiesA)-1], strings.Repeat("<!-- material card -->", 50)) {
		t.Fatal("old write_file argument replayed whole; compaction failed")
	}

	// --- Arm B: plain chat, no tools, no gate ---
	handlerB, projectB := setup(t)
	bodiesB := []string{}
	// Same weak model: each user turn it emits one file as a proposal
	// and claims done. The harness applies the file, like a user
	// accepting, and must prompt again for the missing parts.
	filesB := []struct{ path, content string }{
		{"public/index.html", html}, {"server.js", serverJS}, {"package.json", pkg},
	}
	turnB := 0
	fakeB := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodiesB = append(bodiesB, string(body))
		response.Header().Set("Content-Type", "application/json")
		reply := "Done! The todo app is complete."
		encoded, _ := json.Marshal(map[string]any{
			"choices": []any{map[string]any{"message": map[string]any{"content": reply}}},
		})
		_, _ = response.Write(encoded)
	}))
	defer fakeB.Close()
	saveB := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fakeB.URL + `/v1","model":"weak","apiKey":"k","local":true}]}`
	_ = doProviderRequest(handlerB, http.MethodPut, "/api/providers", saveB)
	falseDoneB := 0
	history := []map[string]string{{"role": "user", "content": prompt}}
	for turnB = 0; turnB < len(filesB); turnB++ {
		chatB, _ := json.Marshal(map[string]any{
			"providerId": "fake", "model": "weak", "project": "demo", "tools": false,
			"messages": history,
		})
		recorderB := doProviderRequest(handlerB, http.MethodPost, "/api/chat", string(chatB))
		if recorderB.Code != http.StatusOK {
			t.Fatalf("arm B chat: %d %s", recorderB.Code, recorderB.Body.String())
		}
		// Model claimed done; apply its one file, then check reality.
		file := filesB[turnB]
		path := filepath.Join(projectB, file.path)
		_ = os.MkdirAll(filepath.Dir(path), 0o755)
		_ = os.WriteFile(path, []byte(file.content), 0o644)
		if !workingApp(projectB) {
			falseDoneB++
			history = append(history,
				map[string]string{"role": "assistant", "content": "Done! The todo app is complete."},
				map[string]string{"role": "user", "content": "it is not working yet, missing parts remain, continue"})
		}
	}
	tokensB := 0
	for _, body := range bodiesB {
		tokensB += len(body) / 4
	}
	if !workingApp(projectB) || falseDoneB == 0 {
		t.Fatalf("arm B setup wrong: working=%v falseDone=%d", workingApp(projectB), falseDoneB)
	}
	t.Logf("A/B simulated weak model, same todo prompt:")
	t.Logf("  with Codecelot loop: 1 user turn, %d provider calls, ~%d input tokens, 0 false-done accepted, verified finish", len(bodiesA), tokensA)
	t.Logf("  plain chat no gate:  %d user turns, %d provider calls, ~%d input tokens, %d false-done claims before app worked", turnB, len(bodiesB), tokensB, falseDoneB)
}
