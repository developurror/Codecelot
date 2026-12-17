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
  seed?: number;
  cases?: number;
  template?: string; // template id when the checker needs special handling
  savedCounterexamples?: Record<string, unknown>[];
}

export type DomainSpec = Record<string, unknown>;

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
  | { type: "binary"; op: string; left: Node; right: Node };

const operators = ["&&", "||", "==", "!=", "<=", ">=", "<", ">", "+", "-", "*", "/", "%", "!", "(", ")", ",", "."];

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
      const node = parseOr();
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
          args.push(parseOr());
          while (peek().value === ",") { take(","); args.push(parseOr()); }
        }
        take(")");
        return { type: "call", name: token.value, args };
      }
      return { type: "name", name: token.value };
    }
    throw new Error(`unexpected "${token.value || "end"}" in contract expression`);
  };
  const node = parseOr();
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
export function parseDomain(source: string | undefined): DomainSpec {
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

function lengthBounds(record: SpecRecord, name: string): { min: number; max: number } {
  const min = record.minLength === undefined ? 0 : record.minLength;
  const max = record.maxLength === undefined ? 4 : record.maxLength;
  if (!Number.isInteger(min) || !Number.isInteger(max) || (min as number) < 0 || (max as number) < (min as number) || (max as number) > 32) {
    throw new Error(`domain ${name}: minLength/maxLength must be whole numbers with 0 <= minLength <= maxLength <= 32`);
  }
  return { min: min as number, max: max as number };
}

function rangeSpec(record: SpecRecord, name: string): { min: number; max: number; step: number } {
  if (typeof record.min !== "number" || typeof record.max !== "number" || !Number.isFinite(record.min) || !Number.isFinite(record.max)) {
    throw new Error(`domain ${name}: a range needs numeric min and max`);
  }
  const step = record.step === undefined ? 1 : record.step;
  if (typeof step !== "number" || !Number.isFinite(step) || step <= 0) {
    throw new Error(`domain ${name}: step must be a positive number`);
  }
  if (record.max < record.min) throw new Error(`domain ${name}: max must not be below min`);
  return { min: record.min, max: record.max, step };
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
  const type = typeof record.type === "string" ? record.type : "";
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
      throw new Error(`domain ${name}: unknown domain type "${type}" (use string, array, object, sequence, boolean, integer, number, or enum)`);
  }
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
  const type = typeof record.type === "string" ? record.type : "";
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
  const type = typeof record.type === "string" ? record.type : "";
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
  const type = typeof record.type === "string" ? record.type : "";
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
  const type = typeof record.type === "string" ? record.type : "";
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
  const type = record && typeof record.type === "string" ? record.type : "";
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
  if (node.type === "unary") return node.op === "!" ? "Bool" : smtSortOf(node.value, context);
  if (node.type === "binary") {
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
    const rootType = rootRecord && typeof rootRecord.type === "string" ? rootRecord.type : "";
    if (rootType === "array" || rootType === "sequence" || rootType === "object") {
      throw new Error(`SMT export does not cover ${normalized} yet; state the proof over length(${root}) or a named field, or use generated/bounded cases`);
    }
    return smtName(normalized);
  }
  switch (node.type) {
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
  const type = record && typeof record.type === "string" ? record.type : "";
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
// precondition, invariant-before, and the stated result model, can
// the postcondition or invariant-after fail? "unsat" means no
// counterexample exists for that model. Without a model there is
// nothing honest to prove: the code body is not translated yet.
export function proofObligation(rule: ContractRule): string {
  if (!rule.model?.trim()) {
    throw new Error("no result model: add a model expression (for example result == min(100, max(0, score))) before a proof can be checked; the code body is not translated yet");
  }
  if (!rule.post?.trim() && !rule.invariant?.trim()) {
    throw new Error("a proof obligation needs a postcondition or invariant to prove");
  }
  const domain = parseDomain(rule.domain);
  const modelNode = parseContractExpression(rule.model);
  const resultExpression = modelExpression(rule.model);
  const lines = ["; Codecelot proof obligation: sat = counterexample to the model, unsat = postcondition holds for the model"];
  const sorts = new Map<string, string>();
  for (const [name, spec] of Object.entries(domain)) {
    declareDomainSpec(name, spec, lines, sorts);
  }
  const context: SmtContext = { domain, sorts };
  sorts.set("result", smtSortOf(resultExpression, context));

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
    };
    walk(parseContractExpression(source));
  };
  collect(rule.pre); collect(rule.post); collect(rule.invariant); collect(rule.model);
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
  lines.push(`(assert ${smtExpression(modelNode, context)})`);
  const goal = [rule.post, rule.invariant].filter((part) => part?.trim())
    .map((part) => smtExpression(parseContractExpression(part!), context));
  lines.push(`(assert (not ${goal.length === 1 ? goal[0] : `(and ${goal.join(" ")})`}))`);
  lines.push("(check-sat)");
  lines.push("(get-model)");
  return `${lines.join("\n")}\n`;
}
