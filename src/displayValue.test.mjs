import assert from "node:assert/strict";
import test from "node:test";
import { displayValue, htmlBodySummary, isHtmlBody, truncateDisplayText } from "./displayValue.ts";

const viteHtml = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<title>Error</title><style>body{color:red} ${"x".repeat(4000)}</style></head>
<body><div>[vue/compiler-sfc] Unterminated string constant. (31:26)</div>
<script>const err = {"message":"[vue/compiler-sfc] Unterminated string constant."}</script>
</body></html>`;

test("html bodies summarize to one diagnostic line, never dump", () => {
  assert.equal(isHtmlBody(viteHtml), true);
  assert.equal(isHtmlBody({ posts: [] }), false);
  const summary = htmlBodySummary(viteHtml);
  assert.match(summary, /^HTML error page \(\d+\.\d KiB\): \[vue\/compiler-sfc\] Unterminated/);
  assert.ok(summary.length < 300);
  assert.ok(!summary.includes("<style"));
  assert.equal(displayValue(viteHtml), summary);
  // Nested HTML (searchUsers value) is summarized inside the object too.
  const nested = displayValue({ value: viteHtml });
  assert.match(nested, /HTML error page/);
  assert.ok(nested.length < 400);
});

test("long values and console lines are capped with sizes noted", () => {
  const long = displayValue("y".repeat(5000), 600);
  assert.ok(long.length <= 620);
  assert.match(long, /chars\)"$/);
  const line = truncateDisplayText(`searchUsers -> ${viteHtml}`);
  assert.match(line, /^searchUsers -> HTML error page/);
  assert.ok(line.length < 400);
  const capped = truncateDisplayText("z".repeat(5000));
  assert.ok(capped.length <= 1220);
  assert.match(displayValue([1, 2, 3]), /\[1,2,3\]/);
});
