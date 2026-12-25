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

export interface LspTextEdit {
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
  newText: string;
}

export interface LspWorkspaceEdit {
  files: { path: string; edits: LspTextEdit[] }[];
  unsupported: string[];
  editCount: number;
}

export interface LspCodeAction {
  title: string;
  kind: string;
  isPreferred: boolean;
  disabledReason: string;
  edit: LspWorkspaceEdit | null;
  command: { command: string; arguments: unknown[] } | null;
  data?: unknown;
}

export interface LspProjectDiagnostics {
  path: string;
  diagnostics: LspDiagnostic[];
}

export interface LspStatus {
  available: boolean;
  kind: string;
  server?: string;
  source?: string;
  note?: string;
  documentsNote?: string;
  diagnostics: LspDiagnostic[];
  projectDiagnostics?: LspProjectDiagnostics[];
  projectDiagnosticCounts?: { errors: number; warnings: number; files: number };
  items?: LspCompletionItem[];
  hover?: string;
  definitions?: LspDefinition[];
  references?: LspDefinition[];
  prepareRename?: {
    range: { startLine: number; startCharacter: number; endLine: number; endCharacter: number };
    placeholder: string;
  } | null;
  workspaceEdit?: LspWorkspaceEdit | null;
  codeActions?: LspCodeAction[];
  commandNote?: string;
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
  // Side edits (auto-import and friends) applied with the item.
  additionalEdits?: LspTextEdit[];
}

export interface LspDefinition {
  path: string; // project-relative, "" when outside the project
  name: string;
  line: number; // 0-based
  character: number;
  endLine?: number;
  endCharacter?: number;
  snippet?: string;
}

// lspFileSupported says whether a language server here speaks this
// file. Mirrors agent/lsp.mjs.
export function lspFileSupported(filePath: string): boolean {
  return /\.(vue|tsx?|jsx?|mjs|cjs|html|cpp|cc|cxx|c|hpp|hh|hxx|h|gd|pyi?|go|rs)$/i.test(filePath);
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

// clampLspDelay keeps a user delay setting inside sane bounds.
// Args: value (ms, maybe from old settings), fallback, min, max.
export function clampLspDelay(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
}

// diagnosticsSyncDelay decides when diagnostics may refresh. Clean
// text (open/save) syncs promptly; dirty text waits for the idle
// delay, or never until save in save mode. While the completion
// popup is open on dirty text, diagnostics hold (-2): half-typed
// names like ngIiiif are the popup's business until it closes, then
// the normal pause/save timing resumes. Returns ms, -1 for save
// mode, or -2 while completion holds them.
export function diagnosticsSyncDelay(
  mode: "idle" | "save",
  dirty: boolean,
  idleDelayMs: number,
  completionOpen = false,
): number {
  if (!dirty) return 250;
  if (completionOpen) return -2;
  return mode === "save" ? -1 : clampLspDelay(idleDelayMs, 2500, 500, 10000);
}

// resolveModuleSpecifier maps a relative import path ("./tab.component")
// to a project file, trying the usual extensions and index files.
// Returns "" for package imports and paths with no matching file.
// The language server normally answers definition on the specifier
// itself; this covers servers that stay silent there.
export function resolveModuleSpecifier(
  fromPath: string,
  specifier: string,
  projectPaths: string[],
): string {
  if (!/^\.\.?\//.test(specifier)) return "";
  const folder = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/")) : "";
  const parts = (folder ? folder.split("/") : []).concat(specifier.split("/"));
  const normalized: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") normalized.pop();
    else normalized.push(part);
  }
  const base = normalized.join("/");
  if (!base) return "";
  const known = new Set(projectPaths);
  const candidates = [base,
    ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".html", ".json"]
      .map((extension) => base + extension),
    ...["/index.ts", "/index.tsx", "/index.js", "/index.jsx"]
      .map((suffix) => base + suffix)];
  return candidates.find((candidate) => known.has(candidate)) ?? "";
}

// completionPopupPosition anchors the popup above the caret line.
// Args: text/caret in display coords, scroll, stack size, and how
// many annotation spacer lines sit above the caret. Returns CSS
// left/top plus whether the popup flips below near the top edge.
export function completionPopupPosition(options: {
  text: string;
  caret: number;
  scrollTop: number;
  scrollLeft: number;
  width: number;
  height: number;
  spacerLines?: number;
  // Measured editor metrics; defaults match the shipped editor CSS.
  lineHeight?: number;
  paddingTop?: number;
  paddingLeft?: number;
  charWidth?: number;
  // Canvas-measured width of the caret line text, when available.
  lineTextWidth?: number;
  tabSize?: number;
  popupWidth?: number;
}): { left: number; top: number; below: boolean } {
  const lineHeight = options.lineHeight && options.lineHeight > 0 ? options.lineHeight : 13 * 1.55;
  const paddingTop = options.paddingTop ?? 12;
  const paddingLeft = options.paddingLeft ?? 14;
  const charWidth = options.charWidth && options.charWidth > 0 ? options.charWidth : 7.83;
  const tabSize = Math.max(1, Math.round(options.tabSize ?? 4));
  const before = options.text.slice(0, Math.max(0, options.caret));
  const line = before.split("\n").length - 1 + (options.spacerLines ?? 0);
  const lineText = before.slice(before.lastIndexOf("\n") + 1);
  let column = 0;
  for (const character of lineText) {
    column = character === "\t" ? column + (tabSize - (column % tabSize)) : column + 1;
  }
  const caretTop = paddingTop + line * lineHeight - options.scrollTop;
  const textWidth = options.lineTextWidth !== undefined && options.lineTextWidth >= 0
    ? options.lineTextWidth
    : column * charWidth;
  const caretLeft = paddingLeft + textWidth - options.scrollLeft;
  const popupWidth = options.popupWidth && options.popupWidth > 0
    ? options.popupWidth
    : Math.min(480, Math.max(280, options.width - 16));
  const left = Math.max(8, Math.min(caretLeft, Math.max(8, options.width - popupWidth - 8)));
  const below = caretTop < 270;
  const top = below
    ? Math.min(options.height - 48, caretTop + lineHeight + 6)
    : caretTop - 6;
  return { left, top: Math.max(8, top), below };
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
    if (end < start || start > text.length || start > caretOffset) {
      start = caretOffset - wordBeforeCaret(text, caretOffset).length;
      end = caretOffset;
    } else if (end < caretOffset && /^[\w$]*$/.test(text.slice(end, caretOffset))) {
      // The user kept typing after the request: the range is stale, so
      // replace through the caret instead of leaving the typed suffix
      // behind the inserted label (value + va -> valueva).
      end = caretOffset;
    }
  } else {
    start = caretOffset - wordBeforeCaret(text, caretOffset).length;
    end = caretOffset;
  }
  const insert = item.insertText || item.label;
  const mainEdit: LspTextEdit = {
    ...offsetToEditRange(text, start, end),
    newText: insert,
  };
  const applied = applyTextEdits(text, [mainEdit, ...(item.additionalEdits ?? [])]);
  if (!applied) {
    // Overlapping or stale side edits: keep the main insert only,
    // rather than dropping the completion the user picked.
    return {
      text: text.slice(0, start) + insert + text.slice(end),
      caret: start + insert.length,
    };
  }
  // Caret follows the main insert, shifted by side edits before it.
  let caret = start + insert.length;
  for (const edit of item.additionalEdits ?? []) {
    const editStart = positionToOffset(text, edit.startLine, edit.startCharacter);
    const editEnd = positionToOffset(text, edit.endLine, edit.endCharacter);
    if (editEnd <= start) caret += edit.newText.length - (editEnd - editStart);
  }
  return { text: applied, caret };
}

// offsetToEditRange names one offset span as an LSP edit range.
function offsetToEditRange(
  text: string,
  start: number,
  end: number,
): Omit<LspTextEdit, "newText"> {
  const startPosition = offsetToPosition(text, start);
  const endPosition = offsetToPosition(text, end);
  return {
    startLine: startPosition.line,
    startCharacter: startPosition.character,
    endLine: endPosition.line,
    endCharacter: endPosition.character,
  };
}

// applyTextEdits applies edits to one file's text, or returns null
// when any range is invalid or edits overlap. Applying nothing beats
// applying half a rename.
export function applyTextEdits(text: string, edits: LspTextEdit[]): string | null {
  const lines = text.split("\n");
  const spans = edits.map((edit) => {
    const validLine = (line: number) => Number.isInteger(line) && line >= 0 && line < lines.length;
    if (!validLine(edit.startLine) || !validLine(edit.endLine)) return null;
    if (edit.startCharacter < 0 || edit.startCharacter > lines[edit.startLine].length) return null;
    if (edit.endCharacter < 0 || edit.endCharacter > lines[edit.endLine].length) return null;
    const start = positionToOffset(text, edit.startLine, edit.startCharacter);
    const end = positionToOffset(text, edit.endLine, edit.endCharacter);
    if (end < start) return null;
    return { start, end, newText: String(edit.newText ?? "") };
  });
  if (spans.some((span) => span === null)) return null;
  const sorted = (spans as { start: number; end: number; newText: string }[])
    .sort((left, right) => right.start - left.start || right.end - left.end);
  for (let index = 0; index + 1 < sorted.length; index += 1) {
    // Descending order: each edit must end at or before the next
    // edit's start (the one earlier in the file).
    if (sorted[index].start < sorted[index + 1].end) return null;
  }
  let result = text;
  for (const span of sorted) {
    result = result.slice(0, span.start) + span.newText + result.slice(span.end);
  }
  return result;
}

// applyWorkspaceEdit applies a workspace edit to a path->text map.
// Returns the changed files only, or null when the edit carries
// unsupported operations, names a file with no known text, or any
// file's edits do not apply cleanly. Nothing is half-applied.
export function applyWorkspaceEdit(
  texts: Map<string, string>,
  edit: LspWorkspaceEdit,
): Map<string, string> | null {
  if (!edit || (edit.unsupported && edit.unsupported.length > 0)) return null;
  const changed = new Map<string, string>();
  for (const file of edit.files ?? []) {
    const text = texts.get(file.path);
    if (text === undefined) return null;
    const next = applyTextEdits(text, file.edits);
    if (next === null) return null;
    if (next !== text) changed.set(file.path, next);
  }
  return changed;
}

export interface RenamePreviewRow {
  path: string;
  line: number; // 1-based
  before: string;
  after: string;
}

// renamePreviewRows turns a workspace edit into readable preview
// lines: file, line, and the line before/after the edit. Edits on
// one line merge into one row. Unknown file text shows the new text.
export function renamePreviewRows(
  edit: LspWorkspaceEdit,
  texts: Map<string, string>,
): RenamePreviewRow[] {
  const rows: RenamePreviewRow[] = [];
  for (const file of edit.files ?? []) {
    const lines = (texts.get(file.path) ?? "").split("\n");
    const byLine = new Map<number, LspTextEdit[]>();
    for (const textEdit of file.edits) {
      const list = byLine.get(textEdit.startLine) ?? [];
      list.push(textEdit);
      byLine.set(textEdit.startLine, list);
    }
    for (const [line, edits] of [...byLine.entries()].sort((a, b) => a[0] - b[0])) {
      const before = (lines[line] ?? "").trim();
      let after = lines[line] ?? "";
      for (const textEdit of [...edits].sort((a, b) => b.startCharacter - a.startCharacter)) {
        after = after.slice(0, textEdit.startCharacter) + textEdit.newText
          + after.slice(textEdit.endCharacter);
      }
      rows.push({ path: file.path, line: line + 1, before, after: after.trim() });
    }
  }
  return rows;
}

// wordAtCaret reads the identifier around the caret, for the rename
// dialog's starting value.
export function wordAtCaret(
  text: string,
  offset: number,
): { word: string; start: number; end: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let start = clamped;
  let end = clamped;
  while (start > 0 && /[\w$]/.test(text[start - 1])) start -= 1;
  while (end < text.length && /[\w$]/.test(text[end])) end += 1;
  return { word: text.slice(start, end), start, end };
}

// definitionPreviewLines cuts the context window shown in the peek
// panel. Args: target file text and its 0-based definition line.
// Returns the window lines plus where the definition sits inside it.
export function definitionPreviewLines(
  text: string,
  line: number,
  before = 35,
  after = 75,
): { startLine: number; targetLine: number; lines: string[] } {
  const allLines = text.split("\n");
  const targetLine = Math.max(0, Math.min(line, allLines.length - 1));
  const startLine = Math.max(0, targetLine - Math.max(0, before));
  const endLine = Math.min(allLines.length, targetLine + Math.max(0, after) + 1);
  return { startLine, targetLine, lines: allLines.slice(startLine, endLine) };
}

// flattenProjectDiagnostics lists project diagnostics as jump rows,
// errors first inside each file, files in path order.
export function flattenProjectDiagnostics(
  rows: LspProjectDiagnostics[] | undefined,
): { path: string; diagnostic: LspDiagnostic }[] {
  const flat: { path: string; diagnostic: LspDiagnostic }[] = [];
  for (const row of [...(rows ?? [])].sort((a, b) => a.path.localeCompare(b.path))) {
    const diagnostics = [...row.diagnostics]
      .sort((a, b) => a.severity - b.severity || a.line - b.line);
    for (const diagnostic of diagnostics) flat.push({ path: row.path, diagnostic });
  }
  return flat;
}

// projectDiagnosticCounts totals errors/warnings/files, preferring
// the server's counts when it sent them.
export function projectDiagnosticCounts(
  status: Pick<LspStatus, "projectDiagnostics" | "projectDiagnosticCounts"> | null,
): { errors: number; warnings: number; files: number } {
  if (status?.projectDiagnosticCounts) return status.projectDiagnosticCounts;
  const counts = { errors: 0, warnings: 0, files: 0 };
  for (const row of status?.projectDiagnostics ?? []) {
    if (row.diagnostics.length) counts.files += 1;
    for (const diagnostic of row.diagnostics) {
      if (diagnostic.severity === 1) counts.errors += 1;
      else if (diagnostic.severity === 2) counts.warnings += 1;
    }
  }
  return counts;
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

// completionContext decides whether typing at the caret should open
// completion, and with which trigger. Member access (this.) works in
// code; templates add interpolation {{ }}, event bindings
// (click)="...", property/structural bindings [x]="..." / *ngIf="...",
// two-way [(x)]="...", control flow @if (...), and Vue/Svelte
// @click="..." / :prop="...". Args: whole display text, caret offset,
// file path. Returns trigger character ("" = invoked) and fragment.
export function completionContext(
  text: string,
  caret: number,
  filePath: string,
): { trigger: string; fragment: string } | null {
  const before = text.slice(0, Math.max(0, caret));
  const fragment = wordBeforeCaret(text, caret);
  if (/(?:[\w$)\]]|\?)\.[\w$]*$/.test(before)) {
    return { trigger: ".", fragment };
  }
  const template = /\.(?:html?|vue|svelte|astro)$/i.test(filePath)
    || /template\s*:\s*[`'"]/.test(text.slice(0, 4000));
  if (!template) return null;
  // Inside an unclosed interpolation: {{, {{ name, {{ user.na
  const openInterp = before.lastIndexOf("{{");
  const closeInterp = before.lastIndexOf("}}");
  if (openInterp > closeInterp && !before.slice(openInterp).includes("\n\n")) {
    return { trigger: "", fragment };
  }
  // Inside a binding attribute value on the current tag: the last
  // =" or =' before the caret belongs to a binding attribute and
  // its quote is still open.
  const tagStart = before.lastIndexOf("<");
  const tagText = tagStart >= 0 ? before.slice(tagStart) : "";
  if (tagStart >= 0 && !tagText.includes(">")) {
    const attr = tagText.match(
      /(\((?:[\w.-]+)\)|\[\([\w.-]+\)\]|\[[\w.-]+\]|\*[\w.-]+|@[\w.-]+|:[\w.-]+|v-[\w.-]+|#[\w.-]+)\s*=\s*(["'])([^"']*)$/,
    );
    if (attr) return { trigger: "", fragment };
    // Component/directive tag name: <app-lo, <app-, <di. The
    // fragment keeps hyphens so selector labels filter correctly.
    const tagName = tagText.match(/^<([A-Za-z][\w-]*)$/);
    if (tagName) return { trigger: "", fragment: tagName[1] };
    if (/^<$/.test(tagText)) return { trigger: "", fragment: "" };
    // Typing a directive/attribute/event name inside a tag:
    // <div *ng, <div (cl, <div ng, <div [ng, <button (click)=
    // (incomplete event, value not started yet).
    if (/(?:\s)(?:\(\[|\[\(|[(*\[@:#])?[\w.-]*$/.test(tagText)
      || /\([\w.-]+\)\s*=\s*$/.test(tagText)
      || /\[[\w.-]+\]\s*=\s*$/.test(tagText)) {
      return { trigger: "", fragment };
    }
  }
  // Angular control flow: @if (na, @for (item of it, @switch (va
  if (/@(?:if|else if|for|switch|case)\s*\([^)]*$/.test(before)) {
    return { trigger: "", fragment };
  }
  return null;
}

// kebabName turns PascalCase/camelCase into kebab-case file naming.
export function kebabName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/[_\s]+/g, "-")
    .toLowerCase();
}

const renameFileSuffixes = [
  "Component", "Service", "Directive", "Pipe", "Guard", "Interceptor",
  "Resolver", "Module", "Controller", "Model", "Store",
];

// fileRenameForSymbol names the file rename that follows a symbol
// rename, IntelliJ style: TabComponent in tab-component.ts renamed
// to PanelComponent offers panel-component.ts (same folder). Also
// PascalCase and plain matching bases. Returns null when the file
// name does not follow the symbol.
export function fileRenameForSymbol(
  filePath: string,
  oldName: string,
  newName: string,
): { from: string; to: string; oldBase: string; newBase: string } | null {
  if (!oldName || !newName || oldName === newName) return null;
  const slash = filePath.lastIndexOf("/");
  const folder = slash >= 0 ? filePath.slice(0, slash + 1) : "";
  const fileName = filePath.slice(slash + 1);
  const dot = fileName.indexOf(".");
  if (dot <= 0) return null;
  const base = fileName.slice(0, dot);
  const rest = fileName.slice(dot); // .ts, .component.ts, .spec.ts
  const suffix = renameFileSuffixes.find((entry) =>
    oldName.endsWith(entry) && oldName.length > entry.length);
  const oldCore = suffix ? oldName.slice(0, -suffix.length) : oldName;
  const newCore = suffix && newName.endsWith(suffix)
    ? newName.slice(0, -suffix.length) : newName;
  let newBase = "";
  if (base === kebabName(oldName)) newBase = kebabName(newName);
  else if (suffix && base === kebabName(oldCore)) newBase = kebabName(newCore);
  else if (base === oldName) newBase = newName;
  else if (base === oldCore && suffix) newBase = newCore;
  else if (base.toLowerCase() === oldName.toLowerCase()) newBase = newName;
  if (!newBase || newBase === base) return null;
  return {
    from: filePath,
    to: `${folder}${newBase}${rest}`,
    oldBase: base,
    newBase,
  };
}

// importPathEdits rewrites quoted module paths that name the old
// file base (./tab-component, ../tab/tab-component.spec) to the new
// base, so a file rename keeps imports pointing at it.
export function importPathEdits(
  texts: Map<string, string>,
  oldBase: string,
  newBase: string,
): LspWorkspaceEdit {
  const files: LspWorkspaceEdit["files"] = [];
  let editCount = 0;
  const pattern = new RegExp(
    `(['"\`])((?:\\.{1,2}/|@/)[^'"\`]*?/)${oldBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}((?:\\.[\\w-]+)?)(['"\`])`,
    "g",
  );
  const barePattern = new RegExp(
    `(['"\`])((?:\\.{1,2}/))${oldBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}((?:\\.[\\w-]+)?)(['"\`])`,
    "g",
  );
  for (const [path, text] of texts) {
    const edits: LspTextEdit[] = [];
    for (const regex of [pattern, barePattern]) {
      for (const match of text.matchAll(regex)) {
        const at = (match.index ?? 0) + match[1].length + match[2].length;
        if (edits.some((edit) =>
          positionToOffset(text, edit.startLine, edit.startCharacter) === at)) continue;
        edits.push({ ...offsetToEditRange(text, at, at + oldBase.length), newText: newBase });
      }
    }
    if (edits.length) {
      files.push({ path, edits });
      editCount += edits.length;
    }
  }
  return { files, unsupported: [], editCount };
}

// mergeWorkspaceEdits combines two edits (symbol rename + import
// path rewrites), dropping exact duplicates.
export function mergeWorkspaceEdits(
  left: LspWorkspaceEdit,
  right: LspWorkspaceEdit,
): LspWorkspaceEdit {
  const byPath = new Map<string, LspTextEdit[]>();
  let editCount = 0;
  for (const edit of [left, right]) {
    for (const file of edit.files) {
      const list = byPath.get(file.path) ?? [];
      for (const textEdit of file.edits) {
        const key = `${textEdit.startLine}:${textEdit.startCharacter}:${textEdit.endLine}:${textEdit.endCharacter}:${textEdit.newText}`;
        if (list.some((entry) =>
          `${entry.startLine}:${entry.startCharacter}:${entry.endLine}:${entry.endCharacter}:${entry.newText}` === key)) continue;
        list.push(textEdit);
        editCount += 1;
      }
      byPath.set(file.path, list);
    }
  }
  return {
    files: [...byPath.entries()].map(([path, edits]) => ({ path, edits })),
    unsupported: [...left.unsupported, ...right.unsupported],
    editCount,
  };
}

// incompleteTemplateAtCaret reports a half-typed template construct
// at the caret (unclosed tag, binding, event, or interpolation).
// Diagnostics hold while it is true on dirty text: pausing to think
// mid-(click)="..." or <app-lo must not pop an error (and its panel)
// over the typing. Saving still syncs and reports for real.
export function incompleteTemplateAtCaret(
  text: string,
  caret: number,
  filePath: string,
): boolean {
  if (!/\.(?:html?|vue|svelte|astro)$/i.test(filePath)
    && !/template\s*:\s*[`'"]/.test(text.slice(0, 4000))) return false;
  if (completionContext(text, caret, filePath)) return true;
  const before = text.slice(0, Math.max(0, caret));
  const tagStart = before.lastIndexOf("<");
  if (tagStart >= 0 && !before.slice(tagStart).includes(">")) return true;
  return before.lastIndexOf("{{") > before.lastIndexOf("}}");
}
