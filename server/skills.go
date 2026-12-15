package main

// Project skills: SKILLS.md in the project root plus skills/*.md are the
// project's own instructions for agents. Direct API chat appends them to
// the system prompt under "Project skills". The bundled editor skill is
// embedded in the server and served so the screen can write it into a
// project; the same text lives at skills/codecelot/SKILLS.md in the repo
// (a test keeps the two copies identical).

import (
	_ "embed"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

//go:embed skills/codecelot/SKILLS.md
var bundledCodecelotSkill string

// maxSkillBytes caps the total skill text sent to a model, headers
// included, so a huge SKILLS.md cannot crowd out the code context.
const maxSkillBytes = 32 << 10 // 32 KiB

// loadedSkills is the skill text for one chat turn and where it came from.
type loadedSkills struct {
	Files     []string // project-relative paths actually included
	Text      string   // ready to append to the system prompt, "" when none
	Truncated bool     // true when the cap cut skill text
}

// handleBundledSkill serves the editor skill so "Add editor skill" can
// write it into the current project as SKILLS.md.
func (config serverConfig) handleBundledSkill(response http.ResponseWriter, request *http.Request) {
	response.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	_, _ = response.Write([]byte(bundledCodecelotSkill))
}

// skillCandidates lists the skill files of one project in load order:
// SKILLS.md first, then skills/*.md sorted by name. Names only; the
// caller confines and reads each one.
func skillCandidates(projectRoot string) []string {
	candidates := []string{"SKILLS.md"}
	entries, err := os.ReadDir(filepath.Join(projectRoot, "skills"))
	if err == nil {
		names := []string{}
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(strings.ToLower(entry.Name()), ".md") {
				continue
			}
			names = append(names, "skills/"+entry.Name())
		}
		sort.Strings(names)
		candidates = append(candidates, names...)
	}
	return candidates
}

// loadProjectSkills reads the project's skill files, confined to the
// project folder (a symlink pointing out is skipped, never followed),
// capped at maxSkillBytes total. A missing project or missing files mean
// no skills, not an error: chat still works without them.
func (config serverConfig) loadProjectSkills(projectName string) loadedSkills {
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
	text.WriteString("The project carries its own instructions for agents below. Follow them unless they conflict with the safety rules above (workspace boundary, no keys in code, honest rule labels); those always win.\n")
	for _, relativePath := range skillCandidates(projectRoot) {
		if text.Len() >= maxSkillBytes {
			loaded.Truncated = true
			break
		}
		absolutePath, err := resolveProjectPath(projectRoot, relativePath)
		if err != nil {
			continue // missing, or a symlink escaping the project
		}
		content, truncated, err := readSkillFile(absolutePath, maxSkillBytes-text.Len())
		if err != nil || strings.TrimSpace(content) == "" {
			continue
		}
		header := "\n### " + relativePath + "\n\n"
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
		loaded.Files = append(loaded.Files, relativePath)
		if truncated {
			loaded.Truncated = true
			break
		}
	}
	if len(loaded.Files) == 0 {
		return loadedSkills{Files: []string{}}
	}
	if loaded.Truncated {
		note := "\n[project skills trimmed at 32 KiB]\n"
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
