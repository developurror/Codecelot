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
