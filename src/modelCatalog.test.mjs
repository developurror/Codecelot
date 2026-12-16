import assert from "node:assert/strict";
import test from "node:test";
import { buildFallbackChain, estimateTokenCount, fetchedAgeLabel, filterModelRows, harnessModelOptions, isLocalProvider, migrateSavedProvider, modelPickerOptions, overlayModels, providerCategoryOf, resolveAgentTierChoices, sanitizeAgentTierChoices, sanitizeHarnessTierModels, quotaBlockedMessage, quotaStatusLabel, starterAutomaticQuota, tierDefaultsFor, usageBadgeLabel } from "./modelCatalog.ts";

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

test("agent picker options merge fetched and known models", () => {
  const options = modelPickerOptions({ ...gemini, model: "gemini-3.8-flash", models: ["gemini-3.8-flash", "mystery-1"] });
  assert.equal(options.find((option) => option.id === "gemini-3.8-flash").available, true);
  assert.match(options.find((option) => option.id === "gemini-4-hydrogen").label, /not listed for this key/);
  assert.match(options.find((option) => option.id === "mystery-1").label, /unknown/);
  assert.ok(harnessModelOptions.some((option) => option.id === "opencode/muse-ember-1.1-free"));
  assert.ok(harnessModelOptions.some((option) => option.id === "opencode/muse-spark-1.3"));
});

test("agent tier choices sanitize, default, and keep free text", () => {
  const providers = [
    { ...gemini, model: "gemini-3.8-flash" },
    { id: "ollama", baseUrl: "http://host.docker.internal:11434/v1", model: "qwen3-coder", category: "local" },
  ];
  const saved = sanitizeAgentTierChoices({
    light: { providerId: "ollama", model: "my-local-model" },
    standard: { providerId: "gone", model: "old" },
    heavy: "nope",
  });
  assert.deepEqual(resolveAgentTierChoices(providers, saved, "gemini"), {
    light: { providerId: "ollama", model: "my-local-model" },
    standard: { providerId: "gemini", model: "gemini-3.8-flash" },
    heavy: { providerId: "gemini", model: "gemini-4-hydrogen" },
  });
  assert.deepEqual(
    sanitizeHarnessTierModels({ light: "opencode/muse-ember-1.1-free", heavy: 3 }),
    { light: "opencode/muse-ember-1.1-free", standard: "", heavy: "" },
  );
});

test("fallback chain walks tier-down, cross-provider is opt-in", () => {
  const choices = {
    light: { providerId: "gemini", model: "gemini-3.5-flash-lite" },
    standard: { providerId: "gemini", model: "gemini-3.8-flash" },
    heavy: { providerId: "gemini", model: "gemini-4-hydrogen" },
  };
  assert.deepEqual(
    buildFallbackChain("standard", choices, { enabled: true, allowCrossProvider: false }),
    [{ providerId: "gemini", model: "gemini-3.5-flash-lite", tier: "light" }],
  );
  assert.deepEqual(
    buildFallbackChain("heavy", choices, { enabled: true, allowCrossProvider: false }).map((choice) => choice.tier),
    ["standard", "light"],
  );
  assert.deepEqual(buildFallbackChain("light", choices, { enabled: true, allowCrossProvider: true }), []);
  assert.deepEqual(buildFallbackChain("heavy", choices, { enabled: false, allowCrossProvider: true }), []);
  const mixed = { ...choices, light: { providerId: "ollama", model: "qwen3-coder" } };
  assert.deepEqual(buildFallbackChain("standard", mixed, { enabled: true, allowCrossProvider: false }), []);
  assert.deepEqual(
    buildFallbackChain("standard", mixed, { enabled: true, allowCrossProvider: true }),
    [{ providerId: "ollama", model: "qwen3-coder", tier: "light" }],
  );
  // Same model twice in the chain drops out.
  const same = { ...choices, light: { providerId: "gemini", model: "gemini-3.8-flash" } };
  assert.deepEqual(buildFallbackChain("standard", same, { enabled: true, allowCrossProvider: false }), []);
});

test("answered-by badge labels measured and estimated usage", () => {
  const answeredBy = { providerId: "gemini", provider: "Google AI Studio", model: "gemini-3.5-flash-lite", tier: "light" };
  assert.equal(
    usageBadgeLabel(answeredBy, { inputTokens: 100, outputTokens: 20, totalTokens: 120, measured: true, tier: "standard", task: "chat" },
      "Answered by gemini-3.5-flash-lite — gemini-3.8-flash was temporarily unavailable."),
    "Answered by gemini-3.5-flash-lite — gemini-3.8-flash was temporarily unavailable. · Light tier · 120 tokens measured",
  );
  assert.match(
    usageBadgeLabel(answeredBy, { inputTokens: 10, outputTokens: 5, totalTokens: 15, measured: false, tier: "light", task: "chat" }),
    /15 tokens estimated/,
  );
  assert.equal(estimateTokenCount("12345678"), 2);
});

test("quota labels, starter budget, and stop messages", () => {
  const status = {
    quota: { id: "auto", scope: "automatic", period: "day", maxRequests: 10, maxTokens: 1000, maxEstimatedCost: 1, currency: "USD", enabled: true },
    label: "automatic tasks today", requests: 8, tokens: 500, estimatedCost: 0.25,
    percent: 80, warning: true, resetAt: "2026-12-17T05:00:00Z",
  };
  assert.match(quotaStatusLabel(status), /8\/10 requests/);
  assert.match(quotaStatusLabel(status), /80% · warning: 80% used/);
  assert.match(quotaStatusLabel({ ...status, costUnknown: true }), /estimated cost unknown/);
  assert.deepEqual(starterAutomaticQuota(), {
    id: "automatic-daily", scope: "automatic", automaticOnly: true,
    period: "day", maxRequests: 30, maxTokens: 200000,
    maxEstimatedCost: 1, currency: "USD", enabled: true,
  });
  const decisions = [{ candidate: { providerId: "fake", model: "m" }, allowed: false, blockedBy: ["automatic tasks today — request budget used up (30/30)"] }];
  assert.match(quotaBlockedMessage(decisions, true), /^Automatic task paused: quota reached/);
  assert.match(quotaBlockedMessage(decisions, false), /Send anyway for this one turn\?$/);
});
