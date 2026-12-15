import assert from "node:assert/strict";
import test from "node:test";
import { applyProposalToText, proposalActionLabel } from "./proposals.ts";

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
