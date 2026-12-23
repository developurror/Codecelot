package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// readToolFixture builds one small project the read tools can inspect.
func readToolFixture(t *testing.T) (serverConfig, http.Handler) {
	t.Helper()
	workspaceRoot := t.TempDir()
	project := filepath.Join(workspaceRoot, "demo")
	files := map[string]string{
		"main.js": "export function loadFeed(page) {\n  return fetchPage(page);\n}\n\nfunction fetchPage(page) {\n  return { posts: [], page };\n}\n",
		"main.test.js": "test(\"loadFeed\", \"loads a page\", { input: { page: 1 }, expected: { posts: [], page: 1 } });\n" +
			"test(\"fetchPage works\", () => { assertTrue(true); });\n",
		".env": "SECRET_KEY=do-not-read\n",
		"Feed.vue": "<template><div>{{ posts }}</div></template>\n<script setup>\n" +
			"async function loadFeed() {\n  return api.feed();\n}\n</script>\n",
		".codecelot/project.json": `{"blocks":{"main.js::loadFeed":{"description":"Loads one feed page"}},` +
			`"projectRules":[{"text":"Never log secrets","kind":"static-forbids","pattern":"console.log"},` +
			`{"text":"Paused rule","kind":"static-forbids","pattern":"debugger","enabled":false}],` +
			`"blockRules":{"main.js::loadFeed":[{"text":"Always return posts","kind":"contract-generated","pattern":"","template":"sorted","savedCounterexamples":[{"page":101}]}]},` +
			`"performance":{"runs":[{"at":"2026-12-16T00:00:00Z","timings":{"main.js::loadFeed":12,"main.js::fetchPage":30}}],"baseline":{"main.js::loadFeed":10}}}`,
	}
	for name, text := range files {
		path := filepath.Join(project, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	config := serverConfig{workspaceRoot: workspaceRoot, webRoot: workspaceRoot, address: ":0", configDir: t.TempDir()}
	return config, newHandler(config)
}

func toolData(t *testing.T, result readToolResult) map[string]any {
	t.Helper()
	data, ok := result.Data.(map[string]any)
	if !ok {
		t.Fatalf("tool %s data shape %T", result.Tool, result.Data)
	}
	return data
}

func TestReadToolsProjectGraphTestsRulesPerformance(t *testing.T) {
	config, _ := readToolFixture(t)
	ctx := context.Background()

	result, err := config.executeReadTool(ctx, "demo", "list_blocks", map[string]any{"file": "main.js"})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(result)
	for _, want := range []string{`"name":"loadFeed"`, `"name":"fetchPage"`, `"calls":["fetchPage"]`} {
		if !strings.Contains(string(encoded), want) {
			t.Fatalf("list_blocks missing %s: %s", want, encoded)
		}
	}

	result, err = config.executeReadTool(ctx, "demo", "read_block", map[string]any{"name": "loadFeed", "file": "main.js"})
	if err != nil {
		t.Fatal(err)
	}
	data := toolData(t, result)
	if data["description"] != "Loads one feed page" {
		t.Fatalf("read_block description: %v", data["description"])
	}
	if tests, _ := data["tests"].([]map[string]any); len(tests) != 1 {
		t.Fatalf("read_block tests: %v", data["tests"])
	}
	if rules, _ := data["rules"].([]map[string]any); len(rules) != 1 {
		t.Fatalf("read_block rules: %v", data["rules"])
	}

	result, err = config.executeReadTool(ctx, "demo", "block_wires", map[string]any{"name": "fetchPage"})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ = json.Marshal(result)
	if !strings.Contains(string(encoded), `"from":{"file":"main.js","name":"loadFeed"}`) {
		t.Fatalf("block_wires should name the caller: %s", encoded)
	}
	if len(result.Blocks) == 0 {
		t.Fatal("block_wires should name touched blocks for graph lighting")
	}

	result, err = config.executeReadTool(ctx, "demo", "list_rules", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ = json.Marshal(result)
	if !strings.Contains(string(encoded), "Never log secrets") || !strings.Contains(string(encoded), "static check") {
		t.Fatalf("list_rules: %s", encoded)
	}
	if !strings.Contains(string(encoded), `"enabled":true`) ||
		!strings.Contains(string(encoded), `"enabled":false`) ||
		!strings.Contains(string(encoded), `"label":"disabled"`) {
		t.Fatalf("list_rules enabled/label: %s", encoded)
	}

	if !strings.Contains(string(encoded), `"template":"sorted"`) ||
		!strings.Contains(string(encoded), `"savedCounterexamples":[{"page":101}]`) {
		t.Fatalf("list_rules template/saved counterexamples: %s", encoded)
	}

	result, err = config.executeReadTool(ctx, "demo", "rule_templates", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ = json.Marshal(result)
	for _, want := range []string{`"id":"range"`, `"id":"idempotence"`, `"id":"sequence-state"`} {
		if !strings.Contains(string(encoded), want) {
			t.Fatalf("rule_templates missing %s: %s", want, encoded)
		}
	}
	result, err = config.executeReadTool(ctx, "demo", "rule_templates",
		map[string]any{"template": "sorted", "input": "values"})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ = json.Marshal(result)
	if !strings.Contains(string(encoded), `"post":"sorted(result) == true"`) ||
		!strings.Contains(string(encoded), `values`) {
		t.Fatalf("rule_templates sorted rule: %s", encoded)
	}
	if _, err := config.executeReadTool(ctx, "demo", "rule_templates",
		map[string]any{"template": "wat"}); err == nil {
		t.Fatal("rule_templates unknown id should fail plainly")
	}

	result, err = config.executeReadTool(ctx, "demo", "performance_report", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ = json.Marshal(result)
	if !strings.Contains(string(encoded), `"block":"fetchPage"`) || !strings.Contains(string(encoded), `"baselineMs":10`) {
		t.Fatalf("performance_report: %s", encoded)
	}

	result, err = config.executeReadTool(ctx, "demo", "search_code", map[string]any{"query": "fetchPage"})
	if err != nil {
		t.Fatal(err)
	}
	if matches, _ := toolData(t, result)["matches"].([]map[string]any); len(matches) < 2 {
		t.Fatalf("search_code matches: %v", matches)
	}
}

func TestReadToolsRefuseSecretsAndEscapes(t *testing.T) {
	config, handler := readToolFixture(t)
	ctx := context.Background()
	if _, err := config.executeReadTool(ctx, "demo", "read_file", map[string]any{"path": ".env"}); err == nil ||
		!strings.Contains(err.Error(), "secret") {
		t.Fatalf(".env must be refused, got %v", err)
	}
	if _, err := config.executeReadTool(ctx, "demo", "read_file", map[string]any{"path": "../outside.txt"}); err == nil {
		t.Fatal("path escape must be refused")
	}
	if _, err := config.executeReadTool(ctx, "demo", "apply_change", map[string]any{}); err == nil {
		t.Fatal("write tools must not run through the read path")
	}
	recorder := doProviderRequest(handler, http.MethodGet, "/api/agent/tools", "")
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"readOnlyHint":true`) ||
		!strings.Contains(recorder.Body.String(), `"name":"edit_file"`) ||
		!strings.Contains(recorder.Body.String(), `"id":"destructive"`) ||
		!strings.Contains(recorder.Body.String(), `"destructive":"ask"`) {
		t.Fatalf("tools list: %s", recorder.Body.String())
	}
	recorder = doProviderRequest(handler, http.MethodPost, "/api/agent/tools/call",
		`{"project":"demo","name":"read_file","arguments":{"path":".env"}}`)
	if recorder.Code == http.StatusOK || strings.Contains(recorder.Body.String(), "do-not-read") {
		t.Fatalf("secret read over HTTP: %d %s", recorder.Code, recorder.Body.String())
	}
}

func TestReadToolsNetworkRuntimeAndPerformance(t *testing.T) {
	config, _ := readToolFixture(t)
	sidecar := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		_, _ = response.Write([]byte(`{"events":[` +
			`{"id":1,"method":"GET","path":"/api/feed","status":500,"durationMs":40,"at":"2026-12-16T00:00:00Z","source":"preview","requestBody":{"password":"hidden"}},` +
			`{"id":2,"method":"GET","path":"/api/posts/42","status":200,"durationMs":10,"source":"preview"},` +
			`{"id":3,"method":"GET","path":"/api/posts/43","status":200,"durationMs":30,"source":"preview"},` +
			`{"id":4,"kind":"runtime","runtimeKind":"error","message":"useAuth is not defined","sourceFile":"Feed.vue","line":90,"column":14,"stack":"at setup (Feed.vue:90:14)"}` +
			`]}`))
	}))
	defer sidecar.Close()
	t.Setenv("CODECELOT_AGENT_URL", sidecar.URL)

	result, err := config.executeReadTool(context.Background(), "demo", "network_errors", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(result)
	if !strings.Contains(string(encoded), `"/api/feed"`) || strings.Contains(string(encoded), "hidden") {
		t.Fatalf("network_errors must keep evidence, drop bodies: %s", encoded)
	}
	result, err = config.executeReadTool(context.Background(), "demo", "runtime_errors", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ = json.Marshal(result)
	if !strings.Contains(string(encoded), "useAuth is not defined") {
		t.Fatalf("runtime_errors: %s", encoded)
	}
	result, err = config.executeReadTool(context.Background(), "demo", "network_performance", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ = json.Marshal(result)
	if !strings.Contains(string(encoded), "GET /api/posts/:id") || !strings.Contains(string(encoded), `"averageMs":20`) {
		t.Fatalf("network_performance: %s", encoded)
	}
}

// The direct loop: model asks read_block, Codecelot runs it and replays
// the assistant tool call verbatim (Gemini thought_signature included),
// never sends response_format beside tools, and reports tool events.
func TestDirectChatReadToolLoopPreservesThoughtSignature(t *testing.T) {
	_, handler := readToolFixture(t)
	bodies := []string{}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodies = append(bodies, string(body))
		response.Header().Set("Content-Type", "application/json")
		if len(bodies) == 1 {
			_, _ = response.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[` +
				`{"id":"call-1","type":"function","function":{"name":"read_block","arguments":"{\"name\":\"loadFeed\",\"file\":\"main.js\"}"},` +
				`"extra_content":{"google":{"thought_signature":"sig-abc"}}}]}}],` +
				`"usage":{"prompt_tokens":100,"completion_tokens":10,"total_tokens":110}}`))
			return
		}
		_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"loadFeed calls fetchPage."}}],` +
			`"usage":{"prompt_tokens":200,"completion_tokens":20,"total_tokens":220}}`))
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"tool-model","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"tool-model","tier":"standard","task":"chat","project":"demo",` +
		`"messages":[{"role":"user","content":"what does loadFeed call?"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK {
		t.Fatalf("tool chat: %d %s", recorder.Code, recorder.Body.String())
	}
	if len(bodies) != 2 {
		t.Fatalf("expected two provider calls, got %d", len(bodies))
	}
	if !strings.Contains(bodies[0], `"tools"`) || strings.Contains(bodies[0], "response_format") {
		t.Fatalf("first request must offer tools without structured output: %s", bodies[0])
	}
	for _, want := range []string{"sig-abc", `"role":"tool"`, "fetchPage", "Loads one feed page"} {
		if !strings.Contains(bodies[1], want) {
			t.Fatalf("second request missing %q: %s", want, bodies[1])
		}
	}
	text := recorder.Body.String()
	for _, want := range []string{"loadFeed calls fetchPage.", `"toolEvents"`, `"name":"read_block"`, `"totalTokens":330`} {
		if !strings.Contains(text, want) {
			t.Fatalf("tool chat response missing %q: %s", want, text)
		}
	}
}

// A provider that rejects tools gets one plain retry and a fallback flag,
// instead of failing the turn.
func TestDirectChatToolsRejectedRetriesPlain(t *testing.T) {
	_, handler := readToolFixture(t)
	calls := 0
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		calls++
		response.Header().Set("Content-Type", "application/json")
		if strings.Contains(string(body), `"tools"`) {
			response.WriteHeader(http.StatusBadRequest)
			_, _ = response.Write([]byte(`{"error":{"message":"tools are not supported by this model"}}`))
			return
		}
		_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Plain answer."}}]}`))
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"no-tools-model","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"no-tools-model","tier":"standard","task":"chat","project":"demo",` +
		`"messages":[{"role":"user","content":"hello"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK || calls != 2 ||
		!strings.Contains(recorder.Body.String(), `"toolsFallback":true`) {
		t.Fatalf("tools fallback: %d calls=%d %s", recorder.Code, calls, recorder.Body.String())
	}
}

// The Responses loop: flat function tools, reasoning and function_call
// items replayed verbatim, function_call_output handed back, usage
// summed, and a proposal fence in the final text still becomes a card.
func TestDirectChatResponsesToolLoopReplaysReasoning(t *testing.T) {
	_, handler := readToolFixture(t)
	bodies := []string{}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodies = append(bodies, string(body))
		response.Header().Set("Content-Type", "application/json")
		if len(bodies) == 1 {
			_, _ = response.Write([]byte(`{"output":[` +
				`{"type":"reasoning","id":"rs-1","encrypted_content":"enc-abc","summary":[]},` +
				`{"type":"function_call","id":"fc-1","call_id":"call-1","name":"read_block",` +
				`"arguments":"{\"name\":\"loadFeed\",\"file\":\"main.js\"}","status":"completed"}],` +
				`"usage":{"input_tokens":100,"output_tokens":10,"total_tokens":110}}`))
			return
		}
		_, _ = response.Write([]byte(`{"output":[{"type":"message","id":"msg-1","role":"assistant",` +
			`"content":[{"type":"output_text","text":"loadFeed calls fetchPage.\n` + "```json" +
			`\n{\"proposals\":[{\"title\":\"Add\",\"file\":\"main.js\",\"newCode\":\"const x = 1;\"}]}\n` + "```" + `"}]}],` +
			`"usage":{"input_tokens":200,"output_tokens":20,"total_tokens":220}}`))
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","apiStyle":"responses","baseUrl":"` + fake.URL + `/v1","model":"resp-tool-model","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"resp-tool-model","tier":"standard","task":"chat","project":"demo",` +
		`"messages":[{"role":"user","content":"what does loadFeed call?"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK || len(bodies) != 2 {
		t.Fatalf("responses tool chat: %d calls=%d %s", recorder.Code, len(bodies), recorder.Body.String())
	}
	for _, want := range []string{
		`"name":"read_block"`, `"strict":false`,
		`"tool_choice":"auto"`, `"store":false`,
		`"include":["reasoning.encrypted_content"]`,
		`"content":"what does loadFeed call?","role":"user"`,
	} {
		if !strings.Contains(bodies[0], want) {
			t.Fatalf("first responses request missing %q: %s", want, bodies[0])
		}
	}
	if strings.Contains(bodies[0], `"text":{"format"`) {
		t.Fatalf("tools and structured output rode together: %s", bodies[0])
	}
	for _, want := range []string{
		`"type":"reasoning"`, `"encrypted_content":"enc-abc"`,
		`"type":"function_call"`, `"call_id":"call-1"`,
		`"type":"function_call_output"`, "fetchPage", "Loads one feed page",
	} {
		if !strings.Contains(bodies[1], want) {
			t.Fatalf("second responses request missing %q: %s", want, bodies[1])
		}
	}
	text := recorder.Body.String()
	for _, want := range []string{
		"loadFeed calls fetchPage.", `"name":"read_block"`,
		`"const x = 1;"`, `"totalTokens":330`, `"toolsFallback":false`,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("responses tool response missing %q: %s", want, text)
		}
	}
}

// A Responses provider that refuses stateless reasoning replay keeps
// its tools: one retry without include/store, then the loop proceeds.
func TestDirectChatResponsesReasoningIncludeRetry(t *testing.T) {
	_, handler := readToolFixture(t)
	bodies := []string{}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodies = append(bodies, string(body))
		response.Header().Set("Content-Type", "application/json")
		switch {
		case strings.Contains(string(body), "encrypted_content"):
			response.WriteHeader(http.StatusBadRequest)
			_, _ = response.Write([]byte(`{"error":{"message":"include reasoning.encrypted_content is not supported"}}`))
		case !strings.Contains(string(body), "function_call_output"):
			_, _ = response.Write([]byte(`{"output":[{"type":"reasoning","id":"rs-1","summary":[]},` +
				`{"type":"function_call","call_id":"call-1","name":"list_files","arguments":"{}"}]}`))
		default:
			_, _ = response.Write([]byte(`{"output_text":"Files listed."}`))
		}
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","apiStyle":"responses","baseUrl":"` + fake.URL + `/v1","model":"resp-include-model","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"resp-include-model","project":"demo",` +
		`"messages":[{"role":"user","content":"list files"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK || len(bodies) != 3 {
		t.Fatalf("include retry: %d calls=%d %s", recorder.Code, len(bodies), recorder.Body.String())
	}
	if strings.Contains(bodies[1], "encrypted_content") || !strings.Contains(bodies[1], `"tools"`) {
		t.Fatalf("retry must keep tools without include: %s", bodies[1])
	}
	if !strings.Contains(bodies[2], `"type":"reasoning"`) ||
		!strings.Contains(recorder.Body.String(), "Files listed.") {
		t.Fatalf("reasoning replay or reply missing: %s / %s", bodies[2], recorder.Body.String())
	}
}

// A Responses provider that rejects tools gets one structured retry,
// the same fallback the chat style has.
func TestDirectChatResponsesToolsRejectedRetriesStructured(t *testing.T) {
	_, handler := readToolFixture(t)
	bodies := []string{}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		bodies = append(bodies, string(body))
		response.Header().Set("Content-Type", "application/json")
		if strings.Contains(string(body), `"tools"`) {
			response.WriteHeader(http.StatusBadRequest)
			_, _ = response.Write([]byte(`{"error":{"message":"tools are not supported by this model"}}`))
			return
		}
		_, _ = response.Write([]byte(`{"output_text":"{\"reply\":\"Plain answer.\",\"proposals\":[]}"}`))
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","apiStyle":"responses","baseUrl":"` + fake.URL + `/v1","model":"resp-no-tools","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"resp-no-tools","project":"demo","structured":true,` +
		`"messages":[{"role":"user","content":"hello"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK || len(bodies) != 2 ||
		!strings.Contains(bodies[1], `"text":{"format"`) ||
		!strings.Contains(recorder.Body.String(), `"toolsFallback":true`) ||
		!strings.Contains(recorder.Body.String(), "Plain answer.") {
		t.Fatalf("responses tools fallback: %d calls=%d %s / %s",
			recorder.Code, len(bodies), bodies, recorder.Body.String())
	}
}

// Performance depth: new block samples, baseline object, budgets, heat,
// regression, and heap memory in performance_report.
func TestPerformanceReportDepth(t *testing.T) {
	config, _ := readToolFixture(t)
	metadataPath := filepath.Join(config.workspaceRoot, "demo", ".codecelot", "project.json")
	metadata := `{"performance":{` +
		`"runs":[{"at":"2026-12-18T00:00:00Z","source":"graph",` +
		`"blocks":{"main.js::loadFeed":{"calls":20,"totalMs":300,"inclusiveMs":320,"maxMs":25,"errors":1,"memoryDeltaBytes":2048},` +
		`"main.js::fetchPage":{"calls":20,"totalMs":100,"inclusiveMs":100,"maxMs":8,"errors":0}},` +
		`"memory":{"beforeBytes":1000,"afterBytes":3000,"source":"performance.memory"}}],` +
		`"baseline":{"savedAt":"2026-12-17T00:00:00Z","blocks":{"main.js::loadFeed":{"averageMs":10,"calls":10,"totalMs":100}}},` +
		`"budgets":{"main.js::loadFeed":{"maxAverageMs":12,"maxCalls":15}}}}`
	if err := os.WriteFile(metadataPath, []byte(metadata), 0o644); err != nil {
		t.Fatal(err)
	}
	result, err := config.executeReadTool(context.Background(), "demo", "performance_report", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(result)
	for _, want := range []string{
		`"calls":20`, `"lastCalls":20`, `"lastAverageMs":15`,
		`"p95AverageMs":15`, `"heat":`, `"regression":"regression"`,
		`"budgetBreaches"`, `"memoryDeltaBytes":2048`,
		`"deltaBytes":2000`, `"baselineSavedAt":"2026-12-17T00:00:00Z"`,
		`"regressions":1`, `"overBudget":1`,
	} {
		if !strings.Contains(string(encoded), want) {
			t.Fatalf("performance_report depth missing %s: %s", want, encoded)
		}
	}
	if !strings.Contains(result.Summary, "1 regressions") ||
		!strings.Contains(result.Summary, "1 over budget") {
		t.Fatalf("performance_report summary: %s", result.Summary)
	}
}

// A symlink with an innocent name pointing at a secret file is refused
// for reads and writes alike; expanded secret names count too.
func TestSecretSymlinkRefused(t *testing.T) {
	config, _ := readToolFixture(t)
	projectRoot := filepath.Join(config.workspaceRoot, "demo")
	if err := os.Symlink(".env", filepath.Join(projectRoot, "notes.txt")); err != nil {
		t.Skipf("symlinks unavailable here: %v", err)
	}
	ctx := context.Background()
	if _, err := config.executeReadTool(ctx, "demo", "read_file", map[string]any{"path": "notes.txt"}); err == nil ||
		!strings.Contains(err.Error(), "secret") {
		t.Fatalf("symlink to .env must be refused for read, got %v", err)
	}
	if _, err := wholeFileChange(projectRoot, map[string]any{"path": "notes.txt", "content": "x\n"}); err == nil ||
		!strings.Contains(err.Error(), "secret") {
		t.Fatalf("symlink to .env must be refused for write, got %v", err)
	}
	for _, name := range []string{".envrc", "id_ecdsa", "secrets.json", ".pgpass"} {
		if !secretFileName(name) {
			t.Errorf("%s should count as a secret file", name)
		}
	}
}
