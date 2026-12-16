package main

// User quotas and the editable price table (agent slice 5). Quotas are
// checked before every direct candidate and before a harness turn, using
// the usage ledger. They live in the config folder, outside the workspace.

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// quotaRecord caps requests, tokens, or estimated cost for one scope.
// Empty scope fields match everything; automaticOnly narrows to automatic
// tasks such as auto-fix. At least one maximum must be set.
type quotaRecord struct {
	ID               string  `json:"id"`
	Scope            string  `json:"scope"` // all, automatic, provider, model, tier
	ProviderID       string  `json:"providerId,omitempty"`
	Provider         string  `json:"provider,omitempty"`
	Model            string  `json:"model,omitempty"`
	Tier             string  `json:"tier,omitempty"`
	AutomaticOnly    bool    `json:"automaticOnly,omitempty"`
	Period           string  `json:"period"` // day or month
	MaxRequests      int     `json:"maxRequests,omitempty"`
	MaxTokens        int     `json:"maxTokens,omitempty"`
	MaxEstimatedCost float64 `json:"maxEstimatedCost,omitempty"`
	Currency         string  `json:"currency,omitempty"`
	Enabled          bool    `json:"enabled"`
}

// priceEntry is one editable price: USD per million input/output tokens.
// A user row wins over the dated default for the same provider and model.
type priceEntry struct {
	ProviderID       string  `json:"providerId,omitempty"`
	Provider         string  `json:"provider,omitempty"`
	Model            string  `json:"model"`
	InputPerMillion  float64 `json:"inputPerMillion"`
	OutputPerMillion float64 `json:"outputPerMillion"`
	Currency         string  `json:"currency,omitempty"`
	Checked          string  `json:"checked,omitempty"`
	Edited           bool    `json:"edited,omitempty"`
}

type quotaConfig struct {
	Quotas []quotaRecord `json:"quotas"`
	Prices []priceEntry  `json:"prices"`
}

// quotaStatus is one quota with its current-period use, for Settings.
type quotaStatus struct {
	Quota         quotaRecord `json:"quota"`
	Label         string      `json:"label"`
	Requests      int         `json:"requests"`
	Tokens        int         `json:"tokens"`
	EstimatedCost float64     `json:"estimatedCost"`
	CostUnknown   bool        `json:"costUnknown,omitempty"`
	Percent       float64     `json:"percent"`
	Warning       bool        `json:"warning,omitempty"`
	Exceeded      bool        `json:"exceeded,omitempty"`
	ResetAt       string      `json:"resetAt"`
}

// quotaCandidate is the call being checked before it spends anything.
type quotaCandidate struct {
	ProviderID      string `json:"providerId"`
	Provider        string `json:"provider,omitempty"`
	Model           string `json:"model"`
	Tier            string `json:"tier,omitempty"`
	Task            string `json:"task,omitempty"`
	Automatic       bool   `json:"automatic,omitempty"`
	EstimatedTokens int    `json:"estimatedTokens,omitempty"`
}

type quotaDecision struct {
	Candidate quotaCandidate `json:"candidate"`
	Allowed   bool           `json:"allowed"`
	Warnings  []string       `json:"warnings,omitempty"`
	BlockedBy []string       `json:"blockedBy,omitempty"`
	Statuses  []quotaStatus  `json:"statuses,omitempty"`
}

// defaultPrices are dated starting points, checked 2026-12-16. Free-tier
// models price at zero on that tier; paid use of the same model should be
// edited by the user, which is why every row is editable.
func defaultPrices() []priceEntry {
	checked := "2026-12-16"
	rows := []priceEntry{
		{Model: "gemini-4-hydrogen", InputPerMillion: 0, OutputPerMillion: 0},
		{Model: "gemini-3.8-flash", InputPerMillion: 0, OutputPerMillion: 0},
		{Model: "gemini-3.6-flash", InputPerMillion: 0, OutputPerMillion: 0},
		{Model: "gemini-3.5-flash-lite", InputPerMillion: 0, OutputPerMillion: 0},
		{Model: "gemini-3.1-flash-lite", InputPerMillion: 0, OutputPerMillion: 0},
		{Model: "gemma-4-31b-it", InputPerMillion: 0, OutputPerMillion: 0},
		{Model: "gemma-4-26b-a4b-it", InputPerMillion: 0, OutputPerMillion: 0},
		{Model: "gemini-4-carbon", InputPerMillion: 4, OutputPerMillion: 20},
		{Model: "gemini-4-neon", InputPerMillion: 3, OutputPerMillion: 15},
		{Model: "openrouter/free", InputPerMillion: 0, OutputPerMillion: 0},
		{Model: "opencode/muse-ember-1.1-free", InputPerMillion: 0, OutputPerMillion: 0},
		{Model: "opencode/deepseek-v4.1-flash-free", InputPerMillion: 0, OutputPerMillion: 0},
	}
	for index := range rows {
		rows[index].Currency = "USD"
		rows[index].Checked = checked
	}
	return rows
}

func (config serverConfig) quotasPath() string {
	return config.configPath("agent-quotas.json")
}

func (config serverConfig) loadQuotaConfig() quotaConfig {
	usageFileMutex.Lock()
	defer usageFileMutex.Unlock()
	return config.loadQuotaConfigLocked()
}

func (config serverConfig) loadQuotaConfigLocked() quotaConfig {
	var stored quotaConfig
	data, err := os.ReadFile(config.quotasPath())
	if err == nil {
		_ = json.Unmarshal(data, &stored)
	}
	if stored.Quotas == nil {
		stored.Quotas = []quotaRecord{}
	}
	if stored.Prices == nil {
		stored.Prices = []priceEntry{}
	}
	return stored
}

func (config serverConfig) saveQuotaConfig(quotaCfg quotaConfig) error {
	usageFileMutex.Lock()
	defer usageFileMutex.Unlock()
	path := config.quotasPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(quotaCfg, "", "  ")
	if err != nil {
		return err
	}
	temp := path + ".tmp"
	if err := os.WriteFile(temp, append(data, '\n'), 0o600); err != nil {
		return err
	}
	_ = os.Chmod(temp, 0o600)
	return os.Rename(temp, path)
}

func cleanQuotaText(value string, max int) string {
	value = strings.TrimSpace(value)
	if len(value) > max {
		value = value[:max]
	}
	for _, char := range value {
		if char < 32 || char == 127 {
			return ""
		}
	}
	return value
}

func sanitizeQuotaConfig(input quotaConfig) (quotaConfig, error) {
	if len(input.Quotas) > 50 || len(input.Prices) > 100 {
		return quotaConfig{}, fmt.Errorf("too many quotas or price rows")
	}
	output := quotaConfig{Quotas: []quotaRecord{}, Prices: []priceEntry{}}
	seen := map[string]bool{}
	for index, quota := range input.Quotas {
		quota.ID = cleanQuotaText(quota.ID, 80)
		if quota.ID == "" {
			quota.ID = fmt.Sprintf("quota-%d", index+1)
		}
		if seen[quota.ID] {
			return quotaConfig{}, fmt.Errorf("duplicate quota id %s", quota.ID)
		}
		seen[quota.ID] = true
		switch quota.Scope {
		case "all", "automatic", "provider", "model", "tier":
		default:
			return quotaConfig{}, fmt.Errorf("quota scope is not valid")
		}
		if quota.Period != "day" && quota.Period != "month" {
			return quotaConfig{}, fmt.Errorf("quota period must be day or month")
		}
		quota.ProviderID = cleanQuotaText(quota.ProviderID, 80)
		quota.Provider = cleanQuotaText(quota.Provider, 80)
		quota.Model = cleanQuotaText(quota.Model, 200)
		if quota.Model != "" && !validModelName(quota.Model) {
			return quotaConfig{}, fmt.Errorf("quota model name is not valid")
		}
		if quota.Tier != "" {
			quota.Tier = sanitizeTier(quota.Tier)
		}
		if quota.Scope == "automatic" {
			quota.AutomaticOnly = true
		}
		if quota.Scope == "provider" && quota.ProviderID == "" {
			return quotaConfig{}, fmt.Errorf("provider quota needs a provider")
		}
		if quota.Scope == "model" && quota.Model == "" {
			return quotaConfig{}, fmt.Errorf("model quota needs a model")
		}
		if quota.Scope == "tier" && quota.Tier == "" {
			return quotaConfig{}, fmt.Errorf("tier quota needs a tier")
		}
		if quota.MaxRequests < 0 || quota.MaxTokens < 0 || quota.MaxEstimatedCost < 0 ||
			math.IsNaN(quota.MaxEstimatedCost) || math.IsInf(quota.MaxEstimatedCost, 0) {
			return quotaConfig{}, fmt.Errorf("quota limits cannot be negative")
		}
		if quota.MaxRequests == 0 && quota.MaxTokens == 0 && quota.MaxEstimatedCost == 0 {
			return quotaConfig{}, fmt.Errorf("quota needs a request, token, or cost limit")
		}
		quota.Currency = strings.ToUpper(cleanQuotaText(quota.Currency, 8))
		if quota.Currency == "" {
			quota.Currency = "USD"
		}
		output.Quotas = append(output.Quotas, quota)
	}
	for _, price := range input.Prices {
		price.ProviderID = cleanQuotaText(price.ProviderID, 80)
		price.Provider = cleanQuotaText(price.Provider, 80)
		price.Model = cleanQuotaText(price.Model, 200)
		if !validModelName(price.Model) {
			return quotaConfig{}, fmt.Errorf("price row model name is not valid")
		}
		if price.InputPerMillion < 0 || price.OutputPerMillion < 0 ||
			math.IsNaN(price.InputPerMillion) || math.IsNaN(price.OutputPerMillion) ||
			math.IsInf(price.InputPerMillion, 0) || math.IsInf(price.OutputPerMillion, 0) {
			return quotaConfig{}, fmt.Errorf("prices cannot be negative")
		}
		price.Currency = strings.ToUpper(cleanQuotaText(price.Currency, 8))
		if price.Currency == "" {
			price.Currency = "USD"
		}
		price.Checked = cleanQuotaText(price.Checked, 20)
		output.Prices = append(output.Prices, price)
	}
	return output, nil
}

// mergedPrices overlays user rows on defaults. A provider-specific row
// wins over a model-only row, so the same model can cost differently on
// two providers.
func mergedPrices(user []priceEntry) []priceEntry {
	byKey := map[string]priceEntry{}
	order := []string{}
	add := func(price priceEntry) {
		key := price.ProviderID + "|" + price.Model
		if _, ok := byKey[key]; !ok {
			order = append(order, key)
		}
		byKey[key] = price
	}
	for _, price := range defaultPrices() {
		add(price)
	}
	for _, price := range user {
		price.Edited = true
		add(price)
	}
	rows := make([]priceEntry, 0, len(order))
	for _, key := range order {
		rows = append(rows, byKey[key])
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].Model != rows[j].Model {
			return rows[i].Model < rows[j].Model
		}
		return rows[i].ProviderID < rows[j].ProviderID
	})
	return rows
}

func priceFor(prices []priceEntry, providerID string, model string) (priceEntry, bool) {
	var modelOnly *priceEntry
	for index := range prices {
		price := &prices[index]
		if price.Model != model {
			continue
		}
		if price.ProviderID == providerID && providerID != "" {
			return *price, true
		}
		if price.ProviderID == "" {
			modelOnly = price
		}
	}
	if modelOnly != nil {
		return *modelOnly, true
	}
	return priceEntry{}, false
}

func estimatedCost(prices []priceEntry, providerID string, model string, input int, output int) (float64, bool) {
	price, ok := priceFor(prices, providerID, model)
	if !ok {
		return 0, false
	}
	return float64(input)*price.InputPerMillion/1_000_000 +
		float64(output)*price.OutputPerMillion/1_000_000, true
}

// quotaPeriodBounds returns the current local day or month as UTC bounds.
// tzOffsetMinutes is the browser offset: local time is UTC minus offset.
func quotaPeriodBounds(period string, now time.Time, tzOffsetMinutes int) (time.Time, time.Time) {
	local := now.UTC().Add(-time.Duration(tzOffsetMinutes) * time.Minute)
	var startLocal, resetLocal time.Time
	if period == "month" {
		startLocal = time.Date(local.Year(), local.Month(), 1, 0, 0, 0, 0, time.UTC)
		resetLocal = startLocal.AddDate(0, 1, 0)
	} else {
		startLocal = time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
		resetLocal = startLocal.AddDate(0, 0, 1)
	}
	offset := time.Duration(tzOffsetMinutes) * time.Minute
	return startLocal.Add(offset), resetLocal.Add(offset)
}

func (config serverConfig) loadUsageEntriesRange(start time.Time, end time.Time) []usageEntry {
	entries := []usageEntry{}
	seenMonths := map[string]bool{}
	for month := time.Date(start.UTC().Year(), start.UTC().Month(), 1, 0, 0, 0, 0, time.UTC);
		month.Before(end.UTC().AddDate(0, 1, 0)); month = month.AddDate(0, 1, 0) {
		key := month.Format("2006-01")
		if seenMonths[key] {
			continue
		}
		seenMonths[key] = true
		data, err := os.ReadFile(config.configPath("usage-" + key + ".jsonl"))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(data), "\n") {
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			var entry usageEntry
			if json.Unmarshal([]byte(line), &entry) == nil && entry.At != "" {
				entries = append(entries, entry)
			}
		}
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].At < entries[j].At })
	return entries
}

func quotaLabel(quota quotaRecord) string {
	scope := "all agent calls"
	switch quota.Scope {
	case "automatic":
		scope = "automatic tasks"
	case "provider":
		scope = quota.Provider
		if scope == "" {
			scope = quota.ProviderID
		}
	case "model":
		scope = quota.Model
		if quota.Provider != "" {
			scope = quota.Provider + " · " + quota.Model
		}
	case "tier":
		scope = strings.ToUpper(quota.Tier[:1]) + quota.Tier[1:] + " tier"
	}
	if quota.AutomaticOnly && quota.Scope != "automatic" {
		scope += " (automatic only)"
	}
	period := "today"
	if quota.Period == "month" {
		period = "this month"
	}
	limits := []string{}
	if quota.MaxRequests > 0 {
		limits = append(limits, fmt.Sprintf("%d requests", quota.MaxRequests))
	}
	if quota.MaxTokens > 0 {
		limits = append(limits, fmt.Sprintf("%d tokens", quota.MaxTokens))
	}
	if quota.MaxEstimatedCost > 0 {
		limits = append(limits, fmt.Sprintf("%s %.2f estimated", quota.Currency, quota.MaxEstimatedCost))
	}
	return fmt.Sprintf("%s %s: %s", scope, period, strings.Join(limits, " / "))
}

func quotaMatchesEntry(quota quotaRecord, entry usageEntry) bool {
	if quota.AutomaticOnly && !entry.Automatic {
		return false
	}
	if quota.ProviderID != "" && quota.ProviderID != entry.ProviderID {
		return false
	}
	if quota.Model != "" && quota.Model != entry.Model {
		return false
	}
	if quota.Tier != "" && quota.Tier != entry.Tier {
		return false
	}
	return true
}

func quotaMatchesCandidate(quota quotaRecord, candidate quotaCandidate) bool {
	return quotaMatchesEntry(quota, usageEntry{
		ProviderID: candidate.ProviderID, Model: candidate.Model,
		Tier: sanitizeTier(candidate.Tier), Automatic: candidate.Automatic,
	})
}

func quotaPercent(quota quotaRecord, requests int, tokens int, cost float64) float64 {
	percent := 0.0
	if quota.MaxRequests > 0 {
		percent = math.Max(percent, float64(requests)/float64(quota.MaxRequests)*100)
	}
	if quota.MaxTokens > 0 {
		percent = math.Max(percent, float64(tokens)/float64(quota.MaxTokens)*100)
	}
	if quota.MaxEstimatedCost > 0 {
		percent = math.Max(percent, cost/quota.MaxEstimatedCost*100)
	}
	return math.Round(percent*10) / 10
}

// quotaStatuses evaluates every quota against the ledger for its period.
func (config serverConfig) quotaStatuses(quotaCfg quotaConfig, now time.Time, tzOffsetMinutes int) []quotaStatus {
	prices := mergedPrices(quotaCfg.Prices)
	statuses := []quotaStatus{}
	// One ledger read covering the longest period (a month plus tz slack).
	entries := config.loadUsageEntriesRange(now.AddDate(0, -2, 0), now.AddDate(0, 1, 0))
	for _, quota := range quotaCfg.Quotas {
		start, reset := quotaPeriodBounds(quota.Period, now, tzOffsetMinutes)
		status := quotaStatus{Quota: quota, Label: quotaLabel(quota), ResetAt: reset.Format(time.RFC3339)}
		for _, entry := range entries {
			at, err := time.Parse(time.RFC3339, entry.At)
			if err != nil || at.Before(start) || !at.Before(reset) || !quotaMatchesEntry(quota, entry) {
				continue
			}
			status.Requests++
			status.Tokens += entry.TotalTokens
			if cost, known := estimatedCost(prices, entry.ProviderID, entry.Model, entry.InputTokens, entry.OutputTokens); known {
				status.EstimatedCost += cost
			} else if quota.MaxEstimatedCost > 0 {
				status.CostUnknown = true
			}
		}
		status.EstimatedCost = math.Round(status.EstimatedCost*10000) / 10000
		status.Percent = quotaPercent(quota, status.Requests, status.Tokens, status.EstimatedCost)
		status.Warning = quota.Enabled && status.Percent >= 80
		status.Exceeded = quota.Enabled && (status.Percent >= 100 || status.CostUnknown)
		statuses = append(statuses, status)
	}
	return statuses
}

// checkQuotaCandidate decides whether one call may spend. Projected use
// counts this request and its estimated input tokens/cost, so the call
// that would pass a limit is the one stopped, not the next one.
func (config serverConfig) checkQuotaCandidate(candidate quotaCandidate, now time.Time, tzOffsetMinutes int) quotaDecision {
	quotaCfg := config.loadQuotaConfig()
	prices := mergedPrices(quotaCfg.Prices)
	decision := quotaDecision{Candidate: candidate, Allowed: true}
	for _, status := range config.quotaStatuses(quotaCfg, now, tzOffsetMinutes) {
		quota := status.Quota
		if !quota.Enabled || !quotaMatchesCandidate(quota, candidate) {
			continue
		}
		decision.Statuses = append(decision.Statuses, status)
		projectedRequests := status.Requests + 1
		projectedTokens := status.Tokens + candidate.EstimatedTokens
		projectedCost := status.EstimatedCost
		costKnown := true
		if quota.MaxEstimatedCost > 0 {
			cost, known := estimatedCost(prices, candidate.ProviderID, candidate.Model, candidate.EstimatedTokens, 0)
			costKnown = known && !status.CostUnknown
			projectedCost += cost
		}
		percent := quotaPercent(quota, projectedRequests, projectedTokens, projectedCost)
		blocked := ""
		switch {
		case quota.MaxRequests > 0 && projectedRequests > quota.MaxRequests:
			blocked = fmt.Sprintf("request budget used up (%d/%d)", status.Requests, quota.MaxRequests)
		case quota.MaxTokens > 0 && projectedTokens > quota.MaxTokens:
			blocked = fmt.Sprintf("token budget would be passed (%d/%d tokens)", status.Tokens, quota.MaxTokens)
		case quota.MaxEstimatedCost > 0 && !costKnown:
			blocked = "estimated cost is unknown for this model; add a price row or raise the quota"
		case quota.MaxEstimatedCost > 0 && projectedCost > quota.MaxEstimatedCost:
			blocked = fmt.Sprintf("estimated cost budget would be passed (%s %.4f/%.2f)", quota.Currency, status.EstimatedCost, quota.MaxEstimatedCost)
		}
		if blocked != "" {
			decision.Allowed = false
			decision.BlockedBy = append(decision.BlockedBy, status.Label+" — "+blocked)
		} else if percent >= 80 {
			decision.Warnings = append(decision.Warnings,
				fmt.Sprintf("%s is at %.0f%% of its budget.", status.Label, percent))
		}
	}
	return decision
}

func quotaTimezoneOffset(request *http.Request) int {
	offset, _ := strconv.Atoi(request.URL.Query().Get("tzOffsetMinutes"))
	if offset < -14*60 || offset > 14*60 {
		return 0
	}
	return offset
}

func (config serverConfig) quotaResponse(quotaCfg quotaConfig, tzOffsetMinutes int) map[string]any {
	return map[string]any{
		"quotas": quotaCfg.Quotas,
		"prices": mergedPrices(quotaCfg.Prices),
		"statuses": config.quotaStatuses(quotaCfg, time.Now().UTC(), tzOffsetMinutes),
	}
}

// handleQuotas serves the quota records, merged price table, and status.
func (config serverConfig) handleQuotas(response http.ResponseWriter, request *http.Request) {
	writeJSON(response, http.StatusOK, config.quotaResponse(config.loadQuotaConfig(), quotaTimezoneOffset(request)))
}

func (config serverConfig) handleSaveQuotas(response http.ResponseWriter, request *http.Request) {
	var body quotaConfig
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	// Only edited price rows are stored; defaults stay dated in code.
	edited := []priceEntry{}
	for _, price := range body.Prices {
		if price.Edited {
			edited = append(edited, price)
		}
	}
	body.Prices = edited
	clean, err := sanitizeQuotaConfig(body)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if err := config.saveQuotaConfig(clean); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	writeJSON(response, http.StatusOK, config.quotaResponse(clean, quotaTimezoneOffset(request)))
}

// handleQuotaCheck is the preflight the browser runs before a turn, so a
// manual turn can stop-and-ask and an automatic task can stop cleanly.
// The server checks again inside /api/chat, candidate by candidate.
func (config serverConfig) handleQuotaCheck(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Candidates      []quotaCandidate `json:"candidates"`
		TzOffsetMinutes int              `json:"tzOffsetMinutes"`
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if len(body.Candidates) == 0 || len(body.Candidates) > 8 {
		writeError(response, http.StatusBadRequest, fmt.Errorf("send between 1 and 8 candidates"))
		return
	}
	offset := body.TzOffsetMinutes
	if offset < -14*60 || offset > 14*60 {
		offset = 0
	}
	decisions := []quotaDecision{}
	anyAllowed := false
	for _, candidate := range body.Candidates {
		candidate.ProviderID = cleanQuotaText(candidate.ProviderID, 80)
		candidate.Provider = cleanQuotaText(candidate.Provider, 80)
		candidate.Model = cleanQuotaText(candidate.Model, 200)
		candidate.Tier = sanitizeTier(candidate.Tier)
		candidate.Task = sanitizeUsageLabel(candidate.Task, "chat")
		if candidate.EstimatedTokens < 0 {
			candidate.EstimatedTokens = 0
		}
		if candidate.EstimatedTokens > 10_000_000 {
			candidate.EstimatedTokens = 10_000_000
		}
		decision := config.checkQuotaCandidate(candidate, time.Now().UTC(), offset)
		anyAllowed = anyAllowed || decision.Allowed
		decisions = append(decisions, decision)
	}
	writeJSON(response, http.StatusOK, map[string]any{
		"allowed": anyAllowed, "decisions": decisions,
	})
}
