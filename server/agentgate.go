package main

// Completion gate helpers for the direct agent loop: a final answer is
// checked against recorded plan/edit/verification state before the
// turn ends. Weak models claim done early; the gate sends them back
// with the open items named, and an honest incomplete note replaces
// the claim when they still cannot finish.

import (
	"encoding/json"
	"regexp"
	"sort"
	"strings"
)

var doneClaimPattern = regexp.MustCompile(`(?i)\b(done|complete|completed|finished|fixed|implemented|all set|ready to use|works now)\b`)
var taskVerbPattern = regexp.MustCompile(`(?i)\b(build|fix|add|implement|create|make|update|change|remove|delete|edit|write|turn|convert|refactor|wire|connect|repair|finish|complete)\b`)

// claimsDone reports a completion claim, ignoring negated forms.
func claimsDone(reply string) bool {
	lower := strings.ToLower(reply)
	for _, match := range doneClaimPattern.FindAllStringIndex(lower, -1) {
		before := lower[max(0, match[0]-24):match[0]]
		if strings.Contains(before, "not ") || strings.Contains(before, "n't ") ||
			strings.Contains(before, "never ") || strings.Contains(before, "isn't") {
			continue
		}
		return true
	}
	return false
}

// taskLikeRequest reports whether the last user message asks for work
// to be done, as opposed to a question.
func taskLikeRequest(messages []chatMessage) bool {
	for index := len(messages) - 1; index >= 0; index-- {
		if messages[index].Role == "user" {
			return taskVerbPattern.MatchString(messages[index].Content)
		}
	}
	return false
}

// replyCutOff reports a provider reply ended by output limits
// (finish_reason length, or a Responses incomplete status), which is
// not a finished answer.
func replyCutOff(data []byte) bool {
	var parsed struct {
		Status  string `json:"status"`
		Choices []struct {
			FinishReason string `json:"finish_reason"`
		} `json:"choices"`
	}
	if json.Unmarshal(data, &parsed) != nil {
		return false
	}
	if parsed.Status == "incomplete" {
		return true
	}
	for _, choice := range parsed.Choices {
		if choice.FinishReason == "length" {
			return true
		}
	}
	return false
}

// teacherHandsTurn reports a teacher-mode reply handing the next
// step to the user ("Your turn: ...", as TEACHER.md instructs).
func teacherHandsTurn(reply string) bool {
	return strings.Contains(strings.ToLower(reply), "your turn")
}

// teacherJustDoItPattern: the user explicitly waives the lesson for
// this turn, so the agent may do the work itself (and explain after).
var teacherJustDoItPattern = regexp.MustCompile(`(?i)\b(just do it|do it for me|just show me|show me the (code|answer|solution)|go ahead and (do|fix|apply|make)|apply it for me)\b`)

// teacherJustDoIt reports the last user message waiving teach-first.
func teacherJustDoIt(messages []chatMessage) bool {
	for index := len(messages) - 1; index >= 0; index-- {
		if messages[index].Role == "user" {
			return teacherJustDoItPattern.MatchString(messages[index].Content)
		}
	}
	return false
}

// teacherMutatingTool reports a tool that changes the project (or
// proposes the change). In teach-first turns these are refused: the
// user tries the step first. Read/check tools stay available, so
// inspection and verification are unchanged.
func teacherMutatingTool(name string) bool {
	switch name {
	case "edit_file", "write_file", "delete_file", "apply_change",
		"propose_change", "propose_skill_change", "run_command",
		"run_terminal_command", "install_project", "restore_checkpoint",
		"git_stage", "git_unstage", "git_commit", "git_branch", "git_init":
		return true
	}
	return false
}

// replyAcknowledgesBlocker reports a final answer naming the
// blocker (or a blocked plan item whose evidence does). A denial
// the model ignores while claiming done still bounces; one it
// reports plainly is terminal.
func replyAcknowledgesBlocker(reply string, report workReport) bool {
	lower := strings.ToLower(reply)
	for _, word := range []string{"blocked", "blocker", "denied", "permission"} {
		if strings.Contains(lower, word) {
			return true
		}
	}
	for _, item := range report.Plan {
		if item.Status != "blocked" {
			continue
		}
		evidence := strings.ToLower(item.Evidence)
		if strings.Contains(evidence, "denied") || strings.Contains(evidence, "permission") {
			return true
		}
	}
	return false
}

// permissionBlockedTerminal reports a recorded permission refusal
// that the final answer acknowledges: the turn may end Blocked
// instead of bouncing back to retry the refused operation.
func permissionBlockedTerminal(project, reply string) bool {
	report := agentWorkReport(project)
	return report.PermissionDenied != "" && replyAcknowledgesBlocker(reply, report)
}

// gateProblems lists why a final answer may not end the turn yet.
// In teacher mode a reply that hands the next step to the user may
// end the turn with plan items still open — that pause is the
// lesson, not an unfinished claim — but only when nothing is
// unverified: edits still need a passing check after them, and a
// failed check still bounces.
func gateProblems(project, reply string, proposals int, taskLike, lastToolFailed, teacher bool) []string {
	return gateProblemsRequired(project, reply, proposals, taskLike, lastToolFailed, teacher, false)
}

// gateProblemsRequired adds the auto-fix Ask contract: explanation
// alone is not a fix the user can accept. The turn must surface a
// propose_change proposal card; direct edits do not satisfy Ask.
func gateProblemsRequired(project, reply string, proposals int, taskLike, lastToolFailed, teacher, requireProposal bool) []string {
	report := agentWorkReport(project)
	problems := []string{}
	if teacher && !requireProposal {
		// Teach-first turn (the caller excludes "just do it"): the
		// lesson is the work. A reply handing the step to the user
		// ends the turn even when it mentions "done" (the live
		// failure: "when a todo is checked as done" read as a done
		// claim with no edits, the gate bounced, and the agent did
		// the task itself). Only verification still gates: an
		// unverified edit or a failed check bounces as always.
		for _, problem := range report.Problems {
			if strings.Contains(problem, "no passing check") ||
				strings.Contains(problem, "the last check did not pass") {
				problems = append(problems, problem)
			}
		}
		if !teacherHandsTurn(reply) {
			problems = append(problems,
				"teacher mode: teach one small step first and end with exactly one next action labelled \"Your turn:\" for the user to try; do not do the task for them")
		}
		return problems
	}
	if report.PermissionDenied != "" && replyAcknowledgesBlocker(reply, report) {
		// Blocked is terminal for the refused work. Independent
		// items still open (todo/doing, not blocked) are the only
		// reason to send the model back; unverified edits, the
		// failed denied call, and done-claim wording about the
		// parts that did finish must not bounce it into retrying
		// what the user just refused. The final answer is
		// labelled Blocked, never Verified.
		for _, item := range report.OpenItems {
			if item.Status != "blocked" {
				problems = append(problems,
					"plan item "+item.ID+" is "+item.Status+", not done: "+item.Text+
						" (finish independent items, or mark it blocked with the blocker as evidence)")
			}
		}
		return problems
	}
	if report.AlreadyDone && len(report.OpenItems) > 0 {
		// Stuck after success: the work is verified, only plan
		// bookkeeping remains. Say exactly that so the model closes
		// items instead of re-running checks or editing again.
		problems = append(problems,
			"already done: "+report.AlreadyDoneWhy+
				". Do not edit or re-run checks; update_plan each open item done with the verification evidence, then finish")
	} else if report.Edits > 0 || len(report.Plan) > 0 {
		for _, problem := range report.Problems {
			problems = append(problems, problem)
		}
	}
	if lastToolFailed && claimsDone(reply) && !report.AlreadyDone {
		problems = append(problems,
			"the last tool call failed and nothing succeeded after it; fix that failure or report it plainly instead of claiming done")
	}
	if taskLike && claimsDone(reply) && report.Edits == 0 && proposals == 0 {
		problems = append(problems,
			"you claimed done but made no edits and no proposals this turn; do the work with tools (set_plan first), or say plainly what blocks you")
	}
	if requireProposal && proposals == 0 {
		problems = append(problems,
			"auto-fix Ask mode needs a proposal card the user can Accept: call propose_change with the fix now; an explanation alone, asking permission in prose, or editing directly does not satisfy it")
	}
	if claimsDone(reply) && proposals > 0 && report.Edits == 0 {
		problems = append(problems,
			"proposals are not applied until the user accepts them; do not claim the work is done or applied")
	}
	return problems
}

// maxGateBounces caps completion-check rounds. Each bounce resends
// the whole history and weak models restate the same answer, so
// more bounces burn tokens without improving the result.
const maxGateBounces = 2

// gateProblemsSignature identifies one set of gate problems,
// order-independent, so an identical repeat can stop honestly
// instead of bouncing the model into restating itself.
func gateProblemsSignature(problems []string) string {
	sorted := append([]string{}, problems...)
	sort.Strings(sorted)
	return strings.Join(sorted, "\x00")
}

// shouldGateBounce decides one bounce. Ideal flow is prompt once,
// solution, validate, apply, tests/rules pass, done — so auto-fix
// never bounces for a restatement: Ask (requireProposal) gets one
// prompt and either a card or an honest stop, and auto-fix On
// retries only when a check actually failed. Other turns: never
// for an identical problem set already bounced once, capped total.
func shouldGateBounce(problems []string, lastSignature string, bounces int, requireProposal, autoFix bool) bool {
	if len(problems) == 0 || bounces >= maxGateBounces || requireProposal {
		return false
	}
	if autoFix && !checkFailedProblem(problems) {
		return false
	}
	return gateProblemsSignature(problems) != lastSignature
}

// checkFailedProblem reports a tests/rules/check failure — the
// only auto-fix retry reason. Plan bookkeeping, done-claim
// wording, and a missing proposal stop honestly instead.
func checkFailedProblem(problems []string) bool {
	for _, problem := range problems {
		if strings.Contains(problem, "the last check did not pass") ||
			strings.Contains(problem, "the last tool call failed") {
			return true
		}
	}
	return false
}

// appendToolProposal records a propose_change result once: settled
// proposals (already applied/rejected in the UI) and identical
// repeats are dropped, everything else surfaces as a card.
func appendToolProposal(list []proposal, candidate proposal, states []proposalStateSync) []proposal {
	if settledProposal(candidate, states) {
		return list
	}
	for _, existing := range list {
		if existing.File == candidate.File && existing.Mode == candidate.Mode &&
			existing.BlockName == candidate.BlockName && existing.NewCode == candidate.NewCode {
			return list
		}
	}
	return append(list, candidate)
}

// gateMessage is the bounce sent back to the model. Short on
// purpose: only the missing action, no restating the answer.
func gateMessage(problems []string) string {
	return "Codecelot completion check — do only this missing part now, with tools, " +
		"and do not restate your previous answer:\n- " +
		strings.Join(problems, "\n- ") +
		"\nThen a brief final (one or two sentences). If truly blocked, name the blocker and mark the item blocked with that evidence."
}

// toolResultContent marshals a tool result for the model, trimming
// oversized results into still-valid JSON with the summary, plan, and
// verified flag kept whole. Cutting raw JSON mid-string handed weak
// models unparseable results.
func toolResultContent(result readToolResult) string {
	encoded, _ := json.Marshal(result)
	if len(encoded) <= 16000 {
		return string(encoded)
	}
	trimmed, _ := json.Marshal(map[string]any{
		"tool": result.Tool, "summary": result.Summary,
		"plan": result.Plan, "verified": result.Verified,
		"files": result.Files, "edited": result.Edited,
		"truncated": true,
		"note":      "result trimmed; re-read the specific file/block you need instead of guessing from the preview",
		"preview":   string(encoded[:12000]),
	})
	return string(trimmed)
}

// incompleteReason is the short user-facing why for the Incomplete box.
func incompleteReason(problems []string) string {
	return strings.Join(problems, "; ")
}
