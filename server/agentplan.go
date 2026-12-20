package main

// Agent plan and verification state, shared by the direct API loop and
// the harness MCP route. The plan is server state, not model memory:
// set_plan records every part of the request, update_plan closes items
// only with evidence, and edits/verifications are sequenced here so a
// final answer can be checked against what actually happened. A model
// claiming "done" is not evidence; a check that ran after the last
// edit and passed is.

import (
	"fmt"
	"strings"
	"sync"
)

type planItem struct {
	ID       string `json:"id"`
	Text     string `json:"text"`
	Status   string `json:"status"` // todo, doing, done, blocked
	Evidence string `json:"evidence,omitempty"`
}

type agentWorkState struct {
	plan          []planItem
	seq           int64
	lastEditSeq   int64
	lastVerifySeq int64
	verifySummary string
	verifyFailed  string
	edits         int
}

var agentWork = struct {
	sync.Mutex
	byProject map[string]*agentWorkState
}{byProject: map[string]*agentWorkState{}}

func workState(project string) *agentWorkState {
	agentWork.Lock()
	defer agentWork.Unlock()
	state := agentWork.byProject[project]
	if state == nil {
		state = &agentWorkState{}
		agentWork.byProject[project] = state
	}
	return state
}

// resetAgentWork clears one project's plan/verification state. A new
// direct turn resets it so last turn's evidence cannot bless this one.
func resetAgentWork(project string) {
	agentWork.Lock()
	defer agentWork.Unlock()
	delete(agentWork.byProject, project)
}

// setAgentPlan replaces the plan. Items arrive as strings or
// {id, text} objects; ids default to 1, 2, 3...
func setAgentPlan(project string, raw any) ([]planItem, error) {
	list, ok := raw.([]any)
	if !ok || len(list) == 0 {
		return nil, fmt.Errorf("set_plan needs items: a non-empty list naming every part of the request, one item per part")
	}
	if len(list) > 30 {
		return nil, fmt.Errorf("set_plan takes at most 30 items; group small steps")
	}
	items := []planItem{}
	seen := map[string]bool{}
	for index, entry := range list {
		item := planItem{ID: fmt.Sprintf("%d", index+1), Status: "todo"}
		switch value := entry.(type) {
		case string:
			item.Text = strings.TrimSpace(value)
		case map[string]any:
			item.Text = strings.TrimSpace(fmt.Sprint(value["text"]))
			if id := strings.TrimSpace(fmt.Sprint(value["id"])); id != "" && id != "<nil>" {
				item.ID = id
			}
		}
		if item.Text == "" || item.Text == "<nil>" {
			return nil, fmt.Errorf("set_plan item %d has no text", index+1)
		}
		if seen[item.ID] {
			return nil, fmt.Errorf("set_plan item id %q is used twice", item.ID)
		}
		seen[item.ID] = true
		items = append(items, item)
	}
	state := workState(project)
	agentWork.Lock()
	state.plan = items
	agentWork.Unlock()
	return items, nil
}

// updateAgentPlan moves one item. Done needs evidence naming what
// proves it (a check that ran, a file, observed behaviour); blocked
// needs the blocker. Ticking a box with no evidence is refused.
func updateAgentPlan(project, id, status, evidence string) ([]planItem, error) {
	status = strings.ToLower(strings.TrimSpace(status))
	if status != "todo" && status != "doing" && status != "done" && status != "blocked" {
		return nil, fmt.Errorf("update_plan status must be todo, doing, done, or blocked")
	}
	if (status == "done" || status == "blocked") && strings.TrimSpace(evidence) == "" {
		return nil, fmt.Errorf("update_plan %s needs evidence: name the check that ran and its result, or the exact blocker", status)
	}
	state := workState(project)
	agentWork.Lock()
	defer agentWork.Unlock()
	if len(state.plan) == 0 {
		return nil, fmt.Errorf("no plan yet; call set_plan first, one item per part of the request")
	}
	for index := range state.plan {
		if state.plan[index].ID == id {
			state.plan[index].Status = status
			if evidence != "" {
				state.plan[index].Evidence = evidence
			}
			return append([]planItem{}, state.plan...), nil
		}
	}
	return nil, fmt.Errorf("no plan item %q; ids are %s", id, planIDs(state.plan))
}

func planIDs(items []planItem) string {
	ids := []string{}
	for _, item := range items {
		ids = append(ids, item.ID)
	}
	return strings.Join(ids, ", ")
}

func agentPlan(project string) []planItem {
	state := workState(project)
	agentWork.Lock()
	defer agentWork.Unlock()
	return append([]planItem{}, state.plan...)
}

// openPlanItems names items not done, for the completion gate.
func openPlanItems(project string) []planItem {
	open := []planItem{}
	for _, item := range agentPlan(project) {
		if item.Status != "done" {
			open = append(open, item)
		}
	}
	return open
}

// recordAgentEdit sequences one applied edit.
func recordAgentEdit(project string) {
	state := workState(project)
	agentWork.Lock()
	state.seq++
	state.lastEditSeq = state.seq
	state.edits++
	agentWork.Unlock()
}

// verificationTools are the tools whose passing result counts as
// evidence after an edit. proof_obligation only exports, so it is not
// one; a started-but-unfinished process is not one either.
var verificationTools = map[string]bool{
	"run_tests": true, "run_native_tests": true, "check_rules": true,
	"run_chain": true, "run_command": true, "run_terminal_command": true,
	"monitor_health": true,
}

// checkPassed reads a check result honestly: any failed/unchecked
// count, a non-zero exit, ok=false, a dead monitor, or an unfinished
// process means the check did not pass. Zero tests/rules is no
// evidence at all, not a pass.
func checkPassed(name string, result readToolResult) (bool, string) {
	data, _ := result.Data.(map[string]any)
	number := func(key string) (float64, bool) {
		value, ok := data[key].(float64)
		return value, ok
	}
	if failed, ok := number("failed"); ok && failed > 0 {
		return false, fmt.Sprintf("%v failed", failed)
	}
	if unchecked, ok := number("unchecked"); ok && unchecked > 0 {
		return false, fmt.Sprintf("%v unchecked", unchecked)
	}
	if total, ok := number("total"); ok && total == 0 {
		return false, "nothing was checked (0 total)"
	}
	if exit, ok := number("exitCode"); ok && exit != 0 {
		return false, fmt.Sprintf("exit code %v", exit)
	}
	if okValue, present := data["ok"].(bool); present && !okValue {
		return false, "reported not ok"
	}
	if name == "monitor_health" {
		if up, _ := data["up"].(bool); !up {
			return false, "app not answering"
		}
	}
	if process, ok := data["process"].(map[string]any); ok {
		if finished, _ := data["finished"].(bool); !finished {
			return false, "process still running; wait for it or check monitor_health"
		}
		if exit, ok := process["exitCode"].(float64); ok && exit != 0 {
			return false, fmt.Sprintf("exit code %v", exit)
		}
		if status, _ := process["status"].(string); status == "failed" || status == "error" {
			return false, "process " + status
		}
	}
	return true, ""
}

// recordAgentVerify sequences one check tool result. Only a passing
// check after the last edit counts as verification.
func recordAgentVerify(project, name string, result readToolResult) {
	if !verificationTools[name] {
		return
	}
	passed, why := checkPassed(name, result)
	state := workState(project)
	agentWork.Lock()
	state.seq++
	if passed {
		state.lastVerifySeq = state.seq
		state.verifySummary = name + ": " + result.Summary
		state.verifyFailed = ""
	} else {
		state.verifyFailed = name + ": " + result.Summary + " (" + why + ")"
	}
	agentWork.Unlock()
}

// workReport is the completion evidence for one project: plan, edits,
// and whether a passing check ran after the last edit.
type workReport struct {
	Plan          []planItem `json:"plan,omitempty"`
	OpenItems     []planItem `json:"openItems,omitempty"`
	Edits         int        `json:"edits"`
	Verified      bool       `json:"verified"`
	VerifySummary string     `json:"verifySummary,omitempty"`
	VerifyFailed  string     `json:"verifyFailed,omitempty"`
	Problems      []string   `json:"problems,omitempty"`
}

func agentWorkReport(project string) workReport {
	state := workState(project)
	agentWork.Lock()
	report := workReport{
		Plan: append([]planItem{}, state.plan...), Edits: state.edits,
		VerifySummary: state.verifySummary, VerifyFailed: state.verifyFailed,
	}
	verified := state.edits == 0 || state.lastVerifySeq > state.lastEditSeq
	agentWork.Unlock()
	report.Verified = verified && report.VerifyFailed == ""
	for _, item := range report.Plan {
		if item.Status != "done" {
			report.OpenItems = append(report.OpenItems, item)
		}
	}
	if report.Edits > 0 && len(report.Plan) == 0 {
		report.Problems = append(report.Problems,
			"no plan was set: call set_plan with one item per part of the request, then update_plan each item done with evidence")
	}
	for _, item := range report.OpenItems {
		report.Problems = append(report.Problems,
			fmt.Sprintf("plan item %s is %s, not done: %s", item.ID, item.Status, item.Text))
	}
	if report.Edits > 0 && !verified {
		report.Problems = append(report.Problems,
			"no passing check ran after the last edit: run run_tests, run_native_tests, check_rules, or the app/command that proves the work, fix failures, and only then finish")
	}
	if report.VerifyFailed != "" {
		report.Problems = append(report.Problems,
			"the last check did not pass: "+report.VerifyFailed)
	}
	return report
}

// planSummaryLine is the one-line plan state tool results carry, so
// every result reminds the model what remains.
func planSummaryLine(project string) string {
	report := agentWorkReport(project)
	if len(report.Plan) == 0 {
		return "No plan set. Call set_plan first: one item per part of the request."
	}
	done := len(report.Plan) - len(report.OpenItems)
	line := fmt.Sprintf("Plan: %d/%d done.", done, len(report.Plan))
	if len(report.OpenItems) > 0 {
		next := report.OpenItems[0]
		line += fmt.Sprintf(" Next open: %s. %s", next.ID, next.Text)
	}
	if report.Edits > 0 && !report.Verified {
		line += " Not verified yet: a passing check must run after the last edit before you finish."
	}
	return line
}
