package main

// Per-file timeline history: local snapshots of file content, kept outside
// the projects (under the config folder) so they never end up in Git or in
// a shared project folder. One JSON file per project+path.

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// History caps: newest 50 snapshots per file, about 8 MiB of content total.
const (
	maxHistoryEntries = 50
	maxHistoryBytes   = 8 << 20
)

// historyMu guards every read-modify-write of a history file.
var historyMu sync.Mutex

// errHistoryEntryNotFound marks a snapshot id that matches no entry.
var errHistoryEntryNotFound = errors.New("history entry not found")

// historyEntry is one stored snapshot.
type historyEntry struct {
	ID      string `json:"id"`
	At      string `json:"at"`
	Reason  string `json:"reason"`
	Content string `json:"content"`
}

// historyEntryMeta is one snapshot without its content, for listings.
type historyEntryMeta struct {
	ID     string `json:"id"`
	At     string `json:"at"`
	Reason string `json:"reason"`
	Bytes  int    `json:"bytes"`
}

// historyFile is the on-disk shape. Entries are oldest first.
type historyFile struct {
	Project string         `json:"project"`
	Path    string         `json:"path"`
	Entries []historyEntry `json:"entries"`
}

// historyDir is where snapshot files live: configDir/file-history.
func (config serverConfig) historyDir() string {
	dir := config.configDir
	if dir == "" {
		dir = configDirPath()
	}
	return filepath.Join(dir, "file-history")
}

// cleanHistoryPath normalizes a project-relative path to slash form.
// Returns "" for an empty or root path.
func cleanHistoryPath(path string) string {
	clean := filepath.ToSlash(filepath.Clean("/" + strings.ReplaceAll(path, "\\", "/")))
	return strings.TrimPrefix(clean, "/")
}

// historyRefusal explains why a path is never snapshotted, or nil when it
// may be. Secret files and .git/.codecelot/node_modules are refused.
func historyRefusal(path string) error {
	clean := cleanHistoryPath(path)
	if clean == "" || clean == "." {
		return errors.New("missing file path")
	}
	if secretFileName(clean) {
		return fmt.Errorf("refused: %s looks like a secret file; history never stores those", clean)
	}
	if err := protectedToolPath(clean); err != nil {
		return errors.New("refused: history does not store files inside .git, .codecelot, or node_modules")
	}
	return nil
}

// historyStorePath is the snapshot file for one project+path, keyed by hash
// so any path characters are safe as a file name.
func (config serverConfig) historyStorePath(project, path string) string {
	sum := sha256.Sum256([]byte(project + "\x00" + cleanHistoryPath(path)))
	return filepath.Join(config.historyDir(), hex.EncodeToString(sum[:])+".json")
}

// loadHistoryFile reads one snapshot file; a missing file is an empty
// history, not an error. Caller holds historyMu.
func (config serverConfig) loadHistoryFile(project, path string) (historyFile, error) {
	file := historyFile{Project: project, Path: cleanHistoryPath(path), Entries: []historyEntry{}}
	data, err := os.ReadFile(config.historyStorePath(project, path))
	if errors.Is(err, fs.ErrNotExist) {
		return file, nil
	}
	if err != nil {
		return file, err
	}
	if err := json.Unmarshal(data, &file); err != nil {
		return file, fmt.Errorf("history for %s is unreadable: %w", path, err)
	}
	if file.Entries == nil {
		file.Entries = []historyEntry{}
	}
	return file, nil
}

// saveHistoryFile writes one snapshot file atomically, owner-only.
// Caller holds historyMu.
func (config serverConfig) saveHistoryFile(file historyFile) error {
	dir := config.historyDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	_ = os.Chmod(dir, 0o700)
	data, err := json.MarshalIndent(file, "", "  ")
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	if _, err := temp.Write(append(data, '\n')); err != nil {
		temp.Close()
		_ = os.Remove(tempPath)
		return err
	}
	if err := temp.Chmod(0o600); err != nil {
		temp.Close()
		_ = os.Remove(tempPath)
		return err
	}
	if err := temp.Close(); err != nil {
		_ = os.Remove(tempPath)
		return err
	}
	if err := os.Rename(tempPath, config.historyStorePath(file.Project, file.Path)); err != nil {
		_ = os.Remove(tempPath)
		return err
	}
	return nil
}

// trimHistoryEntries drops the oldest entries until both caps hold.
func trimHistoryEntries(entries []historyEntry) []historyEntry {
	if len(entries) > maxHistoryEntries {
		entries = entries[len(entries)-maxHistoryEntries:]
	}
	total := 0
	for _, entry := range entries {
		total += len(entry.Content)
	}
	for total > maxHistoryBytes && len(entries) > 1 {
		total -= len(entries[0].Content)
		entries = entries[1:]
	}
	return entries
}

// historyMetas lists entries newest first, without content.
func historyMetas(entries []historyEntry) []historyEntryMeta {
	metas := make([]historyEntryMeta, 0, len(entries))
	for index := len(entries) - 1; index >= 0; index-- {
		entry := entries[index]
		metas = append(metas, historyEntryMeta{
			ID: entry.ID, At: entry.At, Reason: entry.Reason, Bytes: len(entry.Content),
		})
	}
	return metas
}

// newHistoryID makes a short unique snapshot id.
func newHistoryID() string {
	random := make([]byte, 6)
	_, _ = rand.Read(random)
	return fmt.Sprintf("%x-%s", time.Now().UnixNano(), hex.EncodeToString(random))
}

// addHistoryEntry stores one snapshot and returns the listing, newest
// first. Identical consecutive content is not stored twice.
func (config serverConfig) addHistoryEntry(project, path, content, reason string) ([]historyEntryMeta, error) {
	if err := validateProjectName(project); err != nil {
		return nil, err
	}
	if err := historyRefusal(path); err != nil {
		return nil, err
	}
	if strings.ContainsRune(content, '\x00') {
		return nil, fmt.Errorf("refused: %s looks binary; history only stores text", cleanHistoryPath(path))
	}
	if len(content) > maxFileBytes {
		return nil, errors.New("file is larger than the 2 MiB editor limit")
	}
	reason = strings.TrimSpace(reason)
	if reason == "" {
		reason = "snapshot"
	}
	if len(reason) > 200 {
		reason = reason[:200]
	}

	historyMu.Lock()
	defer historyMu.Unlock()
	file, err := config.loadHistoryFile(project, path)
	if err != nil {
		return nil, err
	}
	if count := len(file.Entries); count > 0 && file.Entries[count-1].Content == content {
		return historyMetas(file.Entries), nil
	}
	file.Project = project
	file.Path = cleanHistoryPath(path)
	file.Entries = append(file.Entries, historyEntry{
		ID:      newHistoryID(),
		At:      time.Now().UTC().Format(time.RFC3339),
		Reason:  reason,
		Content: content,
	})
	file.Entries = trimHistoryEntries(file.Entries)
	if err := config.saveHistoryFile(file); err != nil {
		return nil, err
	}
	return historyMetas(file.Entries), nil
}

// snapshotFileHistory stores one snapshot, best effort: refused or binary
// content is skipped silently. Used by save/delete/agent-write hooks.
func (config serverConfig) snapshotFileHistory(project, path, content, reason string) {
	_, _ = config.addHistoryEntry(project, path, content, reason)
}

// snapshotDiskFileHistory snapshots the file as it is on disk right now,
// best effort: a missing or unreadable file is skipped silently.
func (config serverConfig) snapshotDiskFileHistory(project, projectRoot, path, reason string) {
	absolutePath, err := resolveProjectPath(projectRoot, path)
	if err != nil {
		return
	}
	content, err := readLimitedFile(absolutePath)
	if err != nil {
		return
	}
	config.snapshotFileHistory(project, path, string(content), reason)
}

// moveFileHistory carries a file's snapshots to its new path, best effort.
// Folder moves are not migrated; only the moved file itself.
func (config serverConfig) moveFileHistory(project, oldPath, newPath string) {
	if validateProjectName(project) != nil ||
		historyRefusal(oldPath) != nil || historyRefusal(newPath) != nil {
		return
	}
	if cleanHistoryPath(oldPath) == cleanHistoryPath(newPath) {
		return
	}
	historyMu.Lock()
	defer historyMu.Unlock()
	oldFile, err := config.loadHistoryFile(project, oldPath)
	if err != nil || len(oldFile.Entries) == 0 {
		return
	}
	newFile, err := config.loadHistoryFile(project, newPath)
	if err != nil {
		return
	}
	newFile.Project = project
	newFile.Path = cleanHistoryPath(newPath)
	newFile.Entries = trimHistoryEntries(append(newFile.Entries, oldFile.Entries...))
	if err := config.saveHistoryFile(newFile); err != nil {
		return
	}
	_ = os.Remove(config.historyStorePath(project, oldPath))
}

// fileHistoryList returns snapshot metadata for one file, newest first.
// An empty slice means no snapshots yet. Secret/protected paths error.
func (config serverConfig) fileHistoryList(project, path string) ([]historyEntryMeta, error) {
	if err := validateProjectName(project); err != nil {
		return nil, err
	}
	if err := historyRefusal(path); err != nil {
		return nil, err
	}
	historyMu.Lock()
	defer historyMu.Unlock()
	file, err := config.loadHistoryFile(project, path)
	if err != nil {
		return nil, err
	}
	return historyMetas(file.Entries), nil
}

// findHistoryEntry returns the entry with the given id.
func (config serverConfig) findHistoryEntry(project, path, id string) (historyEntry, error) {
	if err := validateProjectName(project); err != nil {
		return historyEntry{}, err
	}
	if err := historyRefusal(path); err != nil {
		return historyEntry{}, err
	}
	historyMu.Lock()
	defer historyMu.Unlock()
	file, err := config.loadHistoryFile(project, path)
	if err != nil {
		return historyEntry{}, err
	}
	for _, entry := range file.Entries {
		if entry.ID == id {
			return entry, nil
		}
	}
	return historyEntry{}, fmt.Errorf("%w: %q for %s", errHistoryEntryNotFound, id, cleanHistoryPath(path))
}

// fileHistoryEntry returns one snapshot plus the diff from the current
// disk content to the snapshot content: the change Restore would apply.
// A missing disk file counts as empty.
func (config serverConfig) fileHistoryEntry(project, projectRoot, path, id string) (historyEntry, string, error) {
	entry, err := config.findHistoryEntry(project, path, id)
	if err != nil {
		return historyEntry{}, "", err
	}
	current := ""
	absolutePath, err := resolveProjectPath(projectRoot, path)
	if err != nil {
		return historyEntry{}, "", err
	}
	content, err := readLimitedFile(absolutePath)
	if err == nil {
		current = string(content)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return historyEntry{}, "", err
	}
	return entry, unifiedDiff(cleanHistoryPath(path), current, entry.Content), nil
}

// existingProjectRoot resolves a project name to its folder and checks the
// folder exists. Shared by the history and Git routes.
func (config serverConfig) existingProjectRoot(project string) (string, error) {
	projectRoot, err := resolveProjectRoot(config.workspaceRoot, project)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(projectRoot)
	if err != nil {
		return "", fmt.Errorf("project %q not found", project)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("project %q is not a folder", project)
	}
	return projectRoot, nil
}

// historyProjectPath validates project+path from a request and returns the
// project root. It writes the error response itself when refused.
func (config serverConfig) historyProjectPath(response http.ResponseWriter, project, path string) (string, bool) {
	projectRoot, err := config.existingProjectRoot(project)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return "", false
	}
	if _, err := resolveProjectPath(projectRoot, path); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return "", false
	}
	if err := historyRefusal(path); err != nil {
		writeError(response, http.StatusBadRequest, err)
		return "", false
	}
	return projectRoot, true
}

// handleHistoryList returns snapshot metadata for one file, newest first.
func (config serverConfig) handleHistoryList(response http.ResponseWriter, request *http.Request) {
	project := request.URL.Query().Get("project")
	path := request.URL.Query().Get("path")
	if _, ok := config.historyProjectPath(response, project, path); !ok {
		return
	}
	entries, err := config.fileHistoryList(project, path)
	if err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"entries": entries})
}

// handleHistorySnapshot stores one snapshot. Without content in the body
// it snapshots the file as it is on disk.
func (config serverConfig) handleHistorySnapshot(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Project string  `json:"project"`
		Path    string  `json:"path"`
		Content *string `json:"content"`
		Reason  string  `json:"reason"`
	}
	decoder := json.NewDecoder(io.LimitReader(request.Body, maxFileBytes+64<<10))
	if err := decoder.Decode(&body); err != nil {
		writeError(response, http.StatusBadRequest, errors.New("expected a JSON body like {\"project\": \"...\", \"path\": \"...\"}"))
		return
	}
	projectRoot, ok := config.historyProjectPath(response, body.Project, body.Path)
	if !ok {
		return
	}
	content := ""
	if body.Content != nil {
		content = *body.Content
	} else {
		absolutePath, err := resolveProjectPath(projectRoot, body.Path)
		if err != nil {
			writeError(response, http.StatusBadRequest, err)
			return
		}
		diskContent, err := readLimitedFile(absolutePath)
		if err != nil {
			writeError(response, statusForFileError(err), err)
			return
		}
		content = string(diskContent)
	}
	entries, err := config.addHistoryEntry(body.Project, body.Path, content, body.Reason)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"entries": entries})
}

// handleHistoryEntry returns one snapshot and the diff Restore would apply
// (current disk content -> snapshot content).
func (config serverConfig) handleHistoryEntry(response http.ResponseWriter, request *http.Request) {
	project := request.URL.Query().Get("project")
	path := request.URL.Query().Get("path")
	id := request.URL.Query().Get("id")
	projectRoot, ok := config.historyProjectPath(response, project, path)
	if !ok {
		return
	}
	entry, diff, err := config.fileHistoryEntry(project, projectRoot, path, id)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, errHistoryEntryNotFound) {
			status = http.StatusNotFound
		}
		writeError(response, status, err)
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{
		"id": entry.ID, "at": entry.At, "reason": entry.Reason,
		"content": entry.Content, "diff": diff,
	})
}

// handleHistoryRestore writes one snapshot back to disk. The current disk
// content is snapshotted first, so a restore can itself be undone.
func (config serverConfig) handleHistoryRestore(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Project string `json:"project"`
		Path    string `json:"path"`
		ID      string `json:"id"`
	}
	decoder := json.NewDecoder(io.LimitReader(request.Body, 64<<10))
	if err := decoder.Decode(&body); err != nil {
		writeError(response, http.StatusBadRequest, errors.New("expected a JSON body like {\"project\": \"...\", \"path\": \"...\", \"id\": \"...\"}"))
		return
	}
	projectRoot, ok := config.historyProjectPath(response, body.Project, body.Path)
	if !ok {
		return
	}
	entry, err := config.findHistoryEntry(body.Project, body.Path, body.ID)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, errHistoryEntryNotFound) {
			status = http.StatusNotFound
		}
		writeError(response, status, err)
		return
	}

	// Keep what is on disk now, then write the snapshot back atomically,
	// keeping the file's current permissions.
	config.snapshotDiskFileHistory(body.Project, projectRoot, body.Path, "before restore")
	absolutePath, err := resolveProjectPath(projectRoot, body.Path)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	if err := os.MkdirAll(filepath.Dir(absolutePath), 0o755); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	absolutePath, err = resolveProjectPath(projectRoot, body.Path)
	if err != nil {
		writeError(response, http.StatusBadRequest, err)
		return
	}
	mode := os.FileMode(0o644)
	if info, err := os.Stat(absolutePath); err == nil {
		mode = info.Mode().Perm()
	}
	if err := writeFileAtomically(absolutePath, []byte(entry.Content), mode); err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	config.snapshotFileHistory(body.Project, body.Path, entry.Content, "restored")
	entries, err := config.fileHistoryList(body.Project, body.Path)
	if err != nil {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"content": entry.Content, "entries": entries})
}

// writeFileAtomically writes via a temp file in the same folder, then
// renames over the target, so readers never see a half-written file.
func writeFileAtomically(absolutePath string, content []byte, mode os.FileMode) error {
	temp, err := os.CreateTemp(filepath.Dir(absolutePath), ".codecelot-tmp-*")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	if _, err := temp.Write(content); err != nil {
		temp.Close()
		_ = os.Remove(tempPath)
		return err
	}
	if err := temp.Chmod(mode); err != nil {
		temp.Close()
		_ = os.Remove(tempPath)
		return err
	}
	if err := temp.Close(); err != nil {
		_ = os.Remove(tempPath)
		return err
	}
	if err := os.Rename(tempPath, absolutePath); err != nil {
		_ = os.Remove(tempPath)
		return err
	}
	return nil
}
