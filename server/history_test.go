package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// historyFixture makes a workspace with one project and a separate config
// folder, so tests can check snapshots land outside the project.
func historyFixture(t *testing.T) (serverConfig, string) {
	t.Helper()
	workspaceRoot := t.TempDir()
	projectRoot := filepath.Join(workspaceRoot, "demo")
	if err := os.MkdirAll(projectRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	config := serverConfig{
		workspaceRoot: workspaceRoot,
		webRoot:       t.TempDir(),
		configDir:     t.TempDir(),
	}
	return config, projectRoot
}

func TestHistorySnapshotListAndDedupe(t *testing.T) {
	config, _ := historyFixture(t)

	entries, err := config.fileHistoryList("demo", "main.js")
	if err != nil {
		t.Fatal(err)
	}
	if entries == nil || len(entries) != 0 {
		t.Fatalf("empty history = %v, want empty slice", entries)
	}

	config.snapshotFileHistory("demo", "main.js", "one\n", "saved")
	config.snapshotFileHistory("demo", "main.js", "one\n", "saved") // dedupe
	config.snapshotFileHistory("demo", "main.js", "two\n", "saved")

	entries, err = config.fileHistoryList("demo", "main.js")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 {
		t.Fatalf("got %d entries, want 2 (duplicate skipped)", len(entries))
	}
	if entries[0].Reason != "saved" || entries[0].Bytes != len("two\n") {
		t.Fatalf("newest entry first expected, got %+v", entries[0])
	}
	if entries[0].ID == "" || entries[0].At == "" {
		t.Fatalf("entry missing id/at: %+v", entries[0])
	}

	// The snapshot file lives under the config folder, owner-only.
	info, err := os.Stat(config.historyStorePath("demo", "main.js"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("history file mode %v, want 0600", info.Mode().Perm())
	}
	dirInfo, err := os.Stat(config.historyDir())
	if err != nil {
		t.Fatal(err)
	}
	if dirInfo.Mode().Perm() != 0o700 {
		t.Fatalf("history dir mode %v, want 0700", dirInfo.Mode().Perm())
	}
}

func TestHistoryCaps(t *testing.T) {
	config, _ := historyFixture(t)
	for index := 0; index < maxHistoryEntries+5; index++ {
		config.snapshotFileHistory("demo", "main.js",
			strings.Repeat("x", index+1)+"\n", "saved")
	}
	entries, err := config.fileHistoryList("demo", "main.js")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != maxHistoryEntries {
		t.Fatalf("got %d entries, want cap %d", len(entries), maxHistoryEntries)
	}
	// Oldest five were trimmed: smallest remaining content is 6 x's + newline.
	if entries[len(entries)-1].Bytes != 7 {
		t.Fatalf("oldest kept entry is %d bytes, want 7", entries[len(entries)-1].Bytes)
	}

	// Byte cap: five 2 MiB entries trim to at most 8 MiB total.
	big := make([]historyEntry, 5)
	for index := range big {
		big[index] = historyEntry{Content: strings.Repeat("y", 2<<20)}
	}
	trimmed := trimHistoryEntries(big)
	total := 0
	for _, entry := range trimmed {
		total += len(entry.Content)
	}
	if total > maxHistoryBytes || len(trimmed) != 4 {
		t.Fatalf("trimmed to %d entries / %d bytes, want 4 / <= %d",
			len(trimmed), total, maxHistoryBytes)
	}
}

func TestHistoryRefusesSecretProtectedAndBinary(t *testing.T) {
	config, _ := historyFixture(t)
	for _, path := range []string{".env", "keys/id_rsa", ".git/config",
		"node_modules/pkg/index.js", ".codecelot/project.json"} {
		if _, err := config.addHistoryEntry("demo", path, "secret\n", "saved"); err == nil {
			t.Fatalf("snapshot of %s was allowed", path)
		}
		if _, err := config.fileHistoryList("demo", path); err == nil {
			t.Fatalf("history list for %s was allowed", path)
		}
		// The best-effort hook skips silently instead of storing anything.
		config.snapshotFileHistory("demo", path, "secret\n", "saved")
	}
	if _, err := config.addHistoryEntry("demo", "main.js", "a\x00b", "saved"); err == nil {
		t.Fatal("binary snapshot was allowed")
	}
	stored, err := os.ReadDir(config.historyDir())
	if err == nil && len(stored) != 0 {
		t.Fatalf("refused snapshots left files behind: %v", stored)
	}
}

func TestHistoryEntryDiffAndRestore(t *testing.T) {
	config, projectRoot := historyFixture(t)
	handler := newHandler(config)
	writeProjectFile(t, projectRoot, "main.js", "version one\n")
	config.snapshotDiskFileHistory("demo", projectRoot, "main.js", "saved")
	writeProjectFile(t, projectRoot, "main.js", "version two\n")

	entries, err := config.fileHistoryList("demo", "main.js")
	if err != nil || len(entries) != 1 {
		t.Fatalf("entries = %v, err = %v", entries, err)
	}
	entry, diff, err := config.fileHistoryEntry("demo", projectRoot, "main.js", entries[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if entry.Content != "version one\n" {
		t.Fatalf("entry content %q", entry.Content)
	}
	// Diff reads current -> snapshot: what Restore applies.
	if !strings.Contains(diff, "-version two") || !strings.Contains(diff, "+version one") {
		t.Fatalf("diff direction wrong:\n%s", diff)
	}
	if _, _, err := config.fileHistoryEntry("demo", projectRoot, "main.js", "nope"); err == nil {
		t.Fatal("unknown entry id was accepted")
	}

	body := `{"project":"demo","path":"main.js","id":"` + entries[0].ID + `"}`
	request := httptest.NewRequest("POST", "/api/history/restore", strings.NewReader(body))
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("restore status %d: %s", recorder.Code, recorder.Body.String())
	}
	var reply struct {
		Content string             `json:"content"`
		Entries []historyEntryMeta `json:"entries"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &reply); err != nil {
		t.Fatal(err)
	}
	if reply.Content != "version one\n" {
		t.Fatalf("restored content %q", reply.Content)
	}
	disk, err := os.ReadFile(filepath.Join(projectRoot, "main.js"))
	if err != nil || string(disk) != "version one\n" {
		t.Fatalf("disk content %q, err %v", disk, err)
	}
	// The pre-restore content was kept, so the restore can be undone.
	reasons := map[string]bool{}
	for _, meta := range reply.Entries {
		reasons[meta.Reason] = true
	}
	if !reasons["before restore"] || !reasons["restored"] {
		t.Fatalf("restore entries missing reasons: %+v", reply.Entries)
	}
}

func TestHistoryMoveCarriesSnapshots(t *testing.T) {
	config, _ := historyFixture(t)
	config.snapshotFileHistory("demo", "old.js", "one\n", "saved")
	config.snapshotFileHistory("demo", "old.js", "two\n", "saved")
	config.moveFileHistory("demo", "old.js", "src/new.js")

	entries, err := config.fileHistoryList("demo", "src/new.js")
	if err != nil || len(entries) != 2 {
		t.Fatalf("moved entries = %v, err = %v", entries, err)
	}
	entries, err = config.fileHistoryList("demo", "old.js")
	if err != nil || len(entries) != 0 {
		t.Fatalf("old path still has history: %v, err = %v", entries, err)
	}
}

// Save and delete through the file API leave timeline snapshots behind.
func TestHistorySaveAndDeleteHooks(t *testing.T) {
	config, projectRoot := historyFixture(t)
	handler := newHandler(config)

	put := func(content string) {
		request := httptest.NewRequest("PUT", "/api/file?project=demo&path=main.js",
			strings.NewReader(content))
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, request)
		if recorder.Code != http.StatusOK {
			t.Fatalf("PUT status %d: %s", recorder.Code, recorder.Body.String())
		}
	}
	put("first\n")
	put("second\n")
	// A change made outside the editor is caught as "before save" on the
	// next save; identical consecutive content is stored only once.
	writeProjectFile(t, projectRoot, "main.js", "outside edit\n")
	put("third\n")

	entries, err := config.fileHistoryList("demo", "main.js")
	if err != nil {
		t.Fatal(err)
	}
	// Newest first: saved(third), before save(outside), saved(second),
	// saved(first).
	wantReasons := []string{"saved", "before save", "saved", "saved"}
	if len(entries) != len(wantReasons) {
		t.Fatalf("save hook entries: %+v", entries)
	}
	for index, want := range wantReasons {
		if entries[index].Reason != want {
			t.Fatalf("entry %d reason %q, want %q (all: %+v)",
				index, entries[index].Reason, want, entries)
		}
	}
	// Change the file outside the editor again so the delete snapshot is
	// distinct content, not a duplicate of the last save.
	writeProjectFile(t, projectRoot, "main.js", "last words\n")

	request := httptest.NewRequest("DELETE", "/api/file?project=demo&path=main.js", nil)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("DELETE status %d: %s", recorder.Code, recorder.Body.String())
	}
	if _, err := os.Stat(filepath.Join(projectRoot, "main.js")); !os.IsNotExist(err) {
		t.Fatalf("file still exists after delete: %v", err)
	}
	entries, err = config.fileHistoryList("demo", "main.js")
	if err != nil || len(entries) == 0 || entries[0].Reason != "before delete" {
		t.Fatalf("delete hook entries: %+v, err %v", entries, err)
	}

	// The list route agrees with the helper.
	request = httptest.NewRequest("GET", "/api/history?project=demo&path=main.js", nil)
	recorder = httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("GET history status %d: %s", recorder.Code, recorder.Body.String())
	}
}
