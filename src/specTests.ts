// Spec-style unit tests: test("block", "title", { input, expected }).
// They live in .test.js files, the existing storage. This module reads
// those calls without running project code, and rewrites one call at a
// time so the Unit tests cards can edit title/input/expected in place.

export interface SpecTest {
  file: string;
  blockName: string;
  description: string;
  input: unknown;
  expected: unknown;
  expectedError?: string;
  extra: Record<string, unknown>;
  startOffset: number;
  endOffset: number; // after the closing paren, before any semicolon
  index: number; // occurrence order inside the file
}

export interface SpecCardDraft {
  title: string;
  inputText: string;
  expectedText: string;
  error?: string;
}

const isIdentStart = (char: string) => /[A-Za-z_$]/.test(char);
const isIdent = (char: string) => /[\w$]/.test(char);

// skipQuoted returns the offset just after a string/template starting at
// `start`, or the end of the text when it never closes.
function skipQuoted(text: string, start: number): number {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") index += 2;
    else if (char === quote) return index + 1;
    else if (quote === "`" && char === "$" && text[index + 1] === "{") {
      const close = findMatching(text, index + 1);
      if (close < 0) return text.length;
      index = close + 1;
    } else index += 1;
  }
  return text.length;
}

// skipComment returns the offset after a // or /* */ comment, or -1.
function skipComment(text: string, start: number): number {
  if (text[start] !== "/") return -1;
  if (text[start + 1] === "/") {
    const end = text.indexOf("\n", start);
    return end < 0 ? text.length : end;
  }
  if (text[start + 1] === "*") {
    const end = text.indexOf("*/", start + 2);
    return end < 0 ? text.length : end + 2;
  }
  return -1;
}

// findMatching finds the bracket matching the one at `start`, honouring
// strings, templates, and comments. Returns -1 when unbalanced.
function findMatching(text: string, start: number): number {
  const open = text[start];
  const close = open === "(" ? ")" : open === "{" ? "}" : "]";
  let depth = 0;
  let index = start;
  while (index < text.length) {
    const char = text[index];
    if (char === '"' || char === "'" || char === "`") {
      index = skipQuoted(text, index);
      continue;
    }
    const commentEnd = skipComment(text, index);
    if (commentEnd >= 0) {
      index = commentEnd;
      continue;
    }
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

// splitArguments splits a call's inner text on top-level commas.
function splitArguments(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < inner.length) {
    const char = inner[index];
    if (char === '"' || char === "'" || char === "`") {
      index = skipQuoted(inner, index);
      continue;
    }
    const commentEnd = skipComment(inner, index);
    if (commentEnd >= 0) {
      index = commentEnd;
      continue;
    }
    if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(inner.slice(start, index));
      start = index + 1;
    }
    index += 1;
  }
  parts.push(inner.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

// LiteralParser reads one plain data literal: object, array, string,
// number, true/false/null/undefined. Anything computed (a variable, a
// call, a spread, a shorthand) fails, so a card never guesses at code.
class LiteralParser {
  private index = 0;
  private text: string;
  constructor(text: string) {
    this.text = text;
  }

  parse(): unknown {
    const value = this.value();
    this.skipSpace();
    if (this.index !== this.text.length) throw new Error("trailing text");
    return value;
  }

  private skipSpace() {
    for (;;) {
      while (this.index < this.text.length && /\s/.test(this.text[this.index])) this.index += 1;
      const commentEnd = skipComment(this.text, this.index);
      if (commentEnd < 0) return;
      this.index = commentEnd;
    }
  }

  private value(): unknown {
    this.skipSpace();
    const char = this.text[this.index];
    if (char === "{") return this.object();
    if (char === "[") return this.array();
    if (char === '"' || char === "'" || char === "`") return this.string();
    const rest = this.text.slice(this.index);
    const word = rest.match(/^(true|false|null|undefined)\b/);
    if (word) {
      this.index += word[1].length;
      return word[1] === "true" ? true : word[1] === "false" ? false : word[1] === "null" ? null : undefined;
    }
    const number = rest.match(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
    if (number) {
      this.index += number[0].length;
      return Number(number[0]);
    }
    throw new Error(`not a plain value at ${this.index}`);
  }

  private object(): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    this.index += 1; // {
    this.skipSpace();
    if (this.text[this.index] === "}") {
      this.index += 1;
      return result;
    }
    for (;;) {
      this.skipSpace();
      const char = this.text[this.index];
      let key: string;
      if (char === '"' || char === "'" || char === "`") key = this.string();
      else {
        const match = this.text.slice(this.index).match(/^[A-Za-z_$][\w$]*/);
        if (!match) throw new Error("bad object key");
        key = match[0];
        this.index += key.length;
      }
      this.skipSpace();
      if (this.text[this.index] !== ":") throw new Error("shorthand or method is not plain data");
      this.index += 1;
      result[key] = this.value();
      this.skipSpace();
      if (this.text[this.index] === ",") {
        this.index += 1;
        this.skipSpace();
        if (this.text[this.index] === "}") {
          this.index += 1;
          return result;
        }
        continue;
      }
      if (this.text[this.index] === "}") {
        this.index += 1;
        return result;
      }
      throw new Error("expected , or } in object");
    }
  }

  private array(): unknown[] {
    const result: unknown[] = [];
    this.index += 1; // [
    this.skipSpace();
    if (this.text[this.index] === "]") {
      this.index += 1;
      return result;
    }
    for (;;) {
      result.push(this.value());
      this.skipSpace();
      if (this.text[this.index] === ",") {
        this.index += 1;
        this.skipSpace();
        if (this.text[this.index] === "]") {
          this.index += 1;
          return result;
        }
        continue;
      }
      if (this.text[this.index] === "]") {
        this.index += 1;
        return result;
      }
      throw new Error("expected , or ] in array");
    }
  }

  private string(): string {
    const quote = this.text[this.index];
    let index = this.index + 1;
    let result = "";
    while (index < this.text.length) {
      const char = this.text[index];
      if (char === quote) {
        this.index = index + 1;
        return result;
      }
      if (quote === "`" && char === "$" && this.text[index + 1] === "{") {
        throw new Error("template with ${} is not plain data");
      }
      if (char === "\\") {
        const next = this.text[index + 1] ?? "";
        const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" };
        if (next === "u" && this.text[index + 2] === "{") {
          const end = this.text.indexOf("}", index + 3);
          if (end < 0) throw new Error("bad unicode escape");
          result += String.fromCodePoint(Number.parseInt(this.text.slice(index + 3, end), 16));
          index = end + 1;
        } else if (next === "u" && /^[0-9a-fA-F]{4}$/.test(this.text.slice(index + 2, index + 6))) {
          result += String.fromCharCode(Number.parseInt(this.text.slice(index + 2, index + 6), 16));
          index += 6;
        } else if (next === "x" && /^[0-9a-fA-F]{2}$/.test(this.text.slice(index + 2, index + 4))) {
          result += String.fromCharCode(Number.parseInt(this.text.slice(index + 2, index + 4), 16));
          index += 4;
        } else if (next === "\n") {
          index += 2; // line continuation
        } else {
          result += simple[next] ?? next;
          index += 2;
        }
        continue;
      }
      result += char;
      index += 1;
    }
    throw new Error("unterminated string");
  }
}

// parseLiteral reads plain data or throws; exported for tests.
export function parseLiteral(text: string): unknown {
  return new LiteralParser(text).parse();
}

// parseSpecTests lists spec-style tests in one test file, with the exact
// offsets of each call so a card edit rewrites only that call. Function
// tests and specs with computed values are left to the grouped list.
export function parseSpecTests(file: string, text: string): SpecTest[] {
  const specs: SpecTest[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === '"' || char === "'" || char === "`") {
      index = skipQuoted(text, index);
      continue;
    }
    const commentEnd = skipComment(text, index);
    if (commentEnd >= 0) {
      index = commentEnd;
      continue;
    }
    if (!isIdentStart(char)) {
      index += 1;
      continue;
    }
    const start = index;
    while (index < text.length && isIdent(text[index])) index += 1;
    const name = text.slice(start, index);
    if (name !== "test" && name !== "it") continue;
    if (text[start - 1] === ".") continue; // someObject.test(...) is not ours
    let cursor = index;
    while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1;
    if (text[cursor] !== "(") continue;
    const close = findMatching(text, cursor);
    if (close < 0) break;
    const args = splitArguments(text.slice(cursor + 1, close));
    index = close + 1;
    if (args.length !== 3) continue;
    try {
      const blockName = parseLiteral(args[0]);
      const description = parseLiteral(args[1]);
      const spec = parseLiteral(args[2]);
      if (typeof blockName !== "string" || typeof description !== "string") continue;
      if (!spec || typeof spec !== "object" || Array.isArray(spec)) continue;
      const fields = spec as Record<string, unknown>;
      if (!("input" in fields) && !("expected" in fields) && !("expectedError" in fields)) continue;
      const { input, expected, expectedError, ...extra } = fields;
      specs.push({
        file,
        blockName,
        description,
        input,
        expected,
        expectedError: typeof expectedError === "string" ? expectedError : undefined,
        extra,
        startOffset: start,
        endOffset: close + 1,
        index: specs.length,
      });
    } catch {
      // Computed spec: the grouped list still shows it; no card.
    }
  }
  return specs;
}

// formatValue renders a value as tab-indented JSON, like the Space cards.
function formatValue(value: unknown): string {
  if (value === undefined) return "undefined";
  return JSON.stringify(value, null, "\t") ?? "undefined";
}

// indentLines prefixes every line after the first with one tab.
function indentLines(text: string): string {
  return text.replace(/\n/g, "\n\t");
}

// formatSpecTest writes one spec call in the house shape.
export function formatSpecTest(spec: {
  blockName: string;
  description: string;
  input: unknown;
  expected: unknown;
  expectedError?: string;
  extra?: Record<string, unknown>;
}): string {
  const lines = [
    `test(${JSON.stringify(spec.blockName)}, ${JSON.stringify(spec.description)}, {`,
    `\tinput: ${indentLines(formatValue(spec.input))},`,
  ];
  if (spec.expectedError !== undefined) {
    lines.push(`\texpectedError: ${JSON.stringify(spec.expectedError)},`);
  } else {
    lines.push(`\texpected: ${indentLines(formatValue(spec.expected))},`);
  }
  for (const [key, value] of Object.entries(spec.extra ?? {})) {
    lines.push(`\t${/^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key)}: ${indentLines(formatValue(value))},`);
  }
  lines.push("});");
  return lines.join("\n");
}

// replaceSpecTest swaps one spec call for its edited form. Only that
// call changes; comments, function tests, and other specs stay put.
export function replaceSpecTest(
  text: string,
  spec: SpecTest,
  edited: { description: string; input: unknown; expected: unknown },
): string {
  let end = spec.endOffset;
  if (text[end] === ";") end += 1;
  const expectedChanged = JSON.stringify(edited.expected) !== JSON.stringify(spec.expected);
  const replacement = formatSpecTest({
    blockName: spec.blockName,
    description: edited.description,
    input: edited.input,
    expected: edited.expected,
    // An expectedError spec keeps its error expectation until the user
    // actually edits the expected output.
    expectedError: expectedChanged ? undefined : spec.expectedError,
    extra: spec.extra,
  });
  return text.slice(0, spec.startOffset) + replacement + text.slice(end);
}

// deleteSpecTest removes one spec call and the blank line after it.
export function deleteSpecTest(text: string, spec: SpecTest): string {
  let end = spec.endOffset;
  if (text[end] === ";") end += 1;
  if (text[end] === "\n") end += 1;
  if (text[end] === "\n") end += 1;
  let start = spec.startOffset;
  while (start > 0 && (text[start - 1] === " " || text[start - 1] === "\t")) start -= 1;
  return text.slice(0, start) + text.slice(end);
}

// appendSpecTest adds a spec call at the end of a test file.
export function appendSpecTest(
  text: string,
  spec: { blockName: string; description: string; input: unknown; expected: unknown },
): string {
  const base = text.trim() ? `${text.replace(/\s+$/, "")}\n\n` : "";
  return `${base}${formatSpecTest(spec)}\n`;
}

// validateSpecDraft checks one card's fields. Returns parsed values, or
// a plain error naming the field that is wrong.
export function validateSpecDraft(draft: SpecCardDraft):
  | { ok: true; description: string; input: unknown; expected: unknown }
  | { ok: false; error: string } {
  const description = draft.title.trim();
  if (!description) return { ok: false, error: "Give the test a title first." };
  let input: unknown;
  try {
    input = JSON.parse(draft.inputText) as unknown;
  } catch {
    return { ok: false, error: "Input is not valid JSON. Fix it, then click away to save." };
  }
  let expected: unknown;
  try {
    expected = JSON.parse(draft.expectedText) as unknown;
  } catch {
    return { ok: false, error: "Expected output is not valid JSON. Fix it, then click away to save." };
  }
  return { ok: true, description, input, expected };
}

// specDraftOf is the card text for a saved spec.
export function specDraftOf(spec: SpecTest): SpecCardDraft {
  return {
    title: spec.description,
    inputText: formatValue(spec.input),
    expectedText: formatValue(spec.expected),
  };
}

// testGroupLabel names the group a listed test belongs to. A literal
// "blockName" target is the old Add-test placeholder, not a block: those
// tests group under their file until retargeted.
export function testGroupLabel(
  test: { file: string; blockName: string; description: string },
  knownBlocks: string[],
): string {
  if (test.blockName && test.blockName !== "blockName") return test.blockName;
  const mentioned = knownBlocks.find((name) => test.description.includes(name));
  return mentioned ?? test.file;
}
