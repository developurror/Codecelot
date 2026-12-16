// Spec-card tests: parse, edit, delete, append, validate, grouping.
import assert from "node:assert/strict";
import test from "node:test";
import {
  appendSpecTest,
  deleteSpecTest,
  parseLiteral,
  parseSpecTests,
  replaceSpecTest,
  specDraftOf,
  testGroupLabel,
  validateSpecDraft,
} from "./specTests.ts";

const source = [
  "// Unit tests for main.js.",
  "",
  'test("validateTitle", "Surrounding spaces are trimmed", {',
  '\tinput: { title: "  Buy milk  " },',
  '\texpected: { title: "Buy milk" },',
  "});",
  "",
  'test("validateTitle", "A normal title passes through unchanged", {',
  '\tinput: { title: "Write the spec" },',
  '\texpected: { title: "Write the spec" },',
  "});",
  "",
  'test("function style stays listed, no card", () => { assertTrue(true); });',
  'test("computed", "not a card", { input: makeInput(), expected: {} });',
  '// test("validateTitle", "commented out", { input: {}, expected: {} });',
  "",
].join("\n");

test("parseSpecTests finds spec cards, skips function/computed/commented", () => {
  const specs = parseSpecTests("main.test.js", source);
  assert.equal(specs.length, 2);
  assert.deepEqual(specs.map((spec) => spec.description), [
    "Surrounding spaces are trimmed",
    "A normal title passes through unchanged",
  ]);
  assert.deepEqual(specs[0].input, { title: "  Buy milk  " });
  assert.deepEqual(specs[0].expected, { title: "Buy milk" });
  assert.equal(source.slice(specs[0].startOffset, specs[0].startOffset + 4), "test");
});

test("parseLiteral reads plain data, refuses computed values", () => {
  assert.deepEqual(parseLiteral("{ a: [1, 'two', true, null], b: { c: -2.5 } }"), {
    a: [1, "two", true, null],
    b: { c: -2.5 },
  });
  assert.throws(() => parseLiteral("{ a: someVariable }"));
  assert.throws(() => parseLiteral("{ shorthand }"));
  assert.throws(() => parseLiteral("`hi ${name}`"));
});

test("replaceSpecTest rewrites only the edited call", () => {
  const [first, second] = parseSpecTests("main.test.js", source);
  const edited = replaceSpecTest(source, first, {
    description: "Spaces are trimmed",
    input: { title: "  Tea  " },
    expected: { title: "Tea" },
  });
  const reparsed = parseSpecTests("main.test.js", edited);
  assert.equal(reparsed.length, 2);
  assert.equal(reparsed[0].description, "Spaces are trimmed");
  assert.deepEqual(reparsed[0].input, { title: "  Tea  " });
  assert.equal(reparsed[1].description, second.description);
  assert.match(edited, /function style stays listed/);
  assert.match(edited, /commented out/);
});

test("expectedError survives an untouched expected, drops when edited", () => {
  const text = 'test("validateTitle", "Empty is refused", { input: { title: "" }, expectedError: "empty" });\n';
  const [spec] = parseSpecTests("main.test.js", text);
  assert.equal(spec.expectedError, "empty");
  const kept = replaceSpecTest(text, spec, { description: "Empty title is refused", input: { title: "" }, expected: undefined });
  assert.match(kept, /expectedError: "empty"/);
  const dropped = replaceSpecTest(text, spec, { description: "Empty title is refused", input: { title: "" }, expected: { title: "" } });
  assert.doesNotMatch(dropped, /expectedError/);
  assert.match(dropped, /expected:/);
});

test("deleteSpecTest and appendSpecTest round-trip", () => {
  const specs = parseSpecTests("main.test.js", source);
  const withoutFirst = deleteSpecTest(source, specs[0]);
  assert.deepEqual(parseSpecTests("main.test.js", withoutFirst).map((spec) => spec.description), [
    "A normal title passes through unchanged",
  ]);
  const appended = appendSpecTest(withoutFirst, {
    blockName: "validateTitle",
    description: "New test",
    input: {},
    expected: {},
  });
  const reparsed = parseSpecTests("main.test.js", appended);
  assert.equal(reparsed.length, 2);
  assert.equal(reparsed[1].description, "New test");
  assert.deepEqual(reparsed[1].input, {});
});

test("validateSpecDraft names the bad field plainly", () => {
  assert.deepEqual(validateSpecDraft({ title: "  ", inputText: "{}", expectedText: "{}" }), {
    ok: false,
    error: "Give the test a title first.",
  });
  assert.match(validateSpecDraft({ title: "x", inputText: "{ nope", expectedText: "{}" }).error, /Input is not valid JSON/);
  assert.match(validateSpecDraft({ title: "x", inputText: "{}", expectedText: "[1," }).error, /Expected output is not valid JSON/);
  assert.deepEqual(validateSpecDraft({ title: " trims ", inputText: '{"title":" a "}', expectedText: '{"title":"a"}' }), {
    ok: true,
    description: "trims",
    input: { title: " a " },
    expected: { title: "a" },
  });
});

test("specDraftOf shows tab-indented JSON like the Space cards", () => {
  const [spec] = parseSpecTests("main.test.js", source);
  const draft = specDraftOf(spec);
  assert.equal(draft.title, "Surrounding spaces are trimmed");
  assert.equal(draft.inputText, '{\n\t"title": "  Buy milk  "\n}');
});

test("testGroupLabel never groups under the blockName placeholder", () => {
  assert.equal(
    testGroupLabel({ file: "src/main.test.js", blockName: "blockName", description: "Describe what blockName should do" }, ["Cat", "cat"]),
    "src/main.test.js",
  );
  assert.equal(
    testGroupLabel({ file: "main.test.js", blockName: "validateTitle", description: "trims" }, ["validateTitle"]),
    "validateTitle",
  );
  assert.equal(
    testGroupLabel({ file: "main.test.js", blockName: "", description: "Cat color is a string" }, ["Cat"]),
    "Cat",
  );
  assert.equal(
    testGroupLabel({ file: "main.test.js", blockName: "", description: "something else" }, ["Cat"]),
    "main.test.js",
  );
});
