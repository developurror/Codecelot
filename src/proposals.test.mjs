import assert from "node:assert/strict";
import test from "node:test";
import { applyProposalToText, normalizeProposal, proposalActionLabel } from "./proposals.ts";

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
