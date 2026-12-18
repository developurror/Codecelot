// Code-body proof adapter: translates a simple pure JavaScript,
// TypeScript, or Vue function body into the contract expression the
// SMT obligation proves, so Z3 checks the code itself (inside the
// stated subset), not only a hand-written model. Anything outside the
// subset throws a plain reason and the rule falls back to the model
// plus drift guard, or reports not checked. Nothing is guessed.

import { canonicalDomainType, type DomainSpec } from "./proof.ts";

export interface CodeProofSource {
  name: string;
  code: string;
  inputs?: string[];
}

export interface CodeProofTranslation {
  model?: string; // result == <expression>, ready for proofObligation
  resultFields?: Record<string, string>; // object/array-length returns
  helpers: string[]; // same-file helpers/constants inlined
  subset: string; // honest description of what was translated
}

const subsetText = "simple pure subset (branches, locals, same-file helpers/constants, "
  + "Math.min/max/abs, string length/search; mathematical numbers, no loops, effects, "
  + "imports, async, mutation, or IEEE floating-point edge cases)";

type ValueType = "number" | "string" | "boolean" | "array" | "object" | "unknown";

type Expr =
  | { type: "literal"; value: number | string | boolean }
  | { type: "name"; name: string }
  | { type: "field"; object: Expr; field: string }
  | { type: "call"; name: string; args: Expr[] }
  | { type: "unary"; op: string; value: Expr }
  | { type: "binary"; op: string; left: Expr; right: Expr }
  | { type: "conditional"; condition: Expr; then: Expr; otherwise: Expr }
  | { type: "object"; fields: Record<string, Expr> }
  | { type: "array"; items: Expr[] };

type Stmt =
  | { type: "block"; body: Stmt[] }
  | { type: "return"; value?: Expr }
  | { type: "if"; condition: Expr; then: Stmt; otherwise?: Stmt }
  | { type: "declare"; name: string; value?: Expr; constant: boolean }
  | { type: "assign"; name: string; value: Expr }
  | { type: "switch"; value: Expr; cases: { test?: Expr; body: Stmt[] }[] }
  | { type: "break" }
  | { type: "unsupported"; reason: string };

interface FunctionDecl {
  name: string;
  params: { name: string; fallback?: Expr }[];
  body: Stmt[];
  expression?: Expr; // arrow expression body
  async: boolean;
}

interface Token { kind: "number" | "string" | "name" | "op" | "end"; value: string; line: number }

const operators = [
  "===", "!==", "...", "=>", "++", "--", "+=", "-=", "*=", "/=", "%=", "**",
  "==", "!=", "<=", ">=", "&&", "||", "??", "?.",
  "+", "-", "*", "/", "%", "<", ">", "=", "!", "?", ":", ".", ",", ";",
  "(", ")", "{", "}", "[", "]", "|", "&", "^", "~",
];

function unsupported(reason: string): Error {
  return new Error(`code-body proof does not cover ${reason}; use a stated model with the drift guard, or extract a simple pure function`);
}

// tokenize reads JS/TS tokens, skipping comments. Template literals
// and regexes become marker tokens the parser refuses plainly.
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  let line = 1;
  while (index < source.length) {
    const char = source[index];
    if (char === "\n") { line += 1; index += 1; continue; }
    if (/\s/.test(char)) { index += 1; continue; }
    if (source.startsWith("//", index)) {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      const text = source.slice(index, end < 0 ? source.length : end + 2);
      line += text.split("\n").length - 1;
      index += text.length;
      continue;
    }
    if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(source[index + 1] ?? ""))) {
      const match = /^(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)n?/
        .exec(source.slice(index));
      if (!match) throw unsupported("this number literal");
      if (match[0].endsWith("n")) throw unsupported("bigint literals");
      tokens.push({ kind: "number", value: match[0].replace(/_/g, ""), line });
      index += match[0].length;
      continue;
    }
    if (char === '"' || char === "'") {
      let value = "";
      index += 1;
      while (index < source.length && source[index] !== char) {
        if (source[index] === "\\") {
          const escaped = source[index + 1] ?? "";
          value += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped;
          index += 2;
        } else {
          value += source[index++];
        }
      }
      if (index >= source.length) throw unsupported("an unterminated string");
      index += 1;
      tokens.push({ kind: "string", value, line });
      continue;
    }
    if (char === "`") {
      tokens.push({ kind: "op", value: "`template`", line });
      index += 1;
      while (index < source.length && source[index] !== "`") {
        if (source[index] === "\\") index += 1;
        if (source[index] === "\n") line += 1;
        index += 1;
      }
      index += 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const match = /^[A-Za-z_$][\w$]*/.exec(source.slice(index))!;
      tokens.push({ kind: "name", value: match[0], line });
      index += match[0].length;
      continue;
    }
    const operator = operators.find((candidate) => source.startsWith(candidate, index));
    if (!operator) throw unsupported(`the character "${char}"`);
    tokens.push({ kind: "op", value: operator, line });
    index += operator.length;
  }
  tokens.push({ kind: "end", value: "", line });
  return tokens;
}

// Parser is a small recursive-descent reader for the pure subset.
// Type annotations are skipped, never interpreted as values.
class Parser {
  private at = 0;
  private tokens: Token[];
  constructor(tokens: Token[]) { this.tokens = tokens; }

  peek(offset = 0): Token { return this.tokens[Math.min(this.at + offset, this.tokens.length - 1)]; }
  take(value?: string): Token {
    const token = this.tokens[this.at++];
    if (value !== undefined && token.value !== value) {
      throw unsupported(`"${token.value || "end of code"}" where "${value}" was expected`);
    }
    return token;
  }
  match(value: string): boolean {
    if (this.peek().value !== value) return false;
    this.at += 1;
    return true;
  }
  get done(): boolean { return this.peek().kind === "end"; }

  // skipBalanced consumes one bracketed group starting at the cursor.
  skipBalanced(open: string, close: string): void {
    this.take(open);
    let depth = 1;
    while (depth > 0 && !this.done) {
      const value = this.take().value;
      if (value === open) depth += 1;
      if (value === close) depth -= 1;
    }
  }

  // skipType consumes a type annotation up to a stop token at depth 0.
  skipType(stops: string[]): void {
    let depth = 0;
    while (!this.done) {
      const value = this.peek().value;
      if (depth === 0 && stops.includes(value)) return;
      if (["(", "[", "{"].includes(value)) depth += 1;
      if ([")", "]", "}"].includes(value)) {
        if (depth === 0) return;
        depth -= 1;
      }
      this.at += 1;
    }
  }

  skipGenerics(): void {
    if (this.peek().value !== "<") return;
    let depth = 0;
    do {
      const value = this.take().value;
      if (value === "<") depth += 1;
      if (value === ">") depth -= 1;
      if (value === ">>") depth -= 2;
    } while (depth > 0 && !this.done);
  }

  // parseParams reads "(a: number, b = 1)" or one bare arrow parameter.
  parseParams(): { name: string; fallback?: Expr }[] {
    if (this.peek().kind === "name" && this.peek(1).value === "=>") {
      return [{ name: this.take().value }];
    }
    this.take("(");
    const params: { name: string; fallback?: Expr }[] = [];
    while (this.peek().value !== ")") {
      if (this.peek().value === "...") throw unsupported("rest parameters");
      if (["{", "["].includes(this.peek().value)) throw unsupported("destructured parameters");
      const name = this.take();
      if (name.kind !== "name") throw unsupported("this parameter shape");
      this.match("?");
      if (this.match(":")) this.skipType([",", "=", ")"]);
      const fallback = this.match("=") ? this.parseExpression() : undefined;
      params.push({ name: name.value, fallback });
      if (!this.match(",")) break;
    }
    this.take(")");
    if (new Set(params.map((param) => param.name)).size !== params.length) {
      throw unsupported("duplicate parameter names");
    }
    return params;
  }

  // parseFunctionBody reads an optional return type, then a block or
  // an arrow expression body.
  parseFunctionBody(arrow: boolean): { body: Stmt[]; expression?: Expr } {
    if (this.match(":")) {
      // A "{" right after ":" may be an object return type; skip it
      // when it reads like { field: Type } and a body follows.
      if (this.peek().value === "{" && this.peek(1).kind === "name"
        && [":", "?", ";", ","].includes(this.peek(2).value)) {
        this.skipBalanced("{", "}");
      } else {
        this.skipType(["{", "=>"]);
      }
    }
    if (arrow) {
      this.take("=>");
      if (this.peek().value === "{") return { body: this.parseBlock() };
      return { body: [], expression: this.parseExpression() };
    }
    return { body: this.parseBlock() };
  }

  parseBlock(): Stmt[] {
    this.take("{");
    const body: Stmt[] = [];
    while (this.peek().value !== "}" && !this.done) {
      body.push(...this.parseStatement());
      if (body.length > 200) throw unsupported("a function body over 200 statements");
    }
    this.take("}");
    return body;
  }

  // parseStatement returns a list because one declaration line can
  // declare several locals.
  parseStatement(): Stmt[] {
    const token = this.peek();
    if (token.value === ";") { this.take(); return []; }
    if (token.value === "{") return [{ type: "block", body: this.parseBlock() }];
    if (token.value === "return") {
      this.take();
      const next = this.peek();
      const value = next.line === token.line && ![";", "}"].includes(next.value)
        ? this.parseExpression() : undefined;
      this.match(";");
      return [{ type: "return", value }];
    }
    if (token.value === "if") {
      this.take();
      this.take("(");
      const condition = this.parseExpression();
      this.take(")");
      const then = this.parseStatement();
      const otherwise = this.match("else") ? this.parseStatement() : undefined;
      return [{
        type: "if", condition,
        then: { type: "block", body: then },
        otherwise: otherwise ? { type: "block", body: otherwise } : undefined,
      }];
    }
    if (["const", "let", "var"].includes(token.value)) {
      this.take();
      const declarations: Stmt[] = [];
      for (;;) {
        if (["{", "["].includes(this.peek().value)) throw unsupported("destructuring declarations");
        const name = this.take();
        if (name.kind !== "name") throw unsupported("this declaration shape");
        if (this.match(":")) this.skipType(["=", ",", ";"]);
        const value = this.match("=") ? this.parseExpression() : undefined;
        declarations.push({ type: "declare", name: name.value, value, constant: token.value === "const" });
        if (!this.match(",")) break;
      }
      this.match(";");
      return declarations;
    }
    if (token.value === "switch") {
      this.take();
      this.take("(");
      const value = this.parseExpression();
      this.take(")");
      this.take("{");
      const cases: { test?: Expr; body: Stmt[] }[] = [];
      while (this.peek().value !== "}" && !this.done) {
        let test: Expr | undefined;
        if (this.match("case")) { test = this.parseExpression(); this.take(":"); }
        else if (this.match("default")) { this.take(":"); }
        else throw unsupported("this switch shape");
        const body: Stmt[] = [];
        while (!["case", "default", "}"].includes(this.peek().value) && !this.done) {
          body.push(...this.parseStatement());
        }
        cases.push({ test, body });
      }
      this.take("}");
      return [{ type: "switch", value, cases }];
    }
    if (token.value === "break") { this.take(); this.match(";"); return [{ type: "break" }]; }
    if (["for", "while", "do"].includes(token.value)) {
      throw unsupported("loops (state the result with branches, or use generated cases)");
    }
    if (["try", "throw", "class", "function"].includes(token.value)) {
      throw unsupported(`${token.value} inside a pure function`);
    }
    // Assignment, increment, or a plain expression statement.
    const expression = this.parseExpression();
    this.match(";");
    if (expression.type === "name" && (this as unknown as { assigned?: Expr }).assigned) {
      // parseExpression already folded assignment into a marker call.
    }
    return [expressionStatement(expression)];
  }

  parseExpression(): Expr { return this.parseAssignment(); }

  private parseAssignment(): Expr {
    const left = this.parseConditional();
    const operator = this.peek().value;
    if (["=", "+=", "-=", "*=", "/=", "%="].includes(operator)) {
      this.take();
      const right = this.parseAssignment();
      if (left.type !== "name") throw unsupported("assignment to a field, index, or shared state");
      const value = operator === "=" ? right
        : { type: "binary", op: operator[0], left, right } as Expr;
      return { type: "call", name: "__assign", args: [left, value] };
    }
    return left;
  }

  private parseConditional(): Expr {
    const condition = this.parseNullish();
    if (!this.match("?")) return condition;
    const then = this.parseAssignment();
    this.take(":");
    return { type: "conditional", condition, then, otherwise: this.parseAssignment() };
  }

  private parseNullish(): Expr {
    let left = this.parseOr();
    while (this.peek().value === "??") {
      this.take();
      const right = this.parseOr();
      if (left.type === "literal") throw unsupported("nullish coalescing over a literal");
      left = { type: "call", name: "__nullish", args: [left, right] };
    }
    return left;
  }

  private binaryLevel(next: () => Expr, operators: string[]): Expr {
    let left = next();
    while (operators.includes(this.peek().value)) {
      const op = this.take().value;
      left = { type: "binary", op, left, right: next() };
    }
    return left;
  }

  private parseOr(): Expr { return this.binaryLevel(() => this.parseAnd(), ["||"]); }
  private parseAnd(): Expr { return this.binaryLevel(() => this.parseEquality(), ["&&"]); }
  private parseEquality(): Expr {
    return this.binaryLevel(() => this.parseRelational(), ["===", "!==", "==", "!="]);
  }
  private parseRelational(): Expr {
    let left = this.parseAdditive();
    while (["<", "<=", ">", ">=", "instanceof", "in"].includes(this.peek().value)) {
      const op = this.take().value;
      if (op === "instanceof" || op === "in") throw unsupported(`the ${op} operator`);
      left = { type: "binary", op, left, right: this.parseAdditive() };
    }
    return left;
  }
  private parseAdditive(): Expr { return this.binaryLevel(() => this.parseMultiplicative(), ["+", "-"]); }
  private parseMultiplicative(): Expr {
    let left = this.parseUnary();
    while (["*", "/", "%", "**"].includes(this.peek().value)) {
      const op = this.take().value;
      const right = this.parseUnary();
      if (op === "**") {
        if (right.type !== "literal" || right.value !== 2) {
          throw unsupported("exponents other than squaring");
        }
        left = { type: "binary", op: "*", left, right: left };
      } else {
        left = { type: "binary", op, left, right };
      }
    }
    return left;
  }

  private parseUnary(): Expr {
    const token = this.peek();
    if (["!", "-", "+"].includes(token.value)) {
      this.take();
      const value = this.parseUnary();
      return token.value === "+" ? value : { type: "unary", op: token.value, value };
    }
    if (["++", "--"].includes(token.value)) {
      this.take();
      const target = this.parseUnary();
      if (target.type !== "name") throw unsupported("incrementing a field or index");
      return {
        type: "call", name: "__assign",
        args: [target, { type: "binary", op: token.value === "++" ? "+" : "-", left: target, right: { type: "literal", value: 1 } }],
      };
    }
    if (["await", "yield", "typeof", "void", "delete"].includes(token.value)) {
      throw unsupported(`the ${token.value} operator`);
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let node = this.parsePrimary();
    for (;;) {
      if (this.peek().value === ".") {
        this.take(".");
        const field = this.take();
        if (field.kind !== "name") throw unsupported("this member access");
        node = { type: "field", object: node, field: field.value };
        continue;
      }
      if (this.peek().value === "?.") throw unsupported("optional chaining");
      if (this.peek().value === "[") {
        this.take("[");
        const index = this.parseExpression();
        this.take("]");
        if (index.type === "literal" && typeof index.value === "string") {
          node = { type: "field", object: node, field: index.value };
        } else if (index.type === "literal" && typeof index.value === "number"
          && node.type === "array" && node.items[Number(index.value)]) {
          node = node.items[Number(index.value)];
        } else {
          throw unsupported("indexing with a computed index");
        }
        continue;
      }
      if (this.peek().value === "(") {
        this.take("(");
        const args: Expr[] = [];
        while (this.peek().value !== ")") {
          if (this.peek().value === "...") throw unsupported("spread arguments");
          args.push(this.parseAssignment());
          if (!this.match(",")) break;
        }
        this.take(")");
        node = callExpression(node, args);
        continue;
      }
      if (["++", "--"].includes(this.peek().value)) {
        const operator = this.take().value;
        if (node.type !== "name") throw unsupported("incrementing a field or index");
        node = {
          type: "call", name: "__assign",
          args: [node, { type: "binary", op: operator === "++" ? "+" : "-", left: node, right: { type: "literal", value: 1 } }],
        };
        continue;
      }
      if (this.peek().value === "!" && this.peek(1).value !== "=") {
        this.take(); // TypeScript non-null assertion: no runtime effect.
        continue;
      }
      if (["as", "satisfies"].includes(this.peek().value)) {
        this.take();
        this.skipType([",", ")", ";", "}", "]", "?", ":", "&&", "||",
          "===", "!==", "==", "!=", "<", "<=", ">", ">=", "+", "-", "*", "/", "%"]);
        continue;
      }
      return node;
    }
  }

  private parsePrimary(): Expr {
    const token = this.take();
    if (token.kind === "number") return { type: "literal", value: Number(token.value) };
    if (token.kind === "string") return { type: "literal", value: token.value };
    if (token.value === "(") {
      // Arrow parameters were handled before the body; a parenthesized
      // expression is the only other shape here.
      const node = this.parseExpression();
      this.take(")");
      return node;
    }
    if (token.value === "[") {
      const items: Expr[] = [];
      while (this.peek().value !== "]") {
        if (this.peek().value === "...") throw unsupported("spread elements");
        items.push(this.parseAssignment());
        if (!this.match(",")) break;
      }
      this.take("]");
      return { type: "array", items };
    }
    if (token.value === "{") {
      const fields: Record<string, Expr> = {};
      while (this.peek().value !== "}") {
        if (this.peek().value === "...") throw unsupported("object spread");
        const key = this.take();
        if (!["name", "string"].includes(key.kind)) throw unsupported("computed object keys");
        fields[key.value] = this.match(":")
          ? this.parseAssignment()
          : { type: "name", name: key.value };
        if (!this.match(",")) break;
      }
      this.take("}");
      return { type: "object", fields };
    }
    if (token.kind === "name") {
      if (token.value === "true") return { type: "literal", value: true };
      if (token.value === "false") return { type: "literal", value: false };
      if (["null", "undefined"].includes(token.value)) throw unsupported(`${token.value} results`);
      if (["this", "super", "new", "class", "function", "async"].includes(token.value)) {
        throw unsupported(`${token.value} inside a pure function`);
      }
      return { type: "name", name: token.value };
    }
    if (token.value === "`template`") throw unsupported("template literals");
    throw unsupported(`"${token.value || "end of code"}" in this expression`);
  }

  // skipStatement skips one top-level statement/declaration we do not
  // collect, balancing braces so the next declaration still parses.
  skipStatement(): void {
    let depth = 0;
    while (!this.done) {
      const value = this.peek().value;
      if (depth === 0 && value === ";") { this.take(); return; }
      if (value === "{") depth += 1;
      if (value === "}") {
        depth -= 1;
        this.take();
        if (depth <= 0) { this.match(";"); return; }
        continue;
      }
      this.take();
      if (depth === 0 && ["export", "function", "class", "const", "let", "var"].includes(this.peek().value)) {
        return;
      }
    }
  }
}

// callExpression names a call by its callee path: helper, Math.min,
// name.startsWith. Anything else is refused at evaluation time.
function callExpression(callee: Expr, args: Expr[]): Expr {
  const path = (node: Expr): string | null => node.type === "name" ? node.name
    : node.type === "field" ? (() => {
      const base = path(node.object);
      return base ? `${base}.${node.field}` : null;
    })() : null;
  const name = path(callee);
  if (!name) throw unsupported("calling a computed value or callback");
  return { type: "call", name, args };
}

// expressionStatement turns an assignment marker into a statement;
// any other bare expression (a call for its effect) is refused.
function expressionStatement(expression: Expr): Stmt {
  if (expression.type === "call" && expression.name === "__assign"
    && expression.args[0].type === "name") {
    return { type: "assign", name: expression.args[0].name, value: expression.args[1] };
  }
  return {
    type: "unsupported",
    reason: "an expression statement with no result (a call for its effect)",
  };
}

interface Declarations {
  functions: Map<string, FunctionDecl>;
  constants: Map<string, Expr>;
  imports: Set<string>;
}

// scriptSections extracts Vue <script> contents; other files pass
// through unchanged.
function scriptSections(code: string): string {
  if (!code.includes("<script")) return code;
  const sections = [...code.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1]);
  return sections.length ? sections.join("\n") : code;
}

// parseDeclarations collects top-level functions, constants, and
// imports from one source. Unrelated top-level code is skipped, not
// run: only the named block and what it calls are translated.
function parseDeclarations(code: string): Declarations {
  const parser = new Parser(tokenize(scriptSections(code)));
  const declarations: Declarations = {
    functions: new Map(), constants: new Map(), imports: new Set(),
  };
  let guard = 0;
  while (!parser.done && guard++ < 500) {
    const before = parser.peek().value;
    try {
      parseTopLevel(parser, declarations);
    } catch {
      // A declaration outside the subset must not hide the target:
      // skip it and keep collecting. If it is the target, lookup
      // fails plainly below.
      if (parser.peek().value === before) parser.take();
      parser.skipStatement();
    }
  }
  return declarations;
}

function parseTopLevel(parser: Parser, declarations: Declarations): void {
  while (["export", "default", "declare", "abstract"].includes(parser.peek().value)) {
    parser.take();
  }
  const token = parser.peek();
  if (token.value === "import") {
    parser.take();
    if (parser.peek().kind === "string") { parser.take(); parser.match(";"); return; }
    if (parser.peek().value === "type") parser.take();
    // Collect imported names so using one names the import.
    let depth = 0;
    while (!parser.done && parser.peek().value !== ";") {
      const current = parser.take();
      if (current.value === "{") depth += 1;
      if (current.value === "}") depth -= 1;
      if (current.kind === "name" && !["from", "as"].includes(current.value)) {
        declarations.imports.add(current.value);
      }
      if (depth === 0 && current.kind === "string") break;
    }
    parser.match(";");
    return;
  }
  if (["type", "interface"].includes(token.value)) {
    parser.skipStatement();
    return;
  }
  const async = parser.match("async");
  if (parser.peek().value === "function") {
    parser.take();
    if (parser.peek().value === "*") throw unsupported("generator functions");
    const name = parser.take();
    if (name.kind !== "name") throw unsupported("anonymous functions");
    parser.skipGenerics();
    const params = parser.parseParams();
    const { body, expression } = parser.parseFunctionBody(false);
    declarations.functions.set(name.value, { name: name.value, params, body, expression, async });
    return;
  }
  if (["const", "let", "var"].includes(parser.peek().value)) {
    const constant = parser.take().value === "const";
    for (;;) {
      if (["{", "["].includes(parser.peek().value)) throw unsupported("destructuring declarations");
      const name = parser.take();
      if (name.kind !== "name") throw unsupported("this declaration shape");
      if (parser.match(":")) parser.skipType(["=", ",", ";"]);
      if (parser.match("=")) {
        const valueAsync = parser.match("async");
        const arrowStart = parser.peek();
        const isArrow = (arrowStart.value === "(" || arrowStart.kind === "name")
          && looksLikeArrow(parser);
        if (isArrow) {
          const params = parser.parseParams();
          const { body, expression } = parser.parseFunctionBody(true);
          declarations.functions.set(name.value, {
            name: name.value, params, body, expression, async: async || valueAsync,
          });
        } else if (parser.peek().value === "function") {
          parser.take();
          if (parser.peek().kind === "name") parser.take();
          const params = parser.parseParams();
          const { body, expression } = parser.parseFunctionBody(false);
          declarations.functions.set(name.value, {
            name: name.value, params, body, expression, async: async || valueAsync,
          });
        } else {
          const value = parser.parseExpression();
          if (constant) declarations.constants.set(name.value, value);
        }
      }
      if (!parser.match(",")) break;
    }
    parser.match(";");
    return;
  }
  if (parser.peek().value === "class") {
    parser.take();
    const className = parser.take();
    parser.skipGenerics();
    while (!parser.done && parser.peek().value !== "{") parser.take();
    parser.take("{");
    while (parser.peek().value !== "}" && !parser.done) {
      while (["public", "private", "protected", "static", "readonly", "abstract", "override"]
        .includes(parser.peek().value)) parser.take();
      const memberAsync = parser.match("async");
      const member = parser.peek();
      if (member.value === "}") break;
      if (member.kind === "name" && parser.peek(1).value === "("
        && !["if", "for", "while", "switch", "catch"].includes(member.value)) {
        parser.take();
        parser.skipGenerics();
        const params = parser.parseParams();
        const { body, expression } = parser.parseFunctionBody(false);
        const key = `${className.value}.${member.value}`;
        declarations.functions.set(key, {
          name: key, params, body, expression, async: memberAsync,
        });
      } else {
        parser.skipStatement();
      }
    }
    parser.take("}");
    return;
  }
  // A bare method snippet (member block code): name(params) { ... }
  const methodAsync = async;
  if (token.kind === "name" && parser.peek(1).value === "("
    && !["if", "for", "while", "switch", "catch", "return"].includes(token.value)) {
    parser.take();
    parser.skipGenerics();
    const params = parser.parseParams();
    const { body, expression } = parser.parseFunctionBody(false);
    declarations.functions.set(token.value, {
      name: token.value, params, body, expression, async: methodAsync,
    });
    return;
  }
  parser.skipStatement();
}

// looksLikeArrow peeks past a parameter list for "=>".
function looksLikeArrow(parser: Parser): boolean {
  if (parser.peek().kind === "name") return parser.peek(1).value === "=>";
  if (parser.peek().value !== "(") return false;
  let depth = 0;
  for (let offset = 0; offset < 200; offset += 1) {
    const value = parser.peek(offset).value;
    if (value === "(") depth += 1;
    if (value === ")") {
      depth -= 1;
      if (depth === 0) {
        // Optional return type between ")" and "=>".
        for (let ahead = offset + 1; ahead < offset + 30; ahead += 1) {
          const next = parser.peek(ahead).value;
          if (next === "=>") return true;
          if ([";", ",", "=", "{"].includes(next)) return false;
        }
        return false;
      }
    }
    if (!value) return false;
  }
  return false;
}

// --- symbolic execution ----------------------------------------------

interface Outcome {
  condition: Expr | null; // null = always
  env: Map<string, Expr>;
  flow: "normal" | "return" | "break";
  value?: Expr;
}

interface Context {
  declarations: Declarations;
  domain: DomainSpec;
  helpers: Set<string>;
  depth: number;
}

const literal = (value: number | string | boolean): Expr => ({ type: "literal", value });
const nameExpr = (name: string): Expr => ({ type: "name", name });

function domainType(spec: unknown): ValueType {
  const record = spec && typeof spec === "object" && !Array.isArray(spec)
    ? spec as Record<string, unknown> : null;
  if (!record) return "unknown";
  const type = canonicalDomainType(record.type);
  if (type === "integer" || type === "number" || "min" in record || "max" in record) return "number";
  if (type === "string" || type === "boolean" || type === "array" || type === "object") return type;
  if (Array.isArray(record.values) && record.values.length) {
    const kinds = new Set(record.values.map((value) => typeof value));
    return kinds.size === 1 ? [...kinds][0] as ValueType : "unknown";
  }
  return "unknown";
}

function domainBounds(spec: unknown): { min: number; max: number } | null {
  const record = spec && typeof spec === "object" && !Array.isArray(spec)
    ? spec as Record<string, unknown> : null;
  if (record && typeof record.min === "number" && typeof record.max === "number") {
    return { min: record.min, max: record.max };
  }
  return null;
}

function exprType(node: Expr, env: Map<string, Expr>, context: Context): ValueType {
  switch (node.type) {
    case "literal": return typeof node.value as ValueType;
    case "name":
      if (node.name in context.domain) return domainType(context.domain[node.name]);
      return env.has(node.name) ? exprType(env.get(node.name)!, env, context) : "unknown";
    case "field":
      if (node.field === "length") return "number";
      if (node.object.type === "object" && node.object.fields[node.field]) {
        return exprType(node.object.fields[node.field], env, context);
      }
      if (node.object.type === "name" && node.object.name in context.domain) {
        const spec = context.domain[node.object.name] as Record<string, unknown>;
        const fields = spec?.fields as Record<string, unknown> | undefined;
        return fields?.[node.field] ? domainType(fields[node.field]) : "unknown";
      }
      return "unknown";
    case "call":
      if (["length", "min", "max", "abs"].includes(node.name)) return "number";
      if (["contains", "startsWith", "endsWith"].includes(node.name)) return "boolean";
      return "unknown";
    case "unary": return node.op === "!" ? "boolean" : "number";
    case "binary":
      if (["&&", "||", "==", "!=", "===", "!==", "<", "<=", ">", ">="].includes(node.op)) return "boolean";
      if (node.op === "+" && exprType(node.left, env, context) === "string") return "string";
      return "number";
    case "conditional": {
      const thenType = exprType(node.then, env, context);
      return thenType === exprType(node.otherwise, env, context) ? thenType : "unknown";
    }
    case "object": return "object";
    case "array": return "array";
  }
}

// nonnegative proves an expression cannot be below zero, for the
// JS remainder versus SMT mod distinction.
function nonnegative(node: Expr, env: Map<string, Expr>, context: Context): boolean {
  if (node.type === "literal") return typeof node.value === "number" && node.value >= 0;
  if (node.type === "name") {
    const bounds = domainBounds(context.domain[node.name]);
    if (bounds) return bounds.min >= 0;
    return env.has(node.name) && nonnegative(env.get(node.name)!, env, context);
  }
  if (node.type === "call" && node.name === "abs") return true;
  if (node.type === "call" && node.name === "length") return true;
  if (node.type === "call" && node.name === "max") {
    return node.args.some((arg) => nonnegative(arg, env, context));
  }
  if (node.type === "binary" && ["+", "*"].includes(node.op)) {
    return nonnegative(node.left, env, context) && nonnegative(node.right, env, context);
  }
  if (node.type === "conditional") {
    return nonnegative(node.then, env, context) && nonnegative(node.otherwise, env, context);
  }
  return false;
}

function positive(node: Expr, env: Map<string, Expr>, context: Context): boolean {
  if (node.type === "literal") return typeof node.value === "number" && node.value > 0;
  if (node.type === "name") {
    const bounds = domainBounds(context.domain[node.name]);
    if (bounds) return bounds.min > 0;
    return env.has(node.name) && positive(env.get(node.name)!, env, context);
  }
  if (node.type === "call" && node.name === "max") {
    return node.args.some((arg) => positive(arg, env, context));
  }
  if (node.type === "binary" && ["+", "*"].includes(node.op)) {
    return positive(node.left, env, context) && nonnegative(node.right, env, context)
      || nonnegative(node.left, env, context) && positive(node.right, env, context);
  }
  if (node.type === "conditional") {
    return positive(node.then, env, context) && positive(node.otherwise, env, context);
  }
  return false;
}

function nonzero(node: Expr, env: Map<string, Expr>, context: Context): boolean {
  if (positive(node, env, context)) return true;
  if (node.type === "literal") return typeof node.value === "number" && node.value !== 0;
  if (node.type === "name") {
    const bounds = domainBounds(context.domain[node.name]);
    if (bounds) return bounds.min > 0 || bounds.max < 0;
    return env.has(node.name) && nonzero(env.get(node.name)!, env, context);
  }
  if (node.type === "unary" && node.op === "-") return nonzero(node.value, env, context);
  if (node.type === "call" && node.name === "abs") return nonzero(node.args[0], env, context);
  return false;
}

// evaluate substitutes locals, inlines helpers/constants, and checks
// every operation stays inside the translatable subset.
function evaluate(node: Expr, env: Map<string, Expr>, context: Context): Expr {
  switch (node.type) {
    case "literal": return node;
    case "name": {
      if (env.has(node.name)) return env.get(node.name)!;
      if (node.name in context.domain) return node;
      if (context.declarations.constants.has(node.name)) {
        context.helpers.add(node.name);
        return evaluate(context.declarations.constants.get(node.name)!, new Map(), context);
      }
      if (context.declarations.imports.has(node.name)) {
        throw unsupported(`the imported value ${node.name}`);
      }
      throw unsupported(`the name ${node.name}, which is not an input, local, same-file pure helper, or constant`);
    }
    case "field": {
      if (node.object.type === "name" && node.object.name === "Math") {
        throw unsupported(`Math.${node.field} as a value`);
      }
      const object = evaluate(node.object, env, context);
      if (node.field === "length") {
        const type = exprType(object, env, context);
        if (type !== "string" && type !== "array" && type !== "unknown") {
          throw unsupported(`.length on a ${type}`);
        }
        return { type: "call", name: "length", args: [object] };
      }
      if (object.type === "object") {
        const field = object.fields[node.field];
        if (!field) throw unsupported(`the missing field ${node.field}`);
        return field;
      }
      if (object.type === "name" || object.type === "field") {
        return { type: "field", object, field: node.field };
      }
      throw unsupported(`reading .${node.field} from a computed value`);
    }
    case "object":
      return {
        type: "object",
        fields: Object.fromEntries(Object.entries(node.fields)
          .map(([field, value]) => [field, evaluate(value, env, context)])),
      };
    case "array":
      return { type: "array", items: node.items.map((item) => evaluate(item, env, context)) };
    case "unary": {
      const value = evaluate(node.value, env, context);
      const type = exprType(value, env, context);
      if (node.op === "!" && type !== "boolean" && type !== "unknown") {
        throw unsupported(`! on a ${type} (truthiness is not modelled)`);
      }
      if (node.op === "-" && type !== "number" && type !== "unknown") {
        throw unsupported(`negating a ${type}`);
      }
      return { type: "unary", op: node.op, value };
    }
    case "conditional": {
      const condition = evaluate(node.condition, env, context);
      const type = exprType(condition, env, context);
      if (type !== "boolean" && type !== "unknown") {
        throw unsupported(`a ${type} as a ? : condition (truthiness is not modelled)`);
      }
      if (condition.type === "literal") {
        return evaluate(condition.value ? node.then : node.otherwise, env, context);
      }
      return {
        type: "conditional", condition,
        then: evaluate(node.then, env, context),
        otherwise: evaluate(node.otherwise, env, context),
      };
    }
    case "binary": return evaluateBinary(node, env, context);
    case "call": return evaluateCall(node, env, context);
  }
}

function evaluateBinary(
  node: Extract<Expr, { type: "binary" }>,
  env: Map<string, Expr>,
  context: Context,
): Expr {
  const left = evaluate(node.left, env, context);
  const right = evaluate(node.right, env, context);
  const leftType = exprType(left, env, context);
  const rightType = exprType(right, env, context);
  const op = node.op === "===" ? "==" : node.op === "!==" ? "!=" : node.op;
  if (["&&", "||"].includes(op)) {
    if ([leftType, rightType].some((type) => type !== "boolean" && type !== "unknown")) {
      throw unsupported(`${op} returning a non-boolean value`);
    }
    return { type: "binary", op, left, right };
  }
  if (["==", "!="].includes(op)) {
    if (leftType !== "unknown" && rightType !== "unknown" && leftType !== rightType) {
      // Strict equality across types is simply false in JS/TS.
      return literal(op === "!=");
    }
    if (leftType === "object" || leftType === "array") {
      throw unsupported("comparing whole objects or arrays");
    }
    return { type: "binary", op, left, right };
  }
  if (["<", "<=", ">", ">="].includes(op)) {
    if ([leftType, rightType].some((type) => !["number", "string", "unknown"].includes(type))
      || (leftType !== "unknown" && rightType !== "unknown" && leftType !== rightType)) {
      throw unsupported(`comparing a ${leftType} with a ${rightType}`);
    }
    return { type: "binary", op, left, right };
  }
  if (op === "+" && leftType === "string" && rightType === "string") {
    return { type: "binary", op, left, right };
  }
  if ([leftType, rightType].some((type) => type !== "number" && type !== "unknown")) {
    throw unsupported(`arithmetic on a ${leftType === "number" ? rightType : leftType}`);
  }
  if (op === "/" && !nonzero(right, env, context)) {
    throw unsupported("division by a value that could be zero");
  }
  if (op === "%" && !(positive(right, env, context) && nonnegative(left, env, context))) {
    throw unsupported("% unless the left side is never negative and the right side is positive (JS remainder differs from SMT mod)");
  }
  return { type: "binary", op, left, right };
}

function evaluateCall(
  node: Extract<Expr, { type: "call" }>,
  env: Map<string, Expr>,
  context: Context,
): Expr {
  if (node.name === "__assign") {
    throw unsupported("assignment inside an expression");
  }
  if (node.name === "__nullish") {
    // Domain inputs and locals are always defined in this subset.
    return evaluate(node.args[0], env, context);
  }
  if (node.name.startsWith("Math.")) {
    const method = node.name.slice("Math.".length);
    if (!["min", "max", "abs"].includes(method)) {
      throw unsupported(`Math.${method}()`);
    }
    const args = node.args.map((arg) => evaluate(arg, env, context));
    if (args.some((arg) => !["number", "unknown"].includes(exprType(arg, env, context)))) {
      throw unsupported(`Math.${method}() on a non-number`);
    }
    return { type: "call", name: method, args };
  }
  const method = node.name.split(".").pop() ?? "";
  if (["startsWith", "endsWith", "includes"].includes(method) && node.name.includes(".")) {
    const objectName = node.name.slice(0, -(method.length + 1));
    const object = evaluate(
      objectName.split(".").reduce<Expr>(
        (current, part) => current.type === "name" && current.name === ""
          ? nameExpr(part) : { type: "field", object: current, field: part },
        nameExpr(""),
      ), env, context);
    const args = node.args.map((arg) => evaluate(arg, env, context));
    if (args.length !== 1) throw unsupported(`${method}() with ${args.length} arguments`);
    const name = method === "includes" ? "contains" : method;
    return { type: "call", name, args: [object, args[0]] };
  }
  const helper = context.declarations.functions.get(node.name)
    ?? [...context.declarations.functions.values()]
      .find((candidate) => candidate.name.split(".").pop() === node.name);
  if (!helper) {
    const root = node.name.split(".")[0];
    if (context.declarations.imports.has(root)) {
      throw unsupported(`the imported function ${node.name}()`);
    }
    throw unsupported(`calling ${node.name}(), which is not a same-file pure helper`);
  }
  if (context.depth >= 8) throw unsupported("helper calls nested over 8 deep or recursive helpers");
  context.helpers.add(helper.name);
  const args = node.args.map((arg) => evaluate(arg, env, context));
  return callFunction(helper, args, { ...context, depth: context.depth + 1 });
}

// callFunction symbolically runs one function on argument expressions.
function callFunction(decl: FunctionDecl, args: Expr[], context: Context): Expr {
  if (decl.async) throw unsupported(`the async function ${decl.name}`);
  if (args.length > decl.params.length) {
    throw unsupported(`${decl.name}() called with extra arguments`);
  }
  const env = new Map<string, Expr>();
  decl.params.forEach((param, index) => {
    const value = args[index] ?? (param.fallback
      ? evaluate(param.fallback, env, context) : undefined);
    if (value === undefined) {
      throw unsupported(`${decl.name}() called without ${param.name} and no default`);
    }
    env.set(param.name, value);
  });
  if (decl.expression) return evaluate(decl.expression, env, context);
  const outcomes = executeStatements(decl.body, [{ condition: null, env, flow: "normal" }], context);
  const returns = outcomes.filter((outcome) => outcome.flow === "return");
  if (returns.length !== outcomes.length || returns.length === 0) {
    throw unsupported(`a path through ${decl.name} that returns nothing`);
  }
  return mergeOutcomes(returns);
}

// mergeOutcomes folds branch returns into one conditional expression.
function mergeOutcomes(outcomes: Outcome[]): Expr {
  let merged = outcomes[outcomes.length - 1].value!;
  for (let index = outcomes.length - 2; index >= 0; index -= 1) {
    const outcome = outcomes[index];
    merged = outcome.condition
      ? { type: "conditional", condition: outcome.condition, then: outcome.value!, otherwise: merged }
      : outcome.value!;
  }
  return merged;
}

function andCondition(left: Expr | null, right: Expr): Expr {
  return left ? { type: "binary", op: "&&", left, right } : right;
}

function executeStatements(
  statements: Stmt[],
  outcomes: Outcome[],
  context: Context,
): Outcome[] {
  let current = outcomes;
  for (const statement of statements) {
    const next: Outcome[] = [];
    for (const outcome of current) {
      if (outcome.flow !== "normal") { next.push(outcome); continue; }
      next.push(...executeStatement(statement, outcome, context));
      if (next.length > 64) throw unsupported("over 64 branch paths");
    }
    current = next;
  }
  return current;
}

function executeStatement(statement: Stmt, outcome: Outcome, context: Context): Outcome[] {
  switch (statement.type) {
    case "unsupported":
      throw unsupported(statement.reason);
    case "block":
      return executeStatements(statement.body, [outcome], context);
    case "return":
      if (!statement.value) throw unsupported("returning nothing");
      return [{ ...outcome, flow: "return", value: evaluate(statement.value, outcome.env, context) }];
    case "declare": {
      const env = new Map(outcome.env);
      if (statement.value) env.set(statement.name, evaluate(statement.value, outcome.env, context));
      else env.delete(statement.name);
      return [{ ...outcome, env }];
    }
    case "assign": {
      const env = new Map(outcome.env);
      env.set(statement.name, evaluate(statement.value, outcome.env, context));
      return [{ ...outcome, env }];
    }
    case "break":
      return [{ ...outcome, flow: "break" }];
    case "if": {
      const condition = evaluate(statement.condition, outcome.env, context);
      const type = exprType(condition, outcome.env, context);
      if (type !== "boolean" && type !== "unknown") {
        throw unsupported(`a ${type} as an if condition (truthiness is not modelled)`);
      }
      if (condition.type === "literal") {
        return executeStatement(
          condition.value ? statement.then : statement.otherwise ?? { type: "block", body: [] },
          outcome, context);
      }
      const negated: Expr = { type: "unary", op: "!", value: condition };
      return [
        ...executeStatement(statement.then,
          { ...outcome, condition: andCondition(outcome.condition, condition) }, context),
        ...executeStatement(statement.otherwise ?? { type: "block", body: [] },
          { ...outcome, condition: andCondition(outcome.condition, negated) }, context),
      ];
    }
    case "switch": {
      const value = evaluate(statement.value, outcome.env, context);
      const results: Outcome[] = [];
      let matched: Expr | null = null;
      statement.cases.forEach((switchCase, index) => {
        const condition = switchCase.test
          ? evaluate({ type: "binary", op: "===", left: statement.value, right: switchCase.test },
            outcome.env, context)
          : matched ? { type: "unary", op: "!", value: matched } as Expr : null;
        if (switchCase.test) {
          const equality = evaluate(
            { type: "binary", op: "===", left: statement.value, right: switchCase.test },
            outcome.env, context);
          matched = matched ? { type: "binary", op: "||", left: matched, right: equality } : equality;
        }
        const body = statement.cases.slice(index).flatMap((entry) => entry.body);
        const branch: Outcome = {
          ...outcome,
          condition: condition ? andCondition(outcome.condition, condition) : outcome.condition,
        };
        for (const result of executeStatements(body, [branch], context)) {
          results.push(result.flow === "break" ? { ...result, flow: "normal" } : result);
        }
        void value;
      });
      if (!statement.cases.some((switchCase) => !switchCase.test)) {
        const noMatch: Expr = matched
          ? { type: "unary", op: "!", value: matched } : literal(true);
        results.push({ ...outcome, condition: andCondition(outcome.condition, noMatch) });
      }
      return results;
    }
  }
}

// render writes one symbolic expression in contract syntax.
function render(node: Expr): string {
  switch (node.type) {
    case "literal":
      return typeof node.value === "string" ? JSON.stringify(node.value) : String(node.value);
    case "name": return node.name;
    case "field": return `${render(node.object)}.${node.field}`;
    case "call": return `${node.name}(${node.args.map(render).join(", ")})`;
    case "unary": return `(${node.op}${render(node.value)})`;
    case "binary": return `(${render(node.left)} ${node.op} ${render(node.right)})`;
    case "conditional":
      return `(${render(node.condition)} ? ${render(node.then)} : ${render(node.otherwise)})`;
    case "object":
    case "array":
      throw unsupported("a whole object or array as the result value");
  }
}

// translateCodeBody translates the named block, inlining same-file
// helpers/constants from sources. Throws a plain unsupported reason.
export function translateCodeBody(
  block: CodeProofSource,
  sources: CodeProofSource[] = [],
  domain: DomainSpec = {},
): CodeProofTranslation {
  const declarations: Declarations = {
    functions: new Map(), constants: new Map(), imports: new Set(),
  };
  const merge = (next: Declarations) => {
    for (const [name, decl] of next.functions) declarations.functions.set(name, decl);
    for (const [name, value] of next.constants) declarations.constants.set(name, value);
    for (const name of next.imports) declarations.imports.add(name);
  };
  for (const source of sources) merge(parseDeclarations(source.code));
  merge(parseDeclarations(block.code));
  const shortName = block.name.split(".").pop() ?? block.name;
  const target = declarations.functions.get(block.name)
    ?? [...declarations.functions.values()].find((decl) => decl.name.split(".").pop() === shortName)
    ?? (declarations.functions.size === 1 ? [...declarations.functions.values()][0] : undefined);
  if (!target) {
    throw unsupported(`finding a simple pure function body for ${block.name}`);
  }
  const domainKeys = Object.keys(domain);
  for (const param of target.params) {
    if (domainKeys.length && !(param.name in domain) && !param.fallback) {
      throw unsupported(`the input ${param.name}, which the rule domain does not name`);
    }
  }
  const context: Context = { declarations, domain, helpers: new Set(), depth: 0 };
  const args = target.params.map((param) => nameExpr(param.name));
  const result = callFunction(target, args, context);
  const helpers = [...context.helpers].filter((name) => name !== target.name);
  if (result.type === "object") {
    return {
      resultFields: Object.fromEntries(Object.entries(result.fields)
        .map(([field, value]) => [field, render(value)])),
      helpers, subset: subsetText,
    };
  }
  if (result.type === "array") {
    return {
      resultFields: { length: String(result.items.length) },
      helpers, subset: subsetText,
    };
  }
  if (result.type === "conditional"
    && [result.then, result.otherwise].every((part) => part.type === "object")) {
    const thenFields = (result.then as Extract<Expr, { type: "object" }>).fields;
    const elseFields = (result.otherwise as Extract<Expr, { type: "object" }>).fields;
    if (JSON.stringify(Object.keys(thenFields).sort())
      === JSON.stringify(Object.keys(elseFields).sort())) {
      return {
        resultFields: Object.fromEntries(Object.keys(thenFields).map((field) => [
          field,
          render({
            type: "conditional", condition: result.condition,
            then: thenFields[field], otherwise: elseFields[field],
          }),
        ])),
        helpers, subset: subsetText,
      };
    }
  }
  return { model: `result == ${render(result)}`, helpers, subset: subsetText };
}
