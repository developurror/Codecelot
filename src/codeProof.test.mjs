// Code-body proof adapter tests: simple pure JS/TS/Vue bodies
// translate to contract models; anything outside the subset refuses
// with a plain reason instead of guessing.
import assert from "node:assert/strict";
import test from "node:test";
import { translateCodeBody } from "./codeProof.ts";
import { proofObligation } from "./proof.ts";

const scoreDomain = { score: { type: "integer", min: -50, max: 150 } };

test("branchy clamp translates to a conditional model Z3 can read", () => {
  const translated = translateCodeBody({
    name: "clamp",
    code: "function clamp(score) { if (score < 0) return 0; if (score > 100) return 100; return score; }",
  }, [], scoreDomain);
  assert.match(translated.model, /^result == /);
  assert.match(translated.model, /score < 0/);
  assert.match(translated.subset, /simple pure subset/);
  const obligation = proofObligation({
    text: "clamped", kind: "contract-proof",
    post: "result >= 0 && result <= 100",
    domain: scoreDomain, model: translated.model,
  });
  assert.match(obligation, /\(check-sat\)/);
  assert.match(obligation, /ite/);
});

test("TypeScript annotations, arrow bodies, and ternaries translate", () => {
  const translated = translateCodeBody({
    name: "nextPage",
    code: "export const nextPage = (page: number): number => page < 1 ? 1 : page + 1;",
  }, [], { page: { type: "integer", min: 0, max: 9 } });
  assert.equal(translated.model, "result == ((page < 1) ? 1 : (page + 1))");
});

test("same-file helpers and constants inline; imports refuse", () => {
  const source = [
    "const LIMIT = 100;",
    "function cap(score) { return Math.min(score, LIMIT); }",
    "export function clamp(score) { return Math.max(0, cap(score)); }",
  ].join("\n");
  const translated = translateCodeBody(
    { name: "clamp", code: "" }, [{ name: "", code: source }], scoreDomain,
  );
  assert.match(translated.model, /max\(0, min\(score, 100\)\)/);
  assert.deepEqual(translated.helpers.sort(), ["LIMIT", "cap"]);
  assert.throws(() => translateCodeBody({
    name: "load",
    code: 'import { api } from "./api";\nfunction load(page) { return api(page); }',
  }, [], { page: { min: 0, max: 5 } }), /imported function api/);
});

test("Vue script sections and class methods translate", () => {
  const vue = `<template><p>{{ page }}</p></template>
<script setup lang="ts">
function nextPage(page: number) { return Math.max(1, page + 1); }
</script>`;
  const fromVue = translateCodeBody(
    { name: "nextPage", code: "" }, [{ name: "", code: vue }],
    { page: { type: "integer", min: 0, max: 9 } },
  );
  assert.match(fromVue.model, /max\(1, \(page \+ 1\)\)/);
  const method = translateCodeBody({
    name: "Pager.next",
    code: "class Pager { next(page) { return page < 1 ? 1 : page; } }",
  }, [], { page: { type: "integer", min: 0, max: 9 } });
  assert.match(method.model, /page < 1/);
});

test("locals, compound assignment, switch, and string search translate", () => {
  const local = translateCodeBody({
    name: "bump",
    code: "function bump(score) { let next = score; next += 1; if (next > 100) next = 100; return next; }",
  }, [], scoreDomain);
  assert.match(local.model, /score \+ 1/);
  const switched = translateCodeBody({
    name: "label",
    code: 'function label(page) { switch (page) { case 0: return "first"; default: return "later"; } }',
  }, [], { page: { type: "integer", min: 0, max: 9 } });
  assert.match(switched.model, /"first"/);
  const searched = translateCodeBody({
    name: "isAdmin",
    code: 'function isAdmin(name) { return name.startsWith("admin-") && name.length > 6; }',
  }, [], { name: { type: "string", alphabet: "admin-xyz", minLength: 0, maxLength: 12 } });
  assert.match(searched.model, /startsWith\(name, "admin-"\)/);
  assert.match(searched.model, /length\(name\) > 6/);
});

test("object returns become result fields for the obligation", () => {
  const translated = translateCodeBody({
    name: "pageResult",
    code: "function pageResult(page) { return { page: Math.max(1, page), total: page + 10 }; }",
  }, [], { page: { type: "integer", min: 0, max: 9 } });
  assert.equal(translated.model, undefined);
  assert.match(translated.resultFields.page, /max\(1, page\)/);
  const obligation = proofObligation({
    text: "page at least 1", kind: "contract-proof",
    post: "result.page >= 1",
    domain: { page: { type: "integer", min: 0, max: 9 } },
    resultFields: translated.resultFields,
  });
  assert.match(obligation, /result\.page/);
});

test("outside the subset refuses plainly: loops, effects, unsafe division", () => {
  const cases = [
    ["function f(n) { let t = 0; for (let i = 0; i < n; i++) t += i; return t; }", /loops|finding/],
    ["function f(n) { console.log(n); return n; }", /console|effect/],
    ["function f(n) { return 10 / n; }", /division by a value that could be zero/],
    ["function f(n) { return n % 3; }", /JS remainder/],
    ["async function f(n) { return n; }", /async/],
    ["function f(n) { return fetch(n); }", /not a same-file pure helper/],
    ["function f(n) { if (n) return 1; return 0; }", /truthiness/],
  ];
  for (const [code, pattern] of cases) {
    assert.throws(
      () => translateCodeBody({ name: "f", code }, [], { n: { min: -5, max: 5 } }),
      pattern, code,
    );
  }
  // The same division is fine when the domain proves nonzero.
  const safe = translateCodeBody(
    { name: "f", code: "function f(n) { return 10 / n; }" },
    [], { n: { type: "integer", min: 1, max: 5 } },
  );
  assert.match(safe.model, /10 \/ n/);
});
