// Pure helpers for agent write/run tools: permission rows, diff line
// kinds, JSON-safe job results. App.tsx owns fetching and rendering.

export type PermissionMode = "allow" | "ask" | "deny";

export interface PermissionClass {
  id: string;
  label: string;
  description: string;
  mode: PermissionMode;
}

export interface PermissionsData {
  permissions: Record<string, PermissionMode>;
  classes: PermissionClass[];
}

export interface Approval {
  id: string | number;
  project: string;
  tool: string;
  class: string;
  summary: string;
  detail?: string;
  diff?: string;
  createdAt?: string;
}

export interface ToolJob {
  id: string | number;
  project: string;
  tool: string;
  arguments?: Record<string, unknown>;
  createdAt?: string;
}

export interface BlockRef { file: string; name: string }

export interface ToolEvent {
  id: string | number;
  project?: string;
  tool?: string;
  summary?: string;
  blocks?: BlockRef[];
  files?: string[];
  edited?: boolean;
  checkpoint?: string | { id?: string };
  diff?: string;
  proposal?: unknown;
  createdAt?: string;
}

export interface JobResult {
  summary: string;
  data: Record<string, unknown>;
  blocks: BlockRef[];
  files: string[];
}

const permissionModes: PermissionMode[] = ["allow", "ask", "deny"];

// isPermissionMode checks one unknown value against the three modes.
export function isPermissionMode(value: unknown): value is PermissionMode {
  return permissionModes.includes(value as PermissionMode);
}

// permissionRows merges the class list with the saved modes. A class
// with no saved mode falls back to its own mode, then to "ask".
export function permissionRows(data: PermissionsData | null): PermissionClass[] {
  if (!data) return [];
  const classes = data.classes?.length
    ? data.classes
    : Object.keys(data.permissions ?? {}).map((id) => ({
        id, label: id, description: "", mode: "ask" as PermissionMode,
      }));
  return classes.map((entry) => ({
    ...entry,
    mode: isPermissionMode(data.permissions?.[entry.id])
      ? data.permissions[entry.id]
      : isPermissionMode(entry.mode) ? entry.mode : "ask",
  }));
}

// withPermission returns the permissions record after one mode change,
// keeping every other class as it was.
export function withPermission(
  data: PermissionsData,
  classId: string,
  mode: PermissionMode,
): Record<string, PermissionMode> {
  const next: Record<string, PermissionMode> = {};
  for (const row of permissionRows(data)) next[row.id] = row.mode;
  next[classId] = mode;
  return next;
}

export type DiffLineKind = "add" | "remove" | "context" | "meta";
export interface DiffLine { kind: DiffLineKind; text: string }

// diffLineKind classifies one unified-diff line. File headers and hunk
// markers are meta; a leading + or - is an added or removed line.
export function diffLineKind(line: string): DiffLineKind {
  if (/^(\+\+\+|---)(\s|$)/.test(line)) return "meta";
  if (/^(@@|diff --git|index |new file|deleted file|rename |similarity |Binary files)/.test(line)) return "meta";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "remove";
  return "context";
}

// diffLines splits a diff for display, capped so a huge diff cannot
// freeze the chat. hidden counts the lines past the cap.
export function diffLines(diff: string, cap = 400): { lines: DiffLine[]; hidden: number } {
  const all = String(diff ?? "").replace(/\r\n/g, "\n").split("\n");
  if (all.length && all[all.length - 1] === "") all.pop();
  return {
    lines: all.slice(0, cap).map((text) => ({ kind: diffLineKind(text), text })),
    hidden: Math.max(0, all.length - cap),
  };
}

// jsonSafeValue deep-caps a run output so it can go back to the agent
// as plain JSON: long strings/arrays/objects clipped, functions and
// cycles named instead of crashing the serialiser.
export function jsonSafeValue(value: unknown, depth = 0, seen = new Set<object>()): unknown {
  if (value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return "[function]";
  if (typeof value === "string") {
    return value.length > 2000 ? `${value.slice(0, 1999)}… (${value.length} chars)` : value;
  }
  if (!value || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return "[circular]";
  if (depth > 5) return "[object]";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const kept = value.slice(0, 50).map((entry) => jsonSafeValue(entry, depth + 1, seen));
      if (value.length > 50) kept.push(`… ${value.length - 50} more`);
      return kept;
    }
    const entries = Object.entries(value as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const [key, entry] of entries.slice(0, 50)) {
      out[key] = jsonSafeValue(entry, depth + 1, seen);
    }
    if (entries.length > 50) out["…"] = `${entries.length - 50} more keys`;
    return out;
  } finally {
    seen.delete(value);
  }
}

// cappedJson keeps one job result small enough to post back whole.
function cappedJson(value: unknown): unknown {
  const safe = jsonSafeValue(value);
  const text = JSON.stringify(safe) ?? "null";
  if (text.length <= 8000) return safe;
  return { truncated: true, preview: `${text.slice(0, 4000)}… (${text.length} chars)` };
}

// uniqueRefs dedupes block refs, keeping first-seen order.
function uniqueRefs(refs: BlockRef[]): BlockRef[] {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = `${ref.file}::${ref.name}`;
    if (!ref.file || !ref.name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface TestJobEntry {
  ok: boolean;
  error: string;
  test: { file: string; blockName: string; description: string };
}

// testJobResult shapes run_tests output for the agent. blockFile names
// the source file a tested block lives in, for the graph light.
export function testJobResult(
  results: TestJobEntry[],
  blockFile: (blockName: string) => string | undefined = () => undefined,
): JobResult {
  const passed = results.filter((result) => result.ok).length;
  const failures = results.filter((result) => !result.ok).map((result) => ({
    file: result.test.file,
    block: result.test.blockName,
    title: result.test.description,
    error: result.error,
  }));
  return {
    summary: `${passed}/${results.length} tests passed`,
    data: { total: results.length, passed, failed: failures.length, failures },
    blocks: uniqueRefs(results
      .filter((result) => result.test.blockName)
      .map((result) => ({ file: blockFile(result.test.blockName) ?? "", name: result.test.blockName }))),
    files: [...new Set(results.map((result) => result.test.file))],
  };
}

export interface RuleJobEntry {
  ok: boolean | null;
  scope: string;
  rule: { text: string; kind?: string };
  label?: string;
  detail: string;
  locations?: { file: string; line: number; column: number; snippet: string }[];
  locationCount?: number;
  validationIssues?: { severity: string; field: string; message: string; suggestion: string }[];
  evidence?: unknown;
}

// ruleJobResult shapes check_rules output. ok null means unchecked:
// counted apart, never as passed.
export function ruleJobResult(
  results: RuleJobEntry[],
  scopeFile: (scope: string) => string | undefined = () => undefined,
): JobResult {
  const passed = results.filter((result) => result.ok === true).length;
  const disabled = results.filter((result) => result.label === "disabled").length;
  const unchecked = results.filter((result) => result.ok === null && result.label !== "disabled").length;
  const invalid = results
    .filter((result) => result.validationIssues?.some((issue) => issue.severity === "error"))
    .map((result) => ({
      scope: result.scope, rule: result.rule.text,
      validationIssues: result.validationIssues,
    }));
  const failures = results.filter((result) => result.ok === false).map((result) => ({
    file: scopeFile(result.scope) ?? "",
    block: result.scope,
    rule: result.rule.text,
    error: result.detail,
    ...(result.locations?.length
      ? { locations: result.locations, locationCount: result.locationCount }
      : {}),
  }));
  return {
    summary: `${passed}/${results.length} rules held`
      + (failures.length ? `, ${failures.length} broken` : "")
      + (unchecked ? `, ${unchecked} unchecked` : "")
      + (invalid.length ? `, ${invalid.length} invalid definition${invalid.length === 1 ? "" : "s"}` : "")
      + (disabled ? `, ${disabled} skipped (disabled)` : ""),
    data: {
      total: results.length, passed, failed: failures.length, unchecked, disabled, failures,
      invalid,
      results: results.map((result) => ({
        scope: result.scope, rule: result.rule.text, kind: result.rule.kind,
        ok: result.ok, label: result.label, detail: result.detail,
        ...(result.locations?.length
          ? { locations: result.locations, locationCount: result.locationCount }
          : {}),
        ...(result.validationIssues?.length
          ? { validationIssues: result.validationIssues } : {}),
        evidence: result.evidence,
      })),
    },
    blocks: uniqueRefs(results
      .filter((result) => result.scope !== "project")
      .map((result) => ({ file: scopeFile(result.scope) ?? "", name: result.scope }))),
    files: [...new Set(results.map((result) => scopeFile(result.scope)).filter(Boolean) as string[])],
  };
}

export interface ChainJobStep {
  file: string;
  name: string;
  ok: boolean;
  output: unknown;
  error: string;
  durationMs: number;
  input?: unknown;
  snapshot?: unknown;
  callPath?: unknown;
  breakpointHits?: unknown;
  logpoints?: unknown;
  watches?: unknown;
}

export interface ChainJobDebug {
  snapshots?: unknown[];
  evaluations?: { expression: string; ok: boolean; value: unknown; error: string }[];
  breakpointHits?: unknown[];
  logpoints?: unknown[];
  note?: string;
}

// chainJobResult shapes run_chain output, outputs capped to plain JSON.
export function chainJobResult(
  steps: ChainJobStep[],
  total = steps.length,
  debug: ChainJobDebug = {},
): JobResult {
  const passed = steps.filter((step) => step.ok).length;
  const failed = steps.find((step) => !step.ok);
  return {
    summary: failed
      ? `Chain stopped at ${failed.name}: ${failed.error} (${passed}/${total} steps passed)`
      : `${passed}/${total} chain steps passed`,
    data: {
      steps: steps.map((step) => ({
        file: step.file,
        name: step.name,
        ok: step.ok,
        input: cappedJson(step.input),
        output: cappedJson(step.output),
        error: step.error ? String(step.error).slice(0, 1000) : "",
        durationMs: Math.round(step.durationMs * 10) / 10,
        ...(step.snapshot !== undefined ? { snapshot: cappedJson(step.snapshot) } : {}),
        ...(step.callPath !== undefined ? { callPath: step.callPath } : {}),
        ...(step.breakpointHits !== undefined ? { breakpointHits: step.breakpointHits } : {}),
        ...(step.logpoints !== undefined ? { logpoints: step.logpoints } : {}),
        ...(step.watches !== undefined ? { watches: cappedJson(step.watches) } : {}),
      })),
      ...(debug.snapshots ? { snapshots: debug.snapshots.map((entry) => cappedJson(entry)) } : {}),
      ...(debug.evaluations ? { evaluations: debug.evaluations.map((entry) => ({
        ...entry, value: cappedJson(entry.value),
      })) } : {}),
      ...(debug.breakpointHits ? { breakpointHits: debug.breakpointHits } : {}),
      ...(debug.logpoints ? { logpoints: debug.logpoints } : {}),
      ...(debug.note ? { debuggerNote: debug.note } : {}),
    },
    blocks: uniqueRefs(steps.map((step) => ({ file: step.file, name: step.name }))),
    files: [...new Set(steps.map((step) => step.file))],
  };
}

// basePath strips the test/source suffix so main.js and main.test.js
// compare as the same module.
function basePath(path: string): string {
  return path.replace(/\.test\.(js|mjs|cjs)$/, "").replace(/\.(js|mjs|cjs)$/, "");
}

// testMatchesJob decides whether one listed test is in a run_tests
// filter. File matches the test file or its source file; block matches
// the tested block or a title naming it.
export function testMatchesJob(
  test: { file: string; blockName: string; description: string },
  filter: { file?: string; block?: string },
): boolean {
  if (filter.file && test.file !== filter.file && basePath(test.file) !== basePath(filter.file)) {
    return false;
  }
  if (filter.block && test.blockName !== filter.block && !test.description.includes(filter.block)) {
    return false;
  }
  return true;
}

// firstChainValues maps a run_chain input object onto the first
// block's parameters by name. One parameter with no matching field
// receives the whole input, like the Debugger sample input.
export function firstChainValues(
  parameters: string[],
  input: Record<string, unknown>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const name of parameters) {
    if (name in input) values[name] = input[name];
  }
  if (parameters.length === 1 && !(parameters[0] in values) && Object.keys(input).length > 0) {
    values[parameters[0]] = input;
  }
  return values;
}
