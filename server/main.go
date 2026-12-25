// Command codecelot-server is the standalone Codecelot backend: it serves the
// built web UI and a small file API confined to one workspace folder.
// Projects are the folders inside the workspace. Standard library only, on
// purpose: this is coordination work, not compute.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

// maxFileBytes caps one file read/write so a stray huge file cannot wedge
// the editor. Raise it when real projects prove they need more.
const maxFileBytes = 2 << 20 // 2 MiB

// maxListedEntries caps one project listing for the same reason.
const maxListedEntries = 5000

// generatedDirs are dependency, build-output, and tool-cache folders.
// The tree, graph, and every project scan skip them: an Angular
// .angular/cache alone holds megabytes of bundled chunks, and parsing
// those as project code froze the editor on a small project.
var generatedDirs = map[string]bool{
	"node_modules": true, ".git": true, ".codecelot": true, "bower_components": true, "jspm_packages": true,
	".pnpm-store": true, ".deno": true, ".bun": true, "dist": true, "build": true,
	"coverage": true, "vendor": true, "target": true, "out": true, ".output": true,
	"bin": true, "obj": true, "TestResults": true, ".vs": true,
	".angular": true, ".next": true, ".nuxt": true, ".svelte-kit": true, ".astro": true,
	".docusaurus": true, ".jekyll-cache": true, "_site": true, ".vite": true, ".cache": true,
	".turbo": true, ".parcel-cache": true, ".nyc_output": true, "storybook-static": true, ".serverless": true,
	".terraform": true, ".gradle": true, ".kotlin": true, ".metals": true, ".bloop": true,
	".bsp": true, ".dart_tool": true, ".pub-cache": true, ".build": true, "Carthage": true,
	"Pods": true, "DerivedData": true, "DerivedDataCache": true, "Binaries": true, "Intermediate": true,
	".godot": true, ".import": true,
	".stack-work": true, "dist-newstyle": true, "_build": true, ".elixir_ls": true,
	"zig-cache": true, ".zig-cache": true, "zig-out": true, "nimcache": true, "buck-out": true,
	".bazel": true, ".scannerwork": true, ".vscode-test": true, "test-results": true, "playwright-report": true,
	"htmlcov": true, "__pycache__": true, ".pytest_cache": true, ".mypy_cache": true, ".ruff_cache": true,
	".hypothesis": true, ".ipynb_checkpoints": true, "__pypackages__": true, "site-packages": true, ".tox": true,
	".nox": true, ".venv": true, "venv": true, ".bundle": true, ".m2": true,
	".ivy2": true, ".sbt": true, ".coursier": true, ".opam": true, ".Rproj.user": true,
	".julia": true, ".cxx": true, ".externalNativeBuild": true, "cmake-build-debug": true, "cmake-build-release": true,
}

type serverConfig struct {
	workspaceRoot string
	webRoot       string
	address       string
	configDir     string
	// Headless MCP-only mode (server/headless.go).
	headless            bool
	headlessStdio       bool
	addressFromFile     bool
	workspaceFromFile   string
	mcpToken            string
	headlessAsk         string // deny (default) or allow
	headlessPermissions map[string]string
	defaultProject      string
	// Discord mode (server/discord.go), paired with headless MCP:
	// slash commands plus Approve/Deny buttons for ask permissions.
	// The bot token comes from the environment only.
	discord                  bool
	discordToken             string
	discordPublicKey         []byte
	discordApplicationID     string
	discordGuildID           string
	discordApprovalChannelID string
	discordAllowedUsers      map[string]bool
	discordAllowedGuilds     map[string]bool
	discordAllowedChannels   map[string]bool
	discordAPIBase           string
	discordProviderID        string // agent for /codecelot ask; empty = first configured provider
	discordModel             string // model override for ask; empty = provider model
	discordHTTPClient        *http.Client
}

func main() {
	headlessFlag := flag.Bool("headless", false, "MCP-only mode over HTTP: no web UI (POST /mcp)")
	stdioFlag := flag.Bool("mcp-stdio", false, "MCP-only mode over stdio: no web UI, no HTTP listener")
	discordFlag := flag.Bool("discord", false, "Discord bot paired with headless MCP: slash commands and approvals, no web UI")
	registerFlag := flag.Bool("discord-register-commands", false, "register the /codecelot slash commands with Discord, then exit")
	projectFlag := flag.String("project", "", "default project for headless MCP calls")
	configFlag := flag.String("config", "", "headless config file or folder (headless/config.json); implies headless mode")
	flag.Parse()
	config, err := loadConfig(*configFlag, *configFlag != "")
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	if *headlessFlag || *stdioFlag {
		config.headless = true
	}
	if *discordFlag {
		config.discord = true
		config.headless = true
	}
	if *projectFlag != "" {
		config.defaultProject = *projectFlag
	}
	if *registerFlag {
		if err := config.validateDiscordRegistration(); err != nil {
			log.Fatalf("discord: %v", err)
		}
		if err := config.registerDiscordCommands(context.Background()); err != nil {
			log.Fatalf("discord: %v", err)
		}
		log.Print("Discord /codecelot commands registered")
		return
	}
	if config.discord {
		if err := config.validateDiscord(); err != nil {
			log.Fatalf("discord: %v", err)
		}
	}
	stdio := *stdioFlag || config.headlessStdio
	if config.headless {
		if err := config.validateHeadless(stdio); err != nil {
			log.Fatalf("headless: %v", err)
		}
		if stdio {
			log.Printf("Codecelot headless MCP on stdio, workspace folder %s", config.workspaceRoot)
			if err := config.runMCPStdio(context.Background(), os.Stdin, os.Stdout); err != nil {
				log.Fatalf("headless stdio: %v", err)
			}
			return
		}
		if config.discord {
			log.Printf("Codecelot Discord + headless MCP listening on %s (/discord/interactions, /mcp), workspace folder %s", config.address, config.workspaceRoot)
		} else {
			log.Printf("Codecelot headless MCP listening on %s/mcp, workspace folder %s", config.address, config.workspaceRoot)
		}
		log.Fatal(http.ListenAndServe(config.address, config.newHeadlessHandler()))
	}
	handler := newHandler(config)
	log.Printf("Codecelot standalone listening on %s, workspace folder %s", config.address, config.workspaceRoot)
	log.Fatal(http.ListenAndServe(config.address, handler))
}

// loadConfig reads the headless config file (when named), then
// environment configuration, and makes sure the workspace folder
// exists. Precedence: defaults < config file < environment < flags
// (flags are applied in main). Defaults make `go run .` from server/
// use ../workspace.
func loadConfig(configPath string, configRequired bool) (serverConfig, error) {
	if configPath == "" {
		configPath = os.Getenv("CODECELOT_HEADLESS_CONFIG")
	}
	var file *headlessFileConfig
	if configPath != "" {
		var err error
		if file, err = loadHeadlessFileConfig(configPath, configRequired); err != nil {
			return serverConfig{}, err
		}
	}
	config := serverConfig{configDir: configDirPath()}
	if err := config.applyHeadlessFileConfig(file); err != nil {
		return serverConfig{}, err
	}

	workspaceRoot := os.Getenv("CODECELOT_WORKSPACE_ROOT")
	if workspaceRoot == "" {
		workspaceRoot = config.workspaceFromFile
	}
	if workspaceRoot == "" {
		workspaceRoot = firstExistingDir("../workspace", "workspace")
	}
	absoluteRoot, err := filepath.Abs(workspaceRoot)
	if err != nil {
		return serverConfig{}, err
	}
	if err := os.MkdirAll(absoluteRoot, 0o755); err != nil {
		return serverConfig{}, fmt.Errorf("workspace folder: %w", err)
	}
	info, err := os.Stat(absoluteRoot)
	if err != nil {
		return serverConfig{}, fmt.Errorf("workspace folder: %w", err)
	}
	if !info.IsDir() {
		return serverConfig{}, fmt.Errorf("workspace folder %s is not a directory", absoluteRoot)
	}
	config.workspaceRoot = absoluteRoot

	webRoot := os.Getenv("CODECELOT_WEB_ROOT")
	if webRoot == "" {
		webRoot = firstExistingDir("../dist", "dist")
	}
	absoluteWebRoot, err := filepath.Abs(webRoot)
	if err != nil {
		return serverConfig{}, err
	}
	config.webRoot = absoluteWebRoot

	if address := os.Getenv("CODECELOT_ADDR"); address != "" {
		config.address = address
	} else if config.address == "" {
		config.address = ":8080"
	}
	if err := config.headlessFromEnv(); err != nil {
		return serverConfig{}, err
	}
	if err := config.discordFromEnv(); err != nil {
		return serverConfig{}, err
	}
	if config.headless && os.Getenv("CODECELOT_ADDR") == "" && !config.addressFromFile {
		// Headless defaults to loopback; reaching further needs an
		// explicit address plus a token (validateHeadless enforces).
		config.address = "127.0.0.1:8080"
	}
	return config, nil
}

// firstExistingDir returns the first candidate that exists, else the first
// candidate so it gets created in the expected place.
func firstExistingDir(candidates ...string) string {
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
	}
	return candidates[0]
}

func newHandler(config serverConfig) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", config.handleHealth)
	mux.HandleFunc("GET /api/projects", config.handleListProjects)
	mux.HandleFunc("POST /api/projects", config.handleCreateProject)
	mux.HandleFunc("DELETE /api/projects", config.handleDeleteProject)
	mux.HandleFunc("GET /api/files", config.handleListFiles)
	mux.HandleFunc("GET /api/file", config.handleReadFile)
	mux.HandleFunc("PUT /api/file", config.handleWriteFile)
	mux.HandleFunc("DELETE /api/file", config.handleDeleteEntry)
	mux.HandleFunc("POST /api/folders", config.handleCreateFolder)
	mux.HandleFunc("POST /api/move", config.handleMoveEntry)
	mux.HandleFunc("GET /api/history", config.handleHistoryList)
	mux.HandleFunc("POST /api/history/snapshot", config.handleHistorySnapshot)
	mux.HandleFunc("GET /api/history/entry", config.handleHistoryEntry)
	mux.HandleFunc("POST /api/history/restore", config.handleHistoryRestore)
	mux.HandleFunc("GET /api/git", config.handleGitStatus)
	mux.HandleFunc("GET /api/git/diff", config.handleGitDiff)
	mux.HandleFunc("POST /api/git", config.handleGitAction)
	mux.HandleFunc("GET /api/providers", config.handleListProviders)
	mux.HandleFunc("PUT /api/providers", config.handleSaveProviders)
	mux.HandleFunc("POST /api/providers/test", config.handleTestProvider)
	mux.HandleFunc("GET /api/providers/models", config.handleProviderModels)
	mux.HandleFunc("POST /api/chat", config.handleChat)
	mux.HandleFunc("GET /api/chat-log", config.handleChatLog)
	mux.HandleFunc("GET /api/agent/usage", config.handleUsageSummary)
	mux.HandleFunc("GET /api/agent/diagnostics", config.handleAgentDiagnostics)
	mux.HandleFunc("POST /api/agent/usage", config.handleRecordUsage)
	mux.HandleFunc("GET /api/agent/quotas", config.handleQuotas)
	mux.HandleFunc("PUT /api/agent/quotas", config.handleSaveQuotas)
	mux.HandleFunc("POST /api/agent/quota-check", config.handleQuotaCheck)
	mux.HandleFunc("POST /api/proof/check", config.handleProofCheck)
	mux.HandleFunc("GET /api/skills/codecelot", config.handleBundledSkill)
	mux.HandleFunc("GET /api/skills", config.handleAgentSkills)
	mux.HandleFunc("GET /api/skills/file", config.handleAgentSkillRead)
	mux.HandleFunc("PUT /api/skills/file", config.handleAgentSkillWrite)
	mux.HandleFunc("POST /api/skills/toggle", config.handleAgentSkillToggle)
	mux.HandleFunc("GET /api/language", config.handleLanguageConfigs)
	mux.HandleFunc("GET /api/agent/health", config.handleAgentHealth)
	mux.HandleFunc("POST /api/agent/lsp", config.handleAgentLsp)
	mux.HandleFunc("POST /api/agent/eslint", config.handleAgentEslint)
	mux.HandleFunc("POST /api/agent/project-tools", config.handleAgentProjectTools)
	mux.HandleFunc("POST /api/agent/pure-blocks", config.handleAgentPureBlocks)
	mux.HandleFunc("POST /api/agent/prompt", config.handleAgentPrompt)
	mux.HandleFunc("POST /api/agent/run", config.handleAgentRun)
	mux.HandleFunc("GET /api/project-health", config.handleProjectHealth)
	mux.HandleFunc("POST /api/agent/process/start", config.handleAgentProcessStart)
	mux.HandleFunc("POST /api/agent/process/stop", config.handleAgentProcessStop)
	mux.HandleFunc("POST /api/agent/process/watch", config.handleAgentProcessWatch)
	mux.HandleFunc("GET /api/agent/process", config.handleAgentProcessList)
	mux.HandleFunc("GET /api/agent/cli-modules", config.handleAgentCliModules)
	mux.HandleFunc("POST /api/agent/terminal/start", config.handleAgentTerminalStart)
	mux.HandleFunc("GET /api/agent/terminal", config.handleAgentTerminalList)
	mux.HandleFunc("GET /api/agent/terminal/stream", config.handleAgentTerminalStream)
	mux.HandleFunc("POST /api/agent/terminal/input", config.handleAgentTerminalInput)
	mux.HandleFunc("POST /api/agent/terminal/resize", config.handleAgentTerminalResize)
	mux.HandleFunc("POST /api/agent/terminal/stop", config.handleAgentTerminalStop)
	mux.HandleFunc("GET /api/agent/preview-events", config.handleAgentPreviewEvents)
	mux.HandleFunc("POST /api/agent/capture/arm", config.handleAgentCaptureArm)
	mux.HandleFunc("GET /api/agent/tools", config.handleAgentTools)
	mux.HandleFunc("POST /api/agent/tools/call", config.handleAgentToolCall)
	mux.HandleFunc("GET /api/agent/permissions", config.handlePermissions)
	mux.HandleFunc("PUT /api/agent/permissions", config.handleSavePermissions)
	mux.HandleFunc("POST /api/agent/permissions/check", config.handlePermissionCheck)
	mux.HandleFunc("GET /api/agent/approvals", config.handleApprovals)
	mux.HandleFunc("POST /api/agent/approvals/{id}", config.handleApprovalDecision)
	mux.HandleFunc("GET /api/agent/tool-jobs", config.handleToolJobs)
	mux.HandleFunc("POST /api/agent/tool-jobs/{id}/result", config.handleToolJobResult)
	mux.HandleFunc("GET /api/agent/tool-events", config.handleToolEvents)
	mux.HandleFunc("/api/agent-preview/", config.handleAgentPreview)
	mux.HandleFunc("GET /api/agent/checkpoints", config.handleAgentCheckpoints)
	mux.HandleFunc("POST /api/agent/checkpoints/restore", config.handleAgentCheckpointRestore)
	mux.HandleFunc("POST /api/agent/checkpoints/diff", config.handleAgentCheckpointDiff)
	mux.HandleFunc("/", config.handleWebUI)
	return withAgentPreviewHost(withLocalAPIOriginGuard(mux))
}

// withLocalAPIOriginGuard refuses cross-origin browser calls to /api/*
// (CSRF / DNS rebinding from a visited page). Same-origin UI calls and
// no-Origin clients pass; with no API token, keep the port on loopback.
func withLocalAPIOriginGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if strings.HasPrefix(request.URL.Path, "/api/") && crossOriginBrowserRequest(request, true) {
			writeError(response, http.StatusForbidden,
				errors.New("refused: cross-origin browser request to the local Codecelot API; open Codecelot itself at its localhost address"))
			return
		}
		next.ServeHTTP(response, request)
	})
}

// crossOriginBrowserRequest reports a browser request not from this
// server's loopback origin. Strict also requires Origin host == Host
// and honours Sec-Fetch-Site; loose only refuses non-loopback origins.
func crossOriginBrowserRequest(request *http.Request, strict bool) bool {
	if strict && request.Header.Get("Sec-Fetch-Site") == "cross-site" {
		return true
	}
	origin := request.Header.Get("Origin")
	if origin == "" {
		return false
	}
	parsed, err := url.Parse(origin)
	if err != nil || parsed.Host == "" ||
		(parsed.Scheme != "http" && parsed.Scheme != "https") ||
		!isLoopbackHostname(parsed.Hostname()) {
		return true
	}
	return strict && !strings.EqualFold(parsed.Host, request.Host)
}

// isLoopbackHostname accepts localhost and loopback IPs only; other
// *.localhost names (agent preview hosts) are not the UI origin.
func isLoopbackHostname(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (config serverConfig) handleHealth(response http.ResponseWriter, request *http.Request) {
	writeJSON(response, http.StatusOK, map[string]string{
		"status":    "ok",
		"workspace": filepath.Base(config.workspaceRoot),
	})
}

type projectInfo struct {
	Name      string `json:"name"`
	FileCount int    `json:"fileCount"`
}

// handleListProjects returns the project folders in the workspace: every
// non-hidden directory that does not escape the workspace through a link.
func (config serverConfig) handleListProjects(response http.ResponseWriter, request *http.Request) {
	entries, err := os.ReadDir(config.workspaceRoot)
	if err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	projects := []projectInfo{}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		projectRoot, err := resolveProjectRoot(config.workspaceRoot, entry.Name())
		if err != nil {
			continue
		}
		info, err := os.Stat(projectRoot)
		if err != nil || !info.IsDir() {
			continue
		}
		projects = append(projects, projectInfo{
			Name:      entry.Name(),
			FileCount: countProjectFiles(projectRoot),
		})
	}
	sort.Slice(projects, func(left, right int) bool {
		return projects[left].Name < projects[right].Name
	})
	writeJSON(response, http.StatusOK, map[string]any{"projects": projects})
}

// countProjectFiles counts editable files, skipping dependency and VCS
// folders. The count stops at the listing cap.
func countProjectFiles(projectRoot string) int {
	count := 0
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
		count++
		if count >= maxListedEntries {
			return fs.SkipAll
		}
		return nil
	})
	return count
}

// handleCreateProject makes one new project folder in the workspace and
// seeds it with a starter main.js.
func (config serverConfig) handleCreateProject(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Name string `json:"name"`
	}
	decoder := json.NewDecoder(io.LimitReader(request.Body, 4096))
	if err := decoder.Decode(&body); err != nil {
		writeError(response, http.StatusBadRequest, errors.New("expected a JSON body like {\"name\": \"my-project\"}"))
		return
	}
	if err := validateProjectName(body.Name); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	projectRoot := filepath.Join(config.workspaceRoot, body.Name)
	if err := os.Mkdir(projectRoot, 0o755); err != nil {
		if errors.Is(err, fs.ErrExist) {
			writeError(response, http.StatusConflict, fmt.Errorf("project %q already exists", body.Name))
			return
		}
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	starter := "// " + body.Name + "\n// Write your first block of code here.\n"
	if err := os.WriteFile(filepath.Join(projectRoot, "main.js"), []byte(starter), 0o644); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	if err := ensureProjectMetadata(projectRoot); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	writeJSON(response, http.StatusCreated, projectInfo{Name: body.Name, FileCount: 2})
}

// handleDeleteProject removes one project folder after the browser's
// irreversible-action confirmation. The name must pass the same checks
// as creation and resolve inside the workspace, so this cannot delete
// the workspace itself or follow a symlink outside it.
func (config serverConfig) handleDeleteProject(response http.ResponseWriter, request *http.Request) {
	name := request.URL.Query().Get("name")
	if err := validateProjectName(name); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if info, err := os.Lstat(filepath.Join(config.workspaceRoot, name)); err == nil && info.Mode()&fs.ModeSymlink != 0 {
		writeError(response, http.StatusBadRequest, errors.New("refusing to delete a symlinked project folder"))
		return
	}
	projectRoot, err := resolveProjectRoot(config.workspaceRoot, name)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	info, err := os.Stat(projectRoot)
	if err != nil {
		writeError(response, http.StatusNotFound, err)
		return
	}
	if !info.IsDir() {
		writeError(response, http.StatusBadRequest, errors.New("project is not a folder"))
		return
	}
	if err := os.RemoveAll(projectRoot); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	writeJSON(response, http.StatusOK, map[string]string{"deleted": name})
}

// ensureProjectMetadata seeds .codecelot/project.json when it is missing,
// for new projects and folders created before seeding existed. It never
// overwrites an existing file and refuses a metadata folder that escapes
// the project through a symlink.
func ensureProjectMetadata(projectRoot string) error {
	metadataDir := filepath.Join(projectRoot, ".codecelot")
	if err := os.Mkdir(metadataDir, 0o755); err != nil {
		if !errors.Is(err, fs.ErrExist) {
			return err
		}
		resolvedRoot, rootErr := filepath.EvalSymlinks(projectRoot)
		resolvedDir, dirErr := filepath.EvalSymlinks(metadataDir)
		if rootErr != nil || dirErr != nil || !isInsideDir(resolvedRoot, resolvedDir) {
			return errors.New("metadata folder escapes the project")
		}
	}
	file, err := os.OpenFile(filepath.Join(metadataDir, "project.json"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if errors.Is(err, fs.ErrExist) {
		return nil
	}
	if err != nil {
		return err
	}
	metadata := "{\n  \"blocks\": {},\n  \"blockRules\": {},\n  \"projectRules\": [],\n  \"groups\": []\n}\n"
	if _, err := file.WriteString(metadata); err != nil {
		_ = file.Close()
		return err
	}
	return file.Close()
}

type fileEntry struct {
	Path string `json:"path"`
	Kind string `json:"kind"` // "file" or "folder"
}

// handleListFiles returns the entries of one project, project-relative, so
// the screen can build the tree. Generated folders are skipped,
// but the folders holding a node_modules are named in nodeModulesDirs so
// the install section can say what is already installed.
func (config serverConfig) handleListFiles(response http.ResponseWriter, request *http.Request) {
	projectRoot, ok := config.projectFromQuery(response, request)
	if !ok {
		return
	}
	// Best effort: opening an older or copied-in folder seeds its
	// metadata instead of 404ing on every open. A read-only folder
	// still lists; the screen treats missing metadata as empty.
	_ = ensureProjectMetadata(projectRoot)
	entries := []fileEntry{}
	nodeModulesDirs := []string{}
	ignore := loadGitignore(projectRoot)
	walkErr := filepath.WalkDir(projectRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if path == projectRoot {
			return nil
		}
		if entry.IsDir() && entry.Name() == "node_modules" {
			parent, err := filepath.Rel(projectRoot, filepath.Dir(path))
			if err == nil {
				if parent == "." {
					parent = ""
				}
				nodeModulesDirs = append(nodeModulesDirs, filepath.ToSlash(parent))
			}
			return filepath.SkipDir
		}
		if entry.IsDir() && generatedDirs[entry.Name()] {
			return filepath.SkipDir
		}
		relativePath, err := filepath.Rel(projectRoot, path)
		if err == nil && ignore.ignored(filepath.ToSlash(relativePath), entry.IsDir()) {
			if entry.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if err != nil {
			return err
		}
		kind := "file"
		if entry.IsDir() {
			kind = "folder"
		}
		entries = append(entries, fileEntry{Path: filepath.ToSlash(relativePath), Kind: kind})
		if len(entries) >= maxListedEntries {
			return fs.SkipAll
		}
		return nil
	})
	if walkErr != nil {
		writeError(response, http.StatusInternalServerError, walkErr)
		return
	}
	sort.Slice(entries, func(left, right int) bool {
		return entries[left].Path < entries[right].Path
	})
	sort.Strings(nodeModulesDirs)
	writeJSON(response, http.StatusOK, map[string]any{"entries": entries, "nodeModulesDirs": nodeModulesDirs})
}

func (config serverConfig) handleReadFile(response http.ResponseWriter, request *http.Request) {
	absolutePath, ok := config.entryFromQuery(response, request)
	if !ok {
		return
	}
	content, err := readLimitedFile(absolutePath)
	if err != nil {
		writeError(response, statusForFileError(err), err)
		return
	}
	response.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = response.Write(content)
}

func (config serverConfig) handleWriteFile(response http.ResponseWriter, request *http.Request) {
	projectRoot, ok := config.projectFromQuery(response, request)
	if !ok {
		return
	}
	absolutePath, err := resolveProjectPath(projectRoot, request.URL.Query().Get("path"))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	content, err := io.ReadAll(io.LimitReader(request.Body, maxFileBytes+1))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if len(content) > maxFileBytes {
		writeError(response, http.StatusRequestEntityTooLarge, errors.New("file is larger than the 2 MiB editor limit"))
		return
	}
	if err := os.MkdirAll(filepath.Dir(absolutePath), 0o755); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	// Re-resolve after creating folders: a freshly created path must still be
	// inside the project (guards against a symlink planted mid-request).
	absolutePath, err = resolveProjectPath(projectRoot, request.URL.Query().Get("path"))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	// Timeline history: keep the old content before overwriting it, then
	// the new content after. Best effort; a refused file is just skipped.
	projectName := request.URL.Query().Get("project")
	filePath := request.URL.Query().Get("path")
	if oldContent, err := readLimitedFile(absolutePath); err == nil &&
		string(oldContent) != string(content) {
		config.snapshotFileHistory(projectName, filePath, string(oldContent), "before save")
	}
	if err := os.WriteFile(absolutePath, content, 0o644); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	config.snapshotFileHistory(projectName, filePath, string(content), "saved")
	writeJSON(response, http.StatusOK, map[string]any{"written": len(content)})
}

// handleCreateFolder makes one folder (and any missing parents) in a project.
func (config serverConfig) handleCreateFolder(response http.ResponseWriter, request *http.Request) {
	projectRoot, ok := config.projectFromQuery(response, request)
	if !ok {
		return
	}
	absolutePath, err := resolveProjectPath(projectRoot, request.URL.Query().Get("path"))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if err := os.MkdirAll(absolutePath, 0o755); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	if _, err := resolveProjectPath(projectRoot, request.URL.Query().Get("path")); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	writeJSON(response, http.StatusCreated, map[string]any{"created": request.URL.Query().Get("path")})
}

// handleMoveEntry moves one file or folder into another folder (or the
// project root when "to" is empty). With "name" it renames the entry
// in place (refactor file rename). It never overwrites, and a folder
// cannot move into itself or one of its own descendants.
func (config serverConfig) handleMoveEntry(response http.ResponseWriter, request *http.Request) {
	projectRoot, ok := config.projectFromQuery(response, request)
	if !ok {
		return
	}
	sourcePath := request.URL.Query().Get("path")
	targetFolder := request.URL.Query().Get("to")
	sourceAbsolute, err := resolveProjectPath(projectRoot, sourcePath)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	sourceInfo, err := os.Lstat(sourceAbsolute)
	if err != nil {
		writeError(response, statusForFileError(err), err)
		return
	}
	cleanSource := filepath.Clean(filepath.FromSlash(sourcePath))
	cleanTarget := filepath.Clean(filepath.FromSlash(targetFolder))
	if targetFolder != "" && sourceInfo.IsDir() &&
		(cleanTarget == cleanSource || strings.HasPrefix(cleanTarget, cleanSource+string(filepath.Separator))) {
		writeError(response, http.StatusBadRequest, errors.New("a folder cannot move into itself or its own subfolder"))
		return
	}
	targetAbsolute := projectRoot
	if targetFolder != "" {
		targetAbsolute, err = resolveProjectPath(projectRoot, targetFolder)
		if err != nil {
			writeError(response, http.StatusBadRequest, err)
			return
		}
		targetInfo, err := os.Stat(targetAbsolute)
		if err != nil {
			writeError(response, statusForFileError(err), err)
			return
		}
		if !targetInfo.IsDir() {
			writeError(response, http.StatusBadRequest, errors.New("drop target is not a folder"))
			return
		}
	}
	destinationName := filepath.Base(sourceAbsolute)
	if renameTo := request.URL.Query().Get("name"); renameTo != "" {
		if renameTo != filepath.Base(renameTo) || renameTo == "." || renameTo == ".." ||
			strings.ContainsAny(renameTo, "/\\") {
			writeError(response, http.StatusBadRequest, errors.New("new name must be one plain file name"))
			return
		}
		destinationName = renameTo
	}
	destinationAbsolute := filepath.Join(targetAbsolute, destinationName)
	if destinationAbsolute == sourceAbsolute {
		writeJSON(response, http.StatusOK, map[string]any{"moved": filepath.ToSlash(cleanSource)})
		return
	}
	if _, err := os.Lstat(destinationAbsolute); err == nil {
		writeError(response, http.StatusConflict, fmt.Errorf("%q already exists in that folder", destinationName))
		return
	} else if !errors.Is(err, fs.ErrNotExist) {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	if err := os.Rename(sourceAbsolute, destinationAbsolute); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	movedPath := destinationName
	if targetFolder != "" {
		movedPath = filepath.ToSlash(filepath.Join(cleanTarget, movedPath))
	}
	// A moved file keeps its timeline history. Folder moves do not migrate
	// the history of the files inside (known limit).
	if !sourceInfo.IsDir() {
		config.moveFileHistory(request.URL.Query().Get("project"),
			filepath.ToSlash(cleanSource), movedPath)
	}
	writeJSON(response, http.StatusOK, map[string]any{"moved": movedPath})
}

// handleDeleteEntry deletes one file, or one empty folder. A folder with
// anything in it is refused, so a misclick cannot wipe a tree.
func (config serverConfig) handleDeleteEntry(response http.ResponseWriter, request *http.Request) {
	absolutePath, ok := config.entryFromQuery(response, request)
	if !ok {
		return
	}
	info, err := os.Lstat(absolutePath)
	if err != nil {
		writeError(response, statusForFileError(err), err)
		return
	}
	if info.IsDir() {
		children, err := os.ReadDir(absolutePath)
		if err != nil {
			writeError(response, http.StatusInternalServerError, err)
			return
		}
		if len(children) > 0 {
			writeError(response, http.StatusConflict, errors.New("folder is not empty; delete its contents first"))
			return
		}
	}
	// Timeline history: keep the file's last content before deleting it,
	// so the delete can be undone from the history panel.
	if !info.IsDir() {
		if projectRoot, err := resolveProjectRoot(config.workspaceRoot, request.URL.Query().Get("project")); err == nil {
			config.snapshotDiskFileHistory(request.URL.Query().Get("project"),
				projectRoot, request.URL.Query().Get("path"), "before delete")
		}
	}
	if err := os.Remove(absolutePath); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"deleted": request.URL.Query().Get("path")})
}

// projectFromQuery resolves ?project=NAME to a folder inside the workspace,
// writing the error response itself when the name is refused or missing.
func (config serverConfig) projectFromQuery(response http.ResponseWriter, request *http.Request) (string, bool) {
	projectRoot, err := resolveProjectRoot(config.workspaceRoot, request.URL.Query().Get("project"))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return "", false
	}
	info, err := os.Stat(projectRoot)
	if err != nil {
		writeError(response, statusForFileError(err), fmt.Errorf("project %q not found", request.URL.Query().Get("project")))
		return "", false
	}
	if !info.IsDir() {
		writeError(response, http.StatusBadRequest, fmt.Errorf("project %q is not a folder", request.URL.Query().Get("project")))
		return "", false
	}
	return projectRoot, true
}

// entryFromQuery resolves ?project=NAME&path=RELATIVE to one confined path.
func (config serverConfig) entryFromQuery(response http.ResponseWriter, request *http.Request) (string, bool) {
	projectRoot, ok := config.projectFromQuery(response, request)
	if !ok {
		return "", false
	}
	absolutePath, err := resolveProjectPath(projectRoot, request.URL.Query().Get("path"))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return "", false
	}
	return absolutePath, true
}

// validateProjectName keeps a project name to one plain folder name.
// Spaces and ordinary punctuation are fine; only path separators, control
// characters, hidden-dot names, and traversal names are refused.
func validateProjectName(name string) error {
	if strings.TrimSpace(name) == "" {
		return errors.New("project name is empty")
	}
	if utf8.RuneCountInString(name) > 64 {
		return errors.New("project name is longer than 64 characters")
	}
	if name == "." || name == ".." || strings.HasPrefix(name, ".") {
		return errors.New("project name must not start with a dot")
	}
	if strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") {
		return errors.New("project name must not end with a dot or space")
	}
	for _, character := range name {
		if character == '/' || character == '\\' || unicode.IsControl(character) {
			return fmt.Errorf("project name must not contain %q", character)
		}
	}
	return nil
}

// resolveProjectRoot turns a project name into its folder inside the
// workspace and refuses names that escape it, including a symlinked project
// folder pointing outside.
func resolveProjectRoot(workspaceRoot string, name string) (string, error) {
	if err := validateProjectName(name); err != nil {
		return "", err
	}
	projectRoot := filepath.Join(workspaceRoot, name)
	resolvedWorkspace, err := filepath.EvalSymlinks(workspaceRoot)
	if err != nil {
		return "", err
	}
	if _, err := os.Lstat(projectRoot); err != nil {
		// Not created yet: the joined path is inside by construction, since
		// the name is one plain segment.
		return filepath.Join(resolvedWorkspace, name), nil
	}
	resolvedProject, err := filepath.EvalSymlinks(projectRoot)
	if err != nil {
		return "", err
	}
	if !isInsideDir(resolvedWorkspace, resolvedProject) {
		return "", errors.New("project folder escapes the workspace through a symlink")
	}
	return resolvedProject, nil
}

// handleWebUI serves the built frontend, falling back to index.html for
// client-side routes. Without a build it says so plainly instead of 404ing.
func (config serverConfig) handleWebUI(response http.ResponseWriter, request *http.Request) {
	indexPath := filepath.Join(config.webRoot, "index.html")
	if _, err := os.Stat(indexPath); err != nil {
		response.Header().Set("Content-Type", "text/plain; charset=utf-8")
		fmt.Fprintln(response, "Codecelot standalone server is running, but the web UI is not built yet.")
		fmt.Fprintln(response, "Run `npm install && npm run build` in the repo root, then reload.")
		fmt.Fprintln(response, "The API is available at /api/health and /api/projects.")
		return
	}
	requestedPath := filepath.Join(config.webRoot, filepath.FromSlash(request.URL.Path))
	if info, err := os.Stat(requestedPath); err == nil && !info.IsDir() &&
		strings.HasPrefix(requestedPath, config.webRoot+string(filepath.Separator)) {
		http.ServeFile(response, request, requestedPath)
		return
	}
	http.ServeFile(response, request, indexPath)
}

// resolveProjectPath is the one confinement gate every file request routes
// through. It turns a project-relative path into an absolute path and
// refuses anything that would land outside the project root: absolute
// paths, ".." traversal, and symlinks pointing out.
func resolveProjectPath(projectRoot string, requestedPath string) (string, error) {
	if requestedPath == "" {
		return "", errors.New("missing path")
	}
	if filepath.IsAbs(requestedPath) || strings.HasPrefix(requestedPath, "/") {
		return "", errors.New("path must be relative to the project folder")
	}
	cleanedPath := filepath.Clean(filepath.FromSlash(requestedPath))
	absolutePath := filepath.Join(projectRoot, cleanedPath)
	if !isInsideDir(projectRoot, absolutePath) {
		return "", errors.New("path escapes the project folder")
	}

	// Resolve symlinks on the deepest existing ancestor, then re-check: a
	// symlink inside the project must not smuggle writes outside it.
	existingAncestor := absolutePath
	for {
		if _, err := os.Lstat(existingAncestor); err == nil {
			break
		}
		parent := filepath.Dir(existingAncestor)
		if parent == existingAncestor {
			break
		}
		existingAncestor = parent
	}
	resolvedAncestor, err := filepath.EvalSymlinks(existingAncestor)
	if err != nil {
		return "", err
	}
	resolvedRoot, err := filepath.EvalSymlinks(projectRoot)
	if err != nil {
		return "", err
	}
	if !isInsideDir(resolvedRoot, resolvedAncestor) && resolvedAncestor != resolvedRoot {
		return "", errors.New("path escapes the project folder through a symlink")
	}
	// Rebuild the tail below the resolved ancestor so the returned path is
	// the real location, still inside the resolved root.
	tail, err := filepath.Rel(existingAncestor, absolutePath)
	if err != nil {
		return "", err
	}
	finalPath := filepath.Join(resolvedAncestor, tail)
	if !isInsideDir(resolvedRoot, finalPath) {
		return "", errors.New("path escapes the project folder")
	}
	return finalPath, nil
}

// isInsideDir reports whether path is strictly below dir.
func isInsideDir(dir string, path string) bool {
	relativePath, err := filepath.Rel(dir, path)
	if err != nil {
		return false
	}
	return relativePath != "." &&
		relativePath != ".." &&
		!strings.HasPrefix(relativePath, ".."+string(filepath.Separator))
}

// writeFileAtomic renames a randomly named temp file (same folder)
// over path: a fixed temp name could be pre-planted as a symlink and
// redirect the write. Mode is set before the rename.
func writeFileAtomic(path string, content []byte, mode os.FileMode) error {
	temp, err := os.CreateTemp(filepath.Dir(path), ".codecelot-tmp-*")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath) // no-op once renamed
	if _, err := temp.Write(content); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Chmod(mode); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(tempPath, path)
}

// readLimitedFile reads a file, refusing anything over the editor limit.
func readLimitedFile(absolutePath string) ([]byte, error) {
	file, err := os.Open(absolutePath)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	content, err := io.ReadAll(io.LimitReader(file, maxFileBytes+1))
	if err != nil {
		return nil, err
	}
	if len(content) > maxFileBytes {
		return nil, errors.New("file is larger than the 2 MiB editor limit")
	}
	return content, nil
}

func statusForFileError(err error) int {
	if errors.Is(err, fs.ErrNotExist) {
		return http.StatusNotFound
	}
	return http.StatusInternalServerError
}

func writeJSON(response http.ResponseWriter, status int, value any) {
	response.Header().Set("Content-Type", "application/json")
	response.WriteHeader(status)
	_ = json.NewEncoder(response).Encode(value)
}

func writeError(response http.ResponseWriter, status int, err error) {
	writeJSON(response, status, map[string]string{"error": err.Error()})
}
