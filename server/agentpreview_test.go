package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAgentPreviewPortGuard(t *testing.T) {
	for _, raw := range []string{"1024", "5173", "65535"} {
		if _, err := parseAgentPreviewPort(raw); err != nil {
			t.Errorf("expected %q allowed, got %v", raw, err)
		}
	}
	for _, raw := range []string{"", "0", "80", "1023", "65536", "-1", "5173x", "example.com", "8090"} {
		if _, err := parseAgentPreviewPort(raw); err == nil {
			t.Errorf("expected %q refused", raw)
		}
	}
	if port, ok := agentPreviewHostPort("agent-preview-5173.localhost:18080"); !ok || port != 5173 {
		t.Errorf("expected host port 5173, got %d %v", port, ok)
	}
	for _, host := range []string{"localhost:18080", "agent-preview-80.localhost", "agent-preview-8090.localhost:18080", "agent-preview-5173.example.com", "evil-agent-preview-5173.localhost"} {
		if _, ok := agentPreviewHostPort(host); ok {
			t.Errorf("expected host %q refused", host)
		}
	}
}

// The proxy must reach the sidecar preview endpoint with the app path and
// query intact, and present the dev server's own localhost Host header.
func TestAgentPreviewProxyPathAndHost(t *testing.T) {
	var seenPath, seenHost string
	sidecar := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		seenPath = request.URL.RequestURI()
		seenHost = request.Host
		response.Header().Set("X-Frame-Options", "DENY")
		_, _ = io.WriteString(response, "app")
	}))
	defer sidecar.Close()
	t.Setenv("CODECELOT_AGENT_URL", sidecar.URL)

	config := serverConfig{}
	request := httptest.NewRequest("GET", "/api/agent-preview/5173/src/main.ts?import", nil)
	recorder := httptest.NewRecorder()
	config.handleAgentPreview(recorder, request)
	if recorder.Code != http.StatusOK || recorder.Body.String() != "app" {
		t.Fatalf("expected proxied app, got %d %q", recorder.Code, recorder.Body.String())
	}
	if seenPath != "/preview/5173/src/main.ts?import" {
		t.Errorf("sidecar saw path %q", seenPath)
	}
	if seenHost != "localhost:5173" {
		t.Errorf("sidecar saw host %q", seenHost)
	}
	if recorder.Header().Get("X-Frame-Options") != "" {
		t.Errorf("frame-blocking header should be stripped for the embed")
	}

	// Host route preserves the root app path exactly once.
	hostRequest := httptest.NewRequest("GET", "/assets/index.js", nil)
	hostRequest.Host = "agent-preview-5173.localhost:18080"
	hostRecorder := httptest.NewRecorder()
	withAgentPreviewHost(http.NotFoundHandler()).ServeHTTP(hostRecorder, hostRequest)
	if seenPath != "/preview/5173/assets/index.js" {
		t.Errorf("host route sidecar saw path %q", seenPath)
	}

	// Bad ports are refused before any proxying.
	bad := httptest.NewRequest("GET", "/api/agent-preview/80/", nil)
	badRecorder := httptest.NewRecorder()
	config.handleAgentPreview(badRecorder, bad)
	if badRecorder.Code != http.StatusBadRequest || !strings.Contains(badRecorder.Body.String(), "1024") {
		t.Errorf("expected 400 port guard, got %d %q", badRecorder.Code, badRecorder.Body.String())
	}
}
