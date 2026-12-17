package main

// Rule templates for the agent read tool. These mirror the Rules tab
// templates in src/proof.ts: one-click contract shapes that are
// starting points, not claims. The user edits bounds, domain, and
// input name to match the block before trusting a result.

import (
	"encoding/json"
	"fmt"
	"regexp"
)

type ruleTemplateDef struct {
	id           string
	title        string
	description  string
	defaultInput string
}

var ruleTemplateDefs = []ruleTemplateDef{
	{"range", "Result stays in range", "Numeric result never leaves stated bounds.", "score"},
	{"conservation", "Nothing is lost or invented", "Result keeps the same count and total as the input list.", "items"},
	{"idempotence", "Applying twice changes nothing", "Second application returns the first result unchanged.", "items"},
	{"sorted", "Result is sorted", "Result list is in non-decreasing order.", "items"},
	{"no-duplicates", "Result has no duplicates", "Every result entry appears once.", "items"},
	{"never-deletes", "Never deletes entries", "Result keeps at least as many entries as the input.", "items"},
	{"sequence-state", "Operation sequence keeps state valid", "Generated operation sequences never drive the state below zero.", "operations"},
	{"string-boundary", "Text result stays bounded", "Generated text never produces an over-long result.", "name"},
}

var templateInputPattern = regexp.MustCompile(`^[A-Za-z_$][\w$]*$`)

func templateDomain(domain map[string]any) string {
	encoded, _ := json.Marshal(domain)
	return string(encoded)
}

// ruleTemplatesTool lists templates, or builds one editable rule when
// a template id is given. input names the block parameter the rule
// should mention; anything that is not an identifier falls back to
// the template default instead of producing a broken expression.
func ruleTemplatesTool(templateID, inputName string) ([]map[string]any, error) {
	if templateID == "" {
		templates := []map[string]any{}
		for _, def := range ruleTemplateDefs {
			templates = append(templates, map[string]any{
				"id": def.id, "title": def.title,
				"description": def.description, "defaultInput": def.defaultInput,
			})
		}
		return templates, nil
	}
	var def *ruleTemplateDef
	for index := range ruleTemplateDefs {
		if ruleTemplateDefs[index].id == templateID {
			def = &ruleTemplateDefs[index]
		}
	}
	if def == nil {
		return nil, fmt.Errorf("unknown rule template %q", templateID)
	}
	input := inputName
	if !templateInputPattern.MatchString(input) {
		input = def.defaultInput
	}
	listDomain := templateDomain(map[string]any{
		input: map[string]any{
			"type": "array", "items": map[string]any{"min": -5, "max": 20},
			"minLength": 0, "maxLength": 6,
		},
	})
	rule := map[string]any{
		"kind": "contract-generated", "pattern": "", "enabled": true,
		"template": def.id, "seed": 1, "cases": 100,
		"savedCounterexamples": []any{},
	}
	switch def.id {
	case "range":
		rule["text"] = "The result always stays between 0 and 100."
		rule["post"] = "result >= 0 && result <= 100"
		rule["domain"] = templateDomain(map[string]any{input: map[string]any{"min": -50, "max": 150}})
		rule["model"] = fmt.Sprintf("result == min(100, max(0, %s))", input)
	case "conservation":
		rule["text"] = "Nothing is lost or invented: count and total are conserved."
		rule["post"] = fmt.Sprintf("length(result) == length(%s) && sum(result) == sum(%s)", input, input)
		rule["domain"] = listDomain
	case "idempotence":
		rule["text"] = "Applying the block twice gives the same result as applying it once."
		rule["post"] = "result == result2"
		rule["domain"] = listDomain
	case "sorted":
		rule["text"] = "The result is always sorted."
		rule["post"] = "sorted(result) == true"
		rule["domain"] = listDomain
	case "no-duplicates":
		rule["text"] = "The result never contains duplicates."
		rule["post"] = "unique(result) == true"
		rule["domain"] = listDomain
	case "never-deletes":
		rule["text"] = "The block never deletes entries."
		rule["post"] = fmt.Sprintf("length(result) >= length(%s)", input)
		rule["domain"] = listDomain
	case "sequence-state":
		rule["text"] = "No operation sequence drives the state below zero."
		rule["pre"] = "state >= 0"
		rule["post"] = "result >= 0"
		rule["domain"] = templateDomain(map[string]any{
			"state": map[string]any{"min": 0, "max": 20},
			input: map[string]any{
				"type":       "sequence",
				"operations": map[string]any{"values": []string{"add", "remove", "reset"}},
				"minLength":  0, "maxLength": 8,
			},
		})
	case "string-boundary":
		rule["text"] = "The text result is never longer than 40 characters."
		rule["post"] = "length(result) <= 40"
		rule["domain"] = templateDomain(map[string]any{
			input: map[string]any{
				"type": "string", "alphabet": "abc XYZ-_'",
				"minLength": 0, "maxLength": 12,
			},
		})
	}
	return []map[string]any{{
		"id": def.id, "title": def.title, "description": def.description,
		"defaultInput": def.defaultInput, "input": input, "rule": rule,
	}}, nil
}
