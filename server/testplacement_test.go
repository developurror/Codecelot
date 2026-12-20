package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMatchingTestFileBesideSource(t *testing.T) {
	cases := map[string]string{
		"client/src/components/PostCard.vue": "client/src/components/PostCard.test.ts",
		"src/PostCard.ts":                    "src/PostCard.test.ts",
		"src/Card.tsx":                       "src/Card.test.tsx",
		"src/math.js":                        "src/math.test.js",
		"src/PostCard.test.ts":               "src/PostCard.test.ts",
	}
	for source, want := range cases {
		if got := matchingTestFile(source); got != want {
			t.Fatalf("matchingTestFile(%q) = %q, want %q", source, got, want)
		}
	}
}

func TestValidateTestPlacementChangeRefusesInSourceAndAssertTrue(t *testing.T) {
	root := t.TempDir()
	writeNativeFixture(t, root, "client/package.json", `{"devDependencies":{"vitest":"^3.0.0"}}`)
	writeNativeFixture(t, root, "client/src/components/PostCard.vue", "<script setup lang=\"ts\"></script>\n")

	inSource := "if (import.meta.vitest) {\n\tconst { test } = import.meta.vitest;\n\ttest(\"renders\", () => { assertTrue(true); });\n}\n"
	err := validateTestPlacementChange(root, "client/src/components/PostCard.vue", inSource, inSource)
	if err == nil || !strings.Contains(err.Error(), "PostCard.test.ts") {
		t.Fatalf("in-source refusal: %v", err)
	}

	err = validateTestPlacementChange(root, "client/src/components/PostCard.test.ts",
		`test("renders", () => { assertTrue(true); });`,
		`test("renders", () => { assertTrue(true); });`)
	if err == nil || !strings.Contains(err.Error(), "assertTrue is not defined") ||
		!strings.Contains(err.Error(), "expect(value).toBe(true)") {
		t.Fatalf("assertTrue refusal: %v", err)
	}

	good := "import { expect, it } from \"vitest\";\nit(\"renders\", () => { expect(true).toBe(true); });\n"
	if err := validateTestPlacementChange(root, "client/src/components/PostCard.test.ts", good, good); err != nil {
		t.Fatalf("native test refused: %v", err)
	}

	// Once the project already uses in-source tests, that style is allowed.
	writeNativeFixture(t, root, "client/src/other.ts", "if (import.meta.vitest) {}\n")
	if err := validateTestPlacementChange(root, "client/src/components/PostCard.vue", inSource, inSource); err != nil {
		t.Fatalf("existing in-source style refused: %v", err)
	}
}

func TestProposeChangeRefusesMisplacedTest(t *testing.T) {
	root := t.TempDir()
	writeNativeFixture(t, root, "client/src/components/PostCard.vue", "<script setup lang=\"ts\"></script>\n")
	_, _, err := changeFromArgs(root, map[string]any{
		"file": "client/src/components/PostCard.vue", "mode": "append",
		"newCode": "if (import.meta.vitest) { const { test } = import.meta.vitest; test(\"x\", () => { assertTrue(true); }); }",
	})
	if err == nil || !strings.Contains(err.Error(), "PostCard.test.ts") {
		t.Fatalf("propose_change refusal: %v", err)
	}
	// The matching test file with suite assertions is accepted.
	change, item, err := changeFromArgs(root, map[string]any{
		"file": "client/src/components/PostCard.test.ts", "mode": "append",
		"newCode": "import { expect, it } from \"vitest\";\nit(\"renders\", () => { expect(true).toBe(true); });",
	})
	if err != nil || item == nil || change.path != "client/src/components/PostCard.test.ts" {
		t.Fatalf("matching test proposal: change=%+v item=%+v err=%v", change, item, err)
	}
}

func TestDraftTestRedirectAndPrompt(t *testing.T) {
	expected := &expectedProposal{Kind: "test", File: "client/src/components/PostCard.vue", Mode: "append", ContextBlockName: "PostCard"}
	prompt := draftProposalPrompt(expected)
	for _, want := range []string{"PostCard.test.ts", "never inside the component", "assertTrue/assertEqual/assertThrows are not defined", "expect(value).toBe(true)"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("draft prompt missing %q:\n%s", want, prompt)
		}
	}
	proposals := applyExpectedProposal([]proposal{{Title: "t", File: "client/src/components/PostCard.vue", NewCode: "x"}}, expected)
	if proposals[0].File != "client/src/components/PostCard.test.ts" {
		t.Fatalf("redirected file %q", proposals[0].File)
	}
	// In-source projects keep the source target.
	inSource := &expectedProposal{Kind: "test", File: "client/src/components/PostCard.vue", Mode: "append", InSourceTests: true}
	if prompt := draftProposalPrompt(inSource); !strings.Contains(prompt, "already uses in-source") {
		t.Fatalf("in-source prompt: %s", prompt)
	}
}

func TestCleanProposalCarriesTestIssues(t *testing.T) {
	item, ok := cleanProposal(proposal{
		Title: "PostCard test", File: "client/src/components/PostCard.vue", Mode: "append",
		NewCode: "if (import.meta.vitest) { const { test } = import.meta.vitest; test(\"x\", () => { assertTrue(true); }); }",
	})
	if !ok || len(item.TestIssues) != 1 ||
		!strings.Contains(item.TestIssues[0].Suggestion, "PostCard.test.ts") {
		t.Fatalf("clean proposal issues: %+v ok=%v", item.TestIssues, ok)
	}
}

func TestNativeSuitesDataPlacement(t *testing.T) {
	root := t.TempDir()
	writeNativeFixture(t, root, "client/package.json", `{"devDependencies":{"vitest":"^3.0.0"}}`)
	data, summary := nativeSuitesData(root)
	placement, _ := data["testPlacement"].(map[string]any)
	if placement["inSourceVitest"] != false ||
		!strings.Contains(placement["pattern"].(string), "PostCard.test.ts") ||
		!strings.Contains(placement["guidance"].(string), "assertTrue") {
		t.Fatalf("placement %v", placement)
	}
	if !strings.Contains(summary, "matching test file beside the source") {
		t.Fatalf("summary %q", summary)
	}
	// Existing in-source use is reported with evidence.
	if err := os.MkdirAll(filepath.Join(root, "client/src"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeNativeFixture(t, root, "client/src/a.ts", "if (import.meta.vitest) {}\n")
	data, summary = nativeSuitesData(root)
	placement, _ = data["testPlacement"].(map[string]any)
	if placement["inSourceVitest"] != true || placement["inSourceEvidence"] != "client/src/a.ts" {
		t.Fatalf("in-source placement %v", placement)
	}
	if !strings.Contains(summary, "already uses in-source") {
		t.Fatalf("summary %q", summary)
	}
}
