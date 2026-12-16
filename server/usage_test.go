package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The live 503: Google answered a nested array error and the chat showed
// raw JSON. Capacity failures must fall back tier-down, badge the model
// that answered, cool the busy model down, and count every attempt.
func TestChatCapacityFallbackBadgeCooldownAndUsage(t *testing.T) {
	calls := map[string]int{}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		response.Header().Set("Content-Type", "application/json")
		if strings.Contains(string(body), `"model":"busy-model"`) {
			calls["busy-model"]++
			response.Header().Set("Retry-After", "120")
			response.WriteHeader(http.StatusServiceUnavailable)
			_, _ = response.Write([]byte(`[{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}]`))
			return
		}
		calls["light-model"]++
		_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Still here."}}],"usage":{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120}}`))
	}))
	defer fake.Close()

	handler, configDir := providerTestHandler(t)
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"busy-model","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save fake provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"busy-model","tier":"standard","task":"chat",` +
		`"fallbacks":[{"providerId":"fake","model":"light-model","tier":"light"}],` +
		`"messages":[{"role":"user","content":"are you there"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK {
		t.Fatalf("fallback chat: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	text := recorder.Body.String()
	for _, want := range []string{
		`"fallbackUsed":true`,
		`Answered by light-model — busy-model was temporarily unavailable.`,
		`"model":"light-model"`,
		`"measured":true`,
		`"fellBackFrom":"busy-model"`,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("fallback response missing %q: %s", want, text)
		}
	}
	if strings.Contains(text, "UNAVAILABLE") || strings.Contains(text, "test-key-value") {
		t.Fatalf("fallback response leaked raw provider JSON or key: %s", text)
	}

	// Second turn: busy model is cooling down, so it is skipped outright.
	recorder = doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK {
		t.Fatalf("cooldown chat: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	if calls["busy-model"] != 1 || calls["light-model"] != 2 {
		t.Fatalf("cooldown should skip busy model: calls %v", calls)
	}
	if !strings.Contains(recorder.Body.String(), `"skipped":true`) {
		t.Fatalf("cooldown attempt should be reported skipped: %s", recorder.Body.String())
	}

	// Ledger: monthly JSONL in the config folder, owner-only, counts only.
	ledger := filepath.Join(configDir, "usage-"+time.Now().UTC().Format("2006-01")+".jsonl")
	info, err := os.Stat(ledger)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("usage ledger permissions %v, expected 0600", info.Mode().Perm())
	}
	data, err := os.ReadFile(ledger)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "are you there") || strings.Contains(string(data), "test-key-value") {
		t.Fatalf("ledger must hold counts only: %s", data)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected 3 ledger entries (503, fallback, cooldown fallback), got %d: %s", len(lines), data)
	}

	// Summary groups today by model/tier/task and lists the cooldown.
	today := time.Now().UTC().Format("2006-01-02")
	recorder = doProviderRequest(handler, http.MethodGet, "/api/agent/usage?date="+today+"&tzOffsetMinutes=0", "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("usage summary: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	var summary struct {
		Today struct {
			Requests          int `json:"requests"`
			Failures          int `json:"failures"`
			Fallbacks         int `json:"fallbacks"`
			MeasuredRequests  int `json:"measuredRequests"`
			EstimatedRequests int `json:"estimatedRequests"`
		} `json:"today"`
		ByModel []usageGroup    `json:"byModel"`
		ByTier  []usageGroup    `json:"byTier"`
		ByTask  []usageGroup    `json:"byTask"`
		Cooldowns []modelCooldown `json:"cooldowns"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &summary); err != nil {
		t.Fatal(err)
	}
	if summary.Today.Requests != 3 || summary.Today.Failures != 1 || summary.Today.Fallbacks != 2 {
		t.Fatalf("summary totals %+v", summary.Today)
	}
	if summary.Today.MeasuredRequests != 2 || summary.Today.EstimatedRequests != 1 {
		t.Fatalf("measured/estimated split %+v", summary.Today)
	}
	if len(summary.ByModel) != 2 || len(summary.ByTier) != 1 || summary.ByTier[0].Tier != "standard" ||
		len(summary.ByTask) != 1 || summary.ByTask[0].Task != "chat" {
		t.Fatalf("summary groups model=%+v tier=%+v task=%+v", summary.ByModel, summary.ByTier, summary.ByTask)
	}
	if len(summary.Cooldowns) != 1 || summary.Cooldowns[0].Model != "busy-model" {
		t.Fatalf("summary cooldowns %+v", summary.Cooldowns)
	}
}

// Only capacity failures fall back. A bad key stops with a plain error
// and never spends a request on the fallback model.
func TestChatNonCapacityFailureDoesNotFallBack(t *testing.T) {
	calls := 0
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		calls++
		response.Header().Set("Content-Type", "application/json")
		response.WriteHeader(http.StatusUnauthorized)
		_, _ = response.Write([]byte(`{"error":{"message":"API key not valid."}}`))
	}))
	defer fake.Close()

	handler, _ := providerTestHandler(t)
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"busy-model","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save fake provider: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"busy-model","tier":"standard","task":"chat",` +
		`"fallbacks":[{"providerId":"fake","model":"light-model","tier":"light"}],` +
		`"messages":[{"role":"user","content":"hi"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusBadGateway {
		t.Fatalf("401 chat: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	if calls != 1 {
		t.Fatalf("401 must not fall back, provider calls %d", calls)
	}
	text := recorder.Body.String()
	if !strings.Contains(text, "Check the API key") || strings.Contains(text, `{"error"`) {
		t.Fatalf("401 error should be plain: %s", text)
	}
}

// Crossing to another provider is opt-in: without it the chain stops at
// the first provider even when a fallback provider was sent.
func TestChatCrossProviderFallbackNeedsOptIn(t *testing.T) {
	busy := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		response.Header().Set("Content-Type", "application/json")
		response.WriteHeader(http.StatusTooManyRequests)
		_, _ = response.Write([]byte(`{"error":{"message":"quota"}}`))
	}))
	defer busy.Close()
	otherCalls := 0
	other := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		otherCalls++
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"From the other provider."}}]}`))
	}))
	defer other.Close()

	handler, _ := providerTestHandler(t)
	save := `{"providers":[` +
		`{"id":"busy","name":"Busy","kind":"direct-api","baseUrl":"` + busy.URL + `/v1","model":"busy-model","local":true},` +
		`{"id":"other","name":"Other","kind":"direct-api","baseUrl":"` + other.URL + `/v1","model":"light-model","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save providers: %s", recorder.Body.String())
	}
	chat := `{"providerId":"busy","model":"busy-model","tier":"standard","task":"chat",` +
		`"fallbacks":[{"providerId":"other","model":"light-model","tier":"light"}],` +
		`"messages":[{"role":"user","content":"hi"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusBadGateway || otherCalls != 0 {
		t.Fatalf("cross-provider without opt-in: status %d, other calls %d, body %s", recorder.Code, otherCalls, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "No model could answer right now") ||
		strings.Contains(recorder.Body.String(), "\"quota\"") {
		t.Fatalf("all-capacity error should be plain: %s", recorder.Body.String())
	}
	optIn := strings.Replace(chat, `"messages"`, `"allowCrossProvider":true,"messages"`, 1)
	recorder = doProviderRequest(handler, http.MethodPost, "/api/chat", optIn)
	if recorder.Code != http.StatusOK || otherCalls != 1 {
		t.Fatalf("cross-provider with opt-in: status %d, other calls %d, body %s", recorder.Code, otherCalls, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "From the other provider.") {
		t.Fatalf("opt-in fallback reply missing: %s", recorder.Body.String())
	}
	// No usage reported by either provider: estimated, labelled as such.
	if !strings.Contains(recorder.Body.String(), `"measured":false`) {
		t.Fatalf("unreported usage must be estimated: %s", recorder.Body.String())
	}
}

func TestProviderUsageTokensBothStyles(t *testing.T) {
	input, output, total, measured := providerUsageTokens([]byte(
		`{"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}`))
	if input != 10 || output != 5 || total != 15 || !measured {
		t.Fatalf("chat usage %d %d %d %v", input, output, total, measured)
	}
	input, output, total, measured = providerUsageTokens([]byte(
		`{"usage":{"input_tokens":7,"output_tokens":3}}`))
	if input != 7 || output != 3 || total != 10 || !measured {
		t.Fatalf("responses usage %d %d %d %v", input, output, total, measured)
	}
	if _, _, _, measured = providerUsageTokens([]byte(`{"choices":[]}`)); measured {
		t.Fatal("missing usage must not be measured")
	}
	if estimateTokens("12345678") != 2 || estimateTokens("") != 0 {
		t.Fatal("token estimate mismatch")
	}
}

// Harness turns are recorded estimated, under their tier and task.
func TestRecordHarnessUsageEstimated(t *testing.T) {
	handler, _ := providerTestHandler(t)
	body := `{"providerId":"harness","provider":"OpenCode harness","model":"opencode/muse-ember-1.1-free","tier":"heavy","task":"auto-fix","automatic":true,"inputTokens":500,"outputTokens":100,"ok":true,"milliseconds":1234}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/agent/usage", body)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"measured":false`) {
		t.Fatalf("record harness usage: status %d, body %s", recorder.Code, recorder.Body.String())
	}
	today := time.Now().UTC().Format("2006-01-02")
	recorder = doProviderRequest(handler, http.MethodGet, "/api/agent/usage?date="+today+"&tzOffsetMinutes=0", "")
	text := recorder.Body.String()
	for _, want := range []string{`"task":"auto-fix"`, `"tier":"heavy"`, `"estimatedRequests":1`, `"totalTokens":600`} {
		if !strings.Contains(text, want) {
			t.Fatalf("harness usage summary missing %q: %s", want, text)
		}
	}
}
