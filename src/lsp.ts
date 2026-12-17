// Language-server (LSP) screen helpers: positions, diagnostics mapped
// onto graph blocks, completion filtering and applying. The servers
// run in the agent container; this file only shapes what they return.

export interface LspDiagnostic {
  line: number; // 0-based, as LSP sends
  character: number;
  endLine: number;
  endCharacter: number;
  severity: number; // 1 error, 2 warning, 3 information, 4 hint
  message: string;
  source: string;
  code: string;
}

export interface LspStatus {
  available: boolean;
  kind: string;
  server?: string;
  source?: string;
  note?: string;
  diagnostics: LspDiagnostic[];
  items?: LspCompletionItem[];
  hover?: string;
  definitions?: LspDefinition[];
}

export interface LspCompletionItem {
  label: string;
  kind: number;
  detail: string;
  documentation: string;
  filterText: string;
  insertText: string;
  editRange: {
    startLine: number; startCharacter: number;
    endLine: number; endCharacter: number;
  } | null;
}

export interface LspDefinition {
  path: string; // project-relative, "" when outside the project
  name: string;
  line: number; // 0-based
  character: number;
}

// lspFileSupported says whether a language server here speaks this
// file. Mirrors agent/lsp.mjs.
export function lspFileSupported(filePath: string): boolean {
  return /\.(vue|tsx?|jsx?|mjs|cjs)$/i.test(filePath);
}

// offsetToPosition converts a text offset to an LSP position. LSP
// characters count UTF-16 code units, which is exactly how JavaScript
// string indexes count, so no conversion table is needed.
export function offsetToPosition(text: string, offset: number): { line: number; character: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  const before = text.slice(0, clamped);
  const line = before.split("\n").length - 1;
  const lineStart = before.lastIndexOf("\n") + 1;
  return { line, character: clamped - lineStart };
}

// positionToOffset converts an LSP position back to a text offset,
// clamped to the line and the text.
export function positionToOffset(text: string, line: number, character: number): number {
  const lines = text.split("\n");
  const wantedLine = Math.max(0, Math.min(line, lines.length - 1));
  let offset = 0;
  for (let index = 0; index < wantedLine; index++) offset += lines[index].length + 1;
  return offset + Math.max(0, Math.min(character, lines[wantedLine].length));
}

// wordBeforeCaret reads the identifier fragment left of the caret,
// which filters completion items as the user keeps typing.
export function wordBeforeCaret(text: string, offset: number): string {
  const before = text.slice(0, offset);
  return before.match(/[\w$]*$/)?.[0] ?? "";
}

// filterCompletionItems keeps items matching the typed fragment,
// prefix matches first, capped for the popup.
export function filterCompletionItems(
  items: LspCompletionItem[],
  fragment: string,
  cap = 50,
): LspCompletionItem[] {
  if (!fragment) return items.slice(0, cap);
  const wanted = fragment.toLowerCase();
  const scored = items
    .map((item) => {
      const label = (item.filterText || item.label).toLowerCase();
      const score = label.startsWith(wanted) ? 0 : label.includes(wanted) ? 1 : 2;
      return { item, score };
    })
    .filter((entry) => entry.score < 2)
    .sort((left, right) => left.score - right.score);
  return scored.slice(0, cap).map((entry) => entry.item);
}

// applyCompletion inserts one item at the caret. The server's edit
// range wins when it gave one; otherwise the typed fragment is
// replaced. Returns the new text and caret offset.
export function applyCompletion(
  text: string,
  caretOffset: number,
  item: LspCompletionItem,
): { text: string; caret: number } {
  let start: number;
  let end: number;
  if (item.editRange) {
    start = positionToOffset(text, item.editRange.startLine, item.editRange.startCharacter);
    end = positionToOffset(text, item.editRange.endLine, item.editRange.endCharacter);
    if (end < start || start > text.length) {
      start = caretOffset - wordBeforeCaret(text, caretOffset).length;
      end = caretOffset;
    }
  } else {
    start = caretOffset - wordBeforeCaret(text, caretOffset).length;
    end = caretOffset;
  }
  const insert = item.insertText || item.label;
  return {
    text: text.slice(0, start) + insert + text.slice(end),
    caret: start + insert.length,
  };
}

// diagnosticSeverityLabel names one LSP severity in plain words.
export function diagnosticSeverityLabel(severity: number): string {
  return severity === 1 ? "error" : severity === 2 ? "warning" : severity === 3 ? "info" : "hint";
}

// diagnosticsByBlock maps diagnostics onto graph blocks by line range:
// the smallest block containing the line wins, so a diagnostic inside
// loadFeed lands on loadFeed, not the Feed component wrapping the
// script. Returns block id -> its diagnostics, worst first.
export function diagnosticsByBlock<T extends { id: string; startLine: number; endLine: number }>(
  diagnostics: LspDiagnostic[],
  blocks: T[],
): Map<string, LspDiagnostic[]> {
  const byBlock = new Map<string, LspDiagnostic[]>();
  for (const diagnostic of diagnostics) {
    const line = diagnostic.line + 1; // blocks count lines from 1
    const containing = blocks
      .filter((block) => line >= block.startLine && line <= block.endLine)
      .sort((left, right) =>
        (left.endLine - left.startLine) - (right.endLine - right.startLine));
    const block = containing[0];
    if (!block) continue;
    const list = byBlock.get(block.id) ?? [];
    list.push(diagnostic);
    byBlock.set(block.id, list);
  }
  for (const list of byBlock.values()) {
    list.sort((left, right) => left.severity - right.severity || left.line - right.line);
  }
  return byBlock;
}

// worstSeverity is the strongest severity in a list, 0 when empty.
export function worstSeverity(diagnostics: LspDiagnostic[]): number {
  return diagnostics.reduce(
    (worst, entry) => (worst === 0 ? entry.severity : Math.min(worst, entry.severity)),
    0,
  );
}

// hoverPlainText strips markdown fences from hover text for the small
// popup, keeping the code itself.
export function hoverPlainText(hover: string): string {
  return hover
    .replace(/```[\w-]*\n?/g, "")
    .replace(/```/g, "")
    .trim()
    .slice(0, 1200);
}

// completionKindLabel names common LSP completion kinds briefly.
export function completionKindLabel(kind: number): string {
  const labels: Record<number, string> = {
    1: "text", 2: "method", 3: "function", 4: "constructor", 5: "field",
    6: "variable", 7: "class", 8: "interface", 9: "module", 10: "property",
    11: "unit", 12: "value", 13: "enum", 14: "keyword", 15: "snippet",
    16: "colour", 17: "file", 18: "reference", 19: "folder", 20: "enum member",
    21: "constant", 22: "struct", 23: "event", 24: "operator", 25: "type",
  };
  return labels[kind] ?? "";
}
