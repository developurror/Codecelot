package main

// Compact, redacted argument summaries for Agent logs diagnostics.
// A failed call should show what it was asked to do without leaking
// secrets or dumping whole file contents into the log.

import (
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
)

const maxArgsSummaryChars = 240
const maxArgValueChars = 60

var secretKeyPattern = regexp.MustCompile(`(?i)(api[_-]?key|token|secret|password|passwd|credential|authorization|auth|private[_-]?key|access[_-]?key)`)
var secretAssignmentPattern = regexp.MustCompile(`(?i)\b(api[_-]?key|token|secret|password|passwd|credential|authorization)\s*[:=]\s*(?:bearer\s+)?\S+`)
var bearerPattern = regexp.MustCompile(`(?i)\bbearer\s+\S+`)
var knownSecretPattern = regexp.MustCompile(`\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[A-Z0-9]{12,})\b`)

// redactSecrets hides secret-looking values inside free text (commands,
// invalid JSON) before it reaches the log.
func redactSecrets(text string) string {
	text = secretAssignmentPattern.ReplaceAllString(text, "$1=[redacted]")
	text = bearerPattern.ReplaceAllString(text, "Bearer [redacted]")
	return knownSecretPattern.ReplaceAllString(text, "[redacted]")
}

func truncateText(text string, max int) string {
	runes := []rune(text)
	if len(runes) <= max {
		return text
	}
	return string(runes[:max]) + "…"
}

// summarizeArgValue renders one argument value compactly: short scalars
// as-is, long strings truncated with their length, collections by size.
func summarizeArgValue(key string, value any) string {
	if secretKeyPattern.MatchString(key) {
		return "[redacted]"
	}
	switch typed := value.(type) {
	case nil:
		return "null"
	case bool:
		return fmt.Sprint(typed)
	case float64:
		return fmt.Sprint(typed)
	case string:
		clean := redactSecrets(strings.Join(strings.Fields(typed), " "))
		if len([]rune(clean)) > maxArgValueChars {
			return fmt.Sprintf("%q… (%d chars)", truncateText(clean, maxArgValueChars), len([]rune(typed)))
		}
		return fmt.Sprintf("%q", clean)
	case []any:
		if len(typed) == 0 {
			return "[]"
		}
		first := summarizeArgValue(key, typed[0])
		if len(typed) == 1 {
			return "[" + first + "]"
		}
		return fmt.Sprintf("[%s, … %d items]", first, len(typed))
	case map[string]any:
		keys := make([]string, 0, len(typed))
		for name := range typed {
			keys = append(keys, name)
		}
		sort.Strings(keys)
		return "{" + strings.Join(keys, ", ") + "}"
	default:
		return truncateText(redactSecrets(fmt.Sprint(typed)), maxArgValueChars)
	}
}

// summarizeToolArguments renders raw tool-call arguments as one compact
// line, e.g. path="main.js", startLine=170. Invalid JSON (the set_plan
// failure shape) still shows a redacted, truncated excerpt.
func summarizeToolArguments(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	arguments := map[string]any{}
	if err := json.Unmarshal([]byte(raw), &arguments); err != nil {
		return "invalid JSON: " + truncateText(redactSecrets(strings.Join(strings.Fields(raw), " ")), maxArgsSummaryChars)
	}
	if len(arguments) == 0 {
		return ""
	}
	keys := make([]string, 0, len(arguments))
	for name := range arguments {
		keys = append(keys, name)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, name := range keys {
		parts = append(parts, name+"="+summarizeArgValue(name, arguments[name]))
	}
	return truncateText(strings.Join(parts, ", "), maxArgsSummaryChars)
}
