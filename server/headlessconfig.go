package main

// Headless config file: headless/config.json (copy config.example.json).
// One file instead of a long list of flags and environment variables.
// Precedence, lowest to highest: defaults, config file, environment,
// flags. So Docker can still force the container address/workspace
// through the environment while the file holds everything else, and a
// one-off flag still wins. Unknown keys are a startup error: a typo
// must never silently drop a permission or a token.

import (
	"bytes"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// headlessFileConfig mirrors headless/config.example.json. Pointer and
// slice fields distinguish "not set" from an explicit empty value.
// Port and Workspace are read by run_headless.sh on the host (published
// port, folder to mount); the server accepts and ignores Port, and
// uses Workspace only when no environment workspace overrides it.
type headlessFileConfig struct {
	Transport   string            `json:"transport"` // http (default) or stdio
	Address     string            `json:"address"`
	Port        *int              `json:"port"`
	Workspace   string            `json:"workspace"`
	Project     string            `json:"project"`
	MCPToken    string            `json:"mcpToken"`
	Ask         string            `json:"ask"` // deny (default) or allow
	Permissions map[string]string `json:"permissions"`
	Discord     *struct {
		Enabled           bool     `json:"enabled"`
		Port              *int     `json:"port"`
		Token             string   `json:"token"`
		PublicKey         string   `json:"publicKey"`
		ApplicationID     string   `json:"applicationId"`
		GuildID           string   `json:"guildId"`
		ApprovalChannelID string   `json:"approvalChannelId"`
		AllowedUsers      []string `json:"allowedUsers"`
		AllowedGuilds     []string `json:"allowedGuilds"`
		AllowedChannels   []string `json:"allowedChannels"`
	} `json:"discord"`
}

// resolveHeadlessConfigPath accepts a config file or its folder
// (headless/ means headless/config.json).
func resolveHeadlessConfigPath(path string) string {
	if info, err := os.Stat(path); err == nil && info.IsDir() {
		return filepath.Join(path, "config.json")
	}
	return path
}

// loadHeadlessFileConfig reads and validates one config file. A missing
// file is only an error when required (named by -config); the compose
// env pointer is optional so env-only setups keep working.
func loadHeadlessFileConfig(path string, required bool) (*headlessFileConfig, error) {
	path = resolveHeadlessConfigPath(path)
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) && !required {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("headless config %s: %w (copy headless/config.example.json to headless/config.json and edit it)", path, err)
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	var file headlessFileConfig
	if err := decoder.Decode(&file); err != nil {
		return nil, fmt.Errorf("headless config %s: %w", path, err)
	}
	if err := file.validate(path); err != nil {
		return nil, err
	}
	return &file, nil
}

func (file *headlessFileConfig) validate(path string) error {
	if file.Transport != "" && file.Transport != "http" && file.Transport != "stdio" {
		return fmt.Errorf("headless config %s: transport must be http or stdio, not %q", path, file.Transport)
	}
	if ask := strings.ToLower(strings.TrimSpace(file.Ask)); ask != "" && ask != "deny" && ask != "allow" {
		return fmt.Errorf("headless config %s: ask must be deny or allow, not %q", path, file.Ask)
	}
	for class, mode := range file.Permissions {
		if _, known := defaultPermissions()[class]; !known {
			return fmt.Errorf("headless config %s: unknown permission class %q (read, runChecks, write, runProject, destructive)", path, class)
		}
		if !validPermissionMode(mode) {
			return fmt.Errorf("headless config %s: permissions.%s must be allow, ask, or deny, not %q", path, class, mode)
		}
	}
	for _, port := range []*int{file.Port, discordPort(file)} {
		if port != nil && (*port < 1 || *port > 65535) {
			return fmt.Errorf("headless config %s: port must be 1-65535, not %d", path, *port)
		}
	}
	return nil
}

func discordPort(file *headlessFileConfig) *int {
	if file.Discord == nil {
		return nil
	}
	return file.Discord.Port
}

// applyHeadlessFileConfig fills config from the file. Environment and
// flags are applied after this and win where they are set.
func (config *serverConfig) applyHeadlessFileConfig(file *headlessFileConfig) error {
	if file == nil {
		return nil
	}
	config.headless = true
	config.headlessStdio = file.Transport == "stdio"
	if file.Address != "" {
		config.address = file.Address
		config.addressFromFile = true
	}
	if file.Workspace != "" {
		config.workspaceFromFile = file.Workspace
	}
	config.defaultProject = file.Project
	config.mcpToken = file.MCPToken
	config.headlessAsk = strings.ToLower(strings.TrimSpace(file.Ask))
	if len(file.Permissions) > 0 {
		config.headlessPermissions = file.Permissions
	}
	if file.Discord != nil {
		discord := file.Discord
		if discord.Enabled {
			config.discord = true
		}
		config.discordToken = strings.TrimSpace(discord.Token)
		config.discordApplicationID = strings.TrimSpace(discord.ApplicationID)
		config.discordGuildID = strings.TrimSpace(discord.GuildID)
		config.discordApprovalChannelID = strings.TrimSpace(discord.ApprovalChannelID)
		if key := strings.TrimSpace(discord.PublicKey); key != "" {
			decoded, err := hex.DecodeString(key)
			if err != nil || len(decoded) != ed25519.PublicKeySize {
				return errors.New("headless config: discord.publicKey must be the 64-character hex public key from the Discord developer portal")
			}
			config.discordPublicKey = decoded
		}
		var err error
		if config.discordAllowedUsers, err = discordIDSet("discord.allowedUsers", discord.AllowedUsers); err != nil {
			return err
		}
		if config.discordAllowedGuilds, err = discordIDSet("discord.allowedGuilds", discord.AllowedGuilds); err != nil {
			return err
		}
		if config.discordAllowedChannels, err = discordIDSet("discord.allowedChannels", discord.AllowedChannels); err != nil {
			return err
		}
	}
	return nil
}

func discordIDSet(name string, ids []string) (map[string]bool, error) {
	set := map[string]bool{}
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if !validDiscordID(id) {
			return nil, fmt.Errorf("headless config: %s entries must be numeric Discord ids", name)
		}
		set[id] = true
	}
	return set, nil
}
