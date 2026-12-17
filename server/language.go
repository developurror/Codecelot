package main

// Language support slice 1: detect the configs a project already has
// (EditorConfig, tsconfig/jsconfig, VS Code settings, ESLint, Prettier,
// Biome, Stylelint, agent markdown) and hand the small parseable ones
// to the screen. Read-only: nothing here writes or runs project tools.

import (
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// maxConfigBytes caps one config file handed to the screen; configs are
// small, and a huge one is named but not shipped.
const maxConfigBytes = 64 << 10 // 64 KiB

// maxDetectedConfigs caps the list so a monorepo cannot flood Settings.
const maxDetectedConfigs = 200

type detectedConfig struct {
	Kind    string `json:"kind"`
	Label   string `json:"label"`
	Path    string `json:"path"`
	Detail  string `json:"detail"`
	Content string `json:"content"`
}

var (
	eslintNamePattern    = regexp.MustCompile(`^eslint\.config\.(js|mjs|cjs|ts|mts|cts)$|^\.eslintrc(\.(js|cjs|json|ya?ml))?$`)
	prettierNamePattern  = regexp.MustCompile(`^\.prettierrc(\.(json|json5|ya?ml|toml|js|cjs|mjs))?$|^prettier\.config\.(js|cjs|mjs|ts)$`)
	stylelintNamePattern = regexp.MustCompile(`^\.stylelintrc(\.(json|ya?ml|js|cjs|mjs))?$|^stylelint\.config\.(js|cjs|mjs|ts)$`)
	tsconfigNamePattern  = regexp.MustCompile(`^(ts|js)config(\.[\w-]+)?\.json$`)
)

// classifyConfigPath mirrors src/languageSupport.ts: one project-relative
// path in, kind and label out, ok=false when not a recognised config.
func classifyConfigPath(path string) (kind string, label string, ok bool) {
	name := path[strings.LastIndex(path, "/")+1:]
	switch {
	case name == ".editorconfig":
		return "editorconfig", "EditorConfig", true
	case tsconfigNamePattern.MatchString(name):
		if strings.HasPrefix(name, "js") {
			return "tsconfig", "JavaScript config", true
		}
		return "tsconfig", "TypeScript config", true
	case strings.HasSuffix(path, ".vscode/settings.json"):
		return "vscode", "VS Code workspace settings", true
	case strings.HasSuffix(path, ".vscode/extensions.json"):
		return "vscode", "VS Code recommended extensions", true
	case eslintNamePattern.MatchString(name):
		if strings.HasPrefix(name, "eslint.config") {
			return "eslint", "ESLint flat config", true
		}
		return "eslint", "ESLint legacy config", true
	case prettierNamePattern.MatchString(name):
		return "prettier", "Prettier config", true
	case name == "biome.json" || name == "biome.jsonc":
		return "biome", "Biome config", true
	case stylelintNamePattern.MatchString(name):
		return "stylelint", "Stylelint config", true
	case name == "package.json":
		return "package", "package.json", true
	case name == "CODECELOT.md" || name == "SKILLS.md" || name == "AGENTS.md" || name == "CLAUDE.md":
		return "agent-markdown", name, true
	case strings.Contains(path, ".cursor/rules/") && (strings.HasSuffix(name, ".md") || strings.HasSuffix(name, ".mdc")):
		return "agent-markdown", "Cursor rules", true
	case strings.HasSuffix(path, ".github/muse-instructions.md"):
		return "agent-markdown", "Copilot instructions", true
	case strings.Contains(path, "skills/") && strings.HasSuffix(strings.ToLower(name), ".md") &&
		!strings.Contains(path[strings.LastIndex(path, "skills/")+len("skills/"):], "/"):
		return "agent-markdown", "Project skill", true
	}
	return "", "", false
}

// configContentWanted says which configs ship their text to the screen:
// the small declarative ones the editor parses. Code configs (ESLint,
// Prettier JS) and agent markdown are named only, never executed or
// copied wholesale.
func configContentWanted(kind string, path string) bool {
	switch kind {
	case "editorconfig", "tsconfig":
		return true
	case "vscode":
		return strings.HasSuffix(path, "settings.json")
	case "prettier":
		return strings.HasSuffix(path, ".prettierrc") ||
			strings.HasSuffix(path, ".prettierrc.json") ||
			strings.HasSuffix(path, ".prettierrc.yml") ||
			strings.HasSuffix(path, ".prettierrc.yaml")
	case "biome", "stylelint":
		return strings.HasSuffix(path, ".json") || strings.HasSuffix(path, ".jsonc")
	}
	return false
}

var skippedConfigDirs = map[string]bool{
	"node_modules": true, ".git": true, "dist": true, "build": true,
	"coverage": true, "vendor": true, ".codecelot": true, "target": true,
}

// detectProjectConfigs walks one project and lists its configs, nested
// ones included, dependency and output folders skipped. package.json
// contributes its tool keys (prettier, eslintConfig, stylelint) as
// detail instead of shipping the whole file.
func detectProjectConfigs(projectRoot string) []detectedConfig {
	configs := []detectedConfig{}
	_ = filepath.WalkDir(projectRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if entry.IsDir() {
			if path != projectRoot && skippedConfigDirs[entry.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		relativePath, relErr := filepath.Rel(projectRoot, path)
		if relErr != nil {
			return nil
		}
		relativePath = filepath.ToSlash(relativePath)
		kind, label, ok := classifyConfigPath(relativePath)
		if !ok {
			return nil
		}
		config := detectedConfig{Kind: kind, Label: label, Path: relativePath}
		absolutePath, resolveErr := resolveProjectPath(projectRoot, relativePath)
		if resolveErr == nil {
			if kind == "package" {
				config.Detail = packageToolKeys(absolutePath)
				// A package.json with no tool keys is still listed:
				// it anchors nested configs and install detection.
			} else if configContentWanted(kind, relativePath) {
				if content, readErr := readCappedFile(absolutePath, maxConfigBytes); readErr == nil {
					config.Content = content
				} else {
					config.Detail = "too large to read here"
				}
			}
		}
		configs = append(configs, config)
		if len(configs) >= maxDetectedConfigs {
			return fs.SkipAll
		}
		return nil
	})
	sort.Slice(configs, func(left, right int) bool {
		if configs[left].Kind != configs[right].Kind {
			return configs[left].Kind < configs[right].Kind
		}
		return configs[left].Path < configs[right].Path
	})
	return configs
}

// packageToolKeys names the tool settings a package.json carries, so a
// "prettier" key shows up as a Prettier config source in Settings.
func packageToolKeys(absolutePath string) string {
	content, err := readCappedFile(absolutePath, maxConfigBytes*4)
	if err != nil {
		return ""
	}
	var parsed map[string]json.RawMessage
	if json.Unmarshal([]byte(content), &parsed) != nil {
		return ""
	}
	keys := []string{}
	for _, key := range []string{"prettier", "eslintConfig", "stylelint", "editorconfig"} {
		if _, present := parsed[key]; present {
			keys = append(keys, key)
		}
	}
	if len(keys) == 0 {
		return ""
	}
	return "tool keys: " + strings.Join(keys, ", ")
}

// readCappedFile reads one file up to a byte cap, erroring past it.
func readCappedFile(absolutePath string, cap int64) (string, error) {
	file, err := os.Open(absolutePath)
	if err != nil {
		return "", err
	}
	defer file.Close()
	content, err := io.ReadAll(io.LimitReader(file, cap+1))
	if err != nil {
		return "", err
	}
	if int64(len(content)) > cap {
		return "", fs.ErrInvalid
	}
	return string(content), nil
}

// handleLanguageConfigs serves GET /api/language?project=NAME.
func (config serverConfig) handleLanguageConfigs(response http.ResponseWriter, request *http.Request) {
	projectRoot, ok := config.projectFromQuery(response, request)
	if !ok {
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{
		"configs": detectProjectConfigs(projectRoot),
	})
}
