package main

// Discord integration, paired with headless MCP mode in one process.
// Discord is the human surface headless mode lacks: concise slash
// commands run the same agent tools, and "ask" permissions post
// Approve/Deny buttons instead of refusing for nobody to answer.
// Interactions arrive over HTTPS (no gateway websocket, no message
// reading, no message-content intent); every request is Ed25519
// signature-checked, and only allowlisted Discord users may command
// or approve. The bot token comes from the environment or the
// gitignored headless/config.json and is never logged, stored in a project, or echoed in an error.

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	discordInteractionPing    = 1
	discordInteractionCommand = 2
	discordInteractionButton  = 3

	discordCallbackPong     = 1
	discordCallbackMessage  = 4
	discordCallbackDeferred = 5
	discordCallbackUpdate   = 7

	discordFlagEphemeral = 64
	// Discord caps message content at 2000 characters; stay under it
	// with room for the heading lines.
	discordContentLimit = 1800
)

// approvalNotifier posts one pending approval somewhere a human can
// answer it. The Discord command path puts it in context; MCP calls
// fall back to the configured approval channel.
type approvalNotifier func(ctx context.Context, request *approvalRequest) error

type approvalNotifierKey struct{}

func withApprovalNotifier(ctx context.Context, notify approvalNotifier) context.Context {
	return context.WithValue(ctx, approvalNotifierKey{}, notify)
}

func approvalNotifierFromContext(ctx context.Context) approvalNotifier {
	notify, _ := ctx.Value(approvalNotifierKey{}).(approvalNotifier)
	return notify
}

// discordFromEnv reads Discord settings from the environment where
// set; empty variables leave config-file values alone. Nothing is required
// until Discord mode (or command registration) is switched on;
// validateDiscord enforces the set then, fail-closed.
func (config *serverConfig) discordFromEnv() error {
	if value := os.Getenv("CODECELOT_DISCORD"); value == "1" || strings.EqualFold(value, "true") {
		config.discord = true
		config.headless = true
	}
	if value := strings.TrimSpace(os.Getenv("CODECELOT_DISCORD_TOKEN")); value != "" {
		config.discordToken = value
	}
	if value := strings.TrimSpace(os.Getenv("CODECELOT_DISCORD_APPLICATION_ID")); value != "" {
		config.discordApplicationID = value
	}
	if value := strings.TrimSpace(os.Getenv("CODECELOT_DISCORD_GUILD_ID")); value != "" {
		config.discordGuildID = value
	}
	if value := strings.TrimSpace(os.Getenv("CODECELOT_DISCORD_APPROVAL_CHANNEL_ID")); value != "" {
		config.discordApprovalChannelID = value
	}
	if key := strings.TrimSpace(os.Getenv("CODECELOT_DISCORD_PUBLIC_KEY")); key != "" {
		decoded, err := hex.DecodeString(key)
		if err != nil || len(decoded) != ed25519.PublicKeySize {
			return errors.New("CODECELOT_DISCORD_PUBLIC_KEY must be the 64-character hex public key from the Discord developer portal")
		}
		config.discordPublicKey = decoded
	}
	var err error
	if value := os.Getenv("CODECELOT_DISCORD_ALLOWED_USERS"); value != "" {
		if config.discordAllowedUsers, err = parseDiscordIDList("CODECELOT_DISCORD_ALLOWED_USERS", value); err != nil {
			return err
		}
	}
	if value := os.Getenv("CODECELOT_DISCORD_ALLOWED_GUILDS"); value != "" {
		if config.discordAllowedGuilds, err = parseDiscordIDList("CODECELOT_DISCORD_ALLOWED_GUILDS", value); err != nil {
			return err
		}
	}
	if value := os.Getenv("CODECELOT_DISCORD_ALLOWED_CHANNELS"); value != "" {
		if config.discordAllowedChannels, err = parseDiscordIDList("CODECELOT_DISCORD_ALLOWED_CHANNELS", value); err != nil {
			return err
		}
	}
	if config.discordGuildID != "" {
		// One named guild is also the only guild commands answer in,
		// unless the operator listed guilds explicitly.
		if len(config.discordAllowedGuilds) == 0 {
			config.discordAllowedGuilds = map[string]bool{config.discordGuildID: true}
		}
	}
	if value := strings.TrimSpace(os.Getenv("CODECELOT_DISCORD_PROVIDER_ID")); value != "" {
		config.discordProviderID = value
	}
	if value := strings.TrimSpace(os.Getenv("CODECELOT_DISCORD_MODEL")); value != "" {
		config.discordModel = value
	}
	if value := strings.TrimSpace(os.Getenv("CODECELOT_DISCORD_API_BASE")); value != "" {
		config.discordAPIBase = strings.TrimRight(value, "/")
	}
	if config.discordAPIBase == "" {
		config.discordAPIBase = "https://discord.com/api/v10"
	}
	return nil
}

// parseDiscordIDList reads a comma list of Discord snowflake ids.
func parseDiscordIDList(name, text string) (map[string]bool, error) {
	ids := map[string]bool{}
	for _, entry := range strings.Split(text, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if !validDiscordID(entry) {
			return nil, fmt.Errorf("%s entries must be numeric Discord ids", name)
		}
		ids[entry] = true
	}
	return ids, nil
}

func validDiscordID(id string) bool {
	if len(id) < 5 || len(id) > 25 {
		return false
	}
	for _, character := range id {
		if character < '0' || character > '9' {
			return false
		}
	}
	return true
}

// validateDiscordRegistration checks what command registration needs:
// the bot token and application id from the environment.
func (config serverConfig) validateDiscordRegistration() error {
	if config.discordToken == "" || strings.ContainsAny(config.discordToken, " \t\r\n") {
		return errors.New("discord token must be set (CODECELOT_DISCORD_TOKEN or discord.token in headless/config.json, never in a project file)")
	}
	if !validDiscordID(config.discordApplicationID) {
		return errors.New("CODECELOT_DISCORD_APPLICATION_ID must be the numeric application id from the Discord developer portal")
	}
	if config.discordGuildID != "" && !validDiscordID(config.discordGuildID) {
		return errors.New("CODECELOT_DISCORD_GUILD_ID must be a numeric Discord server id")
	}
	parsed, err := url.Parse(config.discordAPIBase)
	if err != nil || parsed.Host == "" || parsed.User != nil ||
		parsed.RawQuery != "" || parsed.Fragment != "" {
		return errors.New("CODECELOT_DISCORD_API_BASE must be a plain https API address")
	}
	if parsed.Scheme != "https" &&
		!(parsed.Scheme == "http" && isLoopbackHost(parsed.Hostname())) {
		return errors.New("CODECELOT_DISCORD_API_BASE must use https (http only for a loopback test server)")
	}
	return nil
}

func isLoopbackHost(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

// validateDiscord refuses an unsafe Discord setup at startup, plainly:
// no token, no public key, or no allowlisted user means no bot.
func (config serverConfig) validateDiscord() error {
	if err := config.validateDiscordRegistration(); err != nil {
		return err
	}
	if len(config.discordPublicKey) != ed25519.PublicKeySize {
		return errors.New("CODECELOT_DISCORD_PUBLIC_KEY must hold the application's public key so interaction signatures can be checked")
	}
	if len(config.discordAllowedUsers) == 0 {
		return errors.New("CODECELOT_DISCORD_ALLOWED_USERS must list at least one Discord user id; without an allowlist anyone in the server could run tools")
	}
	if config.discordApprovalChannelID != "" && !validDiscordID(config.discordApprovalChannelID) {
		return errors.New("CODECELOT_DISCORD_APPROVAL_CHANNEL_ID must be a numeric Discord channel id")
	}
	return nil
}

// discordAPI calls the Discord REST API. Errors name the operation and
// status only: never the URL (interaction tokens ride in it) and
// never the bot token.
func (config serverConfig) discordAPI(ctx context.Context, operation, method, path string, body any, useBotToken bool) error {
	encoded, err := json.Marshal(body)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, method, config.discordAPIBase+path, bytes.NewReader(encoded))
	if err != nil {
		return fmt.Errorf("Discord %s could not be prepared", operation)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "Codecelot (headless MCP + Discord, 0.0.1)")
	if useBotToken {
		request.Header.Set("Authorization", "Bot "+config.discordToken)
	}
	client := config.discordHTTPClient
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	response, err := client.Do(request)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
			return fmt.Errorf("Discord %s timed out", operation)
		}
		return fmt.Errorf("Discord %s could not reach Discord", operation)
	}
	defer response.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(response.Body, 64<<10))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var problem struct {
			Message string `json:"message"`
		}
		_ = json.Unmarshal(data, &problem)
		if problem.Message != "" {
			return fmt.Errorf("Discord %s failed (%d): %s",
				operation, response.StatusCode, capDiscordText(problem.Message, 300))
		}
		return fmt.Errorf("Discord %s failed (%d)", operation, response.StatusCode)
	}
	return nil
}

// capDiscordText trims to a rune limit with an ellipsis, so a long
// summary can never push a reply past Discord's content cap.
func capDiscordText(text string, limit int) string {
	if utf8.RuneCountInString(text) <= limit {
		return text
	}
	runes := []rune(text)
	return string(runes[:limit-1]) + "…"
}

// discordMessage builds one message payload. Mentions never ping:
// tool output is data, not a way to @everyone.
func discordMessage(content string, components []map[string]any) map[string]any {
	message := map[string]any{
		"content":          capDiscordText(content, discordContentLimit),
		"allowed_mentions": map[string]any{"parse": []string{}},
	}
	if components != nil {
		message["components"] = components
	}
	return message
}

// discordApprovalMessage is the concise Approve/Deny prompt for one
// pending permission request.
func discordApprovalMessage(request *approvalRequest) map[string]any {
	var out strings.Builder
	fmt.Fprintf(&out, "⏸️ Approval needed — `%s` · %s (%s)\n%s",
		request.Project, request.Tool, request.Class,
		strings.ReplaceAll(capDiscordText(request.Summary, 500), "`", "'"))
	if request.Detail != "" {
		fmt.Fprintf(&out, "\n%s", strings.ReplaceAll(capDiscordText(request.Detail, 500), "`", "'"))
	}
	if request.Diff != "" {
		diff := strings.ReplaceAll(capDiscordText(request.Diff, 700), "```", "``\u200b`")
		fmt.Fprintf(&out, "\n```diff\n%s\n```", diff)
	}
	buttons := []map[string]any{{
		"type": 1,
		"components": []map[string]any{
			{"type": 2, "style": 3, "label": "Approve",
				"custom_id": fmt.Sprintf("codecelot:approve:%d", request.ID)},
			{"type": 2, "style": 4, "label": "Deny",
				"custom_id": fmt.Sprintf("codecelot:deny:%d", request.ID)},
		},
	}}
	return discordMessage(out.String(), buttons)
}

// postDiscordApproval sends an MCP call's approval prompt to the
// configured channel with the bot token.
func (config serverConfig) postDiscordApproval(ctx context.Context, request *approvalRequest) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	return config.discordAPI(ctx, "approval post", http.MethodPost,
		"/channels/"+config.discordApprovalChannelID+"/messages",
		discordApprovalMessage(request), true)
}

// --- slash commands ---------------------------------------------------------

func discordStringOption(name, description string, required bool) map[string]any {
	return map[string]any{
		"name": name, "description": description,
		"type": 3, "required": required,
	}
}

func discordSubcommand(name, description string, options ...map[string]any) map[string]any {
	sub := map[string]any{"name": name, "description": description, "type": 1}
	if len(options) > 0 {
		sub["options"] = options
	}
	return sub
}

// discordCommandDefinitions is the one /codecelot command tree.
// Concise on purpose: status and checks, not a second editor.
func discordCommandDefinitions() []map[string]any {
	project := discordStringOption("project", "Project folder (default: CODECELOT_PROJECT)", false)
	return []map[string]any{{
		"name":        "codecelot",
		"description": "Codecelot agent chat, status, checks, and approvals",
		"type":        1,
		"options": []map[string]any{
			discordSubcommand("ask", "Chat with the configured agent, like the editor chat",
				discordStringOption("prompt", "What to ask the agent", true), project),
			discordSubcommand("status", "Processes and checkpoints", project),
			discordSubcommand("files", "List project files", project,
				discordStringOption("folder", "Folder to list", false)),
			discordSubcommand("search", "Search project code",
				discordStringOption("query", "Literal text to find", true), project),
			discordSubcommand("tests", "Run the project's native test suite", project),
			discordSubcommand("verify", "Health + CRUD smoke for a running app",
				discordStringOption("url", "Localhost app URL", true), project),
			discordSubcommand("git", "Git status", project),
			discordSubcommand("approvals", "Pending approval requests"),
			discordSubcommand("help", "What these commands do"),
		},
	}}
}

// registerDiscordCommands publishes the slash commands: guild-scoped
// when a guild id is set (instant), global otherwise. One-shot, run
// by the operator with -discord-register-commands.
func (config serverConfig) registerDiscordCommands(ctx context.Context) error {
	path := "/applications/" + config.discordApplicationID + "/commands"
	if config.discordGuildID != "" {
		path = "/applications/" + config.discordApplicationID +
			"/guilds/" + config.discordGuildID + "/commands"
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	return config.discordAPI(ctx, "command registration", http.MethodPut,
		path, discordCommandDefinitions(), true)
}

// --- interactions -----------------------------------------------------------

type discordUser struct {
	ID string `json:"id"`
}

type discordOption struct {
	Name    string          `json:"name"`
	Type    int             `json:"type"`
	Value   any             `json:"value"`
	Options []discordOption `json:"options"`
}

type discordInteraction struct {
	ID            string `json:"id"`
	ApplicationID string `json:"application_id"`
	Type          int    `json:"type"`
	GuildID       string `json:"guild_id"`
	ChannelID     string `json:"channel_id"`
	Token         string `json:"token"`
	Member        *struct {
		User discordUser `json:"user"`
	} `json:"member"`
	User *discordUser `json:"user"`
	Data struct {
		Name     string          `json:"name"`
		CustomID string          `json:"custom_id"`
		Options  []discordOption `json:"options"`
	} `json:"data"`
}

func (interaction discordInteraction) userID() string {
	if interaction.Member != nil && interaction.Member.User.ID != "" {
		return interaction.Member.User.ID
	}
	if interaction.User != nil {
		return interaction.User.ID
	}
	return ""
}

// authorizeDiscord is fail-closed: allowlisted user, and allowlisted
// guild/channel when those lists are set.
func (config serverConfig) authorizeDiscord(interaction discordInteraction) (string, bool) {
	user := interaction.userID()
	if user == "" || !config.discordAllowedUsers[user] {
		return user, false
	}
	if len(config.discordAllowedGuilds) > 0 && !config.discordAllowedGuilds[interaction.GuildID] {
		return user, false
	}
	if len(config.discordAllowedChannels) > 0 && !config.discordAllowedChannels[interaction.ChannelID] {
		return user, false
	}
	return user, true
}

// verifyDiscordSignature checks Discord's Ed25519 signature over
// timestamp+body, with a freshness window against replays.
func (config serverConfig) verifyDiscordSignature(timestamp, signatureHex string, body []byte) bool {
	signature, err := hex.DecodeString(signatureHex)
	if err != nil || len(signature) != ed25519.SignatureSize {
		return false
	}
	seconds, err := strconv.ParseInt(timestamp, 10, 64)
	if err != nil {
		return false
	}
	age := time.Since(time.Unix(seconds, 0))
	if age < -10*time.Minute || age > 10*time.Minute {
		return false
	}
	message := append([]byte(timestamp), body...)
	return ed25519.Verify(ed25519.PublicKey(config.discordPublicKey), message, signature)
}

func discordEphemeral(content string) map[string]any {
	message := discordMessage(content, nil)
	message["flags"] = discordFlagEphemeral
	return map[string]any{"type": discordCallbackMessage, "data": message}
}

// handleDiscordInteraction is POST /discord/interactions: Discord
// calls it for slash commands and button clicks. Point the app's
// Interactions Endpoint URL here (through your HTTPS proxy/tunnel).
func (config serverConfig) handleDiscordInteraction(response http.ResponseWriter, request *http.Request) {
	body, err := io.ReadAll(io.LimitReader(request.Body, 1<<20))
	if err != nil {
		writeError(response, http.StatusBadRequest, errors.New("could not read interaction"))
		return
	}
	if !config.verifyDiscordSignature(
		request.Header.Get("X-Signature-Timestamp"),
		request.Header.Get("X-Signature-Ed25519"), body) {
		writeError(response, http.StatusUnauthorized, errors.New("bad interaction signature"))
		return
	}
	var interaction discordInteraction
	if json.Unmarshal(body, &interaction) != nil {
		writeError(response, http.StatusBadRequest, errors.New("bad interaction payload"))
		return
	}
	if interaction.Type == discordInteractionPing {
		writeJSON(response, http.StatusOK, map[string]any{"type": discordCallbackPong})
		return
	}
	if _, allowed := config.authorizeDiscord(interaction); !allowed {
		writeJSON(response, http.StatusOK, discordEphemeral(
			"Not allowed: this Codecelot bot only answers its allowlisted users."))
		return
	}
	switch interaction.Type {
	case discordInteractionCommand:
		writeJSON(response, http.StatusOK, config.handleDiscordCommand(interaction))
	case discordInteractionButton:
		writeJSON(response, http.StatusOK, config.handleDiscordButton(interaction))
	default:
		writeJSON(response, http.StatusOK, discordEphemeral("Unsupported interaction."))
	}
}

const discordHelp = "Codecelot commands (replies are private to you):\n" +
	"`/codecelot ask prompt` chat with the configured agent (it can edit under the permission table; ask-permissions post Approve/Deny buttons) · " +
	"`/codecelot status` processes + checkpoints · `files` list files · " +
	"`search query` find code · `tests` native suite · `verify url` app smoke · " +
	"`git` status · `approvals` pending requests.\n" +
	"Each takes an optional `project`. Ask-permissions post Approve/Deny buttons here."

// handleDiscordCommand answers one slash command. Tool commands defer
// (Discord wants a reply in 3 seconds; tests take longer) and edit
// the deferred reply when the tool finishes.
func (config serverConfig) handleDiscordCommand(interaction discordInteraction) map[string]any {
	if interaction.Data.Name != "codecelot" {
		return discordEphemeral("Unknown command.")
	}
	subcommand := ""
	options := map[string]string{}
	if len(interaction.Data.Options) > 0 {
		first := interaction.Data.Options[0]
		subcommand = first.Name
		for _, option := range first.Options {
			if text, ok := option.Value.(string); ok {
				options[option.Name] = text
			}
		}
	}
	switch subcommand {
	case "", "help":
		return discordEphemeral(discordHelp)
	case "approvals":
		return discordEphemeral(config.discordApprovalsText())
	}
	project := options["project"]
	if project == "" {
		project = config.defaultProject
	}
	var tool string
	args := map[string]any{}
	switch subcommand {
	case "ask":
		tool = "ask" // handled below, not a tool call
	case "status":
		tool = "project_status"
	case "files":
		tool = "list_files"
		args["path"] = options["folder"]
		args["limit"] = float64(50)
	case "search":
		tool = "search_code"
		args["query"] = options["query"]
		args["limit"] = float64(20)
		if options["query"] == "" {
			return discordEphemeral("`search` needs a query.")
		}
	case "tests":
		tool = "run_native_tests"
	case "verify":
		tool = "verify_app"
		args["url"] = options["url"]
		if options["url"] == "" {
			return discordEphemeral("`verify` needs a localhost app URL.")
		}
	case "git":
		tool = "git_status"
	default:
		return discordEphemeral("Unknown subcommand. " + discordHelp)
	}
	if project == "" {
		return discordEphemeral("No project named: pass `project`, or set CODECELOT_PROJECT.")
	}
	if subcommand == "ask" {
		if strings.TrimSpace(options["prompt"]) == "" {
			return discordEphemeral("`ask` needs a prompt.")
		}
		go config.runDiscordAsk(interaction, project, strings.TrimSpace(options["prompt"]))
		return map[string]any{
			"type": discordCallbackDeferred,
			"data": map[string]any{"flags": discordFlagEphemeral},
		}
	}
	go config.runDiscordToolCommand(interaction, project, tool, args)
	return map[string]any{
		"type": discordCallbackDeferred,
		"data": map[string]any{"flags": discordFlagEphemeral},
	}
}

// runDiscordToolCommand executes one deferred command through the
// same tool boundary as MCP, then edits the reply with a concise
// result. An ask permission posts its buttons as a private follow-up.
func (config serverConfig) runDiscordToolCommand(interaction discordInteraction, project, tool string, args map[string]any) {
	content := func() (text string) {
		defer func() {
			if recovered := recover(); recovered != nil {
				log.Printf("discord: %s command panicked: %v", tool, recovered)
				text = "❌ " + tool + " failed inside Codecelot; check the server log."
			}
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 14*time.Minute)
		defer cancel()
		ctx = withApprovalNotifier(ctx, func(ctx context.Context, request *approvalRequest) error {
			message := discordApprovalMessage(request)
			message["flags"] = discordFlagEphemeral
			return config.discordAPI(ctx, "approval prompt", http.MethodPost,
				"/webhooks/"+interaction.ApplicationID+"/"+interaction.Token,
				message, false)
		})
		result, err := config.executeAgentTool(ctx, project, tool, args)
		if err != nil {
			return "❌ `" + project + "` · " + tool + "\n" + capDiscordText(err.Error(), 1200)
		}
		return formatDiscordResult(project, result)
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	err := config.discordAPI(ctx, "command reply", http.MethodPatch,
		"/webhooks/"+interaction.ApplicationID+"/"+interaction.Token+"/messages/@original",
		discordMessage(content, nil), false)
	if err != nil {
		log.Printf("discord: could not deliver %s reply: %v", tool, err)
	}
}

// formatDiscordResult is the concise reply shape: verdict line,
// summary, then at most a short list. Never a raw JSON dump.
func formatDiscordResult(project string, result readToolResult) string {
	icon := "✅"
	if result.Status == "failed" {
		icon = "❌"
	} else if result.Status == "unchecked" {
		icon = "⚠️"
	}
	var out strings.Builder
	fmt.Fprintf(&out, "%s `%s` · %s\n%s", icon, project, result.Tool,
		capDiscordText(result.Summary, 900))
	if result.Plan != "" {
		fmt.Fprintf(&out, "\n%s", capDiscordText(result.Plan, 300))
	}
	data, _ := result.Data.(map[string]any)
	if entries, ok := data["entries"].([]map[string]any); ok {
		for index, entry := range entries {
			if index >= 15 {
				fmt.Fprintf(&out, "\n… and %d more", len(entries)-15)
				break
			}
			fmt.Fprintf(&out, "\n`%s`", entry["path"])
		}
	}
	if matches, ok := data["matches"].([]map[string]any); ok {
		for index, match := range matches {
			if index >= 10 {
				fmt.Fprintf(&out, "\n… and %d more", len(matches)-10)
				break
			}
			fmt.Fprintf(&out, "\n`%s:%v` %s", match["file"], match["line"],
				capDiscordText(fmt.Sprint(match["text"]), 120))
		}
	}
	if result.Status == "failed" {
		for _, key := range []string{"stderr", "stdout"} {
			if tail, ok := data[key].(string); ok && strings.TrimSpace(tail) != "" {
				fmt.Fprintf(&out, "\n```\n%s\n```",
					strings.ReplaceAll(capDiscordText(strings.TrimSpace(tail), 600), "```", "``\u200b`"))
				break
			}
		}
	}
	return capDiscordText(out.String(), discordContentLimit)
}

// discordApprovalsText lists pending requests, one line each.
func (config serverConfig) discordApprovalsText() string {
	agentToolState.mu.Lock()
	pending := []*approvalRequest{}
	for _, item := range agentToolState.approvals {
		pending = append(pending, item)
	}
	agentToolState.mu.Unlock()
	if len(pending) == 0 {
		return "No approvals waiting."
	}
	sort.Slice(pending, func(left, right int) bool { return pending[left].ID < pending[right].ID })
	lines := []string{fmt.Sprintf("%d approval(s) waiting:", len(pending))}
	for _, item := range pending {
		lines = append(lines, fmt.Sprintf("`#%d` `%s` · %s (%s) — %s",
			item.ID, item.Project, item.Tool, item.Class,
			capDiscordText(item.Summary, 160)))
	}
	return capDiscordText(strings.Join(lines, "\n"), discordContentLimit)
}

// handleDiscordButton answers an Approve/Deny click. Only allowlisted
// users reach here (authorizeDiscord ran first); the first decision
// wins and the prompt message is updated to say who decided.
func (config serverConfig) handleDiscordButton(interaction discordInteraction) map[string]any {
	rest, isApprove := strings.CutPrefix(interaction.Data.CustomID, "codecelot:approve:")
	if !isApprove {
		var isDeny bool
		rest, isDeny = strings.CutPrefix(interaction.Data.CustomID, "codecelot:deny:")
		if !isDeny {
			return discordEphemeral("Unknown button.")
		}
	}
	id, err := strconv.ParseInt(rest, 10, 64)
	if err != nil {
		return discordEphemeral("Unknown approval.")
	}
	pending, found := getApproval(id)
	if !found {
		return discordEphemeral("That approval was already decided or expired.")
	}
	decision := "deny"
	verb := "Denied"
	if isApprove {
		decision = "allow_once"
		verb = "Approved"
	}
	if !decideApproval(id, decision) {
		return discordEphemeral("That approval was already decided or expired.")
	}
	content := fmt.Sprintf("%s by <@%s> — `%s` · %s (%s)\n%s",
		verb, interaction.userID(), pending.Project, pending.Tool, pending.Class,
		capDiscordText(pending.Summary, 500))
	return map[string]any{
		"type": discordCallbackUpdate,
		"data": discordMessage(content, []map[string]any{}),
	}
}

// --- agent chat ---------------------------------------------------------------

// One ask turn per project at a time: two Discord prompts racing the
// same project would interleave edits and plan state.
var discordAskLocks sync.Map // project -> *sync.Mutex

func discordAskLock(project string) *sync.Mutex {
	lock, _ := discordAskLocks.LoadOrStore(project, &sync.Mutex{})
	return lock.(*sync.Mutex)
}

// discordAgentProvider picks the agent for ask: the configured
// provider when set, else the first configured provider with a
// model. Providers live in the shared config folder, so this is the
// same agent the editor Settings show. The config value may be the
// provider's internal id or its Settings name (case-insensitive),
// because the name is what the user sees and can copy.
func (config serverConfig) discordAgentProvider() (storedProvider, error) {
	providers, err := config.loadProviders()
	if err != nil {
		return storedProvider{}, err
	}
	if wanted := strings.TrimSpace(config.discordProviderID); wanted != "" {
		for _, provider := range providers {
			if provider.ID == wanted {
				return provider, nil
			}
		}
		for _, provider := range providers {
			if strings.EqualFold(strings.TrimSpace(provider.Name), wanted) {
				return provider, nil
			}
		}
		if len(providers) == 0 {
			return storedProvider{}, fmt.Errorf("provider %q not found: no providers are configured yet; add one in the editor Settings, then ask again", wanted)
		}
		names := make([]string, 0, len(providers))
		for _, provider := range providers {
			names = append(names, provider.Name)
		}
		return storedProvider{}, fmt.Errorf("provider %q not found; configured providers: %s. Set discord.providerId in headless/config.json to one of those names, or leave it empty to use the first one", wanted, strings.Join(names, ", "))
	}
	for _, provider := range providers {
		if provider.Model != "" {
			return provider, nil
		}
	}
	return storedProvider{}, errors.New("no agent configured yet: add a provider in the editor Settings (or set discord.providerId in headless/config.json), then ask again")
}

type discordChatRecorder struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func (recorder *discordChatRecorder) Header() http.Header {
	if recorder.header == nil {
		recorder.header = http.Header{}
	}
	return recorder.header
}
func (recorder *discordChatRecorder) Write(data []byte) (int, error) {
	if recorder.status == 0 {
		recorder.status = http.StatusOK
	}
	return recorder.body.Write(data)
}
func (recorder *discordChatRecorder) WriteHeader(status int) { recorder.status = status }

// runDiscordAsk runs one chat turn through the same handleChat the
// editor uses: same provider, tools, permission table, checkpoints,
// plan and completion gate. Ask-permissions post Approve/Deny
// buttons as private follow-ups. The turn is recorded in the shared
// chat log so an open editor shows it, and the reply is edited into
// the deferred response (extra chunks as follow-ups).
func (config serverConfig) runDiscordAsk(interaction discordInteraction, project, prompt string) {
	reply := func(content string) {
		chunks := chunkDiscordText(content)
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		err := config.discordAPI(ctx, "ask reply", http.MethodPatch,
			"/webhooks/"+interaction.ApplicationID+"/"+interaction.Token+"/messages/@original",
			discordMessage(chunks[0], nil), false)
		if err != nil {
			log.Printf("discord: could not deliver ask reply: %v", err)
			return
		}
		for _, chunk := range chunks[1:] {
			message := discordMessage(chunk, nil)
			message["flags"] = discordFlagEphemeral
			if err := config.discordAPI(ctx, "ask follow-up", http.MethodPost,
				"/webhooks/"+interaction.ApplicationID+"/"+interaction.Token,
				message, false); err != nil {
				log.Printf("discord: could not deliver ask follow-up: %v", err)
				return
			}
		}
	}
	lock := discordAskLock(project)
	if !lock.TryLock() {
		reply("⏳ The agent is already working on `" + project + "` from an earlier ask. Wait for that reply, then ask again.")
		return
	}
	defer lock.Unlock()

	provider, err := config.discordAgentProvider()
	if err != nil {
		reply("❌ " + err.Error())
		return
	}
	config.appendChatLog(project, "user", prompt, "discord")
	messages := []map[string]any{}
	for _, entry := range config.chatLogFor(project) {
		messages = append(messages, map[string]any{"role": entry.Role, "content": entry.Text})
	}
	if len(messages) > 21 {
		messages = messages[len(messages)-21:]
	}
	body, _ := json.Marshal(map[string]any{
		"providerId": provider.ID,
		"model":      config.discordModel,
		"project":    project,
		"task":       "discord",
		"messages":   messages,
		"context":    "Project " + project + " · asked from Discord. An open editor shares this workspace and shows this conversation.",
	})
	ctx, cancel := context.WithTimeout(context.Background(), 14*time.Minute)
	defer cancel()
	ctx = withApprovalNotifier(ctx, func(ctx context.Context, request *approvalRequest) error {
		message := discordApprovalMessage(request)
		message["flags"] = discordFlagEphemeral
		return config.discordAPI(ctx, "approval prompt", http.MethodPost,
			"/webhooks/"+interaction.ApplicationID+"/"+interaction.Token,
			message, false)
	})
	request := (&http.Request{Method: http.MethodPost}).WithContext(ctx)
	request.Body = io.NopCloser(bytes.NewReader(body))
	request.Header = http.Header{"Content-Type": []string{"application/json"}}
	recorder := &discordChatRecorder{}
	func() {
		defer func() {
			if recovered := recover(); recovered != nil {
				log.Printf("discord: ask panicked: %v", recovered)
				recorder.status = http.StatusInternalServerError
				recorder.body.Reset()
				recorder.body.WriteString(`{"error":"the agent turn failed inside Codecelot; check the server log"}`)
			}
		}()
		config.handleChat(recorder, request)
	}()
	var result struct {
		Reply      string     `json:"reply"`
		Proposals  []proposal `json:"proposals"`
		Incomplete bool       `json:"incomplete"`
		Blocked    bool       `json:"blocked"`
		Error      string     `json:"error"`
	}
	_ = json.Unmarshal(recorder.body.Bytes(), &result)
	text := strings.TrimSpace(result.Reply)
	if text == "" {
		text = strings.TrimSpace(result.Error)
	}
	if text == "" {
		text = "The agent returned no reply."
	}
	if len(result.Proposals) > 0 {
		text += fmt.Sprintf("\n\n📝 %d proposal(s) waiting in the editor chat to Accept or Reject.", len(result.Proposals))
	}
	if result.Blocked {
		text = "⛔ Blocked.\n" + text
	} else if result.Incomplete {
		text = "⚠️ Incomplete.\n" + text
	}
	config.appendChatLog(project, "assistant", text, "discord")
	reply(text)
}

// chunkDiscordText splits a long agent reply into Discord-sized
// messages on line boundaries where possible.
func chunkDiscordText(text string) []string {
	if utf8.RuneCountInString(text) <= discordContentLimit {
		return []string{text}
	}
	chunks := []string{}
	for utf8.RuneCountInString(text) > discordContentLimit {
		runes := []rune(text)
		cut := discordContentLimit
		if index := strings.LastIndex(string(runes[:cut]), "\n"); index > cut/2 {
			cut = utf8.RuneCountInString(string(runes[:cut])[:index])
		}
		chunks = append(chunks, strings.TrimSpace(string(runes[:cut])))
		text = strings.TrimSpace(string(runes[cut:]))
	}
	if text != "" {
		chunks = append(chunks, text)
	}
	return chunks
}
