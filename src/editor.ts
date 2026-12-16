// Editor helpers: syntax highlighting, linting on save, shortcut bindings,
// and line operations. Pure text in, text out — no React, no dependencies.

import { parseBlocks } from "./blocks.ts";

export interface Token { text: string; className: string }

const keywords = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue",
  "default", "delete", "do", "else", "export", "extends", "false", "finally",
  "for", "from", "function", "if", "import", "in", "instanceof", "let", "new",
  "null", "of", "return", "static", "super", "switch", "this", "throw", "true",
  "try", "typeof", "undefined", "var", "void", "while", "yield",
]);

// highlightCode tokenizes JS/TS-ish source for the editor overlay.
export function highlightCode(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  const push = (text: string, className: string) => {
    if (text) tokens.push({ text, className });
  };
  while (index < source.length) {
    const rest = source.slice(index);
    let match: RegExpMatchArray | null;
    if ((match = rest.match(/^\/\/[^\n]*/)) || (match = rest.match(/^\/\*[\s\S]*?\*\//))) {
      push(match[0], "tok-comment");
    } else if ((match = rest.match(/^"(?:\\.|[^"\\\n])*"|^'(?:\\.|[^'\\\n])*'|^`(?:\\.|[^`\\])*`/))) {
      push(match[0], "tok-string");
    } else if ((match = rest.match(/^\b\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?\b/))) {
      push(match[0], "tok-number");
    } else if ((match = rest.match(/^[A-Za-z_$][\w$]*/))) {
      const word = match[0];
      const after = rest.slice(word.length);
      const before = source.slice(0, index).trimEnd();
      if (keywords.has(word)) push(word, "tok-keyword");
      else if (before.endsWith(".")) push(word, /^\s*\(/.test(after) ? "tok-function" : "tok-property");
      else if (/^\s*\(/.test(after)) push(word, "tok-function");
      else if (/^[A-Z]/.test(word)) push(word, "tok-class");
      else push(word, "tok-name");
    } else {
      push(rest[0], "tok-plain");
      index += 1;
      continue;
    }
    index += match[0].length;
  }
  return tokens;
}

// tokensByLine splits tokens into per-line token lists for the overlay.
export function tokensByLine(source: string): Token[][] {
  const lines: Token[][] = [[]];
  for (const token of highlightCode(source)) {
    token.text.split("\n").forEach((part, partIndex) => {
      if (partIndex > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ text: part, className: token.className });
    });
  }
  return lines;
}

export interface LintSettings {
  indentStyle: "tabs" | "spaces";
  indentWidth: number;
  importsFirst: boolean;
  trimTrailing: boolean;
  applyWhileTyping: boolean;
}

export const defaultLint: LintSettings = {
  indentStyle: "tabs",
  indentWidth: 2,
  importsFirst: true,
  trimTrailing: true,
  applyWhileTyping: false,
};

// lintCode applies the save-time rules. Blocks keep their written position;
// only indentation, trailing space, and import placement change.
export function lintCode(source: string, lint: LintSettings): string {
  let lines = source.split("\n").map((line) => {
    let next = lint.trimTrailing ? line.replace(/[ \t]+$/, "") : line;
    const leading = next.match(/^[ \t]*/)?.[0] ?? "";
    if (leading) {
      const columns = [...leading].reduce((sum, ch) => sum + (ch === "\t" ? lint.indentWidth : 1), 0);
      const levels = Math.round(columns / Math.max(1, lint.indentWidth));
      const rest = next.slice(leading.length);
      next = (lint.indentStyle === "tabs" ? "\t".repeat(levels) : " ".repeat(levels * lint.indentWidth)) + rest;
    }
    return next;
  });
  let text = lines.join("\n");
  if (lint.importsFirst) {
    const imports = parseBlocks(text).filter((block) => block.kind === "import");
    if (imports.length > 0 && imports[0].startLine > 1) {
      const importTexts = imports.map((block) => block.code.trim());
      for (const block of [...imports].reverse()) {
        text = text.slice(0, block.startOffset) + text.slice(block.endOffset);
      }
      text = text.replace(/^\n+/, "");
      text = `${importTexts.join("\n")}\n\n${text}`;
    }
  }
  lines = text.split("\n");
  return lines.join("\n");
}

export type ShortcutAction =
  | "find" | "replace" | "save" | "comment" | "duplicateLine" | "moveLineUp"
  | "moveLineDown" | "deleteLine" | "indent" | "outdent" | "goToLine" | "closeDialog";

export const shortcutLabels: Record<ShortcutAction, string> = {
  find: "Find",
  replace: "Find and replace",
  save: "Save",
  comment: "Toggle comment",
  duplicateLine: "Duplicate line",
  moveLineUp: "Move line up",
  moveLineDown: "Move line down",
  deleteLine: "Delete line",
  indent: "Indent",
  outdent: "Outdent",
  goToLine: "Go to line",
  closeDialog: "Close dialog",
};

export const defaultShortcuts: Record<ShortcutAction, string> = {
  find: "ctrl+f",
  replace: "ctrl+h",
  save: "ctrl+s",
  comment: "ctrl+/",
  duplicateLine: "ctrl+d",
  moveLineUp: "alt+arrowup",
  moveLineDown: "alt+arrowdown",
  deleteLine: "ctrl+shift+k",
  indent: "tab",
  outdent: "shift+tab",
  goToLine: "ctrl+g",
  closeDialog: "escape",
};

// bindingFromEvent names a key press like "ctrl+shift+d" for storage.
export function bindingFromEvent(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): string {
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  if (event.shiftKey && event.key.length > 1) parts.push("shift");
  else if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) parts.push("shift");
  parts.push(event.key.toLowerCase());
  return parts.join("+");
}

// matchesBinding checks a key press against one stored binding.
export function matchesBinding(
  event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean },
  binding: string,
): boolean {
  if (!binding) return false;
  const wanted = binding.split("+");
  const key = wanted[wanted.length - 1];
  if (event.key.toLowerCase() !== key) return false;
  if (wanted.includes("ctrl") !== (event.ctrlKey || event.metaKey)) return false;
  if (wanted.includes("alt") !== event.altKey) return false;
  // Shift is implied by symbols like "/" on some layouts; only enforce it
  // when the binding names it or the key is a plain letter with no modifiers.
  if (wanted.includes("shift") && !event.shiftKey) return false;
  return true;
}

// formatBinding shows "ctrl+shift+d" as "Ctrl+Shift+D".
export function formatBinding(binding: string): string {
  if (!binding) return "unbound";
  return binding.split("+").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("+");
}

export interface TextEdit { text: string; selectionStart: number; selectionEnd: number }

// A line spacer is blank lines inserted into the textarea value only, so an
// error panel can sit between editor lines while the native caret, clicks,
// and selection stay aligned with the highlight layer. The real text never
// contains the spacer; these helpers translate between the two.
export interface LineSpacer { start: number; length: number }

// spacerForLine locates where blank lines go: the end of the given line.
export function spacerForLine(text: string, line: number, count: number): LineSpacer {
  const lines = text.split("\n");
  const wanted = Math.min(Math.max(1, line), lines.length);
  const start = lines.slice(0, wanted).reduce((sum, entry) => sum + entry.length + 1, 0) - 1;
  return { start, length: count };
}

// insertLineSpacer returns the padded textarea value for a spacer.
export function insertLineSpacer(text: string, spacer: LineSpacer): string {
  return text.slice(0, spacer.start) + "\n".repeat(spacer.length) + text.slice(spacer.start);
}

// paddedOffsetToReal maps a textarea offset back to the real text. Offsets
// inside the spacer collapse to the end of the line above it.
export function paddedOffsetToReal(offset: number, spacer: LineSpacer): number {
  if (offset <= spacer.start) return offset;
  if (offset >= spacer.start + spacer.length) return offset - spacer.length;
  return spacer.start;
}

// realOffsetToPadded maps a real-text offset into the padded value.
export function realOffsetToPadded(offset: number, spacer: LineSpacer): number {
  return offset <= spacer.start ? offset : offset + spacer.length;
}

// stripLineSpacer recovers the real text after an edit to the padded value,
// by diffing old and new padded text and replaying the edit on the real
// text. Typing inside the spacer inserts at the end of the line above it.
export function stripLineSpacer(oldPadded: string, newPadded: string, spacer: LineSpacer): string {
  const realOld = oldPadded.slice(0, spacer.start) + oldPadded.slice(spacer.start + spacer.length);
  if (oldPadded === newPadded) return realOld;
  let prefix = 0;
  const shortest = Math.min(oldPadded.length, newPadded.length);
  while (prefix < shortest && oldPadded[prefix] === newPadded[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    oldPadded[oldPadded.length - 1 - suffix] === newPadded[newPadded.length - 1 - suffix]
  ) suffix += 1;
  const editEnd = oldPadded.length - suffix;
  const replacement = newPadded.slice(prefix, newPadded.length - suffix);
  const realStart = paddedOffsetToReal(prefix, spacer);
  const realEnd = paddedOffsetToReal(editEnd, spacer);
  return realOld.slice(0, realStart) + replacement + realOld.slice(realEnd);
}

// lineRange finds the start/end offsets of the lines a selection touches.
function lineRange(text: string, start: number, end: number): { from: number; to: number } {
  const from = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  let to = text.indexOf("\n", end);
  if (to === -1) to = text.length;
  return { from, to };
}

// duplicateLine copies the selected lines below themselves.
export function duplicateLine(text: string, start: number, end: number): TextEdit {
  const { from, to } = lineRange(text, start, end);
  const block = text.slice(from, to);
  const next = `${text.slice(0, to)}\n${block}${text.slice(to)}`;
  const shift = block.length + 1;
  return { text: next, selectionStart: start + shift, selectionEnd: end + shift };
}

// moveLine swaps the selected lines with the line above or below.
export function moveLine(text: string, start: number, end: number, direction: -1 | 1): TextEdit {
  const lines = text.split("\n");
  const startLine = text.slice(0, start).split("\n").length - 1;
  const endLine = text.slice(0, Math.max(start, end - 1)).split("\n").length - 1;
  const target = direction === -1 ? startLine - 1 : endLine + 1;
  if (target < 0 || target >= lines.length) return { text, selectionStart: start, selectionEnd: end };
  const block = lines.splice(startLine, endLine - startLine + 1);
  lines.splice(direction === -1 ? target : target - block.length + 1, 0, ...block);
  const next = lines.join("\n");
  const movedStartLine = direction === -1 ? startLine - 1 : startLine + 1;
  const offsetOf = (lineIndex: number) => lines.slice(0, lineIndex).reduce((sum, line) => sum + line.length + 1, 0);
  const column = start - (text.split("\n").slice(0, startLine).reduce((sum, line) => sum + line.length + 1, 0));
  const nextStart = offsetOf(movedStartLine) + column;
  return { text: next, selectionStart: nextStart, selectionEnd: nextStart + (end - start) };
}

// deleteLine removes the selected lines.
export function deleteLine(text: string, start: number, end: number): TextEdit {
  const { from, to } = lineRange(text, start, end);
  const removeTo = to < text.length ? to + 1 : to;
  const removeFrom = to === text.length && from > 0 ? from - 1 : from;
  const next = text.slice(0, removeFrom) + text.slice(removeTo);
  const caret = Math.min(removeFrom, next.length);
  return { text: next, selectionStart: caret, selectionEnd: caret };
}

// toggleComment comments or uncomments the selected lines with //.
export function toggleComment(text: string, start: number, end: number): TextEdit {
  const { from, to } = lineRange(text, start, end);
  const block = text.slice(from, to);
  const lines = block.split("\n");
  const allCommented = lines.every((line) => line.trim() === "" || line.trimStart().startsWith("//"));
  const nextBlock = lines
    .map((line) => {
      if (line.trim() === "") return line;
      if (allCommented) return line.replace(/^(\s*)\/\/ ?/, "$1");
      const indent = line.match(/^\s*/)?.[0] ?? "";
      return `${indent}// ${line.slice(indent.length)}`;
    })
    .join("\n");
  const next = text.slice(0, from) + nextBlock + text.slice(to);
  return { text: next, selectionStart: from, selectionEnd: from + nextBlock.length };
}

// indentLines adds or removes one indent level on the selected lines.
export function indentLines(
  text: string,
  start: number,
  end: number,
  direction: 1 | -1,
  lint: LintSettings,
): TextEdit {
  const { from, to } = lineRange(text, start, end);
  const unit = lint.indentStyle === "tabs" ? "\t" : " ".repeat(lint.indentWidth);
  const lines = text.slice(from, to).split("\n");
  const nextBlock = lines
    .map((line) => {
      if (direction === 1) return unit + line;
      if (line.startsWith("\t")) return line.slice(1);
      return line.replace(new RegExp(`^ {1,${lint.indentWidth}}`), "");
    })
    .join("\n");
  const next = text.slice(0, from) + nextBlock + text.slice(to);
  return { text: next, selectionStart: from, selectionEnd: from + nextBlock.length };
}

// findMatches returns match ranges for the find bar options.
export function findMatches(
  text: string,
  query: string,
  options: { caseSensitive: boolean; wholeWord: boolean; regex: boolean },
): { start: number; end: number }[] {
  if (!query) return [];
  let pattern: RegExp;
  try {
    const body = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = new RegExp(options.wholeWord ? `\\b(?:${body})\\b` : body, options.caseSensitive ? "g" : "gi");
  } catch {
    return [];
  }
  const matches: { start: number; end: number }[] = [];
  for (const match of text.matchAll(pattern)) {
    if (match[0].length === 0) continue;
    matches.push({ start: match.index, end: match.index + match[0].length });
    if (matches.length > 500) break;
  }
  return matches;
}
