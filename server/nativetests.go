package main

// Native test suites for agent tools: detect the project's own test
// runner (Vitest, Jest, pytest, go test, cargo test) from its files,
// read the user's chosen suite from .codecelot/project.json, and tell
// the model exactly which suite and command are correct. Mirrors
// src/nativeTests.ts, which the Unit tests panel uses.

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

type nativeSuite struct {
	ID       string   `json:"id"`
	Runner   string   `json:"runner"`
	Label    string   `json:"label"`
	Dir      string   `json:"dir"`
	Command  []string `json:"command"`
	Evidence string   `json:"evidence"`
}

var nativeRunnerLabels = map[string]string{
	"vitest": "Vitest", "jest": "Jest", "angular": "Angular (ng test)", "pytest": "pytest",
	"go": "go test", "cargo": "cargo test", "custom": "Custom command",
}

func nativeCommand(runner string) []string {
	switch runner {
	case "vitest":
		return []string{"npx", "--no-install", "vitest", "run"}
	case "jest":
		return []string{"npx", "--no-install", "jest", "--ci"}
	case "angular":
		return angularTestCommand("")
	case "pytest":
		return []string{"python3", "-m", "pytest", "-q"}
	case "go":
		return []string{"go", "test", "-json", "./..."}
	case "cargo":
		return []string{"cargo", "test"}
	}
	return []string{}
}

// angularTestCommand is ng test run once, never watch mode: plain
// ng test waits forever in the container. Karma also needs the
// headless browser the agent image ships (CHROME_BIN).
func angularTestCommand(builder string) []string {
	command := []string{"npx", "--no-install", "ng", "test", "--watch=false"}
	if strings.Contains(strings.ToLower(builder), "karma") {
		command = append(command, "--browsers=ChromeHeadless")
	}
	return command
}

// angularTestBuilder reads the test builder from angular.json text.
func angularTestBuilder(text string) string {
	var parsed struct {
		Projects map[string]struct {
			Architect map[string]struct {
				Builder string `json:"builder"`
			} `json:"architect"`
		} `json:"projects"`
	}
	if json.Unmarshal([]byte(text), &parsed) != nil {
		return ""
	}
	for _, project := range parsed.Projects {
		if builder := project.Architect["test"].Builder; builder != "" {
			return builder
		}
	}
	return ""
}

var (
	vitestConfigPattern = regexp.MustCompile(`^vitest\.(config|workspace)\.`)
	jestConfigPattern   = regexp.MustCompile(`^jest\.config\.`)
	pytestFilePattern   = regexp.MustCompile(`(^|/)(test_[^/]+|[^/]+_test)\.py$`)
)

// detectNativeSuites walks the project (dependency and VCS folders
// skipped) and reads only the small config files detection needs.
func detectNativeSuites(projectRoot string) []nativeSuite {
	suites := map[string]nativeSuite{}
	add := func(runner, dir, evidence string) {
		id := runner + ":" + dir
		if _, exists := suites[id]; exists {
			return
		}
		label := nativeRunnerLabels[runner]
		if dir != "" {
			label += " · " + dir
		}
		suites[id] = nativeSuite{
			ID: id, Runner: runner, Label: label, Dir: dir,
			Command: nativeCommand(runner), Evidence: evidence,
		}
	}
	readConfig := func(relative string) string {
		raw, err := os.ReadFile(filepath.Join(projectRoot, filepath.FromSlash(relative)))
		if err != nil || len(raw) > 256<<10 {
			return ""
		}
		return string(raw)
	}
	paths := []string{}
	ignore := loadGitignore(projectRoot)
	_ = filepath.WalkDir(projectRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		relative, relErr := filepath.Rel(projectRoot, path)
		if relErr == nil && path != projectRoot && ignore.ignored(filepath.ToSlash(relative), entry.IsDir()) {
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
		if relErr == nil {
			paths = append(paths, filepath.ToSlash(relative))
		}
		if len(paths) >= maxListedEntries {
			return fs.SkipAll
		}
		return nil
	})
	for _, path := range paths {
		base := path
		dir := ""
		if at := strings.LastIndex(path, "/"); at >= 0 {
			dir, base = path[:at], path[at+1:]
		}
		switch {
		case vitestConfigPattern.MatchString(base):
			add("vitest", dir, base)
		case jestConfigPattern.MatchString(base):
			add("jest", dir, base)
		case base == "pytest.ini":
			add("pytest", dir, base)
		case base == "angular.json":
			builder := angularTestBuilder(readConfig(path))
			evidence := "angular.json in project"
			if builder != "" {
				evidence = "angular.json test builder: " + builder
			}
			add("angular", dir, evidence)
			if suite, exists := suites["angular:"+dir]; exists {
				suite.Command = angularTestCommand(builder)
				suites["angular:"+dir] = suite
			}
		case base == "go.mod":
			add("go", dir, base)
		case base == "Cargo.toml":
			add("cargo", dir, base)
		case base == "package.json":
			var manifest map[string]any
			if json.Unmarshal([]byte(readConfig(path)), &manifest) == nil {
				deps := map[string]bool{}
				for _, field := range []string{"dependencies", "devDependencies", "peerDependencies"} {
					if group, ok := manifest[field].(map[string]any); ok {
						for name := range group {
							deps[name] = true
						}
					}
				}
				testScript := ""
				if scripts, ok := manifest["scripts"].(map[string]any); ok {
					testScript, _ = scripts["test"].(string)
				}
				if deps["vitest"] || regexp.MustCompile(`\bvitest\b`).MatchString(testScript) {
					evidence := "test script runs vitest"
					if deps["vitest"] {
						evidence = "vitest in package.json"
					}
					add("vitest", dir, evidence)
				}
				_, hasJestKey := manifest["jest"]
				if deps["jest"] || hasJestKey || regexp.MustCompile(`\bjest\b`).MatchString(testScript) {
					evidence := "jest config in package.json"
					if deps["jest"] {
						evidence = "jest in package.json"
					}
					add("jest", dir, evidence)
				}
			}
		case base == "pyproject.toml":
			text := readConfig(path)
			if strings.Contains(text, "[tool.pytest") || regexp.MustCompile(`\bpytest\b`).MatchString(text) {
				add("pytest", dir, "pytest in pyproject.toml")
			}
		case base == "setup.cfg":
			if strings.Contains(readConfig(path), "[tool:pytest]") {
				add("pytest", dir, "pytest in setup.cfg")
			}
		case base == "requirements.txt":
			if regexp.MustCompile(`(?m)^\s*pytest\b`).MatchString(readConfig(path)) {
				add("pytest", dir, "pytest in requirements.txt")
			}
		}
	}
	has := func(runner string) bool {
		for _, suite := range suites {
			if suite.Runner == runner {
				return true
			}
		}
		return false
	}
	if !has("pytest") {
		for _, path := range paths {
			if pytestFilePattern.MatchString(path) {
				add("pytest", "", "Python test files")
				break
			}
		}
	}
	if !has("go") {
		for _, path := range paths {
			if strings.HasSuffix(path, "_test.go") {
				dir := ""
				if at := strings.LastIndex(path, "/"); at >= 0 {
					dir = path[:at]
				}
				add("go", dir, "Go test files")
				break
			}
		}
	}
	found := make([]nativeSuite, 0, len(suites))
	for _, suite := range suites {
		found = append(found, suite)
	}
	sort.Slice(found, func(left, right int) bool {
		if found[left].Dir != found[right].Dir {
			return found[left].Dir < found[right].Dir
		}
		return found[left].Runner < found[right].Runner
	})
	return found
}

// splitNativeCommand splits a typed custom command into argv words,
// honouring quotes. No shell, same rule as the panel.
func splitNativeCommand(text string) ([]string, error) {
	argv := []string{}
	word := strings.Builder{}
	quote := byte(0)
	started := false
	for at := 0; at < len(text); at++ {
		char := text[at]
		if quote != 0 {
			if char == quote {
				quote = 0
			} else if char == '\\' && quote == '"' && at+1 < len(text) {
				at++
				word.WriteByte(text[at])
			} else {
				word.WriteByte(char)
			}
			continue
		}
		if char == '"' || char == '\'' {
			quote = char
			started = true
			continue
		}
		if char == ' ' || char == '\t' {
			if started || word.Len() > 0 {
				argv = append(argv, word.String())
				word.Reset()
				started = false
			}
			continue
		}
		word.WriteByte(char)
		started = true
	}
	if quote != 0 {
		return nil, fmt.Errorf("unclosed quote in the custom command")
	}
	if started || word.Len() > 0 {
		argv = append(argv, word.String())
	}
	if len(argv) == 0 {
		return nil, fmt.Errorf("custom command is empty")
	}
	if len(argv) > 32 {
		return nil, fmt.Errorf("custom command has too many words (max 32)")
	}
	return argv, nil
}

// chosenNativeSuite resolves the user's saved choice from project
// metadata against detected suites. Returns the suite, whether the
// user chose it explicitly, and the saved choice itself.
func chosenNativeSuite(projectRoot string, suites []nativeSuite) (*nativeSuite, bool, map[string]any) {
	choice, _ := projectMetadata(projectRoot)["nativeTestSuite"].(map[string]any)
	if choice == nil {
		choice = map[string]any{}
	}
	suiteID, _ := choice["suiteId"].(string)
	if suiteID == "custom" {
		command, _ := choice["customCommand"].(string)
		dir, _ := choice["customDir"].(string)
		dir = strings.Trim(dir, "/")
		argv, err := splitNativeCommand(command)
		if err == nil {
			return &nativeSuite{
				ID: "custom", Runner: "custom", Label: "Custom command",
				Dir: dir, Command: argv, Evidence: "typed by the user",
			}, true, choice
		}
		return nil, true, choice
	}
	for index := range suites {
		if suites[index].ID == suiteID {
			return &suites[index], true, choice
		}
	}
	if len(suites) > 0 {
		return &suites[0], false, choice
	}
	return nil, false, choice
}

// nativeSuitesData is the shared tool payload: every detected suite
// with its exact command, plus the chosen one named plainly, so the
// model never guesses a runner or invents a command.
func nativeSuitesData(projectRoot string) (map[string]any, string) {
	suites := detectNativeSuites(projectRoot)
	chosen, explicit, choice := chosenNativeSuite(projectRoot, suites)
	listed := make([]map[string]any, 0, len(suites))
	for _, suite := range suites {
		listed = append(listed, map[string]any{
			"id": suite.ID, "runner": suite.Runner, "label": suite.Label,
			"dir": suite.Dir, "command": suite.Command, "evidence": suite.Evidence,
			"chosen": chosen != nil && chosen.ID == suite.ID,
		})
	}
	inSourceEvidence := projectInSourceVitest(projectRoot)
	placement := map[string]any{
		"pattern":          "matching test file beside the source: PostCard.vue or PostCard.ts -> PostCard.test.ts, plain JS -> .test.js (an existing nearby test folder convention wins)",
		"inSourceVitest":   inSourceEvidence != "",
		"inSourceEvidence": inSourceEvidence,
		"guidance":         "Never put a test inside the component/source file or use import.meta.vitest in-source tests unless inSourceVitest is true. A native .test.ts uses the suite's expect(...) assertions; assertTrue/assertEqual/assertThrows exist only in Codecelot's own .test.js harness and are not defined in native test files.",
	}
	data := map[string]any{
		"nativeSuites":  listed,
		"choice":        choice,
		"testPlacement": placement,
	}
	if chosen == nil {
		data["chosenSuite"] = nil
		data["note"] = "No native test suite detected and no custom command saved. Do not guess a runner; ask the user or check package.json/project files."
		return data, "no native test suite detected"
	}
	data["chosenSuite"] = map[string]any{
		"id": chosen.ID, "runner": chosen.Runner, "label": chosen.Label,
		"dir": chosen.Dir, "command": chosen.Command, "evidence": chosen.Evidence,
		"explicit": explicit,
	}
	where := "project root"
	if chosen.Dir != "" {
		where = chosen.Dir + "/"
	}
	origin := "detected from project files"
	if explicit {
		origin = "chosen by the user in the Unit tests panel"
	}
	summary := fmt.Sprintf("native suite: %s (%s, %s), command %q in %s; run it with run_native_tests. Tests go in the matching test file beside the source (PostCard.vue -> PostCard.test.ts) with the suite's expect assertions, never inside the component or with assertTrue",
		chosen.Label, chosen.Evidence, origin, strings.Join(chosen.Command, " "), where)
	if inSourceEvidence != "" {
		summary += fmt.Sprintf("; this project already uses in-source Vitest tests (%s), so that style is allowed here", inSourceEvidence)
	}
	return data, summary
}
