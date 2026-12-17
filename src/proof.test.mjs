import assert from "node:assert/strict";
import test from "node:test";
import {
  boundedInputs, contractHolds, domainSize, generatedInputs,
  parseDomain, proofObligation, shrinkCounterexample,
} from "./proof.ts";
import { checkRules } from "./runner.ts";

const files = [{ path: "score.js", text: "export function clampScore(score) { return score > 100 ? 101 : score; }\n" }];
const blocks = [{ file: "score.js", blocks: [{
  id: "clampScore", name: "clampScore", kind: "function", startLine: 1, endLine: 1,
  startOffset: 0, endOffset: 10, code: "", inputs: ["score"], outputs: ["result"],
  exported: true, members: [], memberBlocks: [], source: "", calls: [],
}] }];

test("contract expressions evaluate without eval", () => {
  assert.equal(contractHolds("result >= 0 && result <= 100", { result: 50 }), true);
  assert.equal(contractHolds("length(items) == old.length", { items: [1], old: { length: 1 } }), true);
  assert.throws(() => contractHolds("fetch(url)", {}), /only allow/);
});

test("domains enumerate bounded and generate deterministically", () => {
  const domain = parseDomain('{"score":{"min":0,"max":2},"flag":{"values":[true,false]}}');
  assert.equal(domainSize(domain), 6);
  assert.equal(boundedInputs(domain).length, 6);
  assert.deepEqual(generatedInputs(domain, ["score"], 5, 7), generatedInputs(domain, ["score"], 5, 7));
});

test("shrinking finds a smaller counterexample", async () => {
  const shrunk = await shrinkCounterexample({ score: 500, name: "abcdef" },
    async (candidate) => candidate.score > 100);
  assert.equal(shrunk.score, 101);
  assert.equal(shrunk.name, "");
});

test("generated contract rule shrinks and labels honestly", async () => {
  const [result] = await checkRules(files, blocks, {
    "score.js::clampScore": [{
      text: "score stays in range", kind: "contract-generated", pattern: "",
      pre: "score >= 0", post: "result >= 0 && result <= 100",
      domain: '{"score":{"min":0,"max":500}}', seed: 3, cases: 50,
    }],
  }, [], {}, () => {});
  assert.equal(result.ok, false);
  assert.equal(result.label, "generated cases");
  assert.equal(result.evidence.counterexample.score, 101);
});

test("bounded contract rule is exhaustive inside its domain", async () => {
  const [result] = await checkRules(files, blocks, {
    "score.js::clampScore": [{
      text: "small scores pass through", kind: "contract-bounded", pattern: "",
      post: "result == score", domain: '{"score":{"min":0,"max":10}}',
    }],
  }, [], {}, () => {});
  assert.equal(result.ok, true);
  assert.equal(result.label, "bounded exhaustive");
  assert.equal(result.evidence.casesRun, 11);
});

test("proof obligation needs a model and exports SMT-LIB", () => {
  assert.throws(() => proofObligation({ text: "x", post: "result >= 0" }), /no result model/);
  const obligation = proofObligation({
    text: "clamped", pre: "score >= 0", post: "result >= 0 && result <= 100",
    domain: '{"score":{"min":0,"max":500}}',
    model: "result == min(100, max(0, score))",
  });
  assert.match(obligation, /\(declare-const score Int\)/);
  assert.match(obligation, /\(assert \(not \(and/);
  assert.match(obligation, /\(check-sat\)/);
});

test("proof rule only earns the proof label on unsat", async () => {
  const rule = {
    text: "clamped", kind: "contract-proof", pattern: "",
    post: "result <= 100", domain: '{"score":{"min":0,"max":500}}',
    model: "result == min(100, score)",
  };
  const [unchecked] = await checkRules(files, blocks,
    { "score.js::clampScore": [rule] }, [], {}, () => {});
  assert.equal(unchecked.ok, null);
  assert.equal(unchecked.label, "not checked yet");
  const [checked] = await checkRules(files, blocks,
    { "score.js::clampScore": [rule] }, [], {}, () => {},
    async () => ({ status: "unsat" }));
  assert.equal(checked.ok, true);
  assert.equal(checked.label, "proof checked (model)");
});
