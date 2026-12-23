// Pure proposal-apply logic: text in, new text out. Append proposals
// never replace an existing block; replace proposals swap one named
// block; file proposals replace (or create) the whole file.
import { parseBlocks } from "./blocks.ts";
import { appendCodeToFile } from "./editor.ts";
import { matchingTestFile } from "./nativeTests.ts";
import {
  normalizeRuleLanguage, validateRuleDefinition, type RuleValidationIssue,
} from "./proof.ts";
import type { Rule, RuleKind } from "./runner.ts";

export type { RuleValidationIssue } from "./proof.ts";

export type ProposalMode = "append" | "replace" | "file";

export interface ProposalChange {
  file: string;
  blockName?: string;
  mode?: ProposalMode;
  // Draft proposals carry newCode; propose_change carries code. Either
  // one is the proposed text, code winning when both are present.
  newCode?: string;
  code?: string;
  diff?: string;
  // Rule proposals carry the structured rule itself. The file name
  // ".codecelot/rules" is only the proposal target; accepting stores
  // this object in .codecelot/project.json, never as a text file.
  rule?: Rule;
  ruleIssues?: RuleValidationIssue[]; // definition errors block Accept; warnings are shown
  testIssues?: TestPlacementIssue[]; // misplaced tests / wrong assertions block Accept
}

// TestPlacementIssue is one plain fix for a drafted test: wrong file
// (inside the component/source) or assertions its suite does not have.
export interface TestPlacementIssue {
  field: string;
  message: string;
  suggestion: string;
  severity: "error";
}

export interface NormalizedProposal extends ProposalChange {
  title: string;
  description?: string;
  newCode: string;
}


const ruleKinds: RuleKind[] = [
  "static-contains", "static-forbids", "runtime-no-throw", "generated-no-throw",
  "contract-generated", "contract-bounded", "contract-proof",
];

const ruleKindAliases: Record<string, RuleKind> = {
  contains: "static-contains",
  forbids: "static-forbids",
  "must-contain": "static-contains",
  "must-not-contain": "static-forbids",
  runtime: "runtime-no-throw",
  generated: "contract-generated",
  bounded: "contract-bounded",
  exhaustive: "contract-bounded",
  proof: "contract-proof",
  "contract generated": "contract-generated",
  "contract bounded": "contract-bounded",
  "contract proof": "contract-proof",
};

function ruleTextValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

const reasoningMarkers = [
  "wait —", "wait -", "hmm", "i should", "i need to", "final json",
  "the junk", "description must be", "expected shape", "this is a rule draft",
  "run check_rules", "i cannot", "i can't unemit", "let me ",
];

// cleanRuleText keeps one plain sentence; leaked agent reasoning in a
// rule text/description is dropped, never stored or displayed.
export function cleanRuleText(text: string, fallback = ""): string {
  const sentences = text.replace(/\s+/g, " ").split(/(?<=[.!?])\s+/);
  for (const sentence of sentences) {
    const clean = sentence.trim();
    const lower = clean.toLowerCase();
    if (!clean || clean.length > 220) continue;
    if (reasoningMarkers.some((marker) => lower.includes(marker))) continue;
    if (promptLeakMarkers.some((marker) => lower.includes(marker))) continue;
    return clean;
  }
  return fallback;
}

function ruleNumberValue(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" ? value
    : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

function parsedRuleObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entry = value as Record<string, unknown>;
    if (entry.rule && typeof entry.rule === "object" && !Array.isArray(entry.rule)) {
      return entry.rule as Record<string, unknown>;
    }
    return entry;
  }
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  if (!text.startsWith("{")) return null;
  try {
    return parsedRuleObject(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

// inferRuleFromText is the fallback for a model that ignored the
// structured rule shape. It only fills fields the words state plainly
// (a forbidden token, a page/result bound, a clamp proof); anything
// else stays an editable static rule with no pattern, which checks as
// not checked rather than pretending to pass.
function inferRuleFromText(text: string): Rule {
  const clean = text.trim().replace(/\s+/g, " ");
  const lower = clean.toLowerCase();
  const base: Rule = { text: clean, kind: "static-forbids", pattern: "", enabled: true };

  const keyed: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(kind|pattern|pre|precondition|post|postcondition|invariant|domain|model|seed|cases|template|language)\s*[:=]\s*(.+)$/i);
    if (match) keyed[match[1].toLowerCase()] = match[2].trim();
  }
  if (Object.keys(keyed).length > 0) {
    return normalizeRule({
      text: clean,
      kind: keyed.kind ?? (keyed.model ? "contract-proof" : keyed.post || keyed.postcondition ? "contract-generated" : "static-forbids"),
      pattern: keyed.pattern,
      pre: keyed.pre ?? keyed.precondition,
      post: keyed.post ?? keyed.postcondition,
      invariant: keyed.invariant,
      domain: keyed.domain,
      model: keyed.model,
      seed: keyed.seed,
      cases: keyed.cases,
      template: keyed.template,
      language: keyed.language,
    }, clean) ?? base;
  }

  if (/\bclamp(?:ed|ing|s)?\b/.test(lower) && /\b(proof|prove|model|bound|between|range)\b/.test(lower)) {
    const bounds = lower.match(/between\s+(-?\d+(?:\.\d+)?)\s+and\s+(-?\d+(?:\.\d+)?)/);
    const low = bounds ? Number(bounds[1]) : 0;
    const high = bounds ? Number(bounds[2]) : 100;
    return {
      ...base,
      kind: "contract-proof",
      post: `result >= ${low} && result <= ${high}`,
      domain: JSON.stringify({ score: { min: low - 200, max: high + 200 } }),
      model: `result == min(${high}, max(${low}, score))`,
      cases: 100,
      seed: 1,
    };
  }

  const pageBound = lower.match(/\bpage\b[^.]*\b(?:never below|at least|minimum(?: of)?|>=)\s*(-?\d+(?:\.\d+)?)/)
    ?? lower.match(/\bresult\b[^.]*\b(?:never below|at least|minimum(?: of)?|>=)\s*(-?\d+(?:\.\d+)?)/);
  if (pageBound && /\b(page|result)\b/.test(lower)) {
    const bound = Number(pageBound[1]);
    const input = /\bpage\b/.test(lower) ? "page" : "score";
    return {
      ...base,
      kind: "contract-generated",
      post: `result >= ${bound}`,
      domain: JSON.stringify({ [input]: { min: 0, max: 200 } }),
      cases: 100,
      seed: 1,
    };
  }

  const range = lower.match(/\bresult\b[^.]*\bbetween\s+(-?\d+(?:\.\d+)?)\s+and\s+(-?\d+(?:\.\d+)?)/);
  if (range) {
    const low = Number(range[1]);
    const high = Number(range[2]);
    return {
      ...base,
      kind: lower.includes("proof") ? "contract-proof" : "contract-generated",
      post: `result >= ${low} && result <= ${high}`,
      domain: JSON.stringify({ score: { min: low - 100, max: high + 100 } }),
      ...(lower.includes("proof") ? { model: `result == min(${high}, max(${low}, score))` } : {}),
      cases: 100,
      seed: 1,
    };
  }

  const lengthBound = lower.match(/\blength\(result\)\s*<=\s*(\d+)/)
    ?? lower.match(/\bresult\b[^.]*\bnever longer than\s+(\d+)\s+characters?\b/);
  if (lengthBound) {
    return {
      ...base,
      kind: "contract-generated",
      post: `length(result) <= ${lengthBound[1]}`,
      domain: JSON.stringify({ name: { type: "string", alphabet: "abc XYZ-_", minLength: 0, maxLength: 80 } }),
      cases: 100,
      seed: 1,
    };
  }
  if (/\bsorted\(result\)/.test(lower) || /\bresult\b[^.]*\balways sorted\b/.test(lower)) {
    return {
      ...base,
      kind: "contract-generated",
      post: "sorted(result)",
      domain: JSON.stringify({ items: { type: "array", items: { min: -5, max: 20 }, minLength: 0, maxLength: 6 } }),
      cases: 100,
      seed: 1,
    };
  }

  const forbidden = clean.match(/\b(?:must not contain|never (?:use|call|contain)|no)\s+[`'"]?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/i);
  if (forbidden && !["rule", "operation", "result", "text"].includes(forbidden[1].toLowerCase())) {
    return { ...base, pattern: forbidden[1] };
  }
  const quoted = clean.match(/[`'"]([^`'"]{1,80})[`'"]/);
  if (quoted && /\b(no|never|forbid|must not)\b/i.test(clean)) {
    return { ...base, pattern: quoted[1] };
  }
  return base;
}

// normalizeRule validates one structured rule from an agent proposal.
// Unknown kinds and fields are dropped; contract fields stay strings,
// domain may arrive as a JSON object, and counts are clamped to the
// same limits the Rules tab offers.
export function normalizeRule(raw: unknown, fallbackText = ""): Rule | null {
  const entry = parsedRuleObject(raw) ?? parsedRuleObject(fallbackText);
  if (!entry) {
    const text = cleanRuleText(ruleTextValue(raw)) || cleanRuleText(fallbackText);
    return text ? inferRuleFromText(text) : null;
  }
  const text = cleanRuleText(ruleTextValue(entry.text))
    || cleanRuleText(ruleTextValue(entry.title))
    || cleanRuleText(ruleTextValue(entry.description))
    || cleanRuleText(fallbackText);
  if (!text) return null;
  const rawKind = ruleTextValue(entry.kind).toLowerCase();
  const kind = ruleKinds.includes(rawKind as RuleKind)
    ? rawKind as RuleKind
    : ruleKindAliases[rawKind];
  if (!kind) {
    // A plain-language object with no usable kind gets the same
    // plain-words inference as a text-only draft.
    if (!ruleTextValue(entry.pattern) && !ruleTextValue(entry.post) && !ruleTextValue(entry.model)) {
      return inferRuleFromText(text);
    }
    return null;
  }
  const domain = typeof entry.domain === "string" ? entry.domain.trim()
    : entry.domain && typeof entry.domain === "object" ? JSON.stringify(entry.domain) : "";
  const rule: Rule = {
    text,
    kind,
    pattern: ruleTextValue(entry.pattern),
    enabled: entry.enabled !== false,
  };
  const pre = ruleTextValue(entry.pre) || ruleTextValue(entry.precondition);
  const post = ruleTextValue(entry.post) || ruleTextValue(entry.postcondition);
  const invariant = ruleTextValue(entry.invariant);
  const model = ruleTextValue(entry.model);
  const template = ruleTextValue(entry.template);
  const language = normalizeRuleLanguage(ruleTextValue(entry.language));
  if (pre) rule.pre = pre;
  if (post) rule.post = post;
  if (invariant) rule.invariant = invariant;
  if (domain) rule.domain = domain;
  if (model) rule.model = model;
  if (template) rule.template = template;
  if (language) rule.language = language;
  if (kind === "contract-generated" || kind === "contract-proof") {
    rule.cases = ruleNumberValue(entry.cases, 100, 1, 1000);
    rule.seed = ruleNumberValue(entry.seed, 1, -2147483648, 2147483647);
  }
  return rule;
}

// ruleFromProposal is the structured rule a ".codecelot/rules"
// proposal adds, from its rule object, a JSON newCode, or plain words.
export function ruleFromProposal(proposal: ProposalChange): Rule | null {
  if (proposal.file !== ".codecelot/rules") return null;
  return normalizeRule(proposal.rule, proposalCode(proposal))
    ?? normalizeRule(proposalCode(proposal));
}

// proposalCode is the proposed text, whichever field carried it.
export function proposalCode(proposal: ProposalChange): string {
  return proposal.code ?? proposal.newCode ?? "";
}

const proposalModes: ProposalMode[] = ["append", "replace", "file"];

const testFilePattern = /\.(test|spec)\.(js|mjs|cjs|jsx|ts|mts|cts|tsx)$/i;
const codecelotAssertPattern = /\b(assertEqual|assertTrue|assertThrows)\s*\(/g;

function definedNames(code: string): Set<string> {
  const names = new Set<string>();
  for (const match of code.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(match[1]);
  }
  for (const match of code.matchAll(/\bimport\s*\{([^}]*)\}/g)) {
    for (const part of match[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return names;
}

// testPlacementIssues checks where a drafted test lands and which
// assertions it uses. Tests belong in the matching test file beside
// the source (PostCard.vue -> PostCard.test.ts), never inside the
// component/source, unless the project already uses in-source Vitest
// tests. assertTrue/assertEqual/assertThrows exist only in
// Codecelot's own .test.js harness; a native .test.ts file uses its
// suite's assertions (expect(...).toBe/toEqual), so assertTrue there
// is simply not defined.
export function testPlacementIssues(
  proposal: ProposalChange,
  options: { inSourceTestsUsed?: boolean; nativeRunner?: string | null } = {},
): TestPlacementIssue[] {
  const file = proposal.file.replace(/\\/g, "/");
  if (!file || file === ".codecelot/rules") return [];
  const code = proposalCode(proposal);
  if (!code.trim()) return [];
  const issues: TestPlacementIssue[] = [];
  const inSource = /\bimport\.meta\.vitest\b/.test(code);
  const testCall = /\b(?:test|it|describe)\s*\(\s*(["'`])/.test(code)
    && (/\bexpect\s*\(/.test(code) || /\bassert(?:Equal|True|Throws)?\s*\(/.test(code)
      || /\bdescribe\s*\(/.test(code) || inSource);
  if (!testFilePattern.test(file) && (inSource || testCall) && !options.inSourceTestsUsed) {
    const target = matchingTestFile(file);
    issues.push({
      field: "file",
      severity: "error",
      message: inSource
        ? `This puts an in-source Vitest test (import.meta.vitest) inside ${file}.`
        : `This puts a unit test inside ${file} instead of its test file.`,
      suggestion: `Put the test in ${target} beside the source (or the project's existing nearby test folder), import the component/module there, and drop the import.meta.vitest wrapper. In-source tests are only for projects that already use them.`,
    });
  }
  const defined = definedNames(code);
  const harnessAsserts = [...code.matchAll(codecelotAssertPattern)]
    .map((match) => match[1])
    .filter((name, index, all) => all.indexOf(name) === index && !defined.has(name));
  const nativeTestFile = /\.(test|spec)\.(ts|mts|cts|tsx)$/i.test(file)
    || (testFilePattern.test(file)
      && (options.nativeRunner === "vitest" || options.nativeRunner === "jest"));
  if (nativeTestFile && harnessAsserts.length) {
    issues.push({
      field: "assertions",
      severity: "error",
      message: `${harnessAsserts.join(", ")} ${harnessAsserts.length === 1 ? "is" : "are"} not defined in ${file}; those helpers exist only in Codecelot's own .test.js harness.`,
      suggestion: "Use the suite's assertions: import { describe, expect, it } from \"vitest\" (or the Jest globals) and write expect(value).toBe(true) / expect(actual).toEqual(expected).",
    });
  }
  if (testFilePattern.test(file) && options.nativeRunner === null && /\bexpect\s*\(/.test(code)
    && !defined.has("expect")) {
    issues.push({
      field: "assertions",
      severity: "error",
      message: `expect(...) is not defined in ${file}; no native test suite is detected for this project.`,
      suggestion: "Either use Codecelot's harness assertions (assertEqual/assertTrue/assertThrows in a .test.js file) or set up the project's native suite first, then use its expect(...).",
    });
  }
  return issues;
}

export function formatTestPlacementIssues(issues: TestPlacementIssue[]): string {
  return issues.map((issue) => `${issue.message} Fix: ${issue.suggestion}`).join(" ");
}


// Phrases from Codecelot's own draft instructions. A model echoing them
// into a title, description, or reply is leakage, not a summary.
const promptLeakMarkers = [
  "newcode is", "fill every field", "no bare array",
  "expected return format", "draft turn", "blockname is the rule",
  "accepting stores", "never send only plain language",
  "put the drafted", "keep any reply text", "kind is static-forbids",
  "proposal's newcode", "do not put a separate code fence",
  "never repeat these instructions",
  "you are the agent inside codecelot", "test harness contract",
  "when tools are offered", "propose at most 5 changes",
  'structured "rule" object carries', "return only that shape",
  "never quote, recite, or summarize these instructions",
  "be concise by default", "add project-wide rule", "draft a new",
];


// stripEchoedInstructions drops sentences that echo Codecelot's own
// instructions and exact repeats, keeping the model's actual answer.
// An all-echo reply falls back to a short greeting.
export function stripEchoedInstructions(text: string): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    const clean = sentence.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    const key = lower.replace(/\s+/g, " ");
    if (promptLeakMarkers.some((marker) => lower.includes(marker))) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(clean);
  }
  const clean = kept.join(" ").trim();
  return clean || (text.trim() ? "Hi — what would you like to work on?" : "");
}

// proposalSummary collapses text to its first sentence, capped.
// Leaked draft instructions return the fallback instead.
export function proposalSummary(text: string, fallback = "", limit = 160): string {
  let clean = text.trim().replace(/\s+/g, " ");
  const lower = clean.toLowerCase();
  if (!clean || promptLeakMarkers.some((marker) => lower.includes(marker))
    || reasoningMarkers.some((marker) => lower.includes(marker))) {
    return fallback;
  }
  const end = clean.search(/[.!?](\s|$)/);
  if (end >= 0) clean = clean.slice(0, end + 1);
  if (clean.length > limit) {
    const cut = clean.lastIndexOf(" ", limit);
    clean = `${clean.slice(0, cut > limit / 2 ? cut : limit).trim()}…`;
  }
  return clean;
}

// normalizeProposal validates one raw proposal from the server (draft
// format or propose_change format) into the card shape. Null means the
// proposal cannot be shown or applied safely.
export function normalizeProposal(raw: unknown): NormalizedProposal | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  const file = typeof entry.file === "string" ? entry.file.trim() : "";
  const rawCode = typeof entry.code === "string" ? entry.code
    : typeof entry.newCode === "string" ? entry.newCode : null;
  const rule = file === ".codecelot/rules"
    ? normalizeRule(entry.rule, rawCode ?? "") ?? normalizeRule(rawCode ?? "")
    : undefined;
  const ruleIssues = rule ? validateRuleDefinition(rule, {
    scope: typeof entry.blockName === "string" && entry.blockName ? "block" : "project",
    blockName: typeof entry.blockName === "string" ? entry.blockName : undefined,
  }) : undefined;
  const code = rawCode ?? rule?.text ?? null;
  if (!file || code === null) return null;
  const mode = proposalModes.includes(entry.mode as ProposalMode)
    ? entry.mode as ProposalMode
    : undefined;
  const blockName = typeof entry.blockName === "string" && entry.blockName
    ? entry.blockName : undefined;
  const fallbackTitle = rule?.text
    ? proposalSummary(rule.text, `Change ${file}`, 100)
    : mode === "file" ? `Write ${file}` : `Change ${file}`;
  const title = proposalSummary(
    typeof entry.title === "string" ? entry.title : "", fallbackTitle, 100);
  const description = proposalSummary(
    typeof entry.description === "string" ? entry.description : "");
  const rawTestIssues = Array.isArray(entry.testIssues)
    ? entry.testIssues.filter((issue): issue is TestPlacementIssue =>
      Boolean(issue) && typeof issue === "object"
      && typeof (issue as TestPlacementIssue).message === "string")
    : undefined;
  const testIssues = rawTestIssues?.length
    ? rawTestIssues
    : testPlacementIssues({ file, blockName, mode, newCode: code });
  return {
    title,
    file,
    blockName,
    mode,
    newCode: code,
    code,
    description: description && description !== title ? description : undefined,
    diff: typeof entry.diff === "string" && entry.diff ? entry.diff : undefined,
    ...(rule ? { rule } : {}),
    ...(ruleIssues?.length ? { ruleIssues } : {}),
    ...(testIssues.length ? { testIssues } : {}),
  };
}

// declaredNames lists top-level names new code declares (class, function,
// variable, or imported binding). Test calls declare none.
export function declaredNames(code: string): string[] {
  const names: string[] = [];
  for (const block of parseBlocks(code)) {
    const blockNames = block.kind === "import" ? block.members : [block.name];
    for (const name of blockNames) {
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

// isAppendProposal decides append vs replace. Append mode, test files,
// and proposals with no target block always append.
export function isAppendProposal(proposal: ProposalChange): boolean {
  if (proposal.mode === "append") return true;
  if (proposal.mode === "replace" || proposal.mode === "file") return false;
  return !proposal.blockName || testFilePattern.test(proposal.file);
}

// proposalActionLabel says plainly what Accept will do.
export function proposalActionLabel(proposal: ProposalChange): string {
  if (proposal.file === ".codecelot/rules") {
    return proposal.blockName ? `Add rule for ${proposal.blockName}` : "Add project-wide rule";
  }
  if (proposal.mode === "file") {
    return `Write ${proposal.file} (whole file)`;
  }
  if (!isAppendProposal(proposal)) {
    return `Replace ${proposal.blockName} in ${proposal.file}`;
  }
  const declared = declaredNames(proposalCode(proposal));
  if (declared.length > 0) return `Append to ${proposal.file} · new ${declared.join(", ")}`;
  if (proposal.blockName) return `Append to ${proposal.file} · for ${proposal.blockName}`;
  return `Append to ${proposal.file}`;
}

// withoutComments blanks comment text (newlines kept, strings kept),
// so code quoted inside a comment does not count as present. A small
// scanner, not a parser: regex literals and triple-quoted strings can
// still fool it, which only ever makes the check stricter.
function withoutComments(text: string, file: string): string {
  const hashComments = /\.(py|rb|sh|bash|zsh|ya?ml|toml)$/i.test(file);
  const htmlComments = /\.(vue|html?|md)$/i.test(file);
  // UTF-16 units, so indexes line up with text.length/indexOf even
  // when the file contains astral characters (emoji in strings).
  const clean = text.split("");
  const blank = (from: number, to: number) => {
    for (let at = from; at < to; at += 1) {
      if (clean[at] !== "\n") clean[at] = " ";
    }
  };
  let quote = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1] ?? "";
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote || (char === "\n" && quote !== "`")) quote = "";
    } else if (char === "\"" || char === "'" || char === "`") {
      quote = char;
    } else if (!hashComments && char === "/" && next === "/") {
      // Not in #-comment languages: there // is floor division.
      const end = text.indexOf("\n", index);
      blank(index, end < 0 ? text.length : end);
      index = (end < 0 ? text.length : end) - 1;
    } else if (!hashComments && char === "/" && next === "*") {
      const close = text.indexOf("*/", index + 2);
      const end = close < 0 ? text.length : close + 2;
      blank(index, end);
      index = end - 1;
    } else if (htmlComments && text.startsWith("<!--", index)) {
      const close = text.indexOf("-->", index + 4);
      const end = close < 0 ? text.length : close + 3;
      blank(index, end);
      index = end - 1;
    } else if (hashComments && char === "#") {
      const end = text.indexOf("\n", index);
      blank(index, end < 0 ? text.length : end);
      index = (end < 0 ? text.length : end) - 1;
    }
  }
  return clean.join("");
}

// proposalCodePresent verifies the exact proposed code is in file text
// outside comments. Accept must not report applied when a stale draft,
// a failed write, or a commented-out copy hid that it never landed.
export function proposalCodePresent(text: string, proposal: ProposalChange): boolean {
  const code = withoutComments(proposalCode(proposal), proposal.file).trim();
  return Boolean(code) && withoutComments(text, proposal.file).includes(code);
}

// proposalAlreadyApplied reports the proposal is already in the file,
// so Accept is a no-op instead of rewriting. Presence alone is not
// proof: file mode must equal the whole file (a later edit means the
// proposal is not what is on disk, and rewriting would clobber that
// edit), replace mode must equal the target block's current code (the
// new code sitting in a comment, or another block, proves nothing),
// and append mode must be present outside comments.
export function proposalAlreadyApplied(text: string, proposal: ProposalChange): boolean {
  const code = proposalCode(proposal).trim();
  if (!code) return false;
  if (proposal.mode === "file") return text.trim() === code;
  if (!isAppendProposal(proposal) && proposal.blockName) {
    const blocks = parseBlocks(text, proposal.file);
    const target = blocks.find((block) => block.name === proposal.blockName)
      ?? blocks.flatMap((block) => block.memberBlocks.map((member) => ({
        name: member.name, fullName: `${block.name}.${member.name}`, code: member.code,
      }))).find((member) =>
        member.name === proposal.blockName || member.fullName === proposal.blockName);
    return target ? target.code.trim() === code : false;
  }
  return proposalCodePresent(text, proposal);
}

// proposalCodeHash is FNV-1a over UTF-8 bytes; the server computes
// the same hash to match a synced state to its resumed proposal
// without resending the whole proposed code.
export function proposalCodeHash(code: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(code)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

// appendCode adds code at the end, refusing names the file already has.
// Exact code already present is a no-op, so retrying Accept cannot
// duplicate a drafted test.
function appendCode(baseText: string, proposal: ProposalChange): string {
  if (proposalCodePresent(baseText, proposal)) return baseText;
  const existingNames = new Set(declaredNames(baseText));
  const duplicate = declaredNames(proposalCode(proposal)).find((name) => existingNames.has(name));
  if (duplicate) {
    throw new Error(
      `Cannot append to ${proposal.file}: ${duplicate} already exists in that file. ` +
      `Rename the new block, or ask for a replacement proposal instead. Nothing was changed.`,
    );
  }
  return appendCodeToFile(baseText, proposalCode(proposal));
}

// applyProposalToText returns the file text after accepting one proposal.
// Append mode never replaces, even when blockName matches an existing
// block (a drafted test's blockName names the block under test). File
// mode is the whole file, exactly as proposed, new or existing.
export function applyProposalToText(baseText: string, proposal: ProposalChange): string {
  if (proposal.testIssues?.length) {
    throw new Error(
      `Test placement needs fixing before it can be applied: ${formatTestPlacementIssues(proposal.testIssues)} Nothing was changed.`,
    );
  }
  if (proposal.mode === "file") return proposalCode(proposal);
  if (!isAppendProposal(proposal) && proposal.blockName) {
    const target = parseBlocks(baseText).find((block) => block.name === proposal.blockName);
    if (!target) {
      // A replace that cannot find its block must not silently append
      // and then report applied.
      throw new Error(`Cannot replace ${proposal.blockName} in ${proposal.file}: that block was not found. Nothing was changed.`);
    }
    return baseText.slice(0, target.startOffset) + proposalCode(proposal).trimEnd() + baseText.slice(target.endOffset);
  }
  return appendCode(baseText, proposal);
}
