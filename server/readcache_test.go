package main

import "testing"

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
