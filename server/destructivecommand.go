package main

// Destructive terminal commands get the destructive permission class,
// whatever tool carries them. Without this, `rm notes.txt` through
// run_command/run_terminal_command rode the Build / Run "allow" and
// bypassed Destructive "ask" (P1-6, 2026-12-22). Classification is
// conservative: known delete/overwrite shapes only, so ordinary
// build/test/run commands keep their class. It is a permission
// prompt, not a sandbox — a checkpoint is still made first.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// destructiveCommandReason returns why argv is destructive, or "".
// exists reports whether a project-relative path is already there
// (mv/cp onto an existing file overwrites it); nil means unknown.
func destructiveCommandReason(argv []string, exists func(string) bool) string {
	argv = stripCommandPrefixes(argv)
	if len(argv) == 0 {
		return ""
	}
	name := filepath.Base(argv[0])
	args := argv[1:]
	switch name {
	case "rm", "rmdir", "unlink", "shred":
		return name + " deletes files"
	case "truncate":
		return "truncate empties or shrinks a file"
	case "kill", "killall", "pkill":
		return name + " stops processes"
	case "dd":
		for _, arg := range args {
			if strings.HasPrefix(arg, "of=") && arg != "of=/dev/null" {
				return "dd overwrites " + strings.TrimPrefix(arg, "of=")
			}
		}
	case "mv", "cp":
		if reason := overwriteReason(name, args, exists); reason != "" {
			return reason
		}
	case "ln":
		for _, arg := range args {
			if arg == "-f" || arg == "--force" || (strings.HasPrefix(arg, "-") && strings.Contains(arg, "f")) {
				return "ln -f replaces an existing file"
			}
		}
	case "tee":
		for _, arg := range args {
			if arg == "-a" || arg == "--append" {
				return ""
			}
		}
		if len(nonFlagArgs(args)) > 0 {
			return "tee truncates its output file"
		}
	case "chmod", "chown":
		for _, arg := range args {
			if arg == "-R" || arg == "--recursive" {
				return name + " -R rewrites permissions across a tree"
			}
		}
	case "find":
		for index, arg := range args {
			if arg == "-delete" {
				return "find -delete deletes matched files"
			}
			if (arg == "-exec" || arg == "-execdir") && index+1 < len(args) {
				if reason := destructiveCommandReason(args[index+1:], exists); reason != "" {
					return reason
				}
			}
		}
	case "xargs":
		// xargs runs the command after its own flags; find that word.
		for index, arg := range args {
			if !strings.HasPrefix(arg, "-") {
				return destructiveCommandReason(args[index:], exists)
			}
		}
		return "xargs without a named command runs rm by default"
	case "git":
		return destructiveGitReason(args)
	case "rsync":
		for _, arg := range args {
			if arg == "--delete" || strings.HasPrefix(arg, "--delete-") {
				return "rsync --delete removes files at the destination"
			}
		}
	case "docker", "podman":
		joined := strings.Join(args, " ")
		if strings.Contains(joined, "volume rm") || strings.Contains(joined, "system prune") ||
			strings.Contains(joined, "volume prune") || strings.Contains(joined, "rmi") {
			return name + " removes volumes or images"
		}
	case "kubectl":
		if len(args) > 0 && args[0] == "delete" {
			return "kubectl delete removes cluster resources"
		}
	case "terraform", "tofu":
		if len(args) > 0 && args[0] == "destroy" {
			return name + " destroy tears down infrastructure"
		}
	case "dropdb":
		return "dropdb deletes a database"
	case "sh", "bash", "zsh", "dash":
		for index, arg := range args {
			if strings.HasPrefix(arg, "-") && strings.Contains(arg, "c") && index+1 < len(args) {
				return destructiveShellReason(args[index+1], exists)
			}
		}
	case "node", "deno", "bun", "python", "python3", "ruby", "perl":
		return destructiveInlineReason(name, args)
	default:
		if strings.HasPrefix(name, "mkfs") {
			return name + " formats a filesystem"
		}
	}
	return ""
}

// stripCommandPrefixes drops wrappers that only change how the real
// command runs: env assignments, sudo, timeout, and friends.
func stripCommandPrefixes(argv []string) []string {
	for len(argv) > 0 {
		head := filepath.Base(argv[0])
		switch head {
		case "sudo", "command", "builtin", "exec", "nohup", "nice", "stdbuf", "busybox":
			argv = argv[1:]
			for len(argv) > 0 && strings.HasPrefix(argv[0], "-") {
				argv = argv[1:]
			}
		case "env":
			argv = argv[1:]
			for len(argv) > 0 && (strings.HasPrefix(argv[0], "-") || isEnvAssignment(argv[0])) {
				argv = argv[1:]
			}
		case "timeout":
			argv = argv[1:]
			for len(argv) > 0 && (strings.HasPrefix(argv[0], "-") || isDuration(argv[0])) {
				argv = argv[1:]
			}
		default:
			if isEnvAssignment(argv[0]) {
				argv = argv[1:]
				continue
			}
			return argv
		}
	}
	return argv
}

func isEnvAssignment(word string) bool {
	equals := strings.Index(word, "=")
	if equals <= 0 {
		return false
	}
	for _, char := range word[:equals] {
		if char != '_' && (char < 'A' || char > 'Z') && (char < 'a' || char > 'z') &&
			(char < '0' || char > '9') {
			return false
		}
	}
	return true
}

func isDuration(word string) bool {
	if word == "" {
		return false
	}
	for _, char := range word {
		if (char < '0' || char > '9') && char != '.' && char != 's' && char != 'm' && char != 'h' && char != 'd' {
			return false
		}
	}
	return true
}

func nonFlagArgs(args []string) []string {
	plain := []string{}
	for _, arg := range args {
		if arg == "--" {
			continue
		}
		if !strings.HasPrefix(arg, "-") || arg == "-" {
			plain = append(plain, arg)
		}
	}
	return plain
}

// overwriteReason flags mv/cp whose destination already exists, so
// the move/copy replaces a file instead of creating one.
func overwriteReason(name string, args []string, exists func(string) bool) string {
	if exists == nil {
		return ""
	}
	plain := nonFlagArgs(args)
	if len(plain) < 2 {
		return ""
	}
	destination := plain[len(plain)-1]
	if exists(destination) {
		// Moving into a folder overwrites only a same-named file.
		joined := filepath.Join(destination, filepath.Base(plain[0]))
		if joined != destination && exists(joined) {
			return name + " overwrites " + joined
		}
		if len(plain) == 2 {
			return name + " overwrites " + destination
		}
	}
	return ""
}

func destructiveGitReason(args []string) string {
	// Skip global git flags such as -C dir.
	for len(args) > 0 && strings.HasPrefix(args[0], "-") {
		if args[0] == "-C" || args[0] == "-c" {
			args = args[1:]
		}
		args = args[1:]
	}
	if len(args) == 0 {
		return ""
	}
	joined := strings.Join(args, " ")
	switch args[0] {
	case "clean":
		return "git clean deletes untracked files"
	case "reset":
		if strings.Contains(joined, "--hard") {
			return "git reset --hard discards working-tree changes"
		}
	case "checkout", "restore":
		if strings.Contains(joined, " -- ") || strings.HasSuffix(joined, " --") ||
			strings.Contains(joined, " .") {
			return "git " + args[0] + " discards working-tree changes"
		}
	case "stash":
		if len(args) > 1 && (args[1] == "drop" || args[1] == "clear") {
			return "git stash " + args[1] + " deletes stashed work"
		}
	case "branch":
		if strings.Contains(joined, " -D") {
			return "git branch -D force-deletes a branch"
		}
	case "push":
		if strings.Contains(joined, "--force") || strings.Contains(joined, " -f") {
			return "git push --force rewrites remote history"
		}
	}
	return ""
}

// destructiveInlineReason catches one-liner deletes through an
// interpreter, like node -e "fs.rmSync('x')".
func destructiveInlineReason(name string, args []string) string {
	joined := strings.Join(args, " ")
	patterns := []string{
		"rmSync", "rmdirSync", "unlinkSync", "fs.rm", "fs.unlink",
		"os.remove", "os.unlink", "shutil.rmtree", "Path.unlink",
		"File.delete", "FileUtils.rm", "unlink(", "rmtree",
	}
	for _, pattern := range patterns {
		if strings.Contains(joined, pattern) {
			return name + " one-liner deletes files (" + pattern + ")"
		}
	}
	return ""
}

// destructiveShellReason classifies a shell command line segment by
// segment, including output redirection that truncates a file.
func destructiveShellReason(command string, exists func(string) bool) string {
	for _, segment := range shellSegments(command) {
		if reason := destructiveCommandReason(segment, exists); reason != "" {
			return reason
		}
		for index, word := range segment {
			if (word == ">" || word == "1>") && index+1 < len(segment) &&
				segment[index+1] != "/dev/null" {
				return "redirection truncates " + segment[index+1]
			}
		}
	}
	return ""
}

// shellSegments tokenizes a command line well enough for permission
// classification: quotes group words, ; && || | & and newlines split
// segments, > stays its own word. Not a full shell parser.
func shellSegments(command string) [][]string {
	segments := [][]string{}
	segment := []string{}
	word := strings.Builder{}
	hasWord := false
	flushWord := func() {
		if hasWord {
			segment = append(segment, word.String())
			word.Reset()
			hasWord = false
		}
	}
	flushSegment := func() {
		flushWord()
		if len(segment) > 0 {
			segments = append(segments, segment)
			segment = []string{}
		}
	}
	runes := []rune(command)
	for index := 0; index < len(runes); index++ {
		char := runes[index]
		switch {
		case char == '\'' || char == '"':
			hasWord = true
			for index++; index < len(runes) && runes[index] != char; index++ {
				if char == '"' && runes[index] == '\\' && index+1 < len(runes) {
					index++
				}
				word.WriteRune(runes[index])
			}
		case char == '\\' && index+1 < len(runes):
			hasWord = true
			index++
			word.WriteRune(runes[index])
		case char == ';' || char == '\n':
			flushSegment()
		case char == '&' || char == '|':
			flushSegment()
			if index+1 < len(runes) && runes[index+1] == char {
				index++
			}
		case char == '>':
			flushWord()
			if index+1 < len(runes) && runes[index+1] == '>' {
				segment = append(segment, ">>")
				index++
			} else {
				segment = append(segment, ">")
			}
		case char == ' ' || char == '\t' || char == '\r':
			flushWord()
		case char == '(' || char == ')':
			flushSegment()
		default:
			hasWord = true
			word.WriteRune(char)
		}
	}
	flushSegment()
	return segments
}

// projectPathExists builds the exists check for one run directory,
// confined to the project: paths escaping it report unknown.
func projectPathExists(projectRoot, dir string) func(string) bool {
	base := projectRoot
	if dir != "" {
		if resolved, err := resolveProjectPath(projectRoot, dir); err == nil {
			base = resolved
		}
	}
	return func(path string) bool {
		if path == "" || filepath.IsAbs(path) {
			return false
		}
		target := filepath.Join(base, path)
		if target != projectRoot && !strings.HasPrefix(target, projectRoot+string(os.PathSeparator)) {
			return false
		}
		_, err := os.Stat(target)
		return err == nil
	}
}

// runCommandDestructiveReason classifies one run_command /
// run_terminal_command call: argv directly, a shell command line,
// or a package script by its body, so `npm run clean` whose script
// is `rm -rf dist` asks too.
func runCommandDestructiveReason(projectRoot, dir string, argv []string, script, command string) string {
	exists := projectPathExists(projectRoot, dir)
	if len(argv) > 0 {
		if reason := destructiveCommandReason(argv, exists); reason != "" {
			return reason
		}
		if name := scriptNameFromArgv(argv); name != "" {
			return scriptBodyReason(projectRoot, dir, name, exists)
		}
		return ""
	}
	if script != "" {
		return scriptBodyReason(projectRoot, dir, script, exists)
	}
	if reason := destructiveShellReason(command, exists); reason != "" {
		return reason
	}
	for _, segment := range shellSegments(command) {
		if name := scriptNameFromArgv(segment); name != "" {
			if reason := scriptBodyReason(projectRoot, dir, name, exists); reason != "" {
				return reason
			}
		}
	}
	return ""
}

// scriptNameFromArgv reads `npm run clean`, `yarn clean`, and kin.
func scriptNameFromArgv(argv []string) string {
	argv = stripCommandPrefixes(argv)
	if len(argv) < 2 {
		return ""
	}
	switch filepath.Base(argv[0]) {
	case "npm", "pnpm", "yarn", "bun":
	default:
		return ""
	}
	if argv[1] == "run" && len(argv) > 2 {
		return argv[2]
	}
	if argv[1] == "start" || argv[1] == "test" {
		return argv[1]
	}
	return ""
}

func scriptBodyReason(projectRoot, dir, script string, exists func(string) bool) string {
	base := projectRoot
	if dir != "" {
		if resolved, err := resolveProjectPath(projectRoot, dir); err == nil {
			base = resolved
		}
	}
	raw, err := os.ReadFile(filepath.Join(base, "package.json"))
	if err != nil {
		return ""
	}
	var manifest struct {
		Scripts map[string]string `json:"scripts"`
	}
	if json.Unmarshal(raw, &manifest) != nil {
		return ""
	}
	body := manifest.Scripts[script]
	if body == "" {
		return ""
	}
	if reason := destructiveShellReason(body, exists); reason != "" {
		return "script " + script + " (" + body + "): " + reason
	}
	return ""
}
