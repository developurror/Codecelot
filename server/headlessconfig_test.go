package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeHeadlessConfig(t *testing.T, body string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestHeadlessConfigFileFolderAndPrecedence(t *testing.T) {
	dir := writeHeadlessConfig(t, `{
		"transport": "http", "address": "127.0.0.1:19090", "port": 19091,
		"project": "from-file", "mcpToken": "file-token", "ask": "allow",
		"permissions": {"write": "deny", "destructive": "deny"},
		"discord": {"enabled": false, "token": "file-discord-token",
			"allowedUsers": ["123456789012345678"]}
	}`)
	t.Setenv("CODECELOT_WORKSPACE_ROOT", t.TempDir())
	t.Setenv("CODECELOT_MCP_TOKEN", "")
	t.Setenv("CODECELOT_PROJECT", "")
	t.Setenv("CODECELOT_ADDR", "")
	// Folder path means config.json inside it.
	config, err := loadConfig(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	if !config.headless || config.discord {
		t.Fatalf("config file must imply headless, discord off: %+v", config)
	}
	if config.address != "127.0.0.1:19090" || config.defaultProject != "from-file" ||
		config.mcpToken != "file-token" || config.headlessAsk != "allow" ||
		config.headlessPermissions["write"] != "deny" ||
		config.discordToken != "file-discord-token" ||
		!config.discordAllowedUsers["123456789012345678"] {
		t.Fatalf("file values not applied: %+v", config)
	}
	// Environment wins over the file where set.
	t.Setenv("CODECELOT_MCP_TOKEN", "env-token")
	t.Setenv("CODECELOT_PROJECT", "from-env")
	config, err = loadConfig(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	if config.mcpToken != "env-token" || config.defaultProject != "from-env" {
		t.Fatalf("env must override file: %+v", config)
	}
}

func TestHeadlessConfigExampleParses(t *testing.T) {
	file, err := loadHeadlessFileConfig("../headless/config.example.json", true)
	if err != nil {
		t.Fatal(err)
	}
	if file.Transport != "http" || file.Port == nil || *file.Port != 18081 ||
		file.Permissions["destructive"] != "deny" || file.Discord == nil || file.Discord.Enabled {
		t.Fatalf("example config drifted: %+v", file)
	}
}

func TestHeadlessConfigRejectsTypos(t *testing.T) {
	for name, body := range map[string]string{
		"unknown key":      `{"mcpTokn": "x"}`,
		"bad transport":    `{"transport": "carrier-pigeon"}`,
		"bad ask":          `{"ask": "maybe"}`,
		"bad class":        `{"permissions": {"wriet": "allow"}}`,
		"bad mode":         `{"permissions": {"write": "sometimes"}}`,
		"bad port":         `{"port": 99999}`,
		"bad discord user": `{"discord": {"enabled": true, "allowedUsers": ["not-an-id"]}}`,
	} {
		dir := writeHeadlessConfig(t, body)
		file, err := loadHeadlessFileConfig(dir, true)
		if err == nil && file != nil {
			var config serverConfig
			err = config.applyHeadlessFileConfig(file)
		}
		if err == nil {
			t.Fatalf("%s must be a startup error", name)
		}
	}
	// Missing file: error when named by -config, fine when optional.
	if _, err := loadHeadlessFileConfig(filepath.Join(t.TempDir(), "nope"), true); err == nil ||
		!strings.Contains(err.Error(), "config.example.json") {
		t.Fatalf("missing required config must name the example: %v", err)
	}
	if file, err := loadHeadlessFileConfig(filepath.Join(t.TempDir(), "nope"), false); err != nil || file != nil {
		t.Fatalf("missing optional config must be ignored: %v %v", file, err)
	}
}
