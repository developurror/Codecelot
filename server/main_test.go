package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Confinement is the security boundary of the standalone server, so it gets
// the tests. Everything else is thin stdlib plumbing.

func TestResolveProjectPathAllowsNestedFile(t *testing.T) {
	projectRoot := t.TempDir()
	resolved, err := resolveProjectPath(projectRoot, "src/main.js")
	if err != nil {
		t.Fatalf("nested path refused: %v", err)
	}
	resolvedRoot, err := filepath.EvalSymlinks(projectRoot)
	if err != nil {
		t.Fatal(err)
	}
	expected := filepath.Join(resolvedRoot, "src", "main.js")
	if resolved != expected {
		t.Fatalf("resolved %q, expected %q", resolved, expected)
	}
}

func TestResolveProjectPathRefusesTraversal(t *testing.T) {
	projectRoot := t.TempDir()
	for _, requestedPath := range []string{
		"../outside.txt",
		"src/../../outside.txt",
		"..",
		"",
	} {
		if _, err := resolveProjectPath(projectRoot, requestedPath); err == nil {
			t.Fatalf("path %q was allowed, expected refusal", requestedPath)
		}
	}
}

func TestResolveProjectPathRefusesAbsolutePath(t *testing.T) {
	projectRoot := t.TempDir()
	if _, err := resolveProjectPath(projectRoot, "/etc/passwd"); err == nil {
		t.Fatal("absolute path was allowed, expected refusal")
	}
}

func TestResolveProjectPathRefusesSymlinkEscape(t *testing.T) {
	projectRoot := t.TempDir()
	outsideDir := t.TempDir()
	linkPath := filepath.Join(projectRoot, "escape")
	if err := os.Symlink(outsideDir, linkPath); err != nil {
		t.Skipf("symlinks unavailable here: %v", err)
	}
	_, err := resolveProjectPath(projectRoot, "escape/secret.txt")
	if err == nil {
		t.Fatal("symlink escape was allowed, expected refusal")
	}
	if !strings.Contains(err.Error(), "escapes") {
		t.Fatalf("unexpected refusal reason: %v", err)
	}
}

func TestResolveProjectPathAllowsSymlinkInsideProject(t *testing.T) {
	projectRoot := t.TempDir()
	realDir := filepath.Join(projectRoot, "real")
	if err := os.Mkdir(realDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(realDir, filepath.Join(projectRoot, "alias")); err != nil {
		t.Skipf("symlinks unavailable here: %v", err)
	}
	resolved, err := resolveProjectPath(projectRoot, "alias/main.js")
	if err != nil {
		t.Fatalf("inside-project symlink refused: %v", err)
	}
	resolvedRoot, err := filepath.EvalSymlinks(projectRoot)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(resolved, resolvedRoot+string(filepath.Separator)) {
		t.Fatalf("resolved %q is not inside project root %q", resolved, resolvedRoot)
	}
}

func TestValidateProjectName(t *testing.T) {
	for _, name := range []string{"todo-app", "my_game2", "a.b", "X", "P0 1 Provider and tool smoke test", "P0-1 — Provider", "-lead", "l'été"} {
		if err := validateProjectName(name); err != nil {
			t.Fatalf("name %q refused: %v", name, err)
		}
	}
	for _, name := range []string{"", " ", ".hidden", "../escape", "a/b", `a\b`, "trailing.", "trailing ", "bad\nname"} {
		if err := validateProjectName(name); err == nil {
			t.Fatalf("name %q was allowed, expected refusal", name)
		}
	}
}

// A folder created before metadata seeding (or copied in by hand) gets
// .codecelot/project.json on first open instead of 404ing, and an
// existing metadata file is never overwritten.
func TestListFilesSeedsMissingMetadata(t *testing.T) {
	workspaceRoot := t.TempDir()
	projectRoot := filepath.Join(workspaceRoot, "P0 1 smoke test")
	if err := os.Mkdir(projectRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	handler := newHandler(serverConfig{workspaceRoot: workspaceRoot, webRoot: workspaceRoot, address: ":0"})
	doRequest := func(method, target string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(method, target, nil))
		return recorder
	}
	if recorder := doRequest(http.MethodGet, "/api/files?project=P0%201%20smoke%20test"); recorder.Code != http.StatusOK {
		t.Fatalf("list files: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	recorder := doRequest(http.MethodGet, "/api/file?project=P0%201%20smoke%20test&path=.codecelot%2Fproject.json")
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"blocks"`) {
		t.Fatalf("seeded metadata: status %d, body %q", recorder.Code, recorder.Body.String())
	}
	metadataPath := filepath.Join(projectRoot, ".codecelot", "project.json")
	if err := os.WriteFile(metadataPath, []byte("{\"blocks\":{\"x\":{}}}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if recorder := doRequest(http.MethodGet, "/api/files?project=P0%201%20smoke%20test"); recorder.Code != http.StatusOK {
		t.Fatalf("list files again: status %d", recorder.Code)
	}
	content, err := os.ReadFile(metadataPath)
	if err != nil || !strings.Contains(string(content), `"x"`) {
		t.Fatalf("existing metadata overwritten: %q, %v", content, err)
	}
}

func TestResolveProjectRootRefusesSymlinkEscape(t *testing.T) {
	workspaceRoot := t.TempDir()
	outsideDir := t.TempDir()
	if err := os.Symlink(outsideDir, filepath.Join(workspaceRoot, "escape")); err != nil {
		t.Skipf("symlinks unavailable here: %v", err)
	}
	if _, err := resolveProjectRoot(workspaceRoot, "escape"); err == nil {
		t.Fatal("symlinked project escaping the workspace was allowed")
	}
}

// TestProjectHandlersEndToEnd drives the workspace API the way the screen
// does: create a project, list it, write and read a file, refuse deleting a
// non-empty folder, then delete the file and the empty folder.
func TestProjectHandlersEndToEnd(t *testing.T) {
	workspaceRoot := t.TempDir()
	handler := newHandler(serverConfig{workspaceRoot: workspaceRoot, webRoot: workspaceRoot, address: ":0"})

	doRequest := func(method, target, body string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(method, target, strings.NewReader(body))
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, request)
		return recorder
	}

	if recorder := doRequest(http.MethodPost, "/api/projects", `{"name":"demo"}`); recorder.Code != http.StatusCreated {
		t.Fatalf("create project: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doRequest(http.MethodPost, "/api/projects", `{"name":"demo"}`); recorder.Code != http.StatusConflict {
		t.Fatalf("duplicate project: status %d, expected conflict", recorder.Code)
	}
	if recorder := doRequest(http.MethodPost, "/api/projects", `{"name":"../escape"}`); recorder.Code != http.StatusBadRequest {
		t.Fatalf("escaping project name: status %d, expected bad request", recorder.Code)
	}
	if recorder := doRequest(http.MethodGet, "/api/projects", ""); !strings.Contains(recorder.Body.String(), `"demo"`) {
		t.Fatalf("project list missing demo: %s", recorder.Body.String())
	}
	if recorder := doRequest(http.MethodPut, "/api/file?project=demo&path=src/app.js", "const answer = 42;\n"); recorder.Code != http.StatusOK {
		t.Fatalf("write file: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	recorder := doRequest(http.MethodGet, "/api/file?project=demo&path=src/app.js", "")
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), "answer = 42") {
		t.Fatalf("read file: status %d, body %q", recorder.Code, recorder.Body.String())
	}
	if recorder := doRequest(http.MethodGet, "/api/files?project=demo", ""); !strings.Contains(recorder.Body.String(), `"src/app.js"`) {
		t.Fatalf("file list missing src/app.js: %s", recorder.Body.String())
	}
	// node_modules contents stay unlisted, but its parent folder is named
	// so the install section knows src is installed.
	if err := os.MkdirAll(filepath.Join(workspaceRoot, "demo", "src", "node_modules", "left-pad"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workspaceRoot, "demo", "src", "node_modules", "left-pad", "index.js"), []byte("module.exports = 1;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	recorder = doRequest(http.MethodGet, "/api/files?project=demo", "")
	if !strings.Contains(recorder.Body.String(), `"nodeModulesDirs":["src"]`) {
		t.Fatalf("file list missing nodeModulesDirs src: %s", recorder.Body.String())
	}
	if strings.Contains(recorder.Body.String(), "left-pad") {
		t.Fatalf("file list leaked node_modules contents: %s", recorder.Body.String())
	}
	// Build caches stay unlisted too: an Angular .angular/cache of
	// bundled chunks froze the editor when parsed as project code.
	if err := os.WriteFile(filepath.Join(workspaceRoot, "demo", ".gitignore"), []byte("custom-cache/\n*.gen.js\n!keep.gen.js\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, generated := range []string{".angular/cache/20.1.1/test-ng/vite/deps/@angular_core.js", "dist/test-ng/browser/main.js", ".vite/deps/chunk.js", "custom-cache/chunk.js", "src/app.gen.js", "src/keep.gen.js", "src/bin/Debug/app.dll", ".venv/lib/site-packages/pkg.py"} {
		full := filepath.Join(workspaceRoot, "demo", filepath.FromSlash(generated))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte("export const bundled = 1;\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	recorder = doRequest(http.MethodGet, "/api/files?project=demo", "")
	for _, leaked := range []string{".angular", "dist/test-ng", ".vite", "custom-cache", "app.gen.js", "src/bin", ".venv"} {
		if strings.Contains(recorder.Body.String(), leaked) {
			t.Fatalf("file list leaked generated folder %s: %s", leaked, recorder.Body.String())
		}
	}
	if !strings.Contains(recorder.Body.String(), "keep.gen.js") {
		t.Fatalf("file list dropped gitignore-negated keep.gen.js: %s", recorder.Body.String())
	}
	if files := toolProjectFiles(filepath.Join(workspaceRoot, "demo")); strings.Contains(strings.Join(files, ","), ".angular") || strings.Contains(strings.Join(files, ","), "custom-cache") {
		t.Fatalf("tool file scan leaked .angular cache: %v", files)
	}

	for _, generated := range []string{".angular", "dist", ".vite", "custom-cache", ".venv", ".gitignore", "src/app.gen.js", "src/keep.gen.js", "src/bin"} {
		if err := os.RemoveAll(filepath.Join(workspaceRoot, "demo", filepath.FromSlash(generated))); err != nil {
			t.Fatal(err)
		}
	}
	// Remove the fixture so src can become the empty folder deleted below;
	// a folder holding node_modules is not empty and delete must refuse it.
	if err := os.RemoveAll(filepath.Join(workspaceRoot, "demo", "src", "node_modules")); err != nil {
		t.Fatal(err)
	}

	if recorder := doRequest(http.MethodDelete, "/api/file?project=demo&path=src", ""); recorder.Code != http.StatusConflict {
		t.Fatalf("delete non-empty folder: status %d, expected conflict", recorder.Code)
	}
	if recorder := doRequest(http.MethodPost, "/api/folders?project=demo&path=lib", ""); recorder.Code != http.StatusCreated {
		t.Fatalf("create folder: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doRequest(http.MethodPost, "/api/move?project=demo&path=src/app.js&to=lib", ""); recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"lib/app.js"`) {
		t.Fatalf("move file: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doRequest(http.MethodPost, "/api/move?project=demo&path=lib&to=lib/nested", ""); recorder.Code != http.StatusBadRequest {
		t.Fatalf("move folder into descendant: status %d, expected bad request", recorder.Code)
	}
	if recorder := doRequest(http.MethodPost, "/api/move?project=demo&path=lib/app.js&to=lib&name=panel.js", ""); recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"lib/panel.js"`) {
		t.Fatalf("rename file in place: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doRequest(http.MethodPost, "/api/move?project=demo&path=lib/panel.js&to=lib&name=../evil.js", ""); recorder.Code != http.StatusBadRequest {
		t.Fatalf("rename escaping folder: status %d, expected bad request", recorder.Code)
	}
	if recorder := doRequest(http.MethodPost, "/api/move?project=demo&path=lib/panel.js&to=", ""); recorder.Code != http.StatusOK {
		t.Fatalf("move file to root: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doRequest(http.MethodDelete, "/api/file?project=demo&path=panel.js", ""); recorder.Code != http.StatusOK {
		t.Fatalf("delete renamed file: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doRequest(http.MethodDelete, "/api/file?project=demo&path=lib", ""); recorder.Code != http.StatusOK {
		t.Fatalf("delete move target folder: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doRequest(http.MethodDelete, "/api/file?project=demo&path=src", ""); recorder.Code != http.StatusOK {
		t.Fatalf("delete empty folder: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doRequest(http.MethodGet, "/api/file?project=demo&path=../outside.txt", ""); recorder.Code != http.StatusBadRequest {
		t.Fatalf("traversal read: status %d, expected bad request", recorder.Code)
	}
}

// Cross-origin browser calls to /api/* are refused (CSRF / DNS
// rebinding); same-origin UI calls and no-Origin clients pass.
func TestLocalAPIOriginGuard(t *testing.T) {
	workspaceRoot := t.TempDir()
	config := serverConfig{workspaceRoot: workspaceRoot, webRoot: workspaceRoot, address: ":0", configDir: t.TempDir()}
	handler := newHandler(config)
	cases := []struct {
		host, origin, fetchSite string
		want                    int
	}{
		{"localhost:18080", "http://localhost:18080", "same-origin", http.StatusOK},
		{"127.0.0.1:18080", "http://127.0.0.1:18080", "", http.StatusOK},
		{"localhost:18080", "", "", http.StatusOK}, // curl / scripts
		{"example.com", "", "", http.StatusOK},     // non-browser client
		{"localhost:18080", "https://evil.example", "cross-site", http.StatusForbidden},
		{"evil.example:18080", "http://evil.example:18080", "same-origin", http.StatusForbidden}, // rebinding
		{"localhost:18080", "http://agent-preview-5173.localhost:18080", "same-site", http.StatusForbidden},
		{"localhost:18080", "http://localhost:5173", "same-site", http.StatusForbidden}, // host mismatch
		{"localhost:18080", "null", "", http.StatusForbidden},
		{"localhost:18080", "", "cross-site", http.StatusForbidden},
	}
	for _, tc := range cases {
		request := httptest.NewRequest(http.MethodGet, "/api/health", nil)
		request.Host = tc.host
		if tc.origin != "" {
			request.Header.Set("Origin", tc.origin)
		}
		if tc.fetchSite != "" {
			request.Header.Set("Sec-Fetch-Site", tc.fetchSite)
		}
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, request)
		if recorder.Code != tc.want {
			t.Errorf("host %q origin %q fetch-site %q: got %d, want %d",
				tc.host, tc.origin, tc.fetchSite, recorder.Code, tc.want)
		}
	}
}
