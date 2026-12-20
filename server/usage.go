package main

// Usage ledger and model cooldowns for agent calls. Counts and labels
// only: never prompt or answer text, never keys. Both live in the config
// folder next to the provider registry, outside the workspace.

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// usageEntry is one provider or harness call Codecelot made.
type usageEntry struct {
	At                string `json:"at"`
	Route             string `json:"route"` // direct or harness
	ProviderID        string `json:"providerId"`
	Provider          string `json:"provider"`
	Model             string `json:"model"`
	Tier              string `json:"tier"`
	Task              string `json:"task"`
	Automatic         bool   `json:"automatic,omitempty"`
	InputTokens       int    `json:"inputTokens"`
	CachedInputTokens int    `json:"cachedInputTokens,omitempty"`
	OutputTokens      int    `json:"outputTokens"`
	TotalTokens       int    `json:"totalTokens"`
	Measured          bool   `json:"measured"`
	Status            int    `json:"status,omitempty"`
	OK                bool   `json:"ok"`
	FellBackFrom      string `json:"fellBackFrom,omitempty"`
	Milliseconds      int64  `json:"milliseconds,omitempty"`
}

// modelCooldown remembers a capacity failure so the next turn goes
// straight to a working model instead of re-hitting the limit.
type modelCooldown struct {
	ProviderID string `json:"providerId"`
	Provider   string `json:"provider"`
	Model      string `json:"model"`
	Until      string `json:"until"`
	Reason     string `json:"reason"`
	Status     int    `json:"status"`
}

// usageGroup is one summary row: a provider, model, tier, or task.
type usageGroup struct {
	Key               string `json:"key"`
	ProviderID        string `json:"providerId,omitempty"`
	Provider          string `json:"provider,omitempty"`
	Model             string `json:"model,omitempty"`
	Tier              string `json:"tier,omitempty"`
	Task              string `json:"task,omitempty"`
	Requests          int    `json:"requests"`
	Failures          int    `json:"failures"`
	Fallbacks         int    `json:"fallbacks"`
	InputTokens       int    `json:"inputTokens"`
	CachedInputTokens int    `json:"cachedInputTokens,omitempty"`
	OutputTokens      int    `json:"outputTokens"`
	TotalTokens       int    `json:"totalTokens"`
	MeasuredRequests  int    `json:"measuredRequests"`
	EstimatedRequests int    `json:"estimatedRequests"`
}

var usageFileMutex sync.Mutex

func (config serverConfig) configPath(name string) string {
	dir := config.configDir
	if dir == "" {
		dir = configDirPath()
	}
	return filepath.Join(dir, name)
}

// usageLedgerPath rotates monthly: usage-2026-12.jsonl, append-only.
func (config serverConfig) usageLedgerPath(at time.Time) string {
	return config.configPath("usage-" + at.UTC().Format("2006-01") + ".jsonl")
}

func (config serverConfig) cooldownsPath() string {
	return config.configPath("model-cooldowns.json")
}

// estimateTokens is the labelled fallback when a provider reports no
// usage: roughly four characters per token, never presented as measured.
func estimateTokens(text string) int {
	if text == "" {
		return 0
	}
	return (len([]rune(text)) + 3) / 4
}

// providerUsageTokens reads usage from either API style. Measured is
// true only when the provider actually reported token counts.
func providerUsageTokens(data []byte) (input int, output int, total int, measured bool) {
	var parsed struct {
		Usage *struct {
			PromptTokens     *int `json:"prompt_tokens"`
			CompletionTokens *int `json:"completion_tokens"`
			InputTokens      *int `json:"input_tokens"`
			OutputTokens     *int `json:"output_tokens"`
			TotalTokens      *int `json:"total_tokens"`
		} `json:"usage"`
	}
	if json.Unmarshal(data, &parsed) != nil || parsed.Usage == nil {
		return 0, 0, 0, false
	}
	usage := parsed.Usage
	if usage.PromptTokens != nil {
		input = *usage.PromptTokens
	} else if usage.InputTokens != nil {
		input = *usage.InputTokens
	}
	if usage.CompletionTokens != nil {
		output = *usage.CompletionTokens
	} else if usage.OutputTokens != nil {
		output = *usage.OutputTokens
	}
	if usage.TotalTokens != nil {
		total = *usage.TotalTokens
	}
	if total == 0 {
		total = input + output
	}
	measured = usage.PromptTokens != nil || usage.CompletionTokens != nil ||
		usage.InputTokens != nil || usage.OutputTokens != nil || usage.TotalTokens != nil
	return input, output, total, measured
}

// recordUsage appends one entry. A ledger failure never fails the turn:
// the answer matters more than the meter, and Settings will simply show
// one call fewer.
func (config serverConfig) recordUsage(entry usageEntry) usageEntry {
	if entry.At == "" {
		entry.At = time.Now().UTC().Format(time.RFC3339)
	}
	if entry.TotalTokens == 0 {
		entry.TotalTokens = entry.InputTokens + entry.OutputTokens
	}
	at, err := time.Parse(time.RFC3339, entry.At)
	if err != nil {
		at = time.Now().UTC()
		entry.At = at.Format(time.RFC3339)
	}
	data, err := json.Marshal(entry)
	if err != nil {
		return entry
	}
	usageFileMutex.Lock()
	defer usageFileMutex.Unlock()
	path := config.usageLedgerPath(at)
	if os.MkdirAll(filepath.Dir(path), 0o700) != nil {
		return entry
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return entry
	}
	defer file.Close()
	_ = file.Chmod(0o600)
	_, _ = file.Write(append(data, '\n'))
	return entry
}

// loadUsageEntries reads the ledger months that can contain the local
// day being summarised (a timezone can push entries across a month edge).
func (config serverConfig) loadUsageEntries(day time.Time) []usageEntry {
	entries := []usageEntry{}
	seenMonths := map[string]bool{}
	for _, offset := range []int{-2, -1, 0, 1} {
		month := day.AddDate(0, 0, offset).UTC().Format("2006-01")
		if seenMonths[month] {
			continue
		}
		seenMonths[month] = true
		data, err := os.ReadFile(config.configPath("usage-" + month + ".jsonl"))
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

func (config serverConfig) loadCooldowns() []modelCooldown {
	usageFileMutex.Lock()
	defer usageFileMutex.Unlock()
	return config.loadCooldownsLocked()
}

func (config serverConfig) loadCooldownsLocked() []modelCooldown {
	var cooldowns []modelCooldown
	data, err := os.ReadFile(config.cooldownsPath())
	if err == nil {
		_ = json.Unmarshal(data, &cooldowns)
	}
	if cooldowns == nil {
		cooldowns = []modelCooldown{}
	}
	return cooldowns
}

func (config serverConfig) saveCooldownsLocked(cooldowns []modelCooldown) {
	path := config.cooldownsPath()
	if os.MkdirAll(filepath.Dir(path), 0o700) != nil {
		return
	}
	data, err := json.MarshalIndent(cooldowns, "", "  ")
	if err != nil {
		return
	}
	temp := path + ".tmp"
	if os.WriteFile(temp, append(data, '\n'), 0o600) == nil {
		_ = os.Chmod(temp, 0o600)
		_ = os.Rename(temp, path)
	}
}

// activeCooldowns returns unexpired cooldowns, pruning the file as it goes.
func (config serverConfig) activeCooldowns(now time.Time) []modelCooldown {
	usageFileMutex.Lock()
	defer usageFileMutex.Unlock()
	kept := []modelCooldown{}
	for _, cooldown := range config.loadCooldownsLocked() {
		until, err := time.Parse(time.RFC3339, cooldown.Until)
		if err == nil && until.After(now) {
			kept = append(kept, cooldown)
		}
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].Until < kept[j].Until })
	config.saveCooldownsLocked(kept)
	return kept
}

func (config serverConfig) cooldownFor(providerID string, model string, now time.Time) (modelCooldown, bool) {
	for _, cooldown := range config.activeCooldowns(now) {
		if cooldown.ProviderID == providerID && cooldown.Model == model {
			return cooldown, true
		}
	}
	return modelCooldown{}, false
}

func (config serverConfig) setCooldown(cooldown modelCooldown) {
	usageFileMutex.Lock()
	defer usageFileMutex.Unlock()
	next := []modelCooldown{}
	for _, existing := range config.loadCooldownsLocked() {
		if existing.ProviderID != cooldown.ProviderID || existing.Model != cooldown.Model {
			next = append(next, existing)
		}
	}
	next = append(next, cooldown)
	config.saveCooldownsLocked(next)
}

func (config serverConfig) clearCooldown(providerID string, model string) {
	usageFileMutex.Lock()
	defer usageFileMutex.Unlock()
	next := []modelCooldown{}
	for _, existing := range config.loadCooldownsLocked() {
		if existing.ProviderID != providerID || existing.Model != model {
			next = append(next, existing)
		}
	}
	config.saveCooldownsLocked(next)
}

// capacityFailure is the only kind that falls back: rate-limited or the
// model is temporarily unavailable. A bad key or refused prompt would
// fail on every model, so those stop and show the real error.
func capacityFailure(status int) bool {
	return status == http.StatusTooManyRequests ||
		status == http.StatusServiceUnavailable ||
		status == 529 // provider overloaded
}

func capacityReason(status int) string {
	if status == http.StatusTooManyRequests {
		return "rate-limited"
	}
	return "temporarily unavailable"
}

// retryAfterDelay reads Retry-After (seconds or a date), capped so a
// provider cannot park a model for a day by accident. Defaults keep a
// busy model out of the next turn without hiding it for long.
func retryAfterDelay(header string, status int, now time.Time) time.Duration {
	delay := 30 * time.Second
	if status == http.StatusTooManyRequests {
		delay = time.Minute
	}
	header = strings.TrimSpace(header)
	if seconds, err := strconv.Atoi(header); err == nil && seconds > 0 {
		delay = time.Duration(seconds) * time.Second
	} else if when, err := http.ParseTime(header); err == nil && when.After(now) {
		delay = when.Sub(now)
	}
	if delay < 5*time.Second {
		delay = 5 * time.Second
	}
	if delay > time.Hour {
		delay = time.Hour
	}
	return delay
}

func sanitizeUsageLabel(value string, fallback string) string {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 60 {
		return fallback
	}
	for _, char := range value {
		if char < 32 || char == 127 {
			return fallback
		}
	}
	return value
}

func sanitizeTier(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "light", "standard", "heavy":
		return strings.ToLower(strings.TrimSpace(value))
	}
	return "standard"
}

func summarizeUsage(entries []usageEntry, date string, tzOffsetMinutes int) map[string]any {
	today := []usageEntry{}
	for _, entry := range entries {
		at, err := time.Parse(time.RFC3339, entry.At)
		if err != nil {
			continue
		}
		// The browser sends its UTC offset, so "today" is the user's day,
		// not the container's.
		local := at.UTC().Add(-time.Duration(tzOffsetMinutes) * time.Minute)
		if local.Format("2006-01-02") == date {
			today = append(today, entry)
		}
	}
	group := func(keyOf func(usageEntry) (string, usageGroup)) []usageGroup {
		byKey := map[string]*usageGroup{}
		order := []string{}
		for _, entry := range today {
			key, seed := keyOf(entry)
			row, ok := byKey[key]
			if !ok {
				copy := seed
				copy.Key = key
				byKey[key] = &copy
				row = &copy
				order = append(order, key)
			}
			row.Requests++
			if !entry.OK {
				row.Failures++
			}
			if entry.FellBackFrom != "" {
				row.Fallbacks++
			}
			row.InputTokens += entry.InputTokens
			row.CachedInputTokens += entry.CachedInputTokens
			row.OutputTokens += entry.OutputTokens
			row.TotalTokens += entry.TotalTokens
			if entry.Measured {
				row.MeasuredRequests++
			} else {
				row.EstimatedRequests++
			}
		}
		rows := make([]usageGroup, 0, len(order))
		for _, key := range order {
			rows = append(rows, *byKey[key])
		}
		sort.Slice(rows, func(i, j int) bool {
			if rows[i].TotalTokens != rows[j].TotalTokens {
				return rows[i].TotalTokens > rows[j].TotalTokens
			}
			return rows[i].Key < rows[j].Key
		})
		return rows
	}
	totals := usageGroup{Key: "today"}
	for _, entry := range today {
		totals.Requests++
		if !entry.OK {
			totals.Failures++
		}
		if entry.FellBackFrom != "" {
			totals.Fallbacks++
		}
		totals.InputTokens += entry.InputTokens
		totals.CachedInputTokens += entry.CachedInputTokens
		totals.OutputTokens += entry.OutputTokens
		totals.TotalTokens += entry.TotalTokens
		if entry.Measured {
			totals.MeasuredRequests++
		} else {
			totals.EstimatedRequests++
		}
	}
	return map[string]any{
		"date":  date,
		"today": totals,
		"byProvider": group(func(entry usageEntry) (string, usageGroup) {
			return entry.ProviderID, usageGroup{ProviderID: entry.ProviderID, Provider: entry.Provider}
		}),
		"byModel": group(func(entry usageEntry) (string, usageGroup) {
			return entry.ProviderID + "|" + entry.Model, usageGroup{ProviderID: entry.ProviderID, Provider: entry.Provider, Model: entry.Model}
		}),
		"byTier": group(func(entry usageEntry) (string, usageGroup) {
			return entry.Tier, usageGroup{Tier: entry.Tier}
		}),
		"byTask": group(func(entry usageEntry) (string, usageGroup) {
			return entry.Task, usageGroup{Task: entry.Task}
		}),
		"entries": len(today),
	}
}

// handleUsageSummary serves Settings ▸ Agent "Usage today" plus the
// active model cooldowns, so a busy model is visible before the next turn.
func (config serverConfig) handleUsageSummary(response http.ResponseWriter, request *http.Request) {
	now := time.Now().UTC()
	date := strings.TrimSpace(request.URL.Query().Get("date"))
	day, err := time.Parse("2006-01-02", date)
	if err != nil {
		day = now
		date = now.Format("2006-01-02")
	}
	offset, _ := strconv.Atoi(request.URL.Query().Get("tzOffsetMinutes"))
	if offset < -14*60 || offset > 14*60 {
		offset = 0
	}
	summary := summarizeUsage(config.loadUsageEntries(day), date, offset)
	summary["cooldowns"] = config.activeCooldowns(now)
	writeJSON(response, http.StatusOK, summary)
}

// handleRecordUsage records a harness turn. The harness does not report
// token counts to Codecelot, so the browser sends text lengths and the
// entry is always labelled estimated.
func (config serverConfig) handleRecordUsage(response http.ResponseWriter, request *http.Request) {
	var body struct {
		ProviderID   string `json:"providerId"`
		Provider     string `json:"provider"`
		Model        string `json:"model"`
		Tier         string `json:"tier"`
		Task         string `json:"task"`
		Automatic    bool   `json:"automatic"`
		InputTokens  int    `json:"inputTokens"`
		OutputTokens int    `json:"outputTokens"`
		OK           bool   `json:"ok"`
		Milliseconds int64  `json:"milliseconds"`
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	clamp := func(value int) int {
		if value < 0 {
			return 0
		}
		if value > 10_000_000 {
			return 10_000_000
		}
		return value
	}
	entry := config.recordUsage(usageEntry{
		Route:       "harness",
		ProviderID:  sanitizeUsageLabel(body.ProviderID, "harness"),
		Provider:    sanitizeUsageLabel(body.Provider, "OpenCode harness"),
		Model:       sanitizeUsageLabel(body.Model, "harness model"),
		Tier:        sanitizeTier(body.Tier),
		Task:        sanitizeUsageLabel(body.Task, "chat"),
		Automatic:   body.Automatic,
		InputTokens: clamp(body.InputTokens), OutputTokens: clamp(body.OutputTokens),
		Measured: false, OK: body.OK, Milliseconds: body.Milliseconds,
	})
	writeJSON(response, http.StatusOK, map[string]any{"ok": true, "usage": entry})
}

// providerCachedTokens reads cached-prefix input tokens from either
// API style (OpenAI prompt/input_tokens_details, Anthropic
// cache_read_input_tokens, Gemini cachedContentTokenCount via the
// OpenAI-compatible usage block). Zero when unreported: cached is a
// discount subset of input, never added to totals.
func providerCachedTokens(data []byte) int {
	var parsed struct {
		Usage *struct {
			CacheReadInputTokens *int `json:"cache_read_input_tokens"`
			PromptDetails        *struct {
				CachedTokens *int `json:"cached_tokens"`
			} `json:"prompt_tokens_details"`
			InputDetails *struct {
				CachedTokens *int `json:"cached_tokens"`
			} `json:"input_tokens_details"`
		} `json:"usage"`
	}
	if json.Unmarshal(data, &parsed) != nil || parsed.Usage == nil {
		return 0
	}
	if parsed.Usage.CacheReadInputTokens != nil {
		return *parsed.Usage.CacheReadInputTokens
	}
	if parsed.Usage.PromptDetails != nil && parsed.Usage.PromptDetails.CachedTokens != nil {
		return *parsed.Usage.PromptDetails.CachedTokens
	}
	if parsed.Usage.InputDetails != nil && parsed.Usage.InputDetails.CachedTokens != nil {
		return *parsed.Usage.InputDetails.CachedTokens
	}
	return 0
}
