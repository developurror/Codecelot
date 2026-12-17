package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// gitFixture makes a workspace with one project; tests skip without git.
func gitFixture(t *testing.T) (serverConfig, string) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git binary not available")
	}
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

// gitActionOK runs an action that must succeed and returns its summary.
func gitActionOK(t *testing.T, config serverConfig, action string, paths []string,
	message, branch, authorName, authorEmail string) string {
	t.Helper()
	summary, err := config.gitAction(context.Background(), "demo", action,
		paths, message, branch, authorName, authorEmail)
	if err != nil {
		t.Fatalf("gitAction %s: %v", action, err)
	}
	return summary
}

// findGitFile returns the status entry for one path, or nil.
func findGitFile(view gitStatusView, path string) *gitFileStatus {
	for index := range view.Files {
		if view.Files[index].Path == path {
			return &view.Files[index]
		}
	}
	return nil
}

func TestGitInitStageCommitLog(t *testing.T) {
	config, projectRoot := gitFixture(t)
	ctx := context.Background()

	status, err := config.gitStatus(ctx, "demo")
	if err != nil {
		t.Fatal(err)
	}
	if status.IsRepo || status.Note == "" || status.Files == nil {
		t.Fatalf("non-repo status: %+v", status)
	}

	gitActionOK(t, config, "init", nil, "", "", "", "")
	if _, err := config.gitAction(ctx, "demo", "init", nil, "", "", "", ""); err == nil {
		t.Fatal("second init was allowed")
	}

	writeProjectFile(t, projectRoot, "main.js", "console.log('hi');\n")
	writeProjectFile(t, projectRoot, "src/util.js", "export const x = 1;\n")
	status, err = config.gitStatus(ctx, "demo")
	if err != nil {
		t.Fatal(err)
	}
	if !status.IsRepo || status.Branch != "main" || status.RepoRoot != "" {
		t.Fatalf("fresh repo status: %+v", status)
	}
	if file := findGitFile(status, "main.js"); file == nil || !file.Untracked {
		t.Fatalf("main.js should be untracked: %+v", status.Files)
	}
	if len(status.Log) != 0 {
		t.Fatalf("empty repo log: %+v", status.Log)
	}

	// Untracked diff is synthesized as all-added.
	diff, err := config.gitDiff(ctx, "demo", "main.js", false)
	if err != nil || !strings.Contains(diff, "+console.log('hi');") {
		t.Fatalf("untracked diff %q, err %v", diff, err)
	}

	gitActionOK(t, config, "stage", []string{"main.js", "src/util.js"}, "", "", "", "")
	status, _ = config.gitStatus(ctx, "demo")
	if file := findGitFile(status, "main.js"); file == nil || !file.Staged || file.Unstaged {
		t.Fatalf("main.js should be staged only: %+v", file)
	}

	// Unstage before the first commit (no HEAD to restore from).
	gitActionOK(t, config, "unstage", []string{"src/util.js"}, "", "", "", "")
	status, _ = config.gitStatus(ctx, "demo")
	if file := findGitFile(status, "src/util.js"); file == nil || !file.Untracked {
		t.Fatalf("src/util.js should be untracked again: %+v", file)
	}
	gitActionOK(t, config, "stage", []string{"src/util.js"}, "", "", "", "")

	summary := gitActionOK(t, config, "commit", nil, "first commit", "",
		"Test Author", "author@example.com")
	if !strings.Contains(summary, "first commit") {
		t.Fatalf("commit summary %q", summary)
	}
	status, _ = config.gitStatus(ctx, "demo")
	if len(status.Files) != 0 {
		t.Fatalf("clean tree expected: %+v", status.Files)
	}
	if len(status.Log) != 1 || status.Log[0].Subject != "first commit" ||
		status.Log[0].Author != "Test Author" || status.Log[0].Short == "" {
		t.Fatalf("log after commit: %+v", status.Log)
	}
	if len(status.Branches) != 1 || status.Branches[0] != "main" {
		t.Fatalf("branches: %v", status.Branches)
	}

	// Nothing staged now: a second commit is refused plainly.
	if _, err := config.gitAction(ctx, "demo", "commit", nil, "again", "",
		"Test Author", "author@example.com"); err == nil ||
		!strings.Contains(err.Error(), "nothing is staged") {
		t.Fatalf("empty commit error: %v", err)
	}
}

func TestGitDiffStagedAndUnstaged(t *testing.T) {
	config, projectRoot := gitFixture(t)
	ctx := context.Background()
	gitActionOK(t, config, "init", nil, "", "", "", "")
	writeProjectFile(t, projectRoot, "main.js", "one\n")
	gitActionOK(t, config, "stage", []string{"main.js"}, "", "", "", "")
	gitActionOK(t, config, "commit", nil, "init", "", "A", "a@example.com")

	writeProjectFile(t, projectRoot, "main.js", "one\ntwo\n")
	diff, err := config.gitDiff(ctx, "demo", "main.js", false)
	if err != nil || !strings.Contains(diff, "+two") {
		t.Fatalf("unstaged diff %q, err %v", diff, err)
	}
	diff, err = config.gitDiff(ctx, "demo", "main.js", true)
	if err != nil || diff != "" {
		t.Fatalf("staged diff before staging %q, err %v", diff, err)
	}
	gitActionOK(t, config, "stage", []string{"main.js"}, "", "", "", "")
	diff, err = config.gitDiff(ctx, "demo", "main.js", true)
	if err != nil || !strings.Contains(diff, "+two") {
		t.Fatalf("staged diff %q, err %v", diff, err)
	}
	// Unstage after HEAD exists goes through restore --staged.
	gitActionOK(t, config, "unstage", []string{"main.js"}, "", "", "", "")
	status, _ := config.gitStatus(ctx, "demo")
	if file := findGitFile(status, "main.js"); file == nil || file.Staged || !file.Unstaged {
		t.Fatalf("after unstage: %+v", file)
	}
}

func TestGitCommitIdentityFromLocalConfig(t *testing.T) {
	config, projectRoot := gitFixture(t)
	ctx := context.Background()
	gitActionOK(t, config, "init", nil, "", "", "", "")
	writeProjectFile(t, projectRoot, "main.js", "one\n")
	gitActionOK(t, config, "stage", []string{"main.js"}, "", "", "", "")

	// No identity anywhere (global config is /dev/null): plain refusal.
	if _, err := config.gitAction(ctx, "demo", "commit", nil, "init", "", "", ""); err == nil ||
		!strings.Contains(err.Error(), "author name and email") {
		t.Fatalf("missing identity error: %v", err)
	}

	// Local repo config supplies it.
	if _, err := gitOutput(ctx, projectRoot, "config", "--local", "user.name", "Local Name"); err != nil {
		t.Fatal(err)
	}
	if _, err := gitOutput(ctx, projectRoot, "config", "--local", "user.email", "local@example.com"); err != nil {
		t.Fatal(err)
	}
	gitActionOK(t, config, "commit", nil, "init", "", "", "")
	status, _ := config.gitStatus(ctx, "demo")
	if len(status.Log) != 1 || status.Log[0].Author != "Local Name" {
		t.Fatalf("log author: %+v", status.Log)
	}
}

func TestGitBranches(t *testing.T) {
	config, projectRoot := gitFixture(t)
	ctx := context.Background()
	gitActionOK(t, config, "init", nil, "", "", "", "")
	writeProjectFile(t, projectRoot, "main.js", "one\n")
	gitActionOK(t, config, "stage", []string{"main.js"}, "", "", "", "")
	gitActionOK(t, config, "commit", nil, "init", "", "A", "a@example.com")

	gitActionOK(t, config, "branch-create", nil, "", "feature", "", "")
	status, _ := config.gitStatus(ctx, "demo")
	if status.Branch != "main" || len(status.Branches) != 2 {
		t.Fatalf("after branch-create: %+v", status)
	}
	if _, err := config.gitAction(ctx, "demo", "branch-create", nil, "", "feature", "", ""); err == nil {
		t.Fatal("duplicate branch was allowed")
	}
	if _, err := config.gitAction(ctx, "demo", "branch-create", nil, "", "bad name", "", ""); err == nil {
		t.Fatal("invalid branch name was allowed")
	}
	if _, err := config.gitAction(ctx, "demo", "branch-switch", nil, "", "missing", "", ""); err == nil {
		t.Fatal("switch to missing branch was allowed")
	}

	gitActionOK(t, config, "branch-switch", nil, "", "feature", "", "")
	status, _ = config.gitStatus(ctx, "demo")
	if status.Branch != "feature" {
		t.Fatalf("branch after switch: %q", status.Branch)
	}
	gitActionOK(t, config, "branch-create-switch", nil, "", "topic", "", "")
	status, _ = config.gitStatus(ctx, "demo")
	if status.Branch != "topic" {
		t.Fatalf("branch after create-switch: %q", status.Branch)
	}
}

func TestGitRefusals(t *testing.T) {
	config, projectRoot := gitFixture(t)
	ctx := context.Background()
	gitActionOK(t, config, "init", nil, "", "", "", "")
	writeProjectFile(t, projectRoot, ".env", "SECRET=1\n")
	writeProjectFile(t, projectRoot, "node_modules/pkg/index.js", "x\n")

	if _, err := config.gitAction(ctx, "demo", "stage", []string{".env"}, "", "", "", ""); err == nil ||
		!strings.Contains(err.Error(), "secret") {
		t.Fatalf("staging .env error: %v", err)
	}
	if _, err := config.gitAction(ctx, "demo", "stage",
		[]string{"node_modules/pkg/index.js"}, "", "", "", ""); err == nil {
		t.Fatal("staging node_modules was allowed")
	}
	if _, err := config.gitAction(ctx, "demo", "stage",
		[]string{"../outside.txt"}, "", "", "", ""); err == nil {
		t.Fatal("staging outside the project was allowed")
	}
	diff, err := config.gitDiff(ctx, "demo", ".env", false)
	if err != nil || !strings.Contains(diff, "secret") || strings.Contains(diff, "SECRET=1") {
		t.Fatalf("secret diff %q, err %v", diff, err)
	}

	// Push/pull attempt plainly: no remote here, and no credentials stored.
	for _, action := range []string{"push", "pull"} {
		if _, err := config.gitAction(ctx, "demo", action, nil, "", "", "", ""); err == nil ||
			!strings.Contains(err.Error(), "no remote") {
			t.Fatalf("action %s error: %v", action, err)
		}
	}
	for _, action := range []string{"fetch", "clone", "remote"} {
		if _, err := config.gitAction(ctx, "demo", action, nil, "", "", "", ""); err == nil ||
			!strings.Contains(err.Error(), "unsupported") {
			t.Fatalf("action %s error: %v", action, err)
		}
	}
	// Discard restores tracked files and removes untracked ones.
	writeProjectFile(t, projectRoot, "main.js", "one\n")
	gitActionOK(t, config, "stage", []string{"main.js"}, "", "", "", "")
	gitActionOK(t, config, "commit", nil, "init", "", "A", "a@example.com")
	writeProjectFile(t, projectRoot, "main.js", "changed\n")
	writeProjectFile(t, projectRoot, "scratch.txt", "temp\n")
	if _, err := config.gitAction(ctx, "demo", "discard", []string{"main.js", "scratch.txt"}, "", "", "", ""); err != nil {
		t.Fatalf("discard: %v", err)
	}
	content, err := os.ReadFile(filepath.Join(projectRoot, "main.js"))
	if err != nil || strings.Contains(string(content), "changed") {
		t.Fatalf("discard left tracked change: %q, %v", content, err)
	}
	if _, err := os.Stat(filepath.Join(projectRoot, "scratch.txt")); !os.IsNotExist(err) {
		t.Fatalf("discard left untracked file: %v", err)
	}
}

func TestGitIgnoreUntracked(t *testing.T) {
	config, projectRoot := gitFixture(t)
	ctx := context.Background()
	gitActionOK(t, config, "init", nil, "", "", "", "")
	writeProjectFile(t, projectRoot, ".gitignore", "dist/")
	writeProjectFile(t, projectRoot, ".codecelot/project.json", "{}\n")
	writeProjectFile(t, projectRoot, "notes[1] final.txt", "draft\n")
	writeProjectFile(t, projectRoot, "cache/output.txt", "cached\n")
	writeProjectFile(t, projectRoot, "main.js", "one\n")

	summary := gitActionOK(t, config, "ignore",
		[]string{".codecelot/project.json", "notes[1] final.txt", "cache"}, "", "", "", "")
	if !strings.Contains(summary, "Added 3 files to .gitignore") {
		t.Fatalf("ignore summary: %q", summary)
	}
	content, err := os.ReadFile(filepath.Join(projectRoot, ".gitignore"))
	if err != nil {
		t.Fatal(err)
	}
	want := "dist/\n/.codecelot/project.json\n/notes\\[1\\]\\ final.txt\n/cache/\n"
	if string(content) != want {
		t.Fatalf(".gitignore = %q, want %q", content, want)
	}
	status, err := config.gitStatus(ctx, "demo")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{".codecelot/project.json", "notes[1] final.txt", "cache/"} {
		if findGitFile(status, path) != nil {
			t.Fatalf("ignored path still in status: %s (%+v)", path, status.Files)
		}
	}
	if findGitFile(status, ".gitignore") == nil || findGitFile(status, "main.js") == nil {
		t.Fatalf("status after ignore: %+v", status.Files)
	}

	// Already ignored paths do not append duplicate patterns.
	summary = gitActionOK(t, config, "ignore", []string{".codecelot/project.json"}, "", "", "", "")
	if !strings.Contains(summary, "already ignored") {
		t.Fatalf("second ignore summary: %q", summary)
	}
	again, err := os.ReadFile(filepath.Join(projectRoot, ".gitignore"))
	if err != nil || string(again) != want {
		t.Fatalf(".gitignore changed on duplicate ignore: %q, %v", again, err)
	}

	// Tracked files and .gitignore itself are refused plainly.
	gitActionOK(t, config, "stage", []string{"main.js"}, "", "", "", "")
	gitActionOK(t, config, "commit", nil, "init", "", "A", "a@example.com")
	if _, err := config.gitAction(ctx, "demo", "ignore", []string{"main.js"}, "", "", "", ""); err == nil ||
		!strings.Contains(err.Error(), "already tracked") {
		t.Fatalf("ignore tracked error: %v", err)
	}
	if _, err := config.gitAction(ctx, "demo", "ignore", []string{".gitignore"}, "", "", "", ""); err == nil ||
		!strings.Contains(err.Error(), ".gitignore itself") {
		t.Fatalf("ignore .gitignore error: %v", err)
	}

	// A nearer negation outranks the root rule: refuse and roll back.
	writeProjectFile(t, projectRoot, "client/.gitignore", "!keep.txt\n")
	writeProjectFile(t, projectRoot, "client/keep.txt", "keep\n")
	before, err := os.ReadFile(filepath.Join(projectRoot, ".gitignore"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := config.gitAction(ctx, "demo", "ignore", []string{"client/keep.txt"}, "", "", "", ""); err == nil ||
		!strings.Contains(err.Error(), "nearer .gitignore") {
		t.Fatalf("ignore negated path error: %v", err)
	}
	after, err := os.ReadFile(filepath.Join(projectRoot, ".gitignore"))
	if err != nil || string(after) != string(before) {
		t.Fatalf(".gitignore not rolled back: %q, %v", after, err)
	}
}

// A project inside a repository rooted at the workspace: paths in the view
// are project-relative, and committing refuses staged files outside it.
func TestGitProjectInsideWorkspaceRepo(t *testing.T) {
	config, projectRoot := gitFixture(t)
	ctx := context.Background()
	otherRoot := filepath.Join(config.workspaceRoot, "other")
	if err := os.MkdirAll(otherRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := gitOutput(ctx, config.workspaceRoot, "init", "-b", "main"); err != nil {
		t.Fatal(err)
	}
	writeProjectFile(t, projectRoot, "main.js", "one\n")
	writeProjectFile(t, otherRoot, "other.js", "two\n")

	status, err := config.gitStatus(ctx, "demo")
	if err != nil {
		t.Fatal(err)
	}
	if !status.IsRepo || status.RepoRoot != "demo" {
		t.Fatalf("nested status: %+v", status)
	}
	if findGitFile(status, "main.js") == nil || findGitFile(status, "other/other.js") != nil {
		t.Fatalf("status should be scoped to the project: %+v", status.Files)
	}

	gitActionOK(t, config, "stage", []string{"main.js"}, "", "", "", "")
	// Stage the other project's file directly, behind the panel's back.
	if _, err := gitOutput(ctx, config.workspaceRoot, "add", "--", "other/other.js"); err != nil {
		t.Fatal(err)
	}
	if _, err := config.gitAction(ctx, "demo", "commit", nil, "init", "",
		"A", "a@example.com"); err == nil || !strings.Contains(err.Error(), "outside this project") {
		t.Fatalf("commit with outside staged file error: %v", err)
	}
	if _, err := gitOutput(ctx, config.workspaceRoot, "restore", "--staged", "--", "other/other.js"); err != nil {
		// No HEAD yet in this repo; remove from the index instead.
		if _, err := gitOutput(ctx, config.workspaceRoot, "rm", "--cached", "--", "other/other.js"); err != nil {
			t.Fatal(err)
		}
	}
	gitActionOK(t, config, "commit", nil, "init", "", "A", "a@example.com")
	status, _ = config.gitStatus(ctx, "demo")
	if len(status.Files) != 0 || len(status.Log) != 1 {
		t.Fatalf("after nested commit: %+v", status)
	}
}

// A staged rename reports both the new path and the original path.
func TestGitRenameStatus(t *testing.T) {
	config, projectRoot := gitFixture(t)
	ctx := context.Background()
	gitActionOK(t, config, "init", nil, "", "", "", "")
	writeProjectFile(t, projectRoot, "old.js", "one\n")
	gitActionOK(t, config, "stage", []string{"old.js"}, "", "", "", "")
	gitActionOK(t, config, "commit", nil, "init", "", "A", "a@example.com")
	if _, err := gitOutput(ctx, projectRoot, "mv", "old.js", "new.js"); err != nil {
		t.Fatal(err)
	}
	status, err := config.gitStatus(ctx, "demo")
	if err != nil {
		t.Fatal(err)
	}
	file := findGitFile(status, "new.js")
	if file == nil || file.OrigPath != "old.js" || !file.Staged {
		t.Fatalf("rename entry: %+v (all %+v)", file, status.Files)
	}
}
