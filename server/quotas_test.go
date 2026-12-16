package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// Quota scopes match the ledger fields they name, and only those.
func TestQuotaScopesAndPeriods(t *testing.T) {
	handler, configDir := providerTestHandler(t)
	_ = configDir
	config := serverConfig{configDir: configDir}
	now := time.Now().UTC()
	config.recordUsage(usageEntry{At: now.Format(time.RFC3339), Route: "direct",
		ProviderID: "fake", Provider: "Fake", Model: "heavy-model", Tier: "heavy",
		Task: "auto-fix", Automatic: true, InputTokens: 900, OutputTokens: 100, TotalTokens: 1000, OK: true})
	config.recordUsage(usageEntry{At: now.Format(time.RFC3339), Route: "direct",
		ProviderID: "fake", Provider: "Fake", Model: "light-model", Tier: "light",
		Task: "chat", InputTokens: 90, OutputTokens: 10, TotalTokens: 100, OK: true})
	// Last month must not count toward a daily or monthly quota now.
	old := now.AddDate(0, -2, 0)
	config.recordUsage(usageEntry{At: old.Format(time.RFC3339), Route: "direct",
		ProviderID: "fake", Provider: "Fake", Model: "heavy-model", Tier: "heavy",
		Task: "auto-fix", Automatic: true, InputTokens: 9000, OutputTokens: 1000, TotalTokens: 10000, OK: true})

	save := `{"quotas":[` +
		`{"id":"auto","scope":"automatic","period":"day","maxRequests":1,"enabled":true},` +
		`{"id":"model","scope":"model","providerId":"fake","model":"heavy-model","period":"month","maxTokens":1000,"enabled":true},` +
		`{"id":"tier","scope":"tier","tier":"light","period":"day","maxRequests":10,"enabled":true},` +
		`{"id":"provider","scope":"provider","providerId":"fake","period":"day","maxRequests":2,"enabled":true}` +
		`],"prices":[]}`
	recorder := doProviderRequest(handler, http.MethodPut, "/api/agent/quotas", save)
	if recorder.Code != http.StatusOK {
		t.Fatalf("save quotas: %s", recorder.Body.String())
	}
	var body struct {
		Statuses []quotaStatus `json:"statuses"`
		Prices   []priceEntry  `json:"prices"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	byID := map[string]quotaStatus{}
	for _, status := range body.Statuses {
		byID[status.Quota.ID] = status
	}
	if byID["auto"].Requests != 1 || !byID["auto"].Exceeded {
		t.Fatalf("automatic quota status %+v", byID["auto"])
	}
	if byID["model"].Tokens != 1000 || byID["model"].Requests != 1 {
		t.Fatalf("model monthly quota should exclude old month: %+v", byID["model"])
	}
	if byID["tier"].Requests != 1 || byID["tier"].Warning {
		t.Fatalf("tier quota status %+v", byID["tier"])
	}
	if byID["provider"].Requests != 2 || !byID["provider"].Exceeded {
		t.Fatalf("provider quota status %+v", byID["provider"])
	}
	if len(body.Prices) == 0 {
		t.Fatal("merged price table should include defaults")
	}

	// Automatic heavy call is blocked; manual light call only warns at 80%+.
	decision := config.checkQuotaCandidate(quotaCandidate{
		ProviderID: "fake", Model: "heavy-model", Tier: "heavy", Automatic: true, EstimatedTokens: 10,
	}, now, 0)
	if decision.Allowed || len(decision.BlockedBy) == 0 {
		t.Fatalf("automatic over quota should block: %+v", decision)
	}
}

// Cost quotas use the editable price table; unknown price blocks instead
// of counting as zero.
func TestQuotaCostAndUnknownPrice(t *testing.T) {
	_, configDir := providerTestHandler(t)
	config := serverConfig{configDir: configDir}
	now := time.Now().UTC()
	config.recordUsage(usageEntry{At: now.Format(time.RFC3339), Route: "direct",
		ProviderID: "fake", Provider: "Fake", Model: "paid-model", Tier: "standard",
		Task: "chat", InputTokens: 1_000_000, OutputTokens: 0, TotalTokens: 1_000_000, OK: true})
	quotaCfg := quotaConfig{
		Quotas: []quotaRecord{{ID: "cost", Scope: "all", Period: "month",
			MaxEstimatedCost: 1, Currency: "USD", Enabled: true}},
		Prices: []priceEntry{{ProviderID: "fake", Model: "paid-model",
			InputPerMillion: 2, OutputPerMillion: 4, Currency: "USD", Edited: true}},
	}
	if err := config.saveQuotaConfig(quotaCfg); err != nil {
		t.Fatal(err)
	}
	statuses := config.quotaStatuses(quotaCfg, now, 0)
	if len(statuses) != 1 || statuses[0].EstimatedCost != 2 || !statuses[0].Exceeded {
		t.Fatalf("cost status %+v", statuses)
	}
	decision := config.checkQuotaCandidate(quotaCandidate{
		ProviderID: "fake", Model: "mystery-model", Tier: "standard", EstimatedTokens: 10,
	}, now, 0)
	if decision.Allowed || !strings.Contains(strings.Join(decision.BlockedBy, " "), "unknown") {
		t.Fatalf("unknown price must block a cost quota: %+v", decision)
	}
}

// Fallback skips a quota-blocked model; a manual override sends anyway
// for one turn; automatic work stops with a plain paused message.
func TestChatQuotaFallbackSkipAndOverride(t *testing.T) {
	calls := map[string]int{}
	fake := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		response.Header().Set("Content-Type", "application/json")
		if strings.Contains(string(body), `"model":"heavy-model"`) {
			calls["heavy-model"]++
		} else {
			calls["light-model"]++
		}
		_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Answered."}}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}`))
	}))
	defer fake.Close()

	handler, _ := providerTestHandler(t)
	save := `{"providers":[{"id":"fake","name":"Fake","kind":"direct-api","baseUrl":"` + fake.URL + `/v1","model":"heavy-model","apiKey":"test-key-value","local":true}]}`
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/providers", save); recorder.Code != http.StatusOK {
		t.Fatalf("save provider: %s", recorder.Body.String())
	}
	quotas := `{"quotas":[{"id":"heavy","scope":"model","providerId":"fake","model":"heavy-model","period":"day","maxRequests":0,"maxTokens":1,"enabled":true}],"prices":[]}`
	// maxTokens 1 with any real prompt estimate blocks heavy before spending.
	if recorder := doProviderRequest(handler, http.MethodPut, "/api/agent/quotas", quotas); recorder.Code != http.StatusOK {
		t.Fatalf("save quotas: %s", recorder.Body.String())
	}
	chat := `{"providerId":"fake","model":"heavy-model","tier":"heavy","task":"chat",` +
		`"fallbacks":[{"providerId":"fake","model":"light-model","tier":"light"}],` +
		`"messages":[{"role":"user","content":"hello there"}]}`
	recorder := doProviderRequest(handler, http.MethodPost, "/api/chat", chat)
	if recorder.Code != http.StatusOK || calls["heavy-model"] != 0 || calls["light-model"] != 1 {
		t.Fatalf("quota fallback skip: status %d calls %v body %s", recorder.Code, calls, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "quota reached") {
		t.Fatalf("quota skip should be named: %s", recorder.Body.String())
	}

	// No fallback: manual turn is refused with stop-and-ask wording.
	noFallback := `{"providerId":"fake","model":"heavy-model","tier":"heavy","task":"chat","fallbackEnabled":false,` +
		`"messages":[{"role":"user","content":"hello there"}]}`
	recorder = doProviderRequest(handler, http.MethodPost, "/api/chat", noFallback)
	if recorder.Code != http.StatusBadGateway || !strings.Contains(recorder.Body.String(), "send anyway") {
		t.Fatalf("manual quota stop: status %d body %s", recorder.Code, recorder.Body.String())
	}
	// Override sends this one turn.
	override := strings.Replace(noFallback, `"fallbackEnabled":false`, `"fallbackEnabled":false,"quotaOverride":true`, 1)
	recorder = doProviderRequest(handler, http.MethodPost, "/api/chat", override)
	if recorder.Code != http.StatusOK || calls["heavy-model"] != 1 {
		t.Fatalf("quota override: status %d calls %v body %s", recorder.Code, calls, recorder.Body.String())
	}
	// Automatic work pauses instead of asking.
	automatic := strings.Replace(noFallback, `"task":"chat"`, `"task":"auto-fix","automatic":true`, 1)
	recorder = doProviderRequest(handler, http.MethodPost, "/api/chat", automatic)
	if recorder.Code != http.StatusBadGateway || !strings.Contains(recorder.Body.String(), "Automatic task paused") {
		t.Fatalf("automatic quota pause: status %d body %s", recorder.Code, recorder.Body.String())
	}
}

// 80% warning appears before the limit stops anything.
func TestQuotaWarningAtEightyPercent(t *testing.T) {
	_, configDir := providerTestHandler(t)
	config := serverConfig{configDir: configDir}
	now := time.Now().UTC()
	for index := 0; index < 8; index++ {
		config.recordUsage(usageEntry{At: now.Format(time.RFC3339), Route: "direct",
			ProviderID: "fake", Provider: "Fake", Model: "light-model", Tier: "light",
			Task: "chat", InputTokens: 10, OutputTokens: 5, TotalTokens: 15, OK: true})
	}
	quotaCfg := quotaConfig{Quotas: []quotaRecord{{ID: "day", Scope: "all", Period: "day", MaxRequests: 10, Enabled: true}}}
	if err := config.saveQuotaConfig(quotaCfg); err != nil {
		t.Fatal(err)
	}
	decision := config.checkQuotaCandidate(quotaCandidate{
		ProviderID: "fake", Model: "light-model", Tier: "light", EstimatedTokens: 10,
	}, now, 0)
	if !decision.Allowed || len(decision.Warnings) == 0 || !strings.Contains(decision.Warnings[0], "90%") {
		t.Fatalf("80%% warning decision %+v", decision)
	}
}
