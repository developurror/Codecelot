package main

import (
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// gitignoreRule is one parsed .gitignore line. base is the project-
// relative folder holding that .gitignore ("" for the project root).
type gitignoreRule struct {
	base     string
	pattern  string
	negate   bool
	dirOnly  bool
	anchored bool
}

// gitignoreMatcher answers whether a project-relative slash path is
// ignored by the project's .gitignore files (root and nested), so the
// tree and scans respect the same exclusions Git does on top of the
// generated-folder list.
type gitignoreMatcher struct {
	rules []gitignoreRule
}

// loadGitignore collects .gitignore rules under the project, pruning
// generated folders. A missing or unreadable file just adds no rules.
func loadGitignore(projectRoot string) *gitignoreMatcher {
	matcher := &gitignoreMatcher{}
	_ = filepath.WalkDir(projectRoot, func(full string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if entry.IsDir() {
			if full != projectRoot && generatedDirs[entry.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if entry.Name() != ".gitignore" {
			return nil
		}
		relative, relErr := filepath.Rel(projectRoot, filepath.Dir(full))
		if relErr != nil {
			return nil
		}
		base := filepath.ToSlash(relative)
		if base == "." {
			base = ""
		}
		content, readErr := os.ReadFile(full)
		if readErr != nil {
			return nil
		}
		matcher.rules = append(matcher.rules, parseGitignore(base, string(content))...)
		return nil
	})
	return matcher
}

// parseGitignore turns .gitignore text into rules for one base folder.
func parseGitignore(base, content string) []gitignoreRule {
	rules := []gitignoreRule{}
	for _, line := range strings.Split(content, "\n") {
		line = strings.TrimRight(line, "\r")
		if strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimRight(line, " ")
		if line == "" {
			continue
		}
		rule := gitignoreRule{base: base}
		if strings.HasPrefix(line, `\#`) || strings.HasPrefix(line, `\!`) {
			line = line[1:]
		} else if strings.HasPrefix(line, "!") {
			rule.negate = true
			line = line[1:]
		}
		if strings.HasSuffix(line, "/") {
			rule.dirOnly = true
			line = strings.TrimSuffix(line, "/")
		}
		if strings.HasPrefix(line, "/") {
			rule.anchored = true
			line = strings.TrimPrefix(line, "/")
		}
		if line == "" {
			continue
		}
		rule.pattern = line
		rules = append(rules, rule)
	}
	return rules
}

// ignored reports whether the path is ignored; the last matching rule
// wins, so a later "!keep.js" re-includes what an earlier rule hid.
// A rule matching a parent folder ignores everything under it.
func (matcher *gitignoreMatcher) ignored(relative string, isDir bool) bool {
	if matcher == nil || relative == "" || relative == "." {
		return false
	}
	ignored := false
	parts := strings.Split(relative, "/")
	for _, rule := range matcher.rules {
		// Test the path itself and each ancestor folder.
		for end := 1; end <= len(parts); end++ {
			ancestorIsDir := end < len(parts) || isDir
			if rule.matches(strings.Join(parts[:end], "/"), ancestorIsDir) {
				ignored = !rule.negate
			}
		}
	}
	return ignored
}

// matches tests one path against one rule.
func (rule gitignoreRule) matches(relative string, isDir bool) bool {
	if rule.dirOnly && !isDir {
		return false
	}
	rest := relative
	if rule.base != "" {
		if relative == rule.base {
			return false
		}
		if !strings.HasPrefix(relative, rule.base+"/") {
			return false
		}
		rest = strings.TrimPrefix(relative, rule.base+"/")
	}
	// A pattern with a slash is anchored to the base folder; without
	// one it matches the name at any depth.
	if rule.anchored || strings.Contains(rule.pattern, "/") {
		return matchPathSegments(strings.Split(rule.pattern, "/"), strings.Split(rest, "/"))
	}
	matched, err := path.Match(rule.pattern, path.Base(rest))
	return err == nil && matched
}

// matchPathSegments matches glob segments, "**" spanning any depth.
func matchPathSegments(pattern, segments []string) bool {
	for len(pattern) > 0 {
		if pattern[0] == "**" {
			if len(pattern) == 1 {
				return true
			}
			for skip := 0; skip <= len(segments); skip++ {
				if matchPathSegments(pattern[1:], segments[skip:]) {
					return true
				}
			}
			return false
		}
		if len(segments) == 0 {
			return false
		}
		matched, err := path.Match(pattern[0], segments[0])
		if err != nil || !matched {
			return false
		}
		pattern, segments = pattern[1:], segments[1:]
	}
	return len(segments) == 0
}
