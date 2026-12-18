package main

// Rule definition validation for agent proposals and list_rules. The
// editor validator (src/proof.ts) is authoritative and richer; this
// mirror catches the same poorly defined drafts before an agent tool
// proposal reaches the user: empty domain, clause/model identifiers
// outside the domain, missing promise/model, and clamp/post mismatch.

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

type ruleValidationIssue struct {
	Severity   string `json:"severity"`
	Field      string `json:"field"`
	Message    string `json:"message"`
	Suggestion string `json:"suggestion"`
}

func addRuleIssue(issues *[]ruleValidationIssue, severity, field, message, suggestion string) {
	for _, issue := range *issues {
		if issue.Severity == severity && issue.Field == field && issue.Message == message {
			return
		}
	}
	*issues = append(*issues, ruleValidationIssue{severity, field, message, suggestion})
}

func ruleValidationErrors(issues []ruleValidationIssue) []ruleValidationIssue {
	errors := []ruleValidationIssue{}
	for _, issue := range issues {
		if issue.Severity == "error" {
			errors = append(errors, issue)
		}
	}
	return errors
}

func formatRuleValidationIssues(issues []ruleValidationIssue) string {
	parts := []string{}
	for _, issue := range issues {
		parts = append(parts, fmt.Sprintf("%s: %s Fix: %s", issue.Field, issue.Message, issue.Suggestion))
	}
	return strings.Join(parts, " ")
}

var (
	rulePathPattern    = regexp.MustCompile(`[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*`)
	ruleStringPattern  = regexp.MustCompile(`"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'`)
	ruleBoundPattern   = regexp.MustCompile(`\b(result|[A-Za-z_$][\w$]*)\s*(>=|<=|>|<|==)\s*(-?\d+(?:\.\d+)?)`)
	ruleClampLowBound  = regexp.MustCompile(`max\(\s*(-?\d+(?:\.\d+)?)\s*,`)
	ruleClampHighBound = regexp.MustCompile(`min\(\s*(-?\d+(?:\.\d+)?)\s*,`)
)

// ruleExpressionPaths lists dotted names, skipping helper calls and
// string contents. Field names stay attached to their root.
func ruleExpressionPaths(source string) []string {
	clean := ruleStringPattern.ReplaceAllString(source, `""`)
	paths := []string{}
	seen := map[string]bool{}
	for _, match := range rulePathPattern.FindAllStringIndex(clean, -1) {
		path := clean[match[0]:match[1]]
		rest := strings.TrimSpace(clean[match[1]:])
		root := strings.Split(path, ".")[0]
		if strings.HasPrefix(rest, "(") {
			switch root {
			case "length", "abs", "min", "max", "sum", "sorted", "unique", "contains", "startsWith", "endsWith":
				continue
			}
		}
		if root == "true" || root == "false" || root == "null" || seen[path] {
			continue
		}
		seen[path] = true
		paths = append(paths, path)
	}
	return paths
}

func likelyRuleInput(text string) string {
	lower := " " + strings.ToLower(text) + " "
	for _, name := range []string{"page", "score", "balance", "operations", "items", "name", "state"} {
		if strings.Contains(lower, " "+name+" ") || strings.Contains(lower, " "+name+".") {
			return name
		}
	}
	return ""
}

func unknownRuleNameSuggestion(name, field string, domainKeys []string, likely string) string {
	if likely != "" && likely != name {
		return fmt.Sprintf("Rename %s to %s and add %q to the domain, or remove the %s clause if it is leftover template text.", name, likely, likely, field)
	}
	if len(domainKeys) > 0 {
		return fmt.Sprintf("Add %q to the domain if it is a real input, rename it to %s, or remove the %s clause if it is leftover template text.", name, strings.Join(domainKeys, " or "), field)
	}
	return fmt.Sprintf("Add %q to the domain with its real range or values, or remove the %s clause if it is leftover template text.", name, field)
}

// validateRuleProposal checks one normalized rule. blockName empty is
// project scope; a block rule's real inputs are not known server-side,
// so clause names must still be named by the domain.
func validateRuleProposal(rule *ruleProposal, blockName string) []ruleValidationIssue {
	if rule == nil {
		return nil
	}
	issues := []ruleValidationIssue{}
	kind := strings.TrimSpace(rule.Kind)
	if strings.TrimSpace(rule.Text) == "" {
		addRuleIssue(&issues, "error", "text", "The rule has no plain-language text.",
			"Write what must hold, for example \"The page result is never below 1.\"")
	}
	if !validRuleKind(kind) {
		addRuleIssue(&issues, "error", "kind", fmt.Sprintf("Unknown rule kind %q.", kind),
			"Choose static-contains, static-forbids, runtime-no-throw, generated-no-throw, contract-generated, contract-bounded, or contract-proof.")
		return issues
	}
	contract := kind == "contract-generated" || kind == "contract-bounded" || kind == "contract-proof"
	if !contract {
		if (kind == "static-contains" || kind == "static-forbids") && strings.TrimSpace(rule.Pattern) == "" {
			addRuleIssue(&issues, "error", "pattern", "This static rule does not say what text to look for.",
				"Set the exact text, for example console.log, or change the rule kind.")
		}
		return issues
	}

	domain := map[string]any{}
	domainText := strings.TrimSpace(string(rule.Domain))
	if domainText != "" {
		if err := json.Unmarshal([]byte(domainText), &domain); err != nil || domain == nil {
			addRuleIssue(&issues, "error", "domain", "Domain is not a usable JSON object.",
				`Use a JSON object naming each input, for example {"page":{"min":0,"max":200}}.`)
			domain = map[string]any{}
		}
	}
	domainKeys := []string{}
	for name := range domain {
		domainKeys = append(domainKeys, name)
		if !regexp.MustCompile(`^[A-Za-z_$][\w$]*$`).MatchString(name) {
			addRuleIssue(&issues, "error", "domain",
				fmt.Sprintf("Domain input %q is not a usable input name.", name),
				"Use the block parameter's exact name.")
		}
		switch name {
		case "result", "output", "result2", "old", "true", "false", "null":
			addRuleIssue(&issues, "error", "domain",
				fmt.Sprintf("Domain input %q is reserved.", name),
				"Use the block parameter's exact name; result, output, old, and result2 are reserved.")
		}
	}
	likely := likelyRuleInput(rule.Text)
	if len(domainKeys) == 0 {
		example := likely
		if example == "" {
			example = "page"
		}
		severity := "error"
		if blockName != "" && kind == "contract-generated" {
			severity = "warning"
		}
		message := "Domain is empty, so a project rule cannot tell which block inputs it promises about."
		if blockName != "" {
			message = "Domain is empty, so generated cases use generic edge values instead of the block's real input range."
		}
		addRuleIssue(&issues, severity, "domain", message,
			fmt.Sprintf(`Add the real input to the domain, for example {"%s":{"min":0,"max":200}}.`, example))
	}
	if strings.TrimSpace(rule.Post) == "" && strings.TrimSpace(rule.Invariant) == "" {
		addRuleIssue(&issues, "error", "post", "This contract rule has no postcondition or invariant to check.",
			"Add a result promise such as result >= 1, or an invariant that must stay true.")
	}
	if kind == "contract-proof" && strings.TrimSpace(rule.Model) == "" {
		addRuleIssue(&issues, "error", "model", "A proof rule has no result model for Z3 to prove.",
			"Add a model such as result == min(100, max(0, score)), using a domain input name.")
	}
	if strings.TrimSpace(rule.Model) != "" && strings.TrimSpace(rule.Post) == "" && strings.TrimSpace(rule.Invariant) == "" {
		addRuleIssue(&issues, "error", "model", "The model has no postcondition or invariant to prove.",
			"Add the promise the model must satisfy, such as result >= 0 && result <= 100.")
	}

	clauses := []struct{ field, source string }{
		{"pre", rule.Pre}, {"post", rule.Post}, {"invariant", rule.Invariant}, {"model", rule.Model},
	}
	for _, clause := range clauses {
		if strings.TrimSpace(clause.source) == "" {
			continue
		}
		if clause.field == "model" {
			trimmed := strings.TrimSpace(clause.source)
			if strings.Contains(trimmed, "==") && !strings.HasPrefix(trimmed, "result ==") && !strings.HasSuffix(trimmed, "== result") {
				addRuleIssue(&issues, "error", "model", "Model does not state the result.",
					"State the result directly, for example result == min(100, max(0, score)).")
			}
		}
		for _, path := range ruleExpressionPaths(clause.source) {
			parts := strings.Split(path, ".")
			root := parts[0]
			switch root {
			case "result", "output":
				if clause.field == "pre" {
					addRuleIssue(&issues, "error", clause.field,
						"Precondition uses result, but the result does not exist before the call.",
						"Move the result promise to the postcondition; the precondition is the caller's obligation.")
				}
			case "result2":
				if clause.field != "post" || rule.Template != "idempotence" {
					addRuleIssue(&issues, "error", clause.field,
						fmt.Sprintf("%s uses result2 outside the idempotence template.", clause.field),
						"Use result for the block result, or use the idempotence template for a second application.")
				}
			case "old":
				if len(parts) < 2 {
					addRuleIssue(&issues, "error", clause.field,
						fmt.Sprintf("%s uses old without naming an input.", clause.field),
						"Write old.<input>, for example old.page.")
				} else if _, ok := domain[parts[1]]; !ok {
					addRuleIssue(&issues, "error", clause.field,
						fmt.Sprintf("%s uses old.%s, but %s is not in the domain.", clause.field, parts[1], parts[1]),
						unknownRuleNameSuggestion(parts[1], clause.field, domainKeys, likely))
				}
			default:
				if _, ok := domain[root]; !ok {
					addRuleIssue(&issues, "error", clause.field,
						fmt.Sprintf("%s uses %s, but %s is not in the domain.", clause.field, root, root),
						unknownRuleNameSuggestion(root, clause.field, domainKeys, likely))
				}
			}
		}
	}

	// Clamp model versus post bounds: a warning, because checking can
	// still show the counterexample honestly.
	if strings.TrimSpace(rule.Model) != "" {
		var postLow, postHigh *float64
		for _, match := range ruleBoundPattern.FindAllStringSubmatch(rule.Post+" && "+rule.Invariant, -1) {
			if match[1] != "result" {
				continue
			}
			value, _ := strconv.ParseFloat(match[3], 64)
			if match[2] == ">=" || match[2] == ">" {
				postLow = &value
			}
			if match[2] == "<=" || match[2] == "<" {
				postHigh = &value
			}
		}
		if match := ruleClampLowBound.FindStringSubmatch(rule.Model); match != nil && postLow != nil {
			low, _ := strconv.ParseFloat(match[1], 64)
			if low < *postLow {
				addRuleIssue(&issues, "warning", "model",
					fmt.Sprintf("Model can return %s, but the promise requires result >= %s.", match[1], strconv.FormatFloat(*postLow, 'f', -1, 64)),
					"Align the model clamp bounds with the postcondition, or fix the postcondition if the model is the real promise. Checking will show the counterexample.")
			}
		}
		if match := ruleClampHighBound.FindStringSubmatch(rule.Model); match != nil && postHigh != nil {
			high, _ := strconv.ParseFloat(match[1], 64)
			if high > *postHigh {
				addRuleIssue(&issues, "warning", "model",
					fmt.Sprintf("Model can return %s, but the promise requires result <= %s.", match[1], strconv.FormatFloat(*postHigh, 'f', -1, 64)),
					"Align the model clamp bounds with the postcondition, or fix the postcondition if the model is the real promise. Checking will show the counterexample.")
			}
		}
	}
	return issues
}
