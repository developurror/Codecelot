package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Project skills join the direct-API system prompt; the toggle, the cap,
// and the project confinement are the parts that must not regress.

func skillsTestHandler(t *testing.T) (http.Handler, string) {
	t.Helper()
	workspaceRoot := t.TempDir()
	config := serverConfig{
		workspaceRoot: workspaceRoot, webRoot: workspaceRoot,
		address: ":0", configDir: t.TempDir(),
	}
	return newHandler(config), workspaceRoot
}

func writeSkillFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

// chatWithSkills runs one chat turn against a fake provider and returns
// what the provider received plus the chat response body.
func chatWithSkills(t *testing.T, handler http.Handler, chatBody string) (string, string) {
	t.Helper()
	var providerRequest string
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		providerRequest = string(body)
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"plain answer"}}]}`))
	}))
	defer fake.Close()
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"m","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save fake provider: %s", recorder.Body.String())
	}
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chatBody)
	if recorder.Code != http.StatusOK {
		t.Fatalf("chat: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	return providerRequest, recorder.Body.String()
}

func TestChatLoadsProjectSkillsIntoSystemPrompt(t *testing.T) {
	handler, workspaceRoot := skillsTestHandler(t)
	project := filepath.Join(workspaceRoot, "demo")
	writeSkillFile(t, filepath.Join(project, "SKILLS.md"), "ROOT-SKILL-MARKER: always name blocks plainly.")
	writeSkillFile(t, filepath.Join(project, "skills", "b-second.md"), "B-SKILL-MARKER")
	writeSkillFile(t, filepath.Join(project, "skills", "a-first.md"), "A-SKILL-MARKER")
	writeSkillFile(t, filepath.Join(project, "skills", "notes.txt"), "NOT-A-SKILL-MARKER")

	chat := `{"providerId":"fake","project":"demo","loadSkills":true,"messages":[{"role":"user","content":"hi, build it with rules and tests"}]}`
	providerRequest, responseBody := chatWithSkills(t, handler, chat)
	for _, want := range []string{"## Project skills", "ROOT-SKILL-MARKER", "A-SKILL-MARKER", "B-SKILL-MARKER"} {
		if !strings.Contains(providerRequest, want) {
			t.Fatalf("system prompt missing %q: %s", want, providerRequest)
		}
	}
	if strings.Contains(providerRequest, "NOT-A-SKILL-MARKER") {
		t.Fatal("non-markdown file loaded as a skill")
	}
	rootAt := strings.Index(providerRequest, "ROOT-SKILL-MARKER")
	aAt := strings.Index(providerRequest, "A-SKILL-MARKER")
	bAt := strings.Index(providerRequest, "B-SKILL-MARKER")
	if !(rootAt < aAt && aAt < bAt) {
		t.Fatalf("skills out of order: root %d, a %d, b %d", rootAt, aAt, bAt)
	}
	for _, want := range []string{`"skillFiles":["CODECELOT.md (bundled)","RULE.md (bundled)","TDD.md (bundled)","SKILLS.md","skills/a-first.md","skills/b-second.md"]`, `"skillsTruncated":false`} {
		if !strings.Contains(responseBody, want) {
			t.Fatalf("chat response missing %s: %s", want, responseBody)
		}
	}
}

func TestChatSkillsToggleOffExcludesSkills(t *testing.T) {
	handler, workspaceRoot := skillsTestHandler(t)
	writeSkillFile(t, filepath.Join(workspaceRoot, "demo", "SKILLS.md"), "ROOT-SKILL-MARKER")

	chat := `{"providerId":"fake","project":"demo","loadSkills":false,"messages":[{"role":"user","content":"hi, build it with rules and tests"}]}`
	providerRequest, responseBody := chatWithSkills(t, handler, chat)
	if strings.Contains(providerRequest, "ROOT-SKILL-MARKER") || strings.Contains(providerRequest, "## Project skills") {
		t.Fatalf("toggle off still sent skills: %s", providerRequest)
	}
	if !strings.Contains(responseBody, `"skillFiles":[]`) {
		t.Fatalf("toggle off should report no skill files: %s", responseBody)
	}
}

func TestProjectSkillsCapAndConfinement(t *testing.T) {
	workspaceRoot := t.TempDir()
	config := serverConfig{workspaceRoot: workspaceRoot, configDir: t.TempDir()}

	// Cap: one huge SKILLS.md is trimmed to the total budget.
	writeSkillFile(t, filepath.Join(workspaceRoot, "big", "SKILLS.md"), strings.Repeat("x", 64<<10))
	loaded := config.loadProjectSkills("big")
	if len(loaded.Text) > maxSkillBytes {
		t.Fatalf("skill text %d bytes, cap is %d", len(loaded.Text), maxSkillBytes)
	}
	if !loaded.Truncated || len(loaded.Files) != 4 {
		t.Fatalf("bundled plus huge skill should load trimmed: %+v", loaded.Files)
	}

	// Confinement: a skill symlink pointing outside the project is skipped.
	outside := filepath.Join(t.TempDir(), "secret.md")
	writeSkillFile(t, outside, "OUTSIDE-SECRET-MARKER")
	project := filepath.Join(workspaceRoot, "demo")
	writeSkillFile(t, filepath.Join(project, "SKILLS.md"), "ROOT-SKILL-MARKER")
	if err := os.MkdirAll(filepath.Join(project, "skills"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(project, "skills", "evil.md")); err != nil {
		t.Fatal(err)
	}
	loaded = config.loadProjectSkills("demo")
	if strings.Contains(loaded.Text, "OUTSIDE-SECRET-MARKER") {
		t.Fatal("symlinked skill escaped the project")
	}
	if len(loaded.Files) != 4 || loaded.Files[0] != "CODECELOT.md (bundled)" || loaded.Files[1] != "RULE.md (bundled)" || loaded.Files[2] != "TDD.md (bundled)" || loaded.Files[3] != "SKILLS.md" {
		t.Fatalf("only bundled plus root skill should load: %+v", loaded.Files)
	}

	// A project name that escapes the workspace loads nothing.
	if loaded := config.loadProjectSkills("../demo"); loaded.Text != "" || len(loaded.Files) != 0 {
		t.Fatalf("escaping project name loaded skills: %+v", loaded.Files)
	}
	// A missing project loads nothing, without error.
	if loaded := config.loadProjectSkills("nope"); loaded.Text != "" {
		t.Fatal("missing project loaded skills")
	}
}

func TestBundledEditorSkillServedAndInSync(t *testing.T) {
	handler, _ := skillsTestHandler(t)
	recorder := doProviderRequest(handler, http.MethodGet, "/api/skills/codecelot", "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("bundled skill: status %d", recorder.Code)
	}
	text := recorder.Body.String()
	for _, want := range []string{
		"Working in Codecelot", `{"proposals":[`, "assertEqual(actual, expected)",
		"Never use `expect().toBe`", "Generated cases are never a proof",
		".codecelot/project.json", "checkpoint", "inside its container",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("bundled skill missing %q", want)
		}
	}
	// The repo copy and the embedded copy must stay identical.
	repoCopy, err := os.ReadFile(filepath.Join("..", "skills", "codecelot", "SKILLS.md"))
	if err == nil && string(repoCopy) != bundledCodecelotSkill {
		t.Fatal("skills/codecelot/SKILLS.md and server/skills/codecelot/SKILLS.md differ; keep them identical")
	}
}

// The bundled TEACHER.md skill is listed beside the other bundled
// skills, viewable, in sync, off by default, and gated: it loads
// only while teacher mode is on, never on an ordinary build turn
// or a learn-worded one.
func TestBundledTeacherSkillListedGatedAndInSync(t *testing.T) {
	handler, workspaceRoot := skillsTestHandler(t)
	project := filepath.Join(workspaceRoot, "demo")
	writeSkillFile(t, filepath.Join(project, "main.js"), "function main() {}")
	recorder := doProviderRequest(handler, http.MethodGet, "/api/skills?project=demo", "")
	skills := skillListFromBody(t, recorder.Body.String())
	teacher := skillByID(t, skills, bundledTeacherID)
	if teacher.Path != "TEACHER.md" || teacher.Enabled || !teacher.Bundled || teacher.Written || teacher.Group != "teacher" {
		t.Fatalf("bundled teacher skill wrong: %+v", teacher)
	}
	recorder = doProviderRequest(handler, http.MethodGet,
		"/api/skills/file?project=demo&path=TEACHER.md&id="+bundledTeacherID, "")
	if !strings.Contains(recorder.Body.String(), "Teacher mode: build it together") {
		t.Fatalf("bundled teacher skill not viewable: %s", recorder.Body.String())
	}
	// Harness hint gating: no teacher marker, no text.
	recorder = doProviderRequest(handler, http.MethodGet,
		"/api/skills/file?project=demo&path=TEACHER.md&id="+bundledTeacherID+"&hint=fix+the+bug", "")
	if strings.Contains(recorder.Body.String(), "Teacher mode: build it together") {
		t.Fatalf("teacher skill rode a non-teacher harness turn: %s", recorder.Body.String())
	}
	for _, want := range []string{
		"Let the user try first", "Hint ladder", "Simple to complex",
		"Docs, summarised honestly", "Never invent an API",
		"Practice, built into the project", "Your turn:",
		"just do it", "Reliability still wins",
	} {
		if !strings.Contains(bundledTeacherSkill, want) {
			t.Fatalf("bundled teacher skill missing %q", want)
		}
	}
	repoCopy, err := os.ReadFile(filepath.Join("..", "skills", "teacher", "TEACHER.md"))
	if err == nil && string(repoCopy) != bundledTeacherSkill {
		t.Fatal("skills/teacher/TEACHER.md and server/skills/teacher/TEACHER.md differ; keep them identical")
	}
	config := serverConfig{workspaceRoot: workspaceRoot, configDir: t.TempDir()}
	loaded := config.loadProjectSkillsFor("demo", "build a todo app with rules and tests")
	if strings.Contains(loaded.Text, "Teacher mode: build it together") {
		t.Fatalf("teacher skill loaded on an ordinary build turn: %+v", loaded.Files)
	}
	loaded = config.loadProjectSkillsFor("demo", "teach me, I want to learn")
	if strings.Contains(loaded.Text, "Teacher mode: build it together") {
		t.Fatalf("teacher skill loaded on a learn-worded turn with mode off: %+v", loaded.Files)
	}
	loaded = config.loadProjectSkillsFor("demo", "teacher mode teach learn build a todo app")
	if !strings.Contains(loaded.Text, "Teacher mode: build it together") ||
		len(loaded.Files) == 0 || loaded.Files[len(loaded.Files)-1] != "TEACHER.md (bundled)" {
		t.Fatalf("teacher skill should load last on a teacher turn: %+v", loaded.Files)
	}
	if loaded.Truncated {
		t.Fatal("bundled skills with teacher should fit the load cap together")
	}
}
