package main

// Shared chat log: Discord agent turns are recorded server-side in
// the config folder, which the editor and Discord containers share
// (codecelot-config volume), so an open editor shows the Discord
// conversation in its chat panel. Editor-originated turns stay in
// the browser; this log carries the turns other surfaces made.

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type sharedChatEntry struct {
	ID     string `json:"id"`
	Role   string `json:"role"` // user or assistant
	Text   string `json:"text"`
	Source string `json:"source"` // discord
	At     string `json:"at"`
}

const sharedChatCap = 200

var sharedChatMu sync.Mutex

func (config serverConfig) chatLogPath() string {
	dir := config.configDir
	if dir == "" {
		dir = configDirPath()
	}
	return filepath.Join(dir, "chat-log.json")
}

func (config serverConfig) loadChatLog() map[string][]sharedChatEntry {
	out := map[string][]sharedChatEntry{}
	data, err := os.ReadFile(config.chatLogPath())
	if err == nil {
		_ = json.Unmarshal(data, &out)
	}
	return out
}

func (config serverConfig) chatLogFor(project string) []sharedChatEntry {
	sharedChatMu.Lock()
	defer sharedChatMu.Unlock()
	entries := config.loadChatLog()[project]
	if entries == nil {
		return []sharedChatEntry{}
	}
	return entries
}

// appendChatLog records one entry and returns it with its id. The
// write is atomic; editor and Discord processes share the file, so a
// lost race only ever drops the older snapshot, never corrupts it.
func (config serverConfig) appendChatLog(project, role, text, source string) sharedChatEntry {
	raw := make([]byte, 8)
	_, _ = rand.Read(raw)
	entry := sharedChatEntry{
		ID: hex.EncodeToString(raw), Role: role, Text: text,
		Source: source, At: time.Now().UTC().Format(time.RFC3339),
	}
	sharedChatMu.Lock()
	defer sharedChatMu.Unlock()
	log := config.loadChatLog()
	entries := append(log[project], entry)
	if len(entries) > sharedChatCap {
		entries = entries[len(entries)-sharedChatCap:]
	}
	log[project] = entries
	path := config.chatLogPath()
	if os.MkdirAll(filepath.Dir(path), 0o700) == nil {
		if data, err := json.MarshalIndent(log, "", "  "); err == nil {
			_ = writeFileAtomic(path, append(data, '\n'), 0o600)
		}
	}
	return entry
}

// handleChatLog serves the shared entries for one project; the
// editor polls it and merges unseen entries into its chat panel.
func (config serverConfig) handleChatLog(response http.ResponseWriter, request *http.Request) {
	project := request.URL.Query().Get("project")
	if project == "" {
		writeJSON(response, http.StatusOK, map[string]any{"entries": []sharedChatEntry{}})
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"entries": config.chatLogFor(project)})
}
