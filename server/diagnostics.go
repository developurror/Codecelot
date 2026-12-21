package main

// Diagnostic mode: GET /api/agent/diagnostics, enabled only with
// CODECELOT_AGENT_DIAGNOSTICS=1. Reports where the agent loop's
// tokens go (per prefix component), real error rates (usage ledger
// + in-memory tool/turn counters since server start), and an
// ablation table: what each component costs per round and what
// removing it would save, with the reliability risk stated plainly.
// Ablation token numbers are computed live from the real prefix
// pieces; reliability notes cite the A/B simulation, not a guess
// dressed as measurement. Prices default to Muse Spark standard
// ($1.25/$4.25/$0.15 per 1M) and are query-overridable.

import (
	"encoding/json"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// In-memory reliability counters since server start. Counts only,
// no prompt/code text. Reset on restart; the usage ledger is the
// durable record for provider calls.
var diagCounters = struct {
	sync.Mutex
	toolCalls   map[string]int
	toolErrors  map[string]int
	gateBounces int
	verified    int
	incomplete  int
}{toolCalls: map[string]int{}, toolErrors: map[string]int{}}

func diagRecordTool(name string, failed bool) {
	diagCounters.Lock()
	defer diagCounters.Unlock()
	diagCounters.toolCalls[name]++
	if failed {
		diagCounters.toolErrors[name]++
	}
}

func diagRecordTurn(outcome string) {
	diagCounters.Lock()
	defer diagCounters.Unlock()
	switch outcome {
	case "gate-bounce":
		diagCounters.gateBounces++
	case "verified":
		diagCounters.verified++
	case "incomplete":
		diagCounters.incomplete++
	}
}

func diagnosticsEnabled() bool {
	return os.Getenv("CODECELOT_AGENT_DIAGNOSTICS") == "1"
}

type diagComponent struct {
	Name         string  `json:"name"`
	Chars        int     `json:"chars"`
	EstTokens    int     `json:"estTokens"`
	SharePercent float64 `json:"sharePercent"`
	RoundsTokens int     `json:"roundsTokens"` // resent every round
}

type diagAblation struct {
	Variant      string  `json:"variant"`
	PrefixTokens int     `json:"prefixTokensPerRound"`
	DeltaPercent float64 `json:"deltaPercentVsCurrent"`
	Reliability  string  `json:"reliabilityNote"`
	Risk         string  `json:"risk"` // low, medium, high
	Evidence     string  `json:"evidence"`
}

func estTokens(chars int) int { return (chars + 3) / 4 }

// prefixComponents measures the real per-round prefix pieces for a
// hint: system contract, bundled skills (distilled/filtered as the
// loop sends them), tool definitions, and the context/history caps.
func prefixComponents(hint string) []diagComponent {
	toolsJSON, _ := json.Marshal(directToolDefinitionsFor(relevantToolNames(hint)))
	skills := relevantSkillTextBundled("codecelot", bundledCodecelotSkill, hint, true, true)
	if hintHas(strings.ToLower(hint), "rule", "proof", "law", "performance", "slow") {
		skills += relevantSkillTextBundled("rule", bundledRuleSkill, hint, true, true)
	}
	if tddRelevant(hint) {
		skills += relevantSkillTextBundled("tdd", bundledTDDSkill, hint, true, true)
	}
	if teacherRelevant(hint) {
		skills += bundledTeacherSkill
	}
	parts := []struct {
		name  string
		chars int
	}{
		{"system", len(systemPromptForMode(hint, true))},
		{"skills", len(skills)},
		{"tools", len(toolsJSON)},
		{"context-cap", 7000},
		{"history-cap", 9000},
	}
	total := 0
	for _, part := range parts {
		total += part.chars
	}
	out := []diagComponent{}
	for _, part := range parts {
		share := 0.0
		if total > 0 {
			share = float64(part.chars) * 100 / float64(total)
		}
		out = append(out, diagComponent{
			Name: part.name, Chars: part.chars, EstTokens: estTokens(part.chars),
			SharePercent: share,
		})
	}
	return out
}

func prefixTokens(components []diagComponent) int {
	total := 0
	for _, component := range components {
		total += component.EstTokens
	}
	return total
}

// ablationTable computes variant prefix sizes live. Reliability
// notes are qualitative with their evidence named; the A/B test
// (agentab_test.go) is the measured reliability anchor.
func ablationTable(hint string, current int) []diagAblation {
	allTools, _ := json.Marshal(directToolDefinitions())
	coreTools, _ := json.Marshal(directToolDefinitionsFor(coreToolNames))
	hintTools, _ := json.Marshal(directToolDefinitionsFor(relevantToolNames(hint)))
	distilled := relevantSkillTextBundled("codecelot", bundledCodecelotSkill, hint, true, true)
	fullSkill := relevantSkillText("codecelot", bundledCodecelotSkill, hint, true)
	system := len(systemPromptForMode(hint, true))
	caps := estTokens(7000 + 9000)
	variant := func(name string, chars int, note, risk, evidence string) diagAblation {
		tokens := estTokens(chars) + caps
		delta := 0.0
		if current > 0 {
			delta = float64(tokens-current) * 100 / float64(current)
		}
		return diagAblation{Variant: name, PrefixTokens: tokens,
			DeltaPercent: delta, Reliability: note, Risk: risk, Evidence: evidence}
	}
	return []diagAblation{
		variant("current (distilled skills, lazy tools)", system+len(distilled)+len(hintTools),
			"Baseline. A/B: 1 turn, 0 false-done, verified.", "low", "TestTodoPromptWithAndWithoutCodecelotLoop"),
		variant("all tools offered", system+len(distilled)+len(allTools),
			"No discovery round needed; more dilution for weak models.", "low", "tool JSON measured live"),
		variant("core tools only, no find_tools", system+len(distilled)+len(coreTools),
			"Git/graph/proof tools unreachable; tasks needing them stall or fake it.", "high", "toolGroups coverage test"),
		variant("full filtered skill (no distillation)", system+len(fullSkill)+len(hintTools),
			"More contract detail; core contract identical.", "low", "TestDistilledBundledSkill"),
		variant("no bundled skills", system+len(hintTools),
			"Loses finishing/inspect/change contract; gate still catches false done, more bounces.", "medium", "agentgate tests"),
		variant("plain-chat system (proposal JSON)", len(systemPromptFor(hint))+len(distilled)+len(hintTools),
			"Shape tool turns never emit; pure prefix weight.", "low", "systemPromptForMode"),
		variant("no loop at all (plain chat)", len(systemPromptFor(hint)),
			"A/B: 3 user turns, 2 false-done claims, user verifies by hand.", "high", "TestTodoPromptWithAndWithoutCodecelotLoop"),
	}
}

func (config serverConfig) handleAgentDiagnostics(response http.ResponseWriter, request *http.Request) {
	if !diagnosticsEnabled() {
		writeError(response, http.StatusNotFound, errDiagnosticsOff)
		return
	}
	query := request.URL.Query()
	hint := query.Get("hint")
	if hint == "" {
		hint = "fix the todo app: adding works but edit delete and mark done do not"
	}
	rounds := 10
	if value, err := strconv.Atoi(query.Get("rounds")); err == nil && value > 0 && value <= 50 {
		rounds = value
	}
	price := func(name string, fallback float64) float64 {
		if value, err := strconv.ParseFloat(query.Get(name), 64); err == nil && value >= 0 {
			return value
		}
		return fallback
	}
	inputPrice := price("inputPrice", 1.25)
	cachedPrice := price("cachedPrice", 0.15)

	components := prefixComponents(hint)
	for index := range components {
		components[index].RoundsTokens = components[index].EstTokens * rounds
	}
	current := prefixTokens(components)

	// Real error rates: usage ledger (today) + counters since start.
	entries := config.loadUsageEntries(time.Now().UTC())
	requests, failures, input, cached := 0, 0, 0, 0
	for _, entry := range entries {
		requests++
		if !entry.OK {
			failures++
		}
		input += entry.InputTokens
		cached += entry.CachedInputTokens
	}
	diagCounters.Lock()
	toolCalls := map[string]int{}
	toolErrors := map[string]int{}
	totalCalls, totalErrors := 0, 0
	for name, count := range diagCounters.toolCalls {
		toolCalls[name] = count
		totalCalls += count
	}
	for name, count := range diagCounters.toolErrors {
		toolErrors[name] = count
		totalErrors += count
	}
	bounces, verified, incomplete := diagCounters.gateBounces, diagCounters.verified, diagCounters.incomplete
	diagCounters.Unlock()
	type toolRate struct {
		Tool      string  `json:"tool"`
		Calls     int     `json:"calls"`
		Errors    int     `json:"errors"`
		ErrorRate float64 `json:"errorRate"`
	}
	rates := []toolRate{}
	for name, calls := range toolCalls {
		rate := 0.0
		if calls > 0 {
			rate = float64(toolErrors[name]) / float64(calls)
		}
		rates = append(rates, toolRate{name, calls, toolErrors[name], rate})
	}
	sort.Slice(rates, func(i, j int) bool { return rates[i].Calls > rates[j].Calls })

	rate := func(part, whole int) float64 {
		if whole == 0 {
			return 0
		}
		return float64(part) / float64(whole)
	}
	writeJSON(response, http.StatusOK, map[string]any{
		"hint": hint, "rounds": rounds,
		"components": components, "prefixTokensPerRound": current,
		"prefixTokensRounds": current * rounds,
		"cost": map[string]any{
			"inputPricePer1M": inputPrice, "cachedPricePer1M": cachedPrice,
			"uncachedRoundsUSD": float64(current*rounds) * inputPrice / 1e6,
			// 80% of the resent prefix served from cache after round 1.
			"cached80RoundsUSD": float64(current)*inputPrice/1e6 +
				float64(current*(rounds-1))*(0.2*inputPrice+0.8*cachedPrice)/1e6,
			"note": "prefix only; tool results, output, and context beyond caps excluded",
		},
		"usage": map[string]any{
			"requests": requests, "failures": failures,
			"errorRate":   rate(failures, requests),
			"inputTokens": input, "cachedInputTokens": cached,
			"cacheHitRate": rate(cached, input),
		},
		"reliability": map[string]any{
			"toolCalls": totalCalls, "toolErrors": totalErrors,
			"toolErrorRate": rate(totalErrors, totalCalls),
			"tools":         rates, "gateBounces": bounces,
			"verifiedTurns": verified, "incompleteTurns": incomplete,
			"note": "counters since server start; ledger usage is durable",
			"alreadyDone": func() map[string]any {
				project := query.Get("project")
				if project == "" {
					return map[string]any{"checked": false,
						"note": "pass ?project= to detect verified-but-stuck state"}
				}
				done, why := alreadyDone(project)
				report := agentWorkReport(project)
				diagnosis := "not already done"
				if done && len(report.OpenItems) > 0 {
					diagnosis = "stuck after success: verified, plan bookkeeping open; close items, do not re-check"
				} else if done {
					diagnosis = "already done and plan closed; turn should end"
				}
				return map[string]any{"checked": true, "alreadyDone": done,
					"why": why, "openItems": len(report.OpenItems),
					"verified": report.Verified, "diagnosis": diagnosis}
			}(),
		},
		"ablation": ablationTable(hint, current),
	})
}

var errDiagnosticsOff = &diagnosticsOffError{}

type diagnosticsOffError struct{}

func (*diagnosticsOffError) Error() string {
	return "diagnostic mode is off; set CODECELOT_AGENT_DIAGNOSTICS=1"
}
