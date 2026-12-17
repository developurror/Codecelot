package main

// Agent skills tab backend: every agent-markdown file a project
// carries (CODECELOT.md, SKILLS.md, AGENTS.md, CLAUDE.md, Cursor
// rules, Copilot instructions, skills/*.md), with per-skill
// enable/disable kept in the config folder so the project itself is
// not polluted. The bundled Codecelot editor skill is a virtual
// CODECELOT.md entry: listed and enabled by default, usable without
// writing anything. Writing a copy creates a real CODECELOT.md file
// beside it; bundled and copy form one group, so only one version
// loads with chat. Enabled skills are what direct chat loads;
// harness chat reads the written files and gets the bundled text in
// its prompt when the bundled entry is the enabled one.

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

// The bundled editor skill and a written copy share the display name
// CODECELOT.md; the bundled entry's id keeps the two apart in the
// list, the toggle store, and read requests.
const bundledSkillPath = "CODECELOT.md"
const bundledSkillID = "bundled:CODECELOT.md"

type agentSkillFile struct {
	// ID is the path for written files, bundledSkillID for the
	// virtual bundled entry (both display as CODECELOT.md).
	ID      string `json:"id"`
	Path    string `json:"path"`
	Label   string `json:"label"`
	Kind    string `json:"kind"`
	Enabled bool   `json:"enabled"`
	Bytes   int64  `json:"bytes"`
	// Bundled marks the virtual Codecelot editor skill (Written is
	// false: it lives in the server, not the project). Copy marks a
	// written duplicate of it. Bundled and copy are one group: only
	// one of them loads at a time.
	Bundled bool `json:"bundled"`
	Copy    bool `json:"copy"`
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
	case name == bundledSkillPath:
		if clean == bundledSkillPath {
			return "Codecelot editor skill copy", "codecelot", true
		}
		return "Codecelot skill", "codecelot", true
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
// children only (skills/codecelot/SKILLS.md is caught by name above,
// and a nested CODECELOT.md by its name).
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
		"codecelot": 0, "skills": 1, "agents": 2, "claude": 3,
		"copilot": 4, "cursor": 5, "skill": 6,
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
			ID: relativePath, Path: relativePath, Label: label, Kind: kind,
			Enabled: true, Bytes: size, Written: true,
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

// isEditorSkillGroup reports whether one entry is the bundled editor
// skill or a written copy of it. The group loads as one: enabling a
// member switches the others off, so the same instructions never
// reach chat twice.
func isEditorSkillGroup(file agentSkillFile) bool {
	return file.Bundled || file.Copy
}

// editorSkillPriority ranks group members when stored toggles somehow
// enable several (an older version, a hand-edited store): the written
// CODECELOT.md copy wins, then a legacy exact SKILLS.md copy, then
// the bundled entry.
func editorSkillPriority(file agentSkillFile) int {
	switch {
	case file.Copy && file.Path == bundledSkillPath:
		return 3
	case file.Copy:
		return 2
	case file.Bundled:
		return 1
	}
	return 0
}

// normalizeEditorSkillGroup leaves at most one group member enabled.
func normalizeEditorSkillGroup(files []agentSkillFile) {
	winner := -1
	for index, file := range files {
		if isEditorSkillGroup(file) && file.Enabled &&
			(winner < 0 || editorSkillPriority(file) > editorSkillPriority(files[winner])) {
			winner = index
		}
	}
	if winner < 0 {
		return
	}
	for index := range files {
		if index != winner && isEditorSkillGroup(files[index]) {
			files[index].Enabled = false
		}
	}
}

// agentSkillsFor lists one project's skills with toggle state. The
// bundled editor skill always leads the list as a virtual
// CODECELOT.md entry, enabled by default; a written CODECELOT.md (or
// a legacy SKILLS.md holding exactly the bundled text) is its copy,
// listed beside it. Only one group member is enabled at a time.
func (config serverConfig) agentSkillsFor(project, projectRoot string) []agentSkillFile {
	files := discoverAgentSkills(projectRoot)
	agentSkillsMu.Lock()
	toggles := config.loadSkillToggles()[project]
	agentSkillsMu.Unlock()
	legacyCopy := -1
	rootSkills := false
	for index := range files {
		if enabled, known := toggles[files[index].Path]; known {
			files[index].Enabled = enabled
		}
		if files[index].Path == bundledSkillPath {
			files[index].Copy = true
		}
		if files[index].Path == "SKILLS.md" {
			rootSkills = true
			// A root SKILLS.md holding exactly the bundled text is a
			// copy written by an older version; a custom one is an
			// independent skill.
			if files[index].Bytes == int64(len(bundledCodecelotSkill)) {
				if absolutePath, err := resolveProjectPath(projectRoot, files[index].Path); err == nil {
					if content, err := os.ReadFile(absolutePath); err == nil &&
						string(content) == bundledCodecelotSkill {
						files[index].Copy = true
						files[index].Label = "Codecelot editor skill copy"
						legacyCopy = index
					}
				}
			}
		}
	}
	bundledEnabled := true
	if toggled, known := toggles[bundledSkillID]; known {
		bundledEnabled = toggled
	} else if legacyCopy >= 0 {
		// The legacy copy was the bundled entry in older versions, so
		// its switch was the editor skill's switch.
		bundledEnabled = files[legacyCopy].Enabled
	} else if !rootSkills {
		// Older versions keyed the unwritten bundled toggle by
		// SKILLS.md; keep honouring it until the new key is written.
		if toggled, known := toggles["SKILLS.md"]; known {
			bundledEnabled = toggled
		}
	}
	bundled := agentSkillFile{
		ID: bundledSkillID, Path: bundledSkillPath,
		Label: "Codecelot editor skill", Kind: "codecelot",
		Enabled: bundledEnabled, Bytes: int64(len(bundledCodecelotSkill)),
		Bundled: true, Written: false,
	}
	files = append([]agentSkillFile{bundled}, files...)
	normalizeEditorSkillGroup(files)
	return files
}

// enabledSkills is the load list for chat: enabled skills only, in
// load order. The bundled entry is included when it is the enabled
// group member; callers use its Bundled flag for where text comes from.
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
			fmt.Errorf("%s is not an agent skill file (CODECELOT.md, SKILLS.md, AGENTS.md, CLAUDE.md, .cursor/rules, Copilot instructions, skills/*.md)", path))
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
	// The bundled entry is virtual: id tells it apart from a written
	// CODECELOT.md copy with the same display name. A bare path with
	// no copy on disk still resolves to the bundled text.
	if request.URL.Query().Get("id") == bundledSkillID {
		writeJSON(response, http.StatusOK, map[string]any{
			"id": bundledSkillID, "path": bundledSkillPath,
			"content": bundledCodecelotSkill,
			"bundled": true, "copy": false, "written": false,
		})
		return
	}
	content, err := readLimitedFile(absolutePath)
	if err != nil {
		if path == bundledSkillPath && errors.Is(err, fs.ErrNotExist) {
			writeJSON(response, http.StatusOK, map[string]any{
				"id": bundledSkillID, "path": path, "content": bundledCodecelotSkill,
				"bundled": true, "copy": false, "written": false,
			})
			return
		}
		writeError(response, statusForFileError(err), err)
		return
	}
	copy := path == bundledSkillPath ||
		(path == "SKILLS.md" && string(content) == bundledCodecelotSkill)
	writeJSON(response, http.StatusOK, map[string]any{
		"id":      path,
		"path":    path,
		"content": string(content),
		"bundled": false,
		"copy":    copy,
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
			fmt.Errorf("%s is not an agent skill file (CODECELOT.md, SKILLS.md, AGENTS.md, CLAUDE.md, .cursor/rules, Copilot instructions, skills/*.md)", path))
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

// handleAgentSkillToggle flips one skill's load switch, or every
// switch at once with all=true (the Load all skills switch). The
// editor-skill group stays mutually exclusive either way: enabling
// the bundled entry or a copy switches the other members off, and
// Load all keeps whichever member is in use (the copy when none is,
// so a customized copy is the one that loads).
func (config serverConfig) handleAgentSkillToggle(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Project string `json:"project"`
		Path    string `json:"path"`
		ID      string `json:"id"`
		All     bool   `json:"all"`
		Enabled bool   `json:"enabled"`
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	projectRoot, err := config.existingProjectRoot(body.Project)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	current := config.agentSkillsFor(body.Project, projectRoot)
	agentSkillsMu.Lock()
	toggles := config.loadSkillToggles()
	if toggles[body.Project] == nil {
		toggles[body.Project] = map[string]bool{}
	}
	projectToggles := toggles[body.Project]
	if body.All {
		groupChoice := ""
		for _, file := range current {
			if isEditorSkillGroup(file) && file.Enabled {
				groupChoice = file.ID
			}
		}
		if groupChoice == "" {
			best := -1
			for _, file := range current {
				if isEditorSkillGroup(file) && editorSkillPriority(file) > best {
					best = editorSkillPriority(file)
					groupChoice = file.ID
				}
			}
		}
		for _, file := range current {
			if isEditorSkillGroup(file) {
				projectToggles[file.ID] = body.Enabled && file.ID == groupChoice
			} else {
				projectToggles[file.ID] = body.Enabled
			}
		}
	} else {
		if err := skillPathRefusal(body.Path); err != nil {
			agentSkillsMu.Unlock()
			writeError(response, http.StatusBadRequest, err)
			return
		}
		path := cleanHistoryPath(body.Path)
		targetID := path
		if body.ID == bundledSkillID {
			targetID = bundledSkillID
			path = bundledSkillPath
		}
		if _, _, ok := classifyAgentSkillPath(path); !ok {
			agentSkillsMu.Unlock()
			writeError(response, http.StatusBadRequest, fmt.Errorf("%s is not an agent skill file", path))
			return
		}
		projectToggles[targetID] = body.Enabled
		if body.Enabled {
			// One group member loads at a time.
			targetInGroup := targetID == bundledSkillID
			for _, file := range current {
				if file.ID == targetID && isEditorSkillGroup(file) {
					targetInGroup = true
				}
			}
			if targetInGroup {
				for _, file := range current {
					if file.ID != targetID && isEditorSkillGroup(file) {
						projectToggles[file.ID] = false
					}
				}
			}
		}
	}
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
