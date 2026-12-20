package main

// Edit matching for edit_file / apply_change / propose_change.
// Exact oldText is tried first and is the only path when it matches
// the expected count. Gemini's live report: reads/searches were
// perfect, but exact oldText kept failing on whitespace the model
// could not see (indentation depth, trailing spaces, blank lines,
// CRLF). So when exact finds nothing, a whitespace-insensitive line
// match runs — but only when it is unambiguous:
//
//   - oldText lines compare trimmed; blank lines on either side are
//     ignored; the candidate region must be the only one in the file
//   - a single-line oldText must be substantial (>= 12 trimmed chars)
//   - newText is reindented from oldText's indent to the file's
//   - optional contextBefore/contextAfter anchors (exact text) pin
//     which occurrence is meant when oldText repeats
//
// Anything ambiguous or absent still refuses, now with the nearest
// candidate's line numbers and snippet so the retry needs no re-read.

import (
	"fmt"
	"strings"
)

// editCandidate is one matched region, by line index in the file.
type editCandidate struct {
	startLine int // inclusive
	endLine   int // inclusive
	startByte int
	endByte   int // exclusive, end of endLine content
}

func splitEditLines(text string) []string {
	lines := strings.Split(text, "\n")
	for index := range lines {
		lines[index] = strings.TrimSuffix(lines[index], "\r")
	}
	// A trailing newline makes a final empty element; drop it so line
	// indexes match editor line numbers.
	if len(lines) > 1 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return lines
}

func leadingWhitespace(line string) string {
	return line[:len(line)-len(strings.TrimLeft(line, " \t"))]
}

// fuzzyEditCandidates finds regions whose trimmed non-empty lines
// equal oldText's trimmed non-empty lines, in order.
func fuzzyEditCandidates(fileLines, oldLines []string) []editCandidate {
	oldKeys := []string{}
	for _, line := range oldLines {
		if key := strings.TrimSpace(line); key != "" {
			oldKeys = append(oldKeys, key)
		}
	}
	if len(oldKeys) == 0 {
		return nil
	}
	total := 0
	for _, key := range oldKeys {
		total += len(key)
	}
	if total < 12 {
		return nil // too small to match safely on trimmed text alone
	}
	// File non-empty lines with their indexes.
	type fileLine struct {
		index int
		key   string
	}
	nonEmpty := []fileLine{}
	for index, line := range fileLines {
		if key := strings.TrimSpace(line); key != "" {
			nonEmpty = append(nonEmpty, fileLine{index, key})
		}
	}
	candidates := []editCandidate{}
	for start := 0; start+len(oldKeys) <= len(nonEmpty); start++ {
		matched := true
		for offset, key := range oldKeys {
			if nonEmpty[start+offset].key != key {
				matched = false
				break
			}
		}
		if matched {
			candidates = append(candidates, editCandidate{
				startLine: nonEmpty[start].index,
				endLine:   nonEmpty[start+len(oldKeys)-1].index,
			})
		}
	}
	return candidates
}

// reindentNewText shifts newText from oldText's indent to the file
// region's indent, preserving relative indentation.
func reindentNewText(newText, oldIndent, fileIndent string) []string {
	if newText == "" {
		return nil
	}
	lines := splitEditLines(newText)
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		if strings.TrimSpace(line) == "" {
			out = append(out, "")
			continue
		}
		switch {
		case oldIndent != "" && strings.HasPrefix(line, oldIndent):
			relative := leadingWhitespace(line[len(oldIndent):])
			rest := line[len(oldIndent)+len(relative):]
			// Indent levels, not literal whitespace: a tab-indented
			// file gets tabs per level even when the model wrote
			// spaces (and the reverse).
			if relative != "" && len(relative)%len(oldIndent) == 0 &&
				strings.Trim(relative, " \t") == "" {
				out = append(out, fileIndent+strings.Repeat(fileIndent, len(relative)/len(oldIndent))+rest)
			} else {
				out = append(out, fileIndent+relative+rest)
			}
		case oldIndent == "" && fileIndent != "" && !strings.HasPrefix(line, fileIndent):
			out = append(out, fileIndent+line)
		default:
			out = append(out, line)
		}
	}
	return out
}

// applyFuzzyEdit replaces the candidate region's lines with
// reindented newText, keeping the file's line-ending style and
// final-newline presence.
func applyFuzzyEdit(current string, fileLines, oldLines []string, candidate editCandidate, newText string) string {
	eol := "\n"
	if strings.Contains(current, "\r\n") {
		eol = "\r\n"
	}
	oldIndent := ""
	for _, line := range oldLines {
		if strings.TrimSpace(line) != "" {
			oldIndent = leadingWhitespace(line)
			break
		}
	}
	fileIndent := leadingWhitespace(fileLines[candidate.startLine])
	replacement := reindentNewText(newText, oldIndent, fileIndent)
	next := []string{}
	next = append(next, fileLines[:candidate.startLine]...)
	next = append(next, replacement...)
	next = append(next, fileLines[candidate.endLine+1:]...)
	joined := strings.Join(next, eol)
	if strings.HasSuffix(current, "\n") && joined != "" {
		joined += eol
	}
	return joined
}

// anchorRange locates contextBefore/contextAfter exact anchors.
// Returns the byte window candidates must lie inside.
func anchorRange(current, path, before, after string) (int, int, error) {
	low, high := 0, len(current)
	if before != "" {
		found := strings.Count(current, before)
		if found != 1 {
			return 0, 0, fmt.Errorf("contextBefore occurs %d times in %s, expected exactly 1; give a longer anchor", found, path)
		}
		low = strings.Index(current, before) + len(before)
	}
	if after != "" {
		found := strings.Count(current, after)
		if found != 1 {
			return 0, 0, fmt.Errorf("contextAfter occurs %d times in %s, expected exactly 1; give a longer anchor", found, path)
		}
		high = strings.Index(current, after)
	}
	if low > high {
		return 0, 0, fmt.Errorf("contextBefore is after contextAfter in %s; anchors must surround the edit in order", path)
	}
	return low, high, nil
}

func lineNumberAt(current string, byteIndex int) int {
	return strings.Count(current[:byteIndex], "\n") + 1
}

// nearestEditHint shows the closest-matching window when nothing
// matched, so the model can retry with exact text from the error
// itself instead of re-reading the file.
func nearestEditHint(fileLines, oldLines []string) string {
	oldKeys := map[string]bool{}
	oldCount := 0
	for _, line := range oldLines {
		if key := strings.TrimSpace(line); key != "" {
			oldKeys[key] = true
			oldCount++
		}
	}
	if oldCount == 0 {
		return ""
	}
	bestStart, bestScore := -1, 0
	window := oldCount + 2
	for start := 0; start < len(fileLines); start++ {
		score := 0
		for index := start; index < len(fileLines) && index < start+window; index++ {
			if oldKeys[strings.TrimSpace(fileLines[index])] {
				score++
			}
		}
		if score > bestScore {
			bestStart, bestScore = start, score
		}
	}
	if bestStart < 0 || bestScore*2 < oldCount {
		return ""
	}
	end := bestStart + window
	if end > len(fileLines) {
		end = len(fileLines)
	}
	snippet := strings.Builder{}
	for index := bestStart; index < end && snippet.Len() < 800; index++ {
		fmt.Fprintf(&snippet, "\n%d: %s", index+1, fileLines[index])
	}
	return fmt.Sprintf("; nearest match is around lines %d-%d:%s\nRetry with oldText copied exactly from that snippet (indentation included), or add contextBefore/contextAfter anchors.",
		bestStart+1, end, snippet.String())
}

// resolveEdit computes the next file text for one edit. Exact match
// first; anchors disambiguate repeats; whitespace-insensitive line
// match only when exact finds nothing and the region is unique.
func resolveEdit(current, path, oldText, newText string, expected int, before, after string) (string, string, error) {
	low, high, err := anchorRange(current, path, before, after)
	if err != nil {
		return "", "", err
	}
	anchored := before != "" || after != ""
	// Exact occurrences inside the anchor window.
	occurrences := []int{}
	for search := 0; ; {
		index := strings.Index(current[search:], oldText)
		if index < 0 {
			break
		}
		at := search + index
		if at >= low && at+len(oldText) <= high {
			occurrences = append(occurrences, at)
		}
		search = at + len(oldText)
	}
	if len(occurrences) == expected {
		// Deleting a whole line's content removes the line, not
		// just the text leaving stray indentation behind.
		if newText == "" && expected == 1 {
			at := occurrences[0]
			lineStart := strings.LastIndex(current[:at], "\n") + 1
			lineEnd := strings.Index(current[at:], "\n")
			if lineEnd < 0 {
				lineEnd = len(current)
			} else {
				lineEnd += at
			}
			if strings.TrimSpace(current[lineStart:lineEnd]) == strings.TrimSpace(oldText) &&
				!strings.Contains(oldText, "\n") {
				next := current[:lineStart] + current[min(lineEnd+1, len(current)):]
				return next, "", nil
			}
		}
		next := current
		// Replace from the end so earlier offsets stay valid.
		for index := len(occurrences) - 1; index >= 0; index-- {
			at := occurrences[index]
			next = next[:at] + newText + next[at+len(oldText):]
		}
		note := ""
		if anchored {
			note = "Matched the occurrence between the context anchors."
		}
		return next, note, nil
	}
	if len(occurrences) > 0 {
		lines := []string{}
		for _, at := range occurrences {
			lines = append(lines, fmt.Sprintf("%d", lineNumberAt(current, at)))
		}
		return "", "", fmt.Errorf("oldText occurs %d times in %s (lines %s), expected %d; include more surrounding lines in oldText, set expectedOccurrences, or add contextBefore/contextAfter anchors naming the exact text around the one you mean",
			len(occurrences), path, strings.Join(lines, ", "), expected)
	}
	// Exact found nothing: whitespace-insensitive fallback, unique only.
	if expected != 1 {
		return "", "", fmt.Errorf("oldText occurs 0 times in %s, expected %d; whitespace-insensitive matching needs expectedOccurrences 1", path, expected)
	}
	fileLines := splitEditLines(current)
	oldLines := splitEditLines(oldText)
	candidates := []editCandidate{}
	for _, candidate := range fuzzyEditCandidates(fileLines, oldLines) {
		// Byte offset of the region start for anchor filtering.
		offset := 0
		for index := 0; index < candidate.startLine; index++ {
			offset += len(fileLines[index]) + 1
		}
		candidate.startByte = offset
		endOffset := offset
		for index := candidate.startLine; index <= candidate.endLine; index++ {
			endOffset += len(fileLines[index]) + 1
		}
		candidate.endByte = endOffset
		if candidate.startByte >= low && candidate.endByte <= high+1 {
			candidates = append(candidates, candidate)
		}
	}
	if len(candidates) == 1 {
		candidate := candidates[0]
		next := applyFuzzyEdit(current, fileLines, oldLines, candidate, newText)
		note := fmt.Sprintf("oldText did not match exactly; matched lines %d-%d ignoring indentation, trailing whitespace, and blank lines, and reindented newText to the file. Check the diff.",
			candidate.startLine+1, candidate.endLine+1)
		return next, note, nil
	}
	if len(candidates) > 1 {
		lines := []string{}
		for _, candidate := range candidates {
			lines = append(lines, fmt.Sprintf("%d", candidate.startLine+1))
		}
		return "", "", fmt.Errorf("oldText matches %d places in %s ignoring whitespace (lines %s); include more surrounding lines or add contextBefore/contextAfter anchors",
			len(candidates), path, strings.Join(lines, ", "))
	}
	return "", "", fmt.Errorf("oldText occurs 0 times in %s, even ignoring indentation and blank lines%s",
		path, nearestEditHint(fileLines, oldLines))
}
