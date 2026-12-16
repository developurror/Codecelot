package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestValidateMonitorURLGuard(t *testing.T) {
	allowed := []string{
		"http://localhost:5173",
		"http://127.0.0.1:8080/health",
		"https://[::1]:3000",
		"http://host.docker.internal:4000",
	}
	for _, raw := range allowed {
		if _, err := validateMonitorURL(raw); err != nil {
			t.Errorf("expected %q allowed, got %v", raw, err)
		}
	}
	refused := []string{
		"http://example.com:8080",
		"http://192.168.1.10:8080",
		"http://169.254.169.254/latest/meta-data",
		"http://10.0.0.5",
		"ftp://localhost:21",
		"http://user:pass@localhost:8080",
		"localhost:5173",
		"",
	}
	for _, raw := range refused {
		if _, err := validateMonitorURL(raw); err == nil {
			t.Errorf("expected %q refused", raw)
		}
	}
}

func TestProjectHealthUpAndDown(t *testing.T) {
	app := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		response.WriteHeader(http.StatusTeapot)
	}))
	defer app.Close()

	config := serverConfig{}
	poll := func(target string) map[string]any {
		request := httptest.NewRequest("GET", "/api/project-health?url="+url.QueryEscape(target), nil)
		recorder := httptest.NewRecorder()
		config.handleProjectHealth(recorder, request)
		var body map[string]any
		if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
			t.Fatalf("bad JSON for %q: %v", target, err)
		}
		return body
	}

	up := poll(app.URL) // 127.0.0.1 test server
	if up["up"] != true || up["status"] != float64(http.StatusTeapot) {
		t.Errorf("expected up/418, got %v", up)
	}
	down := poll("http://127.0.0.1:1")
	if down["up"] != false {
		t.Errorf("expected down, got %v", down)
	}
}
