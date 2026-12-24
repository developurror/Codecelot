package main

// Agent providers: direct model APIs only in this slice. Codecelot owns the
// loop; the model only proposes changes and fixed code applies them after the
// user accepts. Keys live in the config folder, outside the workspace, and
// are never returned to the browser.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
)

// providerRequestTimeout caps one provider call so chat cannot hang forever.
const providerRequestTimeout = 60 * time.Second

// defaultSegmentTokenBudget is only a preset suggestion for free-tier
// providers. Each provider row may set its own segmentTokenBudget;
// zero means no segment cap.
const defaultSegmentTokenBudget = 80000

// Tool-loop limits are per provider row (maxToolRounds/maxToolCalls in
// model settings); zero keeps these defaults.
const defaultMaxToolRounds = 20
const defaultMaxToolCalls = 50

// maxProviderBodyBytes caps provider responses and chat requests.
const maxProviderBodyBytes = 1 << 20

var envNamePattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// storedProvider is the on-disk shape. APIKey stays server-side only.
type storedProvider struct {
	ID               string     `json:"id"`
	Name             string     `json:"name"`
	Kind             string     `json:"kind"`
	BaseURL          string     `json:"baseUrl"`
	Model            string     `json:"model"`
	APIKeyRef        string     `json:"apiKeyRef,omitempty"`
	APIKey           string     `json:"apiKey,omitempty"`
	Category         string     `json:"category,omitempty"` // cloud or local
	Local            bool       `json:"local,omitempty"`    // derived from Category, kept for older rows
	Note             string     `json:"note,omitempty"`
	StructuredOutput string     `json:"structuredOutput,omitempty"` // auto, on, or off
	APIStyle         string     `json:"apiStyle,omitempty"`         // chat or responses
	DataUse          string     `json:"dataUse,omitempty"`
	TierModels       tierModels `json:"tierModels,omitempty"`
	SegmentTokenBudget int        `json:"segmentTokenBudget,omitempty"`
	MaxToolRounds      int        `json:"maxToolRounds,omitempty"`
	MaxToolCalls       int        `json:"maxToolCalls,omitempty"`
}

type tierModels struct {
	Light    string `json:"light,omitempty"`
	Standard string `json:"standard,omitempty"`
	Heavy    string `json:"heavy,omitempty"`
}

// providerInput is what the browser may send. APIKey is write-only: an empty
// value keeps the stored key, ClearKey removes it.
type providerInput struct {
	ID               string     `json:"id"`
	Name             string     `json:"name"`
	Kind             string     `json:"kind"`
	BaseURL          string     `json:"baseUrl"`
	Model            string     `json:"model"`
	APIKeyRef        string     `json:"apiKeyRef,omitempty"`
	APIKey           string     `json:"apiKey,omitempty"`
	ClearKey         bool       `json:"clearKey,omitempty"`
	Category         string     `json:"category,omitempty"` // cloud or local
	Local            bool       `json:"local,omitempty"`    // older clients; category wins
	Note             string     `json:"note,omitempty"`
	StructuredOutput string     `json:"structuredOutput,omitempty"`
	APIStyle         string     `json:"apiStyle,omitempty"`
	DataUse          string     `json:"dataUse,omitempty"`
	TierModels       tierModels `json:"tierModels,omitempty"`
	SegmentTokenBudget int        `json:"segmentTokenBudget,omitempty"`
	MaxToolRounds      int        `json:"maxToolRounds,omitempty"`
	MaxToolCalls       int        `json:"maxToolCalls,omitempty"`
}

// publicProvider is what the browser may see: key presence, never the key.
type publicProvider struct {
	ID               string               `json:"id"`
	Name             string               `json:"name"`
	Kind             string               `json:"kind"`
	BaseURL          string               `json:"baseUrl"`
	Model            string               `json:"model"`
	APIKeyRef        string               `json:"apiKeyRef,omitempty"`
	HasKey           bool                 `json:"hasKey"`
	KeySource        string               `json:"keySource"`       // stored, env, or none
	Category         string               `json:"category"`        // cloud or local
	Local            bool                 `json:"local,omitempty"` // derived from Category
	Note             string               `json:"note,omitempty"`
	StructuredOutput string               `json:"structuredOutput"`
	APIStyle         string               `json:"apiStyle"`
	DataUse          string               `json:"dataUse"`
	TierModels       tierModels           `json:"tierModels"`
	SegmentTokenBudget int        `json:"segmentTokenBudget,omitempty"`
	MaxToolRounds      int        `json:"maxToolRounds,omitempty"`
	MaxToolCalls       int        `json:"maxToolCalls,omitempty"`
	Models           []string             `json:"models,omitempty"`
	ModelEntries     []providerModelEntry `json:"modelEntries,omitempty"`
	ModelCount       int                  `json:"modelCount,omitempty"`
	ModelsFetchedAt  string               `json:"modelsFetchedAt,omitempty"`
	LastTestAt       string               `json:"lastTestAt,omitempty"`
	LastTestOk       *bool                `json:"lastTestOk,omitempty"`
	LastTestMessage  string               `json:"lastTestMessage,omitempty"`
}

type providerModelEntry struct {
	ID            string `json:"id"`
	ContextTokens int    `json:"contextTokens,omitempty"`
	PricingFree   bool   `json:"pricingFree,omitempty"`
}

type providerModelCache struct {
	Entries   []providerModelEntry `json:"entries,omitempty"`
	Count     int                  `json:"count,omitempty"`
	FetchedAt string               `json:"fetchedAt,omitempty"`
	TestAt    string               `json:"testAt,omitempty"`
	TestOk    *bool                `json:"testOk,omitempty"`
	TestNote  string               `json:"testNote,omitempty"`
}

type providerFile struct {
	Providers []storedProvider `json:"providers"`
}

// configDirPath resolves where provider settings live: CODECELOT_CONFIG_DIR,
// else /config when it exists (Docker volume), else ~/.config/codecelot.
// Never inside the workspace.
func configDirPath() string {
	if dir := os.Getenv("CODECELOT_CONFIG_DIR"); dir != "" {
		return dir
	}
	if info, err := os.Stat("/config"); err == nil && info.IsDir() {
		return "/config"
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".config", "codecelot")
	}
	return ".codecelot-config"
}

func (config serverConfig) providersPath() string {
	dir := config.configDir
	if dir == "" {
		dir = configDirPath()
	}
	return filepath.Join(dir, "providers.json")
}

// loadProviders reads the registry; a missing file means no providers yet.
func (config serverConfig) loadProviders() ([]storedProvider, error) {
	data, err := os.ReadFile(config.providersPath())
	if os.IsNotExist(err) {
		return []storedProvider{}, nil
	}
	if err != nil {
		return nil, err
	}
	var file providerFile
	if err := json.Unmarshal(data, &file); err != nil {
		return nil, fmt.Errorf("provider settings are not valid JSON: %w", err)
	}
	if file.Providers == nil {
		file.Providers = []storedProvider{}
	}
	for index := range file.Providers {
		file.Providers[index] = normalizeStoredProvider(file.Providers[index])
	}
	return file.Providers, nil
}

// saveProviders writes the registry with owner-only permissions, atomically.
func (config serverConfig) saveProviders(providers []storedProvider) error {
	path := config.providersPath()
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(providerFile{Providers: providers}, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, append(data, '\n'), 0o600)
}

// Model cache: fetched entries + last test, config folder, owner-only.
func (config serverConfig) modelCachePath() string {
	dir := config.configDir
	if dir == "" {
		dir = configDirPath()
	}
	return filepath.Join(dir, "provider-models.json")
}
func (config serverConfig) loadModelCache() map[string]providerModelCache {
	out := map[string]providerModelCache{}
	data, err := os.ReadFile(config.modelCachePath())
	if err == nil {
		_ = json.Unmarshal(data, &out)
	}
	return out
}
func (config serverConfig) saveModelCache(cache map[string]providerModelCache) {
	path := config.modelCachePath()
	if os.MkdirAll(filepath.Dir(path), 0o700) != nil {
		return
	}
	data, err := json.MarshalIndent(cache, "", "  ")
	if err != nil {
		return
	}
	_ = writeFileAtomic(path, append(data, '\n'), 0o600)
}
func (config serverConfig) recordModelFetch(id string, entries []providerModelEntry, total int) string {
	cache := config.loadModelCache()
	entry := cache[id]
	entry.Entries, entry.Count = entries, total
	entry.FetchedAt = time.Now().UTC().Format(time.RFC3339)
	cache[id] = entry
	config.saveModelCache(cache)
	return entry.FetchedAt
}
func (config serverConfig) recordProviderTest(id string, ok bool, message string) string {
	cache := config.loadModelCache()
	entry := cache[id]
	entry.TestAt = time.Now().UTC().Format(time.RFC3339)
	entry.TestOk, entry.TestNote = &ok, message
	cache[id] = entry
	config.saveModelCache(cache)
	return entry.TestAt
}
func (config serverConfig) publicWithCache(provider storedProvider) publicProvider {
	public := toPublicProvider(provider)
	if cached, ok := config.loadModelCache()[provider.ID]; ok {
		public.ModelEntries, public.ModelCount = cached.Entries, cached.Count
		public.ModelsFetchedAt = cached.FetchedAt
		public.LastTestAt, public.LastTestOk, public.LastTestMessage = cached.TestAt, cached.TestOk, cached.TestNote
		for _, entry := range cached.Entries {
			public.Models = append(public.Models, entry.ID)
		}
	}
	return public
}

// providerKey resolves the secret for one provider: stored key first, then
// the environment variable named by APIKeyRef (or CODECELOT_SECRET_<REF>).
func providerKey(provider storedProvider) (string, string) {
	if provider.APIKey != "" {
		return provider.APIKey, "stored"
	}
	if provider.APIKeyRef != "" {
		if value := os.Getenv(provider.APIKeyRef); value != "" {
			return value, "env"
		}
		if value := os.Getenv("CODECELOT_SECRET_" + strings.ToUpper(provider.APIKeyRef)); value != "" {
			return value, "env"
		}
	}
	return "", "none"
}

// normalizeProviderCategory derives the section: an explicit category
// wins, older rows fall back to their local tick.
func normalizeProviderCategory(category string, local bool) string {
	switch strings.ToLower(strings.TrimSpace(category)) {
	case "local":
		return "local"
	case "cloud":
		return "cloud"
	}
	if local {
		return "local"
	}
	return "cloud"
}

func providerIsLocal(category string, local bool) bool {
	return normalizeProviderCategory(category, local) == "local"
}

// migratedProviderName renames old preset rows by company. A name the
// user typed themselves is left alone.
func migratedProviderName(name string) string {
	switch name {
	case "Gemini free":
		return "Google AI Studio"
	case "OpenRouter free":
		return "OpenRouter"
	case "Meta Muse":
		return "Meta"
	case "Local Ollama":
		return "Ollama"
	case "Custom":
		return "Custom cloud"
	}
	return name
}

// normalizeStoredProvider migrates one saved row: company name, category
// from the old local tick, Local kept as the derived mirror.
func normalizeStoredProvider(provider storedProvider) storedProvider {
	provider.Name = migratedProviderName(provider.Name)
	provider.Category = normalizeProviderCategory(provider.Category, provider.Local)
	provider.Local = provider.Category == "local"
	return provider
}

func toPublicProvider(provider storedProvider) publicProvider {
	provider = normalizeStoredProvider(provider)
	key, source := providerKey(provider)
	return publicProvider{
		ID: provider.ID, Name: provider.Name, Kind: provider.Kind,
		BaseURL: provider.BaseURL, Model: provider.Model,
		APIKeyRef: provider.APIKeyRef, HasKey: key != "", KeySource: source,
		Category: provider.Category, Local: provider.Local, Note: provider.Note,
		StructuredOutput: normalizeStructuredOutput(provider.StructuredOutput),
		APIStyle:         effectiveAPIStyle(provider),
		DataUse:          normalizeDataUse(provider.DataUse, provider.Local),
		TierModels:       provider.TierModels,
		SegmentTokenBudget: provider.SegmentTokenBudget,
		MaxToolRounds:      provider.MaxToolRounds,
		MaxToolCalls:       provider.MaxToolCalls,
	}
}

// validateProviderInput checks one registry row before it is stored or used.
func validateProviderInput(input providerInput) error {
	if strings.TrimSpace(input.Name) == "" {
		return fmt.Errorf("provider needs a name")
	}
	if input.Kind != "" && input.Kind != "direct-api" {
		return fmt.Errorf("only direct-api providers are supported in this slice")
	}
	if strings.TrimSpace(input.Model) == "" {
		return fmt.Errorf("provider needs a model name")
	}
	switch normalizeStructuredOutput(input.StructuredOutput) {
	case "auto", "on", "off":
	default:
		return fmt.Errorf("structuredOutput must be auto, on, or off")
	}
	switch normalizeAPIStyle(input.APIStyle) {
	case "chat", "responses":
	default:
		return fmt.Errorf("apiStyle must be chat or responses")
	}
	if category := strings.ToLower(strings.TrimSpace(input.Category)); category != "" && category != "cloud" && category != "local" {
		return fmt.Errorf("category must be cloud or local")
	}
	switch normalizeDataUse(input.DataUse, providerIsLocal(input.Category, input.Local)) {
	case "free-training", "paid-no-training", "local-private", "unknown":
	default:
		return fmt.Errorf("dataUse is not a known label")
	}
	if input.SegmentTokenBudget < 0 {
		return fmt.Errorf("segmentTokenBudget must be zero or more")
	}
	if input.MaxToolRounds < 0 {
		return fmt.Errorf("maxToolRounds must be zero or more")
	}
	if input.MaxToolCalls < 0 {
		return fmt.Errorf("maxToolCalls must be zero or more")
	}
	if input.APIKeyRef != "" && !envNamePattern.MatchString(input.APIKeyRef) {
		return fmt.Errorf("apiKeyRef must be an environment variable name")
	}
	_, err := parseProviderBaseURL(input.BaseURL, providerIsLocal(input.Category, input.Local))
	return err
}

// normalizeStructuredOutput defaults empty to auto (try, fall back once).
func normalizeStructuredOutput(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if value == "" {
		return "auto"
	}
	return value
}

// normalizeAPIStyle defaults empty to chat completions, the original style.
// Some models (Muse Spark on OpenCode Zen) are only served by the newer
// Responses endpoint, so those providers set "responses".
func normalizeAPIStyle(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if value == "" {
		return "chat"
	}
	return value
}

func normalizeDataUse(value string, local bool) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if value == "" {
		if local {
			return "local-private"
		}
		return "unknown"
	}
	return value
}

// effectiveAPIStyle is the style actually used. An explicit setting wins;
// a provider saved before this setting existed still works when it is
// Muse Spark on OpenCode Zen, which only answers on Responses.
func effectiveAPIStyle(provider storedProvider) string {
	if strings.TrimSpace(provider.APIStyle) != "" {
		return normalizeAPIStyle(provider.APIStyle)
	}
	if strings.Contains(provider.BaseURL, "opencode.ai/zen") &&
		strings.HasPrefix(provider.Model, "muse-spark") {
		return "responses"
	}
	return "chat"
}

// parseProviderBaseURL accepts http/https addresses. Private or loopback
// addresses need the local category (the Ollama-on-host exception);
// without it they are refused so a provider row cannot quietly point the
// server at the home network.
func parseProviderBaseURL(raw string, local bool) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Host == "" {
		return nil, fmt.Errorf("provider address is not a valid URL")
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return nil, fmt.Errorf("provider address must start with http:// or https://")
	}
	if parsed.User != nil {
		return nil, fmt.Errorf("provider address must not contain a password")
	}
	if !local && hostLooksPrivate(parsed.Hostname()) {
		return nil, fmt.Errorf("that address is on this computer or home network; set the provider category to Local if that is intended")
	}
	return parsed, nil
}

// hostLooksPrivate reports loopback, private, and link-local hosts, by name
// or by resolving the name. Resolution failure is not treated as private;
// the real request will fail plainly instead.
func hostLooksPrivate(host string) bool {
	lower := strings.ToLower(host)
	if lower == "localhost" || lower == "host.docker.internal" || strings.HasSuffix(lower, ".local") {
		return true
	}
	if ip := net.ParseIP(host); ip != nil {
		return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified()
	}
	addresses, err := net.LookupIP(host)
	if err != nil {
		return false
	}
	for _, ip := range addresses {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() {
			return true
		}
	}
	return false
}

func (config serverConfig) handleListProviders(response http.ResponseWriter, request *http.Request) {
	providers, err := config.loadProviders()
	if err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	public := make([]publicProvider, 0, len(providers))
	for _, provider := range providers {
		public = append(public, config.publicWithCache(provider))
	}
	writeJSON(response, http.StatusOK, map[string]any{"providers": public})
}

// handleSaveProviders replaces the registry. Empty apiKey keeps the stored
// key for that id; clearKey removes it. Keys are never echoed back.
func (config serverConfig) handleSaveProviders(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Providers []providerInput `json:"providers"`
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	existing, err := config.loadProviders()
	if err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	byID := map[string]storedProvider{}
	for _, provider := range existing {
		byID[provider.ID] = provider
	}
	next := []storedProvider{}
	seen := map[string]bool{}
	for index, input := range body.Providers {
		if err := validateProviderInput(input); err != nil {
			writeError(response, http.StatusBadRequest, err)
			return
		}
		id := strings.TrimSpace(input.ID)
		if id == "" {
			id = fmt.Sprintf("provider-%d", index+1)
		}
		if seen[id] {
			writeError(response, http.StatusBadRequest, fmt.Errorf("duplicate provider id %s", id))
			return
		}
		seen[id] = true
		stored := storedProvider{
			ID: id, Name: strings.TrimSpace(input.Name), Kind: "direct-api",
			BaseURL: strings.TrimRight(strings.TrimSpace(input.BaseURL), "/"),
			Model:   strings.TrimSpace(input.Model), APIKeyRef: strings.TrimSpace(input.APIKeyRef),
			Category:         normalizeProviderCategory(input.Category, input.Local),
			Local:            providerIsLocal(input.Category, input.Local),
			Note:             strings.TrimSpace(input.Note),
			StructuredOutput: normalizeStructuredOutput(input.StructuredOutput),
			APIStyle:         strings.ToLower(strings.TrimSpace(input.APIStyle)),
			DataUse:          normalizeDataUse(input.DataUse, providerIsLocal(input.Category, input.Local)),
			TierModels:       input.TierModels,
			SegmentTokenBudget: input.SegmentTokenBudget,
			MaxToolRounds:      input.MaxToolRounds,
			MaxToolCalls:       input.MaxToolCalls,
		}
		switch {
		case input.APIKey != "":
			stored.APIKey = input.APIKey
		case input.ClearKey:
			stored.APIKey = ""
		default:
			stored.APIKey = byID[id].APIKey
		}
		next = append(next, stored)
	}
	if err := config.saveProviders(next); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	public := make([]publicProvider, 0, len(next))
	for _, provider := range next {
		public = append(public, config.publicWithCache(provider))
	}
	writeJSON(response, http.StatusOK, map[string]any{"providers": public})
}

// resolveProviderInput merges a browser draft with the stored row so Test
// works before saving, without the browser ever holding the stored key.
func (config serverConfig) resolveProviderInput(input providerInput) (storedProvider, error) {
	if err := validateProviderInput(input); err != nil {
		return storedProvider{}, err
	}
	stored := storedProvider{
		ID: input.ID, Name: strings.TrimSpace(input.Name), Kind: "direct-api",
		BaseURL: strings.TrimRight(strings.TrimSpace(input.BaseURL), "/"),
		Model:   strings.TrimSpace(input.Model), APIKeyRef: strings.TrimSpace(input.APIKeyRef),
		APIKey:           input.APIKey,
		Category:         normalizeProviderCategory(input.Category, input.Local),
		Local:            providerIsLocal(input.Category, input.Local),
		Note:             strings.TrimSpace(input.Note),
		StructuredOutput: normalizeStructuredOutput(input.StructuredOutput),
		APIStyle:         strings.ToLower(strings.TrimSpace(input.APIStyle)),
		DataUse:          normalizeDataUse(input.DataUse, providerIsLocal(input.Category, input.Local)),
		TierModels:       input.TierModels,
		SegmentTokenBudget: input.SegmentTokenBudget,
		MaxToolRounds:      input.MaxToolRounds,
		MaxToolCalls:       input.MaxToolCalls,
	}
	if stored.APIKey == "" && !input.ClearKey && input.ID != "" {
		if existing, err := config.loadProviders(); err == nil {
			for _, provider := range existing {
				if provider.ID == input.ID {
					stored.APIKey = provider.APIKey
				}
			}
		}
	}
	return stored, nil
}

func (config serverConfig) findProvider(id string) (storedProvider, error) {
	providers, err := config.loadProviders()
	if err != nil {
		return storedProvider{}, err
	}
	for _, provider := range providers {
		if provider.ID == id {
			return provider, nil
		}
	}
	return storedProvider{}, fmt.Errorf("provider not found; add one in Settings")
}

// providerHTTPClient is shared; redirects stay on http/https and re-check
// the private-address rule for the provider's category.
func providerHTTPClient(local bool) *http.Client {
	return providerHTTPClientTimeout(local, providerRequestTimeout)
}

// providerHTTPClientTimeout is providerHTTPClient with a chosen cap.
// Streaming calls get a longer one: tokens arriving is progress, and
// the Stop button cancels through the request context.
func providerHTTPClientTimeout(local bool, timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout: timeout,
		CheckRedirect: func(request *http.Request, via []*http.Request) error {
			if len(via) >= 3 {
				return fmt.Errorf("too many redirects")
			}
			_, err := parseProviderBaseURL(request.URL.String(), local)
			return err
		},
	}
}

// callProvider performs one authenticated request and returns status + body.
// The key is only ever in the Authorization header, never in errors.
func callProvider(ctx context.Context, provider storedProvider, method, path string, payload any) (int, []byte, error) {
	status, data, _, err := callProviderWithHeaders(ctx, provider, method, path, payload)
	return status, data, err
}

// callProviderWithHeaders also returns response headers, so a capacity
// failure can read Retry-After for the model cooldown.
// providerRequest builds one authenticated provider request. The key
// is only ever in the Authorization header, never in errors.
func providerRequest(ctx context.Context, provider storedProvider, method, path string, payload any) (*http.Request, *url.URL, error) {
	base, err := parseProviderBaseURL(provider.BaseURL, provider.Local)
	if err != nil {
		return nil, nil, err
	}
	target := strings.TrimRight(base.String(), "/") + path
	var bodyReader io.Reader
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return nil, nil, err
		}
		bodyReader = bytes.NewReader(data)
	}
	request, err := http.NewRequestWithContext(ctx, method, target, bodyReader)
	if err != nil {
		return nil, nil, err
	}
	key, _ := providerKey(provider)
	if key != "" {
		request.Header.Set("Authorization", "Bearer "+key)
	}
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	return request, base, nil
}

func callProviderWithHeaders(ctx context.Context, provider storedProvider, method, path string, payload any) (int, []byte, http.Header, error) {
	request, base, err := providerRequest(ctx, provider, method, path, payload)
	if err != nil {
		return 0, nil, nil, err
	}
	response, err := providerHTTPClient(provider.Local).Do(request)
	if err != nil {
		return 0, nil, nil, fmt.Errorf("could not reach %s", base.Host)
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, maxProviderBodyBytes))
	if err != nil {
		return response.StatusCode, nil, response.Header, err
	}
	return response.StatusCode, data, response.Header, nil
}

// providerErrorDetail extracts the human message from common provider
// error shapes, including Google's array-wrapped error. Raw JSON is
// never shown to the user.
func providerErrorDetail(data []byte) string {
	type errorShape struct {
		Error struct {
			Message string `json:"message"`
			Status  string `json:"status"`
		} `json:"error"`
		Message string `json:"message"`
	}
	var single errorShape
	if json.Unmarshal(data, &single) == nil {
		if single.Error.Message != "" {
			return single.Error.Message
		}
		if single.Message != "" {
			return single.Message
		}
	}
	var list []errorShape
	if json.Unmarshal(data, &list) == nil {
		for _, item := range list {
			if item.Error.Message != "" {
				return item.Error.Message
			}
			if item.Message != "" {
				return item.Message
			}
		}
	}
	text := strings.TrimSpace(string(data))
	if strings.HasPrefix(text, "{") || strings.HasPrefix(text, "[") {
		return ""
	}
	return text
}

// providerErrorMessage turns a provider failure into one plain line.
// Capacity failures say what to do next instead of dumping provider JSON.
func providerErrorMessage(provider storedProvider, status int, data []byte) string {
	name := provider.Name
	if name == "" {
		name = "The provider"
	}
	model := provider.Model
	if capacityFailure(status) {
		if status == http.StatusTooManyRequests {
			return fmt.Sprintf("%s model %s is rate-limited right now (429). Wait a little, or check the free-tier limit in Settings.", name, model)
		}
		return fmt.Sprintf("%s model %s is busy right now (%d). This is usually temporary; try again shortly.", name, model, status)
	}
	key, _ := providerKey(provider)
	text := providerErrorDetail(data)
	if key != "" {
		text = strings.ReplaceAll(text, key, "[key hidden]")
	}
	if len(text) > 300 {
		text = text[:300] + "…"
	}
	hint := ""
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		hint = " Check the API key."
	case http.StatusNotFound:
		hint = " Check the address and model name."
	}
	if text == "" {
		return fmt.Sprintf("%s answered %d.%s", name, status, hint)
	}
	return fmt.Sprintf("%s answered %d: %s%s", name, status, text, hint)
}

// handleTestProvider checks one draft or saved provider: GET /models first,
// a tiny chat completion when the service has no models list.
func (config serverConfig) handleTestProvider(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Provider *providerInput `json:"provider"`
		ID       string         `json:"id"`
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	var provider storedProvider
	var err error
	if body.Provider != nil {
		provider, err = config.resolveProviderInput(*body.Provider)
	} else {
		provider, err = config.findProvider(body.ID)
	}
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	status, data, err := callProvider(request.Context(), provider, http.MethodGet, "/models", nil)
	if err != nil {
		testAt := config.recordProviderTest(provider.ID, false, err.Error())
		writeJSON(response, http.StatusOK, map[string]any{"ok": false, "message": err.Error(), "lastTestAt": testAt, "lastTestOk": false})
		return
	}
	if status >= 200 && status < 300 {
		entries, total := parseProviderModelEntries(data)
		names, _ := parseProviderModels(data)
		message := fmt.Sprintf("Connected to %s.", provider.Name)
		if total > 0 {
			message = fmt.Sprintf("Connected to %s. %d models listed.", provider.Name, total)
		}
		fetchedAt := config.recordModelFetch(provider.ID, entries, total)
		testAt := config.recordProviderTest(provider.ID, true, message)
		writeJSON(response, http.StatusOK, map[string]any{"ok": true, "message": message, "models": names, "modelEntries": entries, "modelCount": total, "modelsFetchedAt": fetchedAt, "lastTestAt": testAt, "lastTestOk": true})
		return
	}
	if status == http.StatusNotFound || status == http.StatusMethodNotAllowed {
		if effectiveAPIStyle(provider) == "responses" {
			status, data, err = callProvider(request.Context(), provider, http.MethodPost, "/responses", map[string]any{
				"model": provider.Model, "instructions": "", "input": "ping",
				"stream": false, "max_output_tokens": 16,
			})
		} else {
			status, data, err = callProvider(request.Context(), provider, http.MethodPost, "/chat/completions", map[string]any{
				"model": provider.Model, "max_tokens": 1,
				"messages": []map[string]string{{"role": "user", "content": "ping"}},
			})
		}
		if err == nil && status >= 200 && status < 300 {
			writeJSON(response, http.StatusOK, map[string]any{"ok": true, "message": fmt.Sprintf("Connected to %s (model %s answered).", provider.Name, provider.Model)})
			return
		}
	}
	message := providerErrorMessage(provider, status, data)
	testAt := config.recordProviderTest(provider.ID, false, message)
	writeJSON(response, http.StatusOK, map[string]any{"ok": false, "message": message, "lastTestAt": testAt, "lastTestOk": false})
}

// maxProviderModels caps the model id list sent to the browser.
const maxProviderModels = 200

func parseProviderModelEntries(data []byte) ([]providerModelEntry, int) {
	var models struct {
		Data []struct {
			ID            string `json:"id"`
			ContextLength int    `json:"context_length"`
			ContextTokens int    `json:"contextTokens"`
			Pricing       *struct {
				Prompt     string `json:"prompt"`
				Completion string `json:"completion"`
			} `json:"pricing"`
		} `json:"data"`
	}
	_ = json.Unmarshal(data, &models)
	seen := map[string]bool{}
	entries := []providerModelEntry{}
	for _, model := range models.Data {
		id := strings.TrimSpace(model.ID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		contextTokens := model.ContextLength
		if contextTokens == 0 {
			contextTokens = model.ContextTokens
		}
		free := model.Pricing != nil && isZeroPrice(model.Pricing.Prompt) && isZeroPrice(model.Pricing.Completion)
		entries = append(entries, providerModelEntry{ID: id, ContextTokens: contextTokens, PricingFree: free})
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].ID < entries[j].ID })
	total := len(entries)
	if len(entries) > maxProviderModels {
		entries = entries[:maxProviderModels]
	}
	return entries, total
}
func isZeroPrice(value string) bool {
	value = strings.TrimSpace(value)
	return value == "0" || value == "0.0" || value == "0.00"
}

// parseProviderModels reads an OpenAI-style /models reply: sorted, unique,
// non-empty ids, capped. Returns the ids and the total listed.
func parseProviderModels(data []byte) ([]string, int) {
	var models struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	_ = json.Unmarshal(data, &models)
	seen := map[string]bool{}
	names := []string{}
	for _, model := range models.Data {
		id := strings.TrimSpace(model.ID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		names = append(names, id)
	}
	sort.Strings(names)
	total := len(names)
	if len(names) > maxProviderModels {
		names = names[:maxProviderModels]
	}
	return names, total
}

// handleProviderModels lists model ids for one saved provider, so the
// Settings model field can offer real choices. Key stays server-side.
func (config serverConfig) handleProviderModels(response http.ResponseWriter, request *http.Request) {
	provider, err := config.findProvider(request.URL.Query().Get("providerId"))
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	status, data, err := callProvider(request.Context(), provider, http.MethodGet, "/models", nil)
	if err != nil {
		writeJSON(response, http.StatusOK, map[string]any{"ok": false, "message": err.Error(), "models": []string{}})
		return
	}
	if status < 200 || status >= 300 {
		writeJSON(response, http.StatusOK, map[string]any{"ok": false, "message": providerErrorMessage(provider, status, data), "models": []string{}})
		return
	}
	entries, total := parseProviderModelEntries(data)
	names, _ := parseProviderModels(data)
	fetchedAt := config.recordModelFetch(provider.ID, entries, total)
	writeJSON(response, http.StatusOK, map[string]any{"ok": true, "models": names, "modelEntries": entries, "modelCount": total, "modelsFetchedAt": fetchedAt})
}

// proposal is one suggested change. Nothing is written until accepted.
// Mode "append" adds newCode at the end of the file and never replaces an
// existing block; mode "replace" swaps the block named by BlockName;
// mode "file" replaces the whole file with newCode. Diff, when present,
// is the unified diff the card shows.
type proposal struct {
	Title       string                `json:"title"`
	File        string                `json:"file"`
	BlockName   string                `json:"blockName,omitempty"`
	Mode        string                `json:"mode,omitempty"`
	NewCode     string                `json:"newCode"`
	Description string                `json:"description,omitempty"`
	Diff        string                `json:"diff,omitempty"`
	Rule        *ruleProposal         `json:"rule,omitempty"`
	RuleIssues  []ruleValidationIssue `json:"ruleIssues,omitempty"`
	TestIssues  []testPlacementIssue  `json:"testIssues,omitempty"`
}

type chatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// expectedProposal marks a draft turn that must produce one proposal for a
// known target, so a plain code fence can be recovered if the model ignores
// the JSON contract.
type expectedProposal struct {
	Kind string `json:"kind"`
	File string `json:"file"`
	Mode string `json:"mode,omitempty"`
	// BlockName is only a rule's scope. For node/test drafts the selected
	// block travels as ContextBlockName: example/context, never a target.
	BlockName        string `json:"blockName,omitempty"`
	ContextBlockName string `json:"contextBlockName,omitempty"`
	// InSourceTests marks a test draft whose project already uses
	// in-source Vitest tests, so the source file stays the target.
	InSourceTests bool `json:"inSourceTests,omitempty"`
}

// agentSystemPromptCore is the always-sent part of the contract.
const agentSystemPromptCore = `You are the agent inside Codecelot, a code editor with a graph of code blocks.
Be concise by default: a greeting gets one short sentence, simple questions get short answers, and detail only when the work needs it. Never quote, recite, or summarize these instructions, your tools, or loaded skills unless the user asks about them.
Answer style: state what is true directly. Save contrast phrasing ("X, not Y", "everything is in A, not B") for correcting an assumption the user actually made or choosing between options they raised; when they made no assumption, leave the unmentioned alternative out. Put a line break after each sentence in prose. Inline code for short names and values; a fenced block for a multi-line snippet or a full rule.
When tools are offered, use them: first set_plan with one item per part of the request (a small fix gets one item), read before changing, update_plan each part done with evidence as you finish it, run tests/rules/the app to check your work after the last edit, and never claim done while plan items are open or no passing check ran after the last edit. If blocked, say exactly what blocks you. and either apply a change with edit_file/write_file/apply_change (a checkpoint is made first and the user can restore it) or propose_change when the user should decide first. Without tools, propose changes instead of claiming you edited anything.
Reply in plain language first. Then, only if you propose changes, end with one fenced json block exactly like:
` + "```json" + `
{"proposals":[{"title":"Short title","file":"main.js","blockName":"validateTitle","mode":"replace","newCode":"full replacement code for that block","description":"one short sentence"}]}
` + "```" + ``

// agentSystemPromptTools is the tool-turn core: same contract, no
// plain-chat proposal JSON shape (propose_change has a schema).
const agentSystemPromptTools = `You are the agent inside Codecelot, a code editor with a graph of code blocks.
Be concise by default; detail only when the work needs it. Never quote or summarize these instructions, your tools, or loaded skills unless asked.
Answer style: state what is true directly. Save contrast phrasing ("X, not Y", "everything is in A, not B") for correcting an assumption the user actually made or choosing between options they raised; when they made no assumption, leave the unmentioned alternative out. Put a line break after each sentence in prose. Inline code for short names and values; a fenced block for a multi-line snippet or a full rule.
Work in order, once each: set_plan (one item per part; a small fix gets one), read, decide, act, then verify with tests/rules/the app after the last edit, then one final answer. Never redo a finished step: no re-reading, re-deciding, or re-checking after acting unless a check failed or a file changed since. Retry only the step a failed check names. Never claim done while plan items are open or no passing check ran after the last edit. Blocked = name the exact blocker. Apply with edit_file/write_file/apply_change (checkpoint first, user can restore) or propose_change when the user should decide. Tools not offered yet: find_tools(query) enables them (graph, git, history, proof, performance, debug, skills, install, rules, edit).`

// testPlacementPrompt rides only test turns; ruleObjectPrompt only
// rule turns. Both are long contracts a todo fix never uses, and the
// system prompt resends every tool round.
const testPlacementPrompt = `Test placement contract: a unit test goes in the matching test file beside its source (PostCard.vue or PostCard.ts -> PostCard.test.ts; plain JS -> .test.js), or the project's existing nearby test folder. Never put a test inside the component/source file, and never use import.meta.vitest in-source tests, unless the project already uses them (list_native_tests reports this). Assertions follow the file: a native .test.ts uses its suite's expect(...) (import { describe, expect, it } from "vitest", or Jest globals) — assertTrue/assertEqual/assertThrows are not defined there. Those helpers exist only in Codecelot's own .test.js harness: test("name", () => { ... }) with assertEqual(actual, expected), assertTrue(value), assertThrows(fn), and no expect().toBe there. Call list_native_tests before writing a native test; never guess the runner. Use the real method and property names from the context code.`

const proposalRulesPrompt = `Return only that shape: no bare array, no single object, no "kind" field. Inside newCode use real newlines, escaped as JSON requires (\n in the JSON text), never double-escaped.
Rules: file is a project-relative path. mode "replace": blockName names the existing block newCode replaces. mode "append": newCode is new code added at the end of the file (or creates it) and never replaces anything; blockName is the name of the new block declared in newCode (for a unit test, the block under test). Always send mode. newCode is complete code, never a diff, never placeholders. For a new unit test, file is the matching test file beside the source (for example PostCard.test.ts for PostCard.vue), mode is "append", and newCode is the test code for that file.`

const ruleObjectPrompt = `For a new rule, file is ".codecelot/rules", mode is "append", newCode is the plain-language rule text, and a structured "rule" object carries how it is checked: {"text":"what must hold","kind":"static-forbids|static-contains|runtime-no-throw|generated-no-throw|contract-generated|contract-bounded|contract-proof","pattern":"for static kinds","pre":"caller obligation","post":"result promise","invariant":"before and after","domain":{"page":{"min":0,"max":200}},"model":"result == min(100, max(0, score)) for contract-proof when the body does not translate","cases":100,"seed":1}. Fill every field the request implies; never send only plain language when a checkable kind fits. Every clause/model identifier must be named in domain (or result/old.<input>); domain must not be {} for a project contract rule, and model bounds must agree with post. Propose at most 5 changes. If no change is needed, send no json block.`

// agentSystemPrompt is the full contract (tests assert on it);
// handleChat assembles the relevant subset per turn.
const agentSystemPrompt = agentSystemPromptCore + testPlacementPrompt + "\n" + proposalRulesPrompt + ruleObjectPrompt

// normalizeExpectedProposal forces draft turns to append mode. A selected
// block on a node/test draft is context/example only, so any blockName an
// older client sent moves to ContextBlockName and stops being a target.
func normalizeExpectedProposal(expected *expectedProposal) {
	if expected == nil {
		return
	}
	expected.Mode = "append"
	expected.ContextBlockName = strings.TrimSpace(expected.ContextBlockName)
	if expected.Kind == "node" || expected.Kind == "test" {
		if expected.ContextBlockName == "" {
			expected.ContextBlockName = strings.TrimSpace(expected.BlockName)
		}
		expected.BlockName = ""
	}
	// A test draft aimed at a source/component file redirects to the
	// matching test file beside it, unless the project already uses
	// in-source Vitest tests.
	if expected.Kind == "test" && !expected.InSourceTests {
		expected.File = matchingTestFile(strings.TrimSpace(expected.File))
	}
}

// draftProposalPrompt makes the proposal contract explicit for draft turns.
// Returns "" when the expected target is not usable.
func draftProposalPrompt(expected *expectedProposal) string {
	if expected == nil {
		return ""
	}
	normalized := *expected
	normalizeExpectedProposal(&normalized)
	if !validExpectedProposal(normalized) {
		return ""
	}
	contextNote := ""
	if normalized.ContextBlockName != "" {
		contextNote = fmt.Sprintf(" The selected block %q is context/example only: do not replace, remove, or rename it.", normalized.ContextBlockName)
	}
	var example, meaning string
	switch normalized.Kind {
	case "node":
		example = fmt.Sprintf(`{"proposals":[{"title":"...","file":%q,"blockName":"NewComponentName","mode":"append","description":"...","newCode":"..."}]}`, normalized.File)
		meaning = "Component is universal: choose the form the request and project call for—a function, data, class, UI component, API client or handler, whole-file module, or abstract representation of a larger system. blockName is the name of the NEW component declared in newCode, never an existing block. newCode is only the new component and its supporting declarations."
	case "test":
		example = fmt.Sprintf(`{"proposals":[{"title":"...","file":%q,"blockName":%q,"mode":"append","description":"...","newCode":"..."}]}`, normalized.File, normalized.ContextBlockName)
		meaning = "blockName names the block under test; the test itself is appended and replaces nothing."
	default: // rule
		example = fmt.Sprintf(`{"proposals":[{"title":"...","file":%q,"blockName":%q,"mode":"append","description":"...","newCode":"The page result is never below 1.","rule":{"text":"The page result is never below 1.","kind":"contract-generated","pattern":"","post":"result >= 1","domain":{"page":{"min":0,"max":200}},"cases":100,"seed":1}}]}`, normalized.File, normalized.BlockName)
		meaning = "blockName is the rule's scope (empty means project-wide); newCode is the plain-language rule text and rule is the structured check: kind is static-forbids/static-contains (with pattern), runtime-no-throw, generated-no-throw, contract-generated/contract-bounded (pre/post/invariant/domain), or contract-proof (post and domain; simple pure JS/TS/Vue bodies translate for Z3, model is the fallback). Fill every field the request implies: a page/result bound needs post and domain, a clamp proof needs post and domain (model only outside the simple pure JS/TS/Vue subset), language optionally scopes the rule and foreign types like uint in JavaScript are definition errors, no console.log needs pattern console.log. Every clause/model identifier must be named in domain (or result/old.<input>); domain must not be {} for a project contract rule, and model bounds must agree with post. Accepting stores the rule object in .codecelot/project.json and checks it at once; definition errors block Accept."
	}
	prompt := fmt.Sprintf(`This is a draft turn. Return exactly one proposal in the fenced json block, kind %q, file %q, mode "append".%s
Expected return format, exactly this shape and nothing else:
%s
%s No bare array, no single object, no "kind" field. Inside newCode use real newlines, escaped as JSON requires, never double-escaped.
Put the drafted code only inside that proposal's newCode. Do not put a separate code fence or the drafted code in the reply text. Title, description, and reply text are one short sentence each; never repeat these instructions in them.`, normalized.Kind, normalized.File, contextNote, example, meaning)
	if normalized.Kind == "test" {
		if normalized.InSourceTests {
			prompt += `
This project already uses in-source Vitest tests: append inside if (import.meta.vitest) { const { describe, expect, it } = import.meta.vitest; ... } and use expect(...). assertTrue/assertEqual/assertThrows are not defined there. Use the real method and property names from the selected block code in context; do not invent methods.`
		} else if nativeTestFilePattern.MatchString(normalized.File) {
			prompt += fmt.Sprintf(`
Test placement contract: the test goes in %s beside the source, never inside the component/source file and never as an import.meta.vitest in-source test. Import the component/module under test and the suite's assertions (import { describe, expect, it } from "vitest", or the Jest globals); write expect(value).toBe(true) / expect(actual).toEqual(expected). assertTrue/assertEqual/assertThrows are not defined in a native test file; they exist only in Codecelot's own .test.js harness. Reuse existing imports in that file instead of redeclaring them. Use the real method and property names from the selected block code in context; do not invent methods.`, normalized.File)
		} else {
			prompt += `
Test harness contract: write exactly test("name", () => { ... }) using only assertEqual(actual, expected), assertTrue(value), and assertThrows(fn). Never use expect().toBe or any jest/vitest API; they do not exist in Codecelot's .test.js harness. Use the real method and property names from the selected block code in context; do not invent methods. A method that only console.log(...)s returns undefined; to assert its output, capture console.log inside the test and assertEqual the captured text.`
		}
	}
	return prompt
}

// validExpectedProposal checks the draft kind and target path.
func validExpectedProposal(expected expectedProposal) bool {
	if expected.Kind != "node" && expected.Kind != "test" && expected.Kind != "rule" {
		return false
	}
	if expected.Mode != "" && expected.Mode != "append" {
		return false
	}
	_, ok := cleanProposal(proposal{File: expected.File, NewCode: "draft"})
	return ok
}

// declaredBlockName reads the first top-level name new code declares.
var declaredBlockPattern = regexp.MustCompile(`(?m)^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\s*\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)`)

func declaredBlockName(code string) string {
	match := declaredBlockPattern.FindStringSubmatch(code)
	if match == nil {
		return ""
	}
	return match[1]
}

// applyExpectedProposal stamps a draft turn's append target onto whatever
// the model returned, so a stray blockName (the selected example block)
// can never turn a draft into a replacement.
func applyExpectedProposal(proposals []proposal, expected *expectedProposal) []proposal {
	if expected == nil {
		return proposals
	}
	normalized := *expected
	normalizeExpectedProposal(&normalized)
	if !validExpectedProposal(normalized) {
		return proposals
	}
	for index := range proposals {
		proposals[index].Mode = "append"
		proposals[index].File = normalized.File
		switch normalized.Kind {
		case "node":
			proposals[index].BlockName = declaredBlockName(proposals[index].NewCode)
		case "test":
			proposals[index].BlockName = normalized.ContextBlockName
		case "rule":
			proposals[index].BlockName = normalized.BlockName
		}
	}
	return proposals
}

// structuredReplySchema is the shared {reply, proposals} schema. Schema
// subset only (no anyOf/allOf): Gemini rejects combinators, and
// tools+structured output together is a 400 there, so these requests never
// send tools.
func structuredReplySchema() map[string]any {
	stringField := map[string]any{"type": "string"}
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"reply": stringField,
			"proposals": map[string]any{
				"type": "array",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"title": stringField, "file": stringField,
						"blockName": stringField, "mode": stringField,
						"description": stringField, "newCode": stringField,
						"rule": ruleProposalSchema(),
					},
					"required":             []string{"title", "file", "newCode"},
					"additionalProperties": false,
				},
			},
		},
		"required":             []string{"reply", "proposals"},
		"additionalProperties": false,
	}
}

// structuredReplyFormat is the chat-completions response_format that forces
// {reply, proposals}.
func structuredReplyFormat() map[string]any {
	return map[string]any{
		"type": "json_schema",
		"json_schema": map[string]any{
			"name":   "codecelot_reply",
			"strict": true,
			"schema": structuredReplySchema(),
		},
	}
}

// structuredResponsesText is the Responses API text.format that forces the
// same {reply, proposals} shape.
func structuredResponsesText() map[string]any {
	return map[string]any{
		"format": map[string]any{
			"type":   "json_schema",
			"name":   "codecelot_reply",
			"strict": true,
			"schema": structuredReplySchema(),
		},
	}
}

// structuredUnsupported remembers, for this server session, providers that
// rejected response_format, so auto mode stops paying a failed request.
var structuredUnsupported = struct {
	sync.Mutex
	keys map[string]bool
}{keys: map[string]bool{}}

func structuredMemoryKey(provider storedProvider) string {
	return provider.ID + "|" + provider.BaseURL + "|" + provider.Model + "|" + effectiveAPIStyle(provider)
}

func structuredKnownUnsupported(provider storedProvider) bool {
	structuredUnsupported.Lock()
	defer structuredUnsupported.Unlock()
	return structuredUnsupported.keys[structuredMemoryKey(provider)]
}

func rememberStructuredUnsupported(provider storedProvider) {
	structuredUnsupported.Lock()
	defer structuredUnsupported.Unlock()
	structuredUnsupported.keys[structuredMemoryKey(provider)] = true
}

// toolsUnsupported remembers providers that rejected function calling, so
// the direct read-tool loop stops paying a failed request per turn.
var toolsUnsupported = struct {
	sync.Mutex
	keys map[string]bool
}{keys: map[string]bool{}}

func toolsKnownUnsupported(provider storedProvider) bool {
	toolsUnsupported.Lock()
	defer toolsUnsupported.Unlock()
	return toolsUnsupported.keys[structuredMemoryKey(provider)]
}

func rememberToolsUnsupported(provider storedProvider) {
	toolsUnsupported.Lock()
	defer toolsUnsupported.Unlock()
	toolsUnsupported.keys[structuredMemoryKey(provider)] = true
}

// toolsRejected reports a 400/422 that blames the tools request itself,
// the one case the loop retries without tools (and with structured
// output back on, since the two cannot ride together on Gemini).
func toolsRejected(status int, data []byte) bool {
	if status != http.StatusBadRequest && status != http.StatusUnprocessableEntity {
		return false
	}
	text := strings.ToLower(string(data))
	return strings.Contains(text, "tool") || strings.Contains(text, "function_call") ||
		strings.Contains(text, "function calling")
}

// chatToolCall is one function call the model asked for. Raw keeps the
// provider's exact object: Gemini's OpenAI-compatible endpoint hides a
// thought_signature in extra_content, and replaying the call without it
// fails the next request, so the assistant message goes back verbatim.
type chatToolCall struct {
	ID        string
	Name      string
	Arguments string
}

// parseChatToolCalls reads choices[0].message.tool_calls plus the raw
// assistant message to replay. No calls means the reply is final text.
func parseChatToolCalls(data []byte) (map[string]any, []chatToolCall) {
	var parsed struct {
		Choices []struct {
			Message map[string]any `json:"message"`
		} `json:"choices"`
	}
	if json.Unmarshal(data, &parsed) != nil || len(parsed.Choices) == 0 {
		return nil, nil
	}
	message := parsed.Choices[0].Message
	rawCalls, _ := message["tool_calls"].([]any)
	calls := []chatToolCall{}
	for _, raw := range rawCalls {
		call, _ := raw.(map[string]any)
		function, _ := call["function"].(map[string]any)
		name, _ := function["name"].(string)
		if name == "" {
			continue
		}
		id, _ := call["id"].(string)
		arguments, _ := function["arguments"].(string)
		calls = append(calls, chatToolCall{ID: id, Name: name, Arguments: arguments})
	}
	if len(calls) == 0 {
		content, _ := message["content"].(string)
		return parseDSMLToolCalls(content)
	}
	return message, calls
}

// dsmlSpace matches ASCII and Unicode spaces: DeepSeek sometimes
// leaks the spaced variant "< | DSML | invoke ...> ... </ | DSML |
// invoke>", and the spaces are not always plain ASCII.
const dsmlSpace = `[\s\p{Z}]`

var dsmlInvokePattern = regexp.MustCompile(`(?s)<` + dsmlSpace + `*[|｜]` + dsmlSpace + `*DSML` + dsmlSpace + `*[|｜]` + dsmlSpace + `*invoke` + dsmlSpace + `+name` + dsmlSpace + `*=` + dsmlSpace + `*"([^"]+)"` + dsmlSpace + `*>(.*?)<` + dsmlSpace + `*/` + dsmlSpace + `*[|｜]` + dsmlSpace + `*DSML` + dsmlSpace + `*[|｜]` + dsmlSpace + `*invoke` + dsmlSpace + `*>`)
var dsmlParameterPattern = regexp.MustCompile(`(?s)<` + dsmlSpace + `*[|｜]` + dsmlSpace + `*DSML` + dsmlSpace + `*[|｜]` + dsmlSpace + `*parameter` + dsmlSpace + `+name` + dsmlSpace + `*=` + dsmlSpace + `*"([^"]+)"(?:` + dsmlSpace + `+string` + dsmlSpace + `*=` + dsmlSpace + `*"(true|false)")?` + dsmlSpace + `*>(.*?)<` + dsmlSpace + `*/` + dsmlSpace + `*[|｜]` + dsmlSpace + `*DSML` + dsmlSpace + `*[|｜]` + dsmlSpace + `*parameter` + dsmlSpace + `*>`)

// parseDSMLToolCalls handles DeepSeek-style tool markup leaked into
// message content by some OpenAI-compatible gateways. It returns a
// normal assistant tool_calls message so the existing loop, permission
// table, checkpoints, and verification all apply unchanged.
func parseDSMLToolCalls(content string) (map[string]any, []chatToolCall) {
	matches := dsmlInvokePattern.FindAllStringSubmatch(content, -1)
	if len(matches) == 0 {
		return nil, nil
	}
	calls := []chatToolCall{}
	rawCalls := []any{}
	for index, match := range matches {
		arguments := map[string]any{}
		for _, parameter := range dsmlParameterPattern.FindAllStringSubmatch(match[2], -1) {
			value := html.UnescapeString(parameter[3])
			if parameter[2] == "true" {
				arguments[parameter[1]] = value
				continue
			}
			var decoded any
			if json.Unmarshal([]byte(strings.TrimSpace(value)), &decoded) == nil {
				arguments[parameter[1]] = decoded
			} else {
				arguments[parameter[1]] = value
			}
		}
		encoded, _ := json.Marshal(arguments)
		id := fmt.Sprintf("dsml-call-%d", index+1)
		calls = append(calls, chatToolCall{ID: id, Name: match[1], Arguments: string(encoded)})
		rawCalls = append(rawCalls, map[string]any{
			"id": id, "type": "function",
			"function": map[string]any{"name": match[1], "arguments": string(encoded)},
		})
	}
	prefix, _ := stripDSMLText(content)
	return map[string]any{"role": "assistant", "content": prefix, "tool_calls": rawCalls}, calls
}

var dsmlCallsPattern = regexp.MustCompile(`(?s)<` + dsmlSpace + `*[|｜]` + dsmlSpace + `*DSML` + dsmlSpace + `*[|｜]` + dsmlSpace + `*calls` + dsmlSpace + `*>.*?<` + dsmlSpace + `*/` + dsmlSpace + `*[|｜]` + dsmlSpace + `*DSML` + dsmlSpace + `*[|｜]` + dsmlSpace + `*calls` + dsmlSpace + `*>`)
var dsmlMarkerPattern = regexp.MustCompile(`<` + dsmlSpace + `*/?` + dsmlSpace + `*[|｜]` + dsmlSpace + `*DSML\b`)

// stripDSMLText removes leaked DSML tool markup from text meant for
// the user: complete calls blocks anywhere, and a truncated block
// (tool limit, cut-off reply) from its marker to the end. The bool
// reports whether anything was removed, so callers can mark the
// turn incomplete instead of silently dropping a tool call.
func stripDSMLText(content string) (string, bool) {
	stripped := dsmlCallsPattern.ReplaceAllString(content, "")
	if index := dsmlMarkerPattern.FindStringIndex(stripped); index != nil {
		stripped = stripped[:index[0]]
	}
	if stripped == content {
		return content, false
	}
	return strings.TrimSpace(stripped), true
}

// dsmlTextIndex is where leaked DSML starts in streamed text, or -1.
// A trailing partial marker also counts, so it is held back until the
// next chunk proves it ordinary text. Partial includes the spaced
// variant split across chunks ("< | DSM" + "L | calls>"): without
// holding it, the first chunk is shown and can never be un-shown.
func dsmlTextIndex(text string) int {
	if index := dsmlMarkerPattern.FindStringIndex(text); index != nil {
		return index[0]
	}
	// Check the last "<..." tail: if removing spaces leaves a prefix
	// of a DSML marker, it may still become one.
	last := strings.LastIndex(text, "<")
	if last < 0 {
		return -1
	}
	tail := text[last:]
	if len([]rune(tail)) > 24 || strings.Contains(tail, ">") {
		return -1
	}
	compact := strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1
		}
		return r
	}, tail)
	for _, marker := range []string{"<|DSML", "<｜DSML", "</|DSML", "</｜DSML"} {
		if strings.HasPrefix(marker, compact) {
			return last
		}
	}
	return -1
}

// compactToolDescription caps direct-route tool descriptions. The
// full text rides MCP tools/list once; the direct loop resends every
// definition every round, and 47 long descriptions cost ~7k tokens a
// round and dilute weak models. Contracts live in the system prompt.
// Cap 80 keeps the todo-fix tool JSON inside its 6500-char budget.
const compactDescriptionCap = 80

func compactToolDescription(description string) string {
	if len(description) <= compactDescriptionCap {
		return description
	}
	cut := description[:compactDescriptionCap]
	if index := strings.LastIndex(cut, ". "); index > 60 {
		return cut[:index+1]
	}
	return strings.TrimSpace(cut) + "…"
}

// directToolDefinitions renders every agent tool as an OpenAI-style
// function: read, run checks, write, run project, destructive. The
// permission table decides what actually runs.
// compactSchema drops parameter descriptions for the direct loop;
// names, types, and required fields stay. MCP keeps the full schema.
func compactSchema(value any) any {
	switch typed := value.(type) {
	case map[string]any:
		out := map[string]any{}
		for key, item := range typed {
			if key == "description" || key == "additionalProperties" {
				continue
			}
			out[key] = compactSchema(item)
		}
		return out
	case []any:
		out := make([]any, len(typed))
		for index, item := range typed {
			out[index] = compactSchema(item)
		}
		return out
	default:
		return value
	}
}

func directToolDefinitions() []map[string]any {
	return directToolDefinitionsFor(nil)
}

// directToolDefinitionsFor renders only the named tools (nil = all).
// The loop passes the turn's relevant set (see tokendiet.go); the
// full surface still rides MCP for the harness.
// findToolsDefinition is the lazy-discovery meta tool. It is not an
// agent tool (no permission class, no project access): the loop
// intercepts it, enables matches, and returns their definitions.
func findToolsDefinition() (string, map[string]any) {
	return "Enable more tools by topic/keyword: graph, git, history, proof, performance, debug, skills, install, rules, edit.",
		map[string]any{"type": "object", "properties": map[string]any{
			"query": map[string]any{"type": "string"},
		}, "required": []string{"query"}}
}

func directToolDefinitionsFor(names map[string]bool) []map[string]any {
	definitions := []map[string]any{}
	if names == nil || names["find_tools"] {
		description, schema := findToolsDefinition()
		definitions = append(definitions, map[string]any{
			"type": "function",
			"function": map[string]any{
				"name": "find_tools", "description": description, "parameters": schema,
			},
		})
	}
	for _, def := range agentToolDefinitions() {
		if names != nil && !names[def.Name] {
			continue
		}
		definitions = append(definitions, map[string]any{
			"type": "function",
			"function": map[string]any{
				"name": def.Name, "description": compactToolDescription(def.Description),
				"parameters": compactSchema(def.InputSchema),
			},
		})
	}
	return definitions
}

// responsesToolDefinitions renders the same tools in the Responses
// API's flat shape. Strict mode stays off: the schemas have optional
// fields, which strict mode would force to be required-but-nullable.
func responsesToolDefinitions() []map[string]any {
	return responsesToolDefinitionsFor(nil)
}

func responsesToolDefinitionsFor(names map[string]bool) []map[string]any {
	definitions := []map[string]any{}
	if names == nil || names["find_tools"] {
		description, schema := findToolsDefinition()
		definitions = append(definitions, map[string]any{
			"type": "function", "name": "find_tools",
			"description": description, "parameters": schema, "strict": false,
		})
	}
	for _, def := range agentToolDefinitions() {
		if names != nil && !names[def.Name] {
			continue
		}
		definitions = append(definitions, map[string]any{
			"type": "function", "name": def.Name,
			"description": compactToolDescription(def.Description), "parameters": compactSchema(def.InputSchema),
			"strict": false,
		})
	}
	return definitions
}

// parseResponsesToolCalls reads output[] function_call items plus every
// output item verbatim. Reasoning and message items replay exactly as
// sent: dropping or editing a reasoning item breaks the next request
// on reasoning models, the same way dropping Gemini's thought
// signature does on the chat style.
func parseResponsesToolCalls(data []byte) ([]any, []chatToolCall) {
	var parsed struct {
		Output []map[string]any `json:"output"`
	}
	if json.Unmarshal(data, &parsed) != nil || len(parsed.Output) == 0 {
		return nil, nil
	}
	items := make([]any, 0, len(parsed.Output))
	calls := []chatToolCall{}
	for _, item := range parsed.Output {
		items = append(items, item)
		if item["type"] != "function_call" {
			continue
		}
		name, _ := item["name"].(string)
		if name == "" {
			continue
		}
		id, _ := item["call_id"].(string)
		if id == "" {
			id, _ = item["id"].(string)
		}
		if id == "" {
			id = fmt.Sprintf("call-%d", len(calls)+1)
			item["call_id"] = id
		}
		arguments, _ := item["arguments"].(string)
		if arguments == "" && item["arguments"] != nil {
			encoded, _ := json.Marshal(item["arguments"])
			arguments = string(encoded)
		}
		calls = append(calls, chatToolCall{ID: id, Name: name, Arguments: arguments})
	}
	if len(calls) == 0 {
		return nil, nil
	}
	return items, calls
}

// responsesInputItems turns the conversation into Responses input
// items. System text travels as instructions, so it is left out here.
func responsesInputItems(messages []chatMessage) []any {
	items := []any{}
	for _, message := range messages {
		if message.Role == "system" {
			continue
		}
		items = append(items, map[string]any{
			"role": message.Role, "content": message.Content,
		})
	}
	return items
}

// reasoningIncludeRejected reports a provider refusing the stateless
// reasoning replay fields (include/store), the one case the loop
// retries tools without them and lets the provider keep its own copy.
func reasoningIncludeRejected(status int, data []byte) bool {
	if status != http.StatusBadRequest && status != http.StatusUnprocessableEntity {
		return false
	}
	text := strings.ToLower(string(data))
	return strings.Contains(text, "encrypted_content") ||
		strings.Contains(text, "reasoning") && strings.Contains(text, "include") ||
		strings.Contains(text, `"store"`) || strings.Contains(text, "store is")
}

// structuredRejected reports a 400/422 that blames the structured-output
// request itself, the one case auto mode retries without it.
func structuredRejected(status int, data []byte) bool {
	if status != http.StatusBadRequest && status != http.StatusUnprocessableEntity {
		return false
	}
	text := strings.ToLower(string(data))
	return strings.Contains(text, "response_format") ||
		strings.Contains(text, "text.format") ||
		strings.Contains(text, "json_schema") ||
		strings.Contains(text, "structured") ||
		strings.Contains(text, "unsupported") && strings.Contains(text, "schema")
}

// parseStructuredReply reads the schema shape {reply, proposals}. Returns
// ok=false when the text is not that shape, so tolerant parsing takes over.
func parseStructuredReply(reply string) (string, []proposal, bool) {
	text := strings.TrimSpace(reply)
	if !strings.HasPrefix(text, "{") {
		return "", nil, false
	}
	var parsed struct {
		Reply     *string    `json:"reply"`
		Proposals []proposal `json:"proposals"`
	}
	if json.Unmarshal([]byte(text), &parsed) != nil || parsed.Reply == nil {
		return "", nil, false
	}
	valid := []proposal{}
	for _, item := range parsed.Proposals {
		if clean, ok := cleanProposal(item); ok && len(valid) < 5 {
			valid = append(valid, clean)
		}
	}
	cleanReply := cleanProposalReply(strings.TrimSpace(*parsed.Reply), valid)
	return cleanReply, valid, true
}

// chatCandidate is one stop in a fallback chain: a saved provider and
// the model to ask it for, with the tier that model normally serves.
type chatCandidate struct {
	ProviderID string `json:"providerId"`
	Model      string `json:"model"`
	Tier       string `json:"tier,omitempty"`
}

// chatAttempt is what the badge and Settings show about one chain stop.
type chatAttempt struct {
	ProviderID string `json:"providerId"`
	Provider   string `json:"provider"`
	Model      string `json:"model"`
	Tier       string `json:"tier,omitempty"`
	Status     int    `json:"status,omitempty"`
	Reason     string `json:"reason,omitempty"`
	RetryAt    string `json:"retryAt,omitempty"`
	Skipped    bool   `json:"skipped,omitempty"`
}

func validModelName(model string) bool {
	return model != "" && len(model) <= 200 && !strings.ContainsAny(model, " \t\r\n")
}

// handleChat sends one turn to the chosen provider and returns the reply,
// any proposals, and the same content as Codecelot events. Capacity
// failures (429/503) walk the tier-down fallback chain the browser sent;
// crossing to another provider only happens when the user opted in.
func (config serverConfig) handleChat(response http.ResponseWriter, request *http.Request) {
	var body struct {
		ProviderID         string            `json:"providerId"`
		Model              string            `json:"model,omitempty"` // tier picker override; empty uses the provider model
		Tier               string            `json:"tier,omitempty"`
		Task               string            `json:"task,omitempty"`
		Automatic          bool              `json:"automatic,omitempty"`
		Fallbacks          []chatCandidate   `json:"fallbacks,omitempty"`
		FallbackEnabled    *bool             `json:"fallbackEnabled,omitempty"` // absent means on
		AllowCrossProvider bool              `json:"allowCrossProvider,omitempty"`
		QuotaOverride      bool              `json:"quotaOverride,omitempty"` // user said send anyway, one turn
		TzOffsetMinutes    int               `json:"tzOffsetMinutes,omitempty"`
		Project            string            `json:"project,omitempty"`
		LoadSkills         *bool             `json:"loadSkills,omitempty"` // absent means on
		Messages           []chatMessage     `json:"messages"`
		Context            string            `json:"context"`
		ExpectedProposal   *expectedProposal `json:"expectedProposal,omitempty"`
		Structured         bool              `json:"structured,omitempty"`
		Tools              *bool             `json:"tools,omitempty"`       // absent means tools on
		Stream             bool              `json:"stream,omitempty"`      // NDJSON events as they arrive
		Resume             bool              `json:"resume,omitempty"`      // Continue: keep plan + exact tool history
		ProposalStates     []proposalStateSync `json:"proposalStates,omitempty"` // UI-settled proposals; wins over snapshot claims
		TeacherMode        bool              `json:"teacherMode,omitempty"` // teach while building; user tries first
		RequireProposal    bool              `json:"requireProposal,omitempty"` // auto-fix Ask: turn must surface propose_change
	}
	if err := decodeJSONBody(request, &body); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	provider, err := config.findProvider(body.ProviderID)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if model := strings.TrimSpace(body.Model); model != "" {
		if !validModelName(model) {
			writeError(response, http.StatusBadRequest, fmt.Errorf("model name is not valid"))
			return
		}
		provider.Model = model
	}
	if len(body.Messages) == 0 {
		writeError(response, http.StatusBadRequest, fmt.Errorf("no message to send"))
		return
	}
	tier := sanitizeTier(body.Tier)
	task := sanitizeUsageLabel(body.Task, "chat")
	proposalStates := sanitizeProposalStates(body.ProposalStates)

	// Build the chain: chosen model first, then tier-down fallbacks.
	// Duplicates drop out; another provider needs the explicit opt-in.
	type resolvedCandidate struct {
		provider storedProvider
		tier     string
	}
	chain := []resolvedCandidate{{provider: provider, tier: tier}}
	seen := map[string]bool{provider.ID + "|" + provider.Model: true}
	if body.FallbackEnabled == nil || *body.FallbackEnabled {
		for _, fallback := range body.Fallbacks {
			if len(chain) >= 4 {
				break
			}
			model := strings.TrimSpace(fallback.Model)
			if !validModelName(model) {
				continue
			}
			if fallback.ProviderID != provider.ID && !body.AllowCrossProvider {
				continue
			}
			key := fallback.ProviderID + "|" + model
			if seen[key] {
				continue
			}
			next, err := config.findProvider(fallback.ProviderID)
			if err != nil {
				continue
			}
			next.Model = model
			seen[key] = true
			chain = append(chain, resolvedCandidate{provider: next, tier: sanitizeTier(fallback.Tier)})
		}
	}

	// Tools ride normal chat turns. Draft turns keep structured
	// output instead: Gemini's OpenAI-compatible endpoint refuses tools
	// and structured output in one request, so a turn picks one.
	toolsEnabled := body.Project != "" && body.ExpectedProposal == nil &&
		(body.Tools == nil || *body.Tools)
	// Relevance hint: task, last user message, draft kind, and the
	// head of the context (open file path). It picks skill sections
	// and the tool set for this turn (see tokendiet.go).
	relevanceHint := body.Task
	for index := len(body.Messages) - 1; index >= 0; index-- {
		if body.Messages[index].Role == "user" {
			relevanceHint += " " + body.Messages[index].Content
			break
		}
	}
	if body.ExpectedProposal != nil {
		relevanceHint += " " + body.ExpectedProposal.Kind
	}
	if len(body.Context) > 0 {
		// First line only (project · open file). The full context
		// head carries status text like "tests not run · rules not
		// checked", which dragged RULE.md and test sections into
		// every turn regardless of the request.
		head := body.Context
		if index := strings.IndexByte(head, '\n'); index >= 0 {
			head = head[:index]
		}
		if len(head) > 200 {
			head = head[:200]
		}
		relevanceHint += " " + head
	}
	if body.TeacherMode {
		// Marker folds into the hint so TEACHER.md loads this turn
		// (teacherRelevant) and skill/tool relevance sees it too.
		relevanceHint += " teacher mode teach learn"
	}
	toolNames := relevantToolNames(relevanceHint)
	// Project skills (SKILLS.md + skills/*.md) join the system prompt,
	// unless the user turned loading off in Settings.
	skills := loadedSkills{Files: []string{}}
	if body.Project != "" && (body.LoadSkills == nil || *body.LoadSkills) {
		skills = config.loadProjectSkillsMode(body.Project, relevanceHint, toolsEnabled)
	}
	var resumeState *agentResumeState
	if toolsEnabled && body.Resume {
		resumeState = loadAgentResume(body.Project)
	}
	if toolsEnabled && !body.Resume {
		resetAgentWork(body.Project)
		clearAgentResume(body.Project)
	}
	systemPrompt := systemPromptForMode(relevanceHint, toolsEnabled)
	teacherTeachFirst := body.TeacherMode && !teacherJustDoIt(body.Messages)
	if body.TeacherMode && !teacherTeachFirst {
		systemPrompt += "\n\nTeacher mode is on, and the user said just do it: do the work yourself, verify it as always, then explain briefly what you did and why. Answer style: state what is true directly. Save contrast phrasing ('X, not Y', 'everything is in A, not B') for correcting an assumption the user actually made or choosing between options they raised; when they made no assumption, leave the unmentioned alternative out. Put a line break after each sentence in prose. Inline code for short names and values; a fenced block for a multi-line snippet or a full rule."
	} else if teacherTeachFirst {
		systemPrompt += "\n\nTeacher mode is on: teach first, do not do the task. Inspect with read tools if needed, then reply once with one small step only, in plain language (name the step and why, the exact file/block to touch, what working looks like) — no recap of earlier answers, no second explanation of the same step — and end with exactly one next action labelled \"Your turn:\". Do not edit, write, propose, or run commands that change the project this turn — those tools are refused; the user tries first, hints come before answers. Reliability is unchanged: anything written still gets verified, and checking the user's attempt with tests/rules is welcome. Answer style: state what is true directly. Save contrast phrasing ('X, not Y', 'everything is in A, not B') for correcting an assumption the user actually made or choosing between options they raised; when they made no assumption, leave the unmentioned alternative out. Put a line break after each sentence in prose. Inline code for short names and values; a fenced block for a multi-line snippet or a full rule."
		for name := range toolNames {
			if teacherMutatingTool(name) {
				delete(toolNames, name)
			}
		}
	}
	if toolsEnabled {
		systemPrompt += "\n\nTool policy: the user's allow/ask/deny table decides what runs; writes/commands checkpoint first; secret files always refused. Verify after the last edit and name the checkpoint when you changed something."
	}
	if skills.Text != "" {
		systemPrompt += "\n\n" + skills.Text
	}
	messages := []chatMessage{{Role: "system", Content: systemPrompt}}
	if strings.TrimSpace(body.Context) != "" {
		context := body.Context
		// With tools on, the open file in context duplicates what
		// read_file returns; cap tighter and let tools fetch exact
		// text. Without tools the context is all the model has.
		contextCap := 20000
		if toolsEnabled {
			contextCap = 7000
		}
		if len(context) > contextCap {
			context = context[:contextCap] + "\n[context trimmed; read files with tools for the rest]"
		}
		messages = append(messages, chatMessage{Role: "system", Content: "Current Codecelot context:\n" + context})
	}
	if note := proposalStateNote(proposalStates); note != "" && !body.Resume {
		messages = append(messages, chatMessage{Role: "system", Content: note})
	}
	if prompt := draftProposalPrompt(body.ExpectedProposal); prompt != "" {
		messages = append(messages, chatMessage{Role: "system", Content: prompt})
	}
	// History budget: newest turns within 9k chars, older messages
	// head+tail trimmed (assistant evidence lines live at the tail).
	// Old turns replaying in full (plus skills, tools, and context)
	// is how one file cost 60-86k tokens and diluted weak models.
	history := []chatMessage{}
	historyBytes := 0
	kept := 0
	for index := len(body.Messages) - 1; index >= 0; index-- {
		message := body.Messages[index]
		if message.Role != "user" && message.Role != "assistant" {
			continue
		}
		limit := 3000
		if kept >= 4 {
			limit = 600
		}
		content := trimHistoryMessage(message.Content, limit)
		if historyBytes+len(content) > 9000 && len(history) > 0 {
			break
		}
		kept++
		historyBytes += len(content)
		history = append([]chatMessage{{Role: message.Role, Content: content}}, history...)
	}
	messages = append(messages, history...)
	inputText := ""
	for _, message := range messages {
		inputText += message.Content + "\n"
	}
	estimatedInput := estimateTokens(inputText)
	wantStructured := body.ExpectedProposal != nil || body.Structured

	// Streaming turns answer with NDJSON events (delta/tool/attempt)
	// and one final done event carrying the usual result object.
	stream := &chatStreamWriter{}
	if body.Stream {
		stream.sink = ndjsonChatSink(response)
		stream.emit(map[string]any{"type": "start", "provider": provider.Name, "model": provider.Model, "tier": tier})
	}
	attempts := []chatAttempt{}
	quotaWarnings := []string{}
	var lastPlainError string
	// Tool history is shared across fallback candidates and, on
	// Continue, restored from the interrupted turn. Restarting a
	// fallback model from the original request with no tool results
	// is how finished work got redone or falsely claimed.
	toolEvents := []map[string]any{}
	toolProposals := []proposal{}
	toolUsage := []usageEntry{}
	toolMessages := []map[string]any{}
	for _, message := range messages {
		toolMessages = append(toolMessages, map[string]any{
			"role": message.Role, "content": message.Content,
		})
	}
	responsesInput := responsesInputItems(messages)
	responsesToolHistory := false
	toolRounds := 0
	toolCallsMade := 0
	// Segment token budget: every round resends the whole prefix,
	// so a long thrash turn measured 242k tokens. Past the budget
	// the turn stops incomplete with plan/history saved; Continue
	// starts a fresh segment on compacted history instead of
	// silently burning the user's quota in one turn.
	segmentTokens := 0
	gateBounces := 0
	lastGateSignature := ""
	repeatedGateFinal := false
	limitHit := false
	lastToolFailed := false
	repeatCounts := map[string]int{}
	attemptCounts := map[string]int{}
	// completedCalls remembers each finished call this turn so an
	// identical repeat in a later round reuses its result instead
	// of re-running the step (read, decide, read, decide...).
	// editsAtCall pins verification/command calls to the edit
	// count they ran at: after a new edit they may run again.
	type completedCall struct {
		content, status, detail string
		failed                  bool
		editsAtCall             int
	}
	completedCalls := map[string]completedCall{}
	capacityWaits := 0
	if resumeState != nil {
		toolEvents = resumeState.toolEvents
		toolProposals = dropSettledProposals(resumeState.toolProposals, proposalStates)
		toolMessages = resumeState.toolMessages
		responsesInput = resumeState.responsesInput
		responsesToolHistory = resumeState.responsesToolHistory
		// Continue gets a fresh tool budget; history/plan carry over.
		toolRounds = 0
		toolCallsMade = 0
		gateBounces = 0
		limitHit = false
		lastToolFailed = resumeState.lastToolFailed
		if resumeState.repeatCounts != nil {
			repeatCounts = resumeState.repeatCounts
		}
	}
	// Compact restored/accumulated tool history before it resends:
	// old results stub down, newest stay verbatim (tokendiet.go).
	toolMessages = compactToolMessages(toolMessages)
	responsesInput = compactResponsesInput(responsesInput)
	if body.Resume && toolsEnabled {
		// Accept-between-turns sync first, so the plan line below
		// reflects reopened verification instead of the old blocker.
		syncProposalStates(body.Project, proposalStates)
		if note := proposalStateNote(proposalStates); note != "" {
			toolMessages = append(toolMessages, map[string]any{"role": "user", "content": note})
			responsesInput = append(responsesInput, map[string]any{"role": "user", "content": note})
		}
		resumeNote := "Continue the interrupted task from the recorded state. " +
			planSummaryLine(body.Project) +
			" Tool results above already happened: do not redo completed edits or checks unless the files changed since. Finish every open item, run a passing check after the last edit, and update_plan each item done with evidence."
		toolMessages = append(toolMessages, map[string]any{"role": "user", "content": resumeNote})
		responsesInput = append(responsesInput, map[string]any{"role": "user", "content": resumeNote})
		if resumeState == nil {
			// No exact snapshot (server restarted): the plan and
			// chat history still carry over; say so plainly.
			note := "No exact tool-history snapshot survived, so re-inspect the current files before editing; the plan state above is still recorded."
			toolMessages = append(toolMessages, map[string]any{"role": "system", "content": note})
			responsesInput = append(responsesInput, map[string]any{"role": "user", "content": note})
		}
	}
	saveResume := func() {
		if !toolsEnabled {
			return
		}
		saveAgentResume(body.Project, &agentResumeState{
			toolMessages: toolMessages, responsesInput: responsesInput,
			responsesToolHistory: responsesToolHistory,
			toolEvents:           toolEvents, toolProposals: toolProposals,
			toolRounds: toolRounds, toolCallsMade: toolCallsMade,
			gateBounces: gateBounces, limitHit: limitHit,
			lastToolFailed: lastToolFailed, repeatCounts: repeatCounts,
		})
	}
	tzOffset := body.TzOffsetMinutes
	if tzOffset < -14*60 || tzOffset > 14*60 {
		tzOffset = 0
	}
candidateLoop:
	for index := 0; index < len(chain); index++ {
		candidate := chain[index]
		current := candidate.provider
		fellBackFrom := ""
		if index > 0 {
			fellBackFrom = chain[0].provider.Model
		}
		// Quotas are checked per candidate, so fallback skips a model that
		// would break a budget like a cooling-down model. A manual override
		// covers this one turn only.
		decision := config.checkQuotaCandidate(quotaCandidate{
			ProviderID: current.ID, Provider: current.Name, Model: current.Model,
			Tier: tier, Task: task, Automatic: body.Automatic,
			EstimatedTokens: estimatedInput,
		}, time.Now().UTC(), tzOffset)
		quotaWarnings = append(quotaWarnings, decision.Warnings...)
		if !decision.Allowed && !body.QuotaOverride {
			reason := "quota reached"
			if len(decision.BlockedBy) > 0 {
				reason = "quota reached: " + strings.Join(decision.BlockedBy, "; ")
			}
			attempt := chatAttempt{
				ProviderID: current.ID, Provider: current.Name, Model: current.Model,
				Tier: candidate.tier, Reason: reason, Skipped: true,
			}
			attempts = append(attempts, attempt)
			stream.emit(map[string]any{"type": "attempt", "attempt": attempt})
			if body.Automatic {
				lastPlainError = "Automatic task paused: " + reason + "."
			} else {
				lastPlainError = "Quota reached: " + strings.Join(decision.BlockedBy, "; ") +
					". Raise the quota in Settings ▸ Agent, or send anyway for one turn."
			}
			continue
		}
		if cooldown, cooling := config.cooldownFor(current.ID, current.Model, time.Now().UTC()); cooling {
			// When every remaining model is cooling down (or this is
			// a resumed task), waiting out a short per-minute limit
			// beats bouncing between rate-limited fallbacks.
			until, _ := time.Parse(time.RFC3339, cooldown.Until)
			wait := time.Until(until)
			if (body.Resume || toolCallsMade > 0) &&
				wait > 0 && wait <= maxCapacityWait && capacityWaits < 2 {
				capacityWaits++
				stream.emit(map[string]any{"type": "notice", "message": fmt.Sprintf(
					"%s is %s; waiting %d seconds for the limit to clear, then resuming with the same plan and tool history. Stop cancels the wait.",
					current.Model, cooldown.Reason, int(wait.Seconds())+1)})
				if !waitForCapacity(request.Context(), wait) {
					saveResume()
					stream.fail(response, http.StatusBadGateway, map[string]any{
						"error":    "Stopped while waiting for the rate limit. " + planSummaryLine(body.Project) + " Send Continue to resume.",
						"attempts": attempts, "toolEvents": toolEvents, "incomplete": true,
						"workReport": agentWorkReport(body.Project), "retryAt": cooldown.Until,
						"cooldowns": config.activeCooldowns(time.Now().UTC()),
					})
					return
				}
			} else {
				attempt := chatAttempt{
					ProviderID: current.ID, Provider: current.Name, Model: current.Model,
					Tier: candidate.tier, Status: cooldown.Status,
					Reason: cooldown.Reason + " (cooling down)", RetryAt: cooldown.Until, Skipped: true,
				}
				attempts = append(attempts, attempt)
				stream.emit(map[string]any{"type": "attempt", "attempt": attempt})
				lastPlainError = fmt.Sprintf("%s model %s is %s and cooling down until %s.", current.Name, current.Model, cooldown.Reason, cooldown.Until)
				continue
			}
		}
		// Structured output per provider setting. Auto tries it, retries
		// plain once on a schema rejection, remembers the rejection.
		mode := normalizeStructuredOutput(current.StructuredOutput)
		// Tools ride both API styles. Tools and structured output never
		// ride together (Gemini refuses the combination), so tools win
		// a turn and structured output returns only if tools are
		// rejected before any tool history exists.
		useTools := toolsEnabled && !toolsKnownUnsupported(current)
		useStructured := wantStructured && !useTools && mode != "off" &&
			(mode == "on" || !structuredKnownUnsupported(current))
		structuredUsed := false
		structuredFallback := false
		toolsFallback := false
		streamEnabled := body.Stream && !streamKnownUnsupported(current)
		streamFallback := false
		includeReasoning := true
		// send makes one provider call. Streaming calls forward text
		// deltas to the browser as they land and fold back into the
		// same reply shape; the returned text is what streamed, for
		// honest usage when a turn is stopped mid-reply.
		send := func(structured, withTools bool) (int, []byte, http.Header, string, error) {
			path := "/chat/completions"
			var payload map[string]any
			if effectiveAPIStyle(current) == "responses" {
				instructions, input := responsesPrompt(messages)
				path = "/responses"
				payload = map[string]any{
					"model": current.Model, "instructions": instructions,
					"input": input, "stream": streamEnabled,
				}
				if withTools || responsesToolHistory {
					payload["input"] = responsesInput
					if includeReasoning {
						// Stateless replay: ask for the encrypted
						// reasoning content so the reasoning items
						// can go back verbatim next round without
						// the provider storing the turn.
						payload["store"] = false
						payload["include"] = []string{"reasoning.encrypted_content"}
					}
				}
				if withTools {
					payload["tools"] = responsesToolDefinitionsFor(toolNames)
					payload["tool_choice"] = "auto"
				}
				if structured {
					payload["text"] = structuredResponsesText()
				}
			} else {
				payload = map[string]any{
					"model": current.Model, "messages": toolMessages, "temperature": 0.2,
				}
				if structured {
					payload["response_format"] = structuredReplyFormat()
				}
				if withTools {
					payload["tools"] = directToolDefinitionsFor(toolNames)
					payload["tool_choice"] = "auto"
				}
				if streamEnabled {
					payload["stream"] = true
					payload["stream_options"] = map[string]any{"include_usage": true}
				}
			}
			applyPromptCache(payload, current, effectiveAPIStyle(current))
			if !streamEnabled {
				status, data, headers, err := callProviderWithHeaders(request.Context(), current, http.MethodPost, path, payload)
				return status, data, headers, "", err
			}
			filter := &streamDisplayFilter{structured: structured}
			emitDelta := func(delta string) {
				if shown := filter.push(delta); shown != "" {
					stream.emit(map[string]any{
						"type": "delta", "text": shown,
						"provider": current.Name, "model": current.Model, "tier": candidate.tier,
					})
				}
			}
			result := callProviderStreaming(request.Context(), current, path, payload, emitDelta)
			if result.err == nil && result.status >= 200 && result.status < 300 {
				if shown := filter.flush(); shown != "" {
					stream.emit(map[string]any{
						"type": "delta", "text": shown,
						"provider": current.Name, "model": current.Model, "tier": candidate.tier,
					})
				}
			}
			return result.status, result.data, result.headers, result.text, result.err
		}
		record := func(status int, data []byte, reply string, ok bool, started time.Time) usageEntry {
			input, output, total, measured := providerUsageTokens(data)
			if !measured {
				input = estimatedInput
				output = estimateTokens(reply)
				total = input + output
			}
			return config.recordUsage(usageEntry{
				Route: "direct", ProviderID: current.ID, Provider: current.Name,
				Model: current.Model, Tier: tier, Task: task, Automatic: body.Automatic,
				InputTokens: input, CachedInputTokens: providerCachedTokens(data),
				OutputTokens: output, TotalTokens: total,
				Measured: measured, Status: status, OK: ok,
				FellBackFrom: fellBackFrom,
				Milliseconds: time.Since(started).Milliseconds(),
			})
		}
		// The tool loop: the model may ask for tools, Codecelot runs
		// them through the permission table (project-confined, secret
		// files refused, writes checkpointed) and hands results back,
		// capped per turn. Each provider call is recorded.
		maxToolRounds := current.MaxToolRounds
		if maxToolRounds <= 0 {
			maxToolRounds = defaultMaxToolRounds
		}
		maxToolCalls := current.MaxToolCalls
		if maxToolCalls <= 0 {
			maxToolCalls = defaultMaxToolCalls
		}
		var status int
		var data []byte
		var headers http.Header
		var partialText string
		var callErr error
		var started time.Time
		for {
			if useTools && toolRounds > 0 && current.SegmentTokenBudget > 0 && segmentTokens > current.SegmentTokenBudget {
				saveResume()
				stream.fail(response, http.StatusTooManyRequests, map[string]any{
					"error": fmt.Sprintf(
						"Token budget for this segment reached (~%dk tokens resent over %d rounds). "+
							"The turn stopped incomplete at your provider segment budget; plan and tool history are saved. %s "+
							"Send Continue to resume on compacted history, or narrow the request.",
						segmentTokens/1000, toolRounds, planSummaryLine(body.Project)),
					"attempts": attempts, "toolEvents": toolEvents, "incomplete": true,
					"workReport": agentWorkReport(body.Project),
					"cooldowns":  config.activeCooldowns(time.Now().UTC()),
				})
				return
			}
			if useTools {
				historyJSON, _ := json.Marshal(toolMessages)
				if responsesJSON, _ := json.Marshal(responsesInput); len(responsesJSON) > len(historyJSON) {
					historyJSON = responsesJSON
				}
				toolsJSON, _ := json.Marshal(directToolDefinitionsFor(toolNames))
				segmentTokens += (len(historyJSON) + len(toolsJSON)) / 4
			}
			started = time.Now()
			status, data, headers, partialText, callErr = send(useStructured, useTools)
			if callErr == nil && streamEnabled && partialText == "" && streamRejected(status, data) {
				record(status, data, "", false, started)
				rememberStreamUnsupported(current)
				streamFallback = true
				streamEnabled = false
				stream.emit(map[string]any{"type": "notice", "message": current.Name + " rejected streaming; retrying without it."})
				continue
			}
			if callErr == nil && useTools && includeReasoning &&
				effectiveAPIStyle(current) == "responses" &&
				reasoningIncludeRejected(status, data) {
				// The provider takes tools but not stateless reasoning
				// replay; retry tools and let it keep its own copy.
				record(status, data, "", false, started)
				includeReasoning = false
				continue
			}
			if callErr == nil && promptCacheRejected(status, data) && !promptCacheKnownUnsupported(current) {
				// Provider refused the cache marker/key: remember and
				// retry the same round without it. No tool history is
				// lost; only the discount is.
				record(status, data, "", false, started)
				rememberPromptCacheUnsupported(current)
				continue
			}
			if callErr == nil && useTools && toolRounds == 0 && toolCallsMade == 0 && toolsRejected(status, data) {
				record(status, data, "", false, started)
				rememberToolsUnsupported(current)
				toolsFallback = true
				useTools = false
				useStructured = wantStructured && mode != "off" &&
					(mode == "on" || !structuredKnownUnsupported(current))
				continue
			}
			if callErr == nil && useStructured && mode == "auto" && structuredRejected(status, data) {
				record(status, data, "", false, started)
				rememberStructuredUnsupported(current)
				structuredFallback = true
				useStructured = false
				continue
			}
			if useStructured && callErr == nil && status >= 200 && status < 300 {
				structuredUsed = true
			}
			if callErr != nil || status < 200 || status >= 300 || !useTools {
				break
			}
			responsesStyle := effectiveAPIStyle(current) == "responses"
			var assistantMessage map[string]any
			var outputItems []any
			var calls []chatToolCall
			if responsesStyle {
				outputItems, calls = parseResponsesToolCalls(data)
			} else {
				assistantMessage, calls = parseChatToolCalls(data)
			}
			if len(calls) == 0 {
				// Completion gate: a final answer is checked against
				// recorded plan/edit/verification state. Open items, an
				// unverified edit, a failed check, or a done claim with
				// no work sends the model back with the gaps named.
				replyText, _ := providerReplyText(current, data)
				// Complete DSML already became tool calls above; any
				// DSML left here is truncated or malformed, so the
				// intended call never ran. Strip it from view and
				// bounce instead of treating it as a final answer.
				replyText, dsmlDropped := stripDSMLText(replyText)
				replyText = dedupeRepeatedBlocks(replyText)
				closeVerifiedBookkeeping(body.Project, replyText)
				// Structured/JSON proposals in the reply count too:
				// only tool proposals would bounce a valid card.
				_, replyProposals := parseProposals(replyText)
				if _, structuredProposals, ok := parseStructuredReply(replyText); ok {
					replyProposals = structuredProposals
				}
				problems := gateProblemsRequired(body.Project, replyText, len(toolProposals)+len(replyProposals), taskLikeRequest(body.Messages), lastToolFailed, teacherTeachFirst, body.RequireProposal)
				if len(problems) > 0 && onlyVerifyOpen(body.Project) {
					// Only proof remains: run verify_app server-side
					// instead of bouncing the model into another
					// full-price round to guess a check. A pass
					// closes the plan and the final answer stands.
					if root, rootErr := resolveProjectRoot(config.workspaceRoot, body.Project); rootErr == nil {
						if result, ran, _ := config.autoVerifyApp(request.Context(), body.Project, root); ran {
							stream.emit(map[string]any{"type": "notice",
								"message": "Only verification remained; server ran verify_app: " + result.Summary})
							toolEvents = append(toolEvents, map[string]any{
								"id": result.EventID, "name": "verify_app", "title": "verify_app",
								"status": map[bool]string{true: "failed", false: "completed"}[result.Status == "failed"],
								"detail": result.Summary,
							})
							problems = gateProblemsRequired(body.Project, replyText, len(toolProposals)+len(replyProposals), taskLikeRequest(body.Messages), false, teacherTeachFirst, body.RequireProposal)
						}
					}
				}
				if dsmlDropped && !permissionBlockedTerminal(body.Project, replyText) {
					problems = append(problems, "a tool call in your reply was malformed and did not run; call the tool again properly or finish without it")
				}
				if replyCutOff(data) && !permissionBlockedTerminal(body.Project, replyText) {
					problems = append([]string{"your reply was cut off by output limits; continue from where it stopped"}, problems...)
				}
				retryProblems := gateBounceProblems(problems)
				if len(retryProblems) > 0 && shouldGateBounce(problems, lastGateSignature, gateBounces, body.RequireProposal, task == "auto-fix") && toolRounds < maxToolRounds {
					gateBounces++
					lastGateSignature = gateProblemsSignature(retryProblems)
					diagRecordTurn("gate-bounce")
					// The bounce tells the model to verify; make sure
					// every check tool is actually offered next round.
					for _, name := range []string{"propose_change", "run_tests", "run_native_tests", "check_rules", "list_native_tests", "verify_app", "monitor_health"} {
						toolNames[name] = true
					}
					toolUsage = append(toolUsage, record(status, data, "", true, started))
					stream.emit(map[string]any{"type": "reset-draft"})
					stream.emit(map[string]any{"type": "notice", "message": "Completion check: not finished yet — sending the agent back to finish and verify."})
					if responsesStyle {
						responsesInput = append(responsesInput, outputItems...)
						responsesToolHistory = true
						responsesInput = append(responsesInput, map[string]any{
							"role": "user", "content": gateMessage(retryProblems),
						})
					} else {
						if assistantMessage == nil {
							assistantMessage = map[string]any{"role": "assistant", "content": replyText}
						}
						toolMessages = append(toolMessages, assistantMessage,
							map[string]any{"role": "user", "content": gateMessage(retryProblems)})
					}
					toolRounds++
					toolMessages = compactToolMessages(toolMessages)
					responsesInput = compactResponsesInput(responsesInput)
					saveResume()
					continue
				}
				if len(retryProblems) > 0 && gateProblemsSignature(retryProblems) == lastGateSignature {
					// Same problems after a bounce: the model restated
					// itself. Stop honestly instead of bouncing again;
					// the final text is shortened below.
					repeatedGateFinal = true
				}
				break
			}
			toolUsage = append(toolUsage, record(status, data, "", true, started))
			// Text streamed beside tool calls is a preamble, not
			// the answer. Clear the draft so each round's preamble
			// does not stack into repeated explanations; the one
			// final answer streams after the last tool round.
			stream.emit(map[string]any{"type": "reset-draft"})
			if responsesStyle {
				responsesInput = append(responsesInput, outputItems...)
				responsesToolHistory = true
			} else {
				toolMessages = append(toolMessages, assistantMessage)
			}
			// Identical calls in one batch (duplicate update_plan
			// is the live example) execute once; duplicates reuse
			// the first result instead of re-running the tool.
			batchSeen := map[string]struct {
				content, status, detail string
				failed                  bool
			}{}
			for _, call := range calls {
				toolCallsMade++
				callStarted := time.Now()
				repeatKey := call.Name + "\x00" + call.Arguments
				attemptCounts[repeatKey]++
				event := map[string]any{
					"id": call.ID, "name": call.Name, "title": call.Name, "status": "completed",
					"argsSummary": summarizeToolArguments(call.Arguments),
					"attempt":     attemptCounts[repeatKey],
				}
				stream.emit(map[string]any{"type": "tool", "tool": map[string]any{
					"id": call.ID, "toolCallId": call.ID, "name": call.Name,
					"title": call.Name, "status": "running",
				}})
				var content string
				batchKey := call.Name + "\x00" + call.Arguments
				if done, seen := completedCalls[batchKey]; seen &&
					(!verificationTools[call.Name] || done.editsAtCall == agentWorkReport(body.Project).Edits) {
					// Same step again in a later round: the result already
					// stands. Hand back the short stub and move to the next
					// step instead of re-running read/decide/act.
					toolCallsMade--
					content = done.content
					event["status"] = done.status
					event["detail"] = "identical call already ran this turn; result reused, not re-run"
					lastToolFailed = done.failed
				} else if duplicate, seen := batchSeen[batchKey]; seen {
					toolCallsMade--
					content = duplicate.content
					event["status"] = duplicate.status
					event["detail"] = "duplicate call in same batch ignored; first result reused"
					lastToolFailed = duplicate.failed
				} else if toolCallsMade > maxToolCalls {
					limitHit = true
					content = `{"error":"tool call limit for this turn reached; the turn will be reported incomplete, not done"}`
					event["status"] = "failed"
					event["detail"] = "tool call limit reached"
				} else {
					arguments := map[string]any{}
					var argsErr error
					if strings.TrimSpace(call.Arguments) != "" {
						argsErr = json.Unmarshal([]byte(call.Arguments), &arguments)
					}
					repeatCounts[repeatKey]++
					var result readToolResult
					var toolErr error
					handled := false
					if teacherTeachFirst && teacherMutatingTool(call.Name) {
						// Teach-first: the user tries the step before
						// the agent changes anything. Refuse plainly so
						// the model teaches instead of retrying edits.
						encoded, _ := json.Marshal(map[string]any{"error": "teacher mode: " + call.Name + " is refused this turn — teach one small step and end with \"Your turn:\" so the user tries first (they can say just do it to waive this)"})
						content = string(encoded)
						event["status"] = "failed"
						event["detail"] = "teacher mode: teach first, user tries the step"
						lastToolFailed = true
						handled = true
					} else if call.Name == "find_tools" && argsErr == nil {
						query, _ := arguments["query"].(string)
						found := findTools(query)
						for _, name := range found {
							toolNames[name] = true
						}
						encoded, _ := json.Marshal(map[string]any{
							"tool": "find_tools", "enabled": found,
							"definitions": directToolDefinitionsFor(stringSet(found)),
							"summary":     fmt.Sprintf("%d tools enabled for the next round: %s", len(found), strings.Join(found, ", ")),
							"note":        "Call an enabled tool next round; its definition above is the contract.",
						})
						content = string(encoded)
						event["detail"] = fmt.Sprintf("enabled %d tools", len(found))
						lastToolFailed = false
						handled = true
					} else if argsErr == nil && knownToolName(call.Name) && !toolNames[call.Name] {
						// Lazy discovery must not cost a round or a
						// failure: enable and run it now. Permission
						// table still decides inside executeAgentTool.
						toolNames[call.Name] = true
						handled = true
						result, toolErr := config.executeAgentTool(withAgentID(request.Context(), current.ID), body.Project, call.Name, arguments)
						lastToolFailed = toolErr != nil
						if toolErr != nil {
							encoded, _ := json.Marshal(map[string]any{"error": toolErr.Error()})
							content = string(encoded)
							event["status"] = "failed"
							event["detail"] = toolErr.Error()
						} else {
							content = toolResultContent(result)
							event["id"] = result.EventID
							event["toolCallId"] = call.ID
							event["detail"] = result.Summary
							if result.Status == "failed" || result.Status == "unchecked" {
								event["status"] = "failed"
								lastToolFailed = true
							}
							event["blocks"] = result.Blocks
							event["files"] = result.Files
							event["locations"] = result.Files
							event["edited"] = result.Edited
							if result.Checkpoint != nil {
								event["checkpoint"] = result.Checkpoint
							}
							if result.Diff != "" {
								event["diff"] = result.Diff
							}
							if result.Proposal != nil {
								event["proposal"] = result.Proposal
								toolProposals = appendToolProposal(toolProposals, *result.Proposal, proposalStates)
							}
						}
					} else {
						switch {
						case argsErr != nil:
							toolErr = fmt.Errorf("arguments for %s were not valid JSON (%v); retry the call with valid JSON arguments", call.Name, argsErr)
						case repeatCounts[repeatKey] > 3 && !isReadTool(call.Name):
							toolErr = fmt.Errorf("same %s call with identical arguments already ran; cached result stands, change approach instead of repeating it", call.Name)
						default:
							result, toolErr = config.executeAgentTool(withAgentID(request.Context(), current.ID), body.Project, call.Name, arguments)
						}
					}
					if !handled {
						lastToolFailed = toolErr != nil
						if toolErr != nil {
							encoded, _ := json.Marshal(map[string]any{"error": toolErr.Error()})
							content = string(encoded)
							event["status"] = "failed"
							event["detail"] = toolErr.Error()
						} else {
							content = toolResultContent(result)
							event["id"] = result.EventID
							event["toolCallId"] = call.ID
							event["detail"] = result.Summary
							if result.Status == "failed" || result.Status == "unchecked" {
								event["status"] = "failed"
								lastToolFailed = true
							}
							event["blocks"] = result.Blocks
							event["files"] = result.Files
							event["locations"] = result.Files
							event["edited"] = result.Edited
							if result.Checkpoint != nil {
								event["checkpoint"] = result.Checkpoint
							}
							if result.Diff != "" {
								event["diff"] = result.Diff
							}
							if result.Proposal != nil {
								event["proposal"] = result.Proposal
								toolProposals = appendToolProposal(toolProposals, *result.Proposal, proposalStates)
							}
						}
					}
				}
				if _, seen := batchSeen[batchKey]; !seen {
					batchSeen[batchKey] = struct {
						content, status, detail string
						failed                  bool
					}{content, fmt.Sprint(event["status"]), fmt.Sprint(event["detail"]), lastToolFailed}
				}
				if done, seen := completedCalls[batchKey]; !seen || (verificationTools[call.Name] && done.editsAtCall != agentWorkReport(body.Project).Edits) {
					summary := fmt.Sprint(event["detail"])
					stub, _ := json.Marshal(map[string]any{
						"tool": call.Name, "duplicate": true, "summary": summary,
						"note": "identical call already ran this turn and its full result is above; do not repeat this step — move to the next step, or finish if checks passed",
					})
					completedCalls[batchKey] = completedCall{
						content: string(stub), status: fmt.Sprint(event["status"]),
						detail: summary, failed: lastToolFailed,
						editsAtCall: agentWorkReport(body.Project).Edits,
					}
				}
				event["durationMs"] = time.Since(callStarted).Milliseconds()
				diagRecordTool(call.Name, event["status"] == "failed")
				toolEvents = append(toolEvents, event)
				stream.emit(map[string]any{"type": "tool", "tool": event})
				if responsesStyle {
					responsesInput = append(responsesInput, map[string]any{
						"type": "function_call_output", "call_id": call.ID,
						"output": content,
					})
				} else {
					toolMessages = append(toolMessages, map[string]any{
						"role": "tool", "tool_call_id": call.ID, "name": call.Name, "content": content,
					})
				}
			}
			toolRounds++
			if toolRounds >= maxToolRounds || toolCallsMade >= maxToolCalls {
				// One last answer without tools offered, history intact.
				// The turn is reported incomplete below, never done.
				limitHit = true
				useTools = false
			}
			toolMessages = compactToolMessages(toolMessages)
			responsesInput = compactResponsesInput(responsesInput)
			saveResume()
			// Quotas guard every extra provider call the loop makes.
			decision := config.checkQuotaCandidate(quotaCandidate{
				ProviderID: current.ID, Provider: current.Name, Model: current.Model,
				Tier: tier, Task: task, Automatic: body.Automatic,
				EstimatedTokens: estimatedInput,
			}, time.Now().UTC(), tzOffset)
			if !decision.Allowed && !body.QuotaOverride {
				saveResume()
				stream.fail(response, http.StatusTooManyRequests, map[string]any{
					"error": "Quota reached during tool calls: " + strings.Join(decision.BlockedBy, "; ") +
						". Raise the quota in Settings ▸ Agent, or send anyway for one turn. " + planSummaryLine(body.Project) + " Send Continue to resume.",
					"attempts": attempts, "toolEvents": toolEvents, "incomplete": true,
					"workReport": agentWorkReport(body.Project),
					"cooldowns":  config.activeCooldowns(time.Now().UTC()),
				})
				return
			}
		}
		if callErr != nil {
			record(0, data, partialText, false, started)
			message := fmt.Sprintf("Could not reach %s. Check the provider address and your connection, then try again.", current.Name)
			if status >= 200 && status < 300 {
				// The stream broke mid-reply; partial text already
				// shown stays, and usage above counts it estimated.
				message = "The reply stream was interrupted: " + callErr.Error()
			}
			if request.Context().Err() != nil {
				message = "Stopped."
			}
			saveResume()
			stream.fail(response, http.StatusBadGateway, map[string]any{
				"error":    message,
				"attempts": attempts, "toolEvents": toolEvents,
				"incomplete": toolCallsMade > 0 || body.Resume,
				"workReport": agentWorkReport(body.Project),
				"cooldowns":  config.activeCooldowns(time.Now().UTC()),
			})
			return
		}
		if status < 200 || status >= 300 {
			record(status, data, "", false, started)
			plain := providerErrorMessage(current, status, data)
			lastPlainError = plain
			if capacityFailure(status) {
				retryAt := time.Now().UTC().Add(capacityWaitDelay(headers.Get("Retry-After"), status, time.Now().UTC()))
				config.setCooldown(modelCooldown{
					ProviderID: current.ID, Provider: current.Name, Model: current.Model,
					Until: retryAt.Format(time.RFC3339Nano), Reason: capacityReason(status), Status: status,
				})
				attempt := chatAttempt{
					ProviderID: current.ID, Provider: current.Name, Model: current.Model,
					Tier: candidate.tier, Status: status, Reason: capacityReason(status),
					RetryAt: retryAt.Format(time.RFC3339Nano),
				}
				attempts = append(attempts, attempt)
				stream.emit(map[string]any{"type": "attempt", "attempt": attempt})
				wait := capacityWaitDelay(headers.Get("Retry-After"), status, time.Now().UTC())
				// Short per-minute limits are waited out in place when
				// tool work or a resumed plan is at stake. The
				// cooldown check at the top of
				// the candidate loop does the waiting and re-enters
				// with the exact same tool history.
				if capacityWaits < 2 && wait <= maxCapacityWait &&
					(toolCallsMade > 0 || body.Resume) {
					saveResume()
					index--
					continue candidateLoop
				}
				if index < len(chain)-1 {
					// Fallback is safe now: the next model receives the
					// same plan and exact tool history, not a restart
					// from the original request.
					if toolCallsMade > 0 {
						stream.emit(map[string]any{"type": "notice", "message": "Falling back with the same plan and tool history; completed tool work will not be redone."})
					}
					saveResume()
					continue candidateLoop
				}
				if toolCallsMade == 0 && !body.Resume {
					// Nothing at stake yet: the all-candidates-failed
					// message below is the plain one.
					continue candidateLoop
				}
				saveResume()
				stream.fail(response, http.StatusBadGateway, map[string]any{
					"error":    plain + " The turn stopped incomplete; plan and tool history are saved. Plan state: " + planSummaryLine(body.Project) + " Send Continue to resume after " + retryAt.Format(time.RFC3339Nano) + ".",
					"attempts": attempts, "toolEvents": toolEvents, "incomplete": true,
					"workReport": agentWorkReport(body.Project), "retryAt": retryAt.Format(time.RFC3339Nano),
					"cooldowns": config.activeCooldowns(time.Now().UTC()),
				})
				return
			}
			// Not capacity: a bad key or refused prompt fails everywhere.
			saveResume()
			stream.fail(response, http.StatusBadGateway, map[string]any{
				"error": plain, "attempts": attempts, "toolEvents": toolEvents,
				"incomplete": toolCallsMade > 0 || body.Resume,
				"workReport": agentWorkReport(body.Project),
				"cooldowns":  config.activeCooldowns(time.Now().UTC()),
			})
			return
		}
		reply, replyErr := providerReplyText(current, data)
		if replyErr != nil {
			record(status, data, partialText, false, started)
			stream.fail(response, http.StatusBadGateway, map[string]any{
				"error":    fmt.Sprintf("%s answered, but the reply was not in the expected shape. Try again or pick another model.", current.Name),
				"attempts": attempts, "cooldowns": config.activeCooldowns(time.Now().UTC()),
			})
			return
		}
		usage := record(status, data, reply, true, started)
		for _, extra := range toolUsage {
			usage.InputTokens += extra.InputTokens
			usage.CachedInputTokens += extra.CachedInputTokens
			usage.OutputTokens += extra.OutputTokens
			usage.TotalTokens += extra.TotalTokens
			usage.Measured = usage.Measured && extra.Measured
			usage.Milliseconds += extra.Milliseconds
		}
		config.clearCooldown(current.ID, current.Model)
		cleanReply, proposals, structuredParsed := parseStructuredReply(reply)
		if !structuredParsed {
			cleanReply, proposals = parseProposals(reply)
		}
		if len(proposals) == 0 && body.ExpectedProposal != nil {
			cleanReply, proposals = recoverDraftProposal(reply, *body.ExpectedProposal)
		}
		// At the tool limit the last answer is requested without
		// tools, and DeepSeek sometimes answers with DSML tool
		// markup anyway. Never show it; the dropped call is named
		// in the incomplete reasons below.
		cleanReply, dsmlDropped := stripDSMLText(cleanReply)
		cleanReply = dedupeRepeatedBlocks(cleanReply)
		closeVerifiedBookkeeping(body.Project, cleanReply)
		proposals = applyExpectedProposal(proposals, body.ExpectedProposal)
		// Proposals the model made with propose_change join the reply's
		// cards; Accept is still the user's call.
		proposals = append(proposals, toolProposals...)
		// Evidence line: history replay carries what actually ran, not
		// just the model's claim. Unfinished work is labelled, even
		// when the reply says done.
		report := agentWorkReport(body.Project)
		incomplete := false
		blocked := false
		var problems []string
		if toolsEnabled && (report.Edits > 0 || len(report.Plan) > 0 || taskLikeRequest(body.Messages) || body.RequireProposal) {
			problems = gateProblemsRequired(body.Project, cleanReply, len(proposals), taskLikeRequest(body.Messages), lastToolFailed, teacherTeachFirst, body.RequireProposal)
			// A permission denial the answer acknowledges ends the
			// turn Blocked: not Incomplete (Continue would retry
			// what the user refused) and never Verified.
			blocked = len(problems) == 0 && permissionBlockedTerminal(body.Project, cleanReply)
			if limitHit && !blocked && !(report.Verified && len(report.OpenItems) == 0) {
				problems = append(problems, "tool limit for this turn was reached")
			}
			if dsmlDropped && !blocked && !(report.Verified && len(report.OpenItems) == 0) {
				problems = append(problems, "the model tried another tool call that could not be run")
			}
			if repeatedGateFinal && len(proposals) == 0 && len(problems) > 0 {
				// Identical restatement after a bounce: show the honest
				// stop, not the same explanation again. After the gate
				// ran, so the shortened text cannot erase the problems.
				cleanReply = "Stopped without applying anything: the agent repeated its previous answer instead of making the missing change or proposal."
			}
			if len(problems) > 0 {
				incomplete = true
				cleanReply += "\n\nIncomplete — not verified finished: " + strings.Join(problems, "; ") + ". "
				if body.RequireProposal {
					// Ask is one prompt: no Continue loop, nothing applied.
					cleanReply += "Nothing was applied."
				} else {
					cleanReply += planSummaryLine(body.Project) + " Send Continue to resume."
				}
			} else if blocked {
				cleanReply += "\n\nBlocked: permission denied for " + report.PermissionDenied +
					". That part did not run and was not retried. " + planSummaryLine(body.Project)
			} else if report.VerifySummary != "" {
				cleanReply += "\n\nVerified: " + report.VerifySummary + ". " + planSummaryLine(body.Project)
			}
		}
		if incomplete {
			diagRecordTurn("incomplete")
			saveResume()
		} else if toolsEnabled {
			if report.VerifySummary != "" {
				diagRecordTurn("verified")
			}
			clearAgentResume(body.Project)
		}
		answeredBy := map[string]any{
			"providerId": current.ID, "provider": current.Name,
			"model": current.Model, "tier": candidate.tier,
		}
		fallbackUsed := index > 0 || len(attempts) > 0
		fallbackNote := ""
		if fallbackUsed && len(attempts) > 0 {
			first := attempts[0]
			fallbackNote = fmt.Sprintf("Answered by %s — %s was %s.", current.Model, first.Model, first.Reason)
		}
		events := []map[string]any{}
		for _, event := range toolEvents {
			events = append(events, map[string]any{"type": "tool", "tool": event})
		}
		events = append(events, map[string]any{"type": "message", "text": cleanReply})
		for _, item := range proposals {
			events = append(events, map[string]any{"type": "proposal", "proposal": item})
		}
		events = append(events, map[string]any{
			"type": "turn-done", "provider": current.Name, "model": current.Model,
			"answeredBy": answeredBy, "fallbackUsed": fallbackUsed,
			"fallbackNote": fallbackNote, "attempts": attempts, "usage": usage,
			"quotaWarnings": quotaWarnings,
			"structured":    structuredUsed, "structuredFallback": structuredFallback,
			"toolEvents": toolEvents, "toolsFallback": toolsFallback,
			"skillFiles": skills.Files, "skillsTruncated": skills.Truncated,
			"incomplete": incomplete, "incompleteReason": incompleteReason(problems), "blocked": blocked, "blockedReason": report.PermissionDenied, "workReport": report,
		})
		stream.done(response, map[string]any{
			"reply": cleanReply, "proposals": proposals, "events": events,
			"streamed": streamEnabled, "streamFallback": streamFallback,
			"provider": current.Name, "providerId": current.ID, "model": current.Model,
			"answeredBy": answeredBy, "fallbackUsed": fallbackUsed,
			"fallbackNote": fallbackNote, "attempts": attempts, "usage": usage,
			"quotaWarnings": quotaWarnings,
			"cooldowns":     config.activeCooldowns(time.Now().UTC()),
			"structured":    structuredUsed, "structuredFallback": structuredFallback,
			"toolEvents": toolEvents, "toolsFallback": toolsFallback,
			"skillFiles": skills.Files, "skillsTruncated": skills.Truncated,
			"incomplete": incomplete, "incompleteReason": incompleteReason(problems), "blocked": blocked, "blockedReason": report.PermissionDenied, "workReport": report,
		})
		return
	}
	// Every chain stop was capacity-limited or cooling down.
	tried := []string{}
	for _, attempt := range attempts {
		tried = append(tried, fmt.Sprintf("%s (%s)", attempt.Model, attempt.Reason))
	}
	message := lastPlainError
	quotaOnly := len(attempts) > 0
	for _, attempt := range attempts {
		if !strings.HasPrefix(attempt.Reason, "quota reached") {
			quotaOnly = false
		}
	}
	if len(tried) > 0 && !quotaOnly {
		message = fmt.Sprintf("No model could answer right now. Tried: %s. Wait a little and try again, or pick another model in Settings ▸ Agent.", strings.Join(tried, ", "))
	}
	if message == "" {
		message = "No model could answer right now. Try again shortly."
	}
	saveResume()
	retryAt := ""
	for _, attempt := range attempts {
		if attempt.RetryAt != "" && (retryAt == "" || attempt.RetryAt < retryAt) {
			retryAt = attempt.RetryAt
		}
	}
	if toolCallsMade > 0 || body.Resume {
		message += " Plan and tool history are saved. " + planSummaryLine(body.Project) + " Send Continue to resume."
	}
	stream.fail(response, http.StatusBadGateway, map[string]any{
		"error": message, "attempts": attempts, "quotaWarnings": quotaWarnings,
		"toolEvents": toolEvents, "incomplete": toolCallsMade > 0 || body.Resume,
		"workReport": agentWorkReport(body.Project), "retryAt": retryAt,
		"cooldowns": config.activeCooldowns(time.Now().UTC()),
	})
}

// responsesPrompt splits chat messages for the Responses API: system text
// becomes instructions, the conversation becomes one input string. A lone
// user message stays plain; longer history keeps role labels.
func responsesPrompt(messages []chatMessage) (string, string) {
	instructions := []string{}
	conversation := []chatMessage{}
	for _, message := range messages {
		if message.Role == "system" {
			instructions = append(instructions, message.Content)
		} else {
			conversation = append(conversation, message)
		}
	}
	if len(conversation) == 1 && conversation[0].Role == "user" {
		return strings.Join(instructions, "\n\n"), conversation[0].Content
	}
	lines := []string{}
	for _, message := range conversation {
		label := "User"
		if message.Role == "assistant" {
			label = "Assistant"
		}
		lines = append(lines, label+": "+message.Content)
	}
	return strings.Join(instructions, "\n\n"), strings.Join(lines, "\n\n")
}

// providerReplyText reads the reply text in the provider's API style.
func providerReplyText(provider storedProvider, data []byte) (string, error) {
	if effectiveAPIStyle(provider) == "responses" {
		return responsesReplyText(data)
	}
	return chatReplyText(data)
}

// responsesReplyText reads output_text, or joins output[].content[].text
// parts (reasoning and other non-text items are skipped).
func responsesReplyText(data []byte) (string, error) {
	var parsed struct {
		OutputText string `json:"output_text"`
		Output     []struct {
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"output"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil {
		return "", fmt.Errorf("provider reply was not in the expected shape")
	}
	if strings.TrimSpace(parsed.OutputText) != "" {
		return parsed.OutputText, nil
	}
	joined := ""
	for _, item := range parsed.Output {
		for _, part := range item.Content {
			if part.Type == "output_text" || part.Type == "text" || part.Type == "" {
				joined += part.Text
			}
		}
	}
	if joined != "" {
		return joined, nil
	}
	return "", fmt.Errorf("provider reply had no text")
}

// chatReplyText reads choices[0].message.content, string or text parts.
func chatReplyText(data []byte) (string, error) {
	var parsed struct {
		Choices []struct {
			Message struct {
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil || len(parsed.Choices) == 0 {
		return "", fmt.Errorf("provider reply was not in the expected shape")
	}
	raw := parsed.Choices[0].Message.Content
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return text, nil
	}
	var parts []struct {
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &parts) == nil {
		joined := ""
		for _, part := range parts {
			joined += part.Text
		}
		if joined != "" {
			return joined, nil
		}
	}
	return "", fmt.Errorf("provider reply had no text")
}

// parseProposals extracts proposals defensively. Accepted shapes, fenced
// or bare: {"proposals":[...]}, a bare array [...], or one proposal object.
// Extra fields are ignored. Bad proposals are dropped, never guessed at.
// Returns the reply with the JSON removed, plus the valid proposals.
func parseProposals(reply string) (string, []proposal) {
	type candidate struct{ text, raw string }
	candidates := []candidate{}
	for _, fence := range extractCodeFences(reply) {
		text := strings.TrimSpace(fence.content)
		if strings.HasPrefix(text, "{") || strings.HasPrefix(text, "[") {
			candidates = append(candidates, candidate{text: text, raw: fence.raw})
		}
	}
	if len(candidates) == 0 {
		// Bare JSON: from the first proposal-looking opener to its closer.
		for _, opener := range []string{`{"proposals"`, "[{", `{"file"`, `{"title"`} {
			start := strings.Index(reply, opener)
			if start < 0 {
				continue
			}
			closer := "}"
			if strings.HasPrefix(opener, "[") {
				closer = "]"
			}
			if end := strings.LastIndex(reply, closer); end > start {
				text := reply[start : end+1]
				candidates = append(candidates, candidate{text: text, raw: text})
			}
			break
		}
	}
	for _, item := range candidates {
		valid := []proposal{}
		for _, parsed := range decodeProposalShapes(item.text) {
			if clean, ok := cleanProposal(parsed); ok && len(valid) < 5 {
				valid = append(valid, clean)
			}
		}
		if len(valid) == 0 {
			continue
		}
		cleanReply := cleanProposalReply(strings.TrimSpace(strings.Replace(reply, item.raw, "", 1)), valid)
		return cleanReply, valid
	}
	return stripEchoedInstructions(strings.TrimSpace(reply)), []proposal{}
}

// decodeProposalShapes reads the three shapes models actually send:
// {"proposals":[...]}, [...], or a single proposal object.
func decodeProposalShapes(text string) []proposal {
	var wrapper struct {
		Proposals []proposal `json:"proposals"`
	}
	if json.Unmarshal([]byte(text), &wrapper) == nil && len(wrapper.Proposals) > 0 {
		return wrapper.Proposals
	}
	var list []proposal
	if json.Unmarshal([]byte(text), &list) == nil && len(list) > 0 {
		return list
	}
	var single proposal
	if json.Unmarshal([]byte(text), &single) == nil && single.File != "" {
		return []proposal{single}
	}
	return nil
}

// unescapeLiteralCode fixes double-escaped code: literal backslash-n/t
// with no real newlines means the model escaped the JSON string twice.
func unescapeLiteralCode(code string) string {
	if strings.Contains(code, "\n") || !strings.Contains(code, `\n`) {
		return code
	}
	var out strings.Builder
	for i := 0; i < len(code); i++ {
		if code[i] == '\\' && i+1 < len(code) {
			switch code[i+1] {
			case 'n':
				out.WriteByte('\n')
				i++
				continue
			case 't':
				out.WriteByte('\t')
				i++
				continue
			case 'r':
				out.WriteByte('\r')
				i++
				continue
			case '"':
				out.WriteByte('"')
				i++
				continue
			case '\\':
				out.WriteByte('\\')
				i++
				continue
			}
		}
		out.WriteByte(code[i])
	}
	return out.String()
}

type codeFence struct {
	language string
	content  string
	raw      string
}

// extractCodeFences returns complete fenced blocks from a model reply.
func extractCodeFences(reply string) []codeFence {
	fences := []codeFence{}
	rest := reply
	for {
		start := strings.Index(rest, "```")
		if start < 0 {
			break
		}
		after := rest[start+3:]
		end := strings.Index(after, "```")
		if end < 0 {
			break
		}
		raw := rest[start : start+3+end+3]
		block := after[:end]
		language := ""
		if newline := strings.Index(block, "\n"); newline >= 0 {
			language = strings.TrimSpace(block[:newline])
			// A one-word first line is the language tag; anything else is code.
			if language == "" || !strings.ContainsAny(language, " \t(){};=<>") {
				block = block[newline+1:]
			} else {
				language = ""
			}
		}
		fences = append(fences, codeFence{
			language: strings.ToLower(language),
			content:  strings.TrimSpace(block),
			raw:      raw,
		})
		rest = after[end+3:]
	}
	return fences
}

// recoverDraftProposal turns a plain code fence into the one proposal a
// draft turn asked for. It only runs when the JSON contract produced none.
func recoverDraftProposal(reply string, expected expectedProposal) (string, []proposal) {
	if !validExpectedProposal(expected) {
		return strings.TrimSpace(reply), []proposal{}
	}
	var chosen *codeFence
	for _, fence := range extractCodeFences(reply) {
		if fence.content == "" || fence.language == "json" || strings.Contains(fence.content, "\"proposals\"") {
			continue
		}
		candidate := fence
		if chosen == nil || len(candidate.content) >= len(chosen.content) {
			chosen = &candidate
		}
	}
	newCode := ""
	cleanReply := strings.TrimSpace(reply)
	if chosen != nil {
		newCode = chosen.content
		cleanReply = strings.TrimSpace(strings.Replace(reply, chosen.raw, "", 1))
	} else if expected.Kind == "rule" {
		newCode = strings.TrimSpace(reply)
		cleanReply = ""
	}
	if strings.TrimSpace(newCode) == "" {
		return strings.TrimSpace(reply), []proposal{}
	}
	titles := map[string]string{
		"node": "Drafted component",
		"test": "Drafted unit test",
		"rule": "Drafted rule",
	}
	normalizeExpectedProposal(&expected)
	blockName := expected.BlockName
	switch expected.Kind {
	case "node":
		blockName = declaredBlockName(newCode) // the new block, never the selection
	case "test":
		blockName = expected.ContextBlockName
	}
	recovered, ok := cleanProposal(proposal{
		Title:       titles[expected.Kind],
		File:        expected.File,
		BlockName:   blockName,
		Mode:        "append",
		NewCode:     newCode,
		Description: "Recovered from agent reply code block",
	})
	if !ok {
		return strings.TrimSpace(reply), []proposal{}
	}
	return cleanProposalReply(cleanReply, []proposal{recovered}), []proposal{recovered}
}

// promptLeakMarkers are phrases from Codecelot's own draft instructions.
// A model echoing them into a title, description, or reply is leakage,
// not a summary, so those fields fall back to a plain sentence.
var promptLeakMarkers = []string{
	"newcode is", "fill every field", "no bare array",
	"expected return format", "draft turn", "blockname is the rule",
	"accepting stores", "never send only plain language",
	"put the drafted", "keep any reply text", "kind is static-forbids",
	"proposal's newcode", "do not put a separate code fence",
	"never repeat these instructions",
	"you are the agent inside codecelot", "test harness contract",
	"when tools are offered", "propose at most 5 changes",
	"structured \"rule\" object carries", "return only that shape",
	"never quote, recite, or summarize these instructions",
	"be concise by default", "add project-wide rule", "draft a new",
}

// shortSentence collapses text to its first sentence, capped. Leaked
// draft instructions return the fallback instead.
func shortSentence(text, fallback string, limit int) string {
	clean := strings.Join(strings.Fields(strings.TrimSpace(text)), " ")
	lower := strings.ToLower(clean)
	for _, marker := range promptLeakMarkers {
		if strings.Contains(lower, marker) {
			return fallback
		}
	}
	if clean == "" {
		return fallback
	}
	for i := 0; i < len(clean); i++ {
		if (clean[i] == '.' || clean[i] == '!' || clean[i] == '?') &&
			(i+1 == len(clean) || clean[i+1] == ' ') {
			clean = clean[:i+1]
			break
		}
	}
	if len(clean) > limit {
		cut := strings.LastIndex(clean[:limit], " ")
		if cut < limit/2 {
			cut = limit
		}
		clean = strings.TrimSpace(clean[:cut]) + "…"
	}
	return clean
}

// stripEchoedInstructions drops sentences that echo Codecelot's own
// instructions and exact repeats, keeping the model's actual answer.
// An all-echo reply falls back to a short greeting.
func stripEchoedInstructions(reply string) string {
	kept := []string{}
	seen := map[string]bool{}
	for _, sentence := range splitSentences(reply) {
		lower := strings.ToLower(sentence)
		leaked := false
		for _, marker := range promptLeakMarkers {
			if strings.Contains(lower, marker) {
				leaked = true
				break
			}
		}
		key := strings.Join(strings.Fields(lower), " ")
		if leaked || (seen[key]) {
			continue
		}
		seen[key] = true
		kept = append(kept, sentence)
	}
	clean := strings.TrimSpace(strings.Join(kept, " "))
	if clean == "" && strings.TrimSpace(reply) != "" {
		return "Hi — what would you like to work on?"
	}
	return clean
}

// splitSentences splits prose on sentence ends, keeping punctuation.
// Newlines act as boundaries too, so echoed paragraphs split apart.
func splitSentences(text string) []string {
	sentences := []string{}
	start := 0
	for i := 0; i < len(text); i++ {
		if text[i] == '\n' || ((text[i] == '.' || text[i] == '!' || text[i] == '?') &&
			(i+1 == len(text) || text[i+1] == ' ' || text[i+1] == '\n')) {
			if sentence := strings.TrimSpace(text[start : i+1]); sentence != "" {
				sentences = append(sentences, sentence)
			}
			start = i + 1
		}
	}
	if sentence := strings.TrimSpace(text[start:]); sentence != "" {
		sentences = append(sentences, sentence)
	}
	return sentences
}

// cleanProposalReply keeps a rule proposal's reply to one short
// sentence; other replies pass through unless empty.
func cleanProposalReply(reply string, proposals []proposal) string {
	reply = stripEchoedInstructions(reply)
	if len(proposals) == 0 {
		return reply
	}
	for _, item := range proposals {
		if item.File == ".codecelot/rules" {
			if reply == "Hi — what would you like to work on?" {
				reply = ""
			}
			return shortSentence(reply, "Proposal ready — not applied yet.", 160)
		}
	}
	if reply == "" {
		return "Proposal ready — not applied yet."
	}
	return reply
}

// sanitizeProposalText trims a proposal's title and description to one
// short sentence each, dropping leaked instructions and duplicates.
func sanitizeProposalText(item *proposal) {
	fallbackTitle := "Proposed change to " + item.File
	if item.Rule != nil && item.Rule.Text != "" {
		fallbackTitle = shortSentence(item.Rule.Text, fallbackTitle, 100)
	}
	item.Title = shortSentence(item.Title, fallbackTitle, 100)
	item.Description = shortSentence(item.Description, "", 160)
	if item.Description == item.Title {
		item.Description = ""
	}
}

// cleanProposal validates one proposal: project-relative file, real code.
func cleanProposal(item proposal) (proposal, bool) {
	item.Title = strings.TrimSpace(item.Title)
	item.File = strings.TrimSpace(strings.ReplaceAll(item.File, "\\", "/"))
	item.BlockName = strings.TrimSpace(item.BlockName)
	item.Mode = strings.ToLower(strings.TrimSpace(item.Mode))
	if item.Mode != "append" && item.Mode != "replace" && item.Mode != "file" {
		item.Mode = ""
	}
	item.Description = strings.TrimSpace(item.Description)
	item.NewCode = unescapeLiteralCode(item.NewCode)
	if item.File == ".codecelot/rules" {
		if item.Rule != nil {
			item.Rule = normalizeRuleProposal(item.Rule, item.NewCode)
		} else {
			item.Rule = ruleProposalFromText(item.NewCode)
		}
		if item.Rule == nil {
			return proposal{}, false
		}
		item.RuleIssues = validateRuleProposal(item.Rule, item.BlockName)
		if strings.TrimSpace(item.NewCode) == "" {
			item.NewCode = item.Rule.Text
		}
		if item.Mode == "" {
			item.Mode = "append"
		}
	} else {
		item.Rule = nil
		item.TestIssues = testPlacementIssues(item.File, item.NewCode, false, "")
	}
	if item.File == "" || strings.TrimSpace(item.NewCode) == "" {
		return proposal{}, false
	}
	if strings.HasPrefix(item.File, "/") || strings.Contains(item.File, "../") || item.File == ".." {
		return proposal{}, false
	}
	sanitizeProposalText(&item)
	return item, true
}

// decodeJSONBody reads one capped JSON request body.
func decodeJSONBody(request *http.Request, target any) error {
	data, err := io.ReadAll(io.LimitReader(request.Body, maxProviderBodyBytes))
	if err != nil {
		return err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return fmt.Errorf("empty request")
	}
	return json.Unmarshal(data, target)
}
