package main

// Agent skills tab backend: every agent-markdown file a project
// carries (CODECELOT.md, RULE.md, TDD.md, TEACHER.md, SKILLS.md, AGENTS.md, CLAUDE.md,
// Cursor rules, Copilot instructions, skills/*.md), with per-skill
// enable/disable kept in the config folder so the project itself is
// not polluted. Four bundled skills are virtual entries, listed and
// enabled by default, usable without writing anything: CODECELOT.md
// (how to work in the editor), RULE.md (clean, safe, fast code
// and effective rules), TDD.md (tests and rules first), and TEACHER.md
// (teacher mode: teach while building; gated to teacher-mode turns
// so it costs nothing while the mode is off). Writing a copy creates a real file beside
// its bundled entry; bundled and copy form one group per skill, so
// only one version of each loads with chat. Enabled skills are what
// direct chat loads; harness chat reads the written files and gets
// bundled text in its prompt for enabled bundled entries.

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
const bundledRulePath = "RULE.md"
const bundledRuleID = "bundled:RULE.md"
const bundledTDDPath = "TDD.md"
const bundledTDDID = "bundled:TDD.md"
const bundledTeacherPath = "TEACHER.md"
const bundledTeacherID = "bundled:TEACHER.md"

// bundledSkillDef is one virtual bundled skill. Group ties the
// bundled entry to its written copy: one member loads at a time.
type bundledSkillDef struct {
	Path, ID, Label, Kind, Group, Content string
}

func bundledSkillDefs() []bundledSkillDef {
	return []bundledSkillDef{
		{bundledSkillPath, bundledSkillID, "Codecelot editor skill", "codecelot", "codecelot", bundledCodecelotSkill},
		{bundledRulePath, bundledRuleID, "Rules skill", "rule", "rule", bundledRuleSkill},
		{bundledTDDPath, bundledTDDID, "TDD skill", "tdd", "tdd", bundledTDDSkill},
		{bundledTeacherPath, bundledTeacherID, "Teacher skill", "teacher", "teacher", bundledTeacherSkill},
	}
}

func bundledSkillByID(id string) (bundledSkillDef, bool) {
	for _, def := range bundledSkillDefs() {
		if def.ID == id {
			return def, true
		}
	}
	return bundledSkillDef{}, false
}

func bundledSkillByPath(path string) (bundledSkillDef, bool) {
	for _, def := range bundledSkillDefs() {
		if def.Path == path {
			return def, true
		}
	}
	return bundledSkillDef{}, false
}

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
	// Group is "codecelot", "rule", "tdd", or "teacher" for a bundled entry or its
	// copy, "" for ordinary written skills.
	Group string `json:"group"`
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
	case name == bundledRulePath:
		if clean == bundledRulePath {
			return "Rules skill copy", "rule", true
		}
		return "Rules skill", "rule", true
	case name == bundledTDDPath:
		if clean == bundledTDDPath {
			return "TDD skill copy", "tdd", true
		}
		return "TDD skill", "tdd", true
	case name == bundledTeacherPath:
		if clean == bundledTeacherPath {
			return "Teacher skill copy", "teacher", true
		}
		return "Teacher skill", "teacher", true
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
		"codecelot": 0, "rule": 1, "tdd": 2, "teacher": 3, "skills": 4, "agents": 5, "claude": 6,
		"copilot": 7, "cursor": 8, "skill": 9,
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

// isBundledGroup reports whether one entry is a bundled skill or a
// written copy of one. Each group loads as one version: enabling a
// member switches the others in its group off, so the same
// instructions never reach chat twice.
func isBundledGroup(file agentSkillFile) bool {
	return file.Group != ""
}

// bundledGroupPriority ranks group members when stored toggles
// somehow enable several: the written copy wins, then a legacy exact
// SKILLS.md copy, then the bundled entry.
func bundledGroupPriority(file agentSkillFile) int {
	switch {
	case file.Copy && file.Path != "SKILLS.md":
		return 3
	case file.Copy:
		return 2
	case file.Bundled:
		return 1
	}
	return 0
}

// normalizeBundledGroups leaves at most one enabled member per group.
func normalizeBundledGroups(files []agentSkillFile) {
	winners := map[string]int{}
	for index, file := range files {
		if !isBundledGroup(file) || !file.Enabled {
			continue
		}
		if winner, known := winners[file.Group]; !known ||
			bundledGroupPriority(file) > bundledGroupPriority(files[winner]) {
			winners[file.Group] = index
		}
	}
	for index := range files {
		if isBundledGroup(files[index]) && files[index].Enabled &&
			winners[files[index].Group] != index {
			files[index].Enabled = false
		}
	}
}

// agentSkillsFor lists one project's skills with toggle state. The
// bundled skills always lead the list as virtual entries, enabled
// by default except TEACHER.md (off until teacher mode turns on); a written copy (or a legacy SKILLS.md holding exactly
// the editor skill text) is listed beside its bundled entry. Only
// one member of each group is enabled at a time.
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
		} else if files[index].Path == bundledTeacherPath {
			files[index].Enabled = false // teacher copy: off by default
		}
		if def, isBundled := bundledSkillByPath(files[index].Path); isBundled {
			files[index].Copy = true
			files[index].Group = def.Group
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
						files[index].Group = "codecelot"
						files[index].Label = "Codecelot editor skill copy"
						legacyCopy = index
					}
				}
			}
		}
	}
	bundledEntries := []agentSkillFile{}
	for _, def := range bundledSkillDefs() {
		enabled := def.Group != "teacher"
		if toggled, known := toggles[def.ID]; known {
			enabled = toggled
		} else if def.Group == "codecelot" && legacyCopy >= 0 {
			// The legacy copy was the bundled entry in older
			// versions, so its switch was the editor skill's.
			enabled = files[legacyCopy].Enabled
		} else if def.Group == "codecelot" && !rootSkills {
			// Older versions keyed the unwritten bundled toggle
			// by SKILLS.md; keep honouring it until rewritten.
			if toggled, known := toggles["SKILLS.md"]; known {
				enabled = toggled
			}
		}
		bundledEntries = append(bundledEntries, agentSkillFile{
			ID: def.ID, Path: def.Path, Label: def.Label, Kind: def.Kind,
			Enabled: enabled, Bytes: int64(len(def.Content)),
			Bundled: true, Written: false, Group: def.Group,
		})
	}
	files = append(bundledEntries, files...)
	normalizeBundledGroups(files)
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
			fmt.Errorf("%s is not an agent skill file (CODECELOT.md, RULE.md, TDD.md, TEACHER.md, SKILLS.md, AGENTS.md, CLAUDE.md, .cursor/rules, Copilot instructions, skills/*.md)", path))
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
	// A bundled entry is virtual: its id tells it apart from a
	// written copy with the same display name. A bare path with no
	// copy on disk still resolves to the bundled text.
	if def, isBundled := bundledSkillByID(request.URL.Query().Get("id")); isBundled {
		content := def.Content
		// Harness turns pass a relevance hint: same section filter
		// and rule/tdd gating as direct chat (tokendiet.go). No hint
		// (Skills tab viewing) returns the full text.
		if hint := request.URL.Query().Get("hint"); hint != "" {
			lowerHint := strings.ToLower(hint)
			if def.Group == "rule" && !hintHas(lowerHint, "rule", "proof", "law", "performance", "slow") {
				content = ""
			} else if def.Group == "tdd" && !tddRelevant(hint) {
				content = ""
			} else if def.Group == "teacher" && !teacherRelevant(hint) {
				content = ""
			} else {
				content = relevantSkillTextBundled(def.Group, content, hint, true, true)
			}
		}
		writeJSON(response, http.StatusOK, map[string]any{
			"id": def.ID, "path": def.Path, "content": content,
			"bundled": true, "copy": false, "written": false, "group": def.Group,
		})
		return
	}
	content, err := readLimitedFile(absolutePath)
	if err != nil {
		if def, isBundled := bundledSkillByPath(path); isBundled && errors.Is(err, fs.ErrNotExist) {
			writeJSON(response, http.StatusOK, map[string]any{
				"id": def.ID, "path": path, "content": def.Content,
				"bundled": true, "copy": false, "written": false, "group": def.Group,
			})
			return
		}
		writeError(response, statusForFileError(err), err)
		return
	}
	group := ""
	if def, isBundled := bundledSkillByPath(path); isBundled {
		group = def.Group
	} else if path == "SKILLS.md" && string(content) == bundledCodecelotSkill {
		group = "codecelot"
	}
	writeJSON(response, http.StatusOK, map[string]any{
		"id":      path,
		"path":    path,
		"content": string(content),
		"bundled": false,
		"copy":    group != "",
		"written": true,
		"group":   group,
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
			fmt.Errorf("%s is not an agent skill file (CODECELOT.md, RULE.md, TDD.md, TEACHER.md, SKILLS.md, AGENTS.md, CLAUDE.md, .cursor/rules, Copilot instructions, skills/*.md)", path))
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
		groupChoices := map[string]string{}
		for _, file := range current {
			if isBundledGroup(file) && file.Enabled {
				groupChoices[file.Group] = file.ID
			}
		}
		for _, file := range current {
			if !isBundledGroup(file) {
				continue
			}
			if _, known := groupChoices[file.Group]; !known {
				best := -1
				for _, candidate := range current {
					if candidate.Group == file.Group && bundledGroupPriority(candidate) > best {
						best = bundledGroupPriority(candidate)
						groupChoices[file.Group] = candidate.ID
					}
				}
			}
		}
		for _, file := range current {
			if file.Group == "teacher" {
				continue // TEACHER.md follows teacher mode, not load-all
			}
			if isBundledGroup(file) {
				projectToggles[file.ID] = body.Enabled && file.ID == groupChoices[file.Group]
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
		if def, isBundled := bundledSkillByID(body.ID); isBundled {
			targetID = def.ID
			path = def.Path
		}
		if _, _, ok := classifyAgentSkillPath(path); !ok {
			agentSkillsMu.Unlock()
			writeError(response, http.StatusBadRequest, fmt.Errorf("%s is not an agent skill file", path))
			return
		}
		projectToggles[targetID] = body.Enabled
		if body.Enabled {
			// One member of the target's group loads at a time.
			targetGroup := ""
			for _, file := range current {
				if file.ID == targetID {
					targetGroup = file.Group
				}
			}
			if targetGroup != "" {
				for _, file := range current {
					if file.ID != targetID && file.Group == targetGroup {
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
