package main

import (
	"strings"
	"testing"
)

func TestSummarizeToolArguments(t *testing.T) {
	summary := summarizeToolArguments(`{"path":"main.js","startLine":170,"apiKey":"sk-secretvalue123","items":["a","b"],"content":"` + strings.Repeat("x", 200) + `"}`)
	for _, want := range []string{`path="main.js"`, "startLine=170", "apiKey=[redacted]", `items=["a", … 2 items]`, "(200 chars)"} {
		if !strings.Contains(summary, want) {
			t.Fatalf("summary %q missing %q", summary, want)
		}
	}
	if strings.Contains(summary, "sk-secretvalue123") {
		t.Fatalf("summary leaked secret: %q", summary)
	}
	if len([]rune(summary)) > maxArgsSummaryChars+1 {
		t.Fatalf("summary too long: %d chars", len([]rune(summary)))
	}
}

func TestSummarizeToolArgumentsInvalidJSONRedacts(t *testing.T) {
	summary := summarizeToolArguments(`{"command":"curl -H 'Authorization: Bearer abc123token' API_KEY=xyzsecret",`)
	if !strings.HasPrefix(summary, "invalid JSON:") {
		t.Fatalf("summary = %q", summary)
	}
	for _, leaked := range []string{"abc123token", "xyzsecret"} {
		if strings.Contains(summary, leaked) {
			t.Fatalf("summary leaked %q: %q", leaked, summary)
		}
	}
	if summarizeToolArguments("") != "" || summarizeToolArguments("{}") != "" {
		t.Fatal("empty arguments should summarize to empty")
	}
}
