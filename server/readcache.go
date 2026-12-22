package main

// Read trust: identical read_file repeats return the cached result
// (hash revalidated server-side, no token cost to check) instead of
// a counted failure, and terminal file-printing is redirected to
// read_file/search_code. Live evidence: 166 run_command calls
// printing slices via node -e because reads were trimmed away.

import (
	"encoding/json"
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
