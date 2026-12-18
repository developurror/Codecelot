package main

// Language support slice 1: detect the configs a project already has
// (EditorConfig, tsconfig/jsconfig, VS Code settings, ESLint, Prettier,
// Biome, Stylelint, Vite, agent markdown) and hand the small parseable
// ones to the screen. Read-only: nothing here writes or runs project
// tools; Vite configs are parsed statically by the screen, never run.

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
	viteNamePattern      = regexp.MustCompile(`^vite\.config\.(js|mjs|cjs|ts|mts|cts)$`)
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
	case viteNamePattern.MatchString(name):
		return "vite", "Vite config", true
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
	case "vite":
		// Shipped for static alias parsing only; never executed.
		return true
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
	configs = appendTsConfigExtends(projectRoot, configs)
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

var (
	extendsFieldPattern = regexp.MustCompile(`"extends"\s*:\s*(\[[^\]]*\]|"[^"]*")`)
	quotedStringPattern = regexp.MustCompile(`"([^"]+)"`)
)

// tsConfigExtends reads the extends specifiers out of one tsconfig's
// text (JSONC, so a small scan beats a strict JSON parse).
func tsConfigExtends(content string) []string {
	match := extendsFieldPattern.FindStringSubmatch(content)
	if match == nil {
		return nil
	}
	specifiers := []string{}
	for _, quoted := range quotedStringPattern.FindAllStringSubmatch(match[1], -1) {
		specifiers = append(specifiers, quoted[1])
	}
	return specifiers
}

// extendsCandidates lists project-relative paths one extends entry
// may name: relative files (with or without .json), or a package
// config inside node_modules near the extending config.
func extendsCandidates(fromPath string, specifier string) []string {
	dir := ""
	if slash := strings.LastIndex(fromPath, "/"); slash >= 0 {
		dir = fromPath[:slash]
	}
	clean := func(candidate string) string {
		parts := []string{}
		for _, part := range strings.Split(candidate, "/") {
			switch part {
			case "", ".":
			case "..":
				if len(parts) > 0 && parts[len(parts)-1] != ".." {
					parts = parts[:len(parts)-1]
				} else {
					parts = append(parts, "..")
				}
			default:
				parts = append(parts, part)
			}
		}
		return strings.Join(parts, "/")
	}
	candidates := []string{}
	if strings.HasPrefix(specifier, "./") || strings.HasPrefix(specifier, "../") {
		joined := clean(dir + "/" + specifier)
		candidates = append(candidates, joined)
		if !strings.HasSuffix(joined, ".json") {
			candidates = append(candidates, joined+".json")
		}
		return candidates
	}
	for {
		prefix := "node_modules/" + specifier
		if dir != "" {
			prefix = dir + "/" + prefix
		}
		candidates = append(candidates, prefix, prefix+".json", prefix+"/tsconfig.json")
		if dir == "" {
			break
		}
		if slash := strings.LastIndex(dir, "/"); slash >= 0 {
			dir = dir[:slash]
		} else {
			dir = ""
		}
	}
	return candidates
}

// appendTsConfigExtends follows tsconfig extends entries the walk did
// not list (a base.json, or a package config in node_modules) and
// adds those files so the screen can merge the chain. Read-only and
// confined to the project folder, like every config read here.
func appendTsConfigExtends(projectRoot string, configs []detectedConfig) []detectedConfig {
	known := map[string]bool{}
	queue := []detectedConfig{}
	for _, config := range configs {
		known[config.Path] = true
		if config.Kind == "tsconfig" && config.Content != "" {
			queue = append(queue, config)
		}
	}
	for len(queue) > 0 && len(configs) < maxDetectedConfigs+50 {
		current := queue[0]
		queue = queue[1:]
		for _, specifier := range tsConfigExtends(current.Content) {
			for _, candidate := range extendsCandidates(current.Path, specifier) {
				if known[candidate] || strings.HasPrefix(candidate, "../") {
					continue
				}
				absolutePath, err := resolveProjectPath(projectRoot, candidate)
				if err != nil {
					continue
				}
				info, statErr := os.Stat(absolutePath)
				if statErr != nil || info.IsDir() {
					continue
				}
				content, readErr := readCappedFile(absolutePath, maxConfigBytes)
				if readErr != nil {
					continue
				}
				added := detectedConfig{
					Kind:    "tsconfig",
					Label:   "TypeScript config (extends)",
					Path:    candidate,
					Detail:  "extends target",
					Content: content,
				}
				known[candidate] = true
				configs = append(configs, added)
				queue = append(queue, added)
				break
			}
		}
	}
	return configs
}
