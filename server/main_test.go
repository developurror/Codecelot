package main

import (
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
