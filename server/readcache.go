package main

// Read trust: identical read_file repeats return the cached result
// (hash revalidated server-side, no token cost to check) instead of
// a counted failure, and terminal file-printing is redirected to
// read_file/search_code. Live evidence: 166 run_command calls
// printing slices via node -e because reads were trimmed away.

import (
	"encoding/json"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

type cachedRead struct {
	result readToolResult
	hash   string
}

var (
	readCacheMu sync.Mutex
	readCache   = map[string]cachedRead{}
)

func readCacheKey(project string, args map[string]any) string {
	encoded, _ := json.Marshal(args)
	return project + "\x00" + string(encoded)
}

func lookupReadCache(project string, args map[string]any) (cachedRead, bool) {
	readCacheMu.Lock()
	defer readCacheMu.Unlock()
	entry, ok := readCache[readCacheKey(project, args)]
	return entry, ok
}

func storeReadCache(project string, args map[string]any, result readToolResult) {
	data, _ := result.Data.(map[string]any)
	hash, _ := data["hash"].(string)
	if hash == "" {
		return
	}
	readCacheMu.Lock()
	defer readCacheMu.Unlock()
	if len(readCache) > 512 {
		readCache = map[string]cachedRead{}
	}
	readCache[readCacheKey(project, args)] = cachedRead{result: result, hash: hash}
}

func clearReadCache(project string) {
	readCacheMu.Lock()
	defer readCacheMu.Unlock()
	prefix := project + "\x00"
	for key := range readCache {
		if strings.HasPrefix(key, prefix) {
			delete(readCache, key)
		}
	}
}

// terminalFilePrintReason detects commands whose only job is printing
// file contents/slices — read_file/search_code do it numbered,
// hashed, and kept in context.
var (
	printCmdPattern   = regexp.MustCompile(`(?i)(^|[;&|]\s*)(cat|head|tail|less|more|bat)\s+[^;&|]*\S`)
	sedPrintPattern   = regexp.MustCompile(`(?i)(^|[;&|]\s*)sed\s+(-n\s+)?['"][^'"]*p['"]`)
	interpReadPattern = regexp.MustCompile(`(?i)(readFileSync|readFile\s*\(|fs\.read|open\s*\([^)]*\)\s*\.\s*read|Path\s*\([^)]*\)\s*\.\s*read_text|io\.open)`)
	grepPrintPattern  = regexp.MustCompile(`(?i)(^|[;&|]\s*)(grep|rg|ripgrep)\s+`)
)

func terminalFilePrintReason(argv []string, command string) string {
	text := command
	if len(argv) > 0 {
		text = strings.Join(argv, " ")
		// Interpreter one-liners: node -e "...readFileSync...slice..."
		if len(argv) >= 3 && (argv[1] == "-e" || argv[1] == "-c" || argv[1] == "--eval") &&
			interpReadPattern.MatchString(text) {
			return "interpreter file-print"
		}
		switch argv[0] {
		case "cat", "head", "tail", "less", "more", "bat":
			if len(argv) > 1 {
				return argv[0] + " file-print"
			}
		case "grep", "rg", "ripgrep":
			return "terminal search"
		case "sed":
			if sedPrintPattern.MatchString(text) {
				return "sed file-print"
			}
		}
		return ""
	}
	if printCmdPattern.MatchString(text) || sedPrintPattern.MatchString(text) ||
		grepPrintPattern.MatchString(text) {
		return "terminal file-print/search"
	}
	if interpReadPattern.MatchString(text) &&
		(strings.Contains(text, "node -e") || strings.Contains(text, "python") ||
			strings.Contains(text, "deno eval") || strings.Contains(text, "bun -e")) {
		return "interpreter file-print"
	}
	return ""
}

const filePrintRedirect = "refused: do not print or search files through the terminal (%s); use read_file (numbered, hashed, kept in context — read whole file once when it fits) or search_code instead. This is not a failure of the app; change approach, do not retry terminal printing"

// secretReaderCommands print, search, encode, or copy file contents,
// so a secret operand is refused in argv and shell form alike (argv
// ["cat", ".env"] previously bypassed every secret check).
var secretReaderCommands = map[string]bool{
	"cat": true, "head": true, "tail": true, "less": true, "more": true,
	"bat": true, "grep": true, "rg": true, "ripgrep": true, "sed": true,
	"awk": true, "strings": true, "xxd": true, "od": true, "base64": true,
	"cp": true, "mv": true,
}

// secretTerminalReason returns why argv/command would expose a secret
// file, or "". Operands are checked by name and symlink target; it is
// a guard on obvious shapes, not a sandbox.
func secretTerminalReason(projectRoot, dir string, argv []string, command string) string {
	segments := [][]string{}
	if len(argv) > 0 {
		segments = append(segments, argv)
		// sh -c "cat .env" as argv: classify the inner line too.
		for index, word := range argv {
			if strings.HasPrefix(word, "-") && strings.Contains(word, "c") &&
				index+1 < len(argv) {
				segments = append(segments, shellSegments(argv[index+1])...)
			}
		}
	} else {
		segments = shellSegments(command)
	}
	for _, segment := range segments {
		for index, word := range segment {
			if word == "<" && index+1 < len(segment) &&
				secretOperand(projectRoot, dir, segment[index+1]) {
				return "redirection reads " + segment[index+1]
			}
			if !secretReaderCommands[filepath.Base(word)] {
				continue
			}
			// grep/sed/awk take a pattern or script before file names.
			skipPattern := map[string]bool{"grep": true, "rg": true, "ripgrep": true, "sed": true, "awk": true}[filepath.Base(word)]
			for _, operand := range nonFlagArgs(segment[index+1:]) {
				if skipPattern {
					skipPattern = false
					continue
				}
				if secretOperand(projectRoot, dir, operand) {
					return filepath.Base(word) + " reads " + operand
				}
			}
		}
	}
	return ""
}

// secretOperand reports one command word naming a secret file, directly
// or through a symlink inside the project.
func secretOperand(projectRoot, dir, operand string) bool {
	operand = strings.Trim(operand, `"'`)
	if operand == "" || operand == "-" {
		return false
	}
	if secretFileName(operand) {
		return true
	}
	if filepath.IsAbs(operand) {
		resolved, err := filepath.EvalSymlinks(operand)
		return err == nil && secretFileName(resolved)
	}
	if projectRoot == "" {
		return false
	}
	return secretToolFile(projectRoot, filepath.Join(dir, operand))
}
