package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestTerminalFilePrintReason(t *testing.T) {
	blocked := []struct {
		argv    []string
		command string
	}{
		{[]string{"node", "-e", "const l=require('fs').readFileSync('public/app.js','utf8').split('\\n');console.log(l.slice(0,45))"}, ""},
		{[]string{"cat", "public/app.js"}, ""},
		{[]string{"grep", "-rn", "count", "public"}, ""},
		{nil, "head -n 50 src/server.js"},
		{nil, "node -e \"console.log(require('fs').readFileSync('a.js','utf8'))\""},
	}
	for _, tc := range blocked {
		if terminalFilePrintReason(tc.argv, tc.command) == "" {
			t.Fatalf("should block %v %q", tc.argv, tc.command)
		}
	}
	allowed := []struct {
		argv    []string
		command string
	}{
		{[]string{"npm", "test"}, ""},
		{[]string{"node", "main.js"}, ""},
		{[]string{"node", "-e", "console.log(1+1)"}, ""},
		{nil, "npm run start"},
	}
	for _, tc := range allowed {
		if reason := terminalFilePrintReason(tc.argv, tc.command); reason != "" {
			t.Fatalf("should allow %v %q, got %s", tc.argv, tc.command, reason)
		}
	}
}

// Secret files are refused as terminal operands in argv form too, not
// only in shell command lines; ordinary files keep working.
func TestSecretTerminalReason(t *testing.T) {
	projectRoot := t.TempDir()
	if err := os.WriteFile(filepath.Join(projectRoot, ".env"), []byte("SECRET=x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(".env", filepath.Join(projectRoot, "notes.txt")); err != nil {
		t.Skipf("symlinks unavailable here: %v", err)
	}
	blocked := []struct {
		argv    []string
		command string
	}{
		{[]string{"cat", ".env"}, ""},
		{[]string{"head", "-n", "5", ".envrc"}, ""},
		{[]string{"cat", "notes.txt"}, ""}, // symlink to .env
		{[]string{"grep", "SECRET", ".env"}, ""},
		{[]string{"cp", ".env", "copy.txt"}, ""},
		{[]string{"sh", "-c", "cat .env"}, ""},
		{nil, "strings secrets.json"},
		{nil, "base64 < .env"},
	}
	for _, tc := range blocked {
		if secretTerminalReason(projectRoot, "", tc.argv, tc.command) == "" {
			t.Errorf("should block %v %q", tc.argv, tc.command)
		}
	}
	allowed := []struct {
		argv    []string
		command string
	}{
		{[]string{"cat", "main.js"}, ""},
		{[]string{"grep", "-rn", ".env", "src"}, ""}, // pattern, not a file
		{[]string{"npm", "test"}, ""},
		{nil, "npm run start"},
	}
	for _, tc := range allowed {
		if reason := secretTerminalReason(projectRoot, "", tc.argv, tc.command); reason != "" {
			t.Errorf("should allow %v %q, got %s", tc.argv, tc.command, reason)
		}
	}
}
