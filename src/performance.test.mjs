// Performance depth: legacy normalization, call counts, heat, budgets,
// baseline regressions, collector self time, honest memory.
import assert from "node:assert/strict";
import test from "node:test";
import {
  PerformanceCollector, baselineFromRows, formatBytes, heatLevel,
  normalizePerformance, summarizePerformance,
} from "./performance.ts";

const sample = (calls, totalMs, extra = {}) => ({
  calls, totalMs, inclusiveMs: totalMs, maxMs: totalMs / calls, errors: 0, ...extra,
});

test("legacy timings and baseline normalize to one call each", () => {
  const data = normalizePerformance({
    runs: [{ at: "t", source: "graph", timings: { "main.js::load": 12 } }],
    baseline: { "main.js::load": 10 },
  });
  assert.equal(data.runs[0].blocks["main.js::load"].calls, 1);
  assert.equal(data.baseline.blocks["main.js::load"].averageMs, 10);
  const [row] = summarizePerformance(data);
  assert.equal(row.name, "load");
  assert.equal(row.lastCalls, 1);
  assert.equal(row.deltaPercent, 20);
  assert.equal(row.regression, "steady", "exactly +20% is not a regression");
});

test("rows carry calls, share, heat, p95, errors, memory", () => {
  const data = normalizePerformance({
    runs: [
      { blocks: { "a.js::hot": sample(10, 100), "a.js::cold": sample(1, 1) } },
      {
        blocks: {
          "a.js::hot": sample(20, 300, { errors: 2, memoryDeltaBytes: 2048 }),
          "a.js::cold": sample(1, 1),
        },
        memory: { beforeBytes: 1000, afterBytes: 3000, source: "performance.memory" },
      },
    ],
    baseline: { savedAt: "t", blocks: { "a.js::hot": { averageMs: 10, calls: 10, totalMs: 100 } } },
    budgets: { "a.js::hot": { maxAverageMs: 12, maxCalls: 15, maxTotalMs: 1000 } },
  });
  const rows = summarizePerformance(data);
  const hot = rows[0];
  assert.equal(hot.name, "hot");
  assert.equal(hot.slowest, true);
  assert.equal(hot.calls, 30);
  assert.equal(hot.lastCalls, 20);
  assert.equal(hot.lastAverageMs, 15);
  assert.equal(hot.p95AverageMs, 15);
  assert.ok(hot.share > 0.99);
  assert.ok(hot.heat > 0.99);
  assert.equal(hot.errors, 2);
  assert.equal(hot.memoryDeltaBytes, 2048);
  assert.equal(hot.regression, "regression");
  assert.match(hot.regressionReasons.join(" "), /avg \+50%/);
  assert.match(hot.regressionReasons.join(" "), /calls 10 → 20/);
  assert.equal(hot.budgetBreaches.length, 2);
  assert.equal(data.runs[1].memory.deltaBytes, 2000);
  const baseline = baselineFromRows(rows, "later");
  assert.equal(baseline.blocks["a.js::hot"].calls, 20);
});

test("timer noise on tiny blocks is not a regression", () => {
  const data = normalizePerformance({
    runs: [{ blocks: { "a.js::tiny": sample(1, 0.05) } }],
    baseline: { "a.js::tiny": 0.01 },
  });
  assert.equal(summarizePerformance(data)[0].regression, "steady");
});

test("heat log scale and byte formatting", () => {
  assert.equal(heatLevel(0), 0);
  assert.ok(heatLevel(0.01) > 0.25 && heatLevel(0.01) < 0.35);
  assert.equal(heatLevel(1), 1);
  assert.equal(formatBytes(null), "—");
  assert.equal(formatBytes(512), "+512 B");
  assert.equal(formatBytes(-2048), "−2.0 KiB");
  assert.equal(formatBytes(3 * 1024 * 1024), "+3.00 MiB");
});

test("collector counts nested calls with self time and errors", async () => {
  const collector = new PerformanceCollector();
  const inner = collector.wrap("a.js::inner", (value) => value + 1);
  const outer = collector.wrap("a.js::outer", async (value) => {
    let total = 0;
    for (let index = 0; index < 3; index += 1) total += inner(value);
    return total;
  });
  assert.equal(await outer(1), 6);
  const boom = collector.wrap("a.js::boom", () => { throw new Error("no"); });
  assert.throws(() => boom(), /no/);
  const { blocks, memory } = collector.snapshot();
  assert.equal(blocks["a.js::inner"].calls, 3);
  assert.equal(blocks["a.js::outer"].calls, 1);
  assert.ok(blocks["a.js::outer"].inclusiveMs >= blocks["a.js::outer"].totalMs);
  assert.equal(blocks["a.js::boom"].errors, 1);
  // Node exposes process heap; the snapshot says which source it used.
  assert.ok(memory === null || memory.source === "process");
});

test("collector wraps classes without breaking instanceof", () => {
  const collector = new PerformanceCollector();
  class Cat {
    constructor(name) { this.name = name; }
    meow() { return "meow"; }
    static make() { return new Cat("lady"); }
  }
  const Wrapped = collector.wrap("a.js::Cat", Cat);
  const cat = new Wrapped("lady");
  assert.ok(cat instanceof Wrapped);
  assert.ok(cat instanceof Cat);
  assert.equal(cat.meow(), "meow");
  assert.equal(Wrapped.make().name, "lady");
  assert.equal(collector.snapshot().blocks["a.js::Cat"].calls, 1);
});
