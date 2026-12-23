import assert from "node:assert/strict";
import test from "node:test";
import { applyProposalToText, normalizeProposal, proposalAlreadyApplied, proposalCodeHash, proposalActionLabel, proposalCodePresent, proposalSummary, ruleFromProposal, stripEchoedInstructions, testPlacementIssues } from "./proposals.ts";

const catFile = `class Cat {
\tconstructor(color) {
\t\tthis.color = color;
\t}

\tmeow() {
\t\tconsole.log("meow");
\t}
}

const cat = new Cat("black");

cat.meow();
`;

const dogCode = `class Dog {
\tconstructor(name, color) {
\t\tthis.name = name;
\t\tthis.color = color;
\t}

\tbark() {
\t\tconsole.log("woof!");
\t}
}`;

test("append draft keeps Cat and adds Dog, even with blockName Cat", () => {
  const next = applyProposalToText(catFile, {
    file: "main.js",
    blockName: "Cat",
    mode: "append",
    newCode: dogCode,
  });
  assert.match(next, /class Cat \{/);
  assert.match(next, /class Dog \{/);
  assert.match(next, /const cat = new Cat\("black"\);/);
  assert.ok(next.indexOf("class Cat") < next.indexOf("class Dog"));
});

test("append refuses a name that already exists", () => {
  assert.throws(
    () => applyProposalToText(catFile, {
      file: "main.js",
      blockName: "Cat",
      mode: "append",
      newCode: "class Cat {\n\tmeow() {}\n}",
    }),
    /Cannot append to main\.js: Cat already exists/,
  );
});

test("append to a missing file creates its contents", () => {
  const next = applyProposalToText("", {
    file: "main.test.js",
    blockName: "Cat",
    mode: "append",
    newCode: 'test("meows", () => { assertTrue(true); });',
  });
  assert.equal(next, 'test("meows", () => { assertTrue(true); });\n');
});

test("replace proposal still replaces only the named block", () => {
  const next = applyProposalToText(catFile, {
    file: "main.js",
    blockName: "Cat",
    mode: "replace",
    newCode: "class Cat {\n\tmeow() {\n\t\tconsole.log(\"mew\");\n\t}\n}",
  });
  assert.match(next, /console\.log\("mew"\)/);
  assert.doesNotMatch(next, /console\.log\("meow"\)/);
  assert.match(next, /const cat = new Cat\("black"\);/);
});

test("legacy proposal with blockName still replaces", () => {
  const next = applyProposalToText(catFile, {
    file: "main.js",
    blockName: "cat",
    newCode: 'const cat = new Cat("white");',
  });
  assert.match(next, /new Cat\("white"\)/);
  assert.doesNotMatch(next, /new Cat\("black"\)/);
  assert.match(next, /class Cat \{/);
});

test("labels say append or replace plainly", () => {
  assert.equal(
    proposalActionLabel({ file: "main.js", blockName: "Cat", mode: "append", newCode: dogCode }),
    "Append to main.js · new Dog",
  );
  assert.equal(
    proposalActionLabel({ file: "main.js", blockName: "Cat", mode: "replace", newCode: dogCode }),
    "Replace Cat in main.js",
  );
  assert.equal(
    proposalActionLabel({ file: "main.test.js", blockName: "Cat", mode: "append", newCode: "test(\"x\", () => {});" }),
    "Append to main.test.js · for Cat",
  );
});

test("file mode replaces the whole file with code, exactly", () => {
  const next = applyProposalToText(catFile, {
    file: "main.js",
    mode: "file",
    code: "const cat = 1;",
  });
  assert.equal(next, "const cat = 1;");
  // Creating a new file is the same path with empty base text.
  assert.equal(
    applyProposalToText("", { file: "notes/todo.md", mode: "file", code: "# Todo\n" }),
    "# Todo\n",
  );
  // newCode still works when a draft carries the whole file.
  assert.equal(
    applyProposalToText(catFile, { file: "main.js", mode: "file", newCode: "x\n" }),
    "x\n",
  );
});

test("normalizeProposal accepts propose_change and draft shapes", () => {
  const fromTool = normalizeProposal({
    file: "src/feed.js",
    mode: "file",
    code: "export const feed = [];\n",
    diff: "--- a/src/feed.js\n+++ b/src/feed.js\n+export const feed = [];",
    description: "Start the feed module",
  });
  assert.equal(fromTool.title, "Write src/feed.js");
  assert.equal(fromTool.newCode, "export const feed = [];\n");
  assert.equal(fromTool.mode, "file");
  assert.match(fromTool.diff, /\+export const feed/);
  assert.equal(proposalActionLabel(fromTool), "Write src/feed.js (whole file)");

  const draft = normalizeProposal({
    title: "Add Dog", file: "main.js", blockName: "Cat", mode: "append", newCode: dogCode,
  });
  assert.equal(draft.title, "Add Dog");
  assert.equal(draft.newCode, dogCode);
  assert.equal(draft.diff, undefined);
});

test("normalizeProposal refuses proposals it cannot apply", () => {
  assert.equal(normalizeProposal(null), null);
  assert.equal(normalizeProposal({ mode: "file", code: "x" }), null);
  assert.equal(normalizeProposal({ file: "main.js", mode: "file" }), null);
  assert.equal(normalizeProposal({ file: "  ", code: "x" }), null);
  // An unknown mode is dropped, not trusted; code still applies as legacy.
  const odd = normalizeProposal({ file: "main.js", mode: "delete", code: "x\n" });
  assert.equal(odd.mode, undefined);
});


test("rule proposals keep the structured rule object", () => {
  const proposal = normalizeProposal({
    title: "Page result limit",
    file: ".codecelot/rules",
    mode: "append",
    newCode: "The page result is never below 1.",
    rule: {
      text: "The page result is never below 1.",
      kind: "contract-generated",
      post: "result >= 1",
      domain: { page: { min: 0, max: 200 } },
      cases: 100,
      seed: 1,
    },
  });
  assert.equal(proposal.rule.kind, "contract-generated");
  assert.equal(proposal.rule.post, "result >= 1");
  assert.equal(proposal.rule.domain, '{"page":{"min":0,"max":200}}');
  assert.equal(proposal.rule.pattern, "");
  assert.equal(proposal.rule.enabled, true);
  assert.equal(ruleFromProposal(proposal).kind, "contract-generated");

  const ruleOnly = normalizeProposal({
    file: ".codecelot/rules",
    mode: "append",
    rule: { text: "No console.log", kind: "static-forbids", pattern: "console.log" },
  });
  assert.equal(ruleOnly.newCode, "No console.log");
  assert.equal(ruleOnly.rule.pattern, "console.log");
});

test("plain-language rule drafts infer checkable fields", () => {
  const page = normalizeProposal({
    file: ".codecelot/rules", mode: "append",
    newCode: "Add page result limit rule: the page result is never below 1, generated cases over page 0 to 200.",
  });
  assert.equal(page.rule.kind, "contract-generated");
  assert.equal(page.rule.post, "result >= 1");
  assert.match(page.rule.domain, /"page"/);

  const proof = normalizeProposal({
    file: ".codecelot/rules", mode: "append",
    newCode: "Add proof rule clamp model, post bounds, drift guard, check, explain label/counterexample.",
  });
  assert.equal(proof.rule.kind, "contract-proof");
  assert.equal(proof.rule.post, "result >= 0 && result <= 100");
  assert.equal(proof.rule.model, "result == min(100, max(0, score))");
  assert.match(proof.rule.domain, /"score"/);

  const statik = normalizeProposal({
    file: ".codecelot/rules", mode: "append", newCode: "No console.log",
  });
  assert.equal(statik.rule.kind, "static-forbids");
  assert.equal(statik.rule.pattern, "console.log");

  const json = normalizeProposal({
    file: ".codecelot/rules", mode: "append",
    newCode: '{"text":"Score bounded","kind":"contract-proof","post":"result <= 100","domain":{"score":{"min":-10,"max":200}},"model":"result == min(100, score)"}',
  });
  assert.equal(json.rule.kind, "contract-proof");
  assert.equal(json.rule.model, "result == min(100, score)");

  const scoped = normalizeProposal({
    file: ".codecelot/rules", mode: "append",
    newCode: '{"text":"Score is uint in Go","kind":"contract-generated","language":"golang","post":"result >= 0","domain":{"score":{"type":"uint","min":0,"max":10}}}',
  });
  assert.equal(scoped.rule.language, "go");
});

test("verbose rule proposals shrink to one short sentence, no leaked instructions", () => {
  const leaked = "Add project-wide rule. newCode is the plain-language rule text and rule is the structured check: kind is static-forbids/static-contains (with pattern). Fill every field the request implies: no console.log needs pattern console.log. Accepting stores the rule object in .codecelot/project.json and checks it at once.";
  const proposal = normalizeProposal({
    title: leaked,
    description: leaked,
    file: ".codecelot/rules",
    mode: "append",
    newCode: "No console.log statements are allowed in the project.",
    rule: { text: "No console.log statements are allowed in the project.", kind: "static-forbids", pattern: "console.log" },
  });
  assert.equal(proposal.title, "No console.log statements are allowed in the project.");
  assert.equal(proposal.description, undefined);
  assert.equal(proposalSummary(leaked, "Proposal ready — not applied yet."), "Proposal ready — not applied yet.");
  // A normal long description keeps only its first sentence.
  const plain = normalizeProposal({
    title: "Feed", file: "main.js", mode: "append", newCode: "const feed = [];",
    description: "Adds the feed list. It also wires refresh, pagination, and sorting for later.",
  });
  assert.equal(plain.description, "Adds the feed list.");
});

test("general chat replies drop echoed instructions and repeats", () => {
  const echo = "Hello! You are the agent inside Codecelot, a code editor with a graph of code blocks. When tools are offered, use them. Test harness contract: a unit test is exactly test(name). Hello! You are the agent inside Codecelot, a code editor with a graph of code blocks.";
  assert.equal(stripEchoedInstructions(echo), "Hello!");
  assert.equal(
    stripEchoedInstructions("You are the agent inside Codecelot. Be concise by default."),
    "Hi — what would you like to work on?");
  // A real answer passes through, deduped only on exact repeats.
  assert.equal(
    stripEchoedInstructions("The feed loads page 1 first. It appends later pages."),
    "The feed loads page 1 first. It appends later pages.");
});


test("normalizeProposal carries rule definition errors for drafts", () => {
  const bad = normalizeProposal({
    title: "Page rule", file: ".codecelot/rules", mode: "append",
    newCode: "The page result is never below 1.",
    rule: { text: "The page result is never below 1.", kind: "contract-generated",
      pre: "score >= 0", post: "result >= 1", invariant: "balance >= 0",
      domain: {}, model: "result == min(100, max(0, score))", cases: 100, seed: 1 },
  });
  assert.ok(bad.ruleIssues.some((issue) => issue.severity === "error" && issue.field === "domain"));
  assert.ok(bad.ruleIssues.some((issue) => /pre uses score/.test(issue.message)));
  const good = normalizeProposal({
    title: "Page rule", file: ".codecelot/rules", mode: "append",
    blockName: "loadFeed", newCode: "The page result is never below 1.",
    rule: { text: "The page result is never below 1.", kind: "contract-generated",
      post: "result >= 1", domain: { page: { min: 0, max: 200 } }, cases: 100, seed: 1 },
  });
  assert.equal(good.ruleIssues, undefined);
});

test("test placement: in-source test in a component is refused with the matching file", () => {
  const code = "if (import.meta.vitest) { const { test } = import.meta.vitest; test(\"renders\", () => { assertTrue(true); }); }";
  const issues = testPlacementIssues({
    file: "client/src/components/PostCard.vue", mode: "append", newCode: code,
  });
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /in-source Vitest/);
  assert.match(issues[0].suggestion, /PostCard\.test\.ts/);
  // A project that already uses in-source tests may keep that style.
  assert.deepEqual(testPlacementIssues(
    { file: "client/src/components/PostCard.vue", mode: "append", newCode: code },
    { inSourceTestsUsed: true },
  ), []);
  const proposal = normalizeProposal({
    title: "PostCard test", file: "client/src/components/PostCard.vue",
    mode: "append", newCode: code,
  });
  assert.equal(proposal.testIssues.length, 1);
  assert.throws(() => applyProposalToText("<script setup></script>", proposal), /PostCard\.test\.ts/);
});

test("test placement: assertTrue is not defined in a native .test.ts", () => {
  const issues = testPlacementIssues({
    file: "client/src/components/PostCard.test.ts", mode: "append",
    newCode: 'test("renders", () => { assertTrue(true); });',
  });
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /assertTrue is not defined/);
  assert.match(issues[0].suggestion, /expect\(value\)\.toBe\(true\)/);
  assert.deepEqual(testPlacementIssues({
    file: "client/src/components/PostCard.test.ts", mode: "append",
    newCode: 'import { expect, it } from "vitest"; it("renders", () => { expect(true).toBe(true); });',
  }), []);
  // The same helper is correct in Codecelot's .test.js harness.
  assert.deepEqual(testPlacementIssues({
    file: "src/math.test.js", mode: "append",
    newCode: 'test("adds", () => { assertTrue(true); });',
  }), []);
  // But not when the chosen native suite owns .test.js files.
  assert.equal(testPlacementIssues(
    { file: "src/math.test.js", mode: "append", newCode: 'test("adds", () => { assertTrue(true); });' },
    { nativeRunner: "vitest" },
  ).length, 1);
});

test("append to existing native test file is present and retry does not duplicate", () => {
  const existing = "import { expect, it } from \"vitest\";\n\nit('old', () => { expect(true).toBe(true); });\n";
  const proposal = {
    file: "client/src/components/PostCard.test.ts",
    mode: "append",
    newCode: "it('renders a post with title', () => { expect('Title').toContain('Title'); });",
  };
  const next = applyProposalToText(existing, proposal);
  assert.ok(next.startsWith(existing));
  assert.equal(proposalCodePresent(next, proposal), true);
  assert.equal(proposalCodePresent(existing, proposal), false);
  assert.equal(applyProposalToText(next, proposal), next);
  assert.equal(next.match(/renders a post with title/g).length, 1);
});

test("node append and replace verify; missing replace target refuses", () => {
  const base = "function oldNode() { return 1; }\n";
  const append = { file: "main.js", mode: "append", newCode: "function newNode() { return 2; }" };
  const appended = applyProposalToText(base, append);
  assert.equal(proposalCodePresent(appended, append), true);
  assert.equal(applyProposalToText(appended, append), appended);
  const replace = { file: "main.js", mode: "replace", blockName: "oldNode", newCode: "function oldNode() { return 3; }" };
  assert.equal(proposalCodePresent(applyProposalToText(base, replace), replace), true);
  assert.throws(
    () => applyProposalToText(base, { ...replace, blockName: "missingNode" }),
    /that block was not found.*Nothing was changed/,
  );
});

test("rule proposal drops leaked agent reasoning from text", () => {
  const proposal = normalizeProposal({
    title: "Clamp rule", file: ".codecelot/rules", mode: "append",
    newCode: "Every function must return a number between 0 and 100.",
    description: "Wait — description must be one sentence. Hmm, final JSON below.",
    rule: { text: "Every function must return a number between 0 and 100. Wait — I should shorten this. The junk inside text is unfortunate.",
      kind: "contract-generated", post: "result >= 0 && result <= 100",
      domain: { value: { min: -200, max: 300 } }, cases: 100, seed: 1 },
  });
  assert.equal(proposal.rule.text, "Every function must return a number between 0 and 100.");
  assert.equal(proposal.description, undefined);
});

test("already-applied proposal is a no-op and hash matches server FNV-1a", () => {
  const fixed = "async function api(path) { return fetch(path); }\n";
  const proposal = { file: "public/app.js", mode: "file", newCode: fixed };
  assert.equal(proposalAlreadyApplied(fixed, proposal), true);
  // File mode needs exact content: later edits mean not (still) applied,
  // and the fix sitting in a comment does not count either.
  assert.equal(proposalAlreadyApplied(fixed + "// later edit\n", proposal), false);
  assert.equal(proposalAlreadyApplied("// " + fixed, proposal), false);
  assert.equal(proposalAlreadyApplied("async function api(path) { return feeeetch(path); }\n", proposal), false);
  assert.equal(proposalCodeHash(""), "811c9dc5");
  assert.equal(proposalCodeHash("a"), "e40c292c");
});
