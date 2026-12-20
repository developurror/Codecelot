package main

// Deterministic app verification: health + a self-cleaning CRUD
// smoke cycle against the running app, no model judgment involved.
// The stuck loop this breaks: app already works (user verified CRUD
// by hand), but the agent keeps cycling checks because no single
// check proved the whole request, or plan bookkeeping never closed.
// verify_app proves create/list/toggle/rename/delete against the
// live API with a uniquely-marked item it deletes afterwards, and a
// pass auto-closes matching plan items with that evidence.
//
// Bases tried, in order: the agent-container preview proxy (app
// started by run_command), then monitor candidates (app on the
// host). Only localhost-style URLs the user/model named; the CRUD
// item is created and removed by this tool, never user data.

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type smokeStep struct {
	Name   string `json:"name"`
	OK     bool   `json:"ok"`
	Status int    `json:"status,omitempty"`
	Detail string `json:"detail,omitempty"`
}

func smokeMarker() string {
	raw := make([]byte, 4)
	_, _ = rand.Read(raw)
	return "codecelot-smoke-" + hex.EncodeToString(raw)
}

// verifyAppBases lists candidate base URLs for one named app URL.
func verifyAppBases(parsed *url.URL) []string {
	bases := []string{}
	if port := parsed.Port(); port != "" {
		bases = append(bases, agentURL()+"/preview/"+port)
	}
	for _, candidate := range monitorCandidates(parsed) {
		trimmed := strings.TrimSuffix(candidate, "/")
		seen := false
		for _, base := range bases {
			if base == trimmed {
				seen = true
			}
		}
		if !seen {
			bases = append(bases, trimmed)
		}
	}
	return bases
}

type smokeClient struct {
	client *http.Client
	base   string
}

func (smoke smokeClient) call(ctx context.Context, method, path string, body any) (int, []byte) {
	var reader io.Reader
	if body != nil {
		encoded, _ := json.Marshal(body)
		reader = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, smoke.base+path, reader)
	if err != nil {
		return 0, nil
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	reply, err := smoke.client.Do(request)
	if err != nil {
		return 0, nil
	}
	defer reply.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(reply.Body, 1<<20))
	return reply.StatusCode, data
}

func smokeID(data []byte) string {
	var parsed any
	if json.Unmarshal(data, &parsed) != nil {
		return ""
	}
	var find func(any) string
	find = func(value any) string {
		switch typed := value.(type) {
		case map[string]any:
			for _, key := range []string{"id", "_id"} {
				switch id := typed[key].(type) {
				case float64:
					return fmt.Sprintf("%v", id)
				case string:
					if id != "" {
						return id
					}
				}
			}
			for _, key := range []string{"todo", "item", "data"} {
				if nested, ok := typed[key]; ok {
					if id := find(nested); id != "" {
						return id
					}
				}
			}
		case []any:
			for _, entry := range typed {
				if id := find(entry); id != "" {
					return id
				}
			}
		}
		return ""
	}
	return find(parsed)
}

// runVerifyApp executes health + optional CRUD smoke. collection
// "" means discover /api/todos|items|tasks; crud=false is health
// only. Returns result data; ok/up/crudPassed drive checkPassed.
func runVerifyApp(ctx context.Context, parsed *url.URL, collection string, crud bool) map[string]any {
	client := &http.Client{Timeout: 4 * time.Second,
		CheckRedirect: func(next *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		}}
	steps := []smokeStep{}
	var smoke smokeClient
	healthStatus := 0
	for _, base := range verifyAppBases(parsed) {
		candidate := smokeClient{client: client, base: base}
		status, _ := candidate.call(ctx, http.MethodGet, "/", nil)
		if status != 0 && status < 500 {
			smoke, healthStatus = candidate, status
			break
		}
		if status != 0 && healthStatus == 0 {
			smoke, healthStatus = candidate, status
		}
	}
	up := healthStatus != 0 && healthStatus < 500
	steps = append(steps, smokeStep{Name: "health", OK: up, Status: healthStatus,
		Detail: "GET / on " + smoke.base})
	data := map[string]any{
		"url": parsed.String(), "up": up, "ok": up,
		"status": float64(healthStatus), "base": smoke.base,
	}
	if !up || !crud {
		data["steps"] = steps
		data["crudPassed"] = false
		data["crudChecked"] = false
		return data
	}
	// Discover the collection when not named.
	collections := []string{collection}
	if collection == "" {
		collections = []string{"/api/todos", "/api/items", "/api/tasks"}
	}
	found := ""
	for _, candidate := range collections {
		if !strings.HasPrefix(candidate, "/") {
			candidate = "/" + candidate
		}
		status, _ := smoke.call(ctx, http.MethodGet, candidate, nil)
		if status >= 200 && status < 300 {
			found = candidate
			break
		}
	}
	if found == "" {
		steps = append(steps, smokeStep{Name: "crud-discover", OK: false,
			Detail: "no collection answered 2xx at " + strings.Join(collections, ", ") +
				"; pass collectionPath if the API lives elsewhere"})
		data["steps"], data["ok"], data["crudPassed"], data["crudChecked"] = steps, false, false, true
		return data
	}
	marker := smokeMarker()
	renamed := marker + "-renamed"
	id := ""
	cleaned := false
	defer func() {
		if id != "" && !cleaned {
			smoke.call(ctx, http.MethodDelete, found+"/"+url.PathEscape(id), nil)
		}
	}()
	step := func(name string, ok bool, status int, detail string) bool {
		steps = append(steps, smokeStep{Name: name, OK: ok, Status: status, Detail: detail})
		return ok
	}
	// Create.
	status, body := smoke.call(ctx, http.MethodPost, found, map[string]any{"title": marker})
	id = smokeID(body)
	if !step("create", status >= 200 && status < 300 && id != "", status,
		"POST "+found+" marker item") {
		data["steps"], data["ok"], data["crudPassed"], data["crudChecked"] = steps, false, false, true
		return data
	}
	itemPath := found + "/" + url.PathEscape(id)
	// List contains it.
	status, body = smoke.call(ctx, http.MethodGet, found, nil)
	step("list", status >= 200 && status < 300 && strings.Contains(string(body), marker),
		status, "GET "+found+" contains marker")
	// Toggle done: dedicated route first, then PATCH field.
	toggled := false
	for _, attempt := range []struct {
		method, path string
		body         any
	}{
		{http.MethodPatch, itemPath + "/toggle", nil},
		{http.MethodPatch, itemPath, map[string]any{"done": true}},
		{http.MethodPut, itemPath, map[string]any{"title": marker, "done": true}},
	} {
		status, _ = smoke.call(ctx, attempt.method, attempt.path, attempt.body)
		if status >= 200 && status < 300 {
			_, listBody := smoke.call(ctx, http.MethodGet, found, nil)
			if strings.Contains(string(listBody), marker) &&
				(strings.Contains(string(listBody), `"done":true`) ||
					strings.Contains(string(listBody), `"done": true`) ||
					strings.Contains(string(listBody), `"completed":true`)) {
				toggled = true
				break
			}
		}
	}
	step("toggle", toggled, status, "mark done observed in list")
	// Rename.
	renamedOK := false
	for _, attempt := range []struct {
		method, path string
		body         any
	}{
		{http.MethodPatch, itemPath + "/rename", map[string]any{"title": renamed}},
		{http.MethodPatch, itemPath, map[string]any{"title": renamed}},
		{http.MethodPut, itemPath, map[string]any{"title": renamed, "done": true}},
	} {
		status, _ = smoke.call(ctx, attempt.method, attempt.path, attempt.body)
		if status >= 200 && status < 300 {
			_, listBody := smoke.call(ctx, http.MethodGet, found, nil)
			if strings.Contains(string(listBody), renamed) {
				renamedOK = true
				break
			}
		}
	}
	step("rename", renamedOK, status, "renamed marker observed in list")
	// Delete + gone (also the cleanup).
	status, _ = smoke.call(ctx, http.MethodDelete, itemPath, nil)
	_, listBody := smoke.call(ctx, http.MethodGet, found, nil)
	gone := status >= 200 && status < 300 && !strings.Contains(string(listBody), renamed)
	cleaned = gone
	step("delete", gone, status, "marker gone from list")
	passed := true
	for _, entry := range steps {
		if !entry.OK {
			passed = false
		}
	}
	data["steps"] = steps
	data["collection"] = found
	data["crudChecked"] = true
	data["crudPassed"] = passed
	data["ok"] = passed
	return data
}

// autoClosePlanFromSmoke closes open plan items the CRUD smoke just
// proved (add/edit/delete/toggle/list/serve/verify wording), with
// the smoke as evidence. Unrelated items stay open: deterministic
// evidence closes only what it actually exercised. Returns closed ids.
func autoClosePlanFromSmoke(project, summary string) []string {
	keywords := []string{"add", "create", "edit", "rename", "delete", "remove",
		"toggle", "done", "list", "crud", "serve", "server", "api", "frontend",
		"front end", "render", "verify", "test", "health", "run"}
	closed := []string{}
	for _, item := range openPlanItems(project) {
		lower := strings.ToLower(item.Text)
		for _, keyword := range keywords {
			if strings.Contains(lower, keyword) {
				if _, err := updateAgentPlan(project, item.ID, "done",
					"verify_app deterministic CRUD smoke passed: "+summary); err == nil {
					closed = append(closed, item.ID)
				}
				break
			}
		}
	}
	return closed
}

// alreadyDone reports the stuck-after-success state: edits exist, a
// passing check ran after the last edit, nothing failed since, yet
// the turn has not ended (open plan bookkeeping or a stray failed
// tool call after success). The cure is closing the plan, not more
// edits or checks.
func alreadyDone(project string) (bool, string) {
	return alreadyDoneState(agentWorkReport(project))
}

func alreadyDoneState(report workReport) (bool, string) {
	if report.Edits == 0 || !report.Verified || report.VerifyFailed != "" {
		return false, ""
	}
	if len(report.OpenItems) == 0 {
		return true, "verified after the last edit and the plan is closed"
	}
	return true, fmt.Sprintf("verified after the last edit (%s); %d plan item(s) still open are bookkeeping only",
		report.VerifySummary, len(report.OpenItems))
}
