import assert from "node:assert/strict";
import test from "node:test";
import {
  boundedInputs, contractHolds, domainCount, domainSize, generatedInputs,
  parseDomain, proofObligation, ruleFromTemplate, ruleTemplates,
  ruleValidationErrors, validateRuleDefinition,
  shrinkCounterexample,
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

test("proof rule earns the combined label only when Z3 and drift guard hold", async () => {
  const matchingFiles = [{ path: "score.js", text: "export function clampScore(score) { return Math.min(100, score); }\n" }];
  const rule = {
    text: "clamped", kind: "contract-proof", pattern: "",
    post: "result <= 100", domain: '{"score":{"min":0,"max":500}}',
    model: "result == min(100, score)", cases: 20,
  };
  const [unchecked] = await checkRules(matchingFiles, blocks,
    { "score.js::clampScore": [rule] }, [], {}, () => {});
  assert.equal(unchecked.ok, null);
  assert.equal(unchecked.label, "not checked yet");
  assert.equal(unchecked.evidence.drift.status, "held");
  const [checked] = await checkRules(matchingFiles, blocks,
    { "score.js::clampScore": [rule] }, [], {}, () => {},
    async () => ({ status: "unsat" }));
  assert.equal(checked.ok, true);
  assert.equal(checked.label, "proof checked (model) + generated drift guard");
  assert.equal(checked.evidence.drift.status, "held");
  assert.ok(checked.evidence.casesRun > 0);
});

test("model drift is a stale-model failure even when Z3 proves the model", async () => {
  const rule = {
    text: "clamped", kind: "contract-proof", pattern: "",
    post: "result <= 100", domain: '{"score":{"min":0,"max":500}}',
    model: "result == min(100, score)", cases: 20,
  };
  // The fixture block returns 101 above 100: the model is stale.
  const [result] = await checkRules(files, blocks,
    { "score.js::clampScore": [rule] }, [], {}, () => {},
    async () => ({ status: "unsat" }));
  assert.equal(result.ok, false);
  assert.equal(result.label, "model drift (generated cases)");
  assert.match(result.detail, /stale model warning/);
  assert.equal(result.evidence.drift.status, "broken");
  assert.equal(result.evidence.savedCounterexample.score, 101);
  assert.match(result.evidence.warning, /stale model/);
});

test("proof without a runnable block is not a pass for the code", async () => {
  const [result] = await checkRules(files, blocks, {}, [{
    text: "clamped", kind: "contract-proof", pattern: "",
    post: "result <= 100", domain: '{"score":{"min":0,"max":500}}',
    model: "result == min(100, score)",
  }], {}, () => {}, async () => ({ status: "unsat" }));
  assert.equal(result.ok, null);
  assert.equal(result.label, "proof checked (model)");
  assert.match(result.detail, /not a pass for the code/);
  assert.match(result.evidence.warning, /stale-model warning/);
});

test("saved counterexamples replay first and exactly", async () => {
  const rule = {
    text: "score stays in range", kind: "contract-generated", pattern: "",
    post: "result >= 0 && result <= 100",
    domain: '{"score":{"min":0,"max":10}}', seed: 3, cases: 5,
    savedCounterexamples: [{ score: 101 }],
  };
  const [broken] = await checkRules(files, blocks,
    { "score.js::clampScore": [rule] }, [], {}, () => {});
  assert.equal(broken.ok, false);
  assert.match(broken.detail, /replayed saved counterexample/);
  assert.deepEqual(broken.evidence.counterexample, { score: 101 });
  assert.equal(broken.evidence.replayedSavedCounterexamples, 1);
  assert.equal(broken.evidence.casesRun, 1);
  assert.equal(broken.ruleKey, "score.js::clampScore");
  assert.equal(broken.ruleIndex, 0);

  const matchingFiles = [{ path: "score.js", text: "export function clampScore(score) { return Math.min(100, Math.max(0, score)); }\n" }];
  const [held] = await checkRules(matchingFiles, blocks,
    { "score.js::clampScore": [rule] }, [], {}, () => {});
  assert.equal(held.ok, true);
  assert.equal(held.evidence.replayedSavedCounterexamples, 1);
  assert.match(held.detail, /replayed saved counterexample/);
});

test("richer domains cover strings, arrays, objects, and sequences", () => {
  const domain = parseDomain(JSON.stringify({
    name: { type: "string", alphabet: "ab", minLength: 0, maxLength: 2 },
    items: { type: "array", items: { min: 0, max: 1 }, minLength: 0, maxLength: 2 },
    account: { type: "object", fields: { balance: { min: 0, max: 2 }, open: { type: "boolean" } } },
    operations: { type: "sequence", operations: { values: ["add", "remove"] }, minLength: 0, maxLength: 2 },
  }));
  assert.equal(domainCount(domain.name), 7);
  assert.equal(domainCount(domain.items), 7);
  assert.equal(domainCount(domain.account), 6);
  assert.equal(domainCount(domain.operations), 7);
  assert.equal(domainSize(domain), 7 * 7 * 6 * 7);
  const bounded = boundedInputs(domain);
  assert.equal(bounded.length, domainSize(domain));
  assert.deepEqual(bounded[0], { name: "", items: [], account: { balance: 0, open: false }, operations: [] });
  assert.deepEqual(generatedInputs(domain, [], 5, 9), generatedInputs(domain, [], 5, 9));
  assert.equal(generatedInputs(domain, [], 2, 9)[1].name, "bb");
  assert.throws(() => parseDomain('{"x":{"type":"wat"}}'), /unknown domain type/);
  assert.throws(() => parseDomain('{"x":{"type":"array"}}'), /items spec/);
});

test("contract helpers cover sorted, unique, sum, and text checks", () => {
  assert.equal(contractHolds("sorted(result) == true && unique(result) == true && sum(result) == 6", { result: [1, 2, 3] }), true);
  assert.equal(contractHolds("contains(items, 2) && startsWith(name, \"a\") && endsWith(name, \"z\")", { items: [2], name: "az" }), true);
  assert.equal(contractHolds("sorted(result) == true", { result: [2, 1] }), false);
});

test("rule templates build editable rules and check", async () => {
  assert.deepEqual(ruleTemplates.map((template) => template.id), [
    "range", "conservation", "idempotence", "sorted",
    "no-duplicates", "never-deletes", "sequence-state", "string-boundary",
  ]);
  for (const template of ruleTemplates) {
    const rule = ruleFromTemplate(template.id, "values");
    assert.equal(rule.template, template.id);
    assert.equal(rule.kind, "contract-generated");
    parseDomain(rule.domain);
  }
  const sortFiles = [{ path: "sort.js", text: "export function sortItems(items) { return [...items].sort((a, b) => a - b); }\n" }];
  const sortBlocks = [{ file: "sort.js", blocks: [{
    id: "sortItems", name: "sortItems", kind: "function", startLine: 1, endLine: 1,
    startOffset: 0, endOffset: 10, code: "", inputs: ["items"], outputs: ["result"],
    exported: true, members: [], memberBlocks: [], source: "", calls: [],
  }] }];
  const [sorted] = await checkRules(sortFiles, sortBlocks,
    { "sort.js::sortItems": [ruleFromTemplate("sorted", "items")] }, [], {}, () => {});
  assert.equal(sorted.ok, true);
  const [idempotent] = await checkRules(sortFiles, sortBlocks,
    { "sort.js::sortItems": [ruleFromTemplate("idempotence", "items")] }, [], {}, () => {});
  assert.equal(idempotent.ok, true);
});

test("SMT export covers strings, object fields, and array lengths honestly", () => {
  const obligation = proofObligation({
    text: "bounded", post: "result >= 0 && result <= 17",
    domain: JSON.stringify({
      name: { type: "string", alphabet: "ab", minLength: 0, maxLength: 3 },
      items: { type: "array", items: { min: 0, max: 9 }, minLength: 0, maxLength: 4 },
      account: { type: "object", fields: { balance: { min: 0, max: 10 } } },
    }),
    model: "result == length(name) + length(items) + account.balance",
  });
  assert.match(obligation, /\(declare-const name String\)/);
  assert.match(obligation, /str\.in_re/);
  assert.match(obligation, /\|items\.length\|/);
  assert.match(obligation, /\|account\.balance\|/);
  assert.throws(() => proofObligation({
    text: "x", post: "sum(result) >= 0", model: "result == items",
    domain: '{"items":{"type":"array","items":{"min":0,"max":2},"minLength":0,"maxLength":2}}',
  }), /does not cover|whole array/);
  // An invariant over result is proved, never assumed.
  const invariantObligation = proofObligation({
    text: "x", invariant: "result >= 0", post: "result <= 100",
    domain: '{"score":{"min":0,"max":10}}', model: "result == score - 1",
  });
  assert.doesNotMatch(invariantObligation, /\(assert \(>= result 0\)\)\n\(assert \(= result/);
  assert.match(invariantObligation, /\(assert \(not \(and/);
});


// Regression: a page rule carrying leftover score/balance template
// fields and domain {} ran against an unrelated user input. The
// definition itself is invalid, so checking must not run.
test("validateRuleDefinition names inconsistent identifiers and empty domain", () => {
  const issues = validateRuleDefinition({
    text: "The page result is never below 1.", kind: "contract-generated",
    pre: "score >= 0", post: "result >= 1", invariant: "balance >= 0",
    domain: "{}", model: "result == min(100, max(0, score))",
    cases: 100, seed: 1, savedCounterexamples: [{ user: 0 }],
  });
  const errors = ruleValidationErrors(issues);
  assert.deepEqual(errors.map((issue) => issue.field), ["domain", "pre", "invariant", "model"]);
  assert.match(errors[0].message, /Domain is empty/);
  assert.match(errors[0].suggestion, /"page"/);
  assert.match(errors[1].message, /pre uses score/);
  assert.match(errors[1].suggestion, /Rename score to page/);
  assert.match(errors[2].message, /invariant uses balance/);
  assert.match(errors[3].message, /model uses score/);
  const warning = issues.find((issue) => issue.severity === "warning" && issue.field === "model");
  assert.match(warning.message, /Model can return 0\.\.100.*result >= 1/);
  assert.match(warning.suggestion, /Align the model clamp bounds/);
  assert.ok(issues.some((issue) => /saved counterexample/.test(issue.message)));
});

test("validateRuleDefinition accepts valid rules and templates", () => {
  assert.deepEqual(validateRuleDefinition({
    text: "The page result is never below 1.", kind: "contract-generated",
    post: "result >= 1", domain: { page: { min: 0, max: 200 } },
    cases: 100, seed: 1,
  }, { scope: "block", blockName: "loadFeed", blockInputs: ["page"] }), []);
  for (const template of ruleTemplates) {
    const rule = ruleFromTemplate(template.id, template.input);
    assert.deepEqual(ruleValidationErrors(validateRuleDefinition(rule)), [], template.id);
  }
  assert.deepEqual(validateRuleDefinition({
    text: "No console.log", kind: "static-forbids", pattern: "console.log",
  }), []);
});

test("validateRuleDefinition catches shape, type, and bound mistakes", () => {
  const fields = (rule) => validateRuleDefinition(rule).map(
    (issue) => `${issue.severity}:${issue.field}:${issue.message}`);
  assert.ok(fields({ text: "x", kind: "static-forbids", pattern: "" })
    .some((line) => line.startsWith("error:pattern:")));
  assert.ok(fields({ text: "x", kind: "contract-proof", post: "result >= 0",
    domain: { score: { min: 0, max: 10 } } })
    .some((line) => line.startsWith("error:model:") && /no result model/.test(line)));
  assert.ok(fields({ text: "x", kind: "contract-generated", pre: "result >= 0",
    post: "result >= 0", domain: { score: { min: 0, max: 10 } } })
    .some((line) => /Precondition uses result/.test(line)));
  assert.ok(fields({ text: "x", kind: "contract-generated", post: "length(score) >= 1",
    domain: { score: { min: 0, max: 10 } } })
    .some((line) => /length\(\) on a number/.test(line)));
  assert.ok(fields({ text: "x", kind: "contract-generated",
    post: "result >= 10 && result <= 5", domain: { score: { min: 0, max: 10 } } })
    .some((line) => /at least 10 and at most 5/.test(line)));
  assert.ok(fields({ text: "x", kind: "contract-generated", pre: "score > 20",
    post: "result >= 0", domain: { score: { min: 0, max: 10 } } })
    .some((line) => /can never hold/.test(line)));
  assert.ok(fields({ text: "x", kind: "contract-generated", post: "result >= 0",
    domain: { user: { min: 0, max: 10 } } })
    .some((line) => line.startsWith("warning:domain:") && /not used/.test(line)));
});
