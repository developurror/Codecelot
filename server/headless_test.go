package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func headlessFixture(t *testing.T) (serverConfig, string) {
	t.Helper()
	config, _, _, project := agentToolFixture(t)
	config.headless = true
	config.defaultProject = "demo"
	return config, project
}

func TestHeadlessPermissionsParseAndAsk(t *testing.T) {
	parsed, err := parseHeadlessPermissions("read=allow, write=deny,destructive=ask")
	if err != nil || parsed["write"] != "deny" {
		t.Fatalf("parse: %v %v", parsed, err)
	}
	for _, bad := range []string{"write=sometimes", "nope=allow", "write", "=allow"} {
		if _, err := parseHeadlessPermissions(bad); err == nil {
			t.Fatalf("bad permissions %q accepted", bad)
		}
	}
	config, _ := headlessFixture(t)
	config.headlessPermissions = map[string]string{"write": "deny"}
	if got := config.loadPermissions(); got["write"] != "deny" || got["read"] != "allow" {
		t.Fatalf("env table must win over defaults/file: %v", got)
	}
	// ask refuses with nobody to answer; explicit allow opts in.
	err = config.checkPermission(context.Background(), "demo", "delete_file", "destructive", "Delete", "", "")
	if err == nil || !strings.Contains(err.Error(), "headless mode has no UI") {
		t.Fatalf("ask must refuse headless: %v", err)
	}
	config.headlessAsk = "allow"
	if err := config.checkPermission(context.Background(), "demo", "delete_file", "destructive", "Delete", "", ""); err != nil {
		t.Fatalf("ask=allow must pass: %v", err)
	}
}

func TestHeadlessValidateBindToken(t *testing.T) {
	config, _ := headlessFixture(t)
	config.address = "0.0.0.0:8080"
	if err := config.validateHeadless(false); err == nil {
		t.Fatal("non-loopback without token accepted")
	}
	if err := config.validateHeadless(true); err != nil {
		t.Fatalf("stdio needs no token: %v", err)
	}
	config.mcpToken = "secret-token"
	if err := config.validateHeadless(false); err != nil {
		t.Fatalf("token bind refused: %v", err)
	}
	config.mcpToken = ""
	config.address = "127.0.0.1:8080"
	if err := config.validateHeadless(false); err != nil {
		t.Fatalf("loopback without token refused: %v", err)
	}
	config.headlessAsk = "maybe"
	if err := config.validateHeadless(true); err == nil {
		t.Fatal("bad ask mode accepted")
	}
}

func TestHeadlessHTTPStrippedAndToken(t *testing.T) {
	config, _ := headlessFixture(t)
	config.mcpToken = "secret-token"
	handler := config.newHeadlessHandler()
	call := func(method, path, body, token string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(method, path, strings.NewReader(body))
		if token != "" {
			request.Header.Set("Authorization", "Bearer "+token)
		}
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, request)
		return recorder
	}
	if recorder := call("GET", "/", "", ""); recorder.Code != http.StatusNotFound ||
		!strings.Contains(recorder.Body.String(), "no web UI") {
		t.Fatalf("UI must not exist headless: %d %s", recorder.Code, recorder.Body.String())
	}
	if recorder := call("GET", "/api/files?project=demo", "", "secret-token"); recorder.Code != http.StatusNotFound {
		t.Fatalf("file API must not exist headless: %d", recorder.Code)
	}
	init := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}`
	if recorder := call("POST", "/mcp", init, ""); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("missing token: %d", recorder.Code)
	}
	if recorder := call("POST", "/mcp", init, "wrong"); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("wrong token: %d", recorder.Code)
	}
	recorder := call("POST", "/mcp", init, "secret-token")
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), "codecelot-headless") ||
		!strings.Contains(recorder.Body.String(), "2025-03-26") {
		t.Fatalf("initialize: %d %s", recorder.Code, recorder.Body.String())
	}
	recorder = call("POST", "/mcp", `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`, "secret-token")
	var listed struct {
		Result struct {
			Tools []map[string]any `json:"tools"`
		} `json:"result"`
	}
	if json.Unmarshal(recorder.Body.Bytes(), &listed) != nil || len(listed.Result.Tools) != 48 {
		t.Fatalf("tools/list: %s", recorder.Body.String())
	}
	for _, tool := range listed.Result.Tools {
		if _, leaked := tool["permission"]; leaked {
			t.Fatalf("permission class leaked in tools/list: %v", tool)
		}
	}
	// Notification gets 202 and no body.
	if recorder := call("POST", "/mcp", `{"jsonrpc":"2.0","method":"notifications/initialized"}`, "secret-token"); recorder.Code != http.StatusAccepted {
		t.Fatalf("notification: %d", recorder.Code)
	}
}

func TestHeadlessStdioToolCallAndEditorRefusal(t *testing.T) {
	config, _ := headlessFixture(t)
	input := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read_file","arguments":{"path":"main.js"}}}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"run_tests","arguments":{}}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"delete_file","arguments":{"path":"main.js"}}}`,
		`not json`,
	}, "\n") + "\n"
	var output bytes.Buffer
	if err := config.runMCPStdio(context.Background(), strings.NewReader(input), &output); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(output.String()), "\n")
	if len(lines) != 5 {
		t.Fatalf("want 5 replies (notification silent), got %d: %s", len(lines), output.String())
	}
	if !strings.Contains(lines[1], "main.js") && !strings.Contains(lines[1], "posts") {
		t.Fatalf("read_file reply: %s", lines[1])
	}
	if !strings.Contains(lines[2], "needs the open editor") || !strings.Contains(lines[2], "run_native_tests") {
		t.Fatalf("run_tests must refuse fast with alternative: %s", lines[2])
	}
	if !strings.Contains(lines[3], "headless mode has no UI") {
		t.Fatalf("destructive ask must refuse: %s", lines[3])
	}
	if !strings.Contains(lines[4], "parse error") {
		t.Fatalf("bad line: %s", lines[4])
	}
}

func TestHeadlessNativeTestsServerSide(t *testing.T) {
	config, project := headlessFixture(t)
	// A go.mod + test file makes go test the detected suite.
	if err := os.WriteFile(filepath.Join(project, "go.mod"), []byte("module demo\n\ngo 1.23\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(project, "main_test.go"), []byte("package demo\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	result, err := config.executeAgentTool(context.Background(), "demo", "run_native_tests", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "passed" || !strings.Contains(result.Summary, "headless") {
		t.Fatalf("native headless result: %+v", result)
	}
	data, _ := result.Data.(map[string]any)
	if data["runner"] != "go" || data["exitCode"] != float64(0) {
		t.Fatalf("native data: %v", data)
	}
}
