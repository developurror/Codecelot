// Editor helpers: syntax highlighting, linting on save, shortcut bindings,
// and line operations. Pure text in, text out — no React, no dependencies.

import { parseBlocks } from "./blocks.ts";

export interface Token {
  text: string;
  className: string;
  match?: boolean;
  currentMatch?: boolean;
  peekHover?: boolean;
}

const keywords = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue",
  "default", "delete", "do", "else", "export", "extends", "false", "finally",
  "for", "from", "function", "if", "import", "in", "instanceof", "let", "new",
  "null", "of", "return", "static", "super", "switch", "this", "throw", "true",
  "try", "typeof", "undefined", "var", "void", "while", "yield",
]);

const cppKeywords = new Set([
  "alignas", "alignof", "auto", "bool", "break", "case", "catch", "char",
  "class", "concept", "const", "constexpr", "consteval", "continue",
  "decltype", "default", "delete", "do", "double", "else", "enum",
  "explicit", "export", "extern", "false", "float", "for", "friend",
  "goto", "if", "inline", "int", "long", "mutable", "namespace", "new",
  "noexcept", "nullptr", "operator", "private", "protected", "public",
  "requires", "return", "short", "signed", "sizeof", "static",
  "static_assert", "static_cast", "dynamic_cast", "reinterpret_cast",
  "const_cast", "struct", "switch", "template", "this", "throw", "true",
  "try", "typedef", "typeid", "typename", "union", "unsigned", "using",
  "virtual", "void", "volatile", "while",
]);

const gdscriptKeywords = new Set([
  "and", "as", "assert", "await", "break", "breakpoint", "class",
  "class_name", "const", "continue", "elif", "else", "enum", "extends",
  "false", "for", "func", "if", "in", "is", "match", "not", "null",
  "or", "pass", "return", "self", "signal", "static", "super", "true",
  "var", "void", "while", "yield",
]);

const pythonKeywords = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue",
  "def", "del", "elif", "else", "except", "False", "finally", "for", "from",
  "global", "if", "import", "in", "is", "lambda", "None", "nonlocal", "not",
  "or", "pass", "raise", "return", "True", "try", "while", "with", "yield",
]);
const goKeywords = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else",
  "fallthrough", "for", "func", "go", "goto", "if", "import", "interface",
  "map", "package", "range", "return", "select", "struct", "switch", "type",
  "var", "true", "false", "nil", "iota",
]);
const rustKeywords = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn",
  "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let",
  "loop", "match", "mod", "move", "mut", "pub", "ref", "return", "self",
  "Self", "static", "struct", "super", "trait", "true", "type", "unsafe",
  "use", "where", "while",
]);

const javaKeywords = new Set(["abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue", "default", "do", "double", "else", "enum", "extends", "final", "finally", "float", "for", "goto", "if", "implements", "import", "instanceof", "int", "interface", "long", "native", "new", "package", "private", "protected", "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this", "throw", "throws", "transient", "try", "void", "volatile", "while", "true", "false", "null", "var", "record", "sealed", "permits", "yield"]);
const csharpKeywords = new Set(["abstract", "as", "base", "bool", "break", "byte", "case", "catch", "char", "checked", "class", "const", "continue", "decimal", "default", "delegate", "do", "double", "else", "enum", "event", "explicit", "extern", "false", "finally", "fixed", "float", "for", "foreach", "goto", "if", "implicit", "in", "int", "interface", "internal", "is", "lock", "long", "namespace", "new", "null", "object", "operator", "out", "override", "params", "private", "protected", "public", "readonly", "record", "ref", "return", "sbyte", "sealed", "short", "sizeof", "stackalloc", "static", "string", "struct", "switch", "this", "throw", "true", "try", "typeof", "uint", "ulong", "unchecked", "unsafe", "ushort", "using", "var", "virtual", "void", "volatile", "while", "async", "await", "nameof", "when", "where", "yield"]);
const phpKeywords = new Set(["abstract", "and", "array", "as", "break", "callable", "case", "catch", "class", "clone", "const", "continue", "declare", "default", "do", "echo", "else", "elseif", "empty", "enddeclare", "endfor", "endforeach", "endif", "endswitch", "endwhile", "extends", "final", "finally", "fn", "for", "foreach", "function", "global", "goto", "if", "implements", "include", "instanceof", "insteadof", "interface", "isset", "list", "match", "namespace", "new", "or", "print", "private", "protected", "public", "require", "return", "static", "switch", "throw", "trait", "try", "unset", "use", "var", "while", "xor", "yield", "true", "false", "null"]);
const rubyKeywords = new Set(["alias", "and", "begin", "BEGIN", "break", "case", "class", "def", "defined", "do", "else", "elsif", "end", "END", "ensure", "false", "for", "if", "in", "module", "next", "nil", "not", "or", "redo", "rescue", "retry", "return", "self", "super", "then", "true", "undef", "unless", "until", "when", "while", "yield", "require", "attr_accessor", "attr_reader", "attr_writer", "lambda", "proc", "raise", "puts"]);
const swiftKeywords = new Set(["associatedtype", "class", "deinit", "enum", "extension", "fileprivate", "func", "import", "init", "inout", "internal", "let", "open", "operator", "private", "precedencegroup", "protocol", "public", "rethrows", "static", "struct", "subscript", "typealias", "var", "break", "case", "continue", "default", "defer", "do", "else", "fallthrough", "for", "guard", "if", "in", "repeat", "return", "switch", "where", "while", "as", "Any", "catch", "false", "is", "nil", "super", "self", "Self", "throw", "throws", "true", "try", "async", "await", "actor", "some"]);
const dartKeywords = new Set(["abstract", "as", "assert", "async", "await", "break", "case", "catch", "class", "const", "continue", "covariant", "default", "deferred", "do", "dynamic", "else", "enum", "export", "extends", "extension", "external", "factory", "false", "final", "finally", "for", "Function", "get", "hide", "if", "implements", "import", "in", "interface", "is", "late", "library", "mixin", "new", "null", "of", "on", "operator", "part", "required", "rethrow", "return", "sealed", "set", "show", "static", "super", "switch", "sync", "this", "throw", "true", "try", "type", "typedef", "var", "void", "when", "while", "with", "yield"]);
const elixirKeywords = new Set(["def", "defmodule", "defprotocol", "defimpl", "defrecord", "defmacro", "defmacrop", "defp", "alias", "import", "require", "use", "if", "unless", "cond", "case", "when", "and", "or", "not", "in", "true", "false", "nil", "do", "end", "fn", "receive", "try", "catch", "rescue", "after", "quote", "unquote", "super"]);
const haskellKeywords = new Set(["case", "class", "data", "default", "deriving", "do", "else", "foreign", "if", "import", "in", "infix", "infixl", "infixr", "instance", "let", "module", "newtype", "of", "then", "type", "where", "as", "hiding", "qualified"]);
const scalaKeywords = new Set(["abstract", "case", "catch", "class", "def", "do", "else", "extends", "false", "final", "finally", "for", "forSome", "if", "implicit", "import", "lazy", "match", "new", "null", "object", "override", "package", "private", "protected", "return", "sealed", "super", "this", "throw", "trait", "try", "true", "type", "val", "var", "while", "with", "yield", "given", "enum", "export", "extension", "inline", "opaque", "open", "transparent", "using"]);
const luaKeywords = new Set(["and", "break", "do", "else", "elseif", "end", "false", "for", "function", "goto", "if", "in", "local", "nil", "not", "or", "repeat", "return", "then", "true", "until", "while"]);
const zigKeywords = new Set(["addrspace", "align", "allowzero", "and", "anyframe", "anytype", "asm", "async", "await", "break", "callconv", "catch", "comptime", "const", "continue", "defer", "else", "enum", "errdefer", "error", "export", "extern", "false", "fn", "for", "if", "inline", "noalias", "noinline", "nosuspend", "null", "opaque", "or", "orelse", "packed", "pub", "resume", "return", "linksection", "struct", "suspend", "switch", "test", "threadlocal", "true", "try", "type", "undefined", "union", "unreachable", "usingnamespace", "var", "volatile", "while"]);
const juliaKeywords = new Set(["baremodule", "begin", "break", "catch", "const", "continue", "do", "else", "elseif", "end", "export", "false", "finally", "for", "function", "global", "if", "import", "let", "local", "macro", "module", "mutable", "primitive", "quote", "return", "struct", "true", "try", "using", "where", "while", "abstract", "type", "isa"]);
const clojureKeywords = new Set(["def", "defn", "defmacro", "let", "fn", "if", "do", "loop", "recur", "quote", "var", "throw", "try", "catch", "finally", "new", "set", "ns", "in-ns", "refer", "require", "import", "use", "when", "cond", "case", "and", "or", "not", "nil", "true", "false"]);
const powershellKeywords = new Set(["begin", "break", "catch", "class", "continue", "data", "define", "do", "dynamicparam", "else", "elseif", "end", "enum", "exit", "filter", "finally", "for", "foreach", "from", "function", "if", "in", "inlinescript", "parallel", "param", "process", "return", "sequence", "switch", "throw", "trap", "try", "until", "using", "var", "while", "workflow"]);
const solidityKeywords = new Set(["abstract", "anonymous", "as", "assembly", "break", "calldata", "catch", "constant", "constructor", "continue", "contract", "delete", "do", "else", "emit", "enum", "error", "event", "external", "fallback", "false", "for", "function", "if", "immutable", "import", "indexed", "interface", "internal", "is", "library", "mapping", "memory", "modifier", "mutable", "new", "override", "payable", "pragma", "private", "public", "pure", "receive", "require", "return", "returns", "revert", "storage", "struct", "true", "try", "type", "unchecked", "using", "view", "virtual", "while"]);
const bashKeywords = new Set(["if", "then", "else", "elif", "fi", "case", "esac", "for", "select", "while", "until", "do", "done", "in", "function", "time", "coproc", "echo", "printf", "read", "local", "export", "return", "exit", "set", "shift", "source", "alias", "unalias", "bg", "fg", "jobs", "kill", "wait", "test", "true", "false"]);
const cssKeywords = new Set(["important", "media", "supports", "keyframes", "font-face", "import", "charset", "namespace", "page", "layer", "container", "property"]);
const prismaKeywords = new Set(["model", "enum", "type", "datasource", "generator", "relation", "map", "id", "default", "unique", "index"]);
const dockerKeywords = new Set(["FROM", "RUN", "CMD", "COPY", "ADD", "ENTRYPOINT", "ENV", "ARG", "WORKDIR", "EXPOSE", "USER", "VOLUME", "LABEL", "HEALTHCHECK", "SHELL", "STOPSIGNAL", "ONBUILD"]);
const ocamlKeywords = new Set(["and", "as", "assert", "begin", "class", "constraint", "do", "done", "downto", "else", "end", "exception", "external", "false", "for", "fun", "function", "functor", "if", "in", "include", "inherit", "initializer", "lazy", "let", "match", "method", "module", "mutable", "new", "nonrec", "object", "of", "open", "or", "private", "rec", "sig", "struct", "then", "to", "true", "try", "type", "val", "virtual", "when", "while", "with"]);
const erlangKeywords = new Set(["after", "begin", "case", "catch", "cond", "div", "end", "fun", "if", "let", "of", "query", "receive", "rem", "try", "when", "xor", "band", "bor", "bxor", "bsl", "bsr", "not", "and", "or"]);
const perlKeywords = new Set(["my", "our", "local", "sub", "use", "package", "return", "if", "elsif", "else", "unless", "while", "until", "for", "foreach", "next", "last", "redo", "goto", "die", "warn", "print", "say", "given", "when", "default", "state"]);
const rKeywords = new Set(["function", "if", "else", "repeat", "while", "for", "in", "next", "break", "TRUE", "FALSE", "NULL", "Inf", "NaN", "NA", "library", "require", "return"]);

// highlightKind picks the keyword/comment rules for one file path.
export type HighlightKind = string;
const extensionKinds: [RegExp, string][] = [
  [/\.(cpp|cc|cxx|c|hpp|hh|hxx|h)$/i, "cpp"], [/\.gd$/i, "gdscript"],
  [/\.pyi?$/i, "python"], [/\.go$/i, "go"], [/\.rs$/i, "rust"],
  [/\.svelte$/i, "svelte"], [/\.astro$/i, "astro"],
  [/\.html?$/i, "html"], [/\.(css|scss|less)$/i, "css"],
  [/\.jsonc?$/i, "json"], [/\.ya?ml$/i, "yaml"],
  [/\.(md|markdown)$/i, "markdown"], [/\.prisma$/i, "prisma"],
  [/\.(sh|bash|zsh)$/i, "shellscript"], [/\.java$/i, "java"],
  [/\.kts?$/i, "kotlin"], [/\.cs$/i, "csharp"], [/\.fsx?$/i, "fsharp"],
  [/\.php$/i, "php"], [/\.(rb|rake|gemspec)$/i, "ruby"],
  [/\.swift$/i, "swift"], [/\.dart$/i, "dart"], [/\.exs?$/i, "elixir"],
  [/\.(erl|hrl)$/i, "erlang"], [/\.lhs?$/i, "haskell"],
  [/\.(scala|sc|sbt)$/i, "scala"], [/\.mli?$/i, "ocaml"],
  [/\.lua$/i, "lua"], [/\.zon?$/i, "zig"], [/\.jl$/i, "julia"],
  [/\.(r|rmd)$/i, "r"], [/\.p[lm]$/i, "perl"],
  [/\.(clj|cljs|cljc|edn)$/i, "clojure"], [/\.ps[dm]1$/i, "powershell"],
  [/\.sol$/i, "solidity"],
];
export function highlightKind(filePath = "", languageId = ""): HighlightKind {
  if (languageId === "c") return "cpp";
  if (languageId === "react" || languageId === "typescript"
    || languageId === "typescriptreact" || languageId === "javascript") return "script";
  if (languageId === "tailwind") return "html";
  if (languageId === "bash") return "shellscript";
  if (languageId) return languageId;
  if (/(^|\/)dockerfile(\.|$)/i.test(filePath)) return "dockerfile";
  return extensionKinds.find(([pattern]) => pattern.test(filePath))?.[1] ?? "script";
}
const keywordSets: Record<string, Set<string>> = {
  cpp: cppKeywords, gdscript: gdscriptKeywords, python: pythonKeywords,
  go: goKeywords, rust: rustKeywords, java: javaKeywords,
  kotlin: new Set([...javaKeywords, "fun", "val", "var", "when", "object", "companion", "data", "sealed", "suspend", "init", "constructor", "by", "is", "as", "in", "out", "reified", "inline", "crossinline", "noinline", "tailrec", "operator", "infix", "external", "internal", "open", "override", "lateinit", "const", "typealias", "where", "get", "set", "field", "property", "receiver", "param", "delegate", "file", "dynamic", "expect", "actual", "annotation", "enum", "interface", "class", "fun", "if", "else", "for", "while", "do", "try", "catch", "finally", "throw", "return", "break", "continue", "true", "false", "null", "this", "super", "package", "import", "private", "protected", "public", "abstract", "final"]),
  csharp: csharpKeywords, fsharp: new Set(["abstract","and","as","assert","base","begin","class","default","delegate","do","done","downcast","downto","elif","else","end","exception","extern","false","finally","fixed","for","fun","function","global","if","in","inherit","inline","interface","internal","lazy","let","match","member","module","mutable","namespace","new","null","of","open","or","override","private","public","rec","return","sig","static","struct","then","to","true","try","type","upcast","use","val","void","when","while","with","yield","async","await"]),
  php: phpKeywords, ruby: rubyKeywords, swift: swiftKeywords,
  dart: dartKeywords, elixir: elixirKeywords, erlang: erlangKeywords,
  haskell: haskellKeywords, scala: scalaKeywords, ocaml: ocamlKeywords,
  lua: luaKeywords, zig: zigKeywords, julia: juliaKeywords, r: rKeywords,
  perl: perlKeywords, clojure: clojureKeywords,
  powershell: powershellKeywords, solidity: solidityKeywords,
  shellscript: bashKeywords, css: cssKeywords, prisma: prismaKeywords,
  dockerfile: dockerKeywords,
};
const hashCommentKinds = new Set(["gdscript", "python", "ruby", "elixir", "perl", "r", "julia", "shellscript", "yaml", "dockerfile", "powershell"]);
const dashCommentKinds = new Set(["lua", "haskell"]);

// highlightCode tokenizes source for the editor overlay. Keyword and
// comment rules follow the file: C++ preprocessor lines, GDScript
// # comments, @annotations and $NodePaths; JS/TS/Vue/React/Angular
// templates keep the script rules.
export function highlightCode(source: string, filePath = "", languageId = ""): Token[] {
  const kind = highlightKind(filePath, languageId);
  const words = keywordSets[kind] ?? keywords;
  const tokens: Token[] = [];
  let index = 0;
  const push = (text: string, className: string) => {
    if (text) tokens.push({ text, className });
  };
  while (index < source.length) {
    const rest = source.slice(index);
    let match: RegExpMatchArray | null;
    if ((kind === "angular" || kind === "vue" || kind === "svelte")
      && (match = rest.match(/^\{\{[\s\S]*?\}\}|^\*[A-Za-z]+|^@[A-Za-z]+|^\([A-Za-z]+\)|^:[A-Za-z-]+/))) {
      push(match[0], "tok-keyword");
    } else if ((kind === "script" || kind === "html" || kind === "vue" || kind === "svelte" || kind === "astro" || kind === "angular")
      && (match = rest.match(/^<!--[\s\S]*?-->/))) {
      push(match[0], "tok-comment");
    } else if ((kind === "script" || kind === "html" || kind === "vue" || kind === "svelte" || kind === "astro" || kind === "angular")
      && (match = rest.match(/^<\/?[A-Za-z][\w.-]*/))) {
      push(match[0], "tok-keyword");
    } else if (kind === "markdown" && index === source.lastIndexOf("\n", index - 1) + 1
      && (match = rest.match(/^#{1,6}[^\n]*/))) {
      push(match[0], "tok-keyword");
    } else if (kind === "ocaml" && (match = rest.match(/^\(\*[\s\S]*?\*\)/))) {
      push(match[0], "tok-comment");
    } else if (dashCommentKinds.has(kind) && (match = rest.match(/^--[^\n]*/))) {
      push(match[0], "tok-comment");
    } else if (kind === "clojure" && (match = rest.match(/^;[^\n]*/))) {
      push(match[0], "tok-comment");
    } else if (kind === "erlang" && (match = rest.match(/^%[^\n]*/))) {
      push(match[0], "tok-comment");
    } else if (kind === "cpp" && index === source.lastIndexOf("\n", index - 1) + 1
      && (match = rest.match(/^\s*#[^\n]*/))) {
      push(match[0], "tok-keyword");
    } else if (hashCommentKinds.has(kind) && (match = rest.match(/^#[^\n]*/))) {
      push(match[0], "tok-comment");
    } else if ((match = rest.match(/^@[A-Za-z_][\w.]*/)) && kind !== "css" && kind !== "json") {
      push(match[0], "tok-keyword");
    } else if ((kind === "gdscript" || kind === "php" || kind === "powershell")
      && (match = rest.match(/^\$[A-Za-z_][\w/]*/))) {
      push(match[0], "tok-property");
    } else if ((match = rest.match(/^\/\/[^\n]*/)) || (match = rest.match(/^\/\*[\s\S]*?\*\//))) {
      push(match[0], "tok-comment");
    } else if ((match = rest.match(/^"(?:\\.|[^"\\\n])*"|^'(?:\\.|[^'\\\n])*'|^`(?:\\.|[^`\\])*`/))) {
      push(match[0], "tok-string");
    } else if ((match = rest.match(/^\b\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?\b/))) {
      push(match[0], "tok-number");
    } else if ((kind === "json" || kind === "yaml")
      && (match = rest.match(/^[A-Za-z_][\w-]*(?=\s*:)/))) {
      push(match[0], "tok-property");
    } else if (kind === "css" && (match = rest.match(/^[.#][A-Za-z_][\w-]*/))) {
      push(match[0], "tok-class");
    } else if (kind === "clojure" && (match = rest.match(/^:[A-Za-z_][\w/-]*/))) {
      push(match[0], "tok-property");
    } else if ((match = rest.match(/^[A-Za-z_$][\w$]*/))) {
      const word = match[0];
      const after = rest.slice(word.length);
      const before = source.slice(0, index).trimEnd();
      if (words.has(word)) push(word, "tok-keyword");
      else if (before.endsWith(".")) push(word, /^\s*\(/.test(after) ? "tok-function" : "tok-property");
      else if (/^\s*\(/.test(after)) push(word, "tok-function");
      else if (/^[A-Z]/.test(word)) push(word, "tok-class");
      else push(word, "tok-name");
    } else {
      push(rest[0], "tok-plain");
      index += 1;
      continue;
    }
    index += match[0].length;
  }
  return tokens;
}

// tokensByLine splits tokens into per-line token lists for the overlay.
export function tokensByLine(source: string, filePath = "", languageId = ""): Token[][] {
  return tokensByLineWithMatches(source, [], -1, null, filePath, languageId);
}

// tokensByLineWithMatches is tokensByLine plus find-match flags: tokens
// split at match boundaries so syntax colours survive searching, with
// the matched pieces flagged for the find background. Matches are
// {start, end} offsets into source; currentIndex picks the active one.
// peekHoverRange flags the Ctrl-hovered called function for underline.
export function tokensByLineWithMatches(
  source: string,
  matches: { start: number; end: number }[],
  currentIndex: number,
  peekHoverRange: { start: number; end: number } | null = null,
  filePath = "",
  languageId = "",
): Token[][] {
  const lines: Token[][] = [[]];
  let offset = 0;
  for (const token of highlightCode(source, filePath, languageId)) {
    const tokenStart = offset;
    offset += token.text.length;
    // Cut points inside this token: match starts/ends and newlines.
    const cuts = new Set<number>([0, token.text.length]);
    matches.forEach((match) => {
      if (match.start > tokenStart && match.start < offset) cuts.add(match.start - tokenStart);
      if (match.end > tokenStart && match.end < offset) cuts.add(match.end - tokenStart);
    });
    if (peekHoverRange) {
      if (peekHoverRange.start > tokenStart && peekHoverRange.start < offset) {
        cuts.add(peekHoverRange.start - tokenStart);
      }
      if (peekHoverRange.end > tokenStart && peekHoverRange.end < offset) {
        cuts.add(peekHoverRange.end - tokenStart);
      }
    }
    token.text.split("").forEach((character, index) => {
      if (character === "\n") { cuts.add(index); cuts.add(index + 1); }
    });
    const sorted = [...cuts].sort((left, right) => left - right);
    for (let index = 0; index + 1 < sorted.length; index += 1) {
      const part = token.text.slice(sorted[index], sorted[index + 1]);
      if (!part) continue;
      if (part === "\n") { lines.push([]); continue; }
      const partStart = tokenStart + sorted[index];
      const matchIndex = matches.findIndex(
        (match) => partStart >= match.start && partStart < match.end,
      );
      lines[lines.length - 1].push({
        text: part,
        className: token.className,
        match: matchIndex >= 0,
        currentMatch: matchIndex === currentIndex,
        peekHover: Boolean(
          peekHoverRange && partStart >= peekHoverRange.start && partStart < peekHoverRange.end,
        ),
      });
    }
  }
  return lines;
}

export interface CalledFunction {
  name: string;
  start: number;
  end: number;
  line: number; // 1-based display line
}

const nonCallKeywords = new Set([
  "catch", "for", "function", "if", "return", "switch", "while", "with",
]);

// calledFunctionAt reads the called function under one text offset.
// Args: source text and a mouse-mapped offset inside the name.
// Returns the name range, or null for declarations, control keywords,
// strings/comments, and names that are not being called.
export function calledFunctionAt(text: string, offset: number): CalledFunction | null {
  if (offset < 0 || offset >= text.length) return null;
  let start = offset;
  let end = offset;
  while (start > 0 && /[\w$]/.test(text[start - 1])) start -= 1;
  while (end < text.length && /[\w$]/.test(text[end])) end += 1;
  if (start === end || offset >= end) return null;
  const name = text.slice(start, end);
  if (!/^[A-Za-z_$]/.test(name) || nonCallKeywords.has(name)) return null;

  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const linePrefix = text.slice(lineStart, start);
  const after = text.slice(end);
  // Vue event handlers are calls even when the handler is a bare name:
  // @click="loadFeed" and @click="loadFeed()".
  const vueEventHandler = /(?:@[\w.-]+|v-on:[\w.-]+)\s*=\s*(["'])[^"']*$/.test(linePrefix);
  const called = /^\s*(?:\?\.\s*)?\(/.test(after)
    || /^\s*`/.test(after)
    || /^<[^;\n<>]*>\s*\(/.test(after)
    || (vueEventHandler && /^\s*(?:["';]|$)/.test(after));
  if (!called) return null;

  const before = text.slice(0, start).trimEnd();
  if (/(?:^|[^\w$])function\s*\*?$/.test(before)) return null;
  if (/(?:^|[^\w$])class\s*$/.test(before)) return null;
  // A method declaration at the start of a line is a definition, not a
  // call: `async loadFeed() {`, `static make() {`, `get total() {`.
  const declarationPrefix = /^\s*(?:(?:public|private|protected|static|async|get|set|override|abstract|readonly)\s+)*$/.test(linePrefix);
  if (declarationPrefix && /^\s*(?:\?\.\s*)?\([^)]*\)\s*(?::[^{;]+)?\{/.test(after)) return null;

  if (!vueEventHandler) {
    // Names inside strings and comments only look like calls.
    let tokenStart = 0;
    for (const token of highlightCode(text)) {
      const tokenEnd = tokenStart + token.text.length;
      if (start >= tokenStart && start < tokenEnd) {
        if (token.className === "tok-string" || token.className === "tok-comment") return null;
        break;
      }
      tokenStart = tokenEnd;
    }
  }

  return {
    name,
    start,
    end,
    line: text.slice(0, start).split("\n").length,
  };
}

// editorOffsetAtPoint maps a mouse point inside the editor textarea to
// a text offset. Args: text, x/y relative to the textarea box, and the
// measured editor metrics. Returns null outside the text itself.
export function editorOffsetAtPoint(
  text: string,
  x: number,
  y: number,
  metrics: {
    scrollLeft: number;
    scrollTop: number;
    lineHeight: number;
    paddingTop: number;
    paddingLeft: number;
    charWidth: number;
    tabSize?: number;
  },
): number | null {
  const lineHeight = metrics.lineHeight > 0 ? metrics.lineHeight : 13 * 1.55;
  const charWidth = metrics.charWidth > 0 ? metrics.charWidth : 7.83;
  const tabSize = Math.max(1, Math.round(metrics.tabSize ?? 4));
  const lineIndex = Math.floor((y - metrics.paddingTop + metrics.scrollTop) / lineHeight);
  const lines = text.split("\n");
  if (lineIndex < 0 || lineIndex >= lines.length) return null;
  const column = Math.floor((x - metrics.paddingLeft + metrics.scrollLeft) / charWidth);
  if (column < 0) return null;

  const line = lines[lineIndex];
  const lineStart = lines.slice(0, lineIndex).reduce((sum, entry) => sum + entry.length + 1, 0);
  let visualColumn = 0;
  for (let index = 0; index < line.length; index += 1) {
    const width = line[index] === "\t" ? tabSize - (visualColumn % tabSize) : 1;
    if (column < visualColumn + width) return lineStart + index;
    visualColumn += width;
  }
  return column === visualColumn ? lineStart + line.length : null;
}

// annotationDisplayLine maps a whole-file line to the line shown in the
// editor. Block/member views show a slice of the file: a Vue component
// block's code starts at its <script> tag line (first code line is the
// rest of that line, usually blank), so file line 114 in a script that
// starts at line 74 is display line 41. Returns -1 when the line is
// outside the shown slice or past the shown text.
export function annotationDisplayLine(
  fileLine: number,
  slice: { startLine: number; endLine: number } | null,
  displayLineCount: number,
): number {
  if (fileLine < 1) return -1;
  let line = fileLine;
  if (slice) {
    if (fileLine < slice.startLine || fileLine > slice.endLine) return -1;
    line = fileLine - slice.startLine + 1;
  }
  return line >= 1 && line <= displayLineCount ? line : -1;
}

export interface LintSettings {
  indentStyle: "tabs" | "spaces";
  indentWidth: number;
  importsFirst: boolean;
  trimTrailing: boolean;
  applyWhileTyping: boolean;
}

export const defaultLint: LintSettings = {
  indentStyle: "tabs",
  indentWidth: 2,
  importsFirst: true,
  trimTrailing: true,
  applyWhileTyping: false,
};

interface ScriptSection {
  contentStart: number; // offset just after the opening tag
  contentEnd: number; // offset of the closing tag
  isSetup: boolean;
}

// scriptSections lists <script> contents with whole-file offsets. Empty
// for plain JS/TS files, which have no script section to stay inside.
function scriptSections(source: string): ScriptSection[] {
  const sections: ScriptSection[] = [];
  for (const match of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const contentStart = (match.index ?? 0) + match[0].indexOf(">") + 1;
    sections.push({
      contentStart,
      contentEnd: contentStart + match[1].length,
      isSetup: /\bsetup\b/.test(match[0].slice(0, match[0].indexOf(">"))),
    });
  }
  return sections;
}

// preferredScriptIndex picks where new code belongs: the setup section
// when there is one, else the first script section.
function preferredScriptIndex(sections: ScriptSection[]): number {
  const setupIndex = sections.findIndex((section) => section.isSetup);
  return setupIndex >= 0 ? setupIndex : 0;
}

interface ImportRange { startOffset: number; endOffset: number; code: string }
interface TextRange { startOffset: number; endOffset: number }

// tagContentRanges lists one tag's contents, counting nested tags of the
// same name so a <template> inside the root template does not end it.
function tagContentRanges(source: string, tag: string): TextRange[] {
  const ranges: TextRange[] = [];
  const pattern = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, "gi");
  let depth = 0;
  let contentStart = 0;
  for (const match of source.matchAll(pattern)) {
    const closing = match[1] === "/";
    const selfClosing = match[2] === "/";
    if (!closing && !selfClosing) {
      if (depth === 0) contentStart = (match.index ?? 0) + match[0].length;
      depth += 1;
    } else if (closing && depth > 0) {
      depth -= 1;
      if (depth === 0) ranges.push({ startOffset: contentStart, endOffset: match.index ?? 0 });
    }
  }
  return ranges;
}

// importKey normalizes an import statement for duplicate checks: spacing,
// quote style, and a trailing semicolon do not make it a different import.
function importKey(code: string): string {
  return code.trim().replace(/;$/, "").replace(/\s+/g, "").replace(/'/g, "\"");
}

// dedupeImportCodes keeps the first copy of each import statement, also
// dropping statements that already exist in the script.
function dedupeImportCodes(codes: string[], existing: string[] = []): string[] {
  const seen = new Set(existing.map(importKey));
  return codes.filter((code) => {
    const key = importKey(code);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// strayImports finds import statements outside every script section, for
// example imports a save once moved above the <template>. Vue's compiler
// ignores those, so they have to move back inside the script. Import-shaped
// text inside the template, style, or an HTML comment is not code and stays.
function strayImports(source: string, sections: ScriptSection[]): ImportRange[] {
  const ignored: TextRange[] = [
    ...tagContentRanges(source, "template"),
    ...tagContentRanges(source, "style"),
    ...[...source.matchAll(/<!--[\s\S]*?-->/g)].map((match) => ({
      startOffset: match.index ?? 0,
      endOffset: (match.index ?? 0) + match[0].length,
    })),
  ];
  const strays: ImportRange[] = [];
  let offset = 0;
  const lines = source.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const lineStart = offset;
    offset += lines[index].length + 1;
    const insideScript = sections.some(
      (section) => lineStart >= section.contentStart && lineStart < section.contentEnd,
    );
    const insideIgnored = ignored.some(
      (range) => lineStart >= range.startOffset && lineStart < range.endOffset,
    );
    if (insideScript || insideIgnored || !/^import[\s{"']/.test(lines[index].trim())) continue;
    let endIndex = index;
    let statement = lines[index];
    while (
      endIndex + 1 < lines.length
      && !statement.includes(";")
      && !/\bfrom\s*["'][^"']*["']\s*$/.test(statement.trim())
      && !/^import\s*["'][^"']*["']\s*$/.test(statement.trim())
    ) {
      endIndex += 1;
      statement += `\n${lines[endIndex]}`;
    }
    strays.push({
      startOffset: lineStart,
      endOffset: lineStart + statement.length,
      code: statement.trim(),
    });
    offset = lineStart + statement.length + 1;
    index = endIndex;
  }
  return strays;
}

// sectionImports lists the import blocks inside one script section.
function sectionImports(source: string, section: ScriptSection): ImportRange[] {
  return parseBlocks(source)
    .filter((block) => block.kind === "import"
      && block.startOffset >= section.contentStart
      && block.startOffset < section.contentEnd)
    .map((block) => ({ startOffset: block.startOffset, endOffset: block.endOffset, code: block.code.trim() }));
}

// importsAlreadyFirst checks one section: imports sit together at the top
// of the section, with nothing but blank lines before or between them.
function importsAlreadyFirst(source: string, section: ScriptSection, imports: ImportRange[]): boolean {
  if (imports.length === 0) return true;
  const beforeFirst = source.slice(section.contentStart, imports[0].startOffset);
  if (beforeFirst.trim() !== "") return false;
  return imports.every((entry, index) => index === 0
    || source.slice(imports[index - 1].endOffset, entry.startOffset).trim() === "");
}

// moveSectionImportsFirst rewrites one script section so its imports (plus
// any extra statements handed in) sit at the top of the section. With
// moveExisting off, only the extra (repaired stray) imports are inserted
// and the section's own code keeps its written order.
function moveSectionImportsFirst(
  source: string,
  sectionIndex: number,
  extraImports: string[],
  moveExisting = true,
): string {
  const section = scriptSections(source)[sectionIndex];
  if (!section) return source;
  const imports = sectionImports(source, section);
  const importCodes = dedupeImportCodes([...extraImports, ...imports.map((entry) => entry.code)]);
  if (!moveExisting) {
    if (extraImports.length === 0) return source;
    const content = source.slice(section.contentStart, section.contentEnd);
    const inserted = `\n${extraImports.join("\n")}${content.startsWith("\n") ? content : `\n${content}`}`;
    return source.slice(0, section.contentStart) + inserted + source.slice(section.contentEnd);
  }
  if (
    extraImports.length === 0
    && importCodes.length === imports.length
    && importsAlreadyFirst(source, section, imports)
  ) return source;
  let text = source;
  for (const entry of [...imports].reverse()) {
    text = text.slice(0, entry.startOffset) + text.slice(entry.endOffset);
  }
  const movedSection = scriptSections(text)[sectionIndex];
  const rest = text.slice(movedSection.contentStart, movedSection.contentEnd)
    .replace(/^\n+/, "")
    .replace(/\n+$/, "\n");
  const importLines = importCodes.join("\n");
  const content = rest.trim() === "" ? `\n${importLines}\n` : `\n${importLines}\n${rest}`;
  return text.slice(0, movedSection.contentStart) + content + text.slice(movedSection.contentEnd);
}

// moveImportsFirst puts imports at the top of the file, or at the top of
// each <script> section in a Vue/Svelte file. Stray imports outside the
// script move back inside, which repairs files an older save broke. With
// moveExisting off ("Imports first" disabled) only that repair runs; the
// script's own imports keep their written position.
function moveImportsFirst(source: string, moveExisting = true): string {
  const sections = scriptSections(source);
  if (sections.length === 0) {
    if (!moveExisting) return source;
    const imports = parseBlocks(source).filter((block) => block.kind === "import");
    if (imports.length === 0) return source;
    const ranges = imports.map((block) => ({
      startOffset: block.startOffset, endOffset: block.endOffset, code: block.code.trim(),
    }));
    const importCodes = dedupeImportCodes(ranges.map((entry) => entry.code));
    const atTop = ranges[0].startOffset === 0 && ranges.every((entry, index) => index === 0
      || source.slice(ranges[index - 1].endOffset, entry.startOffset).trim() === "");
    if (atTop && importCodes.length === ranges.length) return source;
    let text = source;
    for (const entry of [...ranges].reverse()) {
      text = text.slice(0, entry.startOffset) + text.slice(entry.endOffset);
    }
    const rest = text.replace(/^\n+/, "").replace(/\n+$/, "\n");
    return `${importCodes.join("\n")}\n\n${rest}`;
  }
  const strays = strayImports(source, sections);
  if (!moveExisting && strays.length === 0) return source;
  // A stray that duplicates an import already in a script section (or
  // another stray) is dropped, not inserted as a second copy.
  const existingCodes = sections.flatMap((section) => sectionImports(source, section).map((entry) => entry.code));
  const strayCodes = dedupeImportCodes(strays.map((stray) => stray.code), existingCodes);
  let text = source;
  for (const stray of [...strays].reverse()) {
    text = text.slice(0, stray.startOffset) + text.slice(stray.endOffset);
  }
  if (strays.length > 0) text = text.replace(/^\n+/, "");
  const preferredIndex = preferredScriptIndex(scriptSections(text));
  if (!moveExisting) {
    return moveSectionImportsFirst(text, preferredIndex, strayCodes, false);
  }
  // Last section first, so earlier section offsets stay valid.
  for (let index = scriptSections(text).length - 1; index >= 0; index -= 1) {
    text = moveSectionImportsFirst(text, index, index === preferredIndex ? strayCodes : []);
  }
  return text;
}

// repairStrayImports moves imports that sit outside the <script> section
// (above the <template>, for example) back inside it, deduplicated. Plain
// files and already-correct Vue files come back unchanged.
export function repairStrayImports(source: string): string {
  if (scriptSections(source).length === 0) return source;
  return moveImportsFirst(source, false);
}

// insertImportStatement adds one import at the top of the file, or at the
// top of the <script> section in a Vue/Svelte file.
export function insertImportStatement(source: string, statement: string): string {
  const sections = scriptSections(source);
  if (sections.length === 0) return `${statement}\n${source}`;
  const section = sections[preferredScriptIndex(sections)];
  const rest = source.slice(section.contentStart);
  const inserted = rest.startsWith("\n") ? `\n${statement}` : `\n${statement}\n`;
  return source.slice(0, section.contentStart) + inserted + rest;
}

// appendCodeToFile adds code at the end of the file, or at the end of the
// <script> section in a Vue/Svelte file, never after the closing tag.
export function appendCodeToFile(source: string, code: string): string {
  const sections = scriptSections(source);
  const trimmedCode = code.trimEnd();
  if (sections.length === 0) {
    const separator = !source ? "" : source.endsWith("\n\n") ? "" : source.endsWith("\n") ? "\n" : "\n\n";
    return `${source}${separator}${trimmedCode}\n`;
  }
  const section = sections[preferredScriptIndex(sections)];
  const content = source.slice(section.contentStart, section.contentEnd);
  const separator = content.endsWith("\n\n") ? "" : content.endsWith("\n") ? "\n" : "\n\n";
  const nextContent = `${content}${separator}${trimmedCode}\n`;
  return source.slice(0, section.contentStart) + nextContent + source.slice(section.contentEnd);
}

// lintCode applies the save-time rules. Blocks keep their written position;
// only indentation, trailing space, and import placement change. Lines
// inside a template literal or <pre> keep their whitespace (it is
// content), and alignment whitespace that is not a whole number of
// indent levels is left as written instead of rounded.
export function lintCode(source: string, lint: LintSettings): string {
  let inTemplate = false;
  let preDepth = 0;
  let lines = source.split("\n").map((line) => {
    const startsInTemplate = inTemplate;
    const startsInPre = preDepth > 0;
    // Track template literals and <pre> for the following lines.
    for (let index = 0; index < line.length; index += 1) {
      if (line[index] === "\\") { index += 1; continue; }
      if (line[index] === "`") inTemplate = !inTemplate;
    }
    preDepth = Math.max(0, preDepth
      + (line.match(/<pre\b[^>]*>/gi)?.length ?? 0)
      - (line.match(/<\/pre>/gi)?.length ?? 0));
    if (startsInTemplate || startsInPre) return line;
    let next = lint.trimTrailing ? line.replace(/[ \t]+$/, "") : line;
    const leading = next.match(/^[ \t]*/)?.[0] ?? "";
    if (leading && !next.slice(leading.length).startsWith("`")) {
      const columns = [...leading].reduce((sum, ch) => sum + (ch === "\t" ? lint.indentWidth : 1), 0);
      const width = Math.max(1, lint.indentWidth);
      if (columns % width === 0) {
        const levels = columns / width;
        const rest = next.slice(leading.length);
        next = (lint.indentStyle === "tabs" ? "\t".repeat(levels) : " ".repeat(levels * width)) + rest;
      }
    }
    return next;
  });
  let text = lines.join("\n");
  // Stray-import repair runs even with "Imports first" off: imports above
  // the <template> are broken code, not a style choice.
  text = moveImportsFirst(text, lint.importsFirst);
  lines = text.split("\n");
  return lines.join("\n");
}

// A simple save-time type check for the mistakes a dev server reports
// only as a failed module load: a boolean/number/string ref or typed
// variable assigned a literal of another primitive type. This is not a
// TypeScript compiler; unsure shapes (unions of primitives, ambiguous
// redeclarations, non-literal values) are left alone.
export interface TypeMismatch {
  line: number; // 1-based file line
  name: string;
  target: string; // "loading.value" or "count"
  expected: string;
  actual: string;
  literal: string;
  message: string;
}

type PrimitiveType = "boolean" | "number" | "string";

interface DeclaredType {
  name: string;
  target: "direct" | "value";
  expected: PrimitiveType;
  allowsNull: boolean;
  line: number;
}

interface LiteralValue {
  type: PrimitiveType | "null" | "undefined" | "array" | "object" | "bigint";
  text: string;
}

// scriptOnly blanks everything outside <script> sections (Vue/Svelte
// template and style), preserving line numbers.
function scriptOnly(source: string): string {
  if (!/<script\b/i.test(source)) {
    return /^\s*</.test(source) ? source.replace(/[^\n]/g, " ") : source;
  }
  const chars = source.split("");
  const blank = (from: number, to: number) => {
    for (let index = from; index < to; index += 1) {
      if (chars[index] !== "\n") chars[index] = " ";
    }
  };
  let cursor = 0;
  for (const match of source.matchAll(/<script\b[^>]*>/gi)) {
    const contentStart = (match.index ?? 0) + match[0].length;
    blank(cursor, contentStart);
    const close = source.toLowerCase().indexOf("</script", contentStart);
    cursor = close >= 0 ? close : source.length;
    if (close < 0) break;
  }
  blank(cursor, source.length);
  return chars.join("");
}

// maskCommentsAndTemplates blanks comments, template literals, and
// regex literals so assignment-shaped text inside them is not checked.
// Quoted strings stay: they are the literals being type-checked.
function maskCommentsAndTemplates(source: string): string {
  const chars = source.split("");
  const blank = (from: number, to: number) => {
    for (let index = from; index < to; index += 1) {
      if (chars[index] !== "\n") chars[index] = " ";
    }
  };
  let index = 0;
  while (index < source.length) {
    const pair = source.slice(index, index + 2);
    if (pair === "//") {
      const end = source.indexOf("\n", index);
      blank(index, end >= 0 ? end : source.length);
      index = end >= 0 ? end : source.length;
    } else if (pair === "/*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end >= 0 ? end + 2 : source.length;
      blank(index, stop);
      index = stop;
    } else if (source[index] === '"' || source[index] === "'") {
      const quote = source[index];
      index += 1;
      while (index < source.length && source[index] !== quote && source[index] !== "\n") {
        if (source[index] === "\\") index += 1;
        index += 1;
      }
      index += 1;
    } else if (source[index] === "`") {
      const start = index;
      index += 1;
      while (index < source.length) {
        if (source[index] === "\\") index += 2;
        else if (source[index] === "`") { index += 1; break; }
        else index += 1;
      }
      blank(start, index);
    } else if (source[index] === "/"
      && /(?:^|[=(,:[!&|?;]|return\s*)$/.test(source.slice(0, index).trimEnd())) {
      const start = index;
      index += 1;
      let inClass = false;
      while (index < source.length && source[index] !== "\n") {
        if (source[index] === "\\") index += 1;
        else if (source[index] === "[") inClass = true;
        else if (source[index] === "]") inClass = false;
        else if (source[index] === "/" && !inClass) { index += 1; break; }
        index += 1;
      }
      blank(start, index);
    } else {
      index += 1;
    }
  }
  return chars.join("");
}

function lineAtOffset(source: string, offset: number): number {
  return source.slice(0, offset).split("\n").length;
}

// literalValue reads a literal at the start of an expression, or null
// when the value is not a plain literal this check understands.
function literalValue(raw: string): LiteralValue | null {
  let text = raw.trim();
  // Parenthesized literal: ("potato").
  while (text.startsWith("(")) {
    const inner = literalValue(text.slice(1));
    if (!inner) return null;
    return inner;
  }
  const castAfter = (token: string) => /^\s+as\s+/.test(text.slice(token.length));
  let match = text.match(/^"(?:\\.|[^"\\\n])*"|^'(?:\\.|[^'\\\n])*'|^`(?:\\.|[^`\\$])*`/);
  if (match) return castAfter(match[0]) ? null : { type: "string", text: match[0] };
  match = text.match(/^[+-]?(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*)?\.\d[\d_]*(?:[eE][+-]?\d+)?|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)(n)?\b/);
  if (match) {
    return castAfter(match[0]) ? null : { type: match[1] ? "bigint" : "number", text: match[0] };
  }
  match = text.match(/^(true|false|null|undefined)\b/);
  if (match) {
    if (castAfter(match[0])) return null;
    const type = match[1] === "true" || match[1] === "false" ? "boolean" : match[1];
    return { type: type as LiteralValue["type"], text: match[0] };
  }
  if (text.startsWith("[")) return { type: "array", text: "[...]" };
  if (text.startsWith("{")) return { type: "object", text: "{...}" };
  return null;
}

// primitiveUnion reads "boolean", "boolean | null", "string | undefined".
// A union of two primitives is unsure, so it returns null.
function primitiveUnion(text: string): { expected: PrimitiveType; allowsNull: boolean } | null {
  const parts = text.split("|").map((part) => part.trim()).filter(Boolean);
  const primitives = parts.filter((part) => ["boolean", "number", "string"].includes(part));
  const rest = parts.filter((part) => !["boolean", "number", "string"].includes(part));
  if (primitives.length !== 1 || rest.some((part) => part !== "null" && part !== "undefined")) {
    return null;
  }
  return {
    expected: primitives[0] as PrimitiveType,
    allowsNull: rest.length > 0,
  };
}

// annotationType reads ": boolean" and ": Ref<boolean>" annotations.
function annotationType(annotation: string): Omit<DeclaredType, "name" | "line"> | null {
  const text = annotation.trim().replace(/;$/, "");
  const ref = text.match(/^(?:Readonly\s*<\s*)?Ref\s*<\s*([^>]+)>/);
  if (ref) {
    const inner = primitiveUnion(ref[1]);
    return inner ? { target: "value", ...inner } : null;
  }
  const direct = primitiveUnion(text);
  return direct ? { target: "direct", ...direct } : null;
}

interface RefInitializer {
  expected: PrimitiveType | null;
  allowsNull: boolean;
  literal: LiteralValue | null;
}

// refInitializer reads ref(false), ref<boolean>("potato"), shallowRef(0).
function refInitializer(initializer: string): RefInitializer | null {
  const match = initializer.trim().match(/^(?:ref|shallowRef)\s*(?:<([^>]+)>)?\s*\(/);
  if (!match) return null;
  const generic = match[1] ? primitiveUnion(match[1]) : null;
  if (match[1] && !generic) return null;
  const args = initializer.trim().slice(match[0].length);
  const literal = literalValue(args);
  const inferred = !generic && literal
    && ["boolean", "number", "string"].includes(literal.type)
    ? { expected: literal.type as PrimitiveType, allowsNull: false }
    : null;
  return {
    expected: generic?.expected ?? inferred?.expected ?? null,
    allowsNull: generic?.allowsNull ?? false,
    literal,
  };
}

// statementEnd finds where a declaration statement ends: the top-level
// semicolon, or a newline that does not continue the expression.
function statementEnd(source: string, start: number): number {
  let depth = 0;
  let index = start;
  while (index < source.length) {
    const character = source[index];
    if (character === '"' || character === "'") {
      index += 1;
      while (index < source.length && source[index] !== character && source[index] !== "\n") {
        if (source[index] === "\\") index += 1;
        index += 1;
      }
    } else if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) {
      if (depth === 0) return index;
      depth -= 1;
    } else if (character === ";" && depth === 0) return index;
    else if (character === "\n" && depth === 0) {
      const before = source.slice(start, index).trimEnd();
      const after = source.slice(index + 1).trimStart();
      const continues = /[=+\-*/%.,?:&|]$/.test(before) || /^[.+\-*/%?:&|]/.test(after);
      if (!continues) return index;
    }
    index += 1;
  }
  return source.length;
}

// splitDeclarators splits "a = 1, b = ref(false)" on top-level commas.
function splitDeclarators(statement: string, offset: number): { text: string; offset: number }[] {
  const parts: { text: string; offset: number }[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < statement.length; index += 1) {
    const character = statement[index];
    if (character === '"' || character === "'") {
      index += 1;
      while (index < statement.length && statement[index] !== character) {
        if (statement[index] === "\\") index += 1;
        index += 1;
      }
    } else if ("([{<".includes(character)) depth += 1;
    else if (")]}>".includes(character)) depth = Math.max(0, depth - 1);
    else if (character === "," && depth === 0) {
      parts.push({ text: statement.slice(start, index), offset: offset + start });
      start = index + 1;
    }
  }
  parts.push({ text: statement.slice(start), offset: offset + start });
  return parts;
}

function mismatchIssue(
  declared: DeclaredType,
  line: number,
  literal: LiteralValue,
): TypeMismatch | null {
  if (literal.type === declared.expected) return null;
  if ((literal.type === "null" || literal.type === "undefined") && declared.allowsNull) {
    return null;
  }
  const target = declared.target === "value" ? `${declared.name}.value` : declared.name;
  return {
    line,
    name: declared.name,
    target,
    expected: declared.expected,
    actual: literal.type,
    literal: literal.text,
    message: `${target} is ${declared.expected}, but ${literal.text} is ${literal.type}.`,
  };
}

// findTypeMismatches checks primitive ref/typed declarations and literal
// assignments in one file's script. Line numbers are whole-file lines,
// so a Vue SFC assignment reports its real editor line.
export function findTypeMismatches(source: string): TypeMismatch[] {
  const masked = maskCommentsAndTemplates(scriptOnly(source));
  // Quoted strings stay for literal reading, so remember their ranges:
  // assignment-shaped text inside a string is not an assignment.
  const stringRanges: { start: number; end: number }[] = [];
  for (let index = 0; index < masked.length; index += 1) {
    if (masked[index] !== '"' && masked[index] !== "'") continue;
    const quote = masked[index];
    const start = index;
    index += 1;
    while (index < masked.length && masked[index] !== quote && masked[index] !== "\n") {
      if (masked[index] === "\\") index += 1;
      index += 1;
    }
    stringRanges.push({ start, end: index });
  }
  const insideString = (offset: number) =>
    stringRanges.some((range) => offset > range.start && offset < range.end);
  const declared = new Map<string, DeclaredType | null>();
  const declarationNameOffsets = new Set<number>();
  const issues: TypeMismatch[] = [];

  for (const match of masked.matchAll(/\b(?:export\s+)?(?:const|let|var)\s+/g)) {
    const start = match.index ?? 0;
    if (insideString(start)) continue;
    if (start > 0 && /[\w$.]/.test(masked[start - 1])) continue;
    const bodyStart = start + match[0].length;
    const end = statementEnd(masked, bodyStart);
    const statement = masked.slice(bodyStart, end);
    for (const part of splitDeclarators(statement, bodyStart)) {
      const declarator = part.text.match(
        /^\s*([A-Za-z_$][\w$]*)\s*(?::\s*([^=]+?))?\s*(?:=(?![=>])\s*([\s\S]*))?$/,
      );
      if (!declarator) continue;
      const [, name, annotation, initializer] = declarator;
      if (initializer && /^(?:of|in)\b/.test(initializer.trim())) continue;
      const nameOffset = part.offset + part.text.indexOf(name);
      declarationNameOffsets.add(nameOffset);
      const line = lineAtOffset(masked, nameOffset);
      const annotated = annotation ? annotationType(annotation) : null;
      const ref = initializer ? refInitializer(initializer) : null;
      const literal = initializer ? literalValue(initializer) : null;

      let type: DeclaredType | null = null;
      if (annotated) {
        type = { name, line, ...annotated };
        // Declaration initializer of the wrong literal type.
        if (annotated.target === "value" && ref?.literal) {
          const issue = mismatchIssue(type, line, ref.literal);
          if (issue) issues.push(issue);
        } else if (annotated.target === "direct" && literal) {
          const issue = mismatchIssue(type, line, literal);
          if (issue) issues.push(issue);
        }
      } else if (!annotation && ref?.expected) {
        type = {
          name, line, target: "value",
          expected: ref.expected, allowsNull: ref.allowsNull,
        };
        if (ref.literal) {
          const issue = mismatchIssue(type, line, ref.literal);
          if (issue) issues.push(issue);
        }
      } else if (!annotation && literal && ["boolean", "number", "string"].includes(literal.type)) {
        type = {
          name, line, target: "direct",
          expected: literal.type as PrimitiveType, allowsNull: false,
        };
      }
      if (!type) continue;
      const previous = declared.get(name);
      if (previous === undefined) declared.set(name, type);
      else if (previous && (previous.target !== type.target || previous.expected !== type.expected)) {
        // Same name declared with two types (shadowing): unsure, skip it.
        declared.set(name, null);
      }
    }
  }

  for (const type of declared.values()) {
    if (!type) continue;
    const escaped = type.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = type.target === "value"
      ? new RegExp(`(?<![\\w$.])${escaped}\\s*\\.\\s*value\\s*=(?![=>])\\s*([^\\n]+)`, "g")
      : new RegExp(`(?<![\\w$.])${escaped}\\s*=(?![=>])\\s*([^\\n]+)`, "g");
    for (const match of masked.matchAll(pattern)) {
      const offset = match.index ?? 0;
      if (insideString(offset)) continue;
      if (type.target === "direct" && declarationNameOffsets.has(offset)) continue;
      const literal = literalValue(match[1]);
      if (!literal) continue;
      const issue = mismatchIssue(type, lineAtOffset(masked, offset), literal);
      if (issue) issues.push(issue);
    }
  }

  const seen = new Set<string>();
  return issues
    .sort((left, right) => left.line - right.line)
    .filter((issue) => {
      const key = `${issue.line}:${issue.target}:${issue.literal}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export type ShortcutAction =
  | "find" | "replace" | "save" | "comment" | "duplicateLine" | "moveLineUp"
  | "moveLineDown" | "deleteLine" | "indent" | "outdent" | "goToLine" | "closeDialog"
  | "completion" | "hover" | "definition" | "rename" | "references"
  | "codeActions" | "projectTools";

export const shortcutLabels: Record<ShortcutAction, string> = {
  find: "Find",
  replace: "Find and replace",
  save: "Save",
  comment: "Toggle comment",
  duplicateLine: "Duplicate line",
  moveLineUp: "Move line up",
  moveLineDown: "Move line down",
  deleteLine: "Delete line",
  indent: "Indent",
  outdent: "Outdent",
  goToLine: "Go to line",
  closeDialog: "Close dialog",
  completion: "Code completion",
  hover: "Hover information",
  definition: "Go to definition",
  rename: "Rename symbol",
  references: "Find references",
  codeActions: "Code actions",
  projectTools: "Format / check tools",
};

export const defaultShortcuts: Record<ShortcutAction, string> = {
  find: "ctrl+f",
  replace: "ctrl+h",
  save: "ctrl+s",
  comment: "ctrl+/",
  duplicateLine: "ctrl+d",
  moveLineUp: "alt+arrowup",
  moveLineDown: "alt+arrowdown",
  deleteLine: "ctrl+shift+k",
  indent: "tab",
  outdent: "shift+tab",
  goToLine: "ctrl+g",
  closeDialog: "escape",
  completion: "ctrl+space",
  hover: "alt+h",
  definition: "f12",
  rename: "f2",
  references: "shift+f12",
  codeActions: "alt+enter",
  projectTools: "shift+alt+f",
};

// Version 2 changed the code-actions default from Ctrl+. to Alt+Enter.
export const shortcutDefaultsVersion = 2;

// sanitizeShortcuts fills missing actions from the defaults and keeps only
// string bindings. When migrating old settings, the old code-actions
// default, Ctrl+., moves to Alt+Enter because it conflicts with browser
// zoom. Later deliberate bindings, including Ctrl+., stay as set.
export function sanitizeShortcuts(
  saved: unknown,
  migrateOldDefaults = true,
): Record<ShortcutAction, string> {
  const shortcuts = { ...defaultShortcuts };
  if (saved && typeof saved === "object") {
    const source = saved as Partial<Record<ShortcutAction, unknown>>;
    for (const action of Object.keys(defaultShortcuts) as ShortcutAction[]) {
      if (typeof source[action] === "string") shortcuts[action] = source[action];
    }
  }
  if (migrateOldDefaults && shortcuts.codeActions === "ctrl+.") {
    shortcuts.codeActions = defaultShortcuts.codeActions;
  }
  return shortcuts;
}

// bindingFromEvent names a key press like "ctrl+shift+d" for storage.
export function bindingFromEvent(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): string {
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  if (event.shiftKey) parts.push("shift");
  parts.push(event.key === " " ? "space" : event.key.toLowerCase());
  return parts.join("+");
}

// matchesBinding checks a key press against one stored binding.
export function matchesBinding(
  event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean },
  binding: string,
): boolean {
  if (!binding) return false;
  const wanted = binding.split("+");
  const key = wanted[wanted.length - 1];
  const pressed = event.key === " " ? "space" : event.key.toLowerCase();
  if (pressed !== key) return false;
  if (wanted.includes("ctrl") !== (event.ctrlKey || event.metaKey)) return false;
  if (wanted.includes("alt") !== event.altKey) return false;
  // Shift is implied by symbols like "/" on some layouts; only enforce it
  // when the binding names it or the key is a plain letter with no modifiers.
  if (wanted.includes("shift") && !event.shiftKey) return false;
  return true;
}

// formatBinding shows "ctrl+shift+d" as "Ctrl+Shift+D".
export function formatBinding(binding: string): string {
  if (!binding) return "unbound";
  return binding.split("+").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("+");
}

export interface TextEdit { text: string; selectionStart: number; selectionEnd: number }

// A line spacer is blank lines inserted into the textarea value only, so a
// sandwiched panel (error annotation, peek definition) can sit between
// editor lines while the native caret, clicks, and selection stay aligned
// with the highlight layer. The real text never contains a spacer; these
// helpers translate between the two. Several spacers can stack, including
// under the same line.
export interface LineSpacer { start: number; length: number }

// spacerForLine locates where blank lines go: the end of the given line.
export function spacerForLine(text: string, line: number, count: number): LineSpacer {
  const lines = text.split("\n");
  const wanted = Math.min(Math.max(1, line), lines.length);
  const start = lines.slice(0, wanted).reduce((sum, entry) => sum + entry.length + 1, 0) - 1;
  return { start, length: count };
}

// sortedSpacers puts spacers in text order, dropping empty ones. The
// sort is stable, so same-line spacers keep the caller's panel order.
function sortedSpacers(spacers: LineSpacer | LineSpacer[]): LineSpacer[] {
  return (Array.isArray(spacers) ? [...spacers] : [spacers])
    .filter((spacer) => spacer.length > 0)
    .sort((left, right) => left.start - right.start);
}

// insertLineSpacers returns the padded textarea value for every spacer.
export function insertLineSpacers(text: string, spacers: LineSpacer[]): string {
  let padded = text;
  for (const spacer of sortedSpacers(spacers).reverse()) {
    padded = padded.slice(0, spacer.start) + "\n".repeat(spacer.length) + padded.slice(spacer.start);
  }
  return padded;
}

// insertLineSpacer returns the padded textarea value for one spacer.
export function insertLineSpacer(text: string, spacer: LineSpacer): string {
  return insertLineSpacers(text, [spacer]);
}

// paddedOffsetToReal maps a textarea offset back to the real text. Offsets
// inside a spacer collapse to the end of the line above it.
export function paddedOffsetToReal(offset: number, spacers: LineSpacer | LineSpacer[]): number {
  let shift = 0;
  for (const spacer of sortedSpacers(spacers)) {
    const paddedStart = spacer.start + shift;
    if (offset <= paddedStart) return offset - shift;
    if (offset <= paddedStart + spacer.length) return spacer.start;
    shift += spacer.length;
  }
  return offset - shift;
}

// realOffsetToPadded maps a real-text offset into the padded value.
export function realOffsetToPadded(offset: number, spacers: LineSpacer | LineSpacer[]): number {
  return offset + sortedSpacers(spacers)
    .filter((spacer) => offset > spacer.start)
    .reduce((sum, spacer) => sum + spacer.length, 0);
}

// stripLineSpacers recovers the real text after an edit to the padded
// value, by diffing old and new padded text and replaying the edit on
// the real text. Typing inside a spacer inserts at the end of the line
// above it.
export function stripLineSpacers(
  oldPadded: string,
  newPadded: string,
  spacers: LineSpacer | LineSpacer[],
): string {
  const sorted = sortedSpacers(spacers);
  let realOld = oldPadded;
  let shift = 0;
  for (const spacer of sorted) {
    const paddedStart = spacer.start + shift;
    realOld = realOld.slice(0, paddedStart - shift)
      + realOld.slice(paddedStart - shift + spacer.length);
    shift += spacer.length;
  }
  if (oldPadded === newPadded) return realOld;
  let prefix = 0;
  const shortest = Math.min(oldPadded.length, newPadded.length);
  while (prefix < shortest && oldPadded[prefix] === newPadded[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    oldPadded[oldPadded.length - 1 - suffix] === newPadded[newPadded.length - 1 - suffix]
  ) suffix += 1;
  const editEnd = oldPadded.length - suffix;
  const replacement = newPadded.slice(prefix, newPadded.length - suffix);
  const realStart = paddedOffsetToReal(prefix, sorted);
  const realEnd = paddedOffsetToReal(editEnd, sorted);
  return realOld.slice(0, realStart) + replacement + realOld.slice(realEnd);
}

// stripLineSpacer is stripLineSpacers for one spacer.
export function stripLineSpacer(oldPadded: string, newPadded: string, spacer: LineSpacer): string {
  return stripLineSpacers(oldPadded, newPadded, [spacer]);
}

// lineRange finds the start/end offsets of the lines a selection touches.
function lineRange(text: string, start: number, end: number): { from: number; to: number } {
  const from = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  let to = text.indexOf("\n", end);
  if (to === -1) to = text.length;
  return { from, to };
}

// duplicateLine copies the selected lines below themselves.
export function duplicateLine(text: string, start: number, end: number): TextEdit {
  const { from, to } = lineRange(text, start, end);
  const block = text.slice(from, to);
  const next = `${text.slice(0, to)}\n${block}${text.slice(to)}`;
  const shift = block.length + 1;
  return { text: next, selectionStart: start + shift, selectionEnd: end + shift };
}

// moveLine swaps the selected lines with the line above or below.
export function moveLine(text: string, start: number, end: number, direction: -1 | 1): TextEdit {
  const lines = text.split("\n");
  const startLine = text.slice(0, start).split("\n").length - 1;
  const endLine = text.slice(0, Math.max(start, end - 1)).split("\n").length - 1;
  const target = direction === -1 ? startLine - 1 : endLine + 1;
  if (target < 0 || target >= lines.length) return { text, selectionStart: start, selectionEnd: end };
  const block = lines.splice(startLine, endLine - startLine + 1);
  lines.splice(direction === -1 ? target : target - block.length + 1, 0, ...block);
  const next = lines.join("\n");
  const movedStartLine = direction === -1 ? startLine - 1 : startLine + 1;
  const offsetOf = (lineIndex: number) => lines.slice(0, lineIndex).reduce((sum, line) => sum + line.length + 1, 0);
  const column = start - (text.split("\n").slice(0, startLine).reduce((sum, line) => sum + line.length + 1, 0));
  const nextStart = offsetOf(movedStartLine) + column;
  return { text: next, selectionStart: nextStart, selectionEnd: nextStart + (end - start) };
}

// deleteLine removes the selected lines.
export function deleteLine(text: string, start: number, end: number): TextEdit {
  const { from, to } = lineRange(text, start, end);
  const removeTo = to < text.length ? to + 1 : to;
  const removeFrom = to === text.length && from > 0 ? from - 1 : from;
  const next = text.slice(0, removeFrom) + text.slice(removeTo);
  const caret = Math.min(removeFrom, next.length);
  return { text: next, selectionStart: caret, selectionEnd: caret };
}

// toggleComment comments or uncomments the selected lines with //.
export function toggleComment(text: string, start: number, end: number): TextEdit {
  const { from, to } = lineRange(text, start, end);
  const block = text.slice(from, to);
  const lines = block.split("\n");
  const allCommented = lines.every((line) => line.trim() === "" || line.trimStart().startsWith("//"));
  const nextBlock = lines
    .map((line) => {
      if (line.trim() === "") return line;
      if (allCommented) return line.replace(/^(\s*)\/\/ ?/, "$1");
      const indent = line.match(/^\s*/)?.[0] ?? "";
      return `${indent}// ${line.slice(indent.length)}`;
    })
    .join("\n");
  const next = text.slice(0, from) + nextBlock + text.slice(to);
  return { text: next, selectionStart: from, selectionEnd: from + nextBlock.length };
}

// indentLines adds or removes one indent level on the selected lines.
export function indentLines(
  text: string,
  start: number,
  end: number,
  direction: 1 | -1,
  lint: LintSettings,
): TextEdit {
  const { from, to } = lineRange(text, start, end);
  const unit = lint.indentStyle === "tabs" ? "\t" : " ".repeat(lint.indentWidth);
  const lines = text.slice(from, to).split("\n");
  const nextBlock = lines
    .map((line) => {
      if (direction === 1) return unit + line;
      if (line.startsWith("\t")) return line.slice(1);
      return line.replace(new RegExp(`^ {1,${lint.indentWidth}}`), "");
    })
    .join("\n");
  const next = text.slice(0, from) + nextBlock + text.slice(to);
  return { text: next, selectionStart: from, selectionEnd: from + nextBlock.length };
}

// findMatches returns match ranges for the find bar options.
export function findMatches(
  text: string,
  query: string,
  options: { caseSensitive: boolean; wholeWord: boolean; regex: boolean },
): { start: number; end: number }[] {
  if (!query) return [];
  let pattern: RegExp;
  try {
    const body = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = new RegExp(options.wholeWord ? `\\b(?:${body})\\b` : body, options.caseSensitive ? "g" : "gi");
  } catch {
    return [];
  }
  const matches: { start: number; end: number }[] = [];
  for (const match of text.matchAll(pattern)) {
    if (match[0].length === 0) continue;
    matches.push({ start: match.index, end: match.index + match[0].length });
    if (matches.length > 500) break;
  }
  return matches;
}

// findUndefinedCalls flags calls to names nothing in the file declares
// (feeeetch) on save, so the error shows without running the debugger.
// Heuristic: declared = imports, declarations, params, destructuring;
// member calls (x.y()) and known globals are never flagged.
const knownGlobals = new Set([
  "fetch", "setTimeout", "setInterval", "clearTimeout", "clearInterval",
  "setImmediate", "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame",
  "alert", "confirm", "prompt", "require", "eval", "parseInt", "parseFloat",
  "isNaN", "isFinite", "encodeURIComponent", "decodeURIComponent", "encodeURI",
  "decodeURI", "structuredClone", "atob", "btoa", "getComputedStyle",
  "Number", "String", "Boolean", "Array", "Object", "Promise", "Error",
  "TypeError", "RangeError", "SyntaxError", "ReferenceError", "RegExp",
  "Date", "Map", "Set", "WeakMap", "WeakSet", "Symbol", "BigInt", "Proxy",
  "Reflect", "JSON", "Math", "console", "process", "Buffer", "URL",
  "URLSearchParams", "TextEncoder", "TextDecoder", "AbortController",
  "FormData", "Headers", "Request", "Response", "Blob", "File", "Event",
  "CustomEvent", "HTMLElement", "document", "window", "globalThis",
  "describe", "it", "test", "expect", "beforeEach", "afterEach", "beforeAll", "afterAll",
]);
const callKeywords = new Set([
  "if", "for", "while", "switch", "catch", "return", "typeof", "new",
  "function", "class", "else", "do", "delete", "void", "in", "of",
  "instanceof", "await", "yield", "throw", "case",
]);

export function findUndefinedCalls(source: string): { name: string; line: number; message: string }[] {
  const masked = maskCommentsAndTemplates(scriptOnly(source))
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (match) => " ".repeat(match.length));
  const declared = new Set<string>();
  const addNames = (text: string) => {
    for (const match of text.matchAll(/[A-Za-z_$][\w$]*/g)) declared.add(match[0]);
  };
  for (const match of masked.matchAll(/\bimport\s+([\s\S]*?)\s+from\b/g)) addNames(match[1].replace(/\bas\b/g, " "));
  for (const match of masked.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) declared.add(match[1]);
  for (const match of masked.matchAll(/\b(?:const|let|var)\s*[{[]([^}\]]*)[}\]]/g)) addNames(match[1]);
  for (const match of masked.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g)) declared.add(match[1]);
  // Parameters: any parenthesised list followed by => or a body brace
  // after a function/method name. Names inside count as declared.
  for (const match of masked.matchAll(/\(([^()]*)\)\s*(?:=>|\{)/g)) {
    if (/[=<>!&|+\-*/%]/.test(match[1].replace(/=[^,)]*/g, ""))) continue;
    addNames(match[1]);
  }
  for (const match of masked.matchAll(/([A-Za-z_$][\w$]*)\s*=>/g)) declared.add(match[1]);
  const issues: { name: string; line: number; message: string }[] = [];
  const seen = new Set<string>();
  for (const match of masked.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = match[1];
    if (declared.has(name) || knownGlobals.has(name) || callKeywords.has(name)) continue;
    // A definition `name(...) {` (method) is a declaration, not a call.
    const after = masked.slice((match.index ?? 0) + match[0].length);
    const close = after.indexOf(")");
    if (close >= 0 && /^\s*(?::[^{]+)?\{/.test(after.slice(close + 1, close + 60))
      && !/^\s*(?:=>|;|,|\)|\.|\?)/.test(after.slice(close + 1, close + 10))
      && /(?:^|[{\n;,])\s*(?:async\s+|static\s+|get\s+|set\s+)*$/.test(masked.slice(0, match.index))) {
      declared.add(name);
      continue;
    }
    const line = lineAtOffset(masked, match.index ?? 0);
    const key = `${name}:${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({ name, line, message: `${name} is not defined in this file — check the spelling or import it.` });
  }
  return issues;
}
