// Pure parser: turns one JS/TS file's top-level declarations into code
// blocks for the graph. No execution, no dependencies — text in, blocks out.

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

const functionPattern = /^(export\s+)?(?:default\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/;
const classPattern = /^(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/;
const variablePattern = /^(export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/;

// parseBlocks returns the top-level blocks of one file, in file order.
export function parseBlocks(source: string): CodeBlock[] {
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
    if (functionMatch) {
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
    index = finishBlock(blocks, lines, index, endIndex, {
      kind,
      name,
      inputs,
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
  fields: { kind: BlockKind; name: string; inputs: string[]; exported: boolean; members: string[]; memberBlocks: MemberBlock[]; source: string },
): number {
  const startOffset = lines[startIndex].offset;
  const endOffset = lines[endIndex].offset + lines[endIndex].text.length;
  const code = lines.slice(startIndex, endIndex + 1).map((line) => line.text).join("\n");
  const outputs =
    fields.kind === "function" ? returnOutputs(code)
    : fields.kind === "data" ? ["value"]
    : fields.kind === "class" ? ["instance", ...fields.members]
    : fields.members;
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
