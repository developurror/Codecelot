package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Skills tab backend: discovery of every agent-markdown shape,
// per-file enable/disable, edit with timeline snapshot, and the
// agent proposal tool refusing non-skill paths.

func TestAgentSkillsDiscoveryAndToggles(t *testing.T) {
	handler, workspaceRoot := skillsTestHandler(t)
	project := filepath.Join(workspaceRoot, "demo")
	for path, content := range map[string]string{
		"SKILLS.md":                    "ROOT",
		"AGENTS.md":                    "AGENTS-MARKER",
		"CLAUDE.md":                    "CLAUDE",
		".cursor/rules/style.mdc":      "CURSOR",
		".github/muse-instructions.md": "COPILOT",
		"skills/testing.md":            "TESTING",
		"packages/app/AGENTS.md":       "NESTED",
		"node_modules/pkg/AGENTS.md":   "DEPENDENCY",
		"docs/notes.md":                "NOT-A-SKILL",
	} {
		writeSkillFile(t, filepath.Join(project, filepath.FromSlash(path)), content)
	}

	recorder := doProviderRequest(handler, http.MethodGet, "/api/skills?project=demo", "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("list skills: %d %s", recorder.Code, recorder.Body.String())
	}
	body := recorder.Body.String()
	for _, want := range []string{
		`"path":"SKILLS.md"`, `"path":"AGENTS.md"`, `"path":"CLAUDE.md"`,
		`"path":".cursor/rules/style.mdc"`, `"path":".github/muse-instructions.md"`,
		`"path":"skills/testing.md"`, `"path":"packages/app/AGENTS.md"`,
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("skills list missing %s: %s", want, body)
		}
	}
	for _, unwanted := range []string{"node_modules", "docs/notes.md"} {
		if strings.Contains(body, unwanted) {
			t.Fatalf("skills list should not contain %s: %s", unwanted, body)
		}
	}
	// Root instruction files load before tool rules and project skills.
	if strings.Index(body, "SKILLS.md") > strings.Index(body, "skills/testing.md") {
		t.Fatalf("load order wrong: %s", body)
	}

	// Disable AGENTS.md: list shows it, chat loading skips it.
	recorder = doProviderRequest(handler, http.MethodPost, "/api/skills/toggle",
		`{"project":"demo","path":"AGENTS.md","enabled":false}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("toggle: %d %s", recorder.Code, recorder.Body.String())
	}
	// Reload through the API
	// plus a chat turn to prove loading respects the toggle.
	recorder = doProviderRequest(handler, http.MethodGet, "/api/skills?project=demo", "")
	if !strings.Contains(recorder.Body.String(), `"path":"AGENTS.md","label":"Agents","kind":"agents","enabled":false`) {
		t.Fatalf("toggle not persisted: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","project":"demo","loadSkills":true,"messages":[{"role":"user","content":"hi, build it with rules and tests"}]}`
	providerRequest, _ := chatWithSkills(t, handler, chat)
	if strings.Contains(providerRequest, "AGENTS-MARKER") {
		t.Fatal("disabled skill still loaded into chat")
	}
	for _, want := range []string{"CURSOR", "COPILOT", "TESTING"} {
		if !strings.Contains(providerRequest, want) {
			t.Fatalf("enabled skill %s not loaded", want)
		}
	}
}

func TestAgentSkillEditAddAndRefusals(t *testing.T) {
	handler, workspaceRoot := skillsTestHandler(t)
	project := filepath.Join(workspaceRoot, "demo")
	writeSkillFile(t, filepath.Join(project, "SKILLS.md"), "old text\n")

	// Edit snapshots the old version into the timeline.
	recorder := doProviderRequest(handler, http.MethodPut, "/api/skills/file",
		`{"project":"demo","path":"SKILLS.md","content":"new text\n"}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("edit skill: %d %s", recorder.Code, recorder.Body.String())
	}
	data, err := os.ReadFile(filepath.Join(project, "SKILLS.md"))
	if err != nil || string(data) != "new text\n" {
		t.Fatalf("skill not written: %q %v", data, err)
	}
	recorder = doProviderRequest(handler, http.MethodGet,
		"/api/history?project=demo&path=SKILLS.md", "")
	if !strings.Contains(recorder.Body.String(), "before skill edit") {
		t.Fatalf("timeline snapshot missing: %s", recorder.Body.String())
	}

	// Add creates folders; createOnly refuses to overwrite.
	recorder = doProviderRequest(handler, http.MethodPut, "/api/skills/file",
		`{"project":"demo","path":"skills/fresh.md","content":"# fresh\n","createOnly":true}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("add skill: %d %s", recorder.Code, recorder.Body.String())
	}
	recorder = doProviderRequest(handler, http.MethodPut, "/api/skills/file",
		`{"project":"demo","path":"skills/fresh.md","content":"again","createOnly":true}`)
	if recorder.Code != http.StatusConflict {
		t.Fatalf("createOnly should conflict, got %d", recorder.Code)
	}

	// Non-skill paths and escapes are refused.
	for _, body := range []string{
		`{"project":"demo","path":"src/main.js","content":"x"}`,
		`{"project":"demo","path":"../SKILLS.md","content":"x"}`,
		`{"project":"demo","path":"docs/notes.md","content":"x"}`,
	} {
		recorder = doProviderRequest(handler, http.MethodPut, "/api/skills/file", body)
		if recorder.Code == http.StatusOK {
			t.Fatalf("refused path accepted: %s", body)
		}
	}
}

func TestProposeSkillChangeTool(t *testing.T) {
	resetAgentToolState()
	config, _ := readToolFixture(t)
	project := filepath.Join(config.workspaceRoot, "demo")
	writeSkillFile(t, filepath.Join(project, "SKILLS.md"), "old\n")

	result, err := config.executeAgentTool(context.Background(), "demo",
		"propose_skill_change", map[string]any{
			"path": "SKILLS.md", "content": "improved\n",
			"title": "Improve skills", "description": "clearer",
		})
	if err != nil {
		t.Fatalf("propose_skill_change: %v", err)
	}
	if result.Proposal == nil || !strings.Contains(result.Diff, "improved") {
		t.Fatalf("proposal missing diff: %+v", result)
	}
	// Nothing written until the user accepts.
	data, _ := os.ReadFile(filepath.Join(project, "SKILLS.md"))
	if string(data) != "old\n" {
		t.Fatalf("proposal wrote the file: %q", data)
	}

	_, err = config.executeAgentTool(context.Background(), "demo",
		"propose_skill_change", map[string]any{
			"path": "main.js", "content": "nope",
		})
	if err == nil || !strings.Contains(err.Error(), "not an agent skill file") {
		t.Fatalf("non-skill proposal should be refused, got %v", err)
	}

	result, err = config.executeAgentTool(context.Background(), "demo",
		"list_skills", map[string]any{})
	if err != nil {
		t.Fatalf("list_skills: %v", err)
	}
	if !strings.Contains(result.Summary, "5 agent skills, 4 enabled") {
		t.Fatalf("list_skills summary: %s", result.Summary)
	}
}

// skillListFromBody decodes a skills reply for state assertions.
func skillListFromBody(t *testing.T, body string) []agentSkillFile {
	t.Helper()
	var reply struct {
		Skills []agentSkillFile `json:"skills"`
	}
	if err := json.Unmarshal([]byte(body), &reply); err != nil {
		t.Fatalf("decode skills reply: %v (%s)", err, body)
	}
	return reply.Skills
}

func skillByID(t *testing.T, skills []agentSkillFile, id string) agentSkillFile {
	t.Helper()
	for _, skill := range skills {
		if skill.ID == id {
			return skill
		}
	}
	t.Fatalf("skill %q not listed in %+v", id, skills)
	return agentSkillFile{}
}

// The bundled editor skill is listed as virtual CODECELOT.md and
// loaded by default; Load all flips every switch; writing a copy
// lists it beside the bundled entry and only one version loads.
func TestBundledSkillCopyAndLoadAll(t *testing.T) {
	handler, workspaceRoot := skillsTestHandler(t)
	project := filepath.Join(workspaceRoot, "demo")
	writeSkillFile(t, filepath.Join(project, "AGENTS.md"), "AGENTS-MARKER")

	// Listed first, enabled, bundled, not written.
	recorder := doProviderRequest(handler, http.MethodGet, "/api/skills?project=demo", "")
	skills := skillListFromBody(t, recorder.Body.String())
	if recorder.Code != http.StatusOK || len(skills) != 5 {
		t.Fatalf("skills list: %d %s", recorder.Code, recorder.Body.String())
	}
	bundled := skillByID(t, skills, bundledSkillID)
	if bundled.Path != "CODECELOT.md" || !bundled.Enabled || !bundled.Bundled ||
		bundled.Copy || bundled.Written {
		t.Fatalf("bundled skill wrong: %+v", bundled)
	}

	// Viewable by id, and loaded into direct chat by default.
	recorder = doProviderRequest(handler, http.MethodGet,
		"/api/skills/file?project=demo&path=CODECELOT.md&id="+bundledSkillID, "")
	if recorder.Code != http.StatusOK ||
		!strings.Contains(recorder.Body.String(), "Working in Codecelot") ||
		!strings.Contains(recorder.Body.String(), `"bundled":true`) {
		t.Fatalf("bundled skill not viewable: %d %s", recorder.Code, recorder.Body.String())
	}
	chat := `{"providerId":"fake","project":"demo","loadSkills":true,"messages":[{"role":"user","content":"hi, build it with rules and tests"}]}`
	providerRequest, responseBody := chatWithSkills(t, handler, chat)
	if !strings.Contains(providerRequest, "Working in Codecelot") ||
		!strings.Contains(responseBody, `"skillFiles":["CODECELOT.md (bundled)","RULE.md (bundled)","TDD.md (bundled)","AGENTS.md"]`) {
		t.Fatalf("bundled skill not loaded by default: %s / %s", providerRequest, responseBody)
	}

	// Load all off flips every individual switch; one switch back on
	// loads just that skill.
	recorder = doProviderRequest(handler, http.MethodPost, "/api/skills/toggle",
		`{"project":"demo","all":true,"enabled":false}`)
	skills = skillListFromBody(t, recorder.Body.String())
	for _, skill := range skills {
		if skill.Enabled {
			t.Fatalf("load all off left %s enabled", skill.ID)
		}
	}
	providerRequest, responseBody = chatWithSkills(t, handler, chat)
	if strings.Contains(providerRequest, "Working in Codecelot") ||
		strings.Contains(providerRequest, "AGENTS-MARKER") ||
		!strings.Contains(responseBody, `"skillFiles":[]`) {
		t.Fatalf("load all off still loaded skills: %s / %s", providerRequest, responseBody)
	}
	recorder = doProviderRequest(handler, http.MethodPost, "/api/skills/toggle",
		`{"project":"demo","path":"AGENTS.md","id":"AGENTS.md","enabled":true}`)
	skills = skillListFromBody(t, recorder.Body.String())
	if skillByID(t, skills, bundledSkillID).Enabled ||
		!skillByID(t, skills, "AGENTS.md").Enabled {
		t.Fatalf("individual toggle wrong: %+v", skills)
	}

	// Load all on flips them back on — except TEACHER.md, which
	// follows teacher mode and stays off.
	recorder = doProviderRequest(handler, http.MethodPost, "/api/skills/toggle",
		`{"project":"demo","all":true,"enabled":true}`)
	skills = skillListFromBody(t, recorder.Body.String())
	for _, skill := range skills {
		if skill.Group == "teacher" {
			if skill.Enabled {
				t.Fatalf("load all on enabled %s; teacher follows teacher mode", skill.ID)
			}
			continue
		}
		if !skill.Enabled {
			t.Fatalf("load all on left %s disabled", skill.ID)
		}
	}

	// Writing a copy lists it beside the bundled entry. Switching the
	// copy on switches the bundled entry off, and chat loads the copy
	// instead of the bundled text.
	recorder = doProviderRequest(handler, http.MethodPut, "/api/skills/file",
		`{"project":"demo","path":"CODECELOT.md","content":"# my copy\nCOPY-MARKER\n","createOnly":true}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("write copy: %d %s", recorder.Code, recorder.Body.String())
	}
	skills = skillListFromBody(t, recorder.Body.String())
	copySkill := skillByID(t, skills, "CODECELOT.md")
	if !copySkill.Copy || copySkill.Bundled || !copySkill.Written {
		t.Fatalf("copy flags wrong: %+v", copySkill)
	}
	if skillByID(t, skills, bundledSkillID).Enabled && copySkill.Enabled {
		t.Fatalf("bundled and copy both enabled: %+v", skills)
	}
	recorder = doProviderRequest(handler, http.MethodPost, "/api/skills/toggle",
		`{"project":"demo","path":"CODECELOT.md","id":"CODECELOT.md","enabled":true}`)
	skills = skillListFromBody(t, recorder.Body.String())
	if skillByID(t, skills, bundledSkillID).Enabled ||
		!skillByID(t, skills, "CODECELOT.md").Enabled {
		t.Fatalf("copy should replace bundled: %+v", skills)
	}
	// The bundled text is still viewable by id beside the copy.
	recorder = doProviderRequest(handler, http.MethodGet,
		"/api/skills/file?project=demo&path=CODECELOT.md&id="+bundledSkillID, "")
	if !strings.Contains(recorder.Body.String(), "Working in Codecelot") {
		t.Fatalf("bundled view beside copy: %s", recorder.Body.String())
	}
	recorder = doProviderRequest(handler, http.MethodGet,
		"/api/skills/file?project=demo&path=CODECELOT.md&id=CODECELOT.md", "")
	if !strings.Contains(recorder.Body.String(), "COPY-MARKER") ||
		!strings.Contains(recorder.Body.String(), `"copy":true`) {
		t.Fatalf("copy view: %s", recorder.Body.String())
	}
	providerRequest, responseBody = chatWithSkills(t, handler, chat)
	if !strings.Contains(providerRequest, "COPY-MARKER") ||
		strings.Contains(providerRequest, "Working in Codecelot") ||
		!strings.Contains(responseBody, `"skillFiles":["RULE.md (bundled)","TDD.md (bundled)","CODECELOT.md","AGENTS.md"]`) {
		t.Fatalf("copy should load instead of bundled: %s / %s", providerRequest, responseBody)
	}

	// Switching the bundled entry back on switches the copy off.
	recorder = doProviderRequest(handler, http.MethodPost, "/api/skills/toggle",
		`{"project":"demo","path":"CODECELOT.md","id":"`+bundledSkillID+`","enabled":true}`)
	skills = skillListFromBody(t, recorder.Body.String())
	if !skillByID(t, skills, bundledSkillID).Enabled ||
		skillByID(t, skills, "CODECELOT.md").Enabled {
		t.Fatalf("bundled should replace copy: %+v", skills)
	}

	// Load all on keeps the version in use (bundled), never both.
	recorder = doProviderRequest(handler, http.MethodPost, "/api/skills/toggle",
		`{"project":"demo","all":true,"enabled":true}`)
	skills = skillListFromBody(t, recorder.Body.String())
	if !skillByID(t, skills, bundledSkillID).Enabled ||
		skillByID(t, skills, "CODECELOT.md").Enabled ||
		!skillByID(t, skills, "AGENTS.md").Enabled {
		t.Fatalf("load all should keep bundled, not both: %+v", skills)
	}

	// Load all off, then on with no version in use: the copy wins.
	_ = doProviderRequest(handler, http.MethodPost, "/api/skills/toggle",
		`{"project":"demo","all":true,"enabled":false}`)
	recorder = doProviderRequest(handler, http.MethodPost, "/api/skills/toggle",
		`{"project":"demo","all":true,"enabled":true}`)
	skills = skillListFromBody(t, recorder.Body.String())
	if skillByID(t, skills, bundledSkillID).Enabled ||
		!skillByID(t, skills, "CODECELOT.md").Enabled {
		t.Fatalf("load all should pick the copy: %+v", skills)
	}

	// A custom root SKILLS.md is independent: it loads beside the
	// copy, and the bundled text stays out.
	writeSkillFile(t, filepath.Join(project, "SKILLS.md"), "CUSTOM-ROOT-SKILL")
	recorder = doProviderRequest(handler, http.MethodGet, "/api/skills?project=demo", "")
	skills = skillListFromBody(t, recorder.Body.String())
	custom := skillByID(t, skills, "SKILLS.md")
	if custom.Bundled || custom.Copy || !custom.Enabled {
		t.Fatalf("custom SKILLS.md wrong: %+v", custom)
	}
	providerRequest, _ = chatWithSkills(t, handler, chat)
	if !strings.Contains(providerRequest, "CUSTOM-ROOT-SKILL") ||
		!strings.Contains(providerRequest, "COPY-MARKER") ||
		strings.Contains(providerRequest, "Working in Codecelot") {
		t.Fatalf("custom skill should load beside copy only: %s", providerRequest)
	}
}

// A legacy root SKILLS.md holding exactly the bundled text is a copy:
// listed beside the bundled entry, one of the two loads, and its old
// switch state carries over.
func TestLegacyExactSkillsCopyDoesNotDoubleLoad(t *testing.T) {
	handler, workspaceRoot := skillsTestHandler(t)
	project := filepath.Join(workspaceRoot, "demo")
	writeSkillFile(t, filepath.Join(project, "SKILLS.md"), bundledCodecelotSkill)

	recorder := doProviderRequest(handler, http.MethodGet, "/api/skills?project=demo", "")
	skills := skillListFromBody(t, recorder.Body.String())
	legacy := skillByID(t, skills, "SKILLS.md")
	if !legacy.Copy || !legacy.Enabled {
		t.Fatalf("legacy copy wrong: %+v", legacy)
	}
	if skillByID(t, skills, bundledSkillID).Enabled {
		t.Fatalf("bundled and legacy copy both enabled: %+v", skills)
	}
	chat := `{"providerId":"fake","project":"demo","loadSkills":true,"messages":[{"role":"user","content":"hi, build it with rules and tests"}]}`
	providerRequest, responseBody := chatWithSkills(t, handler, chat)
	if strings.Count(providerRequest, "Working in Codecelot") != 1 ||
		!strings.Contains(responseBody, `"skillFiles":["RULE.md (bundled)","TDD.md (bundled)","SKILLS.md"]`) {
		t.Fatalf("legacy copy should load once: %s / %s", providerRequest, responseBody)
	}
}
