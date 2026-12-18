package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeProjectFile(t *testing.T, root string, relativePath string, content string) {
	t.Helper()
	absolutePath := filepath.Join(root, filepath.FromSlash(relativePath))
	if err := os.MkdirAll(filepath.Dir(absolutePath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(absolutePath, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestDetectProjectConfigs(t *testing.T) {
	root := t.TempDir()
	writeProjectFile(t, root, ".editorconfig", "root = true\n[*]\nindent_style = space\n")
	writeProjectFile(t, root, "client/tsconfig.json", `{"extends":["../tsconfig.base.json","@tsconfig/node20"],"compilerOptions":{"strict":true}}`)
	writeProjectFile(t, root, "tsconfig.base.json", `{"compilerOptions":{"target":"ES2022"}}`)
	writeProjectFile(t, root, "client/base.json", `{"compilerOptions":{"module":"ESNext"}}`)
	writeProjectFile(t, root, "client/tsconfig.app.json", `{"extends":"./base","compilerOptions":{}}`)
	writeProjectFile(t, root, "node_modules/@tsconfig/node20/tsconfig.json", `{"compilerOptions":{"module":"NodeNext"}}`)
	writeProjectFile(t, root, "client/vite.config.ts", "export default { resolve: { alias: { '@': '/src' } } };\n")
	writeProjectFile(t, root, "client/.vscode/settings.json", `{"editor.tabSize":2}`)
	writeProjectFile(t, root, "eslint.config.mjs", "export default [];\n")
	writeProjectFile(t, root, ".prettierrc", `{"tabWidth":2}`)
	writeProjectFile(t, root, "biome.json", `{}`)
	writeProjectFile(t, root, ".stylelintrc.json", `{}`)
	writeProjectFile(t, root, "AGENTS.md", "# agents\n")
	writeProjectFile(t, root, ".cursor/rules/style.mdc", "rules\n")
	writeProjectFile(t, root, ".github/muse-instructions.md", "copilot\n")
	writeProjectFile(t, root, "package.json", `{"name":"x","prettier":{"tabWidth":2},"eslintConfig":{}}`)
	writeProjectFile(t, root, "node_modules/pkg/.editorconfig", "[*]\nindent_size = 8\n")
	writeProjectFile(t, root, "src/main.ts", "export const x = 1;\n")

	configs := detectProjectConfigs(root)
	byPath := map[string]detectedConfig{}
	for _, config := range configs {
		byPath[config.Path] = config
	}
	for path, kind := range map[string]string{
		".editorconfig":                "editorconfig",
		"client/tsconfig.json":         "tsconfig",
		"client/.vscode/settings.json": "vscode",
		"eslint.config.mjs":            "eslint",
		".prettierrc":                  "prettier",
		"biome.json":                   "biome",
		".stylelintrc.json":            "stylelint",
		"AGENTS.md":                    "agent-markdown",
		".cursor/rules/style.mdc":      "agent-markdown",
		".github/muse-instructions.md": "agent-markdown",
		"package.json":                 "package",
		"client/vite.config.ts":        "vite",
	} {
		config, found := byPath[path]
		if !found {
			t.Errorf("missing config %s in %v", path, configs)
			continue
		}
		if config.Kind != kind {
			t.Errorf("%s kind = %s, want %s", path, config.Kind, kind)
		}
	}
	if _, found := byPath["node_modules/pkg/.editorconfig"]; found {
		t.Error("node_modules configs must be skipped")
	}
	// Parseable configs ship content; code configs and markdown do not.
	if !strings.Contains(byPath[".editorconfig"].Content, "indent_style") {
		t.Error("editorconfig content not shipped")
	}
	if byPath["eslint.config.mjs"].Content != "" {
		t.Error("eslint code config content must not ship")
	}
	if byPath["AGENTS.md"].Content != "" {
		t.Error("agent markdown content must not ship in detection")
	}
	// Vite content ships for static alias parsing; extends targets
	// outside the walk (base.json, package base) are read too.
	if !strings.Contains(byPath["client/vite.config.ts"].Content, "alias") {
		t.Error("vite config content not shipped")
	}
	if byPath["client/base.json"].Detail != "extends target" ||
		!strings.Contains(byPath["client/base.json"].Content, "ESNext") {
		t.Errorf("relative extends target = %+v", byPath["client/base.json"])
	}
	if byPath["node_modules/@tsconfig/node20/tsconfig.json"].Detail != "extends target" ||
		!strings.Contains(byPath["node_modules/@tsconfig/node20/tsconfig.json"].Content, "NodeNext") {
		t.Errorf("package extends target = %+v", byPath["node_modules/@tsconfig/node20/tsconfig.json"])
	}
	if !strings.Contains(byPath["package.json"].Detail, "prettier") ||
		!strings.Contains(byPath["package.json"].Detail, "eslintConfig") {
		t.Errorf("package detail = %q, want tool keys", byPath["package.json"].Detail)
	}
}

func TestLanguageConfigsEndpointConfinesProject(t *testing.T) {
	workspace := t.TempDir()
	projectRoot := filepath.Join(workspace, "demo")
	writeProjectFile(t, projectRoot, ".editorconfig", "[*]\nindent_size = 4\n")
	handler := newHandler(serverConfig{workspaceRoot: workspace, webRoot: workspace, configDir: t.TempDir()})

	request := httptest.NewRequest(http.MethodGet, "/api/language?project=demo", nil)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body %s", recorder.Code, recorder.Body.String())
	}
	var body struct {
		Configs []detectedConfig `json:"configs"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Configs) != 1 || body.Configs[0].Kind != "editorconfig" {
		t.Fatalf("configs = %+v", body.Configs)
	}

	escape := httptest.NewRequest(http.MethodGet, "/api/language?project=..%2Fdemo", nil)
	escapeRecorder := httptest.NewRecorder()
	handler.ServeHTTP(escapeRecorder, escape)
	if escapeRecorder.Code == http.StatusOK {
		t.Error("escaping project name must be refused")
	}
}
