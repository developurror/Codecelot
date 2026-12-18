package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The proxy forwards method, path, query, and body to the sidecar.
func TestAgentProxyForwards(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"path":"` + request.URL.Path + `","query":"` + request.URL.RawQuery + `"}`))
	}))
	defer upstream.Close()
	t.Setenv("CODECELOT_AGENT_URL", upstream.URL)
	config := serverConfig{workspaceRoot: t.TempDir(), webRoot: t.TempDir(), configDir: t.TempDir()}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest("GET", "/api/agent/checkpoints?project=demo", nil)
	config.handleAgentCheckpoints(recorder, request)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), "/checkpoints") {
		t.Fatalf("proxy reply = %d %s", recorder.Code, recorder.Body.String())
	}
}

// Without the agent profile running, the error says how to start it.
func TestAgentProxyDownMessage(t *testing.T) {
	t.Setenv("CODECELOT_AGENT_URL", "http://127.0.0.1:1")
	config := serverConfig{workspaceRoot: t.TempDir(), webRoot: t.TempDir(), configDir: t.TempDir()}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest("GET", "/api/agent/health", nil)
	config.handleAgentHealth(recorder, request)
	if recorder.Code != http.StatusBadGateway ||
		!strings.Contains(recorder.Body.String(), "docker compose --profile agent up") {
		t.Fatalf("down reply = %d %s", recorder.Code, recorder.Body.String())
	}
}

// The language-server route forwards its JSON action to the sidecar.
func TestAgentLspProxyForwards(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/lsp" || request.Method != http.MethodPost {
			t.Errorf("upstream got %s %s", request.Method, request.URL.Path)
		}
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"available":true,"diagnostics":[]}`))
	}))
	defer upstream.Close()
	t.Setenv("CODECELOT_AGENT_URL", upstream.URL)
	config := serverConfig{workspaceRoot: t.TempDir(), webRoot: t.TempDir(), configDir: t.TempDir()}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest("POST", "/api/agent/lsp",
		strings.NewReader(`{"action":"diagnostics","project":"demo","path":"main.ts"}`))
	config.handleAgentLsp(recorder, request)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"available":true`) {
		t.Fatalf("lsp proxy reply = %d %s", recorder.Code, recorder.Body.String())
	}
}

// The pure-block route forwards its JSON batch to the sidecar.
func TestAgentPureBlocksProxyForwards(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/pure-blocks" || request.Method != http.MethodPost {
			t.Errorf("upstream got %s %s", request.Method, request.URL.Path)
		}
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"available":true,"results":[{"ok":true,"output":100}]}`))
	}))
	defer upstream.Close()
	t.Setenv("CODECELOT_AGENT_URL", upstream.URL)
	config := serverConfig{workspaceRoot: t.TempDir(), webRoot: t.TempDir(), configDir: t.TempDir()}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest("POST", "/api/agent/pure-blocks",
		strings.NewReader(`{"project":"demo","block":{"file":"src/score.ts","blockName":"clampScore"},"inputs":[{"score":150}]}`))
	config.handleAgentPureBlocks(recorder, request)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"output":100`) {
		t.Fatalf("pure-blocks proxy reply = %d %s", recorder.Code, recorder.Body.String())
	}
}

// The terminal routes forward to the sidecar session endpoints.
func TestAgentTerminalProxyForwards(t *testing.T) {
	var paths []string
	upstream := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		paths = append(paths, request.Method+" "+request.URL.Path+"?"+request.URL.RawQuery)
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"sessions":[]}`))
	}))
	defer upstream.Close()
	t.Setenv("CODECELOT_AGENT_URL", upstream.URL)
	config := serverConfig{workspaceRoot: t.TempDir(), webRoot: t.TempDir(), configDir: t.TempDir()}
	calls := []struct {
		method  string
		target  string
		handler func(http.ResponseWriter, *http.Request)
	}{
		{"POST", "/api/agent/terminal/start", config.handleAgentTerminalStart},
		{"GET", "/api/agent/terminal?project=demo", config.handleAgentTerminalList},
		{"GET", "/api/agent/terminal/stream?id=3&since=9", config.handleAgentTerminalStream},
		{"POST", "/api/agent/terminal/input", config.handleAgentTerminalInput},
		{"POST", "/api/agent/terminal/resize", config.handleAgentTerminalResize},
		{"POST", "/api/agent/terminal/stop", config.handleAgentTerminalStop},
	}
	for _, call := range calls {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(call.method, call.target, strings.NewReader(`{}`))
		call.handler(recorder, request)
		if recorder.Code != http.StatusOK {
			t.Fatalf("%s reply = %d %s", call.target, recorder.Code, recorder.Body.String())
		}
	}
	want := []string{
		"POST /terminal/start?", "GET /terminal?project=demo",
		"GET /terminal/stream?id=3&since=9", "POST /terminal/input?",
		"POST /terminal/resize?", "POST /terminal/stop?",
	}
	if strings.Join(paths, ",") != strings.Join(want, ",") {
		t.Fatalf("upstream paths = %v, want %v", paths, want)
	}
}

// The project-tools route forwards one explicit tool run to the sidecar.
func TestAgentProjectToolsProxyForwards(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/project-tools" || request.Method != http.MethodPost {
			t.Errorf("upstream got %s %s", request.Method, request.URL.Path)
		}
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"available":true,"diagnostics":[]}`))
	}))
	defer upstream.Close()
	t.Setenv("CODECELOT_AGENT_URL", upstream.URL)
	config := serverConfig{workspaceRoot: t.TempDir(), webRoot: t.TempDir(), configDir: t.TempDir()}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest("POST", "/api/agent/project-tools",
		strings.NewReader(`{"action":"run","project":"demo","path":"main.ts","tool":"prettier","operation":"format"}`))
	config.handleAgentProjectTools(recorder, request)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"available":true`) {
		t.Fatalf("project-tools proxy reply = %d %s", recorder.Code, recorder.Body.String())
	}
}
