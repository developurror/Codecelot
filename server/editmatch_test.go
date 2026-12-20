package main

import (
	"strings"
	"testing"
)

// Edit matching: exact first, whitespace-insensitive only when
// unique, anchors pin repeats, ambiguity still refuses with lines.

func TestResolveEditExactUnchanged(t *testing.T) {
	current := "a\n  return 1;\nb\n"
	next, note, err := resolveEdit(current, "main.js", "  return 1;", "  return 2;", 1, "", "")
	if err != nil || next != "a\n  return 2;\nb\n" || note != "" {
		t.Fatalf("exact edit: next=%q note=%q err=%v", next, note, err)
	}
}

func TestResolveEditIndentationAndTrailingWhitespace(t *testing.T) {
	current := "function f() {\n\tif (x) {   \n\t\treturn toggleMatch[1];\n\t}\n}\n"
	// Model copied with spaces, no trailing whitespace, blank line added.
	oldText := "    if (x) {\n\n        return toggleMatch[1];\n    }"
	newText := "    if (x) {\n        return parseInt(toggleMatch[1], 10);\n    }"
	next, note, err := resolveEdit(current, "server.js", oldText, newText, 1, "", "")
	if err != nil {
		t.Fatal(err)
	}
	want := "function f() {\n\tif (x) {\n\t\treturn parseInt(toggleMatch[1], 10);\n\t}\n}\n"
	if next != want {
		t.Fatalf("fuzzy edit:\n got %q\nwant %q", next, want)
	}
	if !strings.Contains(note, "ignoring indentation") || !strings.Contains(note, "lines 2-4") {
		t.Fatalf("note should name the fuzzy match: %q", note)
	}
}

func TestResolveEditCRLF(t *testing.T) {
	current := "one\r\n  two();\r\nthree\r\n"
	next, _, err := resolveEdit(current, "main.js", "two();", "two(2);", 1, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if next != "one\r\n  two(2);\r\nthree\r\n" {
		t.Fatalf("CRLF edit: %q", next)
	}
}

func TestResolveEditAmbiguousRefusesWithLines(t *testing.T) {
	current := "if (a) {\n  save();\n}\nif (b) {\n    save();\n}\n"
	_, _, err := resolveEdit(current, "main.js", "save();", "save(1);", 1, "", "")
	if err == nil || !strings.Contains(err.Error(), "occurs 2 times") ||
		!strings.Contains(err.Error(), "contextBefore") {
		t.Fatalf("ambiguous exact should refuse with anchor hint: %v", err)
	}
	// Fuzzy ambiguity too: same trimmed block twice, different indent.
	current2 := "  doThing();\n    doThing();\n"
	_, _, err = resolveEdit(current2, "main.js", "doThing();", "doThing(1);", 1, "", "")
	if err == nil {
		t.Fatal("ambiguous fuzzy match must refuse")
	}
}

func TestResolveEditAnchorsPinOccurrence(t *testing.T) {
	current := "if (a) {\n  save();\n}\nif (b) {\n  save();\n}\n"
	next, note, err := resolveEdit(current, "main.js", "  save();", "  save(2);", 1, "if (b) {", "")
	if err != nil {
		t.Fatal(err)
	}
	if next != "if (a) {\n  save();\n}\nif (b) {\n  save(2);\n}\n" {
		t.Fatalf("anchored edit hit wrong occurrence: %q", next)
	}
	if !strings.Contains(note, "anchors") {
		t.Fatalf("note: %q", note)
	}
	// A repeated anchor refuses plainly.
	_, _, err = resolveEdit(current, "main.js", "  save();", "  save(2);", 1, "save();", "")
	if err == nil || !strings.Contains(err.Error(), "contextBefore occurs") {
		t.Fatalf("repeated anchor: %v", err)
	}
}

func TestResolveEditAbsentGivesNearestSnippet(t *testing.T) {
	current := "function toggle(id) {\n  const match = url.match(pattern);\n  return parseInt(match, 10);\n}\n"
	oldText := "const match = url.match(pattern);\nreturn parseInt(match[1], 10);"
	_, _, err := resolveEdit(current, "server.js", oldText, "x", 1, "", "")
	if err == nil || !strings.Contains(err.Error(), "nearest match") ||
		!strings.Contains(err.Error(), "2:   const match") {
		t.Fatalf("absent edit should carry nearest snippet: %v", err)
	}
}

func TestResolveEditSmallOldTextNeverFuzzy(t *testing.T) {
	current := "  }\n"
	_, _, err := resolveEdit(current, "main.js", "};", "", 1, "", "")
	if err == nil {
		t.Fatal("tiny oldText must not fuzzy-match")
	}
}

func TestResolveEditDeletionFuzzy(t *testing.T) {
	current := "keep();\n    removeMe();\nkeep2();\n"
	next, _, err := resolveEdit(current, "main.js", "removeMe();", "", 1, "", "")
	if err != nil || next != "keep();\nkeep2();\n" {
		t.Fatalf("fuzzy deletion: %q err=%v", next, err)
	}
}
