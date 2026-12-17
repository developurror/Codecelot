// Contract rules: a small, safe expression language shared by the
// generated-case checker, bounded checker, and SMT-LIB export. It is
// deliberately not JavaScript eval: no calls except length/abs/min/max,
// no assignment, and no property access except plain data fields.

export interface ContractRule {
  text: string;
  pre?: string;
  post?: string;
  invariant?: string;
  domain?: string; // JSON object, see parseDomain
  model?: string; // result expression for the SMT proof obligation
  seed?: number;
  cases?: number;
}

export type DomainSpec = Record<string, unknown>;

export interface ProofEvidence {
  level: "generated cases" | "bounded exhaustive" | "proof checked (model)" | "not checked yet";
  casesRun: number;
  discarded: number;
  seed?: number;
  domainSize?: number;
  counterexample?: unknown;
  originalCounterexample?: unknown;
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
        if (!["length", "abs", "min", "max"].includes(token.value)) {
          throw new Error(`contract expressions only allow length(), abs(), min(), max(), not ${token.value}()`);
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
        case "==": return JSON.stringify(left) === JSON.stringify(right);
        case "!=": return JSON.stringify(left) !== JSON.stringify(right);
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

// parseDomain reads the domain JSON: each input name maps to either
// {"min":n,"max":n,"step":n}, {"values":[...]}, or a plain value list.
export function parseDomain(source: string | undefined): DomainSpec {
  if (!source?.trim()) return {};
  const parsed = JSON.parse(source) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error('domain must be a JSON object like {"score":{"min":0,"max":100}}');
  }
  return parsed as DomainSpec;
}

function domainValues(spec: unknown): unknown[] {
  if (Array.isArray(spec)) return spec;
  if (spec && typeof spec === "object") {
    const record = spec as Record<string, unknown>;
    if (Array.isArray(record.values)) return record.values;
    if (typeof record.min === "number" && typeof record.max === "number") {
      const step = typeof record.step === "number" && record.step > 0 ? record.step : 1;
      const values: number[] = [];
      for (let value = record.min; value <= record.max && values.length < 100001; value += step) {
        values.push(Math.round(value * 1e9) / 1e9);
      }
      return values;
    }
  }
  return [spec];
}

// domainSize counts the full bounded space without building it.
export function domainSize(domain: DomainSpec): number {
  return Object.values(domain).reduce<number>((total, spec) => total * Math.max(1, domainValues(spec).length), 1);
}

// boundedInputs enumerates every domain combination, capped. The
// caller must check domainSize first and refuse over-cap spaces.
export function boundedInputs(domain: DomainSpec, cap = 10000): Record<string, unknown>[] {
  let rows: Record<string, unknown>[] = [{}];
  for (const [name, spec] of Object.entries(domain)) {
    const values = domainValues(spec);
    const next: Record<string, unknown>[] = [];
    for (const row of rows) for (const value of values) {
      next.push({ ...row, [name]: structuredClone(value) });
      if (next.length > cap) return next;
    }
    rows = next;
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

// generatedInputs draws deterministic cases from the domain, or from
// edge values for inputs the domain does not name. Boundary values
// come first: bugs live at edges.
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
      const values = domainValues(domain[name]);
      // Boundaries first (first, last, neighbours, middle), then
      // seeded random draws across the whole domain.
      const edges = [0, values.length - 1, 1, values.length - 2, Math.floor(values.length / 2)]
        .filter((at, position, all) => at >= 0 && at < values.length && all.indexOf(at) === position);
      const at = index < edges.length ? edges[index] : Math.floor(random() * values.length);
      return structuredClone(values[at]);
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
    return [...new Set(["", value.slice(0, Math.ceil(value.length / 2)), value.slice(1)])]
      .filter((candidate) => candidate.length < value.length);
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

function smtName(name: string): string {
  return /^[A-Za-z_][\w]*$/.test(name) ? name : `|${name.replace(/\|/g, "")}|`;
}

function smtType(spec: unknown): string {
  const values = domainValues(spec);
  if (values.every((value) => typeof value === "boolean")) return "Bool";
  if (values.every((value) => typeof value === "number" && Number.isInteger(value))) return "Int";
  return "Real";
}

function smtValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return value < 0 ? `(- ${Math.abs(value)})` : String(value);
  throw new Error("SMT export only covers number and boolean domains");
}

function smtExpression(node: Node): string {
  switch (node.type) {
    case "literal": return smtValue(node.value);
    case "name": return smtName(node.name);
    case "field": throw new Error("SMT export does not cover field access yet; name inputs directly");
    case "call": {
      const args = node.args.map(smtExpression);
      if (node.name === "abs") return `(ite (>= ${args[0]} 0) ${args[0]} (- ${args[0]}))`;
      if (node.name === "min") return args.reduce((left, right) => `(ite (<= ${left} ${right}) ${left} ${right})`);
      if (node.name === "max") return args.reduce((left, right) => `(ite (>= ${left} ${right}) ${left} ${right})`);
      throw new Error("SMT export does not cover length() yet");
    }
    case "unary": return node.op === "!" ? `(not ${smtExpression(node.value)})` : `(- ${smtExpression(node.value)})`;
    case "binary": {
      const op = { "&&": "and", "||": "or", "==": "=", "!=": "distinct", "%": "mod" }[node.op] ?? node.op;
      return `(${op} ${smtExpression(node.left)} ${smtExpression(node.right)})`;
    }
  }
}

// proofObligation exports the SMT-LIB question: assuming the domain,
// precondition, invariant, and the stated result model, can the
// postcondition fail? "unsat" means no counterexample exists for
// that model. Without a model there is nothing honest to prove:
// the code body is not translated yet, and this says so.
export function proofObligation(rule: ContractRule): string {
  if (!rule.model?.trim()) {
    throw new Error("no result model: add a model expression (for example result == min(100, max(0, score))) before a proof can be checked; the code body is not translated yet");
  }
  if (!rule.post?.trim() && !rule.invariant?.trim()) {
    throw new Error("a proof obligation needs a postcondition or invariant to prove");
  }
  const domain = parseDomain(rule.domain);
  const lines = ["; Codecelot proof obligation: sat = counterexample to the model, unsat = postcondition holds for the model"];
  const names = new Set<string>([...Object.keys(domain), "result"]);
  const collect = (source?: string) => {
    if (!source?.trim()) return;
    const walk = (node: Node) => {
      if (node.type === "name") names.add(node.name);
      if (node.type === "field") walk(node.object);
      if (node.type === "call") node.args.forEach(walk);
      if (node.type === "unary") walk(node.value);
      if (node.type === "binary") { walk(node.left); walk(node.right); }
    };
    walk(parseContractExpression(source));
  };
  collect(rule.pre); collect(rule.post); collect(rule.invariant); collect(rule.model);
  names.delete("old"); names.delete("output");
  for (const name of [...names].sort()) {
    lines.push(`(declare-const ${smtName(name)} ${name in domain ? smtType(domain[name]) : "Real"})`);
  }
  for (const [name, spec] of Object.entries(domain)) {
    const record = spec && typeof spec === "object" && !Array.isArray(spec) ? spec as Record<string, unknown> : null;
    if (record && typeof record.min === "number" && typeof record.max === "number") {
      lines.push(`(assert (>= ${smtName(name)} ${smtValue(record.min)}))`);
      lines.push(`(assert (<= ${smtName(name)} ${smtValue(record.max)}))`);
    } else {
      const values = domainValues(spec);
      if (values.length && values.length <= 100) {
        lines.push(`(assert (or ${values.map((value) => `(= ${smtName(name)} ${smtValue(value)})`).join(" ")}))`);
      }
    }
  }
  if (rule.pre?.trim()) lines.push(`(assert ${smtExpression(parseContractExpression(rule.pre))})`);
  if (rule.invariant?.trim()) lines.push(`(assert ${smtExpression(parseContractExpression(rule.invariant))})`);
  lines.push(`(assert ${smtExpression(parseContractExpression(rule.model))})`);
  const goal = [rule.post, rule.invariant].filter((part) => part?.trim())
    .map((part) => smtExpression(parseContractExpression(part!)));
  lines.push(`(assert (not ${goal.length === 1 ? goal[0] : `(and ${goal.join(" ")})`}))`);
  lines.push("(check-sat)");
  lines.push("(get-model)");
  return `${lines.join("\n")}\n`;
}
