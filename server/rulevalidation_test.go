package main

import (
	"context"
	"strings"
	"testing"
)

func screenshotRule() *ruleProposal {
	return &ruleProposal{
		Text: "The page result is never below 1.", Kind: "contract-generated",
		Pre: "score >= 0", Post: "result >= 1", Invariant: "balance >= 0",
		Domain: "{}", Model: "result == min(100, max(0, score))",
	}
}

func TestValidateRuleProposalScreenshotRule(t *testing.T) {
	issues := validateRuleProposal(screenshotRule(), "")
	errors := ruleValidationErrors(issues)
	if len(errors) != 4 {
		t.Fatalf("errors %+v", issues)
	}
	joined := formatRuleValidationIssues(issues)
	for _, want := range []string{
		"Domain is empty", "pre uses score", "invariant uses balance",
		"model uses score", "Rename score to page",
		"Model can return 0, but the promise requires result >= 1",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("validation missing %q: %s", want, joined)
		}
	}
	valid := &ruleProposal{
		Text: "The page result is never below 1.", Kind: "contract-generated",
		Post: "result >= 1", Domain: `{"page":{"min":0,"max":200}}`,
	}
	if issues := validateRuleProposal(valid, "loadFeed"); len(issues) != 0 {
		t.Fatalf("valid rule issues %+v", issues)
	}
}

func TestCleanProposalCarriesRuleIssues(t *testing.T) {
	item, ok := cleanProposal(proposal{
		Title: "Page rule", File: ".codecelot/rules", Mode: "append",
		NewCode: "The page result is never below 1.", Rule: screenshotRule(),
	})
	if !ok || len(ruleValidationErrors(item.RuleIssues)) == 0 {
		t.Fatalf("clean proposal issues %+v ok=%v", item.RuleIssues, ok)
	}
}

func TestProposeChangeRefusesPoorlyDefinedRule(t *testing.T) {
	config, _, _, _ := agentToolFixture(t)
	_, err := config.executeAgentTool(context.Background(), "demo", "propose_change", map[string]any{
		"file": ".codecelot/rules", "mode": "append",
		"newCode": "The page result is never below 1.",
		"rule": map[string]any{
			"text": "The page result is never below 1.", "kind": "contract-generated",
			"pre": "score >= 0", "post": "result >= 1", "invariant": "balance >= 0",
			"domain": map[string]any{}, "model": "result == min(100, max(0, score))",
			"cases": 100, "seed": 1,
		},
	})
	if err == nil || !strings.Contains(err.Error(), "rule definition needs fixing") ||
		!strings.Contains(err.Error(), "Rename score to page") ||
		!strings.Contains(err.Error(), "Redraft") {
		t.Fatalf("propose_change refusal: %v", err)
	}
}

func TestCollectToolRulesIncludesValidationIssues(t *testing.T) {
	rules := collectToolRules(map[string]any{
		"projectRules": []any{map[string]any{
			"text": "The page result is never below 1.", "kind": "contract-generated",
			"pre": "score >= 0", "post": "result >= 1", "invariant": "balance >= 0",
			"domain": "{}", "model": "result == min(100, max(0, score))",
		}},
	}, "", "")
	if len(rules) != 1 {
		t.Fatalf("rules %+v", rules)
	}
	issues, ok := rules[0]["validationIssues"].([]ruleValidationIssue)
	if !ok || len(ruleValidationErrors(issues)) != 4 {
		t.Fatalf("validationIssues %+v", rules[0]["validationIssues"])
	}
}

func TestValidateRuleProposalLanguageApplicability(t *testing.T) {
	uintJS := &ruleProposal{
		Text: "Score is a uint", Kind: "contract-generated", Language: "javascript",
		Post: "result >= 0", Domain: `{"score":{"type":"uint","min":0,"max":10}}`,
	}
	joined := formatRuleValidationIssues(validateRuleProposal(uintJS, ""))
	if !strings.Contains(joined, "uint, which javascript does not have") {
		t.Fatalf("uint in JavaScript not flagged: %s", joined)
	}
	for language, typeName := range map[string]string{
		"go": "uint", "rust": "u32", "python": "int",
	} {
		rule := &ruleProposal{
			Text: "Score stays in range", Kind: "contract-generated", Language: language,
			Post:   "result >= 0",
			Domain: ruleDomain(`{"score":{"type":"` + typeName + `","min":0,"max":10}}`),
		}
		if errors := ruleValidationErrors(validateRuleProposal(rule, "")); len(errors) != 0 {
			t.Fatalf("%s/%s issues %+v", language, typeName, errors)
		}
	}
	// Missing model: warning where bodies translate, error for Go.
	noModel := &ruleProposal{
		Text: "Clamped", Kind: "contract-proof", Post: "result <= 100",
		Domain: `{"score":{"min":0,"max":500}}`,
	}
	if errors := ruleValidationErrors(validateRuleProposal(noModel, "clamp")); len(errors) != 0 {
		t.Fatalf("no-model JS proof should warn, not error: %+v", errors)
	}
	noModel.Language = "go"
	if errors := ruleValidationErrors(validateRuleProposal(noModel, "clamp")); len(errors) == 0 {
		t.Fatal("no-model Go proof should be a definition error")
	}
	// Language aliases normalize on proposals.
	normalized := normalizeRuleProposal(&ruleProposal{
		Text: "No log", Kind: "static-forbids", Pattern: "console.log", Language: "golang",
	}, "")
	if normalized == nil || normalized.Language != "go" {
		t.Fatalf("language alias not normalized: %+v", normalized)
	}
}
