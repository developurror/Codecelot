// Client-side runner: executes project JS in the browser, like the Space.
// Module syntax is stripped and every block is collected into one registry,
// so blocks can call each other across files. No server, no dependencies.

import { parseBlocks, type CodeBlock } from "./blocks.ts";

export interface ProjectFile {
  path: string;
  text: string;
}

export interface RunResult {
  blockName: string;
  file: string;
  ok: boolean;
  input: unknown;
  output: unknown;
  error: string;
  stack: string;
  durationMs: number;
}

export interface TestCase {
  file: string;
  blockName: string;
  description: string;
  input?: unknown;
  expected?: unknown;
  expectedError?: string;
  run?: () => unknown;
}

export interface TestResult {
  test: TestCase;
  ok: boolean;
  error: string;
  stack: string;
  durationMs: number;
}

export type RuleKind = "static-contains" | "static-forbids" | "runtime-no-throw" | "generated-no-throw";

export interface Rule {
  text: string;
  kind: RuleKind;
  pattern: string;
}

export interface RuleResult {
  rule: Rule;
  scope: string; // block name, or "project"
  ok: boolean | null; // null = not checked yet
  label: string; // honest check-strength label, never "proven"
  detail: string;
}

export const ruleLabels: Record<RuleKind, string> = {
  "static-contains": "static check",
  "static-forbids": "static check",
  "runtime-no-throw": "runtime check",
  "generated-no-throw": "generated cases",
};

type Registry = Record<string, unknown>;
type ConsoleSink = (line: string) => void;

const isTestPath = (path: string) => path.includes(".test.");
const isScriptPath = (path: string) => /\.(js|mjs|cjs)$/.test(path);

// blankKeepLines replaces text with spaces, keeping newlines, so line
// numbers still match the original file after stripping.
function blankKeepLines(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

// stripModuleSyntax removes import/export so files can share one scope.
// Line count is preserved: stack lines map back to the original file.
export function stripModuleSyntax(source: string): string {
  let text = source;
  const imports = parseBlocks(source).filter((block) => block.kind === "import");
  for (const block of [...imports].reverse()) {
    text = text.slice(0, block.startOffset) + blankKeepLines(text.slice(block.startOffset, block.endOffset)) + text.slice(block.endOffset);
  }
  text = text.replace(/export\s*\{[^}]*\}\s*;?/g, (match) => blankKeepLines(match));
  text = text.replace(/export\s+default\s+[A-Za-z_$][\w$]*\s*;/g, (match) => blankKeepLines(match));
  text = text.replace(/^(\s*)export\s+(default\s+)?/gm, "$1");
  return text;
}

// scriptFiles picks the runnable project files, in load order.
function scriptFiles(files: ProjectFile[]): ProjectFile[] {
  return files.filter((file) => isScriptPath(file.path) && !isTestPath(file.path));
}

// duplicateBlocks lists block names declared more than once across files.
// The registry keeps the later one; callers warn instead of staying silent.
export function duplicateBlocks(files: ProjectFile[]): { name: string; files: string[]; winner: string }[] {
  const seen = new Map<string, string[]>();
  for (const file of scriptFiles(files)) {
    for (const name of blockNames(file.text)) {
      seen.set(name, [...(seen.get(name) ?? []), file.path]);
    }
  }
  return [...seen.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([name, paths]) => ({ name, files: paths, winner: paths[paths.length - 1] }));
}

// registryBody is the exact text loadRegistry evaluates: a header comment
// line per file, then the stripped file. locateInStack mirrors this layout.
function registryBody(files: ProjectFile[]): string {
  return scriptFiles(files).map((file) => `// ${file.path}\n${stripModuleSyntax(file.text)}`).join("\n");
}

// locateInStack maps the first generated-code frame of a stack trace back
// to a project file and 1-based line. V8 reports <anonymous>:line:col where
// line counts the Function wrapper and the "use strict" line, so body line
// = reported - 3. Returns null when nothing maps (other engines, no frame).
export function locateInStack(stack: string, files: ProjectFile[]): { file: string; line: number } | null {
  const match = stack.match(/<anonymous>:(\d+):\d+/);
  if (!match) return null;
  let bodyLine = Number(match[1]) - 3; // 1-based line inside registryBody
  if (bodyLine < 1) return null;
  for (const file of scriptFiles(files)) {
    const fileLines = file.text.split("\n").length;
    if (bodyLine === 1) return { file: file.path, line: 1 }; // header line
    if (bodyLine <= fileLines + 1) return { file: file.path, line: bodyLine - 1 };
    bodyLine -= fileLines + 1;
  }
  return null;
}

// blockNames lists runnable block names declared in one file.
function blockNames(source: string): string[] {
  return parseBlocks(source)
    .filter((block) => block.kind !== "import")
    .map((block) => block.name);
}

// makeConsole forwards captured console calls to the Console tab.
function makeConsole(sink: ConsoleSink) {
  const format = (values: unknown[]) =>
    values.map((value) => (typeof value === "string" ? value : safeJson(value))).join(" ");
  return {
    log: (...values: unknown[]) => sink(format(values)),
    info: (...values: unknown[]) => sink(format(values)),
    warn: (...values: unknown[]) => sink(`warn: ${format(values)}`),
    error: (...values: unknown[]) => sink(`error: ${format(values)}`),
  };
}

// safeJson stringifies a value for display, never throwing.
export function safeJson(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

// compiles reports whether stripped source parses on its own.
function compiles(source: string): boolean {
  try {
    new Function("console", `"use strict";\n${source}`);
    return true;
  } catch {
    return false;
  }
}

// locateSyntaxError finds file + line for a load-time syntax error.
// V8 gives no frame, so: compile each file alone to find the bad one,
// then blank one line at a time — the line whose removal lets the file
// parse (or changes the error) is the culprit. Capped for big files.
export function locateSyntaxError(files: ProjectFile[]): { file: string; line: number } | null {
  for (const file of scriptFiles(files)) {
    const stripped = stripModuleSyntax(file.text);
    if (compiles(stripped)) continue;
    const lines = stripped.split("\n");
    if (lines.length > 2000) return { file: file.path, line: 1 };
    for (let index = 0; index < lines.length; index += 1) {
      if (!lines[index].trim()) continue;
      const trial = [...lines];
      trial[index] = "";
      if (compiles(trial.join("\n"))) return { file: file.path, line: index + 1 };
    }
    // No single line fixes it (unclosed brace, duplicate name): point at
    // the first line that does not compile as a growing prefix is too
    // noisy, so report the file start honestly.
    return { file: file.path, line: 1 };
  }
  return null;
}

// locateDuplicateDeclaration finds the second declaration of a name the
// engine refused to redeclare across files.
export function locateDuplicateDeclaration(files: ProjectFile[], message: string): { file: string; line: number } | null {
  const name = message.match(/Identifier '([A-Za-z_$][\w$]*)'/)?.[1];
  if (!name) return null;
  let seen = false;
  for (const file of scriptFiles(files)) {
    const lines = file.text.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      if (new RegExp(`^(?:export\\s+)?(?:const|let|var|function|class)\\s+${name}\\b`).test(lines[index].trim())) {
        if (seen) return { file: file.path, line: index + 1 };
        seen = true;
      }
    }
  }
  return null;
}

// loadRegistry evaluates every non-test script file into one block registry.
// Later files win on duplicate names. Throws with the failing file named.
export function loadRegistry(files: ProjectFile[], sink: ConsoleSink): Registry {
  const scripts = scriptFiles(files);
  const names = [...new Set(scripts.flatMap((file) => blockNames(file.text)))];
  const returns = names.map((name) => `${JSON.stringify(name)}: typeof ${name} !== "undefined" ? ${name} : undefined`);
  try {
    const factory = new Function("console", `"use strict";\n${registryBody(files)}\nreturn { ${returns.join(", ")} };`);
    return factory(makeConsole(sink)) as Registry;
  } catch (error) {
    // Name the file and line for load-time failures (syntax, duplicate
    // const across files) instead of leaking generated-code positions.
    const parts = errorParts(error);
    const located = locateInStack(parts.stack, files) ?? locateSyntaxError(files) ?? locateDuplicateDeclaration(files, parts.message);
    if (located) throw new Error(`${located.file} line ${located.line}: ${parts.message}`);
    throw error;
  }
}

// errorParts splits a thrown value into message and stack text.
function errorParts(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) return { message: error.message, stack: error.stack ?? error.message };
  return { message: String(error), stack: String(error) };
}

// parameterNamesOf reads parameter names from a function or class
// constructor source. Destructured/rest parameters come back as "" so the
// caller hands over the whole input instead of guessing field names.
function parameterNamesOf(entry: Function, isClass: boolean): string[] {
  const source = Function.prototype.toString.call(entry);
  const match = isClass
    ? source.match(/constructor\s*\(([^)]*)\)/)
    : source.match(/^[^(]*\(([^)]*)\)/);
  if (!match) return [];
  return match[1]
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const name = part.replace(/^\.\.\./, "").split(/[=:]/)[0].trim();
      return /^[A-Za-z_$][\w$]*$/.test(name) ? name : "";
    });
}

// argumentsFor maps run input onto a block's parameters by name. A plain
// object is never stuffed whole into the first parameter when its fields
// do not match: that invented data the block never asked for (a Cat whose
// name was the whole todo input). Generic single parameters (input, data,
// options, props) still receive the whole object, as Todo blocks expect.
function argumentsFor(entry: Function, isClass: boolean, input: unknown, blockName: string): unknown[] {
  const parameters = parameterNamesOf(entry, isClass);
  if (parameters.length === 0) return [];
  if (Array.isArray(input) && parameters.length > 1) return input;
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const fields = input as Record<string, unknown>;
    if (parameters.some((name) => name === "")) return [input];
    const matching = parameters.filter((name) => name in fields);
    if (matching.length > 0) return parameters.map((name) => fields[name]);
    if (parameters.length === 1 && ["input", "data", "options", "props"].includes(parameters[0])) return [input];
    const received = Object.keys(fields).join(", ") || "no fields";
    throw new Error(
      `${blockName} needs run input field${parameters.length === 1 ? "" : "s"} ${parameters.join(", ")}, ` +
      `but the run input has ${received}. Edit Sample input by the graph actions.`,
    );
  }
  return [input];
}

// callBlock runs one registry entry: function, data value, or class.
export async function callBlock(
  registry: Registry,
  blockName: string,
  input: unknown,
  file = "",
): Promise<RunResult> {
  const started = performance.now();
  const base = { blockName, file, input, output: undefined as unknown, error: "", stack: "" };
  try {
    let entry = registry[blockName];
    let memberCall: (() => Promise<unknown>) | null = null;
    if (entry === undefined && blockName.includes(".")) {
      // Class member test: "Cat.meow" constructs Cat, then calls meow.
      // Construction uses named fields when the input provides them, else
      // no arguments, so a member test is not blocked by constructor data.
      const [className, memberName] = blockName.split(".", 2);
      const classEntry = registry[className];
      if (typeof classEntry === "function") {
        let instance: Record<string, unknown>;
        try {
          instance = new (classEntry as new (...values: unknown[]) => Record<string, unknown>)(
            ...argumentsFor(classEntry, true, input, className),
          );
        } catch {
          instance = new (classEntry as new () => Record<string, unknown>)();
        }
        const method = instance[memberName];
        if (typeof method === "function") {
          memberCall = async () =>
            (method as (...values: unknown[]) => unknown).apply(
              instance,
              argumentsFor(method as Function, false, input, blockName),
            );
        }
      }
    }
    if (entry === undefined && !memberCall) throw new Error(`Block ${blockName} was not found in the project.`);
    let output: unknown;
    if (memberCall) {
      output = await memberCall();
    } else if (typeof entry === "function") {
      const isClass = /^class[\s{]/.test(Function.prototype.toString.call(entry));
      const values = argumentsFor(entry, isClass, input, blockName);
      if (isClass) {
        const instance = new (entry as new (...values: unknown[]) => object)(...values);
        output = { ...instance };
      } else {
        output = await (entry as (...values: unknown[]) => unknown)(...values);
      }
    } else {
      output = entry;
    }
    return { ...base, ok: true, output, durationMs: performance.now() - started };
  } catch (error) {
    const parts = errorParts(error);
    return { ...base, ok: false, error: parts.message, stack: parts.stack, durationMs: performance.now() - started };
  }
}

// ExampleRunResult is one Run-panel example: a function call, a class
// construction, or a construction plus one method call.
export interface ExampleRunResult extends RunResult {
  label: string; // "greet", "Cat", or "Cat.meow"
  instance?: unknown; // class state after the run, when a class ran
}

// exampleFieldTexts prefills one JSON text field per parameter from the
// Sample input: named fields by name, a generic input/data/options/props
// parameter with the whole sample. Missing fields start empty.
export function exampleFieldTexts(parameters: string[], sampleInput: unknown): Record<string, string> {
  const texts: Record<string, string> = {};
  const sample = sampleInput && typeof sampleInput === "object" && !Array.isArray(sampleInput)
    ? (sampleInput as Record<string, unknown>)
    : null;
  for (const name of parameters) {
    if (parameters.length === 1 && ["input", "data", "options", "props"].includes(name)) {
      texts[name] = sampleInput === undefined ? "" : safeJson(sampleInput);
    } else if (sample && name in sample) {
      texts[name] = safeJson(sample[name]);
    } else {
      texts[name] = "";
    }
  }
  return texts;
}

// parseExampleFields reads the Run panel's JSON fields back into values.
// An empty field means undefined; bad JSON names the field, nothing runs.
export function parseExampleFields(
  texts: Record<string, string>,
): { values: Record<string, unknown>; error: string } {
  const values: Record<string, unknown> = {};
  for (const [name, text] of Object.entries(texts)) {
    if (!text.trim()) {
      values[name] = undefined;
      continue;
    }
    try {
      values[name] = JSON.parse(text) as unknown;
    } catch {
      return { values: {}, error: `Field ${name} is not valid JSON. Quote text like "lady", or use a number, true, [], or {}.` };
    }
  }
  return { values, error: "" };
}

// runExample runs the selected block the way its kind asks: a function
// with its parameter values, a class by constructing it (then calling
// the chosen method, when one is picked), data by showing its value.
// values holds function/constructor fields; methodValues the method's.
export async function runExample(
  registry: Registry,
  block: CodeBlock,
  choice: { methodName?: string; values: Record<string, unknown>; methodValues?: Record<string, unknown> },
  file = "",
): Promise<ExampleRunResult> {
  const started = performance.now();
  const methodName = block.kind === "class" && choice.methodName && choice.methodName !== "constructor"
    ? choice.methodName
    : "";
  const label = methodName ? `${block.name}.${methodName}` : block.name;
  const base = { blockName: block.name, file, input: choice.values, output: undefined as unknown, error: "", stack: "", label };
  try {
    const entry = registry[block.name];
    if (entry === undefined) throw new Error(`Block ${block.name} was not found in the project.`);
    if (block.kind === "data" || block.kind === "import") {
      return { ...base, ok: true, output: entry, durationMs: performance.now() - started };
    }
    if (typeof entry !== "function") throw new Error(`${block.name} is not runnable.`);
    if (block.kind === "class") {
      const instance = new (entry as new (...values: unknown[]) => Record<string, unknown>)(
        ...block.inputs.map((name) => choice.values[name]),
      );
      if (!methodName) {
        const state = { ...instance };
        return { ...base, ok: true, output: state, instance: state, durationMs: performance.now() - started };
      }
      const member = block.memberBlocks.find((candidate) => candidate.name === methodName);
      const methodValues = choice.methodValues ?? {};
      const method = instance[methodName] ?? (entry as unknown as Record<string, unknown>)[methodName];
      const output = typeof method === "function"
        ? await (method as (...values: unknown[]) => unknown).apply(
            instance,
            (member?.inputs ?? []).map((name) => methodValues[name]),
          )
        : method;
      return { ...base, ok: true, output, instance: { ...instance }, durationMs: performance.now() - started };
    }
    const output = await (entry as (...values: unknown[]) => unknown)(
      ...block.inputs.map((name) => choice.values[name]),
    );
    return { ...base, ok: true, output, durationMs: performance.now() - started };
  } catch (error) {
    const parts = errorParts(error);
    return { ...base, ok: false, error: parts.message, stack: parts.stack, durationMs: performance.now() - started };
  }
}

// adaptInput picks the value a block's single parameter asks for: a block
// like nextId(todos) receives the todos list, validateTitle(input) the object.
export function adaptInput(block: CodeBlock, input: unknown): unknown {
  if (block.inputs.length !== 1) return input;
  if (block.inputs[0] !== "input" && input && typeof input === "object" && !Array.isArray(input)) {
    const picked = (input as Record<string, unknown>)[block.inputs[0]];
    if (picked !== undefined) return picked;
  }
  return input;
}

// dependencyOrder sorts blocks so called blocks run before their callers.
export function dependencyOrder(blocks: CodeBlock[]): CodeBlock[] {
  const runnable = blocks.filter((block) => block.kind !== "import");
  const byName = new Map(runnable.map((block) => [block.name, block]));
  const ordered: CodeBlock[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (block: CodeBlock) => {
    if (state.get(block.id)) return;
    state.set(block.id, "visiting");
    for (const called of block.calls) {
      const target = byName.get(called);
      if (target && target.id !== block.id) visit(target);
    }
    state.set(block.id, "done");
    ordered.push(block);
  };
  runnable.forEach(visit);
  return ordered;
}

// StepRun is one graph run taken a block at a time, in dependency order.
export interface StepRun {
  order: CodeBlock[];
  results: RunResult[];
  next: () => Promise<RunResult | null>; // null when finished
}

// createStepRun prepares a step-through run: registry loaded once, each
// next() call runs one block with merged dependency outputs, like runGraph.
export function createStepRun(
  files: ProjectFile[],
  filePath: string,
  blocks: CodeBlock[],
  runInput: unknown,
  sink: ConsoleSink,
): StepRun {
  const registry = loadRegistry(files, sink);
  const order = dependencyOrder(blocks);
  const outputs = new Map<string, unknown>();
  const results: RunResult[] = [];
  let index = 0;
  return {
    order,
    results,
    async next() {
      if (index >= order.length) return null;
      const block = order[index];
      index += 1;
      const merged: Record<string, unknown> =
        runInput && typeof runInput === "object" && !Array.isArray(runInput)
          ? { ...(runInput as Record<string, unknown>) }
          : {};
      for (const called of block.calls) {
        const dependencyOutput = outputs.get(called);
        if (dependencyOutput && typeof dependencyOutput === "object") {
          Object.assign(merged, dependencyOutput as Record<string, unknown>);
        }
      }
      const input = runInput && typeof runInput === "object" ? merged : runInput;
      const result = await callBlock(registry, block.name, adaptInput(block, input), filePath);
      results.push(result);
      if (result.ok) outputs.set(block.name, result.output);
      sink(
        result.ok
          ? `${block.name}(${safeJson(input)}) -> ${safeJson(result.output)} (${result.durationMs.toFixed(1)} ms)`
          : `${block.name} failed: ${result.error}`,
      );
      return result;
    },
  };
}

// runGraph executes one file's blocks in dependency order. Each block gets
// the run input merged with outputs of blocks it calls.
export async function runGraph(
  files: ProjectFile[],
  filePath: string,
  blocks: CodeBlock[],
  runInput: unknown,
  sink: ConsoleSink,
): Promise<RunResult[]> {
  const stepRun = createStepRun(files, filePath, blocks, runInput, sink);
  while ((await stepRun.next()) !== null) {
    // Drain the step session.
  }
  return stepRun.results;
}

// deepEqual compares JSON-shaped values.
export function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || !left || !right) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (typeof left === "object") {
    const leftKeys = Object.keys(left as object);
    const rightKeys = Object.keys(right as object);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every((key) =>
      deepEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    );
  }
  return false;
}

// assert helpers handed to function-style tests.
function assertEqual(actual: unknown, expected: unknown) {
  if (!deepEqual(actual, expected)) {
    throw new Error(`Expected ${safeJson(expected)}, got ${safeJson(actual)}`);
  }
}
function assertTrue(value: unknown) {
  if (!value) throw new Error(`Expected a true value, got ${safeJson(value)}`);
}
async function assertThrows(run: () => unknown) {
  try {
    await run();
  } catch {
    return;
  }
  throw new Error("Expected the code to throw, but it did not.");
}

// collectTests registers tests from every test file without running them.
// Supports test("block", "description", { input, expected }) and
// test("description", () => { ... }) with assert helpers in scope.
export function collectTests(files: ProjectFile[], sink: ConsoleSink): TestCase[] {
  const registry = loadRegistry(files, sink);
  const collected: TestCase[] = [];
  for (const file of files.filter((entry) => isTestPath(entry.path) && isScriptPath(entry.path))) {
    const register = (first: unknown, second: unknown, third?: unknown) => {
      if (typeof first === "string" && typeof second === "string" && third && typeof third === "object") {
        const spec = third as { input?: unknown; expected?: unknown; expectedError?: string };
        collected.push({
          file: file.path,
          blockName: first,
          description: second,
          input: spec.input,
          expected: spec.expected,
          expectedError: spec.expectedError,
        });
      } else if (typeof first === "string" && typeof second === "function") {
        collected.push({
          file: file.path,
          blockName: "",
          description: first,
          run: second as () => unknown,
        });
      }
    };
    const names = Object.keys(registry);
    const factory = new Function(
      "test",
      "it",
      "assertEqual",
      "assertTrue",
      "assertThrows",
      "console",
      ...names,
      `"use strict";\n${stripModuleSyntax(file.text)}`,
    );
    factory(
      register,
      register,
      assertEqual,
      assertTrue,
      assertThrows,
      makeConsole(sink),
      ...names.map((name) => registry[name]),
    );
  }
  return collected;
}

// runTests executes collected tests, spec-style against their block.
export async function runTests(
  files: ProjectFile[],
  tests: TestCase[],
  sink: ConsoleSink,
): Promise<TestResult[]> {
  const registry = loadRegistry(files, sink);
  const results: TestResult[] = [];
  for (const test of tests) {
    const started = performance.now();
    try {
      if (test.run) {
        await test.run();
      } else {
        const result = await callBlock(registry, test.blockName, test.input, test.file);
        if (test.expectedError) {
          if (result.ok) throw new Error(`Expected an error containing "${test.expectedError}", but it passed.`);
          if (!result.error.includes(test.expectedError)) {
            throw new Error(`Expected error containing "${test.expectedError}", got "${result.error}".`);
          }
        } else if (!result.ok) {
          throw new Error(result.error);
        } else if (!deepEqual(result.output, test.expected)) {
          throw new Error(`Expected ${safeJson(test.expected)}, got ${safeJson(result.output)}`);
        }
      }
      results.push({ test, ok: true, error: "", stack: "", durationMs: performance.now() - started });
      sink(`✓ ${test.blockName ? `${test.blockName}: ` : ""}${test.description}`);
    } catch (error) {
      const parts = errorParts(error);
      results.push({ test, ok: false, error: parts.message, stack: parts.stack, durationMs: performance.now() - started });
      sink(`✕ ${test.blockName ? `${test.blockName}: ` : ""}${test.description} — ${parts.message}`);
    }
  }
  return results;
}

// generatedInputs builds a few plausible inputs for generated-case rules.
function generatedInputs(): unknown[] {
  return [
    {},
    { title: "Generated", todos: [], id: 1, value: 1, name: "Generated" },
    { title: "", todos: [{ id: 1, title: "Generated", done: false }], id: 1, value: 0, name: "" },
  ];
}

// checkOneRule checks one rule against one block.
async function checkOneRule(
  rule: Rule,
  block: CodeBlock,
  registry: Registry,
  runInput: unknown,
): Promise<{ ok: boolean; detail: string }> {
  if (rule.kind === "static-contains") {
    const ok = block.code.includes(rule.pattern);
    return { ok, detail: ok ? `code contains "${rule.pattern}"` : `code does not contain "${rule.pattern}"` };
  }
  if (rule.kind === "static-forbids") {
    const ok = !block.code.includes(rule.pattern);
    return { ok, detail: ok ? `code avoids "${rule.pattern}"` : `code contains forbidden "${rule.pattern}"` };
  }
  if (block.kind === "import") return { ok: true, detail: "import box, nothing to run" };
  if (rule.kind === "runtime-no-throw") {
    const result = await callBlock(registry, block.name, adaptInput(block, runInput ?? {}));
    if (!result.ok) return { ok: false, detail: `threw: ${result.error}` };
    if (rule.pattern && !(result.output && typeof result.output === "object" && rule.pattern in result.output)) {
      return { ok: false, detail: `output has no "${rule.pattern}"` };
    }
    return { ok: true, detail: "ran without throwing" };
  }
  for (const input of generatedInputs()) {
    const result = await callBlock(registry, block.name, adaptInput(block, input));
    if (!result.ok) return { ok: false, detail: `threw on ${safeJson(input)}: ${result.error}` };
    if (rule.pattern && !(result.output && typeof result.output === "object" && rule.pattern in result.output)) {
      return { ok: false, detail: `output for ${safeJson(input)} has no "${rule.pattern}"` };
    }
  }
  return { ok: true, detail: `held on ${generatedInputs().length} generated inputs` };
}

// checkRules checks block rules per block and project rules against every
// block, aggregated into one Held/Broken result each.
export async function checkRules(
  files: ProjectFile[],
  blocksByFile: { file: string; blocks: CodeBlock[] }[],
  blockRules: Record<string, Rule[]>,
  projectRules: Rule[],
  runInput: unknown,
  sink: ConsoleSink,
): Promise<RuleResult[]> {
  const registry = loadRegistry(files, sink);
  const results: RuleResult[] = [];
  for (const { file, blocks } of blocksByFile) {
    for (const block of blocks) {
      for (const rule of blockRules[`${file}::${block.name}`] ?? []) {
        const checked = await checkOneRule(rule, block, registry, runInput);
        results.push({ rule, scope: block.name, ok: checked.ok, label: ruleLabels[rule.kind], detail: checked.detail });
      }
    }
  }
  const everyBlock = blocksByFile.flatMap((entry) => entry.blocks).filter((block) => block.kind !== "import");
  for (const rule of projectRules) {
    const breakers: string[] = [];
    for (const block of everyBlock) {
      const checked = await checkOneRule(rule, block, registry, runInput);
      if (!checked.ok) breakers.push(block.name);
    }
    results.push({
      rule,
      scope: "project",
      ok: breakers.length === 0,
      label: ruleLabels[rule.kind],
      detail: breakers.length === 0 ? `held on ${everyBlock.length} blocks` : `broken by ${breakers.join(", ")}`,
    });
  }
  for (const result of results) {
    sink(`Rule [${result.scope}] ${result.ok ? "Held" : "Broken"} (${result.label}): ${result.rule.text} — ${result.detail}`);
  }
  return results;
}

// parseTestList lists tests by reading test files, without running any
// project code. Running happens only in runTests.
export function parseTestList(files: ProjectFile[]): TestCase[] {
  const listed: TestCase[] = [];
  for (const file of files.filter((entry) => isTestPath(entry.path) && isScriptPath(entry.path))) {
    for (const match of file.text.matchAll(/\b(?:test|it)\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1\s*,\s*(["'`])((?:\\.|(?!\3).)*)\3\s*,/g)) {
      listed.push({ file: file.path, blockName: match[2], description: match[4] });
    }
    for (const match of file.text.matchAll(/\b(?:test|it)\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1\s*,\s*(?:async\s*)?(?:\(|function)/g)) {
      listed.push({ file: file.path, blockName: "", description: match[2] });
    }
  }
  return listed;
}
