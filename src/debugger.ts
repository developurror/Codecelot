// Visual debugger depth: breakpoints, watch pins, snapshots, evaluate,
// and the lit call path. Pure logic only; App.tsx owns rendering and
// runner.ts owns execution. Pauses happen between blocks: a line
// breakpoint pauses before its containing block runs and points at the
// line, because plain browser JavaScript cannot freeze a running
// function mid-line. That limit is stated in the UI, not hidden.

import type { CodeBlock } from "./blocks.ts";
import {
  contractValuesEqual, evaluateContract, parseContractExpression,
} from "./proof.ts";

// Breakpoint is one stored pause/log mark. kind "block" pauses before
// the named block; kind "line" pauses before the block containing the
// line. condition is a safe expression over the block inputs (plus
// input/result/output/previous); logpoint prints instead of pausing.
export interface Breakpoint {
  id: string;
  file: string;
  blockName: string;
  line?: number; // 1-based whole-file line, line kind only
  kind: "block" | "line";
  enabled: boolean;
  condition?: string;
  logpoint?: string; // message template, {expression} parts evaluated
}

// WatchPin is one pinned safe expression, re-evaluated per snapshot.
// A tracked data pin also names its data block: its value is captured
// from that block's snapshots and carried into later snapshots, so
// selecting data nodes and tracking them shows their values per step.
export interface WatchPin {
  id: string;
  expression: string;
  label?: string;
  dataFile?: string;
  dataName?: string;
}

// DebuggerState is what the editor persists per project (localStorage).
export interface DebuggerState {
  breakpoints: Breakpoint[];
  watches: WatchPin[];
  pauseOnError: boolean;
}

export const emptyDebuggerState: DebuggerState = {
  breakpoints: [], watches: [], pauseOnError: false,
};

// CallPathEntry is one numbered frame of the lit call path.
export interface CallPathEntry {
  file: string;
  blockName: string;
  blockId?: string;
  line?: number;
  label: string;
}

// DebugSnapshot is one recorded moment: plain-data copies only, capped,
// so scrubbing back never re-runs anything and never holds live objects.
export interface DebugSnapshot {
  id: string;
  at: number;
  file: string;
  blockName: string;
  blockId?: string;
  line?: number;
  phase: "before" | "after" | "error";
  input: unknown;
  output: unknown;
  instance?: unknown;
  previous?: unknown;
  error?: string;
  durationMs?: number;
  callPath: CallPathEntry[];
  breakpointIds: string[];
  watches: WatchValue[];
}

export interface WatchValue {
  id: string;
  expression: string;
  ok: boolean;
  value: unknown;
  error: string;
  changed: boolean;
}

// DebugPause is handed to the UI when execution holds between blocks.
export interface DebugPause {
  reason: "breakpoint" | "step" | "error";
  file: string;
  block: CodeBlock;
  line?: number;
  breakpoints: Breakpoint[];
  snapshot: DebugSnapshot;
  message: string;
}

export type DebugResume = "continue" | "step" | "stop";

export interface BreakpointHit {
  breakpoint: Breakpoint;
  message: string; // logpoint text, or why it paused
  conditionError?: string;
}

const maxBreakpoints = 200;
const maxWatches = 50;
export const maxSnapshots = 100;

// snapshotValue deep-copies plain data with caps. Functions, cycles,
// dates, bigints, and class instances become plain named values, so a
// snapshot is honest about what it kept: state, not the live object.
export function snapshotValue(value: unknown, depth = 0, seen = new Set<object>()): unknown {
  if (value === undefined) return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "function") return `[function ${(value as { name?: string }).name || "anonymous"}]`;
  if (typeof value === "symbol") return String(value);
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
      const kept = value.slice(0, 50).map((entry) => snapshotValue(entry, depth + 1, seen));
      if (value.length > 50) kept.push(`… ${value.length - 50} more`);
      return kept;
    }
    const entries = Object.entries(value as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const [key, entry] of entries.slice(0, 50)) {
      out[key] = snapshotValue(entry, depth + 1, seen);
    }
    if (entries.length > 50) out["…"] = `${entries.length - 50} more keys`;
    return out;
  } finally {
    seen.delete(value);
  }
}

// debugContext builds the names a condition/watch/evaluate expression
// may use: each input by name, plus input, result, output, instance,
// previous (the output before this block), block, and file.
export function debugContext(input: {
  values?: Record<string, unknown>;
  output?: unknown;
  instance?: unknown;
  previous?: unknown;
  blockName?: string;
  file?: string;
}): Record<string, unknown> {
  const values = input.values ?? {};
  return {
    ...values,
    input: values,
    result: input.output,
    output: input.output,
    instance: input.instance,
    previous: input.previous,
    block: input.blockName ?? "",
    file: input.file ?? "",
  };
}

// evaluateDebugExpression runs one safe expression (the contract
// expression language: arithmetic, comparisons, fields, length(),
// contains(), …). No eval, no calls into project code, no mutation:
// evaluating can never change the paused program.
export function evaluateDebugExpression(
  expression: string,
  context: Record<string, unknown>,
): { ok: boolean; value: unknown; error: string } {
  const text = expression.trim();
  if (!text) return { ok: false, value: undefined, error: "Type an expression first, for example length(todos) or result.total." };
  try {
    const value = evaluateContract(parseContractExpression(text), context);
    return { ok: true, value: snapshotValue(value), error: "" };
  } catch (error) {
    return {
      ok: false,
      value: undefined,
      error: error instanceof Error ? error.message : "expression could not be read",
    };
  }
}

// validateDebugExpression checks an expression parses, for add forms.
export function validateDebugExpression(expression: string): string {
  const text = expression.trim();
  if (!text) return "";
  try {
    parseContractExpression(text);
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "expression could not be read";
  }
}

// breakpointId is stable per file/block/line so toggling finds it again.
export function breakpointId(file: string, blockName: string, line?: number): string {
  return line ? `${file}::${blockName}::line:${line}` : `${file}::${blockName}::block`;
}

// toggleBreakpoint adds or removes one breakpoint, returning the next
// list. Adding past the cap is refused by returning the list unchanged.
export function toggleBreakpoint(
  breakpoints: Breakpoint[],
  next: Omit<Breakpoint, "id" | "enabled"> & { enabled?: boolean },
): Breakpoint[] {
  const id = breakpointId(next.file, next.blockName, next.kind === "line" ? next.line : undefined);
  if (breakpoints.some((entry) => entry.id === id)) {
    return breakpoints.filter((entry) => entry.id !== id);
  }
  if (breakpoints.length >= maxBreakpoints) return breakpoints;
  return [...breakpoints, { ...next, id, enabled: next.enabled !== false }];
}

// blockForLine finds the smallest block containing a whole-file line.
export function blockForLine(blocks: CodeBlock[], line: number): CodeBlock | null {
  return blocks
    .filter((block) => line >= block.startLine && line <= block.endLine)
    .sort((left, right) => (left.endLine - left.startLine) - (right.endLine - right.startLine))[0]
    ?? null;
}

// matchingBreakpoints returns the enabled breakpoints that fire before
// this block runs, split into pauses and logpoints. A condition that
// cannot be read is reported on the hit and does not pause: a broken
// condition must not silently stop (or silently pass) a run.
export function matchingBreakpoints(
  breakpoints: Breakpoint[],
  file: string,
  block: CodeBlock,
  context: Record<string, unknown>,
): { pauses: BreakpointHit[]; logpoints: BreakpointHit[] } {
  const pauses: BreakpointHit[] = [];
  const logpoints: BreakpointHit[] = [];
  for (const breakpoint of breakpoints) {
    if (!breakpoint.enabled || breakpoint.file !== file) continue;
    const matches = breakpoint.kind === "block"
      ? breakpoint.blockName === block.name
      : breakpoint.line !== undefined
        && breakpoint.line >= block.startLine && breakpoint.line <= block.endLine;
    if (!matches) continue;
    if (breakpoint.condition?.trim()) {
      const checked = evaluateDebugExpression(breakpoint.condition, context);
      if (!checked.ok) {
        logpoints.push({
          breakpoint,
          message: `Breakpoint condition could not be read (${checked.error}); it did not pause.`,
          conditionError: checked.error,
        });
        continue;
      }
      if (checked.value !== true) continue;
    }
    if (breakpoint.logpoint !== undefined) {
      logpoints.push({ breakpoint, message: renderLogpoint(breakpoint.logpoint, context, block) });
    } else {
      pauses.push({
        breakpoint,
        message: breakpoint.kind === "line"
          ? `Line breakpoint ${file}:${breakpoint.line} — paused before ${block.name} runs (pauses are between blocks, not mid-line).`
          : `Breakpoint on ${block.name} — paused before it runs.`,
      });
    }
  }
  return { pauses, logpoints };
}

// renderLogpoint fills {expression} parts from the paused context.
// A part that cannot be read stays visible as {expression?} so the
// log line itself shows what failed instead of printing undefined.
export function renderLogpoint(
  template: string,
  context: Record<string, unknown>,
  block?: CodeBlock,
): string {
  const prefix = block ? `[${block.name}] ` : "";
  const body = template.replace(/\{([^{}]+)\}/g, (_whole, expression: string) => {
    const checked = evaluateDebugExpression(expression, context);
    if (!checked.ok) return `{${expression.trim()}?}`;
    return typeof checked.value === "string" ? checked.value : JSON.stringify(checked.value) ?? "undefined";
  });
  return prefix + body;
}

// watchValues evaluates every pin against one snapshot context and
// marks which changed since the previous snapshot's values.
export function watchValues(
  watches: WatchPin[],
  context: Record<string, unknown>,
  previous: WatchValue[] = [],
): WatchValue[] {
  return watches.map((watch) => {
    const checked = evaluateDebugExpression(watch.expression, context);
    const before = previous.find((entry) => entry.id === watch.id);
    return {
      id: watch.id,
      expression: watch.expression,
      ok: checked.ok,
      value: checked.value,
      error: checked.error,
      changed: before ? !contractValuesEqual(before.value, checked.value) : false,
    };
  });
}

// trackDataWatches adds one pin per selected data block, deduped by
// file + name. A manual pin with the same expression is upgraded in
// place instead of duplicated. Returns the new list (same reference
// when nothing changed, so callers can tell).
export function trackDataWatches(
  watches: WatchPin[],
  file: string,
  dataNames: string[],
): WatchPin[] {
  let next = watches;
  for (const dataName of dataNames) {
    if (!/^[A-Za-z_$][\w$]*$/.test(dataName)) continue;
    if (next.some((entry) => entry.dataName === dataName
      && (entry.dataFile ?? file) === file)) continue;
    const manual = next.findIndex((entry) => !entry.dataName
      && entry.expression === dataName);
    if (manual >= 0) {
      next = next.map((entry, index) => index === manual
        ? { ...entry, label: entry.label ?? dataName, dataFile: file, dataName }
        : entry);
    } else if (next.length < maxWatches) {
      next = [...next, {
        id: `data:${file}:${dataName}`,
        expression: dataName,
        label: dataName,
        dataFile: file,
        dataName,
      }];
    }
  }
  return next;
}

// captureTrackedData records tracked data values from one snapshot:
// only the data block's own finished ("after") moment counts, so an
// error or a before-pause never overwrites the last good value.
function captureTrackedData(
  values: Record<string, unknown>,
  snapshot: DebugSnapshot,
  watches: WatchPin[],
): void {
  if (snapshot.phase !== "after") return;
  for (const watch of watches) {
    if (watch.dataName === snapshot.blockName
      && (watch.dataFile === undefined || watch.dataFile === snapshot.file)) {
      values[watch.dataName] = snapshot.output;
    }
  }
}

// trackedDataValuesAt is the tracked data state at one snapshot index,
// for evaluate boxes that name a tracked data block directly.
export function trackedDataValuesAt(
  snapshots: DebugSnapshot[],
  watches: WatchPin[],
  index: number,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const snapshot of snapshots.slice(0, index + 1)) {
    captureTrackedData(values, snapshot, watches);
  }
  return values;
}

// watchRowsForSnapshots evaluates every pin against every snapshot in
// order. Tracked data values carry forward from their block's last
// finished snapshot and win over a same-named input field, because
// the pin promises the data node's value, not an argument shadow.
export function watchRowsForSnapshots(
  snapshots: DebugSnapshot[],
  watches: WatchPin[],
): WatchValue[][] {
  const dataValues: Record<string, unknown> = {};
  const rows: WatchValue[][] = [];
  for (const snapshot of snapshots) {
    captureTrackedData(dataValues, snapshot, watches);
    const input = snapshot.input && typeof snapshot.input === "object"
      ? snapshot.input as Record<string, unknown> : {};
    const evaluated = watchValues(watches, debugContext({
      values: { ...input, ...dataValues },
      output: snapshot.output, instance: snapshot.instance,
      previous: snapshot.previous,
      blockName: snapshot.blockName, file: snapshot.file,
    }), rows[rows.length - 1] ?? []);
    rows.push(evaluated.map((row, index) => {
      const watch = watches[index];
      return watch.dataName && watch.expression === watch.dataName
        && !(watch.dataName in dataValues)
        ? { ...row, ok: false, value: undefined, error: "not recorded yet" }
        : row;
    }));
  }
  return rows;
}

let snapshotCounter = 0;

// makeSnapshot records one moment with plain-data copies.
export function makeSnapshot(input: {
  file: string;
  block: CodeBlock;
  phase: DebugSnapshot["phase"];
  values?: Record<string, unknown>;
  output?: unknown;
  instance?: unknown;
  previous?: unknown;
  error?: string;
  durationMs?: number;
  line?: number;
  callPath?: CallPathEntry[];
  breakpointIds?: string[];
  watches?: WatchValue[];
  at?: number;
}): DebugSnapshot {
  const at = input.at ?? Date.now();
  snapshotCounter += 1;
  return {
    id: `${at}-${snapshotCounter}-${input.block.id}-${input.phase}`,
    at,
    file: input.file,
    blockName: input.block.name,
    blockId: input.block.id,
    line: input.line,
    phase: input.phase,
    input: snapshotValue(input.values ?? {}),
    output: snapshotValue(input.output),
    instance: input.instance === undefined ? undefined : snapshotValue(input.instance),
    previous: snapshotValue(input.previous),
    error: input.error,
    durationMs: input.durationMs,
    callPath: input.callPath ?? [],
    breakpointIds: input.breakpointIds ?? [],
    watches: input.watches ?? [],
  };
}

// appendSnapshot keeps the newest maxSnapshots moments.
export function appendSnapshot(
  snapshots: DebugSnapshot[],
  snapshot: DebugSnapshot,
): DebugSnapshot[] {
  const next = [...snapshots, snapshot];
  return next.length > maxSnapshots ? next.slice(next.length - maxSnapshots) : next;
}

// callPathFromBlocks numbers an ordered run (chain or step order) as
// the lit path: 1 called into 2, 2 into 3, in run order.
export function callPathFromBlocks(
  file: string,
  blocks: CodeBlock[],
  upto?: number,
): CallPathEntry[] {
  const kept = upto === undefined ? blocks : blocks.slice(0, upto + 1);
  return kept.map((block) => ({
    file,
    blockName: block.name,
    blockId: block.id,
    line: block.startLine,
    label: block.name,
  }));
}

// callPathFromStack maps a real error stack onto known blocks, caller
// first. Frames naming no known block are skipped, consecutive repeats
// collapse, and the result is capped so a deep stack stays readable.
export function callPathFromStack(
  stack: string,
  known: { file: string; block: CodeBlock }[],
): CallPathEntry[] {
  const byName = new Map<string, { file: string; block: CodeBlock }>();
  for (const entry of known) {
    if (!byName.has(entry.block.name)) byName.set(entry.block.name, entry);
    for (const member of entry.block.members) {
      const label = `${entry.block.name}.${member}`;
      if (!byName.has(label)) byName.set(label, entry);
      if (!byName.has(member)) byName.set(member, entry);
    }
  }
  const frames: CallPathEntry[] = [];
  for (const line of String(stack ?? "").split("\n")) {
    const match = line.match(/at\s+(?:async\s+)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*\(/)
      ?? line.match(/^\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)@/);
    if (!match) continue;
    const found = byName.get(match[1]) ?? byName.get(match[1].split(".").pop() ?? "");
    if (!found) continue;
    const entry: CallPathEntry = {
      file: found.file,
      blockName: found.block.name,
      blockId: found.block.id,
      line: found.block.startLine,
      label: match[1],
    };
    if (frames[frames.length - 1]?.blockId !== entry.blockId) frames.push(entry);
  }
  // Stacks list the throwing frame first; the lit path reads caller
  // to callee, so reverse into call order.
  return frames.reverse().slice(-12);
}

// litWireKeys returns graph wire keys (producer -> caller, the graph's
// direction) lit by a call path (caller -> callee, run order): each
// consecutive pair lights the wire between them, whichever way the
// stored wire points.
export function litWireKeys(
  path: CallPathEntry[],
  wires: { fromId: string; toId: string }[],
): Set<string> {
  const lit = new Set<string>();
  const wireKeys = new Set(wires.map((wire) => `${wire.fromId}->${wire.toId}`));
  for (let index = 1; index < path.length; index += 1) {
    const caller = path[index - 1].blockId;
    const callee = path[index].blockId;
    if (!caller || !callee) continue;
    if (wireKeys.has(`${callee}->${caller}`)) lit.add(`${callee}->${caller}`);
    if (wireKeys.has(`${caller}->${callee}`)) lit.add(`${caller}->${callee}`);
  }
  return lit;
}

// sanitizeDebuggerState reads persisted/agent-supplied debugger state
// defensively: unknown shapes drop out, caps apply, expressions that
// do not parse are kept but flagged by validation at use time.
export function sanitizeDebuggerState(raw: unknown): DebuggerState {
  const source = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const breakpoints: Breakpoint[] = [];
  if (Array.isArray(source.breakpoints)) {
    for (const item of source.breakpoints.slice(0, maxBreakpoints)) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      const file = typeof entry.file === "string" ? entry.file.trim() : "";
      const blockName = typeof entry.blockName === "string"
        ? entry.blockName.trim()
        : typeof entry.block === "string" ? entry.block.trim() : "";
      const line = typeof entry.line === "number" && Number.isFinite(entry.line)
        ? Math.max(1, Math.floor(entry.line)) : undefined;
      const kind = entry.kind === "line" || (entry.kind === undefined && line !== undefined)
        ? "line" : "block";
      if (!file || (!blockName && kind === "block") || (kind === "line" && line === undefined)) continue;
      breakpoints.push({
        id: typeof entry.id === "string" && entry.id
          ? entry.id : breakpointId(file, blockName, kind === "line" ? line : undefined),
        file,
        blockName,
        line: kind === "line" ? line : undefined,
        kind,
        enabled: entry.enabled !== false,
        condition: typeof entry.condition === "string" && entry.condition.trim()
          ? entry.condition.trim().slice(0, 500) : undefined,
        logpoint: typeof entry.logpoint === "string"
          ? entry.logpoint.slice(0, 500) : undefined,
      });
    }
  }
  const watches: WatchPin[] = [];
  const rawWatches = Array.isArray(source.watches)
    ? source.watches
    : Array.isArray(source.watch) ? source.watch : [];
  for (const item of rawWatches.slice(0, maxWatches)) {
    const expression = typeof item === "string"
      ? item.trim()
      : item && typeof item === "object"
        && typeof (item as Record<string, unknown>).expression === "string"
        ? ((item as Record<string, unknown>).expression as string).trim() : "";
    if (!expression) continue;
    const entry = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const dataName = typeof entry.dataName === "string"
      && /^[A-Za-z_$][\w$]*$/.test(entry.dataName.trim())
      ? entry.dataName.trim() : undefined;
    watches.push({
      id: typeof entry.id === "string" && entry.id ? entry.id : `watch:${expression}`,
      expression: expression.slice(0, 500),
      label: typeof entry.label === "string" ? entry.label.slice(0, 80) : undefined,
      dataFile: dataName && typeof entry.dataFile === "string" && entry.dataFile.trim()
        ? entry.dataFile.trim().slice(0, 500) : undefined,
      dataName,
    });
  }
  return {
    breakpoints,
    watches,
    pauseOnError: source.pauseOnError === true,
  };
}
