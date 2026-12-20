package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// Diagnostic mode is opt-in, reports per-component prefix tokens,
// real error rates, and a live-computed ablation table.
func TestAgentDiagnostics(t *testing.T) {
	_, handler, _, _ := agentToolFixture(t)
	recorder := doProviderRequest(handler, http.MethodGet, "/api/agent/diagnostics", "")
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("diagnostics must be off by default: %d", recorder.Code)
	}
	t.Setenv("CODECELOT_AGENT_DIAGNOSTICS", "1")
	diagRecordTool("read_file", false)
	diagRecordTool("edit_file", true)
	recorder = doProviderRequest(handler, http.MethodGet,
		"/api/agent/diagnostics?rounds=10", "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("diagnostics: %d %s", recorder.Code, recorder.Body.String())
	}
	var report struct {
		Components  []diagComponent `json:"components"`
		Prefix      int             `json:"prefixTokensPerRound"`
		Ablation    []diagAblation  `json:"ablation"`
		Reliability struct {
			ToolErrorRate float64 `json:"toolErrorRate"`
		} `json:"reliability"`
		Cost map[string]any `json:"cost"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	if len(report.Components) != 5 || report.Prefix <= 0 {
		t.Fatalf("components/prefix wrong: %+v", report)
	}
	names := map[string]bool{}
	for _, component := range report.Components {
		names[component.Name] = true
		if component.RoundsTokens != component.EstTokens*10 {
			t.Fatalf("rounds tokens wrong for %s", component.Name)
		}
	}
	for _, want := range []string{"system", "skills", "tools", "context-cap", "history-cap"} {
		if !names[want] {
			t.Fatalf("missing component %s", want)
		}
	}
	if len(report.Ablation) < 6 {
		t.Fatalf("ablation rows %d", len(report.Ablation))
	}
	byVariant := map[string]diagAblation{}
	for _, row := range report.Ablation {
		byVariant[row.Variant] = row
		if row.Reliability == "" || row.Evidence == "" {
			t.Fatalf("ablation row lacks reliability/evidence: %+v", row)
		}
	}
	if byVariant["all tools offered"].PrefixTokens <= byVariant["current (distilled skills, lazy tools)"].PrefixTokens {
		t.Fatal("all-tools ablation should cost more than current")
	}
	if byVariant["no loop at all (plain chat)"].Risk != "high" {
		t.Fatal("plain chat ablation must carry high reliability risk")
	}
	if report.Cost["cached80RoundsUSD"].(float64) >= report.Cost["uncachedRoundsUSD"].(float64) {
		t.Fatal("cached cost scenario should beat uncached")
	}
	if !strings.Contains(recorder.Body.String(), "toolErrorRate") {
		t.Fatal("error rates missing")
	}
}
