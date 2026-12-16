// Pure parser: turns one JS/TS/Vue file's top-level declarations into
// code blocks for the graph. No execution, no dependencies — text in,
// blocks out. Vue single-file components parse their <script> sections;
// block ranges stay in whole-file offsets so block edits splice the
// script range and leave template/style untouched.

export type BlockKind = "function" | "data" | "class" | "import";

export interface CodeBlock {
  id: string;
  name: string;
  kind: BlockKind;
  startLine: number; // 1-based, inclusive
  endLine: number;
  startOffset: number;
  endOffset: number; // exclusive
  code: string;
  inputs: string[];
  outputs: string[];
  exported: boolean;
  members: string[]; // class methods, or names an import brings in
  memberBlocks: MemberBlock[]; // editable class members with ranges
  source: string; // import source path, else ""
  calls: string[]; // names of other blocks this block calls
}

// MemberBlock is one class method/constructor with its own range, so it
// can be edited, tested, and ruled on separately from the whole class.
export interface MemberBlock {
  name: string;
  startLine: number;
  endLine: number;
  startOffset: number;
  endOffset: number;
  code: string;
  inputs: string[];
}

interface LineInfo {
  text: string;
  stripped: string;
  offset: number;
  depthBefore: number;
}

interface NoiseState { inBlockComment: boolean; inTemplate: boolean }
const freshNoise = (): NoiseState => ({ inBlockComment: false, inTemplate: false });

// stripNoise blanks strings, templates, regexes, and comments so brace
// counting stays honest. Template state carries across lines.
function stripNoise(line: string, state: NoiseState): { text: string; state: NoiseState } {
  let result = "";
  let index = 0;
  let { inBlockComment: blockComment, inTemplate } = state;
  while (index < line.length) {
    const pair = line.slice(index, index + 2);
    if (blockComment) {
      if (pair === "*/") { blockComment = false; index += 2; } else index += 1;
      result += " ";
    } else if (inTemplate) {
      if (line[index] === "\\") index += 2;
      else if (line[index] === "`") { inTemplate = false; index += 1; }
      else index += 1;
      result += " ";
    } else if (pair === "/*") {
      blockComment = true; index += 2; result += "  ";
    } else if (pair === "//") {
      break;
    } else if (line[index] === "`") {
      inTemplate = true; index += 1; result += '""';
      // Consume to the closing backtick on this line when there is one.
      while (index < line.length && inTemplate) {
        if (line[index] === "\\") index += 2;
        else if (line[index] === "`") { inTemplate = false; index += 1; }
        else index += 1;
      }
    } else if (line[index] === '"' || line[index] === "'") {
      const quote = line[index];
      index += 1;
      while (index < line.length && line[index] !== quote) {
        if (line[index] === "\\") index += 1;
        index += 1;
      }
      index += 1;
      result += '""';
    } else if (line[index] === "/" && /(?:^|[=(,:[!&|?;]|return\s*)$/.test(result.trimEnd())) {
      // Regex literal: blank to the closing slash, honouring [classes].
      index += 1;
      let inClass = false;
      while (index < line.length) {
        if (line[index] === "\\") index += 2;
        else if (line[index] === "[") { inClass = true; index += 1; }
        else if (line[index] === "]") { inClass = false; index += 1; }
        else if (line[index] === "/" && !inClass) { index += 1; break; }
        else index += 1;
      }
      result += '""';
    } else {
      result += line[index];
      index += 1;
    }
  }
  return { text: result, state: { inBlockComment: blockComment, inTemplate } };
}

// splitLines returns each line with its offset and brace depth before it.
function splitLines(source: string): LineInfo[] {
  const lines: LineInfo[] = [];
  let offset = 0;
  let depth = 0;
  let noise = freshNoise();
  for (const text of source.split("\n")) {
    const stripped = stripNoise(text, noise);
    noise = stripped.state;
    lines.push({ text, stripped: stripped.text, offset, depthBefore: depth });
    for (const character of stripped.text) {
      if (character === "{") depth += 1;
      if (character === "}") depth = Math.max(0, depth - 1);
    }
    offset += text.length + 1;
  }
  return lines;
}

// splitTopLevel splits a parameter list on commas outside brackets.
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const character of text) {
    if ("([{<".includes(character)) depth += 1;
    if (")]}>".includes(character)) depth -= 1;
    if (character === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += character;
    }
  }
  if (current.trim()) parts.push(current);
  return parts;
}

// parameterNames cleans "(input, count = 0, name: string)" into names.
function parameterNames(parameterText: string): string[] {
  return splitTopLevel(parameterText)
    .map((part) => part.trim().replace(/^\.\.\./, "").split(/[=:]/)[0].trim())
    .filter(Boolean);
}

// returnOutputs guesses outputs from the last "return { a, b }" in the code.
function returnOutputs(code: string): string[] {
  const objectReturns = [...code.matchAll(/return\s*\{([^}]*)\}/g)];
  if (objectReturns.length > 0) {
    const keys = splitTopLevel(objectReturns[objectReturns.length - 1][1])
      .map((part) => part.trim().split(":")[0].trim())
      .filter((key) => /^[A-Za-z_$][\w$]*$/.test(key));
    if (keys.length > 0) return keys;
  }
  return /\breturn\b/.test(code) ? ["result"] : [];
}

// declarationEnd finds the line index where a declaration starting at
// startIndex ends: brace-balanced body, or the first top-level semicolon.
function declarationEnd(lines: LineInfo[], startIndex: number): number {
  let sawBrace = false;
  for (let index = startIndex; index < lines.length; index += 1) {
    const stripped = lines[index].stripped;
    if (stripped.includes("{")) sawBrace = true;
    const depthAfter = index + 1 < lines.length ? lines[index + 1].depthBefore : 0;
    if (sawBrace && depthAfter === 0) return index;
    if (!sawBrace && stripped.includes(";")) return index;
    if (!sawBrace && index > startIndex && lines[index].depthBefore === 0 && lines[index].text.trim() === "") {
      return index - 1;
    }
  }
  return lines.length - 1;
}

// importNames extracts the local names one import statement brings in.
function importNames(statement: string): string[] {
  const names: string[] = [];
  const named = statement.match(/\{([^}]*)\}/);
  if (named) {
    for (const part of named[1].split(",")) {
      const local = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (local) names.push(local);
    }
  }
  const namespace = statement.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
  if (namespace) names.push(namespace[1]);
  const defaultName = statement.match(/^import\s+(?:type\s+)?([A-Za-z_$][\w$]*)\s*(?:,|from)/);
  if (defaultName) names.push(defaultName[1]);
  return names;
}

// classMembers lists constructor and method names inside a class body.
function classMembers(code: string): string[] {
  const members: string[] = [];
  const body = code.slice(code.indexOf("{") + 1);
  for (const match of body.matchAll(/(?:^|[{};])\s*(?:async\s+|static\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g)) {
    if (!members.includes(match[1])) members.push(match[1]);
  }
  return members;
}

// classMemberBlocks finds method ranges at class-body depth (depth 1).
function classMemberBlocks(lines: LineInfo[], startIndex: number, endIndex: number, source: string): MemberBlock[] {
  const members: MemberBlock[] = [];
  const methodPattern = /^(?:async\s+|static\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/;
  for (let index = startIndex + 1; index < endIndex; index += 1) {
    if (lines[index].depthBefore !== 1) continue;
    const match = lines[index].text.trim().match(methodPattern);
    if (!match || match[1] === "if" || match[1] === "for" || match[1] === "while") continue;
    let memberEnd = index;
    while (memberEnd < endIndex) {
      const depthAfter = memberEnd + 1 < lines.length ? lines[memberEnd + 1].depthBefore : 0;
      if (depthAfter <= 1) break;
      memberEnd += 1;
    }
    const startOffset = lines[index].offset;
    const endOffset = lines[memberEnd].offset + lines[memberEnd].text.length;
    members.push({
      name: match[1],
      startLine: index + 1,
      endLine: memberEnd + 1,
      startOffset,
      endOffset,
      code: source.slice(startOffset, endOffset),
      inputs: parameterNames(match[2]),
    });
    index = memberEnd;
  }
  return members;
}

// balancedSlice returns text inside the bracket pair opening at
// openIndex (one of <({[), honouring strings, templates, and comments.
function balancedSlice(text: string, openIndex: number): string {
  const pairs: Record<string, string> = { "<": ">", "(": ")", "{": "}", "[": "]" };
  const open = text[openIndex];
  const close = pairs[open];
  if (!close) return "";
  let depth = 0;
  let index = openIndex;
  while (index < text.length) {
    const character = text[index];
    const pair = text.slice(index, index + 2);
    if (pair === "//") {
      const newline = text.indexOf("\n", index);
      index = newline < 0 ? text.length : newline;
      continue;
    }
    if (pair === "/*") {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 2;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      index += 1;
      while (index < text.length && text[index] !== character) {
        if (text[index] === "\\") index += 1;
        index += 1;
      }
      index += 1;
      continue;
    }
    if (character === open) depth += 1;
    if (character === close) {
      depth -= 1;
      if (depth === 0) return text.slice(openIndex + 1, index);
    }
    index += 1;
  }
  return text.slice(openIndex + 1);
}

// topLevelKeys lists keys of an object/type literal body: { post: Post,
// count?: number } -> [post, count]. Nested bodies stay out.
function topLevelKeys(body: string): string[] {
  const keys: string[] = [];
  for (const part of splitTopLevel(body.replace(/;/g, ","))) {
    const match = part.trim().match(/^(?:readonly\s+)?["']?([A-Za-z_$][\w$-]*)["']?\s*\??\s*:/);
    if (match && !keys.includes(match[1])) keys.push(match[1]);
  }
  return keys;
}

// stringList reads ['post', "count"] style literal names.
function stringList(body: string): string[] {
  return [...body.matchAll(/["']([A-Za-z_$][\w$-]*)["']/g)].map((match) => match[1]);
}

// macroNames extracts prop/emit names from a defineProps/defineEmits
// call in any of its forms: generic type, object, or string array.
// rest is the initializer text after "=" (or the bare call line).
function macroNames(rest: string, macro: "defineProps" | "defineEmits"): string[] {
  const at = rest.indexOf(macro);
  if (at < 0) return [];
  let index = at + macro.length;
  while (/\s/.test(rest[index] ?? "")) index += 1;
  if (rest[index] === "<") {
    const generic = balancedSlice(rest, index);
    if (macro === "defineEmits") {
      // Call-signature form: { (e: 'save', id: number): void }.
      const events = [...generic.matchAll(/\(\s*[A-Za-z_$][\w$]*\s*:\s*["']([\w$-]+)["']/g)]
        .map((match) => match[1]);
      return events.length ? [...new Set(events)] : topLevelKeys(generic);
    }
    const trimmed = generic.trim();
    return topLevelKeys(trimmed.startsWith("{") ? balancedSlice(trimmed, 0) : generic);
  }
  if (rest[index] === "(") {
    const argument = balancedSlice(rest, index).trim();
    if (argument.startsWith("{")) return topLevelKeys(balancedSlice(argument, 0));
    if (argument.startsWith("[")) return stringList(balancedSlice(argument, 0));
  }
  return [];
}

const functionPattern = /^(export\s+)?(?:default\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/;
const classPattern = /^(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/;
const variablePattern = /^(export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/;

// parseBlocks returns the top-level blocks of one file, in file order.
// filePath only names Vue components; SFC shape is detected from text so
// callers without a path still get Vue blocks.
export function parseBlocks(source: string, filePath = ""): CodeBlock[] {
  if (/\.vue$/i.test(filePath) || (/<script\b[^>]*>/.test(source) && /<template\b[^>]*>/.test(source))) {
    return parseVueBlocks(source, filePath);
  }
  const lines = splitLines(source);
  const blocks: CodeBlock[] = [];
  const exportedNames = new Set<string>();

  // Export lists can sit anywhere; collect them first.
  for (const match of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of match[1].split(",")) {
      const local = part.trim().split(/\s+as\s+/)[0].trim();
      if (local) exportedNames.add(local);
    }
  }
  const defaultExport = source.match(/export\s+default\s+([A-Za-z_$][\w$]*)\s*;/);
  if (defaultExport) exportedNames.add(defaultExport[1]);

  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.text.trim();
    if (line.depthBefore !== 0 || trimmed === "") {
      index += 1;
      continue;
    }

    let kind: BlockKind | "" = "";
    let name = "";
    let inputs: string[] = [];
    let outputs: string[] | undefined;
    let exported = false;
    let members: string[] = [];
    let importSource = "";

    const functionMatch = trimmed.match(functionPattern);
    const classMatch = trimmed.match(classPattern);
    const variableMatch = trimmed.match(variablePattern);

    if (/^import[\s{"']/.test(trimmed)) {
      kind = "import";
      const endIndex = declarationEnd(lines, index);
      const statement = lines.slice(index, endIndex + 1).map((entry) => entry.text).join("\n");
      members = importNames(statement);
      importSource = statement.match(/from\s*["']([^"']+)["']/)?.[1]
        ?? statement.match(/^import\s*["']([^"']+)["']/)?.[1] ?? "";
      name = members.join(", ") || importSource || "import";
      index = finishBlock(blocks, lines, index, endIndex, { kind, name, inputs, exported, members, memberBlocks: [], source: importSource });
      continue;
    }
    if (/^defineProps\b/.test(trimmed) || /^withDefaults\s*\(\s*defineProps\b/.test(trimmed)) {
      // Bare Vue macro without a const: still the component's inputs.
      kind = "data";
      name = "props";
      inputs = macroNames(trimmed, "defineProps");
      members = inputs;
      outputs = ["props"];
    } else if (/^defineEmits\b/.test(trimmed)) {
      kind = "data";
      name = "emit";
      members = macroNames(trimmed, "defineEmits");
      outputs = members.length ? members : ["emit"];
    } else if (functionMatch) {
      kind = "function";
      exported = Boolean(functionMatch[1]);
      name = functionMatch[3];
      inputs = parameterNames(functionMatch[4]);
    } else if (classMatch) {
      kind = "class";
      exported = Boolean(classMatch[1]);
      name = classMatch[2];
    } else if (variableMatch) {
      exported = Boolean(variableMatch[1]);
      name = variableMatch[3];
      const rest = trimmed.slice(variableMatch[0].length);
      const arrow = rest.match(/^\s*(?:async\s*)?\(([^)]*)\)\s*(?::[^=]+)?=>/)
        ?? rest.match(/^\s*(?:async\s*)?([A-Za-z_$][\w$]*)\s*=>/);
      if (arrow) {
        kind = "function";
        inputs = parameterNames(arrow[1]);
      } else if (/^\s*(?:async\s+)?function\b/.test(rest)) {
        kind = "function";
        inputs = parameterNames(rest.match(/\(([^)]*)\)/)?.[1] ?? "");
      } else if (/^\s*(?:withDefaults\s*\(\s*)?defineProps\b/.test(rest)) {
        kind = "data";
        inputs = macroNames(rest, "defineProps");
        members = inputs;
        outputs = ["props"];
      } else if (/^\s*defineEmits\b/.test(rest)) {
        kind = "data";
        members = macroNames(rest, "defineEmits");
        outputs = members.length ? members : ["emit"];
      } else if (/^\s*computed\s*(?:<[^>]*>)?\s*\(/.test(rest)) {
        // A computed is derived logic, so it graphs like a function.
        kind = "function";
        outputs = ["value"];
      } else {
        kind = "data";
      }
    }

    if (!kind) {
      index += 1;
      continue;
    }
    const endIndex = declarationEnd(lines, index);
    const code = source.slice(line.offset, lineEndOffset(lines, endIndex, source));
    const memberBlocks = kind === "class" ? classMemberBlocks(lines, index, endIndex, source) : [];
    if (kind === "class") {
      members = memberBlocks.length ? memberBlocks.map((member) => member.name) : classMembers(code);
      // A class block's inputs are its constructor parameters, so graph
      // ports and run-input mapping name what construction needs.
      inputs = memberBlocks.find((member) => member.name === "constructor")?.inputs
        ?? parameterNames(code.match(/constructor\s*\(([^)]*)\)/)?.[1] ?? "");
    }
    // Vue macros often span lines; read names from the whole declaration.
    if (/\bdefineProps\b/.test(code)) {
      inputs = macroNames(code, "defineProps");
      members = inputs;
      outputs = ["props"];
    } else if (/\bdefineEmits\b/.test(code)) {
      members = macroNames(code, "defineEmits");
      outputs = members.length ? members : ["emit"];
    }
    index = finishBlock(blocks, lines, index, endIndex, {
      kind,
      name,
      inputs,
      outputs,
      exported: exported || exportedNames.has(name),
      members,
      memberBlocks,
      source: importSource,
    });
  }

  // Call wires: a block mentioning another block's name as a call.
  const knownNames = new Set(blocks.flatMap((block) => [block.name, ...block.members]));
  for (const block of blocks) {
    const body = block.code.slice(block.code.indexOf("{") + 1);
    block.calls = [...knownNames].filter(
      (other) => other !== block.name && !block.members.includes(other) && new RegExp(`\\b${other}\\s*\\(`).test(body),
    );
  }
  return blocks;
}

// lineEndOffset returns the offset just past a line's text (no newline).
function lineEndOffset(lines: LineInfo[], lineIndex: number, source: string): number {
  const line = lines[lineIndex];
  return Math.min(source.length, line.offset + line.text.length);
}

// finishBlock appends one block and returns the next line index to scan.
function finishBlock(
  blocks: CodeBlock[],
  lines: LineInfo[],
  startIndex: number,
  endIndex: number,
  fields: { kind: BlockKind; name: string; inputs: string[]; outputs?: string[]; exported: boolean; members: string[]; memberBlocks: MemberBlock[]; source: string },
): number {
  const startOffset = lines[startIndex].offset;
  const endOffset = lines[endIndex].offset + lines[endIndex].text.length;
  const code = lines.slice(startIndex, endIndex + 1).map((line) => line.text).join("\n");
  const outputs = fields.outputs ??
    (fields.kind === "function" ? returnOutputs(code)
    : fields.kind === "data" ? ["value"]
    : fields.kind === "class" ? ["instance", ...fields.members]
    : fields.members);
  blocks.push({
    id: `${fields.name}@${startIndex + 1}`,
    name: fields.name,
    kind: fields.kind,
    startLine: startIndex + 1,
    endLine: endIndex + 1,
    startOffset,
    endOffset,
    code,
    inputs: fields.inputs,
    outputs,
    exported: fields.exported,
    members: fields.members,
    memberBlocks: fields.memberBlocks,
    source: fields.source,
    calls: [],
  });
  return endIndex + 1;
}

// --- Vue single-file components -------------------------------------------
// A .vue file is template + script + style. Blocks come from the script
// sections (script setup macros included) plus Options API sections
// (props/emits/computed/methods/data) that top-level parsing cannot see.
// Every range is shifted back to whole-file offsets/lines, so selecting
// and saving a block splices only that script range.

interface SfcSection {
  content: string;
  contentStart: number;
  contentEnd: number;
}

// sfcSections lists <tag>...</tag> contents with whole-file offsets.
function sfcSections(source: string, tag: string): SfcSection[] {
  const sections: SfcSection[] = [];
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "gi");
  for (const match of source.matchAll(pattern)) {
    const contentStart = (match.index ?? 0) + match[0].indexOf(">") + 1;
    sections.push({ content: match[1], contentStart, contentEnd: contentStart + match[1].length });
  }
  return sections;
}

function lineAt(text: string, offset: number): number {
  return text.slice(0, offset).split("\n").length;
}

// shiftBlock moves a script-relative block to whole-file coordinates.
function shiftBlock(block: CodeBlock, section: SfcSection, source: string): CodeBlock {
  const lineShift = lineAt(source, section.contentStart) - 1;
  return {
    ...block,
    id: `${block.name}@${block.startLine + lineShift}`,
    startLine: block.startLine + lineShift,
    endLine: block.endLine + lineShift,
    startOffset: block.startOffset + section.contentStart,
    endOffset: block.endOffset + section.contentStart,
    memberBlocks: block.memberBlocks.map((member) => ({
      ...member,
      startLine: member.startLine + lineShift,
      endLine: member.endLine + lineShift,
      startOffset: member.startOffset + section.contentStart,
      endOffset: member.endOffset + section.contentStart,
    })),
  };
}

// entryRanges splits an object body into top-level entries with offsets.
function entryRanges(body: string): { text: string; offset: number }[] {
  const entries: { text: string; offset: number }[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < body.length) {
    const character = body[index];
    if (character === '"' || character === "'" || character === "`") {
      index += 1;
      while (index < body.length && body[index] !== character) {
        if (body[index] === "\\") index += 1;
        index += 1;
      }
    } else if ("([{<".includes(character)) depth += 1;
    else if (")]}>".includes(character)) depth -= 1;
    else if (character === "," && depth === 0) {
      entries.push({ text: body.slice(start, index), offset: start });
      start = index + 1;
    }
    index += 1;
  }
  if (body.slice(start).trim()) entries.push({ text: body.slice(start), offset: start });
  return entries.filter((entry) => entry.text.trim());
}

// sectionBody finds `key: { ... }` in Options API text and returns the
// body plus its offset inside the script text.
function sectionBody(script: string, key: string): { body: string; offset: number } | null {
  const match = script.match(new RegExp(`\\b${key}\\s*:\\s*\\{`));
  if (!match || match.index === undefined) return null;
  const open = match.index + match[0].length - 1;
  return { body: balancedSlice(script, open), offset: open + 1 };
}

// optionBlocks builds blocks for computed/methods/data entries and reads
// props/emits names from an Options API script. Ranges are script-relative.
function optionBlocks(script: string): { blocks: CodeBlock[]; props: string[]; emits: string[] } {
  const blocks: CodeBlock[] = [];
  const make = (
    name: string, kind: BlockKind, start: number, end: number,
    inputs: string[], outputs: string[],
  ) => {
    const code = script.slice(start, end);
    blocks.push({
      id: `${name}@${lineAt(script, start)}`,
      name, kind,
      startLine: lineAt(script, start),
      endLine: lineAt(script, Math.max(start, end - 1)),
      startOffset: start, endOffset: end,
      code, inputs, outputs,
      exported: false, members: [], memberBlocks: [], source: "", calls: [],
    });
  };

  for (const key of ["computed", "methods"] as const) {
    const section = sectionBody(script, key);
    if (!section) continue;
    for (const entry of entryRanges(section.body)) {
      const match = entry.text.match(/^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*(?:\(([^)]*)\))?\s*(?::|\()/);
      if (!match) continue;
      const start = section.offset + entry.offset + (entry.text.length - entry.text.trimStart().length);
      const end = section.offset + entry.offset + entry.text.trimEnd().length;
      make(match[1], "function", start, end,
        parameterNames(match[2] ?? entry.text.match(/\(([^)]*)\)/)?.[1] ?? ""),
        key === "computed" ? ["value"] : returnOutputs(entry.text));
    }
  }

  // data() { return { count: 0 } } or data: () => ({ count: 0 }).
  const dataMatch = script.match(/\bdata\s*(?:\(\s*\)\s*\{|:\s*(?:async\s*)?\(\)\s*=>\s*\(?\s*\{)/);
  if (dataMatch && dataMatch.index !== undefined) {
    const open = script.indexOf("{", dataMatch.index);
    let body = balancedSlice(script, open);
    let bodyOffset = open + 1;
    const returned = body.match(/\breturn\s*\{/);
    if (returned && returned.index !== undefined) {
      const returnOpen = body.indexOf("{", returned.index);
      bodyOffset += returnOpen + 1;
      body = balancedSlice(body, returnOpen);
    }
    for (const entry of entryRanges(body)) {
      const match = entry.text.match(/^\s*([A-Za-z_$][\w$]*)\s*:/);
      if (!match) continue;
      const start = bodyOffset + entry.offset + (entry.text.length - entry.text.trimStart().length);
      make(match[1], "data", start, bodyOffset + entry.offset + entry.text.trimEnd().length, [], ["value"]);
    }
  }

  // setup() and lifecycle hooks are component logic too.
  for (const hook of ["setup", "created", "mounted", "updated", "unmounted", "beforeUnmount"]) {
    const match = script.match(new RegExp(`\\b${hook}\\s*\\(([^)]*)\\)\\s*\\{`));
    if (!match || match.index === undefined) continue;
    if (blocks.some((block) => block.name === hook)) continue;
    const open = script.indexOf("{", match.index);
    const end = open + 1 + balancedSlice(script, open).length + 1;
    make(hook, "function", match.index, end, parameterNames(match[1]), returnOutputs(script.slice(match.index, end)));
  }

  const propsSection = sectionBody(script, "props");
  const propsArray = script.match(/\bprops\s*:\s*\[/);
  const props = propsSection
    ? topLevelKeys(propsSection.body)
    : propsArray && propsArray.index !== undefined
      ? stringList(balancedSlice(script, script.indexOf("[", propsArray.index)))
      : [];
  const emitsSection = sectionBody(script, "emits");
  const emitsArray = script.match(/\bemits\s*:\s*\[/);
  const emits = emitsSection
    ? topLevelKeys(emitsSection.body)
    : emitsArray && emitsArray.index !== undefined
      ? stringList(balancedSlice(script, script.indexOf("[", emitsArray.index)))
      : [];
  return { blocks, props, emits };
}

// parseVueBlocks returns component + script blocks for one SFC. The
// component block's range is the first script section's content, so
// editing it edits the script and cannot touch template or style.
function parseVueBlocks(source: string, filePath: string): CodeBlock[] {
  const scripts = sfcSections(source, "script");
  const templates = sfcSections(source, "template");
  const blocks: CodeBlock[] = [];
  let props: string[] = [];
  let emits: string[] = [];
  let componentName = "";

  for (const section of scripts) {
    const parsed = parseBlocks(section.content).map((block) => shiftBlock(block, section, source));
    blocks.push(...parsed);
    const options = optionBlocks(section.content);
    for (const block of options.blocks) {
      if (!blocks.some((entry) => entry.name === block.name && entry.startOffset === block.startOffset + section.contentStart)) {
        blocks.push(shiftBlock(block, section, source));
      }
    }
    props = [...new Set([...props, ...options.props,
      ...parsed.filter((block) => block.outputs.includes("props")).flatMap((block) => block.inputs)])];
    emits = [...new Set([...emits, ...options.emits,
      ...parsed.filter((block) => block.kind === "data" && block.code.includes("defineEmits"))
        .flatMap((block) => block.members)])];
    componentName ||= section.content.match(/\bdefineOptions\s*\(\s*\{[^}]*\bname\s*:\s*["']([\w$-]+)["']/)?.[1]
      ?? section.content.match(/\bname\s*:\s*["']([A-Za-z][\w$-]*)["']/)?.[1] ?? "";
  }
  blocks.sort((left, right) => left.startOffset - right.startOffset);

  componentName ||= (filePath.split("/").pop() ?? "").replace(/\.vue$/i, "") || "Component";
  const home = scripts[0] ?? templates[0];
  if (!home) return blocks;
  const members = [...new Set([
    ...props, ...emits,
    ...blocks.filter((block) => block.kind !== "import").map((block) => block.name),
  ])];
  const component: CodeBlock = {
    id: `${componentName}@${lineAt(source, home.contentStart)}`,
    name: componentName,
    kind: "data",
    startLine: lineAt(source, home.contentStart),
    endLine: lineAt(source, Math.max(home.contentStart, home.contentEnd - 1)),
    startOffset: home.contentStart,
    endOffset: home.contentEnd,
    code: home.content,
    inputs: props,
    outputs: emits.length ? emits : ["render"],
    exported: true,
    members,
    memberBlocks: [],
    source: "",
    calls: blocks.filter((block) => block.kind === "function").map((block) => block.name),
  };
  return [component, ...blocks];
}
