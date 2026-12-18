// Performance evidence model: measured block calls, budgets, baselines,
// regression checks, heat values, and honest heap-memory reporting.
// Pure data in/out; the runner collector is the only measuring part.

export interface PerfBlockSample {
  calls: number;
  totalMs: number; // self time: nested measured calls subtracted
  inclusiveMs: number; // wall time including nested measured calls
  maxMs: number; // slowest single call, inclusive
  errors: number;
  memoryDeltaBytes?: number; // heap change across calls, when measurable
}

export interface PerfMemory {
  beforeBytes: number;
  afterBytes: number;
  deltaBytes: number;
  source: string; // "performance.memory" in Chromium, "process" in Node
}

export interface PerfRun {
  at: string;
  source: string;
  timings: Record<string, number>; // legacy last-total view, kept for old readers
  blocks: Record<string, PerfBlockSample>;
  memory?: PerfMemory | null;
}

export interface PerfBaselineEntry {
  averageMs: number;
  calls: number;
  totalMs: number;
}

export interface PerfBaseline {
  savedAt?: string;
  blocks: Record<string, PerfBaselineEntry>;
}

export interface PerfBudget {
  maxAverageMs?: number;
  maxCalls?: number;
  maxTotalMs?: number;
}

export interface PerformanceData {
  runs: PerfRun[];
  baseline: PerfBaseline;
  budgets: Record<string, PerfBudget>;
}

export interface PerfRow {
  key: string;
  file: string;
  name: string;
  runs: number;
  calls: number;
  totalMs: number;
  averageMs: number;
  lastMs: number;
  lastCalls: number;
  lastAverageMs: number;
  maxMs: number;
  p95AverageMs: number;
  share: number; // share of last-run self time, 0..1
  heat: number; // log-scaled share for graph colour, 0..1
  errors: number;
  memoryDeltaBytes: number | null;
  baseline: PerfBaselineEntry | null;
  deltaMs: number | null;
  deltaPercent: number | null;
  regression: "regression" | "improved" | "steady" | null;
  regressionReasons: string[];
  budget: PerfBudget;
  budgetBreaches: string[];
  slowest: boolean;
}

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const nonNegative = (value: unknown, fallback = 0): number =>
  Math.max(0, finite(value) ?? fallback);

// emptyPerformance is the no-history state.
export function emptyPerformance(): PerformanceData {
  return { runs: [], baseline: { blocks: {} }, budgets: {} };
}

// normalizeSample cleans one stored block sample; null when unusable.
function normalizeSample(raw: unknown): PerfBlockSample | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  const totalMs = nonNegative(entry.totalMs);
  const calls = Math.max(1, Math.round(nonNegative(entry.calls, 1)));
  const sample: PerfBlockSample = {
    calls,
    totalMs,
    inclusiveMs: nonNegative(entry.inclusiveMs, totalMs),
    maxMs: nonNegative(entry.maxMs, totalMs / calls),
    errors: Math.round(nonNegative(entry.errors)),
  };
  const memory = finite(entry.memoryDeltaBytes);
  if (memory !== null) sample.memoryDeltaBytes = memory;
  return sample;
}

// normalizeRun accepts new block samples and legacy timings-only runs.
// A legacy timing was one aggregated duration, so it reads as one call.
export function normalizeRun(raw: unknown): PerfRun | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  const blocks: Record<string, PerfBlockSample> = {};
  const rawBlocks = entry.blocks && typeof entry.blocks === "object"
    ? entry.blocks as Record<string, unknown> : {};
  for (const [key, value] of Object.entries(rawBlocks)) {
    const sample = normalizeSample(value);
    if (sample) blocks[key] = sample;
  }
  const timings: Record<string, number> = {};
  const rawTimings = entry.timings && typeof entry.timings === "object"
    ? entry.timings as Record<string, unknown> : {};
  for (const [key, value] of Object.entries(rawTimings)) {
    const ms = finite(value);
    if (ms === null) continue;
    timings[key] = Math.max(0, ms);
    if (!blocks[key]) {
      blocks[key] = {
        calls: 1, totalMs: timings[key], inclusiveMs: timings[key],
        maxMs: timings[key], errors: 0,
      };
    }
  }
  for (const [key, sample] of Object.entries(blocks)) {
    if (timings[key] === undefined) timings[key] = sample.totalMs;
  }
  if (Object.keys(blocks).length === 0) return null;
  const memoryRaw = entry.memory && typeof entry.memory === "object"
    ? entry.memory as Record<string, unknown> : null;
  const before = memoryRaw ? finite(memoryRaw.beforeBytes) : null;
  const after = memoryRaw ? finite(memoryRaw.afterBytes) : null;
  return {
    at: typeof entry.at === "string" ? entry.at : "",
    source: typeof entry.source === "string" ? entry.source : "run",
    timings,
    blocks,
    memory: before !== null && after !== null
      ? {
          beforeBytes: before, afterBytes: after, deltaBytes: after - before,
          source: typeof memoryRaw?.source === "string" ? memoryRaw.source : "heap",
        }
      : null,
  };
}

// normalizeBaseline accepts the new object and the legacy number map.
export function normalizeBaseline(raw: unknown): PerfBaseline {
  if (!raw || typeof raw !== "object") return { blocks: {} };
  const entry = raw as Record<string, unknown>;
  const source = entry.blocks && typeof entry.blocks === "object"
    ? entry.blocks as Record<string, unknown> : entry;
  const blocks: Record<string, PerfBaselineEntry> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === "savedAt") continue;
    const legacy = finite(value);
    if (legacy !== null) {
      blocks[key] = { averageMs: Math.max(0, legacy), calls: 1, totalMs: Math.max(0, legacy) };
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const item = value as Record<string, unknown>;
    const averageMs = nonNegative(item.averageMs);
    const calls = Math.max(1, Math.round(nonNegative(item.calls, 1)));
    blocks[key] = {
      averageMs, calls,
      totalMs: nonNegative(item.totalMs, averageMs * calls),
    };
  }
  return {
    savedAt: typeof entry.savedAt === "string" ? entry.savedAt : undefined,
    blocks,
  };
}

// normalizeBudgets keeps only positive finite limits.
export function normalizeBudgets(raw: unknown): Record<string, PerfBudget> {
  if (!raw || typeof raw !== "object") return {};
  const budgets: Record<string, PerfBudget> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const item = value as Record<string, unknown>;
    const budget: PerfBudget = {};
    for (const field of ["maxAverageMs", "maxCalls", "maxTotalMs"] as const) {
      const limit = finite(item[field]);
      if (limit !== null && limit > 0) budget[field] = field === "maxCalls" ? Math.round(limit) : limit;
    }
    if (Object.keys(budget).length) budgets[key] = budget;
  }
  return budgets;
}

// normalizePerformance cleans stored metadata, old or new shape.
export function normalizePerformance(raw: unknown): PerformanceData {
  if (!raw || typeof raw !== "object") return emptyPerformance();
  const entry = raw as Record<string, unknown>;
  return {
    runs: (Array.isArray(entry.runs) ? entry.runs : [])
      .map(normalizeRun).filter((run): run is PerfRun => run !== null).slice(-50),
    baseline: normalizeBaseline(entry.baseline),
    budgets: normalizeBudgets(entry.budgets),
  };
}

// heatLevel log-scales a share so small-but-real hot blocks still show.
export function heatLevel(share: number): number {
  if (!Number.isFinite(share) || share <= 0) return 0;
  return Math.min(1, Math.log10(1 + share * 999) / 3);
}

function percentile(values: number[], ratio: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(ratio * sorted.length) - 1)];
}

// regressionFor compares the last run with the baseline. A regression
// needs both a real ratio and a real absolute change, so timer noise on
// sub-millisecond blocks does not cry wolf.
function regressionFor(
  row: { lastAverageMs: number; lastCalls: number },
  baseline: PerfBaselineEntry | null,
): { state: PerfRow["regression"]; reasons: string[] } {
  if (!baseline) return { state: null, reasons: [] };
  const reasons: string[] = [];
  let worse = false;
  let better = false;
  const averageDelta = row.lastAverageMs - baseline.averageMs;
  if (baseline.averageMs > 0 && averageDelta > Math.max(0.1, baseline.averageMs * 0.2)) {
    worse = true;
    reasons.push(`avg +${Math.round((averageDelta / baseline.averageMs) * 100)}% vs baseline`);
  } else if (baseline.averageMs > 0 && -averageDelta > Math.max(0.1, baseline.averageMs * 0.2)) {
    better = true;
    reasons.push(`avg ${Math.round((averageDelta / baseline.averageMs) * 100)}% vs baseline`);
  }
  if (row.lastCalls > baseline.calls * 1.2 && row.lastCalls - baseline.calls >= 2) {
    worse = true;
    reasons.push(`calls ${baseline.calls} → ${row.lastCalls}`);
  }
  return { state: worse ? "regression" : better ? "improved" : "steady", reasons };
}

// budgetBreachesFor checks the last run against the block budget.
function budgetBreachesFor(
  row: { lastAverageMs: number; lastCalls: number; lastMs: number },
  budget: PerfBudget,
): string[] {
  const breaches: string[] = [];
  if (budget.maxAverageMs !== undefined && row.lastAverageMs > budget.maxAverageMs) {
    breaches.push(`avg ${row.lastAverageMs.toFixed(2)} ms > ${budget.maxAverageMs} ms budget`);
  }
  if (budget.maxCalls !== undefined && row.lastCalls > budget.maxCalls) {
    breaches.push(`${row.lastCalls} calls > ${budget.maxCalls} budget`);
  }
  if (budget.maxTotalMs !== undefined && row.lastMs > budget.maxTotalMs) {
    breaches.push(`total ${row.lastMs.toFixed(2)} ms > ${budget.maxTotalMs} ms budget`);
  }
  return breaches;
}

// summarizePerformance builds one row per block, hottest last run first.
export function summarizePerformance(data: PerformanceData): PerfRow[] {
  const lastRun = data.runs[data.runs.length - 1];
  const lastTotal = lastRun
    ? Object.values(lastRun.blocks).reduce((sum, sample) => sum + sample.totalMs, 0)
    : 0;
  const byKey = new Map<string, PerfBlockSample[]>();
  for (const run of data.runs) {
    for (const [key, sample] of Object.entries(run.blocks)) {
      byKey.set(key, [...(byKey.get(key) ?? []), sample]);
    }
  }
  const rows: PerfRow[] = [...byKey.entries()].map(([key, samples]) => {
    const calls = samples.reduce((sum, sample) => sum + sample.calls, 0);
    const totalMs = samples.reduce((sum, sample) => sum + sample.totalMs, 0);
    const last = lastRun?.blocks[key] ?? samples[samples.length - 1];
    const baseline = data.baseline.blocks[key] ?? null;
    const averageMs = calls ? totalMs / calls : 0;
    const lastAverageMs = last.calls ? last.totalMs / last.calls : 0;
    const share = lastRun?.blocks[key] && lastTotal > 0 ? last.totalMs / lastTotal : 0;
    const regression = regressionFor({ lastAverageMs, lastCalls: last.calls }, baseline);
    const budget = data.budgets[key] ?? {};
    const separator = key.indexOf("::");
    const memorySamples = samples
      .map((sample) => sample.memoryDeltaBytes)
      .filter((value): value is number => value !== undefined);
    return {
      key,
      file: separator >= 0 ? key.slice(0, separator) : "",
      name: separator >= 0 ? key.slice(separator + 2) : key,
      runs: samples.length,
      calls,
      totalMs,
      averageMs,
      lastMs: last.totalMs,
      lastCalls: last.calls,
      lastAverageMs,
      maxMs: Math.max(...samples.map((sample) => sample.maxMs)),
      p95AverageMs: percentile(
        samples.map((sample) => sample.calls ? sample.totalMs / sample.calls : 0), 0.95,
      ),
      share,
      heat: heatLevel(share),
      errors: samples.reduce((sum, sample) => sum + sample.errors, 0),
      memoryDeltaBytes: memorySamples.length
        ? memorySamples.reduce((sum, value) => sum + value, 0) : null,
      baseline,
      deltaMs: baseline ? lastAverageMs - baseline.averageMs : null,
      deltaPercent: baseline && baseline.averageMs > 0
        ? ((lastAverageMs - baseline.averageMs) / baseline.averageMs) * 100 : null,
      regression: regression.state,
      regressionReasons: regression.reasons,
      budget,
      budgetBreaches: budgetBreachesFor(
        { lastAverageMs, lastCalls: last.calls, lastMs: last.totalMs }, budget,
      ),
      slowest: false,
    };
  });
  rows.sort((a, b) => b.lastMs - a.lastMs || b.totalMs - a.totalMs);
  if (rows.length && rows[0].lastMs > 0) rows[0].slowest = true;
  return rows;
}

// baselineFromRows snapshots current last-run averages as the baseline.
export function baselineFromRows(rows: PerfRow[], savedAt = new Date().toISOString()): PerfBaseline {
  return {
    savedAt,
    blocks: Object.fromEntries(rows.map((row) => [row.key, {
      averageMs: row.lastAverageMs, calls: row.lastCalls, totalMs: row.lastMs,
    }])),
  };
}

// heapBytes reads JS heap size where the platform exposes it, else null.
// Chromium: performance.memory. Node: process.memoryUsage. Other
// browsers expose neither, and the UI says so instead of guessing.
export function heapBytes(): { bytes: number; source: string } | null {
  const perf = globalThis.performance as Performance & {
    memory?: { usedJSHeapSize?: number };
  } | undefined;
  const used = perf?.memory?.usedJSHeapSize;
  if (typeof used === "number" && Number.isFinite(used)) {
    return { bytes: used, source: "performance.memory" };
  }
  const proc = (globalThis as { process?: { memoryUsage?: () => { heapUsed: number } } }).process;
  try {
    const heapUsed = proc?.memoryUsage?.().heapUsed;
    if (typeof heapUsed === "number" && Number.isFinite(heapUsed)) {
      return { bytes: heapUsed, source: "process" };
    }
  } catch {
    // No measurable heap here.
  }
  return null;
}

// formatBytes renders a signed byte delta compactly.
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  const sign = bytes > 0 ? "+" : bytes < 0 ? "−" : "";
  const size = Math.abs(bytes);
  if (size < 1024) return `${sign}${Math.round(size)} B`;
  if (size < 1024 * 1024) return `${sign}${(size / 1024).toFixed(1)} KiB`;
  return `${sign}${(size / (1024 * 1024)).toFixed(2)} MiB`;
}

interface PerfFrame {
  key: string;
  started: number;
  heapBefore: number | null;
  childMs: number;
  outermost: boolean;
}

// PerformanceCollector counts and times measured block calls. Nested
// calls subtract from the parent, so totalMs is self time and shares
// add up. Async calls record when their promise settles.
export class PerformanceCollector {
  private samples = new Map<string, PerfBlockSample>();
  private stack: PerfFrame[] = [];
  readonly memoryBefore = heapBytes();

  // record adds one finished call. Self time is inclusive minus the
  // measured children that ran inside it.
  private record(frame: PerfFrame, ok: boolean) {
    const inclusiveMs = Math.max(0, performance.now() - frame.started);
    const selfMs = Math.max(0, inclusiveMs - frame.childMs);
    const parent = this.stack[this.stack.length - 1];
    if (parent && parent !== frame) parent.childMs += inclusiveMs;
    const sample = this.samples.get(frame.key) ?? {
      calls: 0, totalMs: 0, inclusiveMs: 0, maxMs: 0, errors: 0,
    };
    sample.calls += 1;
    sample.totalMs += selfMs;
    sample.inclusiveMs += inclusiveMs;
    sample.maxMs = Math.max(sample.maxMs, inclusiveMs);
    if (!ok) sample.errors += 1;
    // Heap delta only on the outermost frame: nested deltas would
    // double-count the same allocations, and GC makes it approximate.
    if (frame.outermost && frame.heapBefore !== null) {
      const after = heapBytes();
      if (after) {
        sample.memoryDeltaBytes = (sample.memoryDeltaBytes ?? 0)
          + (after.bytes - frame.heapBefore);
      }
    }
    this.samples.set(frame.key, sample);
  }

  // wrap returns a counting version of one block function or class.
  // Classes go through a Proxy so construction, statics, and
  // instanceof keep working.
  wrap<T>(key: string, entry: T): T {
    if (typeof entry !== "function") return entry;
    const collector = this;
    const target = entry as (...values: unknown[]) => unknown;
    const wrapped: typeof target = new Proxy(target, {
      get(original, property, receiver) {
        // The runner reads parameter names from source; a Proxy hides
        // them, so it can ask for the original through this key.
        if (property === "__codecelotOriginal") return original;
        return Reflect.get(original, property, receiver);
      },
      apply(original, thisValue, values) {
        const frame: PerfFrame = {
          key, started: performance.now(),
          heapBefore: heapBytes()?.bytes ?? null, childMs: 0,
          outermost: collector.stack.length === 0,
        };
        collector.stack.push(frame);
        let result: unknown;
        try {
          result = Reflect.apply(original, thisValue, values);
        } catch (error) {
          collector.stack = collector.stack.filter((item) => item !== frame);
          collector.record(frame, false);
          throw error;
        }
        if (result && typeof (result as { then?: unknown }).then === "function") {
          return (result as Promise<unknown>).then(
            (value) => {
              collector.stack = collector.stack.filter((item) => item !== frame);
              collector.record(frame, true);
              return value;
            },
            (error) => {
              collector.stack = collector.stack.filter((item) => item !== frame);
              collector.record(frame, false);
              throw error;
            },
          );
        }
        collector.stack = collector.stack.filter((item) => item !== frame);
        collector.record(frame, true);
        return result;
      },
      construct(original, values, newTarget): object {
        const frame: PerfFrame = {
          key, started: performance.now(),
          heapBefore: heapBytes()?.bytes ?? null, childMs: 0,
          outermost: collector.stack.length === 0,
        };
        collector.stack.push(frame);
        try {
          const instance: object = Reflect.construct(
            original as unknown as new (...items: unknown[]) => object, values,
            newTarget === wrapped ? original : newTarget,
          );
          collector.stack = collector.stack.filter((item) => item !== frame);
          collector.record(frame, true);
          return instance;
        } catch (error) {
          collector.stack = collector.stack.filter((item) => item !== frame);
          collector.record(frame, false);
          throw error;
        }
      },
    });
    return wrapped as T;
  }

  // recordResult adds a top-level result the collector did not wrap
  // (data values, component values), without double-counting wrapped
  // blocks already measured.
  recordResult(key: string, durationMs: number, ok: boolean) {
    if (this.samples.has(key)) return;
    this.samples.set(key, {
      calls: 1, totalMs: Math.max(0, durationMs),
      inclusiveMs: Math.max(0, durationMs), maxMs: Math.max(0, durationMs),
      errors: ok ? 0 : 1,
    });
  }

  // snapshot returns the measured samples plus run heap change.
  snapshot(): { blocks: Record<string, PerfBlockSample>; memory: PerfMemory | null } {
    const after = heapBytes();
    return {
      blocks: Object.fromEntries(
        [...this.samples.entries()].map(([key, sample]) => [key, { ...sample }]),
      ),
      memory: this.memoryBefore && after
        ? {
            beforeBytes: this.memoryBefore.bytes, afterBytes: after.bytes,
            deltaBytes: after.bytes - this.memoryBefore.bytes,
            source: after.source,
          }
        : null,
    };
  }

  get size(): number {
    return this.samples.size;
  }
}
