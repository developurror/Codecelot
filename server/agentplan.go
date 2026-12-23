package main

// Agent plan and verification state, shared by the direct API loop and
// the harness MCP route. The plan is server state, not model memory:
// set_plan records every part of the request, update_plan closes items
// only with evidence, and edits/verifications are sequenced here so a
// final answer can be checked against what actually happened. A model
// claiming "done" is not evidence; a check that ran after the last
// edit and passed is.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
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
	// checkFailures counts consecutive failures per check tool with
	// no edit between them; failEdits is the edit count at the last
	// failure. Re-running the same failing check unchanged is the
	// thrash loop (run_tests import.meta, node --test, native
	// custom...) that burned rounds and tokens without new evidence.
	checkFailures map[string]int
	failEdits     map[string]int
	// autoVerifyEdits is the edit count at the last server-run
	// verify_app attempt (-1 = never). Auto-verify runs once per
	// edit sequence; a new edit re-arms it, an unchanged repeat
	// would be the thrash it exists to stop.
	autoVerifyEdits int
	// permissionDenied is the server-recorded refusal (user denied
	// an Ask prompt, or the table denies the class). It makes the
	// blocked item terminal: the gate must not bounce a final
	// answer that names the blocker back for another try at the
	// refused operation.
	permissionDenied      string
	permissionDeniedClass string
	// appliedProposalKeys dedupes UI proposal-accept sync: the same
	// accepted proposal resent on every Continue records one edit,
	// not a fresh unverified edit each time.
	appliedProposalKeys map[string]bool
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
		state = &agentWorkState{autoVerifyEdits: -1}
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

// recordPermissionDenied remembers a permission refusal for the gate.
func recordPermissionDenied(project, class, detail string) {
	if project == "" {
		return
	}
	state := workState(project)
	agentWork.Lock()
	state.permissionDenied = detail
	state.permissionDeniedClass = class
	agentWork.Unlock()
}

// clearPermissionDenied drops the recorded refusal when the user
// later approves the same class: the blocker is gone, so the gate
// treats open items normally again.
func clearPermissionDenied(project, class string) {
	state := workState(project)
	agentWork.Lock()
	if state.permissionDeniedClass == class {
		state.permissionDenied = ""
		state.permissionDeniedClass = ""
	}
	agentWork.Unlock()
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
			for _, key := range []string{"text", "title", "name", "task"} {
				if text, ok := value[key].(string); ok && strings.TrimSpace(text) != "" {
					item.Text = strings.TrimSpace(text)
					break
				}
			}
			if id := strings.TrimSpace(fmt.Sprint(value["id"])); id != "" && id != "<nil>" {
				item.ID = id
			}
		}
		if item.Text == "" || item.Text == "<nil>" {
			continue // drop empty items instead of failing whole plan
		}
		if seen[item.ID] {
			return nil, fmt.Errorf("set_plan item id %q is used twice", item.ID)
		}
		seen[item.ID] = true
		items = append(items, item)
	}
	if len(items) == 0 {
		return nil, fmt.Errorf("set_plan needs at least one item with text")
	}
	state := workState(project)
	agentWork.Lock()
	defer agentWork.Unlock()
	// Duplicate set_plan with identical items keeps recorded
	// progress instead of resetting done items to todo. Weak
	// models re-emit the plan mid-task; resetting it manufactures
	// open work and extra rounds.
	if len(state.plan) == len(items) {
		same := true
		for index := range items {
			if state.plan[index].ID != items[index].ID ||
				state.plan[index].Text != items[index].Text {
				same = false
				break
			}
		}
		if same {
			return append([]planItem{}, state.plan...), nil
		}
	}
	state.plan = items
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

// verifyPlanItem reports whether a plan item is the verification
// step itself (verify/test/check the app), as opposed to building
// a part of it.
func verifyPlanItem(item planItem) bool {
	lower := strings.ToLower(item.Text)
	for _, keyword := range []string{"verify", "test suite", "run tests",
		"crud", "smoke", "health", "functionality", "app works",
		"check the app", "check it works", "end to end", "end-to-end"} {
		if strings.Contains(lower, keyword) {
			return true
		}
	}
	return false
}

// planVerifyOpen reports an open verification item.
func planVerifyOpen(project string) bool {
	for _, item := range openPlanItems(project) {
		if verifyPlanItem(item) {
			return true
		}
	}
	return false
}

// onlyVerifyOpen reports every open item is verification: the work
// is built, only proof remains. That is when the server runs
// verify_app itself instead of spending model rounds guessing
// which check fits (run_native_tests with no suite, run_tests on
// a server file, ...).
func onlyVerifyOpen(project string) bool {
	open := openPlanItems(project)
	if len(open) == 0 {
		return false
	}
	for _, item := range open {
		if !verifyPlanItem(item) {
			return false
		}
	}
	return true
}

// claimAutoVerify reserves the one auto-verify attempt for the
// current edit sequence. False means it already ran unchanged.
func claimAutoVerify(project string) bool {
	state := workState(project)
	agentWork.Lock()
	defer agentWork.Unlock()
	if state.autoVerifyEdits == state.edits {
		return false
	}
	state.autoVerifyEdits = state.edits
	return true
}

// releaseAutoVerify undoes a claim when auto-verify could not run
// at all, so a later trigger (app started by hand) can still try.
func releaseAutoVerify(project string) {
	state := workState(project)
	agentWork.Lock()
	defer agentWork.Unlock()
	if state.autoVerifyEdits == state.edits {
		state.autoVerifyEdits = -1
	}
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
	"monitor_health": true, "verify_app": true,
}

// resultAlreadyRunning reports a run_command that reused a live
// process. That neither passes nor fails verification: the process
// may serve code from before the last edit.
func resultAlreadyRunning(result readToolResult) bool {
	data, _ := result.Data.(map[string]any)
	already, _ := data["alreadyRunning"].(bool)
	return already
}

// checkPassed reads a check result honestly: any failed/unchecked
// count, a non-zero exit, ok=false, a dead monitor, or an unfinished
// process means the check did not pass. Zero tests/rules is no
// evidence at all, not a pass.
func checkPassed(name string, result readToolResult) (bool, string) {
	data, _ := result.Data.(map[string]any)
	// Results arrive both as decoded JSON (float64) and built in Go
	// (int status codes), so accept either shape.
	number := func(key string) (float64, bool) {
		switch value := data[key].(type) {
		case float64:
			return value, true
		case int:
			return float64(value), true
		case int64:
			return float64(value), true
		}
		return 0, false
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
	// argv terminal results carry the sidecar's "code", not exitCode:
	// a failing argv command must not count as verification.
	if code, ok := number("code"); ok && code != 0 {
		return false, fmt.Sprintf("exit code %v", code)
	}
	if okValue, present := data["ok"].(bool); present && !okValue {
		return false, "reported not ok"
	}
	if name == "monitor_health" || name == "verify_app" {
		if up, _ := data["up"].(bool); !up {
			return false, "app not answering"
		}
		// Answering with a server error is not a passing check, even
		// though the monitor counts any HTTP reply as "up".
		if status, ok := number("status"); ok && status >= 500 {
			return false, fmt.Sprintf("app answered HTTP %v", status)
		}
	}
	if name == "verify_app" {
		if checked, _ := data["crudChecked"].(bool); checked {
			if passed, _ := data["crudPassed"].(bool); !passed {
				return false, "CRUD smoke did not pass (see steps)"
			}
		} else if status, ok := number("status"); ok && status >= 400 {
			// Health-only verify (crud=false): a 404 root is the whole
			// evidence, and it does not prove the app serves.
			return false, fmt.Sprintf("app answered HTTP %v", status)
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
// check after the last edit counts as verification. It returns how
// many times this check has now failed with no edit between.
func recordAgentVerify(project, name string, result readToolResult) int {
	if !verificationTools[name] || resultAlreadyRunning(result) {
		return 0
	}
	passed, why := checkPassed(name, result)
	state := workState(project)
	agentWork.Lock()
	defer agentWork.Unlock()
	state.seq++
	if state.checkFailures == nil {
		state.checkFailures = map[string]int{}
		state.failEdits = map[string]int{}
	}
	if passed {
		state.lastVerifySeq = state.seq
		state.verifySummary = name + ": " + result.Summary
		state.verifyFailed = ""
		delete(state.checkFailures, name)
		return 0
	}
	state.verifyFailed = name + ": " + result.Summary + " (" + why + ")"
	if state.failEdits[name] == state.edits {
		state.checkFailures[name]++
	} else {
		state.checkFailures[name] = 1
		state.failEdits[name] = state.edits
	}
	return state.checkFailures[name]
}

// checkThrashBlocked reports whether re-running this check now would
// repeat a failure twice seen with no edit since. The caller refuses
// with guidance instead of spending another round on it.
func checkThrashBlocked(project, name string) bool {
	// run_command/run_terminal_command also start apps and probe
	// routes, so they are never blocked here; identical repeats
	// are already refused by the loop's repeat counter.
	if !verificationTools[name] || name == "run_command" || name == "run_terminal_command" {
		return false
	}
	state := workState(project)
	agentWork.Lock()
	defer agentWork.Unlock()
	return state.checkFailures[name] >= 2 && state.failEdits[name] == state.edits
}

// workReport is the completion evidence for one project: plan, edits,
// and whether a passing check ran after the last edit.
type workReport struct {
	Plan           []planItem `json:"plan,omitempty"`
	OpenItems      []planItem `json:"openItems,omitempty"`
	Edits          int        `json:"edits"`
	Verified       bool       `json:"verified"`
	VerifySummary  string     `json:"verifySummary,omitempty"`
	VerifyFailed   string     `json:"verifyFailed,omitempty"`
	AlreadyDone    bool       `json:"alreadyDone,omitempty"`
	AlreadyDoneWhy string     `json:"alreadyDoneWhy,omitempty"`
	PermissionDenied string   `json:"permissionDenied,omitempty"`
	Problems       []string   `json:"problems,omitempty"`
}

func agentWorkReport(project string) workReport {
	state := workState(project)
	agentWork.Lock()
	report := workReport{
		Plan: append([]planItem{}, state.plan...), Edits: state.edits,
		VerifySummary: state.verifySummary, VerifyFailed: state.verifyFailed,
		PermissionDenied: state.permissionDenied,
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
		if item.Status == "blocked" && report.PermissionDenied != "" {
			continue // refused by the user; retrying is not finishing
		}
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
	if done, why := alreadyDoneState(report); done {
		report.AlreadyDone, report.AlreadyDoneWhy = true, why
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
	if report.PermissionDenied != "" {
		line += " Blocked by permission denial: " + report.PermissionDenied +
			" — do not retry it or find another route; report the blocker."
	}
	if report.Edits > 0 && !report.Verified {
		line += " Not verified yet: a passing check must run after the last edit before you finish."
		if onlyVerifyOpen(project) {
			line += " Only verification remains: the server auto-runs verify_app; " +
				"if it could not, call verify_app on the app URL yourself. " +
				"Do not cycle run_native_tests/run_tests unless a suite was detected."
		}
	}
	return line
}

// verifyGuidance names the one check that fits this project, from
// its files, so a weak model stops cycling through run_tests /
// node --test / run_native_tests guessing. Native suite first (the
// project's own runner), then start-script + monitor for apps with
// no suite, then Codecelot block tests.
func verifyGuidance(projectRoot, failedTool string) string {
	if suites := detectNativeSuites(projectRoot); len(suites) > 0 && failedTool != "run_native_tests" {
		return "use run_native_tests with no command argument (detected " +
			suites[0].Label + "); do not guess a runner"
	}
	if raw, err := os.ReadFile(filepath.Join(projectRoot, "package.json")); err == nil {
		var pkg struct {
			Scripts map[string]string `json:"scripts"`
		}
		if json.Unmarshal(raw, &pkg) == nil {
			if pkg.Scripts["test"] != "" && failedTool != "run_command" {
				return "use run_command with script \"test\" (the project's own test script)"
			}
			if pkg.Scripts["start"] != "" {
				return "start the app with run_command script \"start\", then verify_app on its localhost URL " +
					"(deterministic health + CRUD smoke); a server file failing inside run_tests " +
					"(import.meta/module errors) means run_tests is the wrong check for it, not that the app is broken"
			}
		}
	}
	return "fix the named failure first, or verify by running the app/command that exercises the change; " +
		"do not re-run the same failing check unchanged"
}
