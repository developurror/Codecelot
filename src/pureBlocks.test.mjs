// Pure block client tests: batching, unavailable caching, honest
// reasons when the agent container cannot run a block.
import assert from "node:assert/strict";
import test from "node:test";
import { createPureBlockExecutor, pureBlockFile } from "./pureBlocks.ts";

const block = {
  name: "clampScore", kind: "function", inputs: ["score"],
  code: "function clampScore(score) { return score; }",
};
const sources = [{ path: "src/score.ts", text: "export function clampScore(score: number) { return score; }" }];

test("executor posts file text and inputs, returns results", async () => {
  const calls = [];
  const executor = createPureBlockExecutor({
    project: "palette-app",
    sourceFiles: sources,
    post: async (path, body) => {
      calls.push({ path, body });
      return { available: true, results: body.inputs.map((input) => ({ ok: true, output: input.score })) };
    },
  });
  const reply = await executor("src/score.ts", block, [{ score: 5 }]);
  assert.equal(reply.available, true);
  assert.equal(reply.results[0].output, 5);
  assert.equal(calls[0].path, "/api/agent/pure-blocks");
  assert.equal(calls[0].body.project, "palette-app");
  assert.match(calls[0].body.block.text, /clampScore/);
});

test("unavailable reason is cached per block", async () => {
  let calls = 0;
  const executor = createPureBlockExecutor({
    project: "palette-app",
    sourceFiles: sources,
    post: async () => {
      calls += 1;
      return { available: false, reason: 'the block uses imported "api"', results: [] };
    },
  });
  const first = await executor("src/score.ts", block, [{ score: 1 }]);
  const second = await executor("src/score.ts", block, [{ score: 2 }]);
  assert.equal(first.available, false);
  assert.match(second.reason, /imported "api"/);
  assert.equal(calls, 1);
});

test("agent down becomes an unavailable reason, not a throw", async () => {
  const executor = createPureBlockExecutor({
    project: "palette-app",
    sourceFiles: sources,
    post: async () => { throw new Error("agent container is not running"); },
  });
  const reply = await executor("src/score.ts", block, [{ score: 1 }]);
  assert.equal(reply.available, false);
  assert.match(reply.reason, /not running/);
});

test("pureBlockFile covers TS/Vue and not plain JS registry files", () => {
  for (const file of ["Feed.vue", "api.ts", "x.tsx", "y.mts"]) {
    assert.equal(pureBlockFile(file), true, file);
  }
  assert.equal(pureBlockFile("main.py"), false);
});
