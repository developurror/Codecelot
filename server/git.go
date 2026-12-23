package main

// Git work: status, diff, stage, unstage, ignore, discard, commit,
// branches, log, init, and push/pull attempts. Codecelot stores no
// credentials and runs git with hooks, credential helpers, terminal
// prompts, external diff
// tools, and global/system config switched off, so a remote that needs a
// login fails with a plain error instead of asking for a secret.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// One git command may run at most this long; output past the cap is cut.
const (
	gitTimeout       = 30 * time.Second
	gitOutputCap     = 8 << 20
	gitDiffCap       = 512 << 10
	gitLogLimit      = 30
	maxGitPaths      = 500
	maxCommitMessage = 10000
)

// errGitMissing marks "no git binary on the server" for route status codes.
var errGitMissing = errors.New("git is not installed on the server")

// gitStatusView is everything the Git panel shows for one project.
type gitStatusView struct {
	IsRepo   bool            `json:"isRepo"`
	RepoRoot string          `json:"repoRoot,omitempty"` // path from repo root to project; "" when the project is the repo root
	Branch   string          `json:"branch"`
	Upstream string          `json:"upstream,omitempty"`
	Ahead    int             `json:"ahead"`
	Behind   int             `json:"behind"`
	Detached bool            `json:"detached"`
	Files    []gitFileStatus `json:"files"`
	Branches []string        `json:"branches"`
	Log      []gitLogEntry   `json:"log"`
	Note     string          `json:"note,omitempty"`
}

// gitFileStatus is one changed file. Path is project-relative, except for
// files outside the project (OutsideProject), which stay repo-relative.
// Index/Worktree are the one-letter git codes ('.' means unchanged).
type gitFileStatus struct {
	Path           string `json:"path"`
	OrigPath       string `json:"origPath,omitempty"`
	Index          string `json:"index"`
	Worktree       string `json:"worktree"`
	Staged         bool   `json:"staged"`
	Unstaged       bool   `json:"unstaged"`
	Untracked      bool   `json:"untracked"`
	Conflicted     bool   `json:"conflicted"`
	OutsideProject bool   `json:"outsideProject"`
}

// gitLogEntry is one commit in the recent log.
type gitLogEntry struct {
	Hash    string `json:"hash"`
	Short   string `json:"short"`
	Author  string `json:"author"`
	Date    string `json:"date"`
	Subject string `json:"subject"`
}

// gitRepo is a discovered repository holding one project.
type gitRepo struct {
	projectRoot   string
	repoRoot      string
	projectPrefix string // slash path from repo root to project; "" at the root
}

// cappedBuffer keeps at most limit bytes and remembers it cut the rest.
type cappedBuffer struct {
	buffer    bytes.Buffer
	limit     int
	truncated bool
}

func (capped *cappedBuffer) Write(data []byte) (int, error) {
	room := capped.limit - capped.buffer.Len()
	if room >= len(data) {
		return capped.buffer.Write(data)
	}
	if room > 0 {
		_, _ = capped.buffer.Write(data[:room])
	}
	capped.truncated = true
	return len(data), nil
}

// gitEnvironment is the process environment with anything that could point
// git elsewhere removed, and prompts/global config switched off.
func gitEnvironment() []string {
	blocked := map[string]bool{
		"GIT_DIR": true, "GIT_WORK_TREE": true, "GIT_INDEX_FILE": true,
		"GIT_OBJECT_DIRECTORY": true, "GIT_ALTERNATE_OBJECT_DIRECTORIES": true,
		"GIT_NAMESPACE": true, "GIT_CEILING_DIRECTORIES": true,
		"GIT_DISCOVERY_ACROSS_FILESYSTEM": true, "GIT_CONFIG": true,
		"GIT_CONFIG_COUNT": true, "GIT_ASKPASS": true, "SSH_ASKPASS": true,
	}
	environment := []string{}
	for _, entry := range os.Environ() {
		name, _, _ := strings.Cut(entry, "=")
		if blocked[name] || strings.HasPrefix(name, "GIT_CONFIG_KEY_") ||
			strings.HasPrefix(name, "GIT_CONFIG_VALUE_") {
			continue
		}
		environment = append(environment, entry)
	}
	return append(environment,
		"GIT_TERMINAL_PROMPT=0",
		"GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_CONFIG_SYSTEM=/dev/null",
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_ATTR_NOSYSTEM=1",
		"LC_ALL=C",
	)
}

// runGit runs one git command in dir. extraConfig entries are extra -c
// settings (commit identity). Returns stdout, whether it was cut at the
// output cap, and the exit code. A non-zero exit is not an error here;
// callers decide. err is set only when git could not run at all.
func runGit(ctx context.Context, dir string, outputCap int, extraConfig []string, args ...string) (string, string, bool, int, error) {
	if _, err := exec.LookPath("git"); err != nil {
		return "", "", false, -1, errGitMissing
	}
	runCtx, cancel := context.WithTimeout(ctx, gitTimeout)
	defer cancel()

	// Hooks, fsmonitor, external diff, and credential helpers never run.
	// safe.directory only covers this one invocation; the repo root is
	// still checked to be inside the workspace before anything else runs.
	fullArgs := []string{
		"-c", "core.hooksPath=/dev/null",
		"-c", "core.fsmonitor=false",
		"-c", "diff.external=",
		"-c", "credential.helper=",
		"-c", "safe.directory=*",
	}
	for _, setting := range extraConfig {
		fullArgs = append(fullArgs, "-c", setting)
	}
	fullArgs = append(fullArgs, args...)

	command := exec.CommandContext(runCtx, "git", fullArgs...)
	command.Dir = dir
	command.Env = gitEnvironment()
	stdout := &cappedBuffer{limit: outputCap}
	stderr := &cappedBuffer{limit: 64 << 10}
	command.Stdout = stdout
	command.Stderr = stderr
	runErr := command.Run()
	if runCtx.Err() == context.DeadlineExceeded {
		return "", "", false, -1, errors.New("git took too long and was stopped")
	}
	exitCode := 0
	if runErr != nil {
		var exitError *exec.ExitError
		if errors.As(runErr, &exitError) {
			exitCode = exitError.ExitCode()
		} else {
			return "", "", false, -1, runErr
		}
	}
	return stdout.buffer.String(), stderr.buffer.String(), stdout.truncated, exitCode, nil
}

// cleanGitError turns git's stderr into a plain message for the screen.
func cleanGitError(stderr string, fallback string) error {
	lines := []string{}
	for _, line := range strings.Split(strings.TrimSpace(stderr), "\n") {
		line = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "fatal:"))
		line = strings.TrimSpace(strings.TrimPrefix(line, "error:"))
		if line != "" {
			lines = append(lines, line)
		}
		if len(lines) >= 5 {
			break
		}
	}
	if len(lines) == 0 {
		return errors.New(fallback)
	}
	return errors.New(strings.Join(lines, "\n"))
}

// gitOutput runs one git command and errors plainly on a non-zero exit.
func gitOutput(ctx context.Context, dir string, args ...string) (string, error) {
	stdout, stderr, _, exitCode, err := runGit(ctx, dir, gitOutputCap, nil, args...)
	if err != nil {
		return "", err
	}
	if exitCode != 0 {
		return "", cleanGitError(stderr, "git command failed")
	}
	return stdout, nil
}

// discoverGitRepo finds the repository holding a project. isRepo is false
// (with no error) when the project is not in a repository. A repository
// whose root is outside the workspace is refused.
func (config serverConfig) discoverGitRepo(ctx context.Context, project string) (repo gitRepo, isRepo bool, err error) {
	projectRoot, err := config.existingProjectRoot(project)
	if err != nil {
		return gitRepo{}, false, err
	}
	repo.projectRoot = projectRoot
	stdout, _, _, exitCode, err := runGit(ctx, projectRoot, gitOutputCap, nil,
		"rev-parse", "--show-toplevel")
	if err != nil {
		return gitRepo{}, false, err
	}
	if exitCode != 0 {
		return repo, false, nil
	}
	repoRoot, err := filepath.EvalSymlinks(strings.TrimSpace(stdout))
	if err != nil {
		return gitRepo{}, false, err
	}
	workspaceRoot, err := filepath.EvalSymlinks(config.workspaceRoot)
	if err != nil {
		return gitRepo{}, false, err
	}
	if repoRoot != workspaceRoot && !isInsideDir(workspaceRoot, repoRoot) {
		return gitRepo{}, false, errors.New("this project's Git repository root is outside the workspace folder; Codecelot only works on repositories inside it")
	}
	prefix, err := filepath.Rel(repoRoot, projectRoot)
	if err != nil {
		return gitRepo{}, false, err
	}
	if prefix == "." {
		prefix = ""
	}
	repo.repoRoot = repoRoot
	repo.projectPrefix = filepath.ToSlash(prefix)
	return repo, true, nil
}

// projectRelativePath turns a repo-relative path into a project-relative
// one. Files outside the project keep their repo-relative path.
func (repo gitRepo) projectRelativePath(repoPath string) (string, bool) {
	if repo.projectPrefix == "" {
		return repoPath, false
	}
	if repoPath == repo.projectPrefix {
		return ".", false
	}
	if strings.HasPrefix(repoPath, repo.projectPrefix+"/") {
		return strings.TrimPrefix(repoPath, repo.projectPrefix+"/"), false
	}
	return repoPath, true
}

// repoRelativePath turns a project-relative path into a repo-relative one.
func (repo gitRepo) repoRelativePath(projectPath string) string {
	if repo.projectPrefix == "" {
		return projectPath
	}
	return repo.projectPrefix + "/" + projectPath
}

// parseGitStatus reads `status --porcelain=v2 --branch -z` output into the
// view. Paths in that output are repo-relative.
func (repo gitRepo) parseGitStatus(view *gitStatusView, output string) {
	fields := strings.Split(output, "\x00")
	for index := 0; index < len(fields); index++ {
		field := fields[index]
		if field == "" {
			continue
		}
		if strings.HasPrefix(field, "# branch.") {
			rest := strings.TrimPrefix(field, "# branch.")
			name, value, _ := strings.Cut(rest, " ")
			switch name {
			case "head":
				if strings.HasPrefix(value, "(detached") {
					view.Detached = true
				} else {
					view.Branch = value
				}
			case "upstream":
				view.Upstream = value
			case "ab":
				// Value looks like "+2 -1".
				for _, part := range strings.Fields(value) {
					if strings.HasPrefix(part, "+") {
						view.Ahead, _ = strconv.Atoi(part[1:])
					}
					if strings.HasPrefix(part, "-") {
						view.Behind, _ = strconv.Atoi(part[1:])
					}
				}
			}
			continue
		}

		kind := field[0]
		var file gitFileStatus
		var repoPath, origRepoPath string
		switch kind {
		case '1': // ordinary change: 8 fixed fields, then the path
			parts := strings.SplitN(field, " ", 9)
			if len(parts) < 9 {
				continue
			}
			file.Index, file.Worktree = parts[1][:1], parts[1][1:2]
			repoPath = parts[8]
		case '2': // rename/copy: 9 fixed fields, path, then orig path field
			parts := strings.SplitN(field, " ", 10)
			if len(parts) < 10 {
				continue
			}
			file.Index, file.Worktree = parts[1][:1], parts[1][1:2]
			repoPath = parts[9]
			if index+1 < len(fields) {
				index++
				origRepoPath = fields[index]
			}
		case 'u': // unmerged: 10 fixed fields, then the path
			parts := strings.SplitN(field, " ", 11)
			if len(parts) < 11 {
				continue
			}
			file.Index, file.Worktree = parts[1][:1], parts[1][1:2]
			repoPath = parts[10]
			file.Conflicted = true
		case '?':
			file.Index, file.Worktree = "?", "?"
			file.Untracked = true
			repoPath = strings.TrimPrefix(field, "? ")
		default:
			continue
		}
		file.Path, file.OutsideProject = repo.projectRelativePath(repoPath)
		if origRepoPath != "" {
			origPath, origOutside := repo.projectRelativePath(origRepoPath)
			file.OrigPath = origPath
			if origOutside {
				file.OutsideProject = true
			}
		}
		if !file.Untracked {
			file.Staged = file.Index != "." && file.Index != "?"
			file.Unstaged = file.Worktree != "." && file.Worktree != "?"
			if file.Index == "U" || file.Worktree == "U" ||
				(file.Index == "A" && file.Worktree == "A") ||
				(file.Index == "D" && file.Worktree == "D") {
				file.Conflicted = true
			}
		}
		view.Files = append(view.Files, file)
	}
}

// gitBranches lists local branch names.
func (repo gitRepo) gitBranches(ctx context.Context) []string {
	output, err := gitOutput(ctx, repo.projectRoot,
		"for-each-ref", "--format=%(refname:short)", "refs/heads/")
	if err != nil {
		return []string{}
	}
	branches := []string{}
	for _, line := range strings.Split(strings.TrimSpace(output), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			branches = append(branches, line)
		}
	}
	return branches
}

// gitLog reads the newest commits. An empty repository has an empty log.
func (repo gitRepo) gitLog(ctx context.Context) []gitLogEntry {
	output, err := gitOutput(ctx, repo.projectRoot,
		"log", "-n", strconv.Itoa(gitLogLimit), "--date=iso-strict",
		"--pretty=format:%H%x1f%h%x1f%an%x1f%ad%x1f%s%x1e")
	if err != nil {
		return []gitLogEntry{}
	}
	entries := []gitLogEntry{}
	for _, record := range strings.Split(output, "\x1e") {
		record = strings.Trim(record, "\n")
		if record == "" {
			continue
		}
		parts := strings.SplitN(record, "\x1f", 5)
		if len(parts) < 5 {
			continue
		}
		entries = append(entries, gitLogEntry{
			Hash: parts[0], Short: parts[1], Author: parts[2],
			Date: parts[3], Subject: parts[4],
		})
	}
	return entries
}

// gitStatus returns the full Git view for one project. Not being in a
// repository is a normal answer (IsRepo false with a Note), not an error.
func (config serverConfig) gitStatus(ctx context.Context, project string) (gitStatusView, error) {
	view := gitStatusView{Files: []gitFileStatus{}, Branches: []string{}, Log: []gitLogEntry{}}
	repo, isRepo, err := config.discoverGitRepo(ctx, project)
	if err != nil {
		return view, err
	}
	if !isRepo {
		view.Note = "This project is not inside a Git repository yet. Initialize one here to start tracking changes."
		return view, nil
	}
	view.IsRepo = true
	view.RepoRoot = repo.projectPrefix

	// Scoped to the project subtree; branch headers still come along.
	output, err := gitOutput(ctx, repo.projectRoot,
		"status", "--porcelain=v2", "--branch", "-z",
		"--untracked-files=all", "--", ".")
	if err != nil {
		return view, err
	}
	repo.parseGitStatus(&view, output)
	view.Branches = repo.gitBranches(ctx)
	view.Log = repo.gitLog(ctx)
	return view, nil
}

// gitDiff returns the diff for one project-relative path: staged changes
// when staged is true, otherwise working-tree changes. An untracked file
// gets a synthesized all-added diff. Secret/binary files get a plain note.
func (config serverConfig) gitDiff(ctx context.Context, project, path string, staged bool) (string, error) {
	clean := cleanHistoryPath(path)
	if clean == "" || clean == "." {
		return "", errors.New("missing file path")
	}
	if secretFileName(clean) {
		return fmt.Sprintf("%s looks like a secret file; its diff is not shown.", clean), nil
	}
	repo, isRepo, err := config.discoverGitRepo(ctx, project)
	if err != nil {
		return "", err
	}
	if !isRepo {
		return "", errors.New("this project is not inside a Git repository yet")
	}
	absolutePath, err := resolveProjectPath(repo.projectRoot, clean)
	if err != nil {
		return "", err
	}
	if secretFileName(absolutePath) {
		return fmt.Sprintf("%s looks like a secret file; its diff is not shown.", clean), nil
	}

	// Untracked (not in the index): git diff has nothing to say, so build
	// the all-added diff from the file itself.
	_, _, _, lsExit, err := runGit(ctx, repo.projectRoot, gitOutputCap, nil,
		"ls-files", "--error-unmatch", "--", clean)
	if err != nil {
		return "", err
	}
	if lsExit != 0 {
		if staged {
			return "", nil
		}
		content, err := readLimitedFile(absolutePath)
		if errors.Is(err, fs.ErrNotExist) {
			return "", nil
		}
		if err != nil {
			return "", err
		}
		if strings.ContainsRune(string(content), '\x00') {
			return fmt.Sprintf("%s is a binary file; no text diff.", clean), nil
		}
		return unifiedDiff(clean, "", string(content)), nil
	}

	args := []string{"diff", "--no-color", "--no-ext-diff", "--no-textconv"}
	if staged {
		args = append(args, "--cached")
	}
	args = append(args, "--", clean)
	stdout, stderr, truncated, exitCode, err := runGit(ctx, repo.projectRoot, gitDiffCap, nil, args...)
	if err != nil {
		return "", err
	}
	if exitCode != 0 {
		return "", cleanGitError(stderr, "git diff failed")
	}
	if truncated {
		stdout += "\n[diff truncated]\n"
	}
	return stdout, nil
}

// validateGitPaths checks action paths: confined to the project (a deleted
// file still counts), and for staging, not secret/protected. Returns the
// cleaned project-relative paths.
func validateGitPaths(repo gitRepo, paths []string, forStaging bool) ([]string, error) {
	if len(paths) == 0 {
		return nil, errors.New("no files given")
	}
	if len(paths) > maxGitPaths {
		return nil, fmt.Errorf("too many files at once (limit %d)", maxGitPaths)
	}
	cleaned := make([]string, 0, len(paths))
	seen := map[string]bool{}
	for _, path := range paths {
		clean := cleanHistoryPath(path)
		if clean == "" || clean == "." {
			return nil, errors.New("missing file path")
		}
		resolved, err := resolveProjectPath(repo.projectRoot, clean)
		if err != nil {
			return nil, err
		}
		if forStaging {
			if secretFileName(clean) || secretFileName(resolved) {
				return nil, fmt.Errorf("refused: %s looks like a secret file; it is never staged", clean)
			}
			if err := protectedToolPath(clean); err != nil {
				return nil, errors.New("refused: files inside .git, .codecelot, or node_modules are never staged")
			}
		}
		if !seen[clean] {
			seen[clean] = true
			cleaned = append(cleaned, clean)
		}
	}
	return cleaned, nil
}

// fileCountText says "1 file" or "3 files".
func fileCountText(count int) string {
	if count == 1 {
		return "1 file"
	}
	return fmt.Sprintf("%d files", count)
}

// gitIgnorePattern returns one exact, project-root-anchored pattern for a
// path. Gitignore glob characters in the real name are escaped, so a file
// called "notes[1].txt" does not accidentally ignore its neighbours.
func gitIgnorePattern(path string, isDir bool) (string, error) {
	if strings.ContainsAny(path, "\r\n") {
		return "", fmt.Errorf("refused: %q contains a line break, so it cannot be written safely to .gitignore", path)
	}
	var pattern strings.Builder
	pattern.WriteByte('/')
	for _, char := range path {
		if strings.ContainsRune(`\#!*?[] `, char) {
			pattern.WriteByte('\\')
		}
		pattern.WriteRune(char)
	}
	if isDir {
		pattern.WriteByte('/')
	}
	return pattern.String(), nil
}

// gitPathIgnored asks Git itself whether the current ignore rules already
// cover path. This catches rules in parent or nested .gitignore files and
// avoids appending a duplicate pattern.
func (repo gitRepo) gitPathIgnored(ctx context.Context, path string, isDir bool) (bool, error) {
	checkPath := path
	if isDir {
		checkPath += "/"
	}
	_, stderr, _, exitCode, err := runGit(ctx, repo.projectRoot, gitOutputCap, nil,
		"check-ignore", "-q", "--", checkPath)
	if err != nil {
		return false, err
	}
	if exitCode == 0 {
		return true, nil
	}
	if exitCode == 1 {
		return false, nil
	}
	return false, cleanGitError(stderr, "git check-ignore failed")
}

// writeGitIgnore atomically replaces .gitignore, preserving its mode when
// it already exists. The temporary file stays in the project root, so the
// rename cannot cross into another filesystem or folder.
func writeGitIgnore(projectRoot string, content []byte, mode fs.FileMode) error {
	temp, err := os.CreateTemp(projectRoot, ".gitignore.codecelot-*")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)
	if _, err := temp.Write(content); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Chmod(mode); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(tempPath, filepath.Join(projectRoot, ".gitignore"))
}

// gitIdentity picks the commit author: given values first, then the repo's
// local config. The error names what is missing.
func (repo gitRepo) gitIdentity(ctx context.Context, authorName, authorEmail string) (string, string, error) {
	name := strings.TrimSpace(authorName)
	email := strings.TrimSpace(authorEmail)
	if name == "" {
		if output, err := gitOutput(ctx, repo.projectRoot, "config", "--local", "--get", "user.name"); err == nil {
			name = strings.TrimSpace(output)
		}
	}
	if email == "" {
		if output, err := gitOutput(ctx, repo.projectRoot, "config", "--local", "--get", "user.email"); err == nil {
			email = strings.TrimSpace(output)
		}
	}
	if name == "" && email == "" {
		return "", "", errors.New("a commit needs an author name and email: fill them in, or set user.name and user.email in this repository's local Git config")
	}
	if name == "" {
		return "", "", errors.New("a commit needs an author name: fill it in, or set user.name in this repository's local Git config")
	}
	if email == "" {
		return "", "", errors.New("a commit needs an author email: fill it in, or set user.email in this repository's local Git config")
	}
	if strings.ContainsAny(name, "\n\r<>") {
		return "", "", errors.New("author name must not contain line breaks or angle brackets")
	}
	if strings.ContainsAny(email, "\n\r<> ") || !strings.Contains(email, "@") {
		return "", "", errors.New("author email does not look like an email address")
	}
	return name, email, nil
}

// gitHeadExists reports whether the repository has any commit yet.
func (repo gitRepo) gitHeadExists(ctx context.Context) bool {
	_, _, _, exitCode, err := runGit(ctx, repo.projectRoot, gitOutputCap, nil,
		"rev-parse", "--verify", "--quiet", "HEAD")
	return err == nil && exitCode == 0
}

// gitBranchExists reports whether a local branch exists.
func (repo gitRepo) gitBranchExists(ctx context.Context, branch string) bool {
	_, _, _, exitCode, err := runGit(ctx, repo.projectRoot, gitOutputCap, nil,
		"show-ref", "--verify", "--quiet", "refs/heads/"+branch)
	return err == nil && exitCode == 0
}

// validateBranchName checks a branch name the way git itself would.
func (repo gitRepo) validateBranchName(ctx context.Context, branch string) (string, error) {
	branch = strings.TrimSpace(branch)
	if branch == "" {
		return "", errors.New("missing branch name")
	}
	if strings.HasPrefix(branch, "-") {
		return "", fmt.Errorf("branch name %q must not start with a dash", branch)
	}
	_, _, _, exitCode, err := runGit(ctx, repo.projectRoot, gitOutputCap, nil,
		"check-ref-format", "refs/heads/"+branch)
	if err != nil {
		return "", err
	}
	if exitCode != 0 {
		return "", fmt.Errorf("%q is not a valid branch name", branch)
	}
	return branch, nil
}

// gitAction runs one Git action and returns a plain summary. Actions:
// init, stage, unstage, ignore, discard, commit, branch-create,
// branch-switch, branch-create-switch, push, pull. Paths are
// project-relative. Push and pull never prompt for or store credentials
// (see the file header).
func (config serverConfig) gitAction(ctx context.Context, project, action string, paths []string, message, branch, authorName, authorEmail string) (string, error) {
	switch action {
	case "init", "stage", "unstage", "ignore", "discard", "commit",
		"branch-create", "branch-switch", "branch-create-switch", "push", "pull":
	default:
		return "", fmt.Errorf("unsupported Git action %q", action)
	}

	repo, isRepo, err := config.discoverGitRepo(ctx, project)
	if err != nil {
		return "", err
	}

	if action == "init" {
		if isRepo {
			if repo.projectPrefix == "" {
				return "", errors.New("this project is already a Git repository")
			}
			return "", fmt.Errorf("this project is already inside a Git repository (its root is %s above the project)", repo.projectPrefix)
		}
		if _, err := gitOutput(ctx, repo.projectRoot, "init", "-b", "main"); err != nil {
			return "", err
		}
		return "Initialized a Git repository in " + project + " on branch main. No remote was added.", nil
	}
	if !isRepo {
		return "", errors.New("this project is not inside a Git repository yet; initialize one first")
	}

	switch action {
	case "stage":
		cleaned, err := validateGitPaths(repo, paths, true)
		if err != nil {
			return "", err
		}
		args := append([]string{"add", "-A", "--"}, cleaned...)
		if _, err := gitOutput(ctx, repo.projectRoot, args...); err != nil {
			return "", err
		}
		return "Staged " + fileCountText(len(cleaned)) + ".", nil

	case "unstage":
		cleaned, err := validateGitPaths(repo, paths, false)
		if err != nil {
			return "", err
		}
		args := append([]string{"restore", "--staged", "--"}, cleaned...)
		if _, err := gitOutput(ctx, repo.projectRoot, args...); err != nil {
			// Before the first commit there is no HEAD to restore from;
			// removing from the index is the same thing there.
			if repo.gitHeadExists(ctx) {
				return "", err
			}
			fallback := append([]string{"rm", "--cached", "-r", "--ignore-unmatch", "--"}, cleaned...)
			if _, fallbackErr := gitOutput(ctx, repo.projectRoot, fallback...); fallbackErr != nil {
				return "", err
			}
		}
		return "Unstaged " + fileCountText(len(cleaned)) + ".", nil

	case "ignore":
		cleaned, err := validateGitPaths(repo, paths, false)
		if err != nil {
			return "", err
		}
		type ignoreTarget struct {
			path    string
			isDir   bool
			pattern string
		}
		targets := []ignoreTarget{}
		for _, path := range cleaned {
			if path == ".gitignore" {
				return "", errors.New("refused: .gitignore itself is not added to .gitignore; stage it if the ignore rules should be shared")
			}
			for _, segment := range strings.Split(path, "/") {
				if segment == ".git" {
					return "", errors.New("refused: files inside .git are never added to .gitignore")
				}
			}
			full, err := resolveProjectPath(repo.projectRoot, path)
			if err != nil {
				return "", err
			}
			info, err := os.Stat(full)
			if err != nil {
				if os.IsNotExist(err) {
					return "", fmt.Errorf("refused: %s does not exist; only untracked files and folders can be ignored", path)
				}
				return "", err
			}
			_, _, _, exitCode, err := runGit(ctx, repo.projectRoot, gitOutputCap, nil,
				"ls-files", "--error-unmatch", "--", path)
			if err != nil {
				return "", err
			}
			if exitCode == 0 {
				return "", fmt.Errorf("refused: %s is already tracked by Git; adding it to .gitignore would not untrack it", path)
			}
			ignored, err := repo.gitPathIgnored(ctx, path, info.IsDir())
			if err != nil {
				return "", err
			}
			if ignored {
				continue
			}
			pattern, err := gitIgnorePattern(path, info.IsDir())
			if err != nil {
				return "", err
			}
			targets = append(targets, ignoreTarget{path: path, isDir: info.IsDir(), pattern: pattern})
		}
		if len(targets) == 0 {
			if len(cleaned) == 1 {
				return cleaned[0] + " is already ignored by Git.", nil
			}
			return "Those files are already ignored by Git.", nil
		}

		gitIgnorePath, err := resolveProjectPath(repo.projectRoot, ".gitignore")
		if err != nil {
			return "", err
		}
		original := []byte{}
		mode := fs.FileMode(0o644)
		existed := false
		if info, err := os.Stat(gitIgnorePath); err == nil {
			if info.IsDir() {
				return "", errors.New("refused: .gitignore is a folder, so ignore rules cannot be added to it")
			}
			if info.Size() > 1<<20 {
				return "", errors.New("refused: .gitignore is larger than 1 MiB; add the rule in a terminal instead")
			}
			mode = info.Mode().Perm()
			existed = true
			original, err = os.ReadFile(gitIgnorePath)
			if err != nil {
				return "", err
			}
			if bytes.Contains(original, []byte{0}) {
				return "", errors.New("refused: .gitignore contains binary data; add the rule in a terminal instead")
			}
		} else if !os.IsNotExist(err) {
			return "", err
		}
		if existed {
			config.snapshotDiskFileHistory(project, repo.projectRoot, ".gitignore", "before ignore")
		}
		updated := append([]byte{}, original...)
		if len(updated) > 0 && updated[len(updated)-1] != '\n' {
			updated = append(updated, '\n')
		}
		for _, target := range targets {
			updated = append(updated, target.pattern...)
			updated = append(updated, '\n')
		}
		if err := writeGitIgnore(repo.projectRoot, updated, mode); err != nil {
			return "", err
		}
		// A nearer .gitignore can contain a negation that outranks the
		// project-root rule. Verify with Git and roll back rather than
		// claiming success while the file stays untracked.
		for _, target := range targets {
			ignored, err := repo.gitPathIgnored(ctx, target.path, target.isDir)
			if err != nil || !ignored {
				if existed {
					_ = writeGitIgnore(repo.projectRoot, original, mode)
				} else {
					_ = os.Remove(gitIgnorePath)
				}
				if err != nil {
					return "", err
				}
				return "", fmt.Errorf("refused: a nearer .gitignore rule still un-ignores %s, so the project .gitignore was left unchanged", target.path)
			}
		}
		if len(targets) == 1 {
			return "Added " + targets[0].path + " to .gitignore.", nil
		}
		return "Added " + fileCountText(len(targets)) + " to .gitignore.", nil

	case "discard":
		cleaned, err := validateGitPaths(repo, paths, false)
		if err != nil {
			return "", err
		}
		// Snapshot first so a discard is undoable from the timeline.
		for _, path := range cleaned {
			config.snapshotDiskFileHistory(project, repo.projectRoot, path, "before discard")
		}
		// Tracked files go back to the index version; untracked files are
		// removed. Ask git which is which instead of guessing.
		tracked := []string{}
		untracked := []string{}
		for _, path := range cleaned {
			_, _, _, exitCode, err := runGit(ctx, repo.projectRoot, gitOutputCap, nil,
				"ls-files", "--error-unmatch", "--", path)
			if err != nil {
				return "", err
			}
			if exitCode == 0 {
				tracked = append(tracked, path)
			} else {
				untracked = append(untracked, path)
			}
		}
		if len(tracked) > 0 {
			args := append([]string{"restore", "--worktree", "--"}, tracked...)
			if _, err := gitOutput(ctx, repo.projectRoot, args...); err != nil {
				return "", err
			}
		}
		for _, path := range untracked {
			full, err := resolveProjectPath(repo.projectRoot, path)
			if err != nil {
				return "", err
			}
			if err := os.Remove(full); err != nil && !os.IsNotExist(err) {
				return "", err
			}
		}
		return "Discarded changes in " + fileCountText(len(cleaned)) + ". A timeline snapshot was kept first.", nil

	case "push", "pull":
		return repo.gitRemoteAction(ctx, action)

	case "commit":
		message = strings.TrimSpace(message)
		if message == "" {
			return "", errors.New("a commit needs a message")
		}
		if len(message) > maxCommitMessage {
			return "", fmt.Errorf("commit message is longer than %d characters", maxCommitMessage)
		}
		name, email, err := repo.gitIdentity(ctx, authorName, authorEmail)
		if err != nil {
			return "", err
		}
		// A commit records the whole index, so refuse when staged files
		// sit outside this project (repository root above the project):
		// they would be committed without ever showing in this panel.
		// Committing with a pathspec instead would wrongly sweep in
		// unstaged edits, so that is not an option.
		stagedOutput, err := gitOutput(ctx, repo.projectRoot,
			"diff", "--cached", "--name-only", "-z")
		if err != nil {
			return "", err
		}
		stagedInProject, stagedOutside := 0, 0
		for _, stagedPath := range strings.Split(stagedOutput, "\x00") {
			if stagedPath == "" {
				continue
			}
			if _, outside := repo.projectRelativePath(stagedPath); outside {
				stagedOutside++
			} else {
				stagedInProject++
			}
		}
		if stagedInProject == 0 && stagedOutside == 0 {
			return "", errors.New("nothing is staged; stage files first")
		}
		if stagedOutside > 0 {
			verb := "are"
			if stagedOutside == 1 {
				verb = "is"
			}
			return "", fmt.Errorf("%s %s staged outside this project in the same repository; commit or unstage them from their own project first, so nothing is committed unseen", fileCountText(stagedOutside), verb)
		}
		identity := []string{"user.name=" + name, "user.email=" + email}
		_, stderr, _, exitCode, err := runGit(ctx, repo.projectRoot, gitOutputCap, identity,
			"commit", "--no-verify", "--no-gpg-sign", "-m", message)
		if err != nil {
			return "", err
		}
		if exitCode != 0 {
			return "", cleanGitError(stderr, "git commit failed")
		}
		short := ""
		if output, err := gitOutput(ctx, repo.projectRoot, "rev-parse", "--short", "HEAD"); err == nil {
			short = strings.TrimSpace(output)
		}
		firstLine, _, _ := strings.Cut(message, "\n")
		if short != "" {
			return fmt.Sprintf("Committed %s: %s", short, firstLine), nil
		}
		return "Committed: " + firstLine, nil

	case "branch-create", "branch-switch", "branch-create-switch":
		branch, err := repo.validateBranchName(ctx, branch)
		if err != nil {
			return "", err
		}
		exists := repo.gitBranchExists(ctx, branch)
		if action == "branch-switch" {
			if !exists {
				return "", fmt.Errorf("branch %q does not exist in this repository", branch)
			}
			if _, err := gitOutput(ctx, repo.projectRoot, "switch", branch); err != nil {
				return "", err
			}
			return "Switched to branch " + branch + ".", nil
		}
		if exists {
			return "", fmt.Errorf("branch %q already exists", branch)
		}
		if action == "branch-create" {
			if !repo.gitHeadExists(ctx) {
				return "", errors.New("make a first commit before creating branches")
			}
			if _, err := gitOutput(ctx, repo.projectRoot, "branch", branch); err != nil {
				return "", err
			}
			return "Created branch " + branch + ".", nil
		}
		if _, err := gitOutput(ctx, repo.projectRoot, "switch", "-c", branch); err != nil {
			return "", err
		}
		return "Created and switched to branch " + branch + ".", nil
	}
	return "", fmt.Errorf("unsupported Git action %q", action)
}

// gitRemoteAction attempts push or pull with no credential prompts and
// no stored secrets. A remote that needs a login fails plainly; a remote
// that needs none (local path, public pull) works.
func (repo gitRepo) gitRemoteAction(ctx context.Context, action string) (string, error) {
	remoteOutput, err := gitOutput(ctx, repo.projectRoot, "remote")
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(remoteOutput) == "" {
		return "", fmt.Errorf("cannot %s: this repository has no remote configured. Add one with git remote add in a terminal; Codecelot does not store credentials", action)
	}
	args := []string{action}
	if action == "pull" {
		args = append(args, "--no-edit")
	}
	stdout, stderr, _, exitCode, err := runGit(ctx, repo.projectRoot, gitOutputCap, nil, args...)
	if err != nil {
		return "", err
	}
	if exitCode != 0 {
		detail := cleanGitError(stderr, "git "+action+" failed").Error()
		lower := strings.ToLower(detail)
		if strings.Contains(lower, "authentication") || strings.Contains(lower, "permission denied") ||
			strings.Contains(lower, "could not read username") || strings.Contains(lower, "terminal prompts disabled") ||
			strings.Contains(lower, "403") || strings.Contains(lower, "401") {
			return "", fmt.Errorf("cannot %s: the remote needs credentials and Codecelot does not store or ask for secrets. Push or pull from your own terminal instead. (%s)", action, detail)
		}
		return "", errors.New(detail)
	}
	summary := strings.TrimSpace(stdout)
	if summary == "" {
		summary = strings.TrimSpace(stderr)
	}
	if summary == "" {
		if action == "push" {
			return "Pushed.", nil
		}
		return "Pulled.", nil
	}
	lines := strings.Split(summary, "\n")
	if len(lines) > 3 {
		lines = lines[:3]
	}
	verb := "Pushed"
	if action == "pull" {
		verb = "Pulled"
	}
	return verb + ": " + strings.Join(lines, " "), nil
}

// handleGitStatus returns the Git view for ?project=.
func (config serverConfig) handleGitStatus(response http.ResponseWriter, request *http.Request) {
	status, err := config.gitStatus(request.Context(), request.URL.Query().Get("project"))
	if err != nil {
		writeGitError(response, err)
		return
	}
	writeJSON(response, http.StatusOK, status)
}

// handleGitDiff returns {diff} for ?project=&path=&staged=1.
func (config serverConfig) handleGitDiff(response http.ResponseWriter, request *http.Request) {
	query := request.URL.Query()
	staged := query.Get("staged") == "1" || query.Get("staged") == "true"
	diff, err := config.gitDiff(request.Context(), query.Get("project"), query.Get("path"), staged)
	if err != nil {
		writeGitError(response, err)
		return
	}
	writeJSON(response, http.StatusOK, map[string]any{"diff": diff})
}

// handleGitAction runs one local Git action, then returns the fresh status
// alongside the summary so the panel updates in one round trip.
func (config serverConfig) handleGitAction(response http.ResponseWriter, request *http.Request) {
	var body struct {
		Project     string   `json:"project"`
		Action      string   `json:"action"`
		Paths       []string `json:"paths"`
		Message     string   `json:"message"`
		Branch      string   `json:"branch"`
		AuthorName  string   `json:"authorName"`
		AuthorEmail string   `json:"authorEmail"`
	}
	decoder := json.NewDecoder(io.LimitReader(request.Body, 256<<10))
	if err := decoder.Decode(&body); err != nil {
		writeError(response, http.StatusBadRequest, errors.New("expected a JSON body like {\"project\": \"...\", \"action\": \"stage\", \"paths\": [\"main.js\"]}"))
		return
	}
	summary, err := config.gitAction(request.Context(), body.Project, body.Action,
		body.Paths, body.Message, body.Branch, body.AuthorName, body.AuthorEmail)
	if err != nil {
		writeGitError(response, err)
		return
	}
	status, statusErr := config.gitStatus(request.Context(), body.Project)
	if statusErr != nil {
		status = gitStatusView{
			Files: []gitFileStatus{}, Branches: []string{}, Log: []gitLogEntry{},
			Note: "The action worked, but reading the new status failed: " + statusErr.Error(),
		}
	}
	writeJSON(response, http.StatusOK, map[string]any{"summary": summary, "status": status})
}

// writeGitError maps a Git error to a status code: missing git is a server
// problem, everything else here is a plain refusal the user can act on.
func writeGitError(response http.ResponseWriter, err error) {
	if errors.Is(err, errGitMissing) {
		writeError(response, http.StatusInternalServerError, err)
		return
	}
	writeError(response, http.StatusBadRequest, err)
}
