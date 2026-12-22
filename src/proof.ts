// Contract rules: a small, safe expression language shared by the
// generated-case checker, bounded checker, and SMT-LIB export. It is
// deliberately not JavaScript eval: no calls except the named helpers below,
// no assignment, and no property access except plain data fields.

export interface ContractRule {
  text: string;
  pre?: string;
  post?: string;
  invariant?: string;
  domain?: string; // JSON object, see parseDomain
  model?: string; // result expression for SMT proof and drift guard
  language?: string; // optional language scope: javascript, typescript, vue, python, go, or rust
  resultFields?: Record<string, string>; // internal code-proof object fields, not a stored rule field
  seed?: number;
  cases?: number;
  template?: string; // template id when the checker needs special handling
  savedCounterexamples?: Record<string, unknown>[];
}

export type DomainSpec = Record<string, unknown>;

// RuleDefinition is the stored rule shape validation reads. It stays
// structural so runner, proposals, and the Rules tab share one check
// without importing each other.
export interface RuleDefinition extends Omit<ContractRule, "domain"> {
  kind?: string;
  pattern?: string;
  enabled?: boolean;
  domain?: string | DomainSpec;
}

export interface RuleValidationIssue {
  severity: "error" | "warning";
  field: string;
  message: string;
  suggestion: string;
}

export interface RuleValidationOptions {
  scope?: "project" | "block";
  blockName?: string;
  blockInputs?: string[];
  fileLanguage?: string | null; // language of the block's file, when known
}

export interface DriftEvidence {
  status: "held" | "broken" | "not checked";
  casesRun: number;
  discarded: number;
  replayedSavedCounterexamples: number;
  savedCounterexamples?: Record<string, unknown>[];
  clearedSavedCounterexamples?: number;
  detail: string;
  counterexample?: Record<string, unknown>;
  modelResult?: unknown;
  actualResult?: unknown;
}

export interface ProofEvidence {
  level:
    | "generated cases"
    | "generated cases + model drift guard"
    | "bounded exhaustive"
    | "bounded exhaustive + model drift guard"
    | "proof checked (model)"
    | "proof checked (model) + generated drift guard"
    | "proof checked (code subset)"
    | "model drift (generated cases)"
    | "not checked yet";
  casesRun: number;
  discarded: number;
  seed?: number;
  domainSize?: number;
  counterexample?: unknown;
  originalCounterexample?: unknown;
  savedCounterexample?: Record<string, unknown>;
  savedCounterexamples?: Record<string, unknown>[];
  clearedSavedCounterexamples?: number;
  replayedSavedCounterexamples?: number;
  drift?: DriftEvidence;
  codeProof?: {
    status: "translated" | "proved" | "counterexample" | "unknown" | "unsupported";
    detail: string;
    model?: string;
    helpers?: string[];
    subset?: string;
  };
  validationIssues?: RuleValidationIssue[];
  warning?: string;
  obligation?: string;
  checker?: string;
}

type Token = { kind: "number" | "string" | "name" | "op" | "end"; value: string };
type Node =
  | { type: "literal"; value: unknown }
  | { type: "name"; name: string }
  | { type: "field"; object: Node; field: string }
  | { type: "call"; name: string; args: Node[] }
  | { type: "unary"; op: string; value: Node }
  | { type: "binary"; op: string; left: Node; right: Node }
  | { type: "conditional"; condition: Node; then: Node; otherwise: Node };

const operators = ["&&", "||", "==", "!=", "<=", ">=", "<", ">", "+", "-", "*", "/", "%", "!", "(", ")", ",", ".", "?", ":"];

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) { index += 1; continue; }
    if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(source[index + 1] ?? ""))) {
      const match = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(index));
      if (!match) throw new Error(`bad number at ${index + 1}`);
      tokens.push({ kind: "number", value: match[0] });
      index += match[0].length;
      continue;
    }
    if (char === '"' || char === "'") {
      let value = "";
      index += 1;
      while (index < source.length && source[index] !== char) {
        if (source[index] === "\\") index += 1;
        if (index < source.length) value += source[index++];
      }
      if (index >= source.length) throw new Error("unterminated string in contract expression");
      index += 1;
      tokens.push({ kind: "string", value });
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const match = /^[A-Za-z_$][\w$]*/.exec(source.slice(index))!;
      tokens.push({ kind: "name", value: match[0] });
      index += match[0].length;
      continue;
    }
    const op = operators.find((candidate) => source.startsWith(candidate, index));
    if (!op) throw new Error(`unexpected character "${char}" in contract expression`);
    tokens.push({ kind: "op", value: op });
    index += op.length;
  }
  tokens.push({ kind: "end", value: "" });
  return tokens;
}

// parseContractExpression parses one contract expression. Throws a
// plain error naming the problem; callers label the rule unchecked.
export function parseContractExpression(source: string): Node {
  const tokens = tokenize(source);
  let at = 0;
  const peek = () => tokens[at];
  const take = (value?: string) => {
    const token = tokens[at++];
    if (value !== undefined && token.value !== value) {
      throw new Error(`expected "${value}" in contract expression, got "${token.value || "end"}"`);
    }
    return token;
  };
  const parseConditional = (): Node => {
    const condition = parseOr();
    if (peek().value !== "?") return condition;
    take("?");
    const then = parseConditional();
    take(":");
    return { type: "conditional", condition, then, otherwise: parseConditional() };
  };
  const parseOr = (): Node => {
    let left = parseAnd();
    while (peek().value === "||") { take(); left = { type: "binary", op: "||", left, right: parseAnd() }; }
    return left;
  };
  const parseAnd = (): Node => {
    let left = parseCompare();
    while (peek().value === "&&") { take(); left = { type: "binary", op: "&&", left, right: parseCompare() }; }
    return left;
  };
  const parseCompare = (): Node => {
    let left = parseAdd();
    while (["==", "!=", "<=", ">=", "<", ">"].includes(peek().value)) {
      const op = take().value;
      left = { type: "binary", op, left, right: parseAdd() };
    }
    return left;
  };
  const parseAdd = (): Node => {
    let left = parseMul();
    while (peek().value === "+" || peek().value === "-") {
      const op = take().value;
      left = { type: "binary", op, left, right: parseMul() };
    }
    return left;
  };
  const parseMul = (): Node => {
    let left = parseUnary();
    while (["*", "/", "%"].includes(peek().value)) {
      const op = take().value;
      left = { type: "binary", op, left, right: parseUnary() };
    }
    return left;
  };
  const parseUnary = (): Node => {
    if (peek().value === "!" || peek().value === "-") {
      const op = take().value;
      return { type: "unary", op, value: parseUnary() };
    }
    return parsePostfix();
  };
  const parsePostfix = (): Node => {
    let node = parseAtom();
    while (peek().value === ".") {
      take(".");
      const field = take();
      if (field.kind !== "name") throw new Error("expected a field name after . in contract expression");
      node = { type: "field", object: node, field: field.value };
    }
    return node;
  };
  const parseAtom = (): Node => {
    const token = take();
    if (token.kind === "number") return { type: "literal", value: Number(token.value) };
    if (token.kind === "string") return { type: "literal", value: token.value };
    if (token.value === "(") {
      const node = parseConditional();
      take(")");
      return node;
    }
    if (token.kind === "name") {
      if (token.value === "true") return { type: "literal", value: true };
      if (token.value === "false") return { type: "literal", value: false };
      if (token.value === "null") return { type: "literal", value: null };
      if (peek().value === "(") {
        if (!["length", "abs", "min", "max", "sum", "sorted", "unique", "contains", "startsWith", "endsWith"].includes(token.value)) {
          throw new Error(`contract expressions only allow length(), abs(), min(), max(), sum(), sorted(), unique(), contains(), startsWith(), endsWith(), not ${token.value}()`);
        }
        take("(");
        const args: Node[] = [];
        if (peek().value !== ")") {
          args.push(parseConditional());
          while (peek().value === ",") { take(","); args.push(parseConditional()); }
        }
        take(")");
        return { type: "call", name: token.value, args };
      }
      return { type: "name", name: token.value };
    }
    throw new Error(`unexpected "${token.value || "end"}" in contract expression`);
  };
  const node = parseConditional();
  if (peek().kind !== "end") throw new Error(`trailing "${peek().value}" in contract expression`);
  return node;
}

function truthy(value: unknown): boolean {
  return value === true;
}

// evaluateContract evaluates a parsed expression over plain data.
// Missing fields are undefined, so comparisons fail closed (false),
// except != which reports the difference honestly.
export function evaluateContract(node: Node, context: Record<string, unknown>): unknown {
  switch (node.type) {
    case "conditional":
      return truthy(evaluateContract(node.condition, context))
        ? evaluateContract(node.then, context)
        : evaluateContract(node.otherwise, context);
    case "literal": return node.value;
    case "name": return context[node.name];
    case "field": {
      const object = evaluateContract(node.object, context);
      if (node.field === "length" && (Array.isArray(object) || typeof object === "string")) return object.length;
      return object && typeof object === "object" ? (object as Record<string, unknown>)[node.field] : undefined;
    }
    case "call": {
      const args = node.args.map((arg) => evaluateContract(arg, context));
      if (node.name === "length") return Array.isArray(args[0]) || typeof args[0] === "string" ? args[0].length : undefined;
      if (node.name === "sum") {
        return Array.isArray(args[0]) && args[0].every((value) => typeof value === "number")
          ? (args[0] as number[]).reduce((total, value) => total + value, 0)
          : undefined;
      }
      if (node.name === "sorted") {
        if (!Array.isArray(args[0])) return undefined;
        return args[0].every((value, index, values) => index === 0
          || (typeof value === typeof values[index - 1]
            && (typeof value === "number" || typeof value === "string")
            && (values[index - 1] as number | string) <= (value as number | string)));
      }
      if (node.name === "unique") {
        if (!Array.isArray(args[0])) return undefined;
        const seen = new Set(args[0].map((value) => JSON.stringify(value)));
        return seen.size === args[0].length;
      }
      if (node.name === "contains") {
        if (Array.isArray(args[0])) return args[0].some((value) => contractValuesEqual(value, args[1]));
        return typeof args[0] === "string" && typeof args[1] === "string" ? args[0].includes(args[1]) : undefined;
      }
      if (node.name === "startsWith") {
        return typeof args[0] === "string" && typeof args[1] === "string" ? args[0].startsWith(args[1]) : undefined;
      }
      if (node.name === "endsWith") {
        return typeof args[0] === "string" && typeof args[1] === "string" ? args[0].endsWith(args[1]) : undefined;
      }
      if (args.some((arg) => typeof arg !== "number")) return undefined;
      if (node.name === "abs") return Math.abs(args[0] as number);
      if (node.name === "min") return Math.min(...(args as number[]));
      return Math.max(...(args as number[]));
    }
    case "unary": {
      const value = evaluateContract(node.value, context);
      return node.op === "!" ? !truthy(value) : typeof value === "number" ? -value : undefined;
    }
    case "binary": {
      if (node.op === "&&") return truthy(evaluateContract(node.left, context)) && truthy(evaluateContract(node.right, context));
      if (node.op === "||") return truthy(evaluateContract(node.left, context)) || truthy(evaluateContract(node.right, context));
      const left = evaluateContract(node.left, context);
      const right = evaluateContract(node.right, context);
      switch (node.op) {
        case "==": return contractValuesEqual(left, right);
        case "!=": return !contractValuesEqual(left, right);
        case "<": case "<=": case ">": case ">=":
          if (typeof left === "number" && typeof right === "number") {
            return node.op === "<" ? left < right : node.op === "<=" ? left <= right : node.op === ">" ? left > right : left >= right;
          }
          if (typeof left === "string" && typeof right === "string") {
            return node.op === "<" ? left < right : node.op === "<=" ? left <= right : node.op === ">" ? left > right : left >= right;
          }
          return false;
        default:
          if (node.op === "+" && typeof left === "string" && typeof right === "string") return left + right;
          if (typeof left !== "number" || typeof right !== "number") return undefined;
          if (node.op === "+") return left + right;
          if (node.op === "-") return left - right;
          if (node.op === "*") return left * right;
          if (node.op === "/") return right === 0 ? undefined : left / right;
          return right === 0 ? undefined : left % right;
      }
    }
  }
}

// contractHolds is the boolean reading of one expression; empty
// means "no clause", which holds.
export function contractHolds(source: string | undefined, context: Record<string, unknown>): boolean {
  if (!source?.trim()) return true;
  return truthy(evaluateContract(parseContractExpression(source), context));
}

// contractValuesEqual compares plain contract data deeply. Object key
// order does not matter; undefined only equals undefined.
export function contractValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((value, index) => contractValuesEqual(value, right[index]));
  }
  if (left && right && typeof left === "object" && typeof right === "object") {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const keys = Object.keys(leftRecord).sort();
    return contractValuesEqual(keys, Object.keys(rightRecord).sort())
      && keys.every((key) => contractValuesEqual(leftRecord[key], rightRecord[key]));
  }
  return false;
}

function modelExpression(source: string): Node {
  const node = parseContractExpression(source);
  if (node.type === "binary" && node.op === "==") {
    const isResult = (part: Node) => part.type === "name" && (part.name === "result" || part.name === "output");
    if (isResult(node.left)) return node.right;
    if (isResult(node.right)) return node.left;
    throw new Error("result model must state the result, for example result == min(100, max(0, score))");
  }
  const mentionsResult = (part: Node): boolean => {
    if (part.type === "name") return part.name === "result" || part.name === "output";
    if (part.type === "field") return mentionsResult(part.object);
    if (part.type === "call") return part.args.some(mentionsResult);
    if (part.type === "unary") return mentionsResult(part.value);
    if (part.type === "binary") return mentionsResult(part.left) || mentionsResult(part.right);
    if (part.type === "conditional") {
      return mentionsResult(part.condition) || mentionsResult(part.then) || mentionsResult(part.otherwise);
    }
    return false;
  };
  if (mentionsResult(node)) {
    throw new Error("result model must state the result, for example result == min(100, max(0, score))");
  }
  return node;
}

// validateModel checks the model shape without needing an input, so a
// typo is reported as not checked instead of as drift.
export function validateModel(rule: ContractRule): void {
  if (rule.model?.trim()) modelExpression(rule.model);
}

// modelResult evaluates the stated result model for one input. The
// drift guard compares this value with the block's actual result.
export function modelResult(rule: ContractRule, input: Record<string, unknown>): unknown {
  if (!rule.model?.trim()) throw new Error("no result model to compare with the block");
  return evaluateContract(modelExpression(rule.model), {
    ...input,
    old: structuredClone(input),
  });
}

// parseDomain reads the domain JSON. Each input maps to a range
// ({"min":0,"max":100}), explicit values ({"values":[...]} or a plain
// list), or a typed spec: string (alphabet + length bounds), array
// (item spec + length bounds), object (field specs), sequence
// (operation values/spec + length bounds), boolean, integer, number,
// or enum. Typed specs let generated and bounded checks cover text,
// lists, records, and operation sequences without listing every value.
export function parseDomain(source: string | DomainSpec | undefined): DomainSpec {
  if (source && typeof source === "object") {
    for (const [name, spec] of Object.entries(source)) validateDomainSpec(spec, name);
    return source;
  }
  if (!source?.trim()) return {};
  const parsed = JSON.parse(source) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error('domain must be a JSON object like {"score":{"min":0,"max":100}}');
  }
  const domain = parsed as DomainSpec;
  for (const [name, spec] of Object.entries(domain)) validateDomainSpec(spec, name);
  return domain;
}

type SpecRecord = Record<string, unknown>;

function specRecord(spec: unknown): SpecRecord | null {
  return spec && typeof spec === "object" && !Array.isArray(spec) ? spec as SpecRecord : null;
}

// canonicalDomainType maps language type names (uint8, int, float64,
// str, Vec, dict) onto the checker's value shapes. Applicability to a
// specific language is validated separately; this only says what kind
// of value generated cases and SMT export deal with.
export function canonicalDomainType(raw: unknown): string {
  const type = typeof raw === "string" ? raw.trim() : "";
  if (["integer", "int", "uint", "int8", "int16", "int32", "int64", "int128",
    "uint8", "uint16", "uint32", "uint64", "uint128", "i8", "i16", "i32", "i64", "i128",
    "u8", "u16", "u32", "u64", "u128", "usize", "isize", "byte", "rune"].includes(type)) return "integer";
  if (["number", "float", "float32", "float64", "f32", "f64", "double"].includes(type)) return "number";
  if (["string", "str", "String", "char"].includes(type)) return "string";
  if (["boolean", "bool"].includes(type)) return "boolean";
  if (["array", "list", "Vec", "slice"].includes(type)) return "array";
  if (["object", "dict", "map"].includes(type)) return "object";
  return type;
}

const fixedIntegerBounds: Record<string, { min: number; max: number }> = {
  int8: { min: -128, max: 127 }, i8: { min: -128, max: 127 },
  uint8: { min: 0, max: 255 }, u8: { min: 0, max: 255 }, byte: { min: 0, max: 255 },
  int16: { min: -32768, max: 32767 }, i16: { min: -32768, max: 32767 },
  uint16: { min: 0, max: 65535 }, u16: { min: 0, max: 65535 },
  int32: { min: -2147483648, max: 2147483647 }, i32: { min: -2147483648, max: 2147483647 },
  uint32: { min: 0, max: 4294967295 }, u32: { min: 0, max: 4294967295 },
  rune: { min: 0, max: 1114111 },
};

function lengthBounds(record: SpecRecord, name: string): { min: number; max: number } {
  const char = record.type === "char";
  const min = record.minLength === undefined ? (char ? 1 : 0) : record.minLength;
  const max = record.maxLength === undefined ? (char ? 1 : 4) : record.maxLength;
  if (!Number.isInteger(min) || !Number.isInteger(max) || (min as number) < 0 || (max as number) < (min as number) || (max as number) > 32) {
    throw new Error(`domain ${name}: minLength/maxLength must be whole numbers with 0 <= minLength <= maxLength <= 32`);
  }
  return { min: min as number, max: max as number };
}

function rangeSpec(record: SpecRecord, name: string): { min: number; max: number; step: number } {
  const fixed = typeof record.type === "string" ? fixedIntegerBounds[record.type] : undefined;
  const min = typeof record.min === "number" ? record.min : fixed?.min;
  const max = typeof record.max === "number" ? record.max : fixed?.max;
  if (typeof min !== "number" || typeof max !== "number" || !Number.isFinite(min) || !Number.isFinite(max)) {
    throw new Error(`domain ${name}: a range needs numeric min and max`);
  }
  if (fixed && (min < fixed.min || max > fixed.max)) {
    throw new Error(`domain ${name}: ${String(record.type)} only holds ${fixed.min}..${fixed.max}, so the domain range ${min}..${max} cannot apply`);
  }
  const step = record.step === undefined ? 1 : record.step;
  if (typeof step !== "number" || !Number.isFinite(step) || step <= 0) {
    throw new Error(`domain ${name}: step must be a positive number`);
  }
  if (max < min) throw new Error(`domain ${name}: max must not be below min`);
  return { min, max, step };
}

// validateDomainSpec rejects a malformed typed spec with a plain
// reason. Callers label the rule not checked; nothing is guessed.
export function validateDomainSpec(spec: unknown, name = "input"): void {
  if (Array.isArray(spec)) {
    if (spec.length === 0) throw new Error(`domain ${name}: a value list must not be empty`);
    return;
  }
  const record = specRecord(spec);
  if (!record) return; // a plain scalar is a one-value domain
  if (Array.isArray(record.values)) {
    if (record.values.length === 0) throw new Error(`domain ${name}: values must not be empty`);
    return;
  }
  const type = canonicalDomainType(record.type);
  if (!type) {
    if ("min" in record || "max" in record) rangeSpec(record, name);
    return;
  }
  switch (type) {
    case "boolean":
      return;
    case "integer":
    case "number":
      rangeSpec(record, name);
      return;
    case "enum":
      if (!Array.isArray(record.values) || record.values.length === 0) {
        throw new Error(`domain ${name}: an enum domain needs a non-empty values list`);
      }
      return;
    case "string": {
      lengthBounds(record, name);
      if (record.alphabet !== undefined && (typeof record.alphabet !== "string" || record.alphabet.length === 0)) {
        throw new Error(`domain ${name}: alphabet must be a non-empty string`);
      }
      return;
    }
    case "array":
      lengthBounds(record, name);
      if (!("items" in record)) throw new Error(`domain ${name}: an array domain needs an items spec`);
      validateDomainSpec(record.items, `${name}[]`);
      return;
    case "sequence":
      lengthBounds(record, name);
      if (!("operations" in record)) throw new Error(`domain ${name}: a sequence domain needs operations`);
      validateDomainSpec(record.operations, `${name} operation`);
      return;
    case "object": {
      const fields = specRecord(record.fields);
      if (!fields || Object.keys(fields).length === 0) {
        throw new Error(`domain ${name}: an object domain needs a fields object`);
      }
      for (const [field, fieldSpec] of Object.entries(fields)) {
        validateDomainSpec(fieldSpec, `${name}.${field}`);
      }
      return;
    }
    default:
      throw new Error(`domain ${name}: unknown domain type "${String(record.type)}" (use string, array, object, sequence, boolean, integer, number, enum, or a language type such as uint8, int, float64, str, or Vec)`);
  }
}

// --- rule definition validation -------------------------------------
// A rule can be saved while it is still being written, but checking a
// poorly defined rule produces misleading held/broken results. Errors
// therefore block checking (not checked, with fixes named); warnings
// are shown and checking continues. The common failure is leftover
// template text: clauses naming score/balance while the domain is {}
// or names page, so the checker would invent or substitute inputs.

const ruleKindNames = [
  "static-contains", "static-forbids", "runtime-no-throw", "generated-no-throw",
  "contract-generated", "contract-bounded", "contract-proof",
];
const contractKindNames = ["contract-generated", "contract-bounded", "contract-proof"];
const reservedRuleNames = ["result", "output", "result2", "old", "true", "false", "null"];

type RuleValueType = "number" | "string" | "boolean" | "array" | "object" | "sequence" | "unknown";

function validationIssue(
  issues: RuleValidationIssue[],
  severity: RuleValidationIssue["severity"],
  field: string,
  message: string,
  suggestion: string,
): void {
  if (!issues.some((issue) => issue.severity === severity && issue.field === field
    && issue.message === message)) {
    issues.push({ severity, field, message, suggestion });
  }
}

// expressionPaths lists every dotted name path an expression reads,
// like score, account.balance, old.page, and result.
function expressionPaths(node: Node, paths: string[] = []): string[] {
  const path = nodePath(node);
  if (path) {
    if (!paths.includes(path)) paths.push(path);
    return paths;
  }
  if (node.type === "field") expressionPaths(node.object, paths);
  if (node.type === "call") node.args.forEach((arg) => expressionPaths(arg, paths));
  if (node.type === "unary") expressionPaths(node.value, paths);
  if (node.type === "binary") {
    expressionPaths(node.left, paths);
    expressionPaths(node.right, paths);
  }
  if (node.type === "conditional") {
    expressionPaths(node.condition, paths);
    expressionPaths(node.then, paths);
    expressionPaths(node.otherwise, paths);
  }
  return paths;
}

function expressionCalls(node: Node, calls: { name: string; args: Node[] }[] = []): { name: string; args: Node[] }[] {
  if (node.type === "call") {
    calls.push(node);
    node.args.forEach((arg) => expressionCalls(arg, calls));
  }
  if (node.type === "field") expressionCalls(node.object, calls);
  if (node.type === "unary") expressionCalls(node.value, calls);
  if (node.type === "binary") {
    expressionCalls(node.left, calls);
    expressionCalls(node.right, calls);
  }
  if (node.type === "conditional") {
    expressionCalls(node.condition, calls);
    expressionCalls(node.then, calls);
    expressionCalls(node.otherwise, calls);
  }
  return calls;
}

// domainValueType reads the plain value type one domain spec makes.
function domainValueType(spec: unknown): RuleValueType {
  if (Array.isArray(spec)) return homogeneousType(spec);
  const record = specRecord(spec);
  if (!record) return scalarType(spec);
  if (Array.isArray(record.values)) return homogeneousType(record.values);
  const type = canonicalDomainType(record.type);
  if (type === "integer" || type === "number" || "min" in record || "max" in record) return "number";
  if (type === "string" || type === "boolean" || type === "array" || type === "object" || type === "sequence") {
    return type;
  }
  return "unknown";
}

function scalarType(value: unknown): RuleValueType {
  if (typeof value === "number") return "number";
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "boolean";
  if (Array.isArray(value)) return "array";
  if (value && typeof value === "object") return "object";
  return "unknown";
}

function homogeneousType(values: unknown[]): RuleValueType {
  const types = [...new Set(values.map(scalarType))];
  return types.length === 1 ? types[0] : "unknown";
}

// domainPathType follows object fields in a domain spec. Unknown means
// validation cannot prove a type mistake, so it stays silent.
function domainPathType(domain: DomainSpec, path: string): RuleValueType {
  const parts = path.split(".");
  let spec: unknown = domain[parts[0]];
  if (spec === undefined) return "unknown";
  for (const field of parts.slice(1)) {
    if (field === "length") return "number";
    const record = specRecord(spec);
    const fields = record && canonicalDomainType(record.type) === "object" ? specRecord(record.fields) : null;
    if (!fields || !(field in fields)) return "unknown";
    spec = fields[field];
  }
  return domainValueType(spec);
}

function expressionType(node: Node, domain: DomainSpec): RuleValueType {
  if (node.type === "literal") return scalarType(node.value);
  const path = nodePath(node);
  if (path) {
    const normalized = normalizedPath(path);
    if (normalized === "result" || normalized.startsWith("result.")) return "unknown";
    return domainPathType(domain, normalized);
  }
  if (node.type === "name") return domainValueType(domain[node.name]);
  if (node.type === "field") return "unknown";
  if (node.type === "call") {
    if (node.name === "length" || node.name === "sum") return "number";
    if (["sorted", "unique", "contains", "startsWith", "endsWith"].includes(node.name)) return "boolean";
    return expressionType(node.args[0], domain);
  }
  if (node.type === "conditional") {
    const thenType = expressionType(node.then, domain);
    return thenType === expressionType(node.otherwise, domain) ? thenType : "unknown";
  }
  if (node.type === "unary") return node.op === "!" ? "boolean" : expressionType(node.value, domain);
  if (["&&", "||", "==", "!=", "<", "<=", ">", ">="].includes(node.op)) return "boolean";
  const left = expressionType(node.left, domain);
  const right = expressionType(node.right, domain);
  return left === "number" && right === "number" ? "number" : "unknown";
}

function flattenAnd(node: Node): Node[] {
  return node.type === "binary" && node.op === "&&"
    ? [...flattenAnd(node.left), ...flattenAnd(node.right)] : [node];
}

// simpleBounds reads direct name >= number / name <= number clauses.
// It only powers plain warnings; the checker still decides the rule.
function simpleBounds(node: Node | undefined, name: string): { low?: number; high?: number } {
  const bounds: { low?: number; high?: number } = {};
  if (!node) return bounds;
  for (const part of flattenAnd(node)) {
    if (part.type !== "binary") continue;
    const leftPath = nodePath(part.left);
    const rightPath = nodePath(part.right);
    const leftNumber = part.left.type === "literal" && typeof part.left.value === "number"
      ? part.left.value : undefined;
    const rightNumber = part.right.type === "literal" && typeof part.right.value === "number"
      ? part.right.value : undefined;
    const apply = (op: string, value: number) => {
      if (op === ">=") bounds.low = Math.max(bounds.low ?? -Infinity, value);
      if (op === ">") bounds.low = Math.max(bounds.low ?? -Infinity, value + Number.EPSILON);
      if (op === "<=") bounds.high = Math.min(bounds.high ?? Infinity, value);
      if (op === "<") bounds.high = Math.min(bounds.high ?? Infinity, value - Number.EPSILON);
      if (op === "==") { bounds.low = value; bounds.high = value; }
    };
    if (leftPath && normalizedPath(leftPath) === name && rightNumber !== undefined) apply(part.op, rightNumber);
    if (rightPath && normalizedPath(rightPath) === name && leftNumber !== undefined) {
      apply({ "<": ">", "<=": ">=", ">": "<", ">=": "<=", "==": "==" }[part.op] ?? part.op, leftNumber);
    }
  }
  return bounds;
}

function domainNumericBounds(spec: unknown): { low: number; high: number } | null {
  const values = Array.isArray(spec) ? spec
    : Array.isArray(specRecord(spec)?.values) ? specRecord(spec)!.values as unknown[] : null;
  if (values?.length && values.every((value) => typeof value === "number")) {
    return { low: Math.min(...values as number[]), high: Math.max(...values as number[]) };
  }
  const record = specRecord(spec);
  if (record && typeof record.min === "number" && typeof record.max === "number") {
    return { low: record.min, high: record.max };
  }
  return null;
}

// modelNumericBounds reads a literal or clamp model, the two shapes
// whose possible result range is plain to state.
function modelNumericBounds(node: Node, domain: DomainSpec): { low?: number; high?: number } {
  if (node.type === "literal" && typeof node.value === "number") {
    return { low: node.value, high: node.value };
  }
  const path = nodePath(node);
  if (path && domain[path]) return domainNumericBounds(domain[path]) ?? {};
  if (node.type !== "call" || (node.name !== "min" && node.name !== "max") || node.args.length !== 2) return {};
  const [first, second] = node.args;
  const literal = first.type === "literal" && typeof first.value === "number" ? first.value
    : second.type === "literal" && typeof second.value === "number" ? second.value : undefined;
  const other = literal === (first.type === "literal" ? first.value : undefined) ? second : first;
  const inner = modelNumericBounds(other, domain);
  if (literal === undefined) return {};
  return node.name === "min"
    ? { low: inner.low, high: Math.min(inner.high ?? Infinity, literal) }
    : { low: Math.max(inner.low ?? -Infinity, literal), high: inner.high };
}

function likelyRuleInput(text: string): string {
  const lower = ` ${text.toLowerCase()} `;
  return ["page", "score", "balance", "operations", "items", "name", "state"]
    .find((name) => lower.includes(` ${name} `) || lower.includes(` ${name}.`)) ?? "";
}

function unknownNameSuggestion(
  name: string,
  field: string,
  domainKeys: string[],
  blockInputs: string[],
  likelyInput: string,
): string {
  const known = [...new Set([...domainKeys, ...blockInputs])];
  if (likelyInput && likelyInput !== name && !known.includes(likelyInput)) {
    return `Rename ${name} to ${likelyInput} and add "${likelyInput}" to the domain, or remove the ${field} clause if it is leftover template text.`;
  }
  if (known.length) {
    return `Add "${name}" to the domain if it is a real input, rename it to ${known.join(" or ")}, or remove the ${field} clause if it is leftover template text.`;
  }
  return `Add "${name}" to the domain with its real range or values, or remove the ${field} clause if it is leftover template text.`;
}

// --- language applicability ------------------------------------------
// A rule can state a promise a language cannot even express: strict
// uint in JavaScript (numbers only), console.log in Python, nil in
// Rust. Checking those anyway manufactures false held/broken results,
// so applicability is validated before checking. A rule may name its
// language scope; without one, the block file's language is used when
// known, and project rules only aggregate matching files.

export const ruleLanguages = [
  "javascript", "typescript", "vue", "python", "go", "rust",
] as const;
export type RuleLanguage = typeof ruleLanguages[number];

const ruleLanguageAliases: Record<string, RuleLanguage> = {
  js: "javascript", javascript: "javascript", mjs: "javascript", cjs: "javascript",
  ts: "typescript", typescript: "typescript", tsx: "typescript", jsx: "javascript",
  vue: "vue", py: "python", python: "python", go: "go", golang: "go",
  rs: "rust", rust: "rust",
};

// normalizeRuleLanguage maps aliases (js, ts, py, golang, rs) to the
// stored language name. Null means the scope names no known language.
export function normalizeRuleLanguage(value: string | null | undefined): RuleLanguage | null {
  if (!value?.trim()) return null;
  return ruleLanguageAliases[value.trim().toLowerCase()] ?? null;
}

// ruleLanguageForPath reads a file's language from its extension.
export function ruleLanguageForPath(path: string): RuleLanguage | null {
  const extension = path.replace(/\\/g, "/").split(".").pop()?.toLowerCase() ?? "";
  return normalizeRuleLanguage(extension);
}

export function ruleLanguageLabel(language: string | null | undefined): string {
  const normalized = normalizeRuleLanguage(language);
  return normalized === "javascript" ? "JavaScript"
    : normalized === "typescript" ? "TypeScript"
      : normalized === "vue" ? "Vue"
        : normalized === "python" ? "Python"
          : normalized === "go" ? "Go"
            : normalized === "rust" ? "Rust" : language ?? "";
}

// ruleAppliesToLanguage decides whether a language-scoped rule may
// check a file. Unscoped rules apply everywhere; Vue files hold
// TypeScript/JavaScript script, so those scopes apply there too.
export function ruleAppliesToLanguage(
  rule: { language?: string },
  fileLanguage: string | null | undefined,
): boolean {
  const scoped = normalizeRuleLanguage(rule.language);
  if (!scoped) return true;
  const actual = normalizeRuleLanguage(fileLanguage);
  if (!actual) return false;
  if (scoped === actual) return true;
  return actual === "vue" && (scoped === "javascript" || scoped === "typescript");
}

// Concrete type names each language actually has. Generic domain
// words (integer, number, string, boolean, array, object) are checker
// concepts and apply everywhere; only concrete foreign types flag.
const languageTypeNames: Record<RuleLanguage, string[]> = {
  javascript: ["number", "string", "boolean", "bigint", "symbol", "object", "undefined"],
  typescript: ["number", "string", "boolean", "bigint", "symbol", "object", "undefined",
    "unknown", "any", "never", "void"],
  vue: ["number", "string", "boolean", "bigint", "symbol", "object", "undefined",
    "unknown", "any", "never", "void"],
  python: ["int", "float", "str", "bool", "list", "dict", "set", "tuple", "bytes"],
  go: ["int", "int8", "int16", "int32", "int64", "uint", "uint8", "uint16", "uint32",
    "uint64", "uintptr", "float32", "float64", "string", "bool", "byte", "rune",
    "slice", "map", "error"],
  rust: ["i8", "i16", "i32", "i64", "i128", "u8", "u16", "u32", "u64", "u128",
    "f32", "f64", "bool", "char", "String", "str", "Vec", "usize", "isize",
    "Option", "Result"],
};
const concreteTypeNames = [...new Set(Object.values(languageTypeNames).flat())]
  .filter((name) => !["number", "string", "boolean", "object"].includes(name));
const typeAlternative: Record<string, string> = {
  uint: "an integer domain with min 0 (JavaScript/TypeScript numbers, Python int)",
  int: "an integer domain (Go/Rust/Python int; JavaScript/TypeScript number)",
  float: "a number domain (Go float64, Rust f64, Python float)",
  double: "a number domain (Go float64, Rust f64)",
  char: "a one-character string domain",
  str: "a string domain",
  String: "a string domain",
  bool: "a boolean domain",
  list: "an array domain",
  Vec: "an array domain",
  slice: "an array domain",
  dict: "an object domain",
  map: "an object domain",
};

// languageIssues flags type names, APIs, and absence words the scoped
// language does not have, plus semantics that differ enough to mislead
// (integer division, string length units, float equality).
function languageIssues(
  rule: RuleDefinition,
  language: RuleLanguage,
  domain: DomainSpec,
): RuleValidationIssue[] {
  const issues: RuleValidationIssue[] = [];
  const label = ruleLanguageLabel(language);
  const supported = new Set(languageTypeNames[language]);
  const flagType = (field: string, typeName: string) => {
    // Generic checker shapes (integer, array, object, sequence, enum)
    // apply in every language; only concrete foreign types flag.
    if (!concreteTypeNames.includes(typeName) || supported.has(typeName)) return;
    validationIssue(issues, "error", field,
      `${field} requires type ${typeName}, which ${label} does not have, so this rule cannot apply there.`,
      `Use ${typeAlternative[typeName] ?? "a type this language has"}, or scope the rule to a language that has ${typeName}.`);
  };
  const domainTypes = (spec: unknown): string[] => {
    const record = specRecord(spec);
    if (!record) return [];
    const own = typeof record.type === "string" ? [record.type] : [];
    const nested = [record.items, record.operations,
      ...Object.values(specRecord(record.fields) ?? {})];
    return [...own, ...nested.flatMap(domainTypes)];
  };
  for (const spec of Object.values(domain)) {
    for (const typeName of domainTypes(spec)) flagType("domain", typeName);
  }
  // Plain text only flags an explicit type demand ("must be uint",
  // "return type uint"); mentioning a foreign type to forbid it is a
  // legitimate static rule and stays allowed.
  const demand = /\b(?:must be|is a|is an|return type|type is|typed as|enforce|strict)\s+`?([A-Za-z][\w]*)/gi;
  for (const match of (rule.text ?? "").matchAll(demand)) {
    if (concreteTypeNames.includes(match[1])) flagType("text", match[1]);
  }
  const clauseText = [rule.pre, rule.post, rule.invariant, rule.model]
    .filter(Boolean).join(" ");
  for (const typeName of concreteTypeNames) {
    if (new RegExp(`\\b${typeName}\\s*\\(`).test(clauseText)
      || new RegExp(`:\\s*${typeName}\\b`).test(clauseText)) {
      flagType("post", typeName);
    }
  }
  if (rule.kind === "static-contains" && rule.pattern) {
    for (const typeName of concreteTypeNames) {
      if (new RegExp(`\\b${typeName}\\b`).test(rule.pattern)) flagType("pattern", typeName);
    }
  }
  const apiRules: { pattern: RegExp; languages: RuleLanguage[]; name: string }[] = [
    { pattern: /\bconsole\.log\b/, languages: ["javascript", "typescript", "vue"], name: "console.log" },
    { pattern: /\bfmt\.Print/, languages: ["go"], name: "fmt.Print" },
    { pattern: /\bprintln!/, languages: ["rust"], name: "println!" },
    { pattern: /(?:^|[^\w.])print\s*\(/, languages: ["python", "go"], name: "print()" },
  ];
  const apiText = rule.kind === "static-contains" ? rule.pattern ?? "" : clauseText;
  for (const api of apiRules) {
    if (api.pattern.test(apiText) && !api.languages.includes(language)) {
      validationIssue(issues, "error", rule.kind === "static-contains" ? "pattern" : "post",
        `This rule looks for ${api.name}, which ${label} code does not use, so it would pass or fail for the wrong reason.`,
        `Use ${label}'s own output call, or scope the rule to ${api.languages.map(ruleLanguageLabel).join("/")}.`);
    }
  }
  const absence: { word: string; languages: RuleLanguage[]; use: string }[] = [
    { word: "undefined", languages: ["javascript", "typescript", "vue"], use: "None (Python), nil (Go), or Option/None (Rust)" },
    { word: "None", languages: ["python", "rust"], use: "undefined/null (JavaScript/TypeScript/Vue) or nil (Go)" },
    { word: "nil", languages: ["go"], use: "undefined/null (JavaScript/TypeScript/Vue), None (Python/Rust)" },
    { word: "null", languages: ["javascript", "typescript", "vue"], use: "None (Python/Rust) or nil (Go)" },
  ];
  for (const entry of absence) {
    const demandedInText = new RegExp(
      `\\b(?:is never|is not|never returns|returns|must not be)\\s+${entry.word}\\b`,
    ).test(rule.text ?? "");
    if ((demandedInText || new RegExp(`\\b${entry.word}\\b`).test(clauseText))
      && !entry.languages.includes(language)) {
      validationIssue(issues, "error", "post",
        `This rule uses ${entry.word}, which ${label} does not have.`,
        `Use ${entry.use}, or drop the absence check.`);
    }
  }
  if (["go", "rust"].includes(language) && /[/%]/.test(clauseText)
    && Object.values(domain).some((spec) => canonicalDomainType(specRecord(spec)?.type) === "integer")) {
    validationIssue(issues, "warning", "post",
      `${label} integer division truncates and % keeps the dividend's sign; the checker evaluates / and % mathematically.`,
      "State the truncated result explicitly, or check this rule with generated cases against the real block.");
  }
  if (["go", "rust"].includes(language) && /\blength\s*\(/.test(clauseText)) {
    validationIssue(issues, "warning", "post",
      `length() counts checker characters; ${label} string length is bytes (len) or chars, which differ outside ASCII.`,
      "Bound the domain alphabet to ASCII, or state the byte/char promise the code really makes.");
  }
  const floatDomain = Object.values(domain).some((spec) => {
    const record = specRecord(spec);
    return record && canonicalDomainType(record.type) === "number"
      && ["float", "float32", "float64", "f32", "f64", "double", "number"]
        .includes(typeof record.type === "string" ? record.type : "");
  });
  if (floatDomain && /result\s*==|==\s*result/.test(clauseText)) {
    validationIssue(issues, "warning", "post",
      "Exact equality on floating-point results is fragile in every language here.",
      "Promise a range instead, for example result >= expected - 0.001 && result <= expected + 0.001.");
  }
  if (["javascript", "typescript", "vue"].includes(language)) {
    for (const [name, spec] of Object.entries(domain)) {
      const bounds = domainNumericBounds(spec);
      if (bounds && (bounds.low < -Number.MAX_SAFE_INTEGER || bounds.high > Number.MAX_SAFE_INTEGER)) {
        validationIssue(issues, "warning", "domain",
          `Domain ${name} goes past the safe integer range, where ${label} numbers lose whole-number precision.`,
          "Narrow the domain, or use bigint in the code and generated cases instead of proof.");
      }
    }
  }
  return issues;
}

// validateRuleDefinition checks that a rule says one consistent
// thing before any code runs: identifiers match the domain/block,
// required fields are present, and the model agrees with the promise.
export function validateRuleDefinition(
  rule: RuleDefinition,
  options: RuleValidationOptions = {},
): RuleValidationIssue[] {
  const issues: RuleValidationIssue[] = [];
  const kind = (rule.kind ?? "").trim();
  const scope = options.scope ?? "project";
  const blockInputs = [...new Set(options.blockInputs ?? [])];
  const hasBlockInputs = options.blockInputs !== undefined;
  const likelyInput = likelyRuleInput(rule.text ?? "");

  if (!rule.text?.trim()) {
    validationIssue(issues, "error", "text", "The rule has no plain-language text.",
      "Write what must hold, for example \"The page result is never below 1.\"");
  }
  if (!ruleKindNames.includes(kind)) {
    validationIssue(issues, "error", "kind", `Unknown rule kind "${kind || "(empty)"}".`,
      `Choose one of: ${ruleKindNames.join(", ")}.`);
    return issues;
  }
  if (rule.cases !== undefined && (!Number.isInteger(rule.cases) || rule.cases < 1 || rule.cases > 1000)) {
    validationIssue(issues, "error", "cases", "Cases must be a whole number from 1 to 1000.",
      "Set cases to 100 unless there is a reason for more.");
  }
  if (rule.seed !== undefined && !Number.isInteger(rule.seed)) {
    validationIssue(issues, "error", "seed", "Seed must be a whole number.",
      "Set seed to 1 so generated cases replay the same way.");
  }
  if (rule.template && !ruleTemplates.some((template) => template.id === rule.template)) {
    validationIssue(issues, "warning", "template", `Unknown rule template "${rule.template}".`,
      "Remove the template id or pick one from the Rule template list.");
  }

  const scopedLanguage = normalizeRuleLanguage(rule.language);
  const fileLanguage = normalizeRuleLanguage(options.fileLanguage);
  if (rule.language?.trim() && !scopedLanguage) {
    validationIssue(issues, "error", "language",
      `Unknown rule language "${rule.language}".`,
      `Scope the rule to one of: ${ruleLanguages.join(", ")}, or leave language empty for every language.`);
  }
  if (scopedLanguage && fileLanguage && !ruleAppliesToLanguage(rule, fileLanguage)) {
    validationIssue(issues, "error", "language",
      `This rule is scoped to ${ruleLanguageLabel(scopedLanguage)} but the block is in a ${ruleLanguageLabel(fileLanguage)} file, so it does not apply here.`,
      "Change the language scope, move the rule to a matching block, or clear the scope if the promise is language-neutral.");
  }
  const effectiveLanguage = scopedLanguage ?? fileLanguage;
  const contractFields = (["pre", "post", "invariant", "domain", "model"] as const)
    .filter((field) => {
      const value = rule[field];
      return typeof value === "string" ? value.trim() !== ""
        : value !== undefined && value !== null
          && !(typeof value === "object" && Object.keys(value).length === 0);
    });
  if (!contractKindNames.includes(kind)) {
    if ((kind === "static-contains" || kind === "static-forbids") && !rule.pattern?.trim()) {
      validationIssue(issues, "error", "pattern", "This static rule does not say what text to look for.",
        "Set the exact text, for example console.log, or change the rule kind.");
    }
    if (contractFields.length) {
      validationIssue(issues, "warning", contractFields[0],
        `${contractFields.join(", ")} ${contractFields.length === 1 ? "is" : "are"} ignored by a ${kind} rule.`,
        "Remove the contract fields, or change the kind to a contract rule that uses them.");
    }
    if (effectiveLanguage) issues.push(...languageIssues(rule, effectiveLanguage, {}));
    return issues;
  }

  let domain: DomainSpec = {};
  let domainParsed = true;
  try {
    domain = parseDomain(typeof rule.domain === "string" || rule.domain === undefined
      ? rule.domain : JSON.stringify(rule.domain));
  } catch (error) {
    domainParsed = false;
    validationIssue(issues, "error", "domain",
      `Domain is not usable: ${error instanceof Error ? error.message : "bad domain JSON"}.`,
      'Use a JSON object naming each input, for example {"page":{"min":0,"max":200}}.');
  }
  const domainKeys = Object.keys(domain);
  for (const name of domainKeys) {
    if (!/^[A-Za-z_$][\w$]*$/.test(name) || reservedRuleNames.includes(name)) {
      validationIssue(issues, "error", "domain",
        `Domain input "${name}" is not a usable input name.`,
        "Use the block parameter's exact name; result, output, old, and result2 are reserved.");
    }
  }
  if (domainParsed && domainKeys.length === 0) {
    const zeroInputBlock = scope === "block" && hasBlockInputs && blockInputs.length === 0;
    if (!zeroInputBlock) {
      const exampleName = likelyInput || blockInputs[0] || "page";
      const severity = scope === "block" && kind === "contract-generated" && hasBlockInputs
        ? "warning" : "error";
      validationIssue(issues, severity, "domain",
        scope === "project"
          ? "Domain is empty, so a project rule cannot tell which block inputs it promises about."
          : "Domain is empty, so generated cases use generic edge values instead of this block's real input range.",
        `Add the real input to the domain, for example {"${exampleName}":{"min":0,"max":200}}.`);
    }
  }
  if (effectiveLanguage && domainParsed) {
    issues.push(...languageIssues(rule, effectiveLanguage, domain));
  }
  if (hasBlockInputs) {
    for (const name of domainKeys.filter((key) => !blockInputs.includes(key))) {
      validationIssue(issues, "error", "domain",
        `Domain names ${name}, but ${options.blockName ?? "the block"} takes ${blockInputs.join(", ") || "no inputs"}.`,
        `Rename ${name} to the real parameter (${blockInputs.join(", ") || "none"}), or move the rule to the block that takes ${name}. Domain names are never substituted onto other inputs.`);
    }
    const missing = blockInputs.filter((name) => !domainKeys.includes(name));
    if (missing.length && domainKeys.length) {
      validationIssue(issues, kind === "contract-bounded" ? "error" : "warning", "domain",
        `Domain does not name ${missing.join(", ")}.`,
        kind === "contract-bounded"
          ? "Add every block input to the domain; bounded checking must enumerate all of them."
          : `Add ${missing.join(", ")} to the domain for precise cases; without it, generic edge values are used.`);
    }
  }

  if (!rule.post?.trim() && !rule.invariant?.trim()) {
    validationIssue(issues, "error", "post", "This contract rule has no postcondition or invariant to check.",
      "Add a result promise such as result >= 1, or an invariant that must stay true.");
  }
  if (kind === "contract-proof" && !rule.model?.trim()) {
    const codeProofLanguage = !effectiveLanguage
      || ["javascript", "typescript", "vue"].includes(effectiveLanguage);
    validationIssue(issues, codeProofLanguage ? "warning" : "error", "model",
      codeProofLanguage
        ? "A proof rule has no result model; checking will try to translate the block body itself (simple pure JavaScript/TypeScript/Vue subset)."
        : `A proof rule has no result model, and code-body proof does not cover ${ruleLanguageLabel(effectiveLanguage)} yet.`,
      "Add a model such as result == min(100, max(0, score)), using a domain input name, or keep the block inside the simple pure subset.");
  }
  if (rule.model?.trim() && !rule.post?.trim() && !rule.invariant?.trim()) {
    validationIssue(issues, "error", "model", "The model has no postcondition or invariant to prove.",
      "Add the promise the model must satisfy, such as result >= 0 && result <= 100.");
  }

  const parsed: Partial<Record<"pre" | "post" | "invariant" | "model", Node>> = {};
  for (const field of ["pre", "post", "invariant"] as const) {
    if (!rule[field]?.trim()) continue;
    try {
      parsed[field] = parseContractExpression(rule[field]!);
    } catch (error) {
      validationIssue(issues, "error", field,
        `${field} cannot be read: ${error instanceof Error ? error.message : "bad expression"}.`,
        "Use input names, result, comparisons, &&, ||, and the named helpers only.");
    }
  }
  if (rule.model?.trim()) {
    try {
      parsed.model = modelExpression(rule.model);
    } catch (error) {
      validationIssue(issues, "error", "model",
        `Model cannot be used: ${error instanceof Error ? error.message : "bad model"}.`,
        "State the result directly, for example result == min(100, max(0, score)).");
    }
  }

  const referenced = new Set<string>();
  for (const field of ["pre", "post", "invariant", "model"] as const) {
    const node = parsed[field];
    if (!node) continue;
    for (const path of expressionPaths(node)) {
      const parts = path.split(".");
      const root = parts[0];
      if (root === "old") {
        const input = parts[1];
        if (!input) {
          validationIssue(issues, "error", field, `${field} uses old without naming an input.`,
            "Write old.<input>, for example old.page.");
        } else if (!domainKeys.includes(input) && !blockInputs.includes(input)) {
          validationIssue(issues, "error", field,
            `${field} uses old.${input}, but ${input} is not in the domain${hasBlockInputs ? " or block inputs" : ""}.`,
            unknownNameSuggestion(input, field, domainKeys, blockInputs, likelyInput));
        } else {
          referenced.add(input);
          if (!domainKeys.includes(input)) {
            validationIssue(issues, kind === "contract-generated" ? "warning" : "error", field,
              `${field} uses old.${input}, but the domain does not name ${input}.`,
              `Add "${input}" to the domain so its generated values are the real range.`);
          }
        }
        continue;
      }
      if (root === "result" || root === "output") {
        if (field === "pre") {
          validationIssue(issues, "error", field,
            "Precondition uses result, but the result does not exist before the call.",
            "Move the result promise to the postcondition; the precondition is the caller's obligation.");
        }
        continue;
      }
      if (root === "result2") {
        if (field !== "post" || rule.template !== "idempotence") {
          validationIssue(issues, "error", field,
            `${field} uses result2 outside the idempotence template.`,
            "Use result for the block result, or use the idempotence template for a second application.");
        }
        continue;
      }
      referenced.add(root);
      if (!domainKeys.includes(root) && !blockInputs.includes(root)) {
        validationIssue(issues, "error", field,
          `${field} uses ${root}, but ${root} is not in the domain${hasBlockInputs ? " or block inputs" : ""}.`,
          unknownNameSuggestion(root, field, domainKeys, blockInputs, likelyInput));
      } else if (!domainKeys.includes(root)) {
        validationIssue(issues, kind === "contract-generated" ? "warning" : "error", field,
          `${field} uses ${root}, but the domain does not name ${root}.`,
          `Add "${root}" to the domain so its generated values are the real range.`);
      }
      const rootType = domainValueType(domain[root]);
      if (parts.length > 1 && rootType !== "unknown" && rootType !== "object"
        && !(parts.length === 2 && parts[1] === "length"
          && (rootType === "string" || rootType === "array" || rootType === "sequence"))) {
        validationIssue(issues, "error", field,
          `${field} reads ${path}, but domain ${root} is a ${rootType}, not an object with that field.`,
          `Use ${root} itself, length(${root}) for text/lists, or fix the domain type for ${root}.`);
      }
      if (rootType === "object" && parts.length > 1 && parts[1] !== "length"
        && domainPathType(domain, path) === "unknown") {
        validationIssue(issues, "error", field,
          `${field} reads ${path}, but the domain object ${root} has no field ${parts[1]}.`,
          `Add ${parts[1]} to the ${root} object domain, or rename it to a field the block really receives.`);
      }
    }
    for (const call of expressionCalls(node)) {
      const argType = call.args.length ? expressionType(call.args[0], domain) : "unknown";
      const badHelper = (call.name === "length" && ["number", "boolean", "object"].includes(argType))
        || (["sum", "sorted", "unique"].includes(call.name)
          && argType !== "unknown" && argType !== "array" && argType !== "sequence")
        || (call.name === "contains" && ["number", "boolean", "object"].includes(argType))
        || (["startsWith", "endsWith"].includes(call.name)
          && argType !== "unknown" && argType !== "string");
      if (badHelper) {
        validationIssue(issues, "error", field,
          `${field} calls ${call.name}() on a ${argType} domain value.`,
          `Fix the clause or the domain type so ${call.name}() receives ${call.name === "length" || call.name === "contains" ? "text or a list" : call.name === "startsWith" || call.name === "endsWith" ? "text" : "a list"}.`);
      }
    }
    const walkTypes = (part: Node): void => {
      if (part.type === "binary") {
        const leftType = expressionType(part.left, domain);
        const rightType = expressionType(part.right, domain);
        if (["+", "-", "*", "/", "%"].includes(part.op)
          && !(part.op === "+" && leftType === "string" && rightType === "string")
          && [leftType, rightType].some((type) => ["string", "boolean", "array", "object", "sequence"].includes(type))) {
          validationIssue(issues, "error", field,
            `${field} does arithmetic on a ${leftType === "number" ? rightType : leftType} value.`,
            "Arithmetic needs numbers; fix the clause or the domain type.");
        }
        if (["<", "<=", ">", ">=", "==", "!="].includes(part.op)
          && leftType !== "unknown" && rightType !== "unknown" && leftType !== rightType) {
          validationIssue(issues, "error", field,
            `${field} compares a ${leftType} with a ${rightType}.`,
            "Compare values of one type; check for a leftover name or wrong domain type.");
        }
        if (["&&", "||"].includes(part.op)
          && [leftType, rightType].some((type) => type !== "unknown" && type !== "boolean")) {
          validationIssue(issues, "warning", field,
            `${field} uses a non-boolean value with ${part.op}; only true counts as true.`,
            "Write the comparison out, for example score > 0 && result >= 1.");
        }
        walkTypes(part.left);
        walkTypes(part.right);
      }
      if (part.type === "unary") {
        const type = expressionType(part.value, domain);
        if (part.op === "-" && type !== "unknown" && type !== "number") {
          validationIssue(issues, "error", field, `${field} negates a ${type} value.`,
            "Negation needs a number; fix the clause or the domain type.");
        }
        if (part.op === "!" && type !== "unknown" && type !== "boolean") {
          validationIssue(issues, "warning", field,
            `${field} negates a non-boolean value; only true counts as true.`,
            "Write the comparison out before negating it.");
        }
        walkTypes(part.value);
      }
      if (part.type === "call") part.args.forEach(walkTypes);
      if (part.type === "field") walkTypes(part.object);
      if (part.type === "conditional") {
        const conditionType = expressionType(part.condition, domain);
        if (conditionType !== "unknown" && conditionType !== "boolean") {
          validationIssue(issues, "warning", field,
            `${field} uses a ${conditionType} as a ? : condition; only true counts as true.`,
            "Write the comparison out, for example score > 0 ? result : 0.");
        }
        walkTypes(part.condition);
        walkTypes(part.then);
        walkTypes(part.otherwise);
      }
    };
    walkTypes(node);
  }

  if (scope === "project") {
    for (const name of domainKeys.filter((key) => !referenced.has(key))) {
      validationIssue(issues, "warning", "domain",
        `Domain input ${name} is not named by any clause or model; it still drives generated cases and narrows project matching to blocks taking ${name}.`,
        `Keep ${name} if generated cases should exercise it; rename it to the clause variable if clauses use another name (for example score), or remove it.`);
    }
  }

  const resultBounds = {
    ...simpleBounds(parsed.invariant, "result"),
    ...simpleBounds(parsed.post, "result"),
  };
  // Merge invariant and post bounds instead of letting one replace the other.
  const invariantBounds = simpleBounds(parsed.invariant, "result");
  const postBounds = simpleBounds(parsed.post, "result");
  const mergedLow = Math.max(invariantBounds.low ?? -Infinity, postBounds.low ?? -Infinity);
  const mergedHigh = Math.min(invariantBounds.high ?? Infinity, postBounds.high ?? Infinity);
  resultBounds.low = Number.isFinite(mergedLow) ? mergedLow : undefined;
  resultBounds.high = Number.isFinite(mergedHigh) ? mergedHigh : undefined;
  if (resultBounds.low !== undefined && resultBounds.high !== undefined
    && Number.isFinite(resultBounds.low) && Number.isFinite(resultBounds.high)
    && resultBounds.low > resultBounds.high) {
    validationIssue(issues, "error", "post",
      `Result bounds contradict each other: result must be at least ${resultBounds.low} and at most ${resultBounds.high}.`,
      "Fix the postcondition or invariant so one result can satisfy both.");
  }
  for (const name of domainKeys) {
    const domainBounds = domainNumericBounds(domain[name]);
    if (!domainBounds) continue;
    for (const field of ["pre", "invariant"] as const) {
      const bounds = simpleBounds(parsed[field], name);
      if ((bounds.low !== undefined && bounds.low > domainBounds.high)
        || (bounds.high !== undefined && bounds.high < domainBounds.low)) {
        validationIssue(issues, "error", field,
          `${field} can never hold for domain ${name} ${domainBounds.low}..${domainBounds.high}; every case would be discarded.`,
          `Widen the ${name} domain or fix the ${field} so some generated case can run.`);
      } else if (field === "pre" && bounds.low !== undefined && bounds.low <= domainBounds.low
        && (bounds.high === undefined || bounds.high >= domainBounds.high)) {
        validationIssue(issues, "warning", field,
          `Precondition on ${name} already holds for the whole domain, so it discards nothing.`,
          "Remove it if it is leftover template text, or widen the domain to include caller mistakes.");
      }
    }
  }
  if (parsed.model) {
    const modelBounds = modelNumericBounds(parsed.model, domain);
    if ((resultBounds.low !== undefined && Number.isFinite(resultBounds.low)
        && modelBounds.low !== undefined && modelBounds.low < resultBounds.low)
      || (resultBounds.high !== undefined && Number.isFinite(resultBounds.high)
        && modelBounds.high !== undefined && modelBounds.high > resultBounds.high)) {
      const modelRange = modelBounds.low !== undefined && modelBounds.high !== undefined
        ? `${modelBounds.low}..${modelBounds.high}` : "values outside the promise";
      const promise = resultBounds.low !== undefined && resultBounds.high !== undefined
        ? `result ${resultBounds.low}..${resultBounds.high}`
        : resultBounds.low !== undefined ? `result >= ${resultBounds.low}`
          : `result <= ${resultBounds.high}`;
      validationIssue(issues, "warning", "model",
        `Model can return ${modelRange}, but the promise requires ${promise}.`,
        "Align the model clamp bounds with the postcondition, or fix the postcondition if the model is the real promise. Checking will show the counterexample.");
    }
  }
  if (/\bclamp/i.test(rule.text ?? "") && !rule.model?.trim()
    && resultBounds.low !== undefined && resultBounds.high !== undefined) {
    const input = domainKeys[0] ?? "value";
    validationIssue(issues, "warning", "model",
      `A result range alone does not check exact clamping: returning ${resultBounds.high - 1} above the range would still hold.`,
      `Add model result == min(${resultBounds.high}, max(${resultBounds.low}, ${input})) if exact clamp behaviour is the promise.`);
  }
  if (rule.savedCounterexamples?.length) {
    const stale = rule.savedCounterexamples.filter((saved) => {
      const keys = Object.keys(saved).sort();
      const expected = [...new Set([...domainKeys, ...blockInputs])].sort();
      return keys.some((key) => !expected.includes(key));
    });
    if (stale.length) {
      validationIssue(issues, "warning", "savedCounterexamples",
        `${stale.length} saved counterexample${stale.length === 1 ? "" : "s"} name inputs outside the domain and will be cleared, not replayed.`,
        "Clear saved counterexamples in the rule card if the rule changed meaning.");
    }
  }
  return issues;
}

// ruleValidationErrors is the blocking subset: checking must not run.
export function ruleValidationErrors(issues: RuleValidationIssue[]): RuleValidationIssue[] {
  return issues.filter((issue) => issue.severity === "error");
}

// formatRuleValidationIssues renders issues as plain fixes for result
// details, proposal cards, and agent tool errors.
export function formatRuleValidationIssues(issues: RuleValidationIssue[]): string {
  return issues.map((issue) =>
    `${issue.field}: ${issue.message} Fix: ${issue.suggestion}`).join(" ");
}

const domainCountCap = 100000000;

// cappedProduct multiplies domain counts without overflowing into a
// misleading small number; anything huge reports the cap.
function cappedProduct(values: number[]): number {
  let total = 1;
  for (const value of values) {
    total *= Math.max(1, value);
    if (total > domainCountCap) return domainCountCap + 1;
  }
  return total;
}

function lengthDomainCount(itemCount: number, min: number, max: number): number {
  let total = 0;
  for (let length = min; length <= max; length += 1) {
    total += Math.pow(itemCount, length);
    if (total > domainCountCap) return domainCountCap + 1;
  }
  return total;
}

// domainCount counts one input spec without building its values.
export function domainCount(spec: unknown): number {
  if (Array.isArray(spec)) return Math.max(1, spec.length);
  const record = specRecord(spec);
  if (!record) return 1;
  if (Array.isArray(record.values)) return Math.max(1, record.values.length);
  const type = canonicalDomainType(record.type);
  if (type === "boolean") return 2;
  if (type === "string") {
    const alphabet = typeof record.alphabet === "string" && record.alphabet ? record.alphabet : "abc";
    const bounds = lengthBounds(record, "input");
    return lengthDomainCount([...new Set([...alphabet])].length, bounds.min, bounds.max);
  }
  if (type === "array") {
    const bounds = lengthBounds(record, "input");
    return lengthDomainCount(domainCount(record.items), bounds.min, bounds.max);
  }
  if (type === "sequence") {
    const bounds = lengthBounds(record, "input");
    return lengthDomainCount(domainCount(record.operations), bounds.min, bounds.max);
  }
  if (type === "object") {
    const fields = specRecord(record.fields) ?? {};
    return cappedProduct(Object.values(fields).map(domainCount));
  }
  if ("min" in record || "max" in record || type === "integer" || type === "number") {
    const range = rangeSpec(record, "input");
    return Math.min(domainCountCap + 1, Math.floor((range.max - range.min) / range.step + 1e-9) + 1);
  }
  return 1;
}

// domainSize counts the full bounded space without building it.
export function domainSize(domain: DomainSpec): number {
  return cappedProduct(Object.values(domain).map(domainCount));
}

function sequenceValueAt(itemSpec: unknown, min: number, max: number, index: number): unknown[] {
  const itemCount = domainCount(itemSpec);
  let remaining = index;
  for (let length = min; length <= max; length += 1) {
    const block = Math.pow(itemCount, length);
    if (remaining < block) {
      const values: unknown[] = [];
      for (let at = length - 1; at >= 0; at -= 1) {
        const divisor = Math.pow(itemCount, at);
        const itemIndex = Math.floor(remaining / divisor);
        remaining -= itemIndex * divisor;
        values.push(domainValueAt(itemSpec, itemIndex));
      }
      return values;
    }
    remaining -= block;
  }
  return sequenceValueAt(itemSpec, min, max, 0);
}

// domainValueAt decodes the index-th value of a spec in boundary
// order (shortest/smallest first, longest/largest last), so bounded
// enumeration and generated boundary cases share one ordering.
export function domainValueAt(spec: unknown, index: number): unknown {
  const count = domainCount(spec);
  const at = ((index % count) + count) % count;
  if (Array.isArray(spec)) return structuredClone(spec[at]);
  const record = specRecord(spec);
  if (!record) return structuredClone(spec);
  if (Array.isArray(record.values)) return structuredClone(record.values[at]);
  const type = canonicalDomainType(record.type);
  if (type === "boolean") return at === 1;
  if (type === "string") {
    const alphabet = [...new Set([...(typeof record.alphabet === "string" && record.alphabet ? record.alphabet : "abc")])];
    const bounds = lengthBounds(record, "input");
    return sequenceValueAt(alphabet, bounds.min, bounds.max, at).join("");
  }
  if (type === "array") {
    const bounds = lengthBounds(record, "input");
    return sequenceValueAt(record.items, bounds.min, bounds.max, at);
  }
  if (type === "sequence") {
    const bounds = lengthBounds(record, "input");
    return sequenceValueAt(record.operations, bounds.min, bounds.max, at);
  }
  if (type === "object") {
    const fields = Object.entries(specRecord(record.fields) ?? {});
    const value: Record<string, unknown> = {};
    let remaining = at;
    for (let fieldIndex = fields.length - 1; fieldIndex >= 0; fieldIndex -= 1) {
      const [field, fieldSpec] = fields[fieldIndex];
      const fieldCount = domainCount(fieldSpec);
      value[field] = domainValueAt(fieldSpec, remaining % fieldCount);
      remaining = Math.floor(remaining / fieldCount);
    }
    // Rebuild in declared field order for readable counterexamples.
    return Object.fromEntries(fields.map(([field]) => [field, value[field]]));
  }
  if ("min" in record || "max" in record || type === "integer" || type === "number") {
    const range = rangeSpec(record, "input");
    return Math.round((range.min + at * range.step) * 1e9) / 1e9;
  }
  return structuredClone(spec);
}

function domainValues(spec: unknown, cap = 100001): unknown[] {
  const count = domainCount(spec);
  if (count > cap) throw new Error(`domain has ${count} values, too many to list`);
  return Array.from({ length: count }, (_, index) => domainValueAt(spec, index));
}

// boundedInputs enumerates every domain combination, capped. The
// caller must check domainSize first and refuse over-cap spaces.
export function boundedInputs(domain: DomainSpec, cap = 10000): Record<string, unknown>[] {
  const entries = Object.entries(domain);
  const size = domainSize(domain);
  const rows: Record<string, unknown>[] = [];
  const total = Math.min(size, cap + 1);
  for (let index = 0; index < total; index += 1) {
    const row: Record<string, unknown> = {};
    let remaining = index;
    for (let at = entries.length - 1; at >= 0; at -= 1) {
      const [name, spec] = entries[at];
      const count = domainCount(spec);
      row[name] = domainValueAt(spec, remaining % count);
      remaining = Math.floor(remaining / count);
    }
    rows.push(Object.fromEntries(entries.map(([name]) => [name, row[name]])));
  }
  return rows;
}

// seededRandom is a tiny deterministic generator: same seed, same
// cases, so a counterexample replays exactly.
export function seededRandom(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

const edgeNumbers = [0, 1, -1, 2, -2, 10, 100, -100];

// domainBoundaryValue builds a first/last/middle value structurally,
// for typed domains too large to index (long strings, deep arrays).
function domainBoundaryValue(spec: unknown, which: "first" | "last" | "middle"): unknown {
  const count = domainCount(spec);
  if (count <= domainCountCap) {
    return domainValueAt(spec, which === "first" ? 0 : which === "last" ? count - 1 : Math.floor(count / 2));
  }
  const record = specRecord(spec);
  if (!record) return structuredClone(spec);
  const type = canonicalDomainType(record.type);
  if (type === "string") {
    const alphabet = [...new Set([...(typeof record.alphabet === "string" && record.alphabet ? record.alphabet : "abc")])];
    const bounds = lengthBounds(record, "input");
    const length = which === "first" ? bounds.min : which === "last" ? bounds.max : Math.floor((bounds.min + bounds.max) / 2);
    return (which === "last" ? alphabet[alphabet.length - 1] : alphabet[0]).repeat(length);
  }
  if (type === "array" || type === "sequence") {
    const bounds = lengthBounds(record, "input");
    const length = which === "first" ? bounds.min : which === "last" ? bounds.max : Math.floor((bounds.min + bounds.max) / 2);
    const itemSpec = type === "array" ? record.items : record.operations;
    return Array.from({ length }, () => domainBoundaryValue(itemSpec, which));
  }
  if (type === "object") {
    return Object.fromEntries(Object.entries(specRecord(record.fields) ?? {})
      .map(([field, fieldSpec]) => [field, domainBoundaryValue(fieldSpec, which)]));
  }
  return domainValueAt(spec, 0);
}

// randomDomainValue draws one value structurally with the seeded
// generator, so huge domains sample without a value list.
function randomDomainValue(spec: unknown, random: () => number): unknown {
  const count = domainCount(spec);
  if (count <= domainCountCap) return domainValueAt(spec, Math.floor(random() * count));
  const record = specRecord(spec);
  if (!record) return structuredClone(spec);
  const type = canonicalDomainType(record.type);
  if (type === "string") {
    const alphabet = [...new Set([...(typeof record.alphabet === "string" && record.alphabet ? record.alphabet : "abc")])];
    const bounds = lengthBounds(record, "input");
    const length = bounds.min + Math.floor(random() * (bounds.max - bounds.min + 1));
    return Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]).join("");
  }
  if (type === "array" || type === "sequence") {
    const bounds = lengthBounds(record, "input");
    const length = bounds.min + Math.floor(random() * (bounds.max - bounds.min + 1));
    const itemSpec = type === "array" ? record.items : record.operations;
    return Array.from({ length }, () => randomDomainValue(itemSpec, random));
  }
  if (type === "object") {
    return Object.fromEntries(Object.entries(specRecord(record.fields) ?? {})
      .map(([field, fieldSpec]) => [field, randomDomainValue(fieldSpec, random)]));
  }
  return domainBoundaryValue(spec, "middle");
}

// generatedInputs draws deterministic cases from the domain, or from
// edge values for inputs the domain does not name. Boundary values
// come first: bugs live at edges. Huge typed domains are sampled by
// index decoding, never materialized as a value list.
export function generatedInputs(
  domain: DomainSpec,
  inputNames: string[],
  count: number,
  seed: number,
): Record<string, unknown>[] {
  const names = [...new Set([...Object.keys(domain), ...inputNames])];
  if (names.length === 0) return [{}];
  const random = seededRandom(seed);
  const rows: Record<string, unknown>[] = [];
  const pick = (name: string, index: number): unknown => {
    if (name in domain) {
      const spec = domain[name];
      const total = domainCount(spec);
      if (total > domainCountCap) {
        if (index === 0) return domainBoundaryValue(spec, "first");
        if (index === 1) return domainBoundaryValue(spec, "last");
        if (index === 2) return domainBoundaryValue(spec, "middle");
        return randomDomainValue(spec, random);
      }
      const edges = [0, total - 1, 1, total - 2, Math.floor(total / 2)]
        .filter((at, position, all) => at >= 0 && at < total && all.indexOf(at) === position);
      const at = index < edges.length ? edges[index] : Math.floor(random() * total);
      return domainValueAt(spec, at);
    }
    const pool: unknown[] = [...edgeNumbers, "", "a", "Generated", true, false, null, [], [1], [1, 2, 3], {}];
    return structuredClone(pool[index < pool.length ? index : Math.floor(random() * pool.length)]);
  };
  for (let index = 0; index < count; index += 1) {
    const row: Record<string, unknown> = {};
    for (const name of names) row[name] = pick(name, index);
    rows.push(row);
  }
  return rows;
}

// shrinkCandidates lists simpler versions of one value: numbers
// toward 0, strings shorter, arrays with pieces removed or shrunk,
// booleans to false, object fields shrunk one at a time.
export function shrinkCandidates(value: unknown): unknown[] {
  if (typeof value === "number" && value !== 0) {
    const candidates = [0, Math.trunc(value / 2), value > 0 ? value - 1 : value + 1];
    return [...new Set(candidates)].filter((candidate) => Math.abs(candidate) < Math.abs(value));
  }
  if (typeof value === "string" && value !== "") {
    return [...new Set(["", value.slice(0, Math.ceil(value.length / 2)), value.slice(1), value.replace(/./g, "a")])]
      .filter((candidate) => candidate !== value && candidate.length <= value.length);
  }
  if (typeof value === "boolean") return value ? [false] : [];
  if (Array.isArray(value)) {
    const candidates: unknown[] = [];
    if (value.length) candidates.push([]);
    value.forEach((_, index) => candidates.push(value.filter((__, at) => at !== index)));
    value.forEach((item, index) => {
      for (const smaller of shrinkCandidates(item)) {
        candidates.push(value.map((entry, at) => (at === index ? smaller : entry)));
      }
    });
    return candidates;
  }
  if (value && typeof value === "object") {
    const candidates: unknown[] = [];
    for (const key of Object.keys(value as Record<string, unknown>)) {
      const smaller = { ...(value as Record<string, unknown>) };
      delete smaller[key];
      candidates.push(smaller);
    }
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      for (const smaller of shrinkCandidates(entry)) {
        candidates.push({ ...(value as Record<string, unknown>), [key]: smaller });
      }
    }
    return candidates;
  }
  return [];
}

// shrinkCounterexample greedily simplifies a failing input while it
// still fails. Bounded tries, so a pathological shrinker terminates.
export async function shrinkCounterexample(
  input: Record<string, unknown>,
  stillFails: (candidate: Record<string, unknown>) => Promise<boolean>,
): Promise<Record<string, unknown>> {
  let current = structuredClone(input);
  let tries = 0;
  let improved = true;
  while (improved && tries < 200) {
    improved = false;
    for (const key of Object.keys(current)) {
      for (const smaller of shrinkCandidates(current[key])) {
        if (tries >= 200) break;
        tries += 1;
        const candidate = { ...current, [key]: smaller };
        if (await stillFails(structuredClone(candidate))) {
          current = candidate;
          improved = true;
          break;
        }
      }
      if (improved) break;
    }
  }
  return current;
}

export interface RuleTemplate {
  id: string;
  title: string;
  description: string;
  defaultInput: string;
}

export interface TemplatedRule extends ContractRule {
  kind: "contract-generated";
  pattern: string;
  enabled: boolean;
}

// ruleTemplates are one-click contract shapes. They are starting
// points, not claims: the user edits the bounds, domain, and input
// name to match the block before trusting a result.
export const ruleTemplates: RuleTemplate[] = [
  { id: "range", title: "Result stays in range", description: "Numeric result never leaves stated bounds.", defaultInput: "score" },
  { id: "conservation", title: "Nothing is lost or invented", description: "Result keeps the same count and total as the input list.", defaultInput: "items" },
  { id: "idempotence", title: "Applying twice changes nothing", description: "Second application returns the first result unchanged.", defaultInput: "items" },
  { id: "sorted", title: "Result is sorted", description: "Result list is in non-decreasing order.", defaultInput: "items" },
  { id: "no-duplicates", title: "Result has no duplicates", description: "Every result entry appears once.", defaultInput: "items" },
  { id: "never-deletes", title: "Never deletes entries", description: "Result keeps at least as many entries as the input.", defaultInput: "items" },
  { id: "sequence-state", title: "Operation sequence keeps state valid", description: "Generated operation sequences never drive the state below zero.", defaultInput: "operations" },
  { id: "string-boundary", title: "Text result stays bounded", description: "Generated text never produces an over-long result.", defaultInput: "name" },
];

function templateInputName(value: string | undefined, fallback: string): string {
  const name = (value ?? "").trim();
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : fallback;
}

// ruleFromTemplate builds an editable contract rule for one template.
// inputName is the block's first input when known, so the domain and
// clauses name the real parameter instead of a placeholder.
export function ruleFromTemplate(id: string, inputName?: string): TemplatedRule {
  const template = ruleTemplates.find((entry) => entry.id === id);
  if (!template) throw new Error(`unknown rule template "${id}"`);
  const input = templateInputName(inputName, template.defaultInput);
  const listDomain = JSON.stringify({
    [input]: { type: "array", items: { min: -5, max: 20 }, minLength: 0, maxLength: 6 },
  });
  const base = {
    kind: "contract-generated" as const,
    pattern: "",
    enabled: true,
    template: id,
    seed: 1,
    cases: 100,
    savedCounterexamples: [],
  };
  switch (id) {
    case "range":
      return {
        ...base,
        text: "The result always stays between 0 and 100.",
        post: "result >= 0 && result <= 100",
        domain: JSON.stringify({ [input]: { min: -50, max: 150 } }),
        model: `result == min(100, max(0, ${input}))`,
      };
    case "conservation":
      return {
        ...base,
        text: "Nothing is lost or invented: count and total are conserved.",
        post: `length(result) == length(${input}) && sum(result) == sum(${input})`,
        domain: listDomain,
      };
    case "idempotence":
      return {
        ...base,
        text: "Applying the block twice gives the same result as applying it once.",
        post: "result == result2",
        domain: listDomain,
      };
    case "sorted":
      return {
        ...base,
        text: "The result is always sorted.",
        post: "sorted(result) == true",
        domain: listDomain,
      };
    case "no-duplicates":
      return {
        ...base,
        text: "The result never contains duplicates.",
        post: "unique(result) == true",
        domain: listDomain,
      };
    case "never-deletes":
      return {
        ...base,
        text: "The block never deletes entries.",
        post: `length(result) >= length(${input})`,
        domain: listDomain,
      };
    case "sequence-state":
      return {
        ...base,
        text: "No operation sequence drives the state below zero.",
        pre: "state >= 0",
        post: "result >= 0",
        domain: JSON.stringify({
          state: { min: 0, max: 20 },
          [input]: {
            type: "sequence",
            operations: { values: ["add", "remove", "reset"] },
            minLength: 0,
            maxLength: 8,
          },
        }),
      };
    case "string-boundary":
      return {
        ...base,
        text: "The text result is never longer than 40 characters.",
        post: "length(result) <= 40",
        domain: JSON.stringify({
          [input]: { type: "string", alphabet: "abc XYZ-_'", minLength: 0, maxLength: 12 },
        }),
      };
    default:
      throw new Error(`unknown rule template "${id}"`);
  }
}

function smtName(name: string): string {
  return /^[A-Za-z_][\w]*$/.test(name) ? name : `|${name.replace(/\|/g, "")}|`;
}

function smtSort(spec: unknown, name: string): string {
  const record = specRecord(spec);
  const type = record ? canonicalDomainType(record.type) : "";
  if (type === "boolean") return "Bool";
  if (type === "string") return "String";
  if (type === "integer") return "Int";
  if (type === "array" || type === "sequence" || type === "object") {
    throw new Error(`SMT export does not cover whole ${type} values for ${name} yet; state the proof over its length or fields, or use generated/bounded cases`);
  }
  if (record && ("min" in record || "max" in record || type === "number")) {
    const range = rangeSpec(record, name);
    return Number.isInteger(range.min) && Number.isInteger(range.max) && Number.isInteger(range.step) ? "Int" : "Real";
  }
  const values = domainValues(spec, 1000);
  if (values.every((value) => typeof value === "boolean")) return "Bool";
  if (values.every((value) => typeof value === "string")) return "String";
  if (values.every((value) => typeof value === "number" && Number.isInteger(value))) return "Int";
  if (values.every((value) => typeof value === "number")) return "Real";
  throw new Error(`SMT export needs one value type for ${name}; mixed explicit values stay with generated/bounded cases`);
}

function smtValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("SMT export does not cover infinite or NaN values");
    return value < 0 ? `(- ${Math.abs(value)})` : String(value);
  }
  if (typeof value === "string") {
    if (/[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error("SMT export does not cover control characters in string values");
    }
    return `"${value.replace(/"/g, '""')}"`;
  }
  throw new Error("SMT export only covers number, boolean, and string values; arrays, objects, and sequences stay with generated/bounded cases");
}

interface SmtContext {
  domain: DomainSpec;
  sorts: Map<string, string>;
}

function nodePath(node: Node): string | null {
  if (node.type === "name") return node.name;
  if (node.type === "field") {
    const base = nodePath(node.object);
    return base ? `${base}.${node.field}` : null;
  }
  return null;
}

function normalizedPath(path: string): string {
  if (path === "output") return "result";
  if (path.startsWith("output.")) return `result.${path.slice("output.".length)}`;
  if (path.startsWith("old.")) return path.slice("old.".length);
  return path;
}

function mentionsResult(node: Node): boolean {
  const path = nodePath(node);
  if (path) return normalizedPath(path) === "result" || normalizedPath(path).startsWith("result.");
  if (node.type === "call") return node.args.some(mentionsResult);
  if (node.type === "unary") return mentionsResult(node.value);
  if (node.type === "binary") return mentionsResult(node.left) || mentionsResult(node.right);
  if (node.type === "conditional") {
    return mentionsResult(node.condition) || mentionsResult(node.then) || mentionsResult(node.otherwise);
  }
  return false;
}

function smtSortOf(node: Node, context: SmtContext): string {
  if (node.type === "literal") {
    return typeof node.value === "boolean" ? "Bool" : typeof node.value === "string" ? "String" : "Real";
  }
  const path = nodePath(node);
  if (path) return context.sorts.get(normalizedPath(path)) ?? "Real";
  if (node.type === "call") {
    if (node.name === "length") return "Int";
    if (["sorted", "unique", "contains", "startsWith", "endsWith"].includes(node.name)) return "Bool";
    return smtSortOf(node.args[0], context);
  }
  if (node.type === "conditional") return smtSortOf(node.then, context);
  if (node.type === "unary") return node.op === "!" ? "Bool" : smtSortOf(node.value, context);
  if (node.type === "binary") {
    if (node.op === "+" && smtSortOf(node.left, context) === "String") return "String";
    if (["&&", "||", "==", "!=", "<", "<=", ">", ">="].includes(node.op)) return "Bool";
    const left = smtSortOf(node.left, context);
    const right = smtSortOf(node.right, context);
    return left === "Int" && right === "Int" && node.op !== "/" ? "Int" : "Real";
  }
  return "Real";
}

function smtExpression(node: Node, context: SmtContext): string {
  const path = nodePath(node);
  if (path) {
    const normalized = normalizedPath(path);
    if (normalized === "old") throw new Error("SMT export needs old.<input>, not the whole old input");
    if (normalized === "result2" || normalized.startsWith("result2.")) {
      throw new Error("SMT export does not cover result2 (the second application); idempotence stays with generated/bounded cases");
    }
    if (context.sorts.has(normalized)) return smtName(normalized);
    if (normalized.endsWith(".length")) {
      const base = normalized.slice(0, -".length".length);
      if (context.sorts.get(base) === "String") return `(str.len ${smtName(base)})`;
      if (context.sorts.has(normalized)) return smtName(normalized);
    }
    const root = normalized.split(".")[0];
    const rootSpec = context.domain[root];
    const rootRecord = specRecord(rootSpec);
    const rootType = rootRecord ? canonicalDomainType(rootRecord.type) : "";
    if (rootType === "array" || rootType === "sequence" || rootType === "object") {
      throw new Error(`SMT export does not cover ${normalized} yet; state the proof over length(${root}) or a named field, or use generated/bounded cases`);
    }
    return smtName(normalized);
  }
  switch (node.type) {
    case "conditional":
      return `(ite ${smtExpression(node.condition, context)} ${smtExpression(node.then, context)} ${smtExpression(node.otherwise, context)})`;
    case "literal": return smtValue(node.value);
    case "call": {
      if (node.name === "length") {
        const argPath = nodePath(node.args[0]);
        if (argPath) {
          const normalized = normalizedPath(argPath);
          if (context.sorts.get(normalized) === "String") return `(str.len ${smtName(normalized)})`;
          const lengthPath = `${normalized}.length`;
          if (context.sorts.has(lengthPath)) return smtName(lengthPath);
        }
        if (node.args[0].type === "literal" && typeof node.args[0].value === "string") {
          return `(str.len ${smtValue(node.args[0].value)})`;
        }
        throw new Error("SMT export covers length() for strings and named array/sequence domains, not arbitrary expressions");
      }
      if (["contains", "startsWith", "endsWith"].includes(node.name)) {
        if (smtSortOf(node.args[0], context) !== "String" || smtSortOf(node.args[1], context) !== "String") {
          throw new Error(`SMT export covers ${node.name}() for strings only; list membership stays with generated/bounded cases`);
        }
        const args = node.args.map((arg) => smtExpression(arg, context));
        if (node.name === "contains") return `(str.contains ${args[0]} ${args[1]})`;
        if (node.name === "startsWith") return `(str.prefixof ${args[1]} ${args[0]})`;
        return `(str.suffixof ${args[1]} ${args[0]})`;
      }
      if (["sum", "sorted", "unique"].includes(node.name)) {
        throw new Error(`SMT export does not cover ${node.name}() yet; that rule stays with generated/bounded cases`);
      }
      const args = node.args.map((arg) => smtExpression(arg, context));
      if (node.name === "abs") return `(ite (>= ${args[0]} 0) ${args[0]} (- ${args[0]}))`;
      if (node.name === "min") return args.reduce((left, right) => `(ite (<= ${left} ${right}) ${left} ${right})`);
      if (node.name === "max") return args.reduce((left, right) => `(ite (>= ${left} ${right}) ${left} ${right})`);
      throw new Error(`SMT export does not cover ${node.name}()`);
    }
    case "unary":
      return node.op === "!" ? `(not ${smtExpression(node.value, context)})` : `(- ${smtExpression(node.value, context)})`;
    case "binary": {
      const stringCompare = ["<", "<=", ">", ">="].includes(node.op)
        && (smtSortOf(node.left, context) === "String" || smtSortOf(node.right, context) === "String");
      const op = stringCompare
        ? { "<": "str.<", "<=": "str.<=", ">": "str.>", ">=": "str.>=" }[node.op]
        : node.op === "+" && smtSortOf(node.left, context) === "String" ? "str.++"
          : { "&&": "and", "||": "or", "==": "=", "!=": "distinct", "%": "mod" }[node.op] ?? node.op;
      return `(${op} ${smtExpression(node.left, context)} ${smtExpression(node.right, context)})`;
    }
    default:
      throw new Error("SMT export does not cover this contract expression");
  }
}

function declareDomainSpec(
  path: string,
  spec: unknown,
  lines: string[],
  sorts: Map<string, string>,
): void {
  const record = specRecord(spec);
  const type = record ? canonicalDomainType(record.type) : "";
  if (type === "object") {
    for (const [field, fieldSpec] of Object.entries(specRecord(record!.fields) ?? {})) {
      declareDomainSpec(`${path}.${field}`, fieldSpec, lines, sorts);
    }
    return;
  }
  if (type === "array" || type === "sequence") {
    const bounds = lengthBounds(record!, path);
    const lengthPath = `${path}.length`;
    sorts.set(lengthPath, "Int");
    lines.push(`(declare-const ${smtName(lengthPath)} Int)`);
    lines.push(`(assert (>= ${smtName(lengthPath)} ${bounds.min}))`);
    lines.push(`(assert (<= ${smtName(lengthPath)} ${bounds.max}))`);
    return;
  }
  const sort = smtSort(spec, path);
  sorts.set(path, sort);
  lines.push(`(declare-const ${smtName(path)} ${sort})`);
  if (type === "string") {
    const bounds = lengthBounds(record!, path);
    lines.push(`(assert (>= (str.len ${smtName(path)}) ${bounds.min}))`);
    lines.push(`(assert (<= (str.len ${smtName(path)}) ${bounds.max}))`);
    const alphabet = [...new Set([...(typeof record!.alphabet === "string" && record!.alphabet ? record!.alphabet : "abc")])];
    if (alphabet.some((char) => char === '"' || char === "\\" || /[\u0000-\u001f\u007f]/.test(char))) {
      throw new Error(`SMT export does not cover quotes, backslashes, or control characters in the alphabet for ${path}`);
    }
    const choices = alphabet.map((char) => `(str.to_re ${smtValue(char)})`);
    const choice = choices.length === 1 ? choices[0] : `(re.union ${choices.join(" ")})`;
    lines.push(`(assert (str.in_re ${smtName(path)} (re.* ${choice})))`);
    return;
  }
  if (record && ("min" in record || "max" in record || type === "integer" || type === "number")) {
    const range = rangeSpec(record, path);
    lines.push(`(assert (>= ${smtName(path)} ${smtValue(range.min)}))`);
    lines.push(`(assert (<= ${smtName(path)} ${smtValue(range.max)}))`);
    if (range.step !== 1) {
      if (sort !== "Int" || !Number.isInteger(range.step)) {
        throw new Error(`SMT export does not cover a fractional step for ${path}; use generated/bounded cases`);
      }
      lines.push(`(assert (= (mod (- ${smtName(path)} ${smtValue(range.min)}) ${range.step}) 0))`);
    }
    return;
  }
  if (type === "boolean") return;
  const values = domainValues(spec, 1000);
  if (values.length > 100) {
    throw new Error(`SMT export does not list ${values.length} explicit values for ${path}; narrow the domain or use generated/bounded cases`);
  }
  if (values.length) {
    lines.push(`(assert (or ${values.map((value) => `(= ${smtName(path)} ${smtValue(value)})`).join(" ")}))`);
  }
}

// proofObligation exports the SMT-LIB question: assuming the domain,
// precondition, invariant-before, and the result model, can the
// postcondition or invariant-after fail? "unsat" means no
// counterexample exists for that model. The model may be stated by
// the user or translated from a simple pure code body by
// src/codeProof.ts; resultFields carries an object-returning body's
// fields. Without either there is nothing honest to prove.
export function proofObligation(rule: ContractRule): string {
  const fieldModels = Object.entries(rule.resultFields ?? {});
  if (!rule.model?.trim() && fieldModels.length === 0) {
    throw new Error("no result model: add a model expression (for example result == min(100, max(0, score))), or put the proof rule on a simple pure JavaScript/TypeScript/Vue block whose body translates to SMT");
  }
  if (!rule.post?.trim() && !rule.invariant?.trim()) {
    throw new Error("a proof obligation needs a postcondition or invariant to prove");
  }
  const domain = parseDomain(rule.domain);
  const modelNode = rule.model?.trim() ? parseContractExpression(rule.model) : null;
  const resultExpression = rule.model?.trim() ? modelExpression(rule.model) : null;
  const fieldExpressions = fieldModels.map(([field, source]) => ({
    field, node: parseContractExpression(source),
  }));
  const lines = ["; Codecelot proof obligation: sat = counterexample to the model, unsat = postcondition holds for the model"];
  const sorts = new Map<string, string>();
  for (const [name, spec] of Object.entries(domain)) {
    declareDomainSpec(name, spec, lines, sorts);
  }
  const context: SmtContext = { domain, sorts };
  if (resultExpression) sorts.set("result", smtSortOf(resultExpression, context));
  for (const { field, node } of fieldExpressions) {
    sorts.set(`result.${field}`, smtSortOf(node, context));
  }

  // Declare names the clauses mention but the domain does not, as
  // plain reals. Domain paths were declared above with real sorts.
  const collect = (source?: string) => {
    if (!source?.trim()) return;
    const walk = (node: Node) => {
      const path = nodePath(node);
      if (path) {
        const normalized = normalizedPath(path);
        if (!sorts.has(normalized) && normalized !== "old") {
          const root = normalized.split(".")[0];
          if (!(root in domain)) sorts.set(normalized, "Real");
        }
        return;
      }
      if (node.type === "call") node.args.forEach(walk);
      if (node.type === "unary") walk(node.value);
      if (node.type === "binary") { walk(node.left); walk(node.right); }
      if (node.type === "conditional") { walk(node.condition); walk(node.then); walk(node.otherwise); }
    };
    walk(parseContractExpression(source));
  };
  collect(rule.pre); collect(rule.post); collect(rule.invariant); collect(rule.model);
  for (const [, source] of fieldModels) collect(source);
  for (const [name, sort] of [...sorts.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const declaration = `(declare-const ${smtName(name)} ${sort})`;
    if (!lines.includes(declaration)) lines.push(declaration);
  }
  // Domain constraints were emitted during declaration, before the
  // result/unknown declarations; SMT-LIB allows asserts before later
  // declarations only for already-declared names, which holds here.

  if (rule.pre?.trim()) {
    const pre = parseContractExpression(rule.pre);
    if (mentionsResult(pre)) throw new Error("a precondition cannot mention result; it is the caller's obligation before the call");
    lines.push(`(assert ${smtExpression(pre, context)})`);
  }
  if (rule.invariant?.trim()) {
    const invariant = parseContractExpression(rule.invariant);
    // Invariant-before is an assumption only when it speaks about the
    // input. An invariant over result is part of what must be proved,
    // never assumed, or the proof would protect itself.
    if (!mentionsResult(invariant)) {
      lines.push(`(assert ${smtExpression(invariant, context)})`);
    }
  }
  if (modelNode) lines.push(`(assert ${smtExpression(modelNode, context)})`);
  for (const { field, node } of fieldExpressions) {
    lines.push(`(assert (= ${smtName(`result.${field}`)} ${smtExpression(node, context)}))`);
  }
  const goal = [rule.post, rule.invariant].filter((part) => part?.trim())
    .map((part) => smtExpression(parseContractExpression(part!), context));
  lines.push(`(assert (not ${goal.length === 1 ? goal[0] : `(and ${goal.join(" ")})`}))`);
  lines.push("(check-sat)");
  lines.push("(get-model)");
  return `${lines.join("\n")}\n`;
}
