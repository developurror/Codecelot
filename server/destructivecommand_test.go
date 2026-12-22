package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDestructiveCommandClassification(t *testing.T) {
	exists := func(path string) bool { return path == "notes.txt" || path == "dist" }
	destructive := [][]string{
		{"rm", "notes.txt"},
		{"rm", "-rf", "dist"},
		{"sudo", "rm", "notes.txt"},
		{"env", "FOO=1", "rm", "notes.txt"},
		{"sh", "-c", "rm notes.txt"},
		{"bash", "-lc", "echo hi && rm -rf dist"},
		{"find", ".", "-name", "*.tmp", "-delete"},
		{"find", ".", "-exec", "rm", "{}", ";"},
		{"git", "clean", "-fd"},
		{"git", "reset", "--hard"},
		{"git", "checkout", "--", "."},
		{"truncate", "-s", "0", "notes.txt"},
		{"shred", "notes.txt"},
		{"kill", "1234"},
		{"mv", "a.txt", "notes.txt"},
		{"cp", "a.txt", "notes.txt"},
		{"node", "-e", "require('fs').rmSync('notes.txt')"},
		{"python3", "-c", "import os; os.remove('notes.txt')"},
		{"xargs", "rm"},
		{"dd", "if=/dev/zero", "of=notes.txt"},
	}
	for _, argv := range destructive {
		if reason := destructiveCommandReason(argv, exists); reason == "" {
			t.Errorf("%v should be destructive", argv)
		}
	}
	safe := [][]string{
		{"npm", "test"},
		{"npm", "run", "start"},
		{"node", "main.js"},
		{"git", "status"},
		{"git", "reset", "--soft", "HEAD~1"},
		{"mv", "a.txt", "b.txt"},
		{"cp", "a.txt", "b.txt"},
		{"ls", "-la"},
		{"cat", "notes.txt"},
		{"echo", "rm notes.txt"},
	}
	for _, argv := range safe {
		if reason := destructiveCommandReason(argv, exists); reason != "" {
			t.Errorf("%v should be safe, got %q", argv, reason)
		}
	}
	if reason := destructiveShellReason("echo hi > notes.txt", exists); reason == "" {
		t.Error("truncating redirection should be destructive")
	}
	if reason := destructiveShellReason("echo hi >> notes.txt", exists); reason != "" {
		t.Errorf("append redirection should be safe, got %q", reason)
	}
	if reason := destructiveShellReason("npm test 2> /dev/null", exists); reason != "" {
		t.Errorf("/dev/null redirection should be safe, got %q", reason)
	}
}

// The P1-6 bypass: rm through run_terminal_command must ask under
// Destructive, and denying keeps the file.
func TestTerminalDeleteAsks(t *testing.T) {
	config, handler, _, project := agentToolFixture(t)
	if err := os.WriteFile(filepath.Join(project, "notes.txt"), []byte("anything\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := config.executeAgentTool(context.Background(), "demo", "run_terminal_command",
			map[string]any{"argv": []any{"rm", "notes.txt"}})
		done <- err
	}()
	approval := answerApproval(t, handler, "deny")
	if approval["class"] != "destructive" {
		t.Fatalf("approval class: %v", approval)
	}
	if err := <-done; err == nil || !strings.Contains(err.Error(), "denied") {
		t.Fatalf("deny result: %v", err)
	}
	if _, err := os.Stat(filepath.Join(project, "notes.txt")); err != nil {
		t.Fatal("denied rm removed the file")
	}
}

// A package script whose body deletes asks too, while an ordinary
// script keeps the Build / Run class and does not prompt.
func TestDestructiveScriptBodyAsks(t *testing.T) {
	config, handler, _, project := agentToolFixture(t)
	manifest := `{"scripts":{"clean":"rm -rf dist","start":"node main.js"}}`
	if err := os.WriteFile(filepath.Join(project, "package.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := config.executeAgentTool(context.Background(), "demo", "run_command",
			map[string]any{"script": "clean"})
		done <- err
	}()
	approval := answerApproval(t, handler, "deny")
	if approval["class"] != "destructive" ||
		!strings.Contains(approval["detail"].(string), "rm -rf dist") {
		t.Fatalf("approval shape: %v", approval)
	}
	if err := <-done; err == nil {
		t.Fatal("denied clean script ran")
	}
	// Ordinary argv command: no prompt, runs through the sidecar.
	finished := make(chan error, 1)
	go func() {
		_, err := config.executeAgentTool(context.Background(), "demo", "run_terminal_command",
			map[string]any{"argv": []any{"npm", "test"}})
		finished <- err
	}()
	select {
	case err := <-finished:
		if err != nil {
			t.Fatalf("safe command: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("safe command waited for an approval")
	}
}
