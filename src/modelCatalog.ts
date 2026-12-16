// Known-models overlay for provider model lists (agent slice 1).
// Fetched ids say what a key can use; this table adds free/paid, context,
// tool support, and typical limits. Unknown stays labelled unknown.

export type DataUse = "free-training" | "paid-no-training" | "local-private" | "unknown";
export type TaskTier = "light" | "standard" | "heavy";
export type ProviderCategory = "cloud" | "local";

// providerCategoryOf derives the section from the saved category. Older
// rows only have the local tick, so that still decides for them.
export function providerCategoryOf(provider: { category?: string; local?: boolean }): ProviderCategory {
  if (provider.category === "local" || provider.category === "cloud") return provider.category;
  return provider.local ? "local" : "cloud";
}

export function isLocalProvider(provider: { category?: string; local?: boolean }): boolean {
  return providerCategoryOf(provider) === "local";
}

const migratedProviderNames: Record<string, string> = {
  "Gemini free": "Google AI Studio",
  "OpenRouter free": "OpenRouter",
  "Meta Muse": "Meta",
  "Local Ollama": "Ollama",
  Custom: "Custom cloud",
};

// migrateSavedProvider renames old preset rows by company and fills the
// category from the old local tick. A name the user typed stays untouched.
export function migrateSavedProvider<T extends { name: string; category?: string; local?: boolean }>(provider: T): T & { category: ProviderCategory; local: boolean } {
  const category = providerCategoryOf(provider);
  return {
    ...provider,
    name: migratedProviderNames[provider.name] ?? provider.name,
    category,
    local: category === "local",
  };
}
export interface ModelLimits { rpm?: number; tpm?: number; rpd?: number }
export interface KnownModel {
  id: string; provider: string; freeTier: boolean | null;
  contextTokens: number | null; tools: boolean | null;
  structuredOutput: boolean | null; typicalFreeLimits: ModelLimits;
  checked: string;
}
export interface FetchedModel {
  id: string; contextTokens?: number;
  pricingFree?: boolean; // provider pricing fields both zero
}
export interface ModelRow {
  id: string; available: boolean; known: boolean;
  billing: "free" | "paid" | "local" | "unknown";
  contextTokens: number | null; tools: boolean | null;
  structuredOutput: boolean | null; limits: ModelLimits;
  limitsEdited: boolean; checked: string | null;
}

const CHECKED = "2026-12-16";
const gemini = (id: string, rpm: number, rpd: number): KnownModel => ({
  id, provider: "gemini", freeTier: true, contextTokens: 1048576,
  tools: true, structuredOutput: true,
  typicalFreeLimits: { rpm, rpd }, checked: CHECKED,
});

export const knownModels: KnownModel[] = [
  gemini("gemini-4-hydrogen", 5, 20),
  gemini("gemini-3.8-flash", 5, 20),
  gemini("gemini-3.6-flash", 5, 20),
  gemini("gemini-3.5-flash-lite", 15, 500),
  gemini("gemini-3.1-flash-lite", 15, 500),
  { id: "gemma-4-31b-it", provider: "gemini", freeTier: true, contextTokens: null, tools: null, structuredOutput: null, typicalFreeLimits: { rpm: 30, tpm: 16000, rpd: 14400 }, checked: CHECKED },
  { id: "gemma-4-26b-a4b-it", provider: "gemini", freeTier: true, contextTokens: null, tools: null, structuredOutput: null, typicalFreeLimits: { rpm: 30, tpm: 16000, rpd: 14400 }, checked: CHECKED },
  { id: "gemini-4-carbon", provider: "gemini", freeTier: false, contextTokens: 1048576, tools: true, structuredOutput: true, typicalFreeLimits: {}, checked: CHECKED },
  { id: "gemini-4-neon", provider: "gemini", freeTier: false, contextTokens: 1048576, tools: true, structuredOutput: true, typicalFreeLimits: {}, checked: CHECKED },
  { id: "openrouter/free", provider: "openrouter", freeTier: true, contextTokens: null, tools: null, structuredOutput: null, typicalFreeLimits: {}, checked: CHECKED },
  { id: "openai/gpt-oss-120b", provider: "groq", freeTier: true, contextTokens: null, tools: true, structuredOutput: null, typicalFreeLimits: {}, checked: CHECKED },
];

// providerKeyOf maps a saved provider to a catalog family by id or address.
export function providerKeyOf(provider: { id: string; baseUrl: string }): string {
  const id = provider.id.toLowerCase();
  const url = provider.baseUrl.toLowerCase();
  if (id.startsWith("gemini") || url.includes("generativelanguage.googleapis.com")) return "gemini";
  if (id.startsWith("openrouter") || url.includes("openrouter.ai")) return "openrouter";
  if (id.startsWith("groq") || url.includes("api.groq.com")) return "groq";
  if (id.startsWith("meta") || url.includes("api.meta.ai")) return "meta";
  if (id.startsWith("ollama")) return "ollama";
  if (id.startsWith("llama-cpp")) return "llama.cpp";
  if (id.startsWith("lm-studio")) return "lm-studio";
  return id;
}

export function knownModelFor(provider: { id: string; baseUrl: string }, modelId: string): KnownModel | null {
  const key = providerKeyOf(provider);
  return knownModels.find((entry) => entry.provider === key && entry.id === modelId) ?? null;
}

// overlayModels merges fetched models with the known table. Known models
// the key did not list stay as unavailable rows; fetched models with no
// table entry are unknown, never guessed. Edited limits win over typical.
export function overlayModels(
  provider: { id: string; baseUrl: string; category?: string; local?: boolean },
  fetched: FetchedModel[],
  editedLimits: Record<string, ModelLimits> = {},
): ModelRow[] {
  const key = providerKeyOf(provider);
  const rows = new Map<string, ModelRow>();
  const add = (id: string, available: boolean, entry?: FetchedModel) => {
    const known = knownModelFor(provider, id);
    const edited = editedLimits[id];
    rows.set(id, {
      id, available, known: Boolean(known),
      billing: isLocalProvider(provider) ? "local"
        : known ? (known.freeTier ? "free" : "paid")
        : entry?.pricingFree ? "free" : "unknown",
      contextTokens: entry?.contextTokens ?? known?.contextTokens ?? null,
      tools: known?.tools ?? null,
      structuredOutput: known?.structuredOutput ?? null,
      limits: { ...(known?.typicalFreeLimits ?? {}), ...(edited ?? {}) },
      limitsEdited: Boolean(edited && Object.keys(edited).length > 0),
      checked: known?.checked ?? null,
    });
  };
  for (const entry of fetched) if (entry.id) add(entry.id, true, entry);
  for (const known of knownModels) {
    if (known.provider === key && !rows.has(known.id)) add(known.id, false);
  }
  const rank = (row: ModelRow) =>
    (row.available ? 0 : 4) + (row.billing === "free" || row.billing === "local" ? 0 : row.billing === "unknown" ? 1 : 2);
  return [...rows.values()].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

export function filterModelRows(rows: ModelRow[], search: string): ModelRow[] {
  const needle = search.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) => row.id.toLowerCase().includes(needle) || row.billing.includes(needle));
}

// fetchedAgeLabel says how old a model list is, plainly.
export function fetchedAgeLabel(fetchedAt: string | undefined, now = Date.now()): string {
  if (!fetchedAt) return "never refreshed";
  const then = Date.parse(fetchedAt);
  if (Number.isNaN(then)) return "refresh time unknown";
  const minutes = Math.max(0, Math.round((now - then) / 60000));
  if (minutes < 1) return "refreshed just now";
  if (minutes < 60) return `refreshed ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `refreshed ${hours} h ago`;
  return `refreshed ${Math.round(hours / 24)} days ago`;
}

export const dataUseLabels: Record<DataUse, string> = {
  "free-training": "Free tier may train on prompts — throwaway code only",
  "paid-no-training": "Paid tier — prompts not used for training",
  "local-private": "Local — prompts stay on your computer",
  unknown: "Data use unknown — check the provider's terms",
};

export const tierLabels: Record<TaskTier, string> = {
  light: "Light", standard: "Standard", heavy: "Heavy",
};

// tierDefaultsFor gives preset tier models; empty means no known default.
export function tierDefaultsFor(provider: { id: string; baseUrl: string }): Record<TaskTier, string> {
  if (providerKeyOf(provider) === "gemini") {
    return { light: "gemini-3.5-flash-lite", standard: "gemini-3.8-flash", heavy: "gemini-4-hydrogen" };
  }
  return { light: "", standard: "", heavy: "" };
}

export function providerHost(baseUrl: string): string {
  try { return new URL(baseUrl).host; } catch { return baseUrl || "no address"; }
}

export function yesNoUnknown(value: boolean | null): string {
  return value === null ? "unknown" : value ? "yes" : "no";
}
