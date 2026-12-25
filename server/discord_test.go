package main

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeDiscordAPI records REST calls the bot makes. The token here is
// a test placeholder, never a real Discord token.
type fakeDiscordAPI struct {
	mu       sync.Mutex
	requests []fakeDiscordRequest
}

type fakeDiscordRequest struct {
	Method string
	Path   string
	Auth   string
	Body   map[string]any
	Raw    string
}

func (fake *fakeDiscordAPI) handler() http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		raw := make([]byte, 0)
		buffer := make([]byte, 4096)
		for {
			count, err := request.Body.Read(buffer)
			raw = append(raw, buffer[:count]...)
			if err != nil {
				break
			}
		}
		body := map[string]any{}
		_ = json.Unmarshal(raw, &body)
		fake.mu.Lock()
		fake.requests = append(fake.requests, fakeDiscordRequest{
			Method: request.Method, Path: request.URL.Path,
			Auth: request.Header.Get("Authorization"),
			Body: body, Raw: string(raw),
		})
		fake.mu.Unlock()
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"id":"999999999999999999"}`))
	})
}

func (fake *fakeDiscordAPI) waitFor(t *testing.T, method, pathPart string) fakeDiscordRequest {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		fake.mu.Lock()
		for _, request := range fake.requests {
			if request.Method == method && strings.Contains(request.Path, pathPart) {
				fake.mu.Unlock()
				return request
			}
		}
		fake.mu.Unlock()
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("Discord API never got %s *%s*", method, pathPart)
	return fakeDiscordRequest{}
}

func (fake *fakeDiscordAPI) count(method, pathPart string) int {
	fake.mu.Lock()
	defer fake.mu.Unlock()
	total := 0
	for _, request := range fake.requests {
		if request.Method == method && strings.Contains(request.Path, pathPart) {
			total++
		}
	}
	return total
}

const (
	discordTestUser  = "111111111111111111"
	discordTestOther = "222222222222222222"
	discordTestApp   = "333333333333333333"
	discordTestGuild = "444444444444444444"
	discordTestChan  = "555555555555555555"
)

func discordFixture(t *testing.T) (serverConfig, *fakeDiscordAPI, ed25519.PrivateKey, string) {
	t.Helper()
	config, _, _, project := agentToolFixture(t)
	fake := &fakeDiscordAPI{}
	api := httptest.NewServer(fake.handler())
	t.Cleanup(api.Close)
	publicKey, privateKey, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	config.headless = true
	config.discord = true
	config.defaultProject = "demo"
	config.discordToken = "test-bot-token-not-real"
	config.discordPublicKey = publicKey
	config.discordApplicationID = discordTestApp
	config.discordGuildID = discordTestGuild
	config.discordApprovalChannelID = discordTestChan
	config.discordAllowedUsers = map[string]bool{discordTestUser: true}
	config.discordAllowedGuilds = map[string]bool{discordTestGuild: true}
	config.discordAPIBase = api.URL
	return config, fake, privateKey, project
}

// discordCall signs and posts one interaction, as Discord would.
func discordCall(t *testing.T, config serverConfig, privateKey ed25519.PrivateKey, payload map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	timestamp := strconv.FormatInt(time.Now().Unix(), 10)
	signature := ed25519.Sign(privateKey, append([]byte(timestamp), body...))
	request := httptest.NewRequest(http.MethodPost, "/discord/interactions", strings.NewReader(string(body)))
	request.Header.Set("X-Signature-Timestamp", timestamp)
	request.Header.Set("X-Signature-Ed25519", hex.EncodeToString(signature))
	recorder := httptest.NewRecorder()
	config.newHeadlessHandler().ServeHTTP(recorder, request)
	return recorder
}

func discordCommandPayload(user, subcommand string, options map[string]string) map[string]any {
	nested := []map[string]any{}
	for name, value := range options {
		nested = append(nested, map[string]any{"name": name, "type": 3, "value": value})
	}
	return map[string]any{
		"id": "666666666666666666", "application_id": discordTestApp,
		"type": 2, "guild_id": discordTestGuild, "channel_id": discordTestChan,
		"token":  "interaction-token-for-tests",
		"member": map[string]any{"user": map[string]any{"id": user}},
		"data": map[string]any{
			"name": "codecelot",
			"options": []map[string]any{{
				"name": subcommand, "type": 1, "options": nested,
			}},
		},
	}
}

func discordButtonPayload(user, customID string) map[string]any {
	return map[string]any{
		"id": "777777777777777777", "application_id": discordTestApp,
		"type": 3, "guild_id": discordTestGuild, "channel_id": discordTestChan,
		"token":  "interaction-token-for-tests",
		"member": map[string]any{"user": map[string]any{"id": user}},
		"data":   map[string]any{"custom_id": customID},
	}
}

func TestDiscordConfigEnvAndValidation(t *testing.T) {
	publicKey, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("CODECELOT_DISCORD", "1")
	t.Setenv("CODECELOT_DISCORD_TOKEN", "test-bot-token-not-real")
	t.Setenv("CODECELOT_DISCORD_PUBLIC_KEY", hex.EncodeToString(publicKey))
	t.Setenv("CODECELOT_DISCORD_APPLICATION_ID", discordTestApp)
	t.Setenv("CODECELOT_DISCORD_GUILD_ID", discordTestGuild)
	t.Setenv("CODECELOT_DISCORD_ALLOWED_USERS", discordTestUser+", "+discordTestOther)
	config := serverConfig{}
	if err := config.discordFromEnv(); err != nil {
		t.Fatal(err)
	}
	if !config.discord || !config.headless {
		t.Fatal("CODECELOT_DISCORD=1 must pair Discord with headless MCP")
	}
	if err := config.validateDiscord(); err != nil {
		t.Fatal(err)
	}
	if !config.discordAllowedGuilds[discordTestGuild] {
		t.Fatal("named guild should also be the allowed guild")
	}
	// Fail closed: no allowlist, no bot; errors never echo the token.
	config.discordAllowedUsers = nil
	if err := config.validateDiscord(); err == nil ||
		!strings.Contains(err.Error(), "ALLOWED_USERS") ||
		strings.Contains(err.Error(), config.discordToken) {
		t.Fatalf("missing allowlist: %v", err)
	}
	config.discordAllowedUsers = map[string]bool{discordTestUser: true}
	config.discordToken = ""
	if err := config.validateDiscord(); err == nil ||
		!strings.Contains(err.Error(), "CODECELOT_DISCORD_TOKEN") {
		t.Fatalf("missing token: %v", err)
	}
	t.Setenv("CODECELOT_DISCORD_PUBLIC_KEY", "not-hex")
	if err := config.discordFromEnv(); err == nil {
		t.Fatal("bad public key accepted")
	}
	t.Setenv("CODECELOT_DISCORD_ALLOWED_USERS", "not-a-user")
	if err := config.discordFromEnv(); err == nil {
		t.Fatal("bad allowed user accepted")
	}
}

func TestDiscordSignaturePingAndAllowlist(t *testing.T) {
	config, _, privateKey, _ := discordFixture(t)
	// Unsigned and badly signed requests are refused before parsing.
	request := httptest.NewRequest(http.MethodPost, "/discord/interactions",
		strings.NewReader(`{"type":1}`))
	recorder := httptest.NewRecorder()
	config.newHeadlessHandler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("unsigned interaction: %d", recorder.Code)
	}
	recorder = discordCall(t, config, privateKey, map[string]any{"type": 1})
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"type":1`) {
		t.Fatalf("ping: %d %s", recorder.Code, recorder.Body.String())
	}
	// A signed command from a stranger gets a private refusal.
	recorder = discordCall(t, config, privateKey,
		discordCommandPayload(discordTestOther, "help", nil))
	if !strings.Contains(recorder.Body.String(), "Not allowed") ||
		!strings.Contains(recorder.Body.String(), `"flags":64`) {
		t.Fatalf("stranger command: %s", recorder.Body.String())
	}
	recorder = discordCall(t, config, privateKey,
		discordCommandPayload(discordTestUser, "help", nil))
	if !strings.Contains(recorder.Body.String(), "/codecelot status") {
		t.Fatalf("help: %s", recorder.Body.String())
	}
	// Health names the paired mode; the UI still does not exist.
	request = httptest.NewRequest(http.MethodGet, "/api/health", nil)
	recorder = httptest.NewRecorder()
	config.newHeadlessHandler().ServeHTTP(recorder, request)
	if !strings.Contains(recorder.Body.String(), "discord-headless") {
		t.Fatalf("health: %s", recorder.Body.String())
	}
}

func TestDiscordFilesCommandConciseReply(t *testing.T) {
	config, fake, privateKey, _ := discordFixture(t)
	recorder := discordCall(t, config, privateKey,
		discordCommandPayload(discordTestUser, "files", nil))
	if !strings.Contains(recorder.Body.String(), `"type":5`) {
		t.Fatalf("command must defer: %s", recorder.Body.String())
	}
	reply := fake.waitFor(t, http.MethodPatch, "/messages/@original")
	content, _ := reply.Body["content"].(string)
	if !strings.Contains(content, "demo") || !strings.Contains(content, "main.js") {
		t.Fatalf("files reply: %q", content)
	}
	if len([]rune(content)) > discordContentLimit {
		t.Fatalf("reply over concise limit: %d runes", len([]rune(content)))
	}
	mentions, _ := reply.Body["allowed_mentions"].(map[string]any)
	if parse, _ := mentions["parse"].([]any); len(parse) != 0 {
		t.Fatalf("mentions must never ping: %v", reply.Body)
	}
	if strings.Contains(reply.Raw, config.discordToken) {
		t.Fatal("bot token leaked into a reply")
	}
}

func TestDiscordCommandApprovalButtons(t *testing.T) {
	config, fake, privateKey, _ := discordFixture(t)
	// Read tools ask: the command itself must pause for a button.
	config.headlessPermissions = map[string]string{"read": "ask"}
	discordCall(t, config, privateKey,
		discordCommandPayload(discordTestUser, "status", nil))
	prompt := fake.waitFor(t, http.MethodPost, "/webhooks/"+discordTestApp+"/")
	content, _ := prompt.Body["content"].(string)
	if !strings.Contains(content, "Approval needed") ||
		!strings.Contains(prompt.Raw, "codecelot:approve:") {
		t.Fatalf("approval prompt: %s", prompt.Raw)
	}
	// Extract the approval id from the button custom_id.
	var approvalID string
	for _, part := range strings.Split(prompt.Raw, "codecelot:approve:") {
		if len(part) > 1 && part[0] >= '0' && part[0] <= '9' {
			approvalID = strings.SplitN(part, `"`, 2)[0]
		}
	}
	if approvalID == "" {
		t.Fatalf("no approval id in prompt: %s", prompt.Raw)
	}
	// A stranger's click decides nothing.
	recorder := discordCall(t, config, privateKey,
		discordButtonPayload(discordTestOther, "codecelot:approve:"+approvalID))
	if !strings.Contains(recorder.Body.String(), "Not allowed") {
		t.Fatalf("stranger click: %s", recorder.Body.String())
	}
	if fake.count(http.MethodPatch, "/messages/@original") != 0 {
		t.Fatal("command finished before an allowed approval")
	}
	// The allowlisted click approves and the command completes.
	recorder = discordCall(t, config, privateKey,
		discordButtonPayload(discordTestUser, "codecelot:approve:"+approvalID))
	if !strings.Contains(recorder.Body.String(), "Approved by") {
		t.Fatalf("approve click: %s", recorder.Body.String())
	}
	reply := fake.waitFor(t, http.MethodPatch, "/messages/@original")
	if content, _ := reply.Body["content"].(string); !strings.Contains(content, "checkpoints") {
		t.Fatalf("status reply after approval: %q", content)
	}
	// A second click finds nothing waiting.
	recorder = discordCall(t, config, privateKey,
		discordButtonPayload(discordTestUser, "codecelot:deny:"+approvalID))
	if !strings.Contains(recorder.Body.String(), "already decided") {
		t.Fatalf("second click: %s", recorder.Body.String())
	}
}

func TestDiscordMCPApprovalChannel(t *testing.T) {
	config, fake, privateKey, project := discordFixture(t)
	// Destructive defaults to ask. Headless alone would refuse; with
	// Discord paired, the MCP call posts buttons and waits.
	type outcome struct {
		result readToolResult
		err    error
	}
	done := make(chan outcome, 1)
	go func() {
		result, err := config.executeAgentTool(context.Background(), "demo",
			"delete_file", map[string]any{"path": "main.js"})
		done <- outcome{result, err}
	}()
	prompt := fake.waitFor(t, http.MethodPost, "/channels/"+discordTestChan+"/messages")
	if prompt.Auth != "Bot "+config.discordToken {
		t.Fatalf("approval post auth: %q", prompt.Auth)
	}
	if !strings.Contains(prompt.Raw, "delete_file") ||
		!strings.Contains(prompt.Raw, "codecelot:deny:") {
		t.Fatalf("channel prompt: %s", prompt.Raw)
	}
	var approvalID string
	for _, part := range strings.Split(prompt.Raw, "codecelot:deny:") {
		if len(part) > 1 && part[0] >= '0' && part[0] <= '9' {
			approvalID = strings.SplitN(part, `"`, 2)[0]
		}
	}
	// Deny first: the file survives and the call reports the denial.
	discordCall(t, config, privateKey,
		discordButtonPayload(discordTestUser, "codecelot:deny:"+approvalID))
	select {
	case got := <-done:
		if got.err == nil || !strings.Contains(got.err.Error(), "denied") {
			t.Fatalf("denied delete: %+v", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("MCP call never returned after deny")
	}
	if _, err := os.Stat(filepath.Join(project, "main.js")); err != nil {
		t.Fatalf("denied delete removed the file: %v", err)
	}
	// Approve the retry: checkpoint first, then the delete lands.
	go func() {
		result, err := config.executeAgentTool(context.Background(), "demo",
			"delete_file", map[string]any{"path": "main.js"})
		done <- outcome{result, err}
	}()
	deadline := time.Now().Add(3 * time.Second)
	for fake.count(http.MethodPost, "/channels/"+discordTestChan+"/messages") < 2 &&
		time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	// The newest prompt carries the new approval id.
	fake.mu.Lock()
	latest := fake.requests[len(fake.requests)-1]
	fake.mu.Unlock()
	approvalID = ""
	for _, part := range strings.Split(latest.Raw, "codecelot:approve:") {
		if len(part) > 1 && part[0] >= '0' && part[0] <= '9' {
			approvalID = strings.SplitN(part, `"`, 2)[0]
		}
	}
	if approvalID == "" {
		t.Fatalf("no second approval prompt: %s", latest.Raw)
	}
	discordCall(t, config, privateKey,
		discordButtonPayload(discordTestUser, "codecelot:approve:"+approvalID))
	select {
	case got := <-done:
		if got.err != nil {
			t.Fatalf("approved delete: %v", got.err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("MCP call never returned after approve")
	}
	if _, err := os.Stat(filepath.Join(project, "main.js")); !os.IsNotExist(err) {
		t.Fatalf("approved delete left the file: %v", err)
	}
}

func TestDiscordRegisterCommands(t *testing.T) {
	config, fake, _, _ := discordFixture(t)
	if err := config.registerDiscordCommands(context.Background()); err != nil {
		t.Fatal(err)
	}
	request := fake.waitFor(t, http.MethodPut, "/guilds/"+discordTestGuild+"/commands")
	if request.Auth != "Bot "+config.discordToken {
		t.Fatalf("registration auth: %q", request.Auth)
	}
	for _, want := range []string{
		`"name":"codecelot"`, `"name":"status"`, `"name":"files"`,
		`"name":"search"`, `"name":"tests"`, `"name":"verify"`,
		`"name":"git"`, `"name":"approvals"`, `"name":"help"`, `"name":"ask"`, `"name":"prompt"`,
	} {
		if !strings.Contains(request.Raw, want) {
			t.Fatalf("registration missing %s: %s", want, request.Raw)
		}
	}
	if strings.Contains(request.Raw, config.discordToken) {
		t.Fatal("bot token leaked into the command payload")
	}
}

func TestDiscordResultFormattingConcise(t *testing.T) {
	matches := []map[string]any{}
	for index := 0; index < 40; index++ {
		matches = append(matches, map[string]any{
			"file": "main.js", "line": index + 1,
			"text": strings.Repeat("x", 300),
		})
	}
	content := formatDiscordResult("demo", readToolResult{
		Tool: "search_code", Status: "failed",
		Summary: strings.Repeat("long summary ", 200),
		Data:    map[string]any{"matches": matches, "stderr": strings.Repeat("boom\n", 400)},
	})
	if len([]rune(content)) > discordContentLimit {
		t.Fatalf("formatted reply %d runes over limit", len([]rune(content)))
	}
	if !strings.HasPrefix(content, "❌") {
		t.Fatalf("failed verdict icon: %q", content[:20])
	}
}

// Compose must interpolate for normal/agent builds with no secrets
// set: required-variable syntax anywhere breaks those builds, so
// headless/Discord secrets default empty and the servers themselves
// refuse to start without them.
func TestComposeSecretsOptionalForNormalBuilds(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "compose.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if strings.Contains(text, ":?") {
		t.Fatal("compose.yaml uses required-variable interpolation; normal builds would need headless/Discord secrets")
	}
	for _, want := range []string{
		"CODECELOT_MCP_TOKEN: ${CODECELOT_MCP_TOKEN:-}",
		"CODECELOT_DISCORD_TOKEN: ${CODECELOT_DISCORD_TOKEN:-}",
		`profiles: ["discord"]`,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("compose.yaml missing %q", want)
		}
	}
}

func TestDiscordAskRunsConfiguredAgentAndSharesChatLog(t *testing.T) {
	config, fake, privateKey, _ := discordFixture(t)
	var providerSaw string
	provider := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		raw := make([]byte, 0)
		buffer := make([]byte, 4096)
		for {
			count, err := request.Body.Read(buffer)
			raw = append(raw, buffer[:count]...)
			if err != nil {
				break
			}
		}
		providerSaw = string(raw)
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"choices":[{"message":{"content":"Hello from the agent."}}]}`))
	}))
	defer provider.Close()
	if err := config.saveProviders([]storedProvider{{
		ID: "fake", Name: "Fake", Kind: "direct-api",
		BaseURL: provider.URL + "/v1", Model: "m", APIKey: "test-key-value", Local: true,
	}}); err != nil {
		t.Fatal(err)
	}
	recorder := discordCall(t, config, privateKey,
		discordCommandPayload(discordTestUser, "ask", map[string]string{"prompt": "say hello"}))
	if !strings.Contains(recorder.Body.String(), `"type":5`) {
		t.Fatalf("ask must defer: %s", recorder.Body.String())
	}
	reply := fake.waitFor(t, http.MethodPatch, "/messages/@original")
	content, _ := reply.Body["content"].(string)
	if !strings.Contains(content, "Hello from the agent.") {
		t.Fatalf("ask reply: %q", content)
	}
	if !strings.Contains(providerSaw, "say hello") {
		t.Fatalf("provider never saw the prompt: %s", providerSaw)
	}
	entries := config.chatLogFor("demo")
	if len(entries) != 2 || entries[0].Role != "user" || entries[0].Source != "discord" ||
		entries[1].Role != "assistant" || !strings.Contains(entries[1].Text, "Hello from the agent.") {
		t.Fatalf("shared chat log: %+v", entries)
	}
	// The editor reads the same log over its API.
	request := httptest.NewRequest(http.MethodGet, "/api/chat-log?project=demo", nil)
	logRecorder := httptest.NewRecorder()
	newHandler(config).ServeHTTP(logRecorder, request)
	if !strings.Contains(logRecorder.Body.String(), "say hello") {
		t.Fatalf("chat-log API: %s", logRecorder.Body.String())
	}
}

func TestDiscordAskWithoutProviderExplainsSetup(t *testing.T) {
	config, fake, privateKey, _ := discordFixture(t)
	recorder := discordCall(t, config, privateKey,
		discordCommandPayload(discordTestUser, "ask", map[string]string{"prompt": "hi"}))
	if !strings.Contains(recorder.Body.String(), `"type":5`) {
		t.Fatalf("ask must defer: %s", recorder.Body.String())
	}
	reply := fake.waitFor(t, http.MethodPatch, "/messages/@original")
	content, _ := reply.Body["content"].(string)
	if !strings.Contains(content, "no agent configured") {
		t.Fatalf("ask without provider: %q", content)
	}
}

func TestDiscordProviderSelectionByName(t *testing.T) {
	config, _, _, _ := discordFixture(t)
	if err := config.saveProviders([]storedProvider{
		{ID: "custom-1", Name: "APIMODELS", Kind: "direct-api", Model: "m"},
		{ID: "gemini", Name: "Gemini", Kind: "direct-api", Model: "g"},
	}); err != nil {
		t.Fatal(err)
	}
	// The Settings name, any case, selects the provider.
	for _, wanted := range []string{"APIMODELS", "apimodels", " ApiModels ", "custom-1"} {
		config.discordProviderID = wanted
		provider, err := config.discordAgentProvider()
		if err != nil || provider.ID != "custom-1" {
			t.Fatalf("providerId %q: %+v, %v", wanted, provider, err)
		}
	}
	// Unknown value names the configured providers.
	config.discordProviderID = "nope"
	_, err := config.discordAgentProvider()
	if err == nil || !strings.Contains(err.Error(), `"nope"`) ||
		!strings.Contains(err.Error(), "APIMODELS") || !strings.Contains(err.Error(), "Gemini") {
		t.Fatalf("unknown provider error: %v", err)
	}
}

func TestChunkDiscordText(t *testing.T) {
	chunks := chunkDiscordText(strings.Repeat("line of text\n", 400))
	if len(chunks) < 2 {
		t.Fatalf("expected chunks, got %d", len(chunks))
	}
	for _, chunk := range chunks {
		if len([]rune(chunk)) > discordContentLimit {
			t.Fatalf("chunk %d runes over limit", len([]rune(chunk)))
		}
	}
}
