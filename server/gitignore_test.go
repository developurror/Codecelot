package main

import "testing"

func TestGitignoreMatcher(t *testing.T) {
	matcher := &gitignoreMatcher{}
	matcher.rules = append(matcher.rules, parseGitignore("", `
# comment
custom-cache/
*.gen.js
!keep.gen.js
/root-only.txt
docs/**/*.tmp
build/*
!build/keep.js
`)...)
	matcher.rules = append(matcher.rules, parseGitignore("src", "local.txt\n")...)
	cases := []struct {
		path  string
		isDir bool
		want  bool
	}{
		{"custom-cache", true, true},
		{"custom-cache/chunk.js", false, true},
		{"src/custom-cache/chunk.js", false, true},
		{"src/app.gen.js", false, true},
		{"src/keep.gen.js", false, false},
		{"root-only.txt", false, true},
		{"src/root-only.txt", false, false},
		{"docs/a/b/c.tmp", false, true},
		{"docs/c.tmp", false, true},
		{"build/out.js", false, true},
		{"build/keep.js", false, false},
		{"src/local.txt", false, true},
		{"local.txt", false, false},
		{"src/main.ts", false, false},
		{"custom-cache", false, false}, // dir-only rule, a file of that name stays
	}
	for _, item := range cases {
		if got := matcher.ignored(item.path, item.isDir); got != item.want {
			t.Errorf("ignored(%q, dir=%v) = %v, want %v", item.path, item.isDir, got, item.want)
		}
	}
}
