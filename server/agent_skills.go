package main

// Agent skills tab backend: every agent-markdown file a project
// carries (SKILLS.md, AGENTS.md, CLAUDE.md, Cursor rules, Copilot
// instructions, skills/*.md), with per-file enable/disable kept in
// the config folder so the project itself is not polluted. The
// bundled Codecelot editor skill always occupies the SKILLS.md slot:
// listed and enabled by default before that file is written, then
// replaced by the written file so it never appears twice. Enabled
// skills are what direct chat loads; harness chat reads the written
// files and gets the bundled text in its prompt while unwritten.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

const maxAgentSkillFiles = 200
const maxAgentSkillBytes = 256 << 10 // one skill file edit cap

type agentSkillFile struct {
	Path    string `json:"path"`
	Label   string `json:"label"`
	Kind    string `json:"kind"`
	Enabled bool   `json:"enabled"`
	Bytes   int64  `json:"bytes"`
	// Bundled marks the Codecelot editor skill. Written is false while
	// it exists only in the server and SKILLS.md is not in the project.
	Bundled bool `json:"bundled"`
	Written bool `json:"written"`
}

// classifyAgentSkillPath names one agent-markdown file, ok=false for
// anything else. Nested copies count (monorepos keep AGENTS.md per
// package); dependency and output folders are skipped by the walk.
func classifyAgentSkillPath(path string) (label string, kind string, ok bool) {
	clean := cleanHistoryPath(path)
	name := clean[strings.LastIndex(clean, "/")+1:]
	lower := strings.ToLower(clean)
	switch {
	case name == "SKILLS.md":
		return "Skills", "skills", true
	case name == "AGENTS.md":
		return "Agents", "agents", true
	case name == "CLAUDE.md":
		return "Claude", "claude", true
	case strings.HasSuffix(lower, ".github/muse-instructions.md"):
		return "Copilot instructions", "copilot", true
	case strings.Contains(lower, ".cursor/rules/") &&
		(strings.HasSuffix(lower, ".md") || strings.HasSuffix(lower, ".mdc")):
		return "Cursor rules", "cursor", true
	case strings.HasSuffix(lower, ".md") && isSkillsFolderFile(lower):
		return "Project skill", "skill", true
	}
	return "", "", false
}

// isSkillsFolderFile reports skills/<name>.md at any depth, direct
// children only (skills/codecelot/SKILLS.md is caught by name above).
func isSkillsFolderFile(lowerPath string) bool {
	parts := strings.Split(lowerPath, "/")
	return len(parts) >= 2 && parts[len(parts)-2] == "skills"
}

// skillLoadRank orders loading: root instruction files first, then
// tool-specific rules, then project skills, nested copies last.
func skillLoadRank(path string) int {
	clean := cleanHistoryPath(path)
	depth := strings.Count(clean, "/")
	_, kind, _ := classifyAgentSkillPath(clean)
	base := map[string]int{
		"skills": 0, "agents": 1, "claude": 2,
		"copilot": 3, "cursor": 4, "skill": 5,
	}[kind]
	return base*100 + depth
}

// discoverAgentSkills walks one project for agent-markdown files.
func discoverAgentSkills(projectRoot string) []agentSkillFile {
	files := []agentSkillFile{}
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
		label, kind, ok := classifyAgentSkillPath(relativePath)
		if !ok {
			return nil
		}
		// A symlink escaping the project is not listed or loaded.
		if _, resolveErr := resolveProjectPath(projectRoot, relativePath); resolveErr != nil {
			return nil
		}
		size := int64(0)
		if info, infoErr := entry.Info(); infoErr == nil {
			size = info.Size()
		}
		files = append(files, agentSkillFile{
			Path: relativePath, Label: label, Kind: kind, Enabled: true, Bytes: size,
			Written: true,
		})
		if len(files) >= maxAgentSkillFiles {
			return fs.SkipAll
		}
		return nil
	})
	sort.Slice(files, func(left, right int) bool {
		leftRank, rightRank := skillLoadRank(files[left].Path), skillLoadRank(files[right].Path)
		if leftRank != rightRank {
			return leftRank < rightRank
		}
		return files[left].Path < files[right].Path
	})
	return files
}

// --- enable/disable store ---------------------------------------------------

var agentSkillsMu sync.Mutex

// agentSkillsPath is the enable/disable record, in the config folder
// beside permissions and quotas, never inside the project.
func (config serverConfig) agentSkillsPath() string {
	dir := config.configDir
	if dir == "" {
		dir = configDirPath()
	}
	return filepath.Join(dir, "agent-skills.json")
}

// loadSkillToggles returns project -> path -> enabled. Missing or
// unreadable means everything enabled (the previous behaviour).
func (config serverConfig) loadSkillToggles() map[string]map[string]bool {
	toggles := map[string]map[string]bool{}
	data, err := os.ReadFile(config.agentSkillsPath())
	if err != nil {
		return toggles
	}
	var parsed struct {
		Projects map[string]map[string]bool `json:"projects"`
	}
	if json.Unmarshal(data, &parsed) != nil || parsed.Projects == nil {
		return toggles
	}
	return parsed.Projects
}

func (config serverConfig) saveSkillToggles(toggles map[string]map[string]bool) error {
	path := config.agentSkillsPath()
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(map[string]any{"projects": toggles}, "", "  ")
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	if _, err := temp.Write(append(data, '\n')); err != nil {
		temp.Close()
		_ = os.Remove(tempPath)
		return err
	}
	if err := temp.Chmod(0o600); err != nil {
		temp.Close()
		_ = os.Remove(tempPath)
		return err
	}
	if err := temp.Close(); err != nil {
		_ = os.Remove(tempPath)
		return err
	}
	return os.Rename(tempPath, path)
}

// agentSkillsFor lists one project's skills with toggle state. The
// bundled editor skill is always present in the SKILLS.md slot: as a
// not-yet-written entry when the project has no root SKILLS.md, and
// marked bundled when the written file is exactly that skill. A
// custom root SKILLS.md takes the slot instead, so the list never
// carries the editor skill twice.
func (config serverConfig) agentSkillsFor(project, projectRoot string) []agentSkillFile {
	files := discoverAgentSkills(projectRoot)
	agentSkillsMu.Lock()
	toggles := config.loadSkillToggles()[project]
	agentSkillsMu.Unlock()
	rootIndex := -1
	for index := range files {
		if enabled, known := toggles[files[index].Path]; known {
			files[index].Enabled = enabled
		}
		if files[index].Path == "SKILLS.md" {
			rootIndex = index
		}
	}
	if rootIndex < 0 {
		enabled := true
		if toggled, known := toggles["SKILLS.md"]; known {
			enabled = toggled
		}
		bundled := agentSkillFile{
			Path: "SKILLS.md", Label: "Codecelot editor skill", Kind: "skills",
			Enabled: enabled, Bytes: int64(len(bundledCodecelotSkill)),
			Bundled: true, Written: false,
		}
		return append([]agentSkillFile{bundled}, files...)
	}
	root := &files[rootIndex]
	if root.Bytes == int64(len(bundledCodecelotSkill)) {
		if absolutePath, err := resolveProjectPath(projectRoot, root.Path); err == nil {
			if content, err := os.ReadFile(absolutePath); err == nil &&
				string(content) == bundledCodecelotSkill {
				root.Bundled = true
				root.Label = "Codecelot editor skill"
			}
		}
	}
	return files
}

// enabledSkills is the load list for chat: enabled skills only, in
// load order. The unwritten bundled skill is included; callers use
// its Written flag to decide where the text comes from.
func (config serverConfig) enabledSkills(project, projectRoot string) []agentSkillFile {
	enabled := []agentSkillFile{}
	for _, file := range config.agentSkillsFor(project, projectRoot) {
		if file.Enabled {
			enabled = append(enabled, file)
		}
	}
	return enabled
}

// --- HTTP handlers ----------------------------------------------------------

func (config serverConfig) handleAgentSkills(response http.ResponseWriter, request *http.Request) {
	project := request.URL.Query().Get("project")
	projectRoot, err := config.existingProjectRoot(project)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{
		"skills": config.agentSkillsFor(project, projectRoot),
	})
}

// skillPathRefusal rejects traversal/absolute skill paths before
// cleaning can hide them (../SKILLS.md must not become SKILLS.md).
func skillPathRefusal(path string) error {
	if strings.HasPrefix(path, "/") || strings.Contains(path, "..") {
		return fmt.Errorf("refused: skill path %q must stay inside the project", path)
	}
	return nil
}

// skillFileFromQuery validates ?project&path for one skill file.
func (config serverConfig) skillFileFromQuery(response http.ResponseWriter, request *http.Request) (string, string, string, bool) {
	project := request.URL.Query().Get("project")
	if err := skillPathRefusal(request.URL.Query().Get("path")); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return "", "", "", false
	}
	path := cleanHistoryPath(request.URL.Query().Get("path"))
	projectRoot, err := config.existingProjectRoot(project)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return "", "", "", false
	}
	if _, _, ok := classifyAgentSkillPath(path); !ok {
		writeError(response, http.StatusBadRequest,
			fmt.Errorf("%s is not an agent skill file (SKILLS.md, AGENTS.md, CLAUDE.md, .cursor/rules, Copilot instructions, skills/*.md)", path))
		return "", "", "", false
	}
	absolutePath, err := resolveProjectPath(projectRoot, path)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return "", "", "", false
	}
	return project, projectRoot, absolutePath, true
}

func (config serverConfig) handleAgentSkillRead(response http.ResponseWriter, request *http.Request) {
	_, _, absolutePath, ok := config.skillFileFromQuery(response, request)
	if !ok {
		return
	}
	path := cleanHistoryPath(request.URL.Query().Get("path"))
	content, err := readLimitedFile(absolutePath)
	if err != nil {
		// The bundled editor skill can be viewed before SKILLS.md is
		// written into the project.
		if path == "SKILLS.md" && errors.Is(err, fs.ErrNotExist) {
			writeJSON(response, http.StatusOK, map[string]any{
				"path": path, "content": bundledCodecelotSkill,
				"bundled": true, "written": false,
			})
			return
		}
		writeError(response, statusForFileError(err), err)
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{
		"path":    path,
		"content": string(content),
		"bundled": path == "SKILLS.md" && string(content) == bundledCodecelotSkill,
		"written": true,
	})
}

// handleAgentSkillWrite creates or replaces one skill file. The old
// content is timeline-snapshotted first, so an edit is undoable from
// the History tab even without Git.
func (config serverConfig) handleAgentSkillWrite(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Project    string `json:"project"`
		Path       string `json:"path"`
		Content    string `json:"content"`
		CreateOnly bool   `json:"createOnly"`
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if err := skillPathRefusal(body.Path); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	path := cleanHistoryPath(body.Path)
	projectRoot, err := config.existingProjectRoot(body.Project)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if _, _, ok := classifyAgentSkillPath(path); !ok {
		writeError(response, http.StatusBadRequest,
			fmt.Errorf("%s is not an agent skill file (SKILLS.md, AGENTS.md, CLAUDE.md, .cursor/rules, Copilot instructions, skills/*.md)", path))
		return
	}
	if len(body.Content) > maxAgentSkillBytes {
		writeError(response, http.StatusBadRequest,
			errors.New("skill file is larger than 256 KiB; split it into skills/*.md files"))
		return
	}
	if strings.ContainsRune(body.Content, '\x00') {
		writeError(response, http.StatusBadRequest, errors.New("skill content looks binary; skills are markdown text"))
		return
	}
	absolutePath, err := resolveProjectPath(projectRoot, path)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if body.CreateOnly {
		if _, statErr := os.Stat(absolutePath); statErr == nil {
			writeError(response, http.StatusConflict, fmt.Errorf("%s already exists", path))
			return
		}
	}
	config.snapshotDiskFileHistory(body.Project, projectRoot, path, "before skill edit")
	if err := os.MkdirAll(filepath.Dir(absolutePath), 0o755); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	mode := os.FileMode(0o644)
	if info, statErr := os.Stat(absolutePath); statErr == nil {
		mode = info.Mode().Perm()
	}
	temp, err := os.CreateTemp(filepath.Dir(absolutePath), ".tmp-*")
	if err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	tempPath := temp.Name()
	if _, err := temp.WriteString(body.Content); err != nil {
		temp.Close()
		_ = os.Remove(tempPath)
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	if err := temp.Chmod(mode); err != nil {
		temp.Close()
		_ = os.Remove(tempPath)
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	if err := temp.Close(); err != nil {
		_ = os.Remove(tempPath)
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	if err := os.Rename(tempPath, absolutePath); err != nil {
		_ = os.Remove(tempPath)
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	config.snapshotFileHistory(body.Project, path, body.Content, "skill saved")
	writeJSON(response, http.StatusOK, map[string]any{
		"path":   path,
		"skills": config.agentSkillsFor(body.Project, projectRoot),
	})
}

func (config serverConfig) handleAgentSkillToggle(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Project string `json:"project"`
		Path    string `json:"path"`
		Enabled bool   `json:"enabled"`
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if err := skillPathRefusal(body.Path); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	path := cleanHistoryPath(body.Path)
	projectRoot, err := config.existingProjectRoot(body.Project)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if _, _, ok := classifyAgentSkillPath(path); !ok {
		writeError(response, http.StatusBadRequest, fmt.Errorf("%s is not an agent skill file", path))
		return
	}
	agentSkillsMu.Lock()
	toggles := config.loadSkillToggles()
	if toggles[body.Project] == nil {
		toggles[body.Project] = map[string]bool{}
	}
	toggles[body.Project][path] = body.Enabled
	saveErr := config.saveSkillToggles(toggles)
	agentSkillsMu.Unlock()
	if saveErr != nil {
		writeError(response, http.StatusInternalServerError, saveErr)
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{
		"skills": config.agentSkillsFor(body.Project, projectRoot),
	})
}
