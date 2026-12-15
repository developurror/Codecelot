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
