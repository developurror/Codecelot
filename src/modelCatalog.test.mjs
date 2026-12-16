import assert from "node:assert/strict";
import test from "node:test";
import { fetchedAgeLabel, filterModelRows, isLocalProvider, migrateSavedProvider, overlayModels, providerCategoryOf, tierDefaultsFor } from "./modelCatalog.ts";

const gemini = { id: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" };

test("overlay marks known free, unknown, and unavailable models", () => {
  const rows = overlayModels(gemini, [{ id: "gemini-4-hydrogen" }, { id: "mystery-1" }]);
  const hydrogen = rows.find((row) => row.id === "gemini-4-hydrogen");
  assert.equal(hydrogen.billing, "free");
  assert.equal(hydrogen.contextTokens, 1048576);
  assert.equal(hydrogen.tools, true);
  assert.deepEqual(hydrogen.limits, { rpm: 5, rpd: 20 });
  const mystery = rows.find((row) => row.id === "mystery-1");
  assert.equal(mystery.billing, "unknown");
  assert.equal(mystery.tools, null);
  const carbon = rows.find((row) => row.id === "gemini-4-carbon");
  assert.equal(carbon.available, false);
  assert.equal(carbon.billing, "paid");
});

test("edited limits win and local providers say local", () => {
  const rows = overlayModels(gemini, [{ id: "gemini-4-hydrogen" }], { "gemini-4-hydrogen": { rpd: 7 } });
  assert.deepEqual(rows[0].limits, { rpm: 5, rpd: 7 });
  assert.equal(rows[0].limitsEdited, true);
  const local = overlayModels({ id: "ollama", baseUrl: "http://host.docker.internal:11434/v1", local: true }, [{ id: "qwen3-coder" }]);
  assert.equal(local[0].billing, "local");
});

test("search, age, and tier defaults", () => {
  const rows = overlayModels(gemini, [{ id: "gemini-4-hydrogen" }, { id: "other" }]);
  assert.deepEqual(filterModelRows(rows, "hydrogen").map((row) => row.id), ["gemini-4-hydrogen"]);
  assert.equal(fetchedAgeLabel(undefined), "never refreshed");
  assert.equal(fetchedAgeLabel(new Date(0).toISOString(), 30 * 60000), "refreshed 30 min ago");
  assert.equal(tierDefaultsFor(gemini).heavy, "gemini-4-hydrogen");
});

test("saved providers migrate to company names and categories", () => {
  assert.deepEqual(
    migrateSavedProvider({ name: "Gemini free" }),
    { name: "Google AI Studio", category: "cloud", local: false },
  );
  assert.deepEqual(
    migrateSavedProvider({ name: "Local Ollama", local: true }),
    { name: "Ollama", category: "local", local: true },
  );
  // A name the user typed stays; explicit category wins over the old tick.
  assert.equal(migrateSavedProvider({ name: "My box", category: "cloud", local: true }).name, "My box");
  assert.equal(providerCategoryOf({ category: "cloud", local: true }), "cloud");
  assert.equal(isLocalProvider({ category: "local" }), true);
  const rows = overlayModels({ id: "lm-studio", baseUrl: "http://host.docker.internal:1234/v1", category: "local" }, [{ id: "qwen" }]);
  assert.equal(rows[0].billing, "local");
});
