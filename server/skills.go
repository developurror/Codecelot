package main

// Project skills: every enabled agent skill (the bundled Codecelot
// editor skill as virtual CODECELOT.md or its written copy, plus
// SKILLS.md, AGENTS.md, CLAUDE.md, Cursor rules, Copilot
// instructions, skills/*.md; see agent_skills.go) is instructions for
// agents. Direct API chat appends them to the system prompt under
// "Project skills"; the bundled entry contributes its embedded text
// directly, no project file needed. The same bundled text lives at
// skills/codecelot/SKILLS.md in the repo (a test keeps the two copies
// identical).

import (
	_ "embed"
	"io"
	"net/http"
	"os"
	"strings"
)

//go:embed skills/codecelot/SKILLS.md
var bundledCodecelotSkill string

//go:embed skills/rule/RULE.md
var bundledRuleSkill string

//go:embed skills/tdd/TDD.md
var bundledTDDSkill string

//go:embed skills/teacher/TEACHER.md
var bundledTeacherSkill string

// maxSkillBytes caps the total skill text sent to a model, headers
// included, so a huge SKILLS.md cannot crowd out the code context.
const maxSkillBytes = 36 << 10 // 36 KiB: bundled skills plus room for project skills

// loadedSkills is the skill text for one chat turn and where it came from.
type loadedSkills struct {
	Files     []string // project-relative paths actually included
	Text      string   // ready to append to the system prompt, "" when none
	Truncated bool     // true when the cap cut skill text
}

// handleBundledSkill serves the editor skill so the screen can write
// a customized copy into the current project, and so harness chat can
// carry its text while the bundled entry is enabled.
func (config serverConfig) handleBundledSkill(response http.ResponseWriter, request *http.Request) {
	response.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	_, _ = response.Write([]byte(bundledCodecelotSkill))
}

// skillCandidates lists the enabled skills of one project in load
// order. Discovery, the bundled entry, and toggles live in
// agent_skills.go.
func (config serverConfig) skillCandidates(project, projectRoot string) []agentSkillFile {
	return config.enabledSkills(project, projectRoot)
}

// loadProjectSkills reads the project's enabled skills, confined to
// the project folder (a symlink pointing out is skipped, never
// followed), capped at maxSkillBytes total. The bundled
// editor skill contributes its embedded text. A missing project means
// no skills, not an error: chat still works without them.
func (config serverConfig) loadProjectSkills(projectName string) loadedSkills {
	return config.loadProjectSkillsFor(projectName, "rule tdd build")
}

// loadProjectSkillsFor loads enabled skills relevant to the turn.
func (config serverConfig) loadProjectSkillsFor(projectName, hint string) loadedSkills {
	return config.loadProjectSkillsMode(projectName, hint, true)
}

// loadProjectSkillsMode loads enabled skills relevant to the turn.
// Bundled RULE.md (12 KiB) only rides rule/proof/performance turns
// and TDD.md only test/new-build turns; CODECELOT.md and RULE.md
// send core sections plus the situational ones the request touches
// (see tokendiet.go). Resending all three whole every round was a
// large slice of the 131k-token todo turn. Project skills always
// load in full.
func (config serverConfig) loadProjectSkillsMode(projectName, hint string, toolsEnabled bool) loadedSkills {
	loaded := loadedSkills{Files: []string{}}
	projectRoot, err := resolveProjectRoot(config.workspaceRoot, projectName)
	if err != nil {
		return loaded
	}
	if info, err := os.Stat(projectRoot); err != nil || !info.IsDir() {
		return loaded
	}
	var text strings.Builder
	text.WriteString("## Project skills\n\n")
	text.WriteString("Follow these unless they conflict with the safety rules above; those always win.\n")
	lowerHint := strings.ToLower(hint)
	// TEACHER.md is off by default and its switch mirrors teacher
	// mode: it loads when (and only when) teacher mode is on, even
	// if the stored switch has not caught up yet. Exactly one
	// teacher version rides: the enabled copy, else the bundled one.
	candidates := config.skillCandidates(projectName, projectRoot)
	if teacherRelevant(hint) {
		teacherLoaded := false
		for _, skill := range candidates {
			if skill.Group == "teacher" {
				teacherLoaded = true
			}
		}
		if !teacherLoaded {
			for _, skill := range config.agentSkillsFor(projectName, projectRoot) {
				if skill.Group == "teacher" && skill.Bundled {
					candidates = append(candidates, skill)
				}
			}
		}
	}
	for _, skill := range candidates {
		if skill.Bundled && skill.Group == "rule" &&
			!strings.Contains(lowerHint, "rule") && !strings.Contains(lowerHint, "proof") &&
			!strings.Contains(lowerHint, "law") && !strings.Contains(lowerHint, "performance") &&
			!strings.Contains(lowerHint, "slow") {
			continue
		}
		if skill.Bundled && skill.Group == "tdd" && !tddRelevant(hint) {
			continue
		}
		// Teacher mode is opt-in per turn (the Chat toggle sends
		// teacherMode, which the chat handler folds into the hint).
		// Off, TEACHER.md never rides and costs no tokens.
		if skill.Group == "teacher" && !teacherRelevant(hint) {
			continue
		}
		if text.Len() >= maxSkillBytes {
			loaded.Truncated = true
			break
		}
		relativePath := skill.Path
		displayName := relativePath
		header := "\n### " + relativePath + "\n\n"
		var content string
		var truncated bool
		if skill.Bundled {
			def, _ := bundledSkillByID(skill.ID)
			content = def.Content
			displayName = def.Path + " (bundled)"
			header = "\n### " + def.Path + " (bundled " + def.Label + ")\n\n"
		} else {
			absolutePath, err := resolveProjectPath(projectRoot, relativePath)
			if err != nil {
				continue // missing, or a symlink escaping the project
			}
			read, readTruncated, err := readSkillFile(absolutePath, maxSkillBytes-text.Len())
			if err != nil {
				continue
			}
			content, truncated = read, readTruncated
		}
		if skill.Group != "" {
			content = relevantSkillTextBundled(skill.Group, content, hint, toolsEnabled, skill.Bundled)
		}
		if strings.TrimSpace(content) == "" {
			continue
		}
		if text.Len()+len(header) >= maxSkillBytes {
			loaded.Truncated = true
			break
		}
		text.WriteString(header)
		room := maxSkillBytes - text.Len() - 1 // keep room for the final newline
		if len(content) > room {
			content = strings.ToValidUTF8(content[:room], "")
			truncated = true
		}
		text.WriteString(content)
		if !strings.HasSuffix(content, "\n") {
			text.WriteString("\n")
		}
		loaded.Files = append(loaded.Files, displayName)
		if truncated {
			loaded.Truncated = true
			break
		}
	}
	if len(loaded.Files) == 0 {
		return loadedSkills{Files: []string{}}
	}
	if loaded.Truncated {
		note := "\n[project skills trimmed at the skill cap]\n"
		if text.Len()+len(note) <= maxSkillBytes {
			text.WriteString(note)
		}
	}
	loaded.Text = text.String()
	return loaded
}

// readSkillFile reads at most limit bytes of one skill file and reports
// whether the file had more. Directories are refused.
func readSkillFile(absolutePath string, limit int) (string, bool, error) {
	file, err := os.Open(absolutePath)
	if err != nil {
		return "", false, err
	}
	defer file.Close()
	if info, err := file.Stat(); err != nil || info.IsDir() {
		if err == nil {
			err = os.ErrInvalid
		}
		return "", false, err
	}
	data, err := io.ReadAll(io.LimitReader(file, int64(limit)+1))
	if err != nil {
		return "", false, err
	}
	if len(data) > limit {
		return string(data[:limit]), true, nil
	}
	return string(data), false, nil
}
