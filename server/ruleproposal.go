package main

// Structured rule proposals: a draft rule is a Rule object (kind,
// contract clauses, domain, model), stored by the editor in
// .codecelot/project.json on Accept. ".codecelot/rules" is only the
// proposal target name, never a file that gets written.

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// ruleDomain accepts the domain as a JSON string (the stored shape)
// or as a JSON object (what models naturally send), and always
// marshals back as the stored string.
type ruleDomain string

func (domain *ruleDomain) UnmarshalJSON(data []byte) error {
	var text string
	if json.Unmarshal(data, &text) == nil {
		*domain = ruleDomain(strings.TrimSpace(text))
		return nil
	}
	var object map[string]any
	if err := json.Unmarshal(data, &object); err != nil {
		return err
	}
	encoded, err := json.Marshal(object)
	if err != nil {
		return err
	}
	*domain = ruleDomain(encoded)
	return nil
}

// ruleProposal mirrors the editor's Rule shape (src/runner.ts).
type ruleProposal struct {
	Text          string     `json:"text"`
	Kind          string     `json:"kind"`
	Pattern       string     `json:"pattern"`
	Enabled       *bool      `json:"enabled,omitempty"`
	Pre           string     `json:"pre,omitempty"`
	Post          string     `json:"post,omitempty"`
	Invariant     string     `json:"invariant,omitempty"`
	Domain        ruleDomain `json:"domain,omitempty"`
	Model         string     `json:"model,omitempty"`
	Seed          *int       `json:"seed,omitempty"`
	Cases         *int       `json:"cases,omitempty"`
	Template      string     `json:"template,omitempty"`
	Language      string     `json:"language,omitempty"`
	Precondition  string     `json:"precondition,omitempty"`
	Postcondition string     `json:"postcondition,omitempty"`
	Title         string     `json:"title,omitempty"`
	Description   string     `json:"description,omitempty"`
}

var ruleKindAliases = map[string]string{
	"contains":           "static-contains",
	"forbids":            "static-forbids",
	"must-contain":       "static-contains",
	"must-not-contain":   "static-forbids",
	"runtime":            "runtime-no-throw",
	"generated":          "contract-generated",
	"bounded":            "contract-bounded",
	"exhaustive":         "contract-bounded",
	"proof":              "contract-proof",
	"contract generated": "contract-generated",
	"contract bounded":   "contract-bounded",
	"contract proof":     "contract-proof",
}

func validRuleKind(kind string) bool {
	switch kind {
	case "static-contains", "static-forbids", "runtime-no-throw", "generated-no-throw",
		"contract-generated", "contract-bounded", "contract-proof":
		return true
	}
	return false
}

var ruleLanguageAliases = map[string]string{
	"js": "javascript", "javascript": "javascript", "mjs": "javascript", "cjs": "javascript",
	"ts": "typescript", "typescript": "typescript", "tsx": "typescript", "jsx": "javascript",
	"vue": "vue", "py": "python", "python": "python", "go": "go", "golang": "go",
	"rs": "rust", "rust": "rust",
}

// normalizeRuleLanguage maps aliases to the stored language name.
// Empty means the scope names no known language.
func normalizeRuleLanguage(value string) string {
	return ruleLanguageAliases[strings.ToLower(strings.TrimSpace(value))]
}

func intPointer(value int) *int    { return &value }
func boolPointer(value bool) *bool { return &value }

// normalizeRuleProposal validates one structured rule, filling the
// plain text from the fallback and counts with the Rules tab limits.
var reasoningMarkers = []string{
	"wait —", "wait -", "hmm", "i should", "i need to", "final json",
	"the junk", "description must be", "expected shape", "this is a rule draft",
	"run check_rules", "i cannot", "let me ",
}

// cleanRuleText keeps one plain sentence; leaked agent reasoning in a
// rule text is dropped, never stored or displayed.
func cleanRuleText(text string) string {
	clean := strings.Join(strings.Fields(text), " ")
	for _, sentence := range splitSentences(clean) {
		lower := strings.ToLower(sentence)
		if sentence == "" || len(sentence) > 220 {
			continue
		}
		leaked := false
		for _, marker := range append(reasoningMarkers, promptLeakMarkers...) {
			if strings.Contains(lower, marker) {
				leaked = true
				break
			}
		}
		if !leaked {
			return sentence
		}
	}
	return ""
}

func normalizeRuleProposal(rule *ruleProposal, fallbackText string) *ruleProposal {
	if rule == nil {
		return inferRuleProposal(fallbackText)
	}
	out := *rule
	out.Text = cleanRuleText(out.Text)
	if out.Text == "" {
		out.Text = cleanRuleText(out.Title)
	}
	if out.Text == "" {
		out.Text = cleanRuleText(out.Description)
	}
	if out.Text == "" {
		out.Text = cleanRuleText(fallbackText)
	}
	out.Title = ""
	out.Description = ""
	if out.Pre == "" {
		out.Pre = out.Precondition
	}
	if out.Post == "" {
		out.Post = out.Postcondition
	}
	out.Precondition = ""
	out.Postcondition = ""
	for _, field := range []*string{&out.Pattern, &out.Pre, &out.Post, &out.Invariant, &out.Model, &out.Template, &out.Language} {
		*field = strings.TrimSpace(*field)
	}
	out.Domain = ruleDomain(strings.TrimSpace(string(out.Domain)))
	kind := strings.ToLower(strings.TrimSpace(out.Kind))
	if alias, ok := ruleKindAliases[kind]; ok {
		kind = alias
	}
	if !validRuleKind(kind) {
		if out.Model != "" {
			kind = "contract-proof"
		} else if out.Post != "" || out.Pre != "" || out.Invariant != "" {
			kind = "contract-generated"
		} else if out.Pattern != "" {
			kind = "static-forbids"
		} else {
			return inferRuleProposal(out.Text)
		}
	}
	out.Kind = kind
	if normalized := normalizeRuleLanguage(out.Language); normalized != "" {
		out.Language = normalized
	}
	if out.Text == "" {
		return nil
	}
	if out.Enabled == nil {
		out.Enabled = boolPointer(true)
	}
	if kind == "contract-generated" || kind == "contract-proof" {
		cases := 100
		if out.Cases != nil {
			cases = *out.Cases
		}
		if cases < 1 {
			cases = 1
		}
		if cases > 1000 {
			cases = 1000
		}
		out.Cases = intPointer(cases)
		if out.Seed == nil {
			out.Seed = intPointer(1)
		}
	} else {
		out.Cases = nil
		out.Seed = nil
	}
	return &out
}

// ruleProposalFromText reads a JSON rule object out of newCode, or
// infers the checkable fields plain words state plainly.
func ruleProposalFromText(text string) *ruleProposal {
	trimmed := strings.TrimSpace(text)
	trimmed = strings.TrimPrefix(trimmed, "```json")
	trimmed = strings.TrimPrefix(trimmed, "```")
	trimmed = strings.TrimSuffix(strings.TrimSpace(trimmed), "```")
	trimmed = strings.TrimSpace(trimmed)
	if strings.HasPrefix(trimmed, "{") {
		var wrapper struct {
			Rule *ruleProposal `json:"rule"`
		}
		if json.Unmarshal([]byte(trimmed), &wrapper) == nil && wrapper.Rule != nil {
			return normalizeRuleProposal(wrapper.Rule, "")
		}
		var rule ruleProposal
		if json.Unmarshal([]byte(trimmed), &rule) == nil && (rule.Text != "" || rule.Kind != "") {
			return normalizeRuleProposal(&rule, "")
		}
	}
	return inferRuleProposal(text)
}

var (
	ruleClampPattern     = regexp.MustCompile(`(?i)\bclamp(?:ed|ing|s)?\b`)
	ruleBetweenPattern   = regexp.MustCompile(`(?i)\bbetween\s+(-?\d+(?:\.\d+)?)\s+and\s+(-?\d+(?:\.\d+)?)`)
	rulePageBoundPattern = regexp.MustCompile(`(?i)\b(?:page|result)\b[^.]*\b(?:never below|at least|minimum(?: of)?|>=)\s*(-?\d+(?:\.\d+)?)`)
	ruleLengthPattern    = regexp.MustCompile(`(?i)(?:length\(result\)\s*<=\s*(\d+)|\bresult\b[^.]*\bnever longer than\s+(\d+)\s+characters?\b)`)
	ruleForbiddenPattern = regexp.MustCompile(`(?i)\b(?:must not contain|never (?:use|call|contain)|no)\s+[` + "`" + `'"]?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)`)
)

// inferRuleProposal is the fallback for a model that sent only plain
// language. It fills only what the words state; anything else stays
// an editable static rule with no pattern (not checked, never a
// pretend pass).
func inferRuleProposal(text string) *ruleProposal {
	clean := strings.Join(strings.Fields(strings.TrimSpace(text)), " ")
	if clean == "" {
		return nil
	}
	lower := strings.ToLower(clean)
	base := &ruleProposal{Text: clean, Kind: "static-forbids", Enabled: boolPointer(true)}
	if ruleClampPattern.MatchString(lower) &&
		(strings.Contains(lower, "proof") || strings.Contains(lower, "prove") ||
			strings.Contains(lower, "model") || strings.Contains(lower, "bound") ||
			strings.Contains(lower, "between") || strings.Contains(lower, "range")) {
		low, high := 0.0, 100.0
		if match := ruleBetweenPattern.FindStringSubmatch(lower); match != nil {
			low, _ = strconv.ParseFloat(match[1], 64)
			high, _ = strconv.ParseFloat(match[2], 64)
		}
		base.Kind = "contract-proof"
		base.Post = fmt.Sprintf("result >= %s && result <= %s", formatRuleNumber(low), formatRuleNumber(high))
		base.Domain = ruleDomain(fmt.Sprintf(`{"score":{"min":%s,"max":%s}}`,
			formatRuleNumber(low-200), formatRuleNumber(high+200)))
		base.Model = fmt.Sprintf("result == min(%s, max(%s, score))",
			formatRuleNumber(high), formatRuleNumber(low))
		base.Cases = intPointer(100)
		base.Seed = intPointer(1)
		return base
	}
	if match := rulePageBoundPattern.FindStringSubmatch(lower); match != nil {
		input := "score"
		if strings.Contains(lower, "page") {
			input = "page"
		}
		base.Kind = "contract-generated"
		base.Post = "result >= " + match[1]
		base.Domain = ruleDomain(fmt.Sprintf(`{%q:{"min":0,"max":200}}`, input))
		base.Cases = intPointer(100)
		base.Seed = intPointer(1)
		return base
	}
	if match := ruleLengthPattern.FindStringSubmatch(lower); match != nil {
		limit := match[1]
		if limit == "" {
			limit = match[2]
		}
		base.Kind = "contract-generated"
		base.Post = "length(result) <= " + limit
		base.Domain = `{"name":{"type":"string","alphabet":"abc XYZ-_","minLength":0,"maxLength":80}}`
		base.Cases = intPointer(100)
		base.Seed = intPointer(1)
		return base
	}
	if strings.Contains(lower, "sorted(result)") || strings.Contains(lower, "always sorted") {
		base.Kind = "contract-generated"
		base.Post = "sorted(result)"
		base.Domain = `{"items":{"type":"array","items":{"min":-5,"max":20},"minLength":0,"maxLength":6}}`
		base.Cases = intPointer(100)
		base.Seed = intPointer(1)
		return base
	}
	if match := ruleForbiddenPattern.FindStringSubmatch(clean); match != nil {
		switch strings.ToLower(match[1]) {
		case "rule", "operation", "result", "text":
		default:
			base.Pattern = match[1]
		}
	}
	return base
}

func formatRuleNumber(value float64) string {
	return strconv.FormatFloat(value, 'f', -1, 64)
}

// ruleProposalSchema is the JSON schema for the structured rule
// object, shared by structured output and the agent tools.
func ruleProposalSchema() map[string]any {
	stringField := map[string]any{"type": "string"}
	return map[string]any{
		"type":        "object",
		"description": "Structured rule for file .codecelot/rules: text plus how it is checked. Contract kinds carry pre/post/invariant expressions and a domain JSON object naming each input's range or values. contract-proof first translates a simple pure JavaScript/TypeScript/Vue body for Z3 (proof checked, code subset); model is the optional stated result model for the fallback model proof plus drift guard. language optionally scopes the rule to javascript/typescript/vue/python/go/rust; type promises that language cannot express (uint in JavaScript) are definition errors.",
		"properties": map[string]any{
			"text": stringField, "kind": stringField, "pattern": stringField,
			"pre": stringField, "post": stringField, "invariant": stringField,
			"domain": map[string]any{"type": "object"},
			"model":  stringField, "template": stringField, "language": stringField,
			"seed":    map[string]any{"type": "integer"},
			"cases":   map[string]any{"type": "integer"},
			"enabled": map[string]any{"type": "boolean"},
		},
		"required":             []string{"text", "kind"},
		"additionalProperties": false,
	}
}

// ruleProposalFromArgs reads the rule object (or plain newCode) out
// of agent tool arguments.
func ruleProposalFromArgs(args map[string]any, newCode string) *ruleProposal {
	if raw, ok := args["rule"]; ok && raw != nil {
		encoded, err := json.Marshal(raw)
		if err == nil {
			var rule ruleProposal
			if json.Unmarshal(encoded, &rule) == nil {
				return normalizeRuleProposal(&rule, newCode)
			}
		}
	}
	return ruleProposalFromText(newCode)
}
