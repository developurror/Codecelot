package main

// Test placement: drafted tests belong in the matching test file
// beside the source (PostCard.vue -> PostCard.test.ts), never inside
// the component/source, unless the project already uses in-source
// Vitest tests. assertTrue/assertEqual/assertThrows exist only in
// Codecelot's own .test.js harness; a native .test.ts file uses its
// suite's assertions (expect), so assertTrue there is not defined.

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var (
	testFilePattern       = regexp.MustCompile(`(?i)\.(test|spec)\.(js|mjs|cjs|jsx|ts|mts|cts|tsx)$`)
	nativeTestFilePattern = regexp.MustCompile(`(?i)\.(test|spec)\.(ts|mts|cts|tsx)$`)
	inSourceVitestPattern = regexp.MustCompile(`\bimport\.meta\.vitest\b`)
	testCallPattern       = regexp.MustCompile("\\b(?:test|it|describe)\\s*\\(\\s*[\"'`]")
	codecelotAssertPat    = regexp.MustCompile(`\b(assertEqual|assertTrue|assertThrows)\s*\(`)
)

// matchingTestFile names the native test file beside one source file.
func matchingTestFile(path string) string {
	clean := strings.ReplaceAll(path, "\\", "/")
	if clean == "" || testFilePattern.MatchString(clean) {
		return clean
	}
	lower := strings.ToLower(clean)
	for _, ext := range []string{".vue", ".svelte", ".ts", ".mts", ".cts"} {
		if strings.HasSuffix(lower, ext) {
			return clean[:len(clean)-len(ext)] + ".test.ts"
		}
	}
	if strings.HasSuffix(lower, ".tsx") {
		return clean[:len(clean)-len(".tsx")] + ".test.tsx"
	}
	for _, ext := range []string{".js", ".mjs", ".cjs", ".jsx"} {
		if strings.HasSuffix(lower, ext) {
			return clean[:len(clean)-len(ext)] + ".test" + ext
		}
	}
	return clean + ".test.ts"
}

type testPlacementIssue struct {
	Field      string `json:"field"`
	Message    string `json:"message"`
	Suggestion string `json:"suggestion"`
	Severity   string `json:"severity"`
}

func formatTestPlacementIssues(issues []testPlacementIssue) string {
	parts := make([]string, 0, len(issues))
	for _, issue := range issues {
		parts = append(parts, issue.Message+" Fix: "+issue.Suggestion)
	}
	return strings.Join(parts, " ")
}

func definedTestNames(code string) map[string]bool {
	names := map[string]bool{}
	for _, match := range regexp.MustCompile(`\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)`).FindAllStringSubmatch(code, -1) {
		names[match[1]] = true
	}
	for _, match := range regexp.MustCompile(`(?s)\bimport\s*\{([^}]*)\}`).FindAllStringSubmatch(code, -1) {
		for _, part := range strings.Split(match[1], ",") {
			fields := strings.Fields(strings.TrimSpace(part))
			if len(fields) > 0 {
				names[fields[len(fields)-1]] = true
			}
		}
	}
	return names
}

func looksLikeTestCode(code string) bool {
	if inSourceVitestPattern.MatchString(code) {
		return true
	}
	if !testCallPattern.MatchString(code) {
		return false
	}
	return regexp.MustCompile(`\bexpect\s*\(`).MatchString(code) ||
		regexp.MustCompile(`\bassert(?:Equal|True|Throws)?\s*\(`).MatchString(code) ||
		regexp.MustCompile(`\bdescribe\s*\(`).MatchString(code)
}

// testPlacementIssues is the shape-only check (no project scan):
// inSourceUsed and nativeRunner come from the caller when known.
// nativeRunner "" means unknown; "none" means no native suite.
func testPlacementIssues(path, code string, inSourceUsed bool, nativeRunner string) []testPlacementIssue {
	clean := strings.ReplaceAll(path, "\\", "/")
	if clean == "" || clean == ".codecelot/rules" || strings.TrimSpace(code) == "" {
		return nil
	}
	issues := []testPlacementIssue{}
	inSource := inSourceVitestPattern.MatchString(code)
	if !testFilePattern.MatchString(clean) && looksLikeTestCode(code) && !inSourceUsed {
		message := fmt.Sprintf("This puts a unit test inside %s instead of its test file.", clean)
		if inSource {
			message = fmt.Sprintf("This puts an in-source Vitest test (import.meta.vitest) inside %s.", clean)
		}
		issues = append(issues, testPlacementIssue{
			Field: "file", Severity: "error", Message: message,
			Suggestion: fmt.Sprintf("Put the test in %s beside the source (or the project's existing nearby test folder), import the component/module there, and drop the import.meta.vitest wrapper. In-source tests are only for projects that already use them.", matchingTestFile(clean)),
		})
	}
	defined := definedTestNames(code)
	helpers := []string{}
	seen := map[string]bool{}
	for _, match := range codecelotAssertPat.FindAllStringSubmatch(code, -1) {
		if !defined[match[1]] && !seen[match[1]] {
			seen[match[1]] = true
			helpers = append(helpers, match[1])
		}
	}
	nativeFile := nativeTestFilePattern.MatchString(clean) ||
		(testFilePattern.MatchString(clean) && (nativeRunner == "vitest" || nativeRunner == "jest"))
	if nativeFile && len(helpers) > 0 {
		verb := "are"
		if len(helpers) == 1 {
			verb = "is"
		}
		issues = append(issues, testPlacementIssue{
			Field: "assertions", Severity: "error",
			Message: fmt.Sprintf("%s %s not defined in %s; those helpers exist only in Codecelot's own .test.js harness.",
				strings.Join(helpers, ", "), verb, clean),
			Suggestion: `Use the suite's assertions: import { describe, expect, it } from "vitest" (or the Jest globals) and write expect(value).toBe(true) / expect(actual).toEqual(expected).`,
		})
	}
	if testFilePattern.MatchString(clean) && nativeRunner == "none" &&
		regexp.MustCompile(`\bexpect\s*\(`).MatchString(code) && !defined["expect"] {
		issues = append(issues, testPlacementIssue{
			Field: "assertions", Severity: "error",
			Message:    fmt.Sprintf("expect(...) is not defined in %s; no native test suite is detected for this project.", clean),
			Suggestion: "Either use Codecelot's harness assertions (assertEqual/assertTrue/assertThrows in a .test.js file) or set up the project's native suite first, then use its expect(...).",
		})
	}
	return issues
}

// projectInSourceVitest scans project code/configs for existing
// in-source Vitest use. Returns the evidence path, or "".
func projectInSourceVitest(projectRoot string) string {
	evidence := ""
	seen := 0
	ignore := loadGitignore(projectRoot)
	_ = filepath.WalkDir(projectRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || evidence != "" {
			if evidence != "" {
				return fs.SkipAll
			}
			return nil
		}
		if relative, relErr := filepath.Rel(projectRoot, path); relErr == nil && path != projectRoot && ignore.ignored(filepath.ToSlash(relative), entry.IsDir()) {
			if entry.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if entry.IsDir() {
			if path != projectRoot && generatedDirs[entry.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		seen++
		if seen > maxListedEntries {
			return fs.SkipAll
		}
		base := entry.Name()
		if !regexp.MustCompile(`(?i)\.(vue|svelte|ts|mts|cts|tsx|js|mjs|cjs|jsx)$`).MatchString(base) {
			return nil
		}
		info, statErr := entry.Info()
		if statErr != nil || info.Size() > 512<<10 {
			return nil
		}
		raw, readErr := os.ReadFile(path)
		if readErr != nil {
			return nil
		}
		text := string(raw)
		isConfig := regexp.MustCompile(`(?i)^(vitest|vite)\.config\.`).MatchString(base)
		if inSourceVitestPattern.MatchString(text) ||
			(isConfig && regexp.MustCompile(`\bincludeSource\b`).MatchString(text)) {
			if relative, relErr := filepath.Rel(projectRoot, path); relErr == nil {
				evidence = filepath.ToSlash(relative)
			}
		}
		return nil
	})
	return evidence
}

// validateTestPlacementChange refuses an agent write that adds a
// misplaced test or undefined assertions. added is the new text the
// change introduces; whole is the resulting file (for definitions).
func validateTestPlacementChange(projectRoot, path, added, whole string) error {
	if strings.TrimSpace(added) == "" {
		return nil
	}
	nativeRunner := ""
	if testFilePattern.MatchString(path) {
		suites := detectNativeSuites(projectRoot)
		chosen, _, _ := chosenNativeSuite(projectRoot, suites)
		if chosen == nil {
			nativeRunner = "none"
		} else {
			nativeRunner = chosen.Runner
		}
	}
	issues := testPlacementIssues(path, added, false, nativeRunner)
	// Definitions elsewhere in the resulting file count: an imported
	// or locally defined assertTrue is the project's own helper.
	if len(issues) > 0 && whole != added {
		defined := definedTestNames(whole)
		kept := issues[:0]
		for _, issue := range issues {
			if issue.Field == "assertions" {
				undefined := false
				for _, match := range codecelotAssertPat.FindAllStringSubmatch(added, -1) {
					if !defined[match[1]] {
						undefined = true
					}
				}
				if !undefined && !strings.Contains(issue.Message, "expect(...)") {
					continue
				}
				if strings.Contains(issue.Message, "expect(...)") && defined["expect"] {
					continue
				}
			}
			kept = append(kept, issue)
		}
		issues = kept
	}
	// Existing in-source use anywhere in the project (including the
	// target file before this change) makes in-source tests legitimate.
	if len(issues) > 0 && projectInSourceVitest(projectRoot) != "" {
		kept := issues[:0]
		for _, issue := range issues {
			if issue.Field != "file" {
				kept = append(kept, issue)
			}
		}
		issues = kept
	}
	if len(issues) > 0 {
		return fmt.Errorf("test placement needs fixing; nothing was changed. %s Redraft the test in the matching test file with the suite's assertions and try again",
			formatTestPlacementIssues(issues))
	}
	return nil
}

// addedLines returns lines present in next beyond their count in old,
// so whole-file writes only validate what they actually add.
func addedLines(oldText, nextText string) string {
	counts := map[string]int{}
	for _, line := range strings.Split(oldText, "\n") {
		counts[line]++
	}
	added := []string{}
	for _, line := range strings.Split(nextText, "\n") {
		if counts[line] > 0 {
			counts[line]--
			continue
		}
		added = append(added, line)
	}
	return strings.Join(added, "\n")
}
