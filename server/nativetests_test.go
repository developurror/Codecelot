package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeNativeFixture(t *testing.T, root, relative, content string) {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(relative))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestDetectNativeSuitesAndChosen(t *testing.T) {
	root := t.TempDir()
	writeNativeFixture(t, root, "package.json", `{"devDependencies":{"vitest":"^3.0.0"}}`)
	writeNativeFixture(t, root, "api/go.mod", "module demo\n")
	writeNativeFixture(t, root, "pyproject.toml", "[tool.pytest.ini_options]\n")
	writeNativeFixture(t, root, ".codecelot/project.json",
		`{"nativeTestSuite":{"suiteId":"go:api","customCommand":"","customDir":""}}`)
	suites := detectNativeSuites(root)
	ids := []string{}
	for _, suite := range suites {
		ids = append(ids, suite.ID)
	}
	if strings.Join(ids, ",") != "pytest:,vitest:,go:api" {
		t.Fatalf("suites %v", ids)
	}
	data, summary := nativeSuitesData(root)
	chosen, _ := data["chosenSuite"].(map[string]any)
	if chosen["runner"] != "go" || chosen["explicit"] != true {
		t.Fatalf("chosen %v", chosen)
	}
	if command, _ := chosen["command"].([]string); strings.Join(command, " ") != "go test -json ./..." {
		t.Fatalf("command %v", chosen["command"])
	}
	if !strings.Contains(summary, "chosen by the user") || !strings.Contains(summary, "run_native_tests") {
		t.Fatalf("summary %q", summary)
	}
}

func TestNativeCustomChoiceAndNoSuiteNote(t *testing.T) {
	root := t.TempDir()
	writeNativeFixture(t, root, ".codecelot/project.json",
		`{"nativeTestSuite":{"suiteId":"custom","customCommand":"npm test -- --grep \"two words\"","customDir":"client"}}`)
	data, summary := nativeSuitesData(root)
	chosen, _ := data["chosenSuite"].(map[string]any)
	if chosen["runner"] != "custom" || chosen["dir"] != "client" {
		t.Fatalf("chosen %v", chosen)
	}
	if !strings.Contains(summary, "Custom command") {
		t.Fatalf("summary %q", summary)
	}

	empty := t.TempDir()
	data, summary = nativeSuitesData(empty)
	if data["chosenSuite"] != nil || !strings.Contains(summary, "no native test suite") {
		t.Fatalf("empty data %v summary %q", data, summary)
	}
	if note, _ := data["note"].(string); !strings.Contains(note, "Do not guess") {
		t.Fatalf("note %q", note)
	}
}
