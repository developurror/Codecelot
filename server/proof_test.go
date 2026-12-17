package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestProofCheckReportsSolverAnswersPlainly(t *testing.T) {
	handler, _ := skillsTestHandler(t)
	original := proofSolver
	t.Cleanup(func() { proofSolver = original })

	proofSolver = func(ctx context.Context, obligation string) (string, error) {
		return "unsat\n", nil
	}
	recorder := doProviderRequest(handler, http.MethodPost, "/api/proof/check",
		`{"obligation":"(assert true)\n(check-sat)\n"}`)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"status":"unsat"`) {
		t.Fatalf("unsat: %d %s", recorder.Code, recorder.Body.String())
	}

	proofSolver = func(ctx context.Context, obligation string) (string, error) {
		return "sat\n(model (define-fun score () Int 101))\n", nil
	}
	recorder = doProviderRequest(handler, http.MethodPost, "/api/proof/check",
		`{"obligation":"(assert true)\n(check-sat)\n(get-model)\n"}`)
	if !strings.Contains(recorder.Body.String(), `"status":"sat"`) ||
		!strings.Contains(recorder.Body.String(), "101") {
		t.Fatalf("sat model: %s", recorder.Body.String())
	}

	proofSolver = func(ctx context.Context, obligation string) (string, error) {
		return "", exec.ErrNotFound
	}
	recorder = doProviderRequest(handler, http.MethodPost, "/api/proof/check",
		`{"obligation":"(check-sat)\n"}`)
	if !strings.Contains(recorder.Body.String(), `"status":"unavailable"`) {
		t.Fatalf("missing solver should be unavailable, not proof: %s", recorder.Body.String())
	}

	recorder = doProviderRequest(handler, http.MethodPost, "/api/proof/check",
		`{"obligation":"(assert true)\n"}`)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("obligation without check-sat: %d", recorder.Code)
	}
	_ = errors.Is
}

// The bundled RULE.md skill is listed beside CODECELOT.md, enabled by
// default, and its repo/embedded copies stay identical.
func TestBundledRuleSkillListedAndInSync(t *testing.T) {
	handler, workspaceRoot := skillsTestHandler(t)
	writeSkillFile(t, filepath.Join(workspaceRoot, "demo", "main.js"), "function main() {}")
	recorder := doProviderRequest(handler, http.MethodGet, "/api/skills?project=demo", "")
	skills := skillListFromBody(t, recorder.Body.String())
	rule := skillByID(t, skills, bundledRuleID)
	if rule.Path != "RULE.md" || !rule.Enabled || !rule.Bundled || rule.Written || rule.Group != "rule" {
		t.Fatalf("bundled rule skill wrong: %+v", rule)
	}
	recorder = doProviderRequest(handler, http.MethodGet,
		"/api/skills/file?project=demo&path=RULE.md&id="+bundledRuleID, "")
	if !strings.Contains(recorder.Body.String(), "honest ladder") {
		t.Fatalf("bundled rule skill not viewable: %s", recorder.Body.String())
	}
	repoCopy, err := os.ReadFile(filepath.Join("..", "skills", "rule", "RULE.md"))
	if err == nil && string(repoCopy) != bundledRuleSkill {
		t.Fatal("skills/rule/RULE.md and server/skills/rule/RULE.md differ; keep them identical")
	}
}
