// Input mocks for isolated block/chain runs. Pure helpers: block code and
// file blocks in, mock values plus plain descriptions out. A mock is a
// guess from how the code uses a name (api.feed(...).posts, loading.value,
// notify(...)); the Debugger panel shows every mock and lets the user
// override it with JSON. Real captured inputs can replace a mock's value
// and are labelled "real" instead of "mock".

import type { CodeBlock } from "./blocks.ts";
import { htmlBodySummary, isHtmlBody } from "./displayValue.ts";

export type MockSource = "mock" | "real" | "override";

export interface MockSpec {
  name: string;
  kind: string; // "api", "ref", "function", "store", "router", "value", ...
  source: MockSource;
  description: string;
  // JSON-shaped preview of the value (or of what a mock function returns).
  preview: unknown;
}

export interface MockEnvironment {
  values: Record<string, unknown>;
  specs: MockSpec[];
}

const keywords = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue",
  "default", "delete", "do", "else", "export", "extends", "false", "finally",
  "for", "from", "function", "if", "import", "in", "instanceof", "let", "new",
  "null", "of", "return", "static", "super", "switch", "this", "throw", "true",
  "try", "typeof", "undefined", "var", "void", "while", "yield",
  // Type-only names (inject<(message: string) => void>): never values.
  "string", "number", "boolean", "unknown", "never", "any", "object",
  "symbol", "bigint", "readonly", "keyof", "infer",
]);

const globals = new Set([
  "Array", "Boolean", "Date", "Error", "JSON", "Map", "Math", "Number",
  "Object", "Promise", "RegExp", "Set", "String", "console", "decodeURIComponent",
  "encodeURIComponent", "fetch", "globalThis", "isNaN", "parseFloat", "parseInt",
  "setInterval", "setTimeout", "clearInterval", "clearTimeout", "window",
  "document", "localStorage", "sessionStorage", "location", "navigator",
  "alert", "confirm", "prompt", "URL", "URLSearchParams", "FormData", "Blob",
]);

// blankNoise blanks strings/comments (keeping template expressions) so
// identifier scans only see real code.
function blankNoise(code: string): string {
  const chars = [...code];
  let index = 0;
  while (index < code.length) {
    const pair = code.slice(index, index + 2);
    if (pair === "//") {
      while (index < code.length && code[index] !== "\n") { chars[index] = " "; index += 1; }
    } else if (pair === "/*") {
      while (index < code.length && code.slice(index, index + 2) !== "*/") {
        if (code[index] !== "\n") chars[index] = " ";
        index += 1;
      }
      index += 2;
    } else if (code[index] === '"' || code[index] === "'") {
      const quote = code[index];
      chars[index] = " ";
      index += 1;
      while (index < code.length && code[index] !== quote && code[index] !== "\n") {
        if (code[index] === "\\") { chars[index] = " "; index += 1; }
        if (index < code.length && code[index] !== "\n") chars[index] = " ";
        index += 1;
      }
      if (index < code.length) { chars[index] = " "; index += 1; }
    } else if (code[index] === "`") {
      chars[index] = " ";
      index += 1;
      while (index < code.length && code[index] !== "`") {
        if (code.slice(index, index + 2) === "${") { index += 2; break; }
        if (code[index] !== "\n") chars[index] = " ";
        index += 1;
      }
      // Template expressions stay visible; the next backtick re-enters here.
      while (index < code.length && code[index] !== "`" && code[index] !== "}") index += 1;
      if (code[index] === "}") index += 1;
    } else {
      index += 1;
    }
  }
  return chars.join("");
}

// declaredNames lists names a block declares itself: parameters, locals,
// destructured names, catch bindings. Those are not free identifiers.
function declaredNames(block: CodeBlock): Set<string> {
  const clean = blankNoise(block.code);
  const names = new Set<string>(block.inputs);
  for (const match of clean.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(match[1]);
  }
  for (const match of clean.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}/g)) {
    for (const part of match[1].split(",")) {
      const local = part.trim().split(":").pop()?.trim().split("=")[0].trim();
      if (local && /^[A-Za-z_$][\w$]*$/.test(local)) names.add(local);
    }
  }
  for (const match of clean.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g)) names.add(match[1]);
  for (const match of clean.matchAll(/\(([^()]*)\)\s*=>/g)) {
    for (const part of match[1].split(",")) {
      const name = part.trim().replace(/^\.\.\./, "").split(/[=:]/)[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
  for (const match of clean.matchAll(/(?:^|[=(:,]\s*)(?:async\s+)?([A-Za-z_$][\w$]*)\s*=>/g)) {
    names.add(match[1]);
  }
  return names;
}

// freeIdentifiers lists names a block reads but does not declare: imports,
// sibling data, Vue macros, and plain missing helpers.
export function freeIdentifiers(block: CodeBlock, knownNames: Set<string>): string[] {
  const clean = blankNoise(block.code);
  const declared = declaredNames(block);
  const names: string[] = [];
  for (const match of clean.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
    const name = match[1];
    if (keywords.has(name) || globals.has(name) || declared.has(name)) continue;
    if (name === block.name || names.includes(name)) continue;
    const before = clean.slice(0, match.index).trimEnd();
    const after = clean.slice(match.index + name.length).trimStart();
    if (before.endsWith(".") || before.endsWith("?.")) continue; // property
    if ((before.endsWith("{") || before.endsWith(",")) && after.startsWith(":")
      && !after.startsWith("::")) continue; // object key / type label
    if (/\b(?:const|let|var|function|class|interface|type|enum)$/.test(before)) continue;
    void knownNames;
    names.push(name);
  }
  return names;
}

// sampleItem is one plausible row for list-shaped data, by resource name.
function sampleItem(resource: string): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id: 1, title: `Mock ${resource}`, name: `Mock ${resource}`,
    body: "Mock body text.", text: "Mock text.", done: false,
    createdAt: "2026-01-01T00:00:00.000Z", username: "mock-user",
    author: { id: 1, username: "mock-user", name: "Mock User" },
    tags: ["mock"], likes: 0, likeCount: 0, commentCount: 0,
  };
  return base;
}

function sampleList(resource: string): Record<string, unknown>[] {
  return [sampleItem(resource)];
}

// primitiveFor guesses a plain value from a name: page/count -> 1,
// title/query -> "mock", loading/isOpen -> false, posts -> [row].
export function primitiveFor(name: string): unknown {
  const lower = name.toLowerCase();
  if (/(^|_)(id|count|total|page|limit|offset|index|size|amount|price|age|year)$/.test(lower)
    || /^(id|count|total|page|limit|offset|index|size|amount|price|age|year)$/.test(lower)) return 1;
  if (/^(is|has|can|should|show|open|loading|searching|saving|visible|enabled|active|done|checked)/.test(lower)) return false;
  if (/(posts|todos|users|items|tags|comments|results|entries|list|rows|artists|messages)$/.test(lower)) {
    return sampleList(lower.replace(/s$/, ""));
  }
  if (/(title|name|query|search|tag|text|body|label|message|email|username|slug|url|path|status|type|kind|mode|color|colour)$/.test(lower)) {
    return lower.includes("email") ? "mock@example.com" : `mock-${lower}`;
  }
  if (/(date|time|at)$/.test(lower)) return "2026-01-01T00:00:00.000Z";
  return `mock-${name}`;
}

// mockForParameter builds one parameter's mock from how the block uses
// it: type annotation first (message: string, todos: Todo[]), then usage
// structure (todos.filter(t => t.done) -> list of {done, ...} rows,
// todo.title -> object, title.trim() -> string, count * 2 -> number),
// then the name guess. Procedural, per node, never one static sample.
export function mockForParameter(block: CodeBlock, name: string, fileText = ""): unknown {
  const code = blankNoise(block.code);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const annotation = block.code.match(
    new RegExp(`\\b${escaped}\\s*\\??\\s*:\\s*([A-Za-z_$][\\w$]*(?:<[^>]*>)?(?:\\[\\])?)`),
  )?.[1];
  // seenTypes is the chain of interfaces being expanded, so a
  // self-referencing type (interface Node { next: Node }) ends in a
  // stub instead of recursing forever; the depth cap bounds long
  // chains of distinct types the same way.
  const maxTypeDepth = 5;
  const fromType = (
    type: string, seenTypes: Set<string> = new Set(), depth = 0,
  ): unknown => {
    if (type.endsWith("[]") || /^(?:Readonly)?Array</.test(type)) {
      const itemType = type.replace(/\[\]$/, "").replace(/^(?:Readonly)?Array<|>$/g, "");
      // A list of a type already being expanded is empty: no children
      // is the stub that terminates the recursion (children: Node[]).
      if (seenTypes.has(itemType) || depth >= maxTypeDepth) return [];
      return [fromType(itemType, seenTypes, depth + 1)];
    }
    if (type === "string") return `mock-${name}`;
    if (type === "number" || type === "bigint") return 1;
    if (type === "boolean") return false;
    if (type === "Date") return "2026-01-01T00:00:00.000Z";
    // A field of a type already being expanded is the end of the
    // chain: next: Node becomes null, like a linked list's tail.
    if (seenTypes.has(type)) return null;
    if (depth >= maxTypeDepth) return {};
    // Interface/type alias in the same file: fields with their types.
    const shape = fileText.match(
      new RegExp(`\\b(?:interface|type)\\s+${type}\\b[^{]*\\{([^}]*)\\}`),
    )?.[1];
    if (shape) {
      const object: Record<string, unknown> = {};
      seenTypes.add(type);
      for (const field of shape.matchAll(/([A-Za-z_$][\w$]*)\s*\??\s*:\s*([A-Za-z_$][\w$]*(?:<[^>]*>)?(?:\[\])?)/g)) {
        object[field[1]] = fromType(field[2], seenTypes, depth + 1);
      }
      seenTypes.delete(type);
      if (Object.keys(object).length) return object;
    }
    return undefined;
  };
  if (annotation) {
    const typed = fromType(annotation);
    if (typed !== undefined) return typed;
  }

  // List usage: filter/map/find/forEach/some/every, length, index,
  // spread, for..of. Item fields come from the callback parameter.
  const listUse = new RegExp(
    `\\b${escaped}\\s*\\.\\s*(?:filter|map|forEach|find|findIndex|some|every|reduce|slice|sort|length)\\b`
    + `|\\b${escaped}\\s*\\[|\\.\\.\\.\\s*${escaped}\\b|\\bof\\s+${escaped}\\b`,
  ).test(code);
  if (listUse) {
    const item: Record<string, unknown> = { ...sampleItem(name.replace(/s$/, "")) };
    for (const match of code.matchAll(
      new RegExp(`\\b${escaped}\\s*\\.\\s*(?:filter|map|forEach|find|some|every)\\s*\\(\\s*\\(?\\s*([A-Za-z_$][\\w$]*)`, "g"),
    )) {
      const param = match[1];
      for (const use of code.matchAll(new RegExp(`\\b${param}\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, "g"))) {
        if (!(use[1] in item)) item[use[1]] = primitiveFor(use[1]);
      }
    }
    for (const use of code.matchAll(new RegExp(`\\b${escaped}\\s*\\[[^\\]]*\\]\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, "g"))) {
      if (!(use[1] in item)) item[use[1]] = primitiveFor(use[1]);
    }
    return [item];
  }

  // Destructured or field-read object: const { title } = todo, todo.done.
  const fields = new Set<string>();
  for (const use of code.matchAll(new RegExp(`\\b${escaped}\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, "g"))) {
    if (!["length", "trim", "toLowerCase", "toUpperCase", "includes", "split", "replace", "startsWith", "endsWith"].includes(use[1])) {
      fields.add(use[1]);
    }
  }
  const destructured = code.match(new RegExp(`\\{([^}]*)\\}\\s*=\\s*${escaped}\\b`))?.[1];
  if (destructured) {
    for (const part of destructured.split(",")) {
      const field = part.trim().split(":")[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(field)) fields.add(field);
    }
  }
  if (fields.size) {
    const object: Record<string, unknown> = {};
    for (const field of fields) object[field] = primitiveFor(field);
    return object;
  }

  if (new RegExp(`\\b${escaped}\\s*\\.\\s*(?:trim|toLowerCase|toUpperCase|includes|split|replace|startsWith|endsWith)\\b`).test(code)
    || new RegExp(`\\$\\{\\s*${escaped}\\s*\\}`).test(block.code)) {
    return `mock-${name}`;
  }
  if (new RegExp(`\\b${escaped}\\s*(?:\\*|/|%|[-+]=?\\s*\\d)|\\bNumber\\s*\\(\\s*${escaped}\\b|\\b${escaped}\\s*(?:>|<|>=|<=)\\s*\\d`).test(code)) {
    return 1;
  }
  if (new RegExp(`\\btypeof\\s+${escaped}\\s*===?\\s*["']string["']`).test(code)) return `mock-${name}`;
  if (new RegExp(`\\btypeof\\s+${escaped}\\s*===?\\s*["']number["']`).test(code)) return 1;
  if (new RegExp(`\\btypeof\\s+${escaped}\\s*===?\\s*["']boolean["']`).test(code)) return false;
  // Callable parameter (guard(fn)): an async stub, labelled guessed.
  if (new RegExp(`\\b${escaped}\\s*\\(`).test(code)) {
    return async () => ({ ok: true });
  }
  return primitiveFor(name);
}

// mockInputForBlock is the editable starting mock for one node: one
// procedurally guessed value per parameter, from its type/structure.
export function mockInputForBlock(
  block: CodeBlock,
  fileText = "",
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const name of block.inputs) {
    if (!name) continue;
    values[name] = mockForParameter(block, name, fileText);
  }
  return values;
}

// adaptedRunInput merges captured real fields, matching Sample fields,
// then a per-parameter guessed mock for anything still missing
// (showError's message, render's todos), so one static sample cannot
// fail blocks it was never shaped for. Sample fields no block asks for
// are dropped, not forced in. Real fields win; guessed names come back
// so the UI can label them as mocks, not real data.
export function adaptedRunInput(
  blocks: CodeBlock[],
  sample: unknown,
  realFields: Record<string, unknown> = {},
  fileText = "",
): { input: Record<string, unknown>; guessedFields: string[]; realFields: string[] } {
  const wanted = new Set(blocks.flatMap((block) => [
    ...block.inputs,
    ...block.memberBlocks.flatMap((member) => member.inputs),
  ]));
  const input: Record<string, unknown> = {};
  if (sample && typeof sample === "object" && !Array.isArray(sample)) {
    for (const [name, value] of Object.entries(sample as Record<string, unknown>)) {
      if (wanted.has(name)) input[name] = value;
    }
  }
  const realNames: string[] = [];
  for (const [name, value] of Object.entries(realFields)) {
    if (value === undefined) continue;
    input[name] = value;
    realNames.push(name);
  }
  const guessedFields: string[] = [];
  for (const block of blocks) {
    for (const name of [...block.inputs, ...block.memberBlocks.flatMap((member) => member.inputs)]) {
      if (!name) continue;
      // A lone generic parameter receives the whole input; beside
      // other parameters (api(path, options)) it gets its own guess.
      if (["input", "data", "options", "props"].includes(name) && block.inputs.length <= 1) continue;
      if (name in input) continue;
      input[name] = mockForParameter(block, name, fileText);
      guessedFields.push(name);
    }
  }
  return { input, guessedFields, realFields: realNames };
}

// accessedFields finds response fields read after an awaited call:
// const feedResponse = await api.feed(...); feedResponse.posts/.total.
function accessedFields(code: string, callPattern: RegExp): string[] {
  const clean = blankNoise(code);
  const fields: string[] = [];
  for (const match of clean.matchAll(callPattern)) {
    const before = clean.slice(Math.max(0, (match.index ?? 0) - 120), match.index);
    const assigned = before.match(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s*)?$/)
      ?? before.match(/([A-Za-z_$][\w$]*)\s*=\s*(?:await\s*)?$/);
    if (assigned) {
      const variable = assigned[1];
      for (const use of clean.matchAll(new RegExp(`\\b${variable}\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, "g"))) {
        if (!fields.includes(use[1])) fields.push(use[1]);
      }
      for (const use of clean.matchAll(new RegExp(`\\b${variable}\\s*\\[\\s*["']([\\w$-]+)["']\\s*\\]`, "g"))) {
        if (!fields.includes(use[1])) fields.push(use[1]);
      }
    }
    // Destructured: const { posts, total } = await api.feed(...)
    const destructured = before.match(/\{\s*([^}]*)\}\s*=\s*(?:await\s*)?$/);
    if (destructured) {
      for (const part of destructured[1].split(",")) {
        const field = part.trim().split(":")[0].trim();
        if (/^[A-Za-z_$][\w$]*$/.test(field) && !fields.includes(field)) fields.push(field);
      }
    }
  }
  return fields;
}

// shapeForFields builds a response object with one guessed value per field.
function shapeForFields(fields: string[], methodName: string): Record<string, unknown> {
  const shape: Record<string, unknown> = {};
  for (const field of fields) shape[field] = primitiveFor(field);
  if (fields.length === 0) {
    const lower = methodName.toLowerCase();
    if (/(feed|list|get|fetch|search|load|index|all)/.test(lower)) {
      const resource = lower.replace(/^(feed|list|get|fetch|search|load)/, "").replace(/s$/, "") || "post";
      shape.posts = sampleList("post");
      shape.items = sampleList(resource || "item");
      shape.data = sampleList(resource || "item");
      shape.total = 1;
      shape.page = 1;
    } else if (/(create|add|new|post|save|update|edit)/.test(lower)) {
      Object.assign(shape, sampleItem("post"));
    } else if (/(login|register|auth|me|session)/.test(lower)) {
      shape.user = { id: 1, username: "mock-user", name: "Mock User", email: "mock@example.com" };
      shape.me = shape.user;
      shape.token = "mock-token";
    } else if (/(delete|remove|destroy)/.test(lower)) {
      shape.ok = true;
      shape.deleted = true;
    } else {
      shape.ok = true;
      shape.data = sampleItem("item");
    }
  }
  return shape;
}

// apiMock is a fetch-like client: any method is an async stub returning a
// shape guessed from the fields the code reads off its result. A real
// captured response, when given, is returned instead and labelled real.
function apiMock(
  name: string,
  usageCode: string,
  realResponse: unknown,
  override: unknown,
  realResponses?: Record<string, unknown>,
): { value: unknown; preview: unknown; description: string } {
  const methods = new Set<string>();
  for (const match of blankNoise(usageCode).matchAll(new RegExp(`\\b${name}\\s*\\.\\s*([A-Za-z_$][\\w$]*)\\s*\\(`, "g"))) {
    methods.add(match[1]);
  }
  if (methods.size === 0) methods.add("get");
  const preview: Record<string, unknown> = {};
  const shapes = new Map<string, unknown>();
  for (const method of methods) {
    const fields = accessedFields(usageCode, new RegExp(`\\b${name}\\s*\\.\\s*${method}\\s*\\(`, "g"));
    let shape: unknown = shapeForFields(fields, method);
    // Per-method captured responses win: api.feed() gets the real
    // /api/feed body, other methods keep their guessed shapes. The
    // single realResponse fallback only applies when no per-method
    // map was given at all.
    if (realResponses && method in realResponses) shape = realResponses[method];
    else if (!realResponses && realResponse !== undefined) shape = realResponse;
    if (override && typeof override === "object" && !Array.isArray(override)
      && method in (override as Record<string, unknown>)) {
      shape = (override as Record<string, unknown>)[method];
    } else if (override !== undefined && !(override && typeof override === "object" && !Array.isArray(override))) {
      shape = override;
    }
    shapes.set(method, shape);
    // An HTML page where JSON was expected (Vite error overlay captured
    // as a "real" response) is flagged, never previewed raw or returned
    // as if it were data: calling the method throws the summary.
    preview[method] = isHtmlBody(shape)
      ? { __codecelotHtmlError: htmlBodySummary(shape) }
      : shape;
  }
  const value = new Proxy({}, {
    get(_target, property) {
      if (typeof property !== "string") return undefined;
      if (property === "then") return undefined; // never look thenable
      return async (...args: unknown[]) => {
        const shape = shapes.get(property) ?? shapeForFields([], property);
        if (isHtmlBody(shape)) {
          throw new Error(
            `${name}.${property}() returned an HTML error page instead of JSON: ${htmlBodySummary(shape)}`,
          );
        }
        // Echo create/update arguments back into the shape, like an API.
        if (shape && typeof shape === "object" && !Array.isArray(shape)
          && args[0] && typeof args[0] === "object" && !Array.isArray(args[0])) {
          return { ...(shape as Record<string, unknown>), ...(args[0] as Record<string, unknown>) };
        }
        return shape;
      };
    },
  });
  const htmlMethods = [...methods].filter((method) => isHtmlBody(shapes.get(method)));
  return {
    value,
    preview,
    description: `async API stub; ${[...methods].map((method) => `${name}.${method}()`).join(", ")} return${methods.size === 1 ? "s" : ""} the shape below`
      + (htmlMethods.length
        ? `. Warning: ${htmlMethods.map((method) => `${name}.${method}()`).join(", ")} captured an HTML error page instead of JSON; calling it throws that summary. Fix the app error and recapture, or override the mock.`
        : ""),
  };
}

// storeMock covers useAuthStore()/auth style state: a callable returning a
// state object, also readable directly (auth.me, auth.isAuthenticated).
function storeMock(name: string, usageCode: string): { value: unknown; preview: unknown; description: string } {
  const fields = new Set<string>(["me", "user", "isAuthenticated", "loading", "error"]);
  for (const match of blankNoise(usageCode).matchAll(new RegExp(`\\b${name}(?:\\s*\\(\\s*\\))?\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, "g"))) {
    fields.add(match[1]);
  }
  const state: Record<string, unknown> = {};
  for (const field of fields) {
    if (field === "me" || field === "user" || field === "currentUser") {
      state[field] = { id: 1, username: "mock-user", name: "Mock User", email: "mock@example.com" };
    } else if (/^(login|logout|register|fetch|load|refresh|update|save)/.test(field)) {
      state[field] = async () => state;
    } else if (field === "isAuthenticated" || field === "loggedIn") {
      state[field] = true;
    } else if (field === "error") {
      state[field] = null;
    } else {
      state[field] = primitiveFor(field);
    }
  }
  const preview = Object.fromEntries(
    Object.entries(state).map(([key, entry]) => [key, typeof entry === "function" ? "[mock async function]" : entry]),
  );
  const callable = Object.assign(() => state, state);
  return { value: callable, preview, description: "store stub with a signed-in mock user" };
}

// routerMock covers vue-router style navigation.
function routerMock(): { value: unknown; preview: unknown; description: string } {
  const route = { path: "/", name: "mock", params: {}, query: {}, hash: "", fullPath: "/" };
  const value = {
    push: async () => undefined,
    replace: async () => undefined,
    back: () => undefined,
    forward: () => undefined,
    go: () => undefined,
    currentRoute: { value: route },
    route,
    params: {},
    query: {},
  };
  return {
    value,
    preview: { currentRoute: route, push: "[mock async function]" },
    description: "router stub; navigation is a no-op",
  };
}

// refInitial guesses the starting value inside ref(...)/reactive(...) from
// the literal in the declaration, else from the name.
export function refInitial(block: CodeBlock): unknown {
  const code = block.code;
  const literal = code.match(/\b(?:ref|reactive|shallowRef)\s*(?:<[^>]*>)?\s*\(\s*(\[\]|\{\}|true|false|null|-?\d+(?:\.\d+)?|"[^"]*"|'[^']*')/);
  if (literal) {
    try { return JSON.parse(literal[1].replace(/'/g, '"')) as unknown; } catch { /* fall through */ }
  }
  if (/\bref\s*(?:<[^>]*>)?\s*\(\s*\)/.test(code)) return null;
  if (/reactive\s*\(/.test(code)) return {};
  return primitiveFor(block.name);
}

// mockForName builds one mock by name and usage. Order matters: Vue APIs,
// api/client, router, store, notify-like functions, components, values.
export function mockForName(
  name: string,
  usageCode: string,
  options: { override?: unknown; realResponse?: unknown; realResponses?: Record<string, unknown>; props?: string[] } = {},
): { value: unknown; spec: MockSpec } {
  const lower = name.toLowerCase();
  const apiLike = /^(api|client|http|service|request)$/i.test(name) || /(api|client|service)$/i.test(name);
  const hasRealMethod = Boolean(options.realResponses
    && Object.keys(options.realResponses).some((method) =>
      new RegExp(`\\b${name}\\s*\\.\\s*${method}\\s*\\(`).test(blankNoise(usageCode))));
  const source: MockSource = options.override !== undefined
    ? "override"
    : apiLike && (hasRealMethod || (!options.realResponses && options.realResponse !== undefined))
      ? "real"
      : "mock";
  const finish = (kind: string, value: unknown, preview: unknown, description: string) => ({
    value: options.override !== undefined && kind === "value" ? options.override : value,
    spec: {
      name, kind, source,
      description,
      preview: options.override !== undefined && kind === "value" ? options.override : preview,
    },
  });

  if (name === "ref" || name === "shallowRef") {
    return finish("vue", (initial?: unknown) => ({ value: initial ?? null }),
      "{ value: <initial> }", "Vue ref stub: wraps the initial value in { value }");
  }
  if (name === "reactive" || name === "readonly") {
    return finish("vue", (initial?: unknown) => initial ?? {}, "<initial object>",
      "Vue reactive stub: returns the object as-is");
  }
  if (name === "computed") {
    return finish("vue", (getter: unknown) => ({
      get value() { return typeof getter === "function" ? (getter as () => unknown)() : getter; },
    }), "{ value: <computed> }", "Vue computed stub: value runs the getter");
  }
  if (["watch", "watchEffect", "onMounted", "onUnmounted", "onBeforeMount", "onBeforeUnmount", "onUpdated", "nextTick"].includes(name)) {
    return finish("vue", () => undefined, "[mock function]",
      `Vue ${name} stub: does nothing in an isolated run`);
  }
  if (name === "defineProps" || name === "withDefaults") {
    const props = Object.fromEntries((options.props ?? []).map((prop) => [prop, primitiveFor(prop)]));
    const value = name === "withDefaults"
      ? (declared: unknown, defaults: unknown) => ({ ...(defaults as object ?? {}), ...props, ...(declared as object ?? {}) })
      : () => props;
    return finish("props", value, props, "component props guessed from their names");
  }
  if (name === "defineEmits") {
    return finish("vue", () => () => undefined, "[mock emit function]",
      "Vue emit stub: events go nowhere in an isolated run");
  }
  if (name === "inject") {
    // Vue inject(key, default): the declared default is the value an
    // isolated run gets, so const notify = inject('notify', () => {})
    // stays callable. Without a default, notify-like keys get the
    // notification stub and other keys a name-guessed value.
    const value = (key?: unknown, fallback?: unknown) => {
      if (fallback !== undefined) return fallback;
      const keyName = typeof key === "string" ? key : "";
      if (/^(notify|toast|showToast|showMessage|snackbar|alertUser)$/i.test(keyName)) {
        return (message?: unknown, status?: unknown) =>
          ({ message: String(message ?? "mock"), status: String(status ?? "ok") });
      }
      return keyName ? primitiveFor(keyName) : undefined;
    };
    return finish("vue", value, "[mock inject: returns the declared default]",
      "Vue inject stub: returns the declared default value, else a guess from the key");
  }
  if (name === "provide") {
    return finish("vue", () => undefined, "[mock function]",
      "Vue provide stub: does nothing in an isolated run");
  }
  if (name === "defineOptions" || name === "defineExpose" || name === "defineModel") {
    return finish("vue", () => ({ value: null }), "{ value: null }", `Vue ${name} stub`);
  }
  if (/^(api|client|http|service|request)$/i.test(name) || /(api|client|service)$/i.test(name)) {
    const made = apiMock(name, usageCode, options.realResponse, options.override, options.realResponses);
    return finish("api", made.value, made.preview, made.description);
  }
  if (/^(router|route|useRouter|useRoute)$/.test(name)) {
    const made = routerMock();
    return finish("router", name.startsWith("use") ? () => made.value : made.value,
      made.preview, made.description);
  }
  if (/^use[A-Z]\w*(Store|State)$/.test(name) || /^(auth|store|session)$/i.test(name)) {
    const made = storeMock(name, usageCode);
    return finish("store", made.value, made.preview, made.description);
  }
  if (/^(notify|toast|showToast|showMessage|snackbar|alertUser)$/i.test(name)) {
    const value = (message?: unknown, status?: unknown) => ({ message: String(message ?? "mock"), status: String(status ?? "ok") });
    return finish("function", value, { message: "<message>", status: "ok" },
      "notification stub: records nothing, returns the message");
  }
  if (/^[A-Z]/.test(name)) {
    // Imported component or class-like name.
    const value = { name, __codecelotMockComponent: true };
    return finish("component", value, value, "component stub (not rendered in an isolated run)");
  }
  const called = new RegExp(`\\b${name}\\s*\\(`).test(blankNoise(usageCode));
  const dotted = new RegExp(`\\b${name}\\s*\\.`).test(blankNoise(usageCode));
  if (called && !dotted) {
    const fields = accessedFields(usageCode, new RegExp(`\\b${name}\\s*\\(`, "g"));
    const shape = shapeForFields(fields, name);
    return finish("function", async () => shape, shape,
      `async function stub returning the shape the code reads`);
  }
  if (dotted) {
    const made = storeMock(name, usageCode);
    return finish("object", made.value, made.preview, "object stub with guessed fields");
  }
  const value = options.override !== undefined ? options.override : primitiveFor(name);
  return finish("value", value, value, "plain value guessed from its name");
}

// collectMockNames lists every name the given blocks need from outside:
// import members plus free identifiers, minus names real blocks provide.
export function collectMockNames(
  blocks: CodeBlock[],
  fileBlocks: CodeBlock[],
): string[] {
  const provided = new Set(fileBlocks
    .filter((block) => block.kind !== "import")
    .map((block) => block.name));
  const names: string[] = [];
  const add = (name: string) => {
    if (name && !provided.has(name) && !names.includes(name)) names.push(name);
  };
  for (const block of fileBlocks) {
    if (block.kind === "import") block.members.forEach(add);
  }
  for (const block of blocks) {
    for (const name of freeIdentifiers(block, provided)) add(name);
  }
  // Sibling blocks the chain touches may need their own outside names.
  for (const block of fileBlocks) {
    if (block.kind === "import") continue;
    if (!blocks.some((entry) => entry.id === block.id)
      && !blocks.some((entry) => entry.calls.includes(block.name))) continue;
    for (const name of freeIdentifiers(block, provided)) add(name);
  }
  return names;
}

// buildMockEnvironment creates values + specs for every needed name.
// usageCode is the whole file text, so shape guessing sees every read.
export function buildMockEnvironment(
  names: string[],
  usageCode: string,
  options: {
    overrides?: Record<string, unknown>;
    realResponse?: unknown;
    realResponses?: Record<string, unknown>;
    props?: string[];
  } = {},
): MockEnvironment {
  const values: Record<string, unknown> = {};
  const specs: MockSpec[] = [];
  for (const name of names) {
    const made = mockForName(name, usageCode, {
      override: options.overrides?.[name],
      realResponse: options.realResponse,
      realResponses: options.realResponses,
      props: options.props,
    });
    values[name] = made.value;
    specs.push(made.spec);
  }
  return { values, specs };
}

// mocksUsedBy picks the specs one block actually touches, for the step log.
export function mocksUsedBy(block: CodeBlock, specs: MockSpec[]): MockSpec[] {
  const clean = blankNoise(block.code);
  return specs.filter((spec) => new RegExp(`\\b${spec.name}\\b`).test(clean));
}
