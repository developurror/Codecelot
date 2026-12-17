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
	chat := `{"providerId":"fake","project":"demo","loadSkills":true,"messages":[{"role":"user","content":"hi"}]}`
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
	if !strings.Contains(result.Summary, "1 agent skill files, 1 enabled") {
		t.Fatalf("list_skills summary: %s", result.Summary)
	}
}

// The bundled editor skill is listed and loaded by default before
// SKILLS.md exists, its switch persists while unwritten, and writing
// the file replaces the entry instead of duplicating it.
func TestBundledSkillListedLoadedAndWrittenWithoutDuplicate(t *testing.T) {
	handler, workspaceRoot := skillsTestHandler(t)
	project := filepath.Join(workspaceRoot, "demo")
	if err := os.MkdirAll(project, 0o755); err != nil {
		t.Fatal(err)
	}

	// Listed first, enabled, bundled, not written.
	recorder := doProviderRequest(handler, http.MethodGet, "/api/skills?project=demo", "")
	body := recorder.Body.String()
	if recorder.Code != http.StatusOK ||
		!strings.Contains(body, `"path":"SKILLS.md","label":"Codecelot editor skill","kind":"skills","enabled":true`) ||
		!strings.Contains(body, `"bundled":true,"written":false`) {
		t.Fatalf("bundled skill not listed by default: %d %s", recorder.Code, body)
	}
	if strings.Count(body, `"path":"SKILLS.md"`) != 1 {
		t.Fatalf("bundled skill listed more than once: %s", body)
	}

	// Viewable before it is written.
	recorder = doProviderRequest(handler, http.MethodGet,
		"/api/skills/file?project=demo&path=SKILLS.md", "")
	if recorder.Code != http.StatusOK ||
		!strings.Contains(recorder.Body.String(), "Working in Codecelot") ||
		!strings.Contains(recorder.Body.String(), `"bundled":true`) ||
		!strings.Contains(recorder.Body.String(), `"written":false`) {
		t.Fatalf("bundled skill not viewable unwritten: %d %s", recorder.Code, recorder.Body.String())
	}

	// Loaded into direct chat by default, labelled as bundled.
	chat := `{"providerId":"fake","project":"demo","loadSkills":true,"messages":[{"role":"user","content":"hi"}]}`
	providerRequest, responseBody := chatWithSkills(t, handler, chat)
	if !strings.Contains(providerRequest, "Working in Codecelot") ||
		!strings.Contains(responseBody, `"skillFiles":["SKILLS.md (bundled)"]`) {
		t.Fatalf("bundled skill not loaded by default: %s / %s", providerRequest, responseBody)
	}

	// Switching it off persists while unwritten and stops loading.
	recorder = doProviderRequest(handler, http.MethodPost, "/api/skills/toggle",
		`{"project":"demo","path":"SKILLS.md","enabled":false}`)
	if recorder.Code != http.StatusOK ||
		!strings.Contains(recorder.Body.String(), `"enabled":false`) ||
		!strings.Contains(recorder.Body.String(), `"bundled":true,"written":false`) {
		t.Fatalf("bundled toggle off: %d %s", recorder.Code, recorder.Body.String())
	}
	recorder = doProviderRequest(handler, http.MethodGet, "/api/skills?project=demo", "")
	if !strings.Contains(recorder.Body.String(), `"path":"SKILLS.md"`) ||
		!strings.Contains(recorder.Body.String(), `"enabled":false`) {
		t.Fatalf("bundled toggle not persisted: %s", recorder.Body.String())
	}
	providerRequest, responseBody = chatWithSkills(t, handler, chat)
	if strings.Contains(providerRequest, "Working in Codecelot") ||
		!strings.Contains(responseBody, `"skillFiles":[]`) {
		t.Fatalf("disabled bundled skill still loaded: %s / %s", providerRequest, responseBody)
	}

	// Writing it (as the Add button does) keeps exactly one entry,
	// now written and still marked bundled.
	quoted, _ := json.Marshal(bundledCodecelotSkill)
	writeBody := `{"project":"demo","path":"SKILLS.md","content":` + string(quoted) + `}`
	recorder = doProviderRequest(handler, http.MethodPut, "/api/skills/file", writeBody)
	body = recorder.Body.String()
	// The reply also carries a top-level path, so count list entries
	// by their label.
	if recorder.Code != http.StatusOK || strings.Count(body, `"label":"Codecelot editor skill"`) != 1 ||
		!strings.Contains(body, `"bundled":true,"written":true`) {
		t.Fatalf("written bundled skill duplicated or unmarked: %d %s", recorder.Code, body)
	}
	data, err := os.ReadFile(filepath.Join(project, "SKILLS.md"))
	if err != nil || string(data) != bundledCodecelotSkill {
		t.Fatalf("SKILLS.md not written: %v", err)
	}
	// The off switch survived the write; switching back on loads the
	// written file under its plain path.
	if !strings.Contains(body, `"enabled":false`) {
		t.Fatalf("toggle lost on write: %s", body)
	}
	recorder = doProviderRequest(handler, http.MethodPost, "/api/skills/toggle",
		`{"project":"demo","path":"SKILLS.md","enabled":true}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("toggle back on: %d %s", recorder.Code, recorder.Body.String())
	}
	providerRequest, responseBody = chatWithSkills(t, handler, chat)
	if !strings.Contains(providerRequest, "Working in Codecelot") ||
		!strings.Contains(responseBody, `"skillFiles":["SKILLS.md"]`) {
		t.Fatalf("written bundled skill not loaded: %s / %s", providerRequest, responseBody)
	}

	// A custom root SKILLS.md takes the slot: one entry, not bundled,
	// and the bundled text is not loaded alongside it.
	writeSkillFile(t, filepath.Join(project, "SKILLS.md"), "CUSTOM-ROOT-SKILL")
	recorder = doProviderRequest(handler, http.MethodGet, "/api/skills?project=demo", "")
	body = recorder.Body.String()
	if strings.Count(body, `"path":"SKILLS.md"`) != 1 ||
		!strings.Contains(body, `"bundled":false,"written":true`) {
		t.Fatalf("custom SKILLS.md should take the slot alone: %s", body)
	}
	providerRequest, _ = chatWithSkills(t, handler, chat)
	if !strings.Contains(providerRequest, "CUSTOM-ROOT-SKILL") ||
		strings.Contains(providerRequest, "Working in Codecelot") {
		t.Fatalf("custom skill should load without bundled text: %s", providerRequest)
	}
}
