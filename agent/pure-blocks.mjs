// Pure TS/Vue block execution inside the agent container.
//
// Contract rules need to run one function on generated inputs. Plain
// JavaScript blocks already run in the editor registry; TypeScript and
// Vue blocks used to report "not checked" because the browser runner
// cannot parse them. This adapter closes that gap without executing
// the whole project: it finds the one named function in the file text
// sent by the editor, pulls in same-file pure helpers/constants it
// references, transpiles that small slice with the bundled TypeScript
// compiler, and runs a batch of JSON inputs in a Node vm context with
// no console, process, require, fetch, or timers.
//
// Purity is decided statically, before anything runs. Imports (other
// than type-only), Vue reactivity/macros, this/super, async, unknown
// globals, unknown calls, assignments outside fresh local values, and
// mutating methods on inputs or shared state are refused plainly as
// "not checked" reasons. The vm is a second fence, not the proof:
// Node's vm is not a security boundary, which is why this runs in the
// agent container and why the static check is conservative.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const maxTextBytes = 2 * 1024 * 1024;
const maxInputs = 10000;
const maxInputBytes = 4 * 1024 * 1024;
const maxOutputBytes = 1024 * 1024;
const callTimeoutMs = 250;
const batchTimeoutMs = 15000;

const supportedPath = /\.(?:vue|tsx?|jsx?|mts|cts|mjs|cjs)$/i;

// isSecretPath mirrors the language-server refusal.
export function isSecretPath(filePath) {
  const name = path.basename(String(filePath || ""));
  return /^\.env($|\.)/i.test(name) || /\.(pem|key)$/i.test(name) ||
    /^id_(rsa|ed25519|ecdsa)/i.test(name) || /credentials/i.test(name) ||
    name === ".npmrc" || name === ".netrc";
}

// ancestorDirs lists folders from the file up to the project root.
function ancestorDirs(projectDir, filePath) {
  const dirs = [];
  let current = path.dirname(path.join(projectDir, filePath));
  while (true) {
    dirs.push(current);
    if (current === projectDir) break;
    const parent = path.dirname(current);
    if (parent === current || !parent.startsWith(projectDir + path.sep)) break;
    current = parent;
  }
  return dirs;
}

const typescriptCache = new Map();

// loadTypeScript finds the compiler: explicit test path, then the
// bundled global install in the agent image, then a project copy,
// then normal module resolution (the repo's dev install in tests).
// Bundled first on purpose: transpiling should not execute project
// package code when the image already carries a known compiler.
export function loadTypeScript(projectDir, filePath, env = process.env) {
  const candidates = [];
  if (env.CODECELOT_TYPESCRIPT_PATH) candidates.push(env.CODECELOT_TYPESCRIPT_PATH);
  const bundled = env.CODECELOT_LSP_DIR || "/usr/local/lib/node_modules";
  candidates.push(path.join(bundled, "typescript"));
  if (projectDir && filePath) {
    for (const dir of ancestorDirs(projectDir, filePath)) {
      candidates.push(path.join(dir, "node_modules", "typescript"));
    }
  }
  const require = createRequire(import.meta.url);
  for (const candidate of candidates) {
    const entry = candidate.endsWith(".js") ? candidate : path.join(candidate, "lib", "typescript.js");
    if (!existsSync(entry)) continue;
    if (!typescriptCache.has(entry)) {
      try {
        typescriptCache.set(entry, require(entry));
      } catch {
        continue;
      }
    }
    const ts = typescriptCache.get(entry);
    if (ts?.createSourceFile && ts?.transpileModule) {
      return { ts, label: `TypeScript ${ts.version || ""} pure block adapter`.replace(/\s+/g, " ").trim() };
    }
  }
  try {
    const ts = require("typescript");
    if (ts?.createSourceFile) {
      return { ts, label: `TypeScript ${ts.version || ""} pure block adapter`.replace(/\s+/g, " ").trim() };
    }
  } catch { /* unavailable below */ }
  return null;
}

// scriptSections extracts Vue <script> contents. Plain TS/JS files
// are one section. Returns [{ text, lang }] or null for a Vue file
// with no script at all.
export function scriptSections(filePath, text) {
  if (!/\.vue$/i.test(filePath)) return [{ text, lang: "" }];
  const sections = [];
  for (const match of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const lang = match[1].match(/\blang\s*=\s*["']([^"']+)["']/i)?.[1] ?? "";
    sections.push({ text: match[2], lang: lang.toLowerCase() });
  }
  return sections.length ? sections : null;
}

function scriptKindFor(ts, filePath, lang) {
  if (lang === "tsx" || /\.tsx$/i.test(filePath)) return ts.ScriptKind.TSX;
  if (lang === "jsx" || /\.jsx$/i.test(filePath)) return ts.ScriptKind.JSX;
  if (lang === "js" || lang === "javascript" || /\.(?:js|mjs|cjs)$/i.test(filePath)) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

const allowedGlobals = new Set([
  "Math", "Number", "String", "Boolean", "Array", "Object", "JSON",
  "Set", "Map", "RegExp", "Error", "TypeError", "RangeError",
  "undefined", "NaN", "Infinity", "parseInt", "parseFloat",
  "isNaN", "isFinite", "encodeURIComponent", "decodeURIComponent",
  "encodeURI", "decodeURI", "structuredClone",
]);

const forbiddenGlobals = new Set([
  "fetch", "console", "process", "require", "module", "exports",
  "globalThis", "window", "document", "localStorage", "sessionStorage",
  "navigator", "location", "history", "setTimeout", "setInterval",
  "setImmediate", "clearTimeout", "clearInterval", "queueMicrotask",
  "Promise", "Date", "performance", "crypto", "eval", "Function",
  "Proxy", "Reflect", "WeakRef", "FinalizationRegistry",
  "XMLHttpRequest", "WebSocket", "Worker", "alert", "confirm", "prompt",
  "defineProps", "defineEmits", "defineModel", "defineOptions",
  "defineExpose", "defineSlots", "ref", "reactive", "computed",
  "watch", "watchEffect", "onMounted", "onUnmounted", "onUpdated",
  "onBeforeMount", "onBeforeUnmount", "nextTick", "useAttrs",
  "useSlots", "useRoute", "useRouter", "useStore", "inject", "provide",
  "arguments",
]);

// Member calls a pure function may make. Anything else (api.get,
// store.commit, element.focus) is a side effect or unknown code.
const allowedMethods = new Set([
  "map", "filter", "reduce", "reduceRight", "slice", "concat",
  "includes", "indexOf", "lastIndexOf", "join", "flat", "flatMap",
  "find", "findIndex", "findLast", "findLastIndex", "some", "every",
  "at", "keys", "values", "entries", "toSorted", "toReversed",
  "toSpliced", "with", "split", "trim", "trimStart", "trimEnd",
  "toLowerCase", "toUpperCase", "replace", "replaceAll", "startsWith",
  "endsWith", "padStart", "padEnd", "repeat", "substring", "substr",
  "charAt", "charCodeAt", "codePointAt", "normalize", "match",
  "matchAll", "search", "toString", "toFixed", "toPrecision",
  "toExponential", "valueOf", "has", "get", "test", "exec",
  "isArray", "from", "of", "isInteger", "isNaN", "isFinite",
  "parseInt", "parseFloat", "parse", "stringify", "assign",
  "fromEntries", "hasOwn", "abs", "ceil", "floor", "round", "trunc",
  "min", "max", "pow", "sqrt", "cbrt", "sign", "hypot", "log",
  "log2", "log10", "exp", "sin", "cos", "tan", "asin", "acos",
  "atan", "atan2", "sinh", "cosh", "tanh", "random",
]);

// Mutating methods: only on a fresh local value (array literal,
// spread copy, slice/map/filter result), never on an input or shared
// top-level state. Math.random is refused separately below.
const mutatingMethods = new Set([
  "push", "pop", "shift", "unshift", "splice", "sort", "reverse",
  "fill", "copyWithin", "set", "add", "delete", "clear",
]);

const allowedConstructors = new Set([
  "Set", "Map", "Array", "Object", "RegExp", "Error", "TypeError",
  "RangeError", "String", "Number", "Boolean",
]);

class PureRefusal extends Error {}

// bindingNames collects names a binding pattern declares.
function bindingNames(ts, nameNode, out = []) {
  if (ts.isIdentifier(nameNode)) out.push(nameNode.text);
  else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const element of nameNode.elements) {
      if (ts.isBindingElement(element)) bindingNames(ts, element.name, out);
    }
  }
  return out;
}

// isFreshValue reports whether an initializer creates a new local
// container the function may mutate without touching its inputs.
function isFreshValue(ts, node) {
  if (!node) return false;
  if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) return true;
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    if (ts.isPropertyAccessExpression(callee)) {
      return ["slice", "map", "filter", "concat", "flat", "flatMap", "split", "from", "of"]
        .includes(callee.name.text);
    }
    if (ts.isIdentifier(callee)) return callee.text === "structuredClone";
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
    return ["Set", "Map", "Array", "Object"].includes(node.expression.text);
  }
  return false;
}

// collectLocals gathers names declared directly in one function body
// (not nested functions), with fresh-container flags for mutation.
function collectLocals(ts, body) {
  const locals = new Map(); // name -> fresh boolean
  const visit = (node) => {
    if (node !== body && (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)
      || ts.isArrowFunction(node) || ts.isMethodDeclaration(node)
      || ts.isClassDeclaration(node) || ts.isClassExpression(node))) {
      if (node.name && ts.isIdentifier(node.name)) locals.set(node.name.text, false);
      return;
    }
    if (ts.isVariableDeclaration(node)) {
      for (const name of bindingNames(ts, node.name)) {
        locals.set(name, isFreshValue(ts, node.initializer));
      }
    }
    if (ts.isCatchClause(node) && node.variableDeclaration) {
      for (const name of bindingNames(ts, node.variableDeclaration.name)) {
        locals.set(name, false);
      }
    }
    ts.forEachChild(node, visit);
  };
  if (body) visit(body);
  return locals;
}

// rootIdentifier walks a.b.c / a[i] down to the root name.
function rootIdentifier(ts, node) {
  let current = node;
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    current = current.expression;
  }
  return ts.isIdentifier(current) ? current.text : "";
}

// analyzePure walks one declaration and throws PureRefusal with a
// plain reason when it is not a pure value function. context names
// the top-level declarations available (helpers/constants), imported
// value names, and the target name for messages.
function analyzePure(ts, node, context) {
  const scopes = []; // Map name -> fresh
  const inScope = (name) => scopes.some((scope) => scope.has(name));
  const scopeFresh = (name) => scopes.some((scope) => scope.get(name) === true);

  const refuse = (reason) => { throw new PureRefusal(reason); };

  const visitFunction = (fn) => {
    if (fn.asteriskToken) refuse("generator blocks are not pure-checked");
    if (fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)) {
      refuse("async blocks are not pure-checked; contract cases need a plain return value");
    }
    const scope = new Map();
    for (const parameter of fn.parameters ?? []) {
      for (const name of bindingNames(ts, parameter.name)) scope.set(name, false);
    }
    if (fn.name && ts.isIdentifier(fn.name)) scope.set(fn.name.text, false);
    for (const [name, fresh] of collectLocals(ts, fn.body)) scope.set(name, fresh);
    scopes.push(scope);
    for (const parameter of fn.parameters ?? []) {
      if (parameter.initializer) visit(parameter.initializer);
    }
    if (fn.body) visit(fn.body);
    scopes.pop();
  };

  const visit = (current) => {
    if (!current) return;
    // Type-only syntax never runs; skip it whole.
    if (ts.isTypeNode(current) || ts.isTypeAliasDeclaration(current)
      || ts.isInterfaceDeclaration(current) || ts.isTypeParameterDeclaration(current)) return;
    if (ts.isFunctionDeclaration(current) || ts.isFunctionExpression(current)
      || ts.isArrowFunction(current) || ts.isMethodDeclaration(current)
      || ts.isGetAccessorDeclaration(current) || ts.isSetAccessorDeclaration(current)) {
      visitFunction(current);
      return;
    }
    if (ts.isClassDeclaration(current) || ts.isClassExpression(current)) {
      refuse("class blocks are not pure-checked; rule one pure method or function instead");
    }
    if (ts.isAwaitExpression(current) || ts.isYieldExpression(current)) {
      refuse("async blocks are not pure-checked; contract cases need a plain return value");
    }
    if (current.kind === ts.SyntaxKind.ThisKeyword || current.kind === ts.SyntaxKind.SuperKeyword) {
      refuse("the block uses this/super (component or class state), so it is not a pure function of its inputs");
    }
    if (ts.isImportDeclaration(current) || ts.isExportDeclaration(current)
      || ts.isExportAssignment(current)) {
      refuse("imports and re-exports are not loaded by the pure adapter");
    }
    if (ts.isJsxElement(current) || ts.isJsxSelfClosingElement(current)
      || ts.isJsxFragment(current)) {
      refuse("JSX results are not pure-checked; rule the value logic behind the markup instead");
    }
    if (ts.isTaggedTemplateExpression(current)) {
      refuse("tagged templates call unknown code, so the block is not pure-checked");
    }
    if (ts.isDeleteExpression(current)) {
      refuse("delete mutates its object, so the block is not pure-checked");
    }
    if (ts.isMetaProperty(current)) {
      refuse("import.meta is not available to pure-checked blocks");
    }
    if (ts.isDecorator(current)) {
      refuse("decorators call unknown code, so the block is not pure-checked");
    }

    if (ts.isIdentifier(current)) {
      const name = current.text;
      const parent = current.parent;
      // Property names, declaration names, and labels are not reads.
      if (parent && ((ts.isPropertyAccessExpression(parent) && parent.name === current)
        || (ts.isPropertyAssignment(parent) && parent.name === current)
        || (ts.isMethodDeclaration(parent) && parent.name === current)
        || (ts.isVariableDeclaration(parent) && parent.name === current)
        || (ts.isFunctionDeclaration(parent) && parent.name === current)
        || (ts.isParameter(parent) && parent.name === current)
        || (ts.isBindingElement(parent) && parent.name === current)
        || (ts.isLabeledStatement(parent) && parent.label === current)
        || ts.isBreakOrContinueStatement(parent))) return;
      if (inScope(name) || context.declarations.has(name)) return;
      if (context.imports.has(name)) {
        refuse(`the block uses imported "${name}" from "${context.imports.get(name)}"; the pure adapter does not load imports, so move the pure logic into this file or rule the imported block in its own file`);
      }
      if (name === "random" && parent && ts.isPropertyAccessExpression(parent)) return;
      if (allowedGlobals.has(name)) return;
      if (forbiddenGlobals.has(name)) {
        refuse(`the block uses ${name}, which is a side effect or outside state, so it is not a pure function of its inputs`);
      }
      refuse(`the block uses "${name}", which is not an input, a same-file pure helper, or an allowed built-in, so it is not pure-checked`);
    }

    if (ts.isPropertyAccessExpression(current)
      && ["__proto__", "prototype", "constructor"].includes(current.name.text)) {
      refuse(`the block reads .${current.name.text}, which can escape the pure value world`);
    }

    if (ts.isBinaryExpression(current)
      && current.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
      && current.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      const left = current.left;
      if (ts.isIdentifier(left)) {
        if (!inScope(left.text)) {
          refuse(`the block assigns to "${left.text}" outside its own locals, so it changes shared state`);
        }
      } else if (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) {
        const root = rootIdentifier(ts, left);
        if (!root || !scopeFresh(root)) {
          refuse("the block assigns into an object or list it did not create locally, so it can mutate its inputs or shared state");
        }
      } else {
        refuse("the block assigns through a pattern the pure adapter cannot prove local");
      }
    }
    if (ts.isPrefixUnaryExpression(current) || ts.isPostfixUnaryExpression(current)) {
      if (current.operator === ts.SyntaxKind.PlusPlusToken
        || current.operator === ts.SyntaxKind.MinusMinusToken) {
        const operand = current.operand;
        if (ts.isIdentifier(operand)) {
          if (!inScope(operand.text)) {
            refuse(`the block changes "${operand.text}" outside its own locals, so it changes shared state`);
          }
        } else {
          const root = rootIdentifier(ts, operand);
          if (!root || !scopeFresh(root)) {
            refuse("the block increments a value it did not create locally, so it can mutate its inputs or shared state");
          }
        }
      }
    }

    if (ts.isCallExpression(current)) {
      const callee = current.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        refuse("dynamic import() is not loaded by the pure adapter");
      }
      if (ts.isIdentifier(callee)) {
        const name = callee.text;
        if (!inScope(name) && !context.declarations.has(name)
          && !allowedGlobals.has(name)) {
          if (context.imports.has(name)) {
            refuse(`the block calls imported "${name}" from "${context.imports.get(name)}"; the pure adapter does not load imports`);
          }
          if (forbiddenGlobals.has(name)) {
            refuse(`the block calls ${name}(), which is a side effect, so it is not a pure function of its inputs`);
          }
          refuse(`the block calls "${name}()", which is not a same-file pure helper or an allowed built-in`);
        }
        // A parameter used as a callback is unknown code.
        if (inScope(name) && !context.declarations.has(name)
          && scopes.length && [...scopes[scopes.length - 1].keys()].includes(name)
          && context.parameters?.has(name)) {
          refuse(`the block calls its "${name}" parameter as a callback; unknown callbacks are not pure-checked`);
        }
      } else if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const root = rootIdentifier(ts, callee.expression);
        if (root === "Math" && method === "random") {
          refuse("the block uses Math.random, so generated cases would not be repeatable");
        }
        if (root && context.imports.has(root)) {
          refuse(`the block calls ${root}.${method}() on an import from "${context.imports.get(root)}"; the pure adapter does not load imports`);
        }
        if (mutatingMethods.has(method)) {
          const receiver = callee.expression;
          const freshReceiver = isFreshValue(ts, receiver)
            || (ts.isIdentifier(receiver) && scopeFresh(receiver.text));
          if (!freshReceiver) {
            refuse(`the block calls .${method}() on a value it did not create locally, so it can mutate its inputs or shared state`);
          }
        } else if (!allowedMethods.has(method)) {
          refuse(`the block calls .${method}(), which is not on the pure method list, so it is not pure-checked`);
        }
        if (root && !inScope(root) && !context.declarations.has(root)
          && !allowedGlobals.has(root)) {
          refuse(`the block calls a method on "${root}", which is not an input, a same-file pure helper, or an allowed built-in`);
        }
      } else {
        refuse("the block calls a computed value the pure adapter cannot prove pure");
      }
    }

    if (ts.isNewExpression(current)) {
      const callee = current.expression;
      if (!ts.isIdentifier(callee) || !allowedConstructors.has(callee.text)) {
        refuse("the block constructs an object with new, which is not pure-checked except for Set/Map/Array/Object/RegExp/Error");
      }
    }

    ts.forEachChild(current, visit);
  };

  visit(node);
}

// referencedNames lists free identifier reads in one declaration, for
// the dependency closure. Property/declaration names do not count,
// and names bound inside the declaration (parameters, locals) shadow
// same-named top-level state: a nextPage(page) parameter must not
// pull in the component's page ref.
function referencedNames(ts, node) {
  const bound = new Set();
  const collectBound = (current) => {
    if (!current || ts.isTypeNode(current)) return;
    if (ts.isParameter(current) || ts.isVariableDeclaration(current)) {
      for (const name of bindingNames(ts, current.name)) bound.add(name);
    }
    if ((ts.isFunctionDeclaration(current) || ts.isFunctionExpression(current)
      || ts.isClassDeclaration(current) || ts.isClassExpression(current))
      && current.name && ts.isIdentifier(current.name)) {
      bound.add(current.name.text);
    }
    if (ts.isCatchClause(current) && current.variableDeclaration) {
      for (const name of bindingNames(ts, current.variableDeclaration.name)) bound.add(name);
    }
    ts.forEachChild(current, collectBound);
  };
  collectBound(node);
  const names = new Set();
  const visit = (current) => {
    if (!current) return;
    if (ts.isTypeNode(current) || ts.isTypeAliasDeclaration(current)
      || ts.isInterfaceDeclaration(current)) return;
    if (ts.isIdentifier(current)) {
      const parent = current.parent;
      if (parent && ((ts.isPropertyAccessExpression(parent) && parent.name === current)
        || (ts.isPropertyAssignment(parent) && parent.name === current)
        || (ts.isMethodDeclaration(parent) && parent.name === current)
        || (ts.isVariableDeclaration(parent) && parent.name === current)
        || (ts.isFunctionDeclaration(parent) && parent.name === current)
        || (ts.isParameter(parent) && parent.name === current)
        || (ts.isBindingElement(parent) && parent.name === current))) return;
      if (!bound.has(current.text)) names.add(current.text);
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return names;
}

// declarationText is one top-level declaration's source without its
// export modifiers, ready to concatenate and transpile.
function declarationText(ts, sourceFile, node) {
  let text = node.getText(sourceFile);
  text = text.replace(/^\s*export\s+default\s+/, "");
  text = text.replace(/^\s*export\s+/, "");
  if (!text.trimEnd().endsWith(";") && !text.trimEnd().endsWith("}")) text += ";";
  return text;
}

// collectDeclarations indexes one script section: top-level functions,
// variables, classes (for methods), and imported value names.
function collectDeclarations(ts, sourceFile) {
  const declarations = new Map();
  const imports = new Map();
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      const source = ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text : "";
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) continue;
      if (clause.name) imports.set(clause.name.text, source);
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        imports.set(bindings.name.text, source);
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (!element.isTypeOnly) imports.set(element.name.text, source);
        }
      }
      continue;
    }
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement))
      && statement.name) {
      declarations.set(statement.name.text, { node: statement, sourceFile });
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        for (const name of bindingNames(ts, declaration.name)) {
          declarations.set(name, { node: statement, declaration, sourceFile });
        }
      }
    }
  }
  return { declarations, imports };
}

// targetFromSnippet parses the editor's block code when the whole-file
// search misses: an Options API method entry, a class member, or a
// plain function/arrow. Returns { text, parameters } or null.
function targetFromSnippet(ts, blockName, code, scriptKind) {
  const shortName = blockName.split(".").pop();
  const attempts = [
    { wrap: (text) => text, pick: (file) => file.statements[0] },
    { wrap: (text) => `class __CodecelotPure { ${text} }`, pick: (file) => file.statements[0]?.members?.[0] },
    { wrap: (text) => `const __CodecelotPure = { ${text} };`, pick: (file) => file.statements[0]?.declarationList?.declarations?.[0]?.initializer?.properties?.[0] },
  ];
  for (const attempt of attempts) {
    const wrapped = attempt.wrap(code);
    const file = ts.createSourceFile("block.ts", wrapped, ts.ScriptTarget.Latest, true, scriptKind);
    if (file.parseDiagnostics?.length) continue;
    const node = attempt.pick(file);
    if (!node) continue;
    if (ts.isFunctionDeclaration(node) || ts.isVariableStatement(node)) {
      return { node, sourceFile: file, text: declarationText(ts, file, node), parameters: null };
    }
    if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node)) {
      const parameters = node.parameters.map((parameter) => parameter.getText(file)).join(", ");
      const body = node.body ? node.body.getText(file) : "{}";
      return {
        node, sourceFile: file,
        text: `function ${shortName}(${parameters}) ${body}`,
        parameters: node.parameters.flatMap((parameter) => bindingNames(ts, parameter.name)),
      };
    }
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const initializer = ts.isPropertyAssignment(node) ? node.initializer : null;
      if (initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))) {
        return {
          node: initializer, sourceFile: file,
          text: `const ${shortName} = ${initializer.getText(file)};`,
          parameters: initializer.parameters.flatMap((parameter) => bindingNames(ts, parameter.name)),
        };
      }
    }
  }
  return null;
}

// compilePureBlock finds, purity-checks, and transpiles one block.
// Returns { script, targetName, label } or throws PureRefusal with
// the plain not-checked reason.
export function compilePureBlock(ts, filePath, text, block) {
  const sections = scriptSections(filePath, text);
  if (!sections) {
    throw new PureRefusal(`${filePath} has no <script> section, so there is no pure block to run`);
  }
  const declarations = new Map();
  const imports = new Map();
  const sourceFiles = [];
  for (const section of sections) {
    const sourceFile = ts.createSourceFile(
      filePath, section.text, ts.ScriptTarget.Latest, true,
      scriptKindFor(ts, filePath, section.lang),
    );
    if (sourceFile.parseDiagnostics?.length) {
      const first = sourceFile.parseDiagnostics[0];
      const message = ts.flattenDiagnosticMessageText(first.messageText, " ");
      throw new PureRefusal(`${filePath} does not parse for the pure adapter: ${message}`);
    }
    sourceFiles.push(sourceFile);
    const collected = collectDeclarations(ts, sourceFile);
    for (const [name, entry] of collected.declarations) declarations.set(name, entry);
    for (const [name, source] of collected.imports) imports.set(name, source);
  }

  const blockName = String(block?.blockName || "");
  const shortName = blockName.split(".").pop();
  let target = null;
  let targetParameters = null;

  if (blockName.includes(".")) {
    const [className, memberName] = blockName.split(".", 2);
    const classEntry = declarations.get(className);
    const member = classEntry && ts.isClassDeclaration(classEntry.node)
      ? classEntry.node.members.find((entry) =>
          (ts.isMethodDeclaration(entry) || ts.isGetAccessorDeclaration(entry))
          && entry.name && ts.isIdentifier(entry.name) && entry.name.text === memberName)
      : null;
    if (member) {
      if (member.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)) {
        const parameters = member.parameters.map((parameter) =>
          parameter.getText(classEntry.sourceFile)).join(", ");
        const body = member.body ? member.body.getText(classEntry.sourceFile) : "{}";
        target = {
          node: member, sourceFile: classEntry.sourceFile,
          text: `function ${memberName}(${parameters}) ${body}`,
        };
        targetParameters = member.parameters.flatMap((parameter) => bindingNames(ts, parameter.name));
      } else {
        throw new PureRefusal(`${blockName} is an instance method; it needs class state (this), so it is not a pure function of its inputs`);
      }
    }
  }
  if (!target) {
    const entry = declarations.get(shortName);
    if (entry) {
      if (ts.isClassDeclaration(entry.node)) {
        throw new PureRefusal(`${shortName} is a class; rule one pure method or function instead`);
      }
      const initializer = entry.declaration?.initializer;
      if (initializer && ts.isCallExpression(initializer)
        && ts.isIdentifier(initializer.expression)
        && ["computed", "ref", "reactive"].includes(initializer.expression.text)) {
        throw new PureRefusal(`${shortName} is Vue reactive state (${initializer.expression.text}), not a pure function of its inputs`);
      }
      target = {
        node: entry.node, sourceFile: entry.sourceFile,
        text: declarationText(ts, entry.sourceFile, entry.node),
      };
      const fn = ts.isFunctionDeclaration(entry.node) ? entry.node
        : initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
          ? initializer : null;
      if (!fn) {
        throw new PureRefusal(`${shortName} is data, not a function; contract rules run pure functions`);
      }
      targetParameters = fn.parameters.flatMap((parameter) => bindingNames(ts, parameter.name));
    }
  }
  if (!target && block?.code) {
    const snippet = targetFromSnippet(
      ts, blockName, String(block.code),
      scriptKindFor(ts, filePath, sections[0]?.lang ?? ""),
    );
    if (snippet) {
      target = snippet;
      targetParameters = snippet.parameters;
    }
  }
  if (!target) {
    throw new PureRefusal(`block ${blockName || "(unnamed)"} was not found as a top-level function in ${filePath}`);
  }

  // Dependency closure: same-file helpers/constants the target (and
  // they) reference, in dependency order. Imported or unknown names
  // are refused by analyzePure with the exact name.
  const context = {
    declarations, imports,
    parameters: new Set(targetParameters ?? block?.inputs ?? []),
  };
  analyzePure(ts, target.node, context);
  const included = [];
  const includedNames = new Set([shortName]);
  const visitDependency = (name, stack) => {
    if (includedNames.has(name)) return;
    const entry = declarations.get(name);
    if (!entry) return; // analyzePure already refused unknown/imported reads
    if (stack.includes(name)) return; // recursion among helpers is fine
    if (ts.isClassDeclaration(entry.node)) {
      throw new PureRefusal(`the block uses class ${name}, which is not pure-checked`);
    }
    analyzePure(ts, entry.node, { declarations, imports, parameters: new Set() });
    for (const referenced of referencedNames(ts, entry.node)) {
      visitDependency(referenced, [...stack, name]);
    }
    includedNames.add(name);
    included.push(declarationText(ts, entry.sourceFile, entry.node));
  };
  for (const referenced of referencedNames(ts, target.node)) {
    visitDependency(referenced, [shortName]);
  }

  const source = [...included, target.text].join("\n");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.None,
      removeComments: true,
    },
    reportDiagnostics: true,
    fileName: filePath,
  });
  const errors = (transpiled.diagnostics ?? [])
    .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
  if (errors.length) {
    const message = ts.flattenDiagnosticMessageText(errors[0].messageText, " ");
    throw new PureRefusal(`the pure block does not transpile: ${message}`);
  }
  const wrapper = `"use strict";\n${transpiled.outputText}\n;globalThis.__codecelotResult = (() => {
    const __value = ${shortName}(...JSON.parse(globalThis.__codecelotArgs));
    if (__value && typeof __value.then === "function") {
      throw new Error("async pure blocks are not checked");
    }
    return JSON.stringify(
      __value === undefined ? { __undefined: true } : { value: __value },
      (key, entry) => {
        if (typeof entry === "function" || typeof entry === "symbol" || typeof entry === "bigint") {
          throw new Error("pure block returned a non-JSON value; contract results must be plain data");
        }
        return entry;
      },
    );
  })();`;
  let script;
  try {
    script = new vm.Script(wrapper, { filename: filePath });
  } catch (error) {
    throw new PureRefusal(`the pure block does not compile after transpiling: ${error.message}`);
  }
  return { script, targetName: shortName };
}

// argumentsFor mirrors the editor registry: named fields map onto
// parameters, a generic single parameter receives the whole object,
// an array spreads over several parameters.
export function argumentsFor(parameters, input, blockName) {
  if (!parameters.length) return [];
  if (Array.isArray(input) && parameters.length > 1) return input;
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const matching = parameters.filter((name) => name in input);
    if (matching.length) return parameters.map((name) => input[name]);
    if (parameters.length === 1 && ["input", "data", "options", "props"].includes(parameters[0])) {
      return [input];
    }
    return parameters.map(() => undefined);
  }
  return [input];
}

// PureBlockRunner is the sidecar endpoint: one block, a batch of
// inputs, one result per input. Unavailable (impure, imports, no
// compiler, agent down at the proxy) is a reason, never a pass.
export class PureBlockRunner {
  constructor({ workspaceRoot, projectDirFor, childEnv, env = process.env }) {
    this.workspaceRoot = workspaceRoot;
    this.projectDirFor = projectDirFor;
    this.childEnv = childEnv;
    this.env = env;
  }

  async handle(body) {
    const project = String(body?.project || "");
    const block = body?.block ?? {};
    const filePath = String(block.file || "");
    const text = typeof block.text === "string" ? block.text : "";
    const inputs = Array.isArray(body?.inputs) ? body.inputs : null;
    const unavailable = (reason) => ({ available: false, reason, results: [] });
    let projectDir;
    try {
      projectDir = this.projectDirFor(project);
    } catch (error) {
      return unavailable(error.message);
    }
    if (!supportedPath.test(filePath)) {
      return unavailable(`pure block checks run TypeScript, JavaScript, and Vue files, not ${path.basename(filePath || "this file")}`);
    }
    if (isSecretPath(filePath)) return unavailable("pure block checks stay off secret files");
    const absolutePath = path.resolve(projectDir, filePath);
    let realProject = projectDir;
    try { realProject = realpathSync(projectDir); } catch { /* projectDirFor checked */ }
    if (absolutePath !== realProject && !absolutePath.startsWith(realProject + path.sep)) {
      return unavailable("pure block checks stay inside the project folder");
    }
    if (!text) return unavailable("no file text was sent for the pure block");
    if (Buffer.byteLength(text, "utf8") > maxTextBytes) {
      return unavailable("the file is too large for a pure block check (2 MiB cap)");
    }
    if (!inputs) return unavailable("pure block checks need an inputs list");
    if (inputs.length > maxInputs) {
      return unavailable(`pure block checks run at most ${maxInputs} inputs per batch`);
    }
    let inputsBytes = 0;
    try {
      inputsBytes = Buffer.byteLength(JSON.stringify(inputs), "utf8");
    } catch {
      return unavailable("pure block inputs must be JSON values");
    }
    if (inputsBytes > maxInputBytes) {
      return unavailable("pure block inputs are too large for one batch (4 MiB cap)");
    }
    const loaded = loadTypeScript(projectDir, filePath, this.env);
    if (!loaded) {
      return unavailable("no TypeScript compiler found in the agent image or project; rebuild the agent container (docker compose --profile agent up --build)");
    }
    let compiled;
    try {
      compiled = compilePureBlock(loaded.ts, filePath, text, block);
    } catch (error) {
      if (error instanceof PureRefusal) return unavailable(error.message);
      return unavailable(`pure block check could not prepare ${block.blockName || "the block"}: ${error.message}`);
    }
    const parameters = Array.isArray(block.inputs)
      ? block.inputs.filter((name) => typeof name === "string") : [];
    const results = [];
    const started = Date.now();
    for (const input of inputs) {
      if (Date.now() - started > batchTimeoutMs) {
        results.push({ ok: false, error: "pure block batch timed out" });
        continue;
      }
      const args = argumentsFor(parameters, input, block.blockName);
      const context = vm.createContext(Object.create(null), {
        codeGeneration: { strings: false, wasm: false },
      });
      context.__codecelotArgs = JSON.stringify(args);
      try {
        compiled.script.runInContext(context, { timeout: callTimeoutMs });
        const raw = String(context.__codecelotResult ?? "");
        if (raw.length > maxOutputBytes) {
          results.push({ ok: false, error: "pure block result is too large (1 MiB cap)" });
          continue;
        }
        const parsed = JSON.parse(raw);
        results.push({ ok: true, output: parsed.__undefined ? undefined : parsed.value });
      } catch (error) {
        const message = String(error?.message || error);
        results.push({
          ok: false,
          error: /timed out/i.test(message)
            ? `pure block timed out after ${callTimeoutMs} ms on one input`
            : message.slice(0, 500),
        });
      }
    }
    return { available: true, server: loaded.label, results };
  }
}
