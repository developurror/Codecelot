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

export interface AgentTierChoice { providerId: string; model: string }
export type AgentTierChoices = Record<TaskTier, AgentTierChoice>;
export interface ModelPickerOption {
  id: string; label: string; available: boolean;
  billing: ModelRow["billing"]; known: boolean;
}
export interface HarnessModelOption { id: string; label: string }

// Known OpenCode harness models. The list is a picker aid only: free text
// still works for models a login offers that this table does not know.
export const harnessModelOptions: HarnessModelOption[] = [
  { id: "opencode/muse-ember-1.1-free", label: "Muse Ember 1.1 — free" },
  { id: "opencode/deepseek-v4.1-flash-free", label: "DeepSeek V4.1 Flash — free" },
  { id: "opencode/muse-spark-1.3", label: "Muse Spark 1.3 — billed / Go" },
  { id: "opencode/muse-spark-1.2", label: "Muse Spark 1.2 — billed / Go" },
];

export const tierJobLabels: Record<TaskTier, string> = {
  light: "Draft tests/rules, docstrings, brief explanations",
  standard: "Chat, Ask agent, draft a component, fix one block",
  heavy: "Auto-fix, multi-file work, hard debugging",
};

interface AgentProviderLike {
  id: string; baseUrl: string; model: string;
  category?: string; local?: boolean;
  tierModels?: Partial<Record<TaskTier, string>>;
  models?: string[]; modelEntries?: FetchedModel[];
}

// modelPickerOptions merges the fetched list with known models for a
// datalist. Known-but-unlisted models stay visible and labelled, because
// a key may still accept a model its list endpoint did not return.
export function modelPickerOptions(provider: AgentProviderLike): ModelPickerOption[] {
  const fetched = provider.modelEntries ?? (provider.models ?? []).map((id) => ({ id }));
  return overlayModels(provider, fetched).map((row) => ({
    id: row.id,
    available: row.available,
    billing: row.billing,
    known: row.known,
    label: `${row.billing}${row.available ? "" : " · not listed for this key"}${row.known ? "" : " · unknown limits"}`,
  }));
}

// isCodingAgentModel keeps model selects focused on coding/agentic LLMs.
// Provider metadata is inconsistent, so known tool support wins, obvious
// non-chat models drop out, and common coding model families stay.
export function isCodingAgentModel(option: ModelPickerOption): boolean {
  const id = option.id.toLowerCase();
  if (/(embed|embedding|rerank|image|vision-only|audio|speech|tts|whisper|transcri|moderation|roleplay|role-play|uncensored|nsfw)/.test(id)) return false;
  if (option.known) return true;
  return /(coder|coding|code|deepseek|qwen|glm|kimi|claude|gpt|gemini|grok|llama|mistral|devstral|codestral|command|phi|gemma|ministral|nemotron|hermes|o[134](-|$)|sonnet|opus|haiku|flash|pro|mini|nano|turbo|instruct|chat|agent|reason|thinking)/.test(id);
}

export function codingModelPickerOptions(provider: AgentProviderLike, showAll = false): ModelPickerOption[] {
  const options = modelPickerOptions(provider).filter((option) => option.available);
  if (showAll) return options;
  const coding = options.filter(isCodingAgentModel);
  return coding.length ? coding : options;
}

// defaultTierModel is one provider's model for a tier: its saved tier
// model first, then the preset default, then its main model.
export function defaultTierModel(provider: AgentProviderLike, tier: TaskTier): string {
  return provider.tierModels?.[tier]?.trim() || tierDefaultsFor(provider)[tier] || provider.model || "";
}

const emptyTierChoices = (): AgentTierChoices => ({
  light: { providerId: "", model: "" },
  standard: { providerId: "", model: "" },
  heavy: { providerId: "", model: "" },
});

// sanitizeAgentTierChoices keeps only string provider/model pairs from
// saved settings, so old or hand-edited settings cannot break the picker.
export function sanitizeAgentTierChoices(value: unknown): AgentTierChoices {
  const choices = emptyTierChoices();
  if (!value || typeof value !== "object") return choices;
  for (const tier of Object.keys(tierLabels) as TaskTier[]) {
    const entry = (value as Record<string, unknown>)[tier];
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    choices[tier] = {
      providerId: typeof record.providerId === "string" ? record.providerId : "",
      model: typeof record.model === "string" ? record.model : "",
    };
  }
  return choices;
}

export function sanitizeHarnessTierModels(value: unknown): Record<TaskTier, string> {
  const models: Record<TaskTier, string> = { light: "", standard: "", heavy: "" };
  if (!value || typeof value !== "object") return models;
  for (const tier of Object.keys(tierLabels) as TaskTier[]) {
    const entry = (value as Record<string, unknown>)[tier];
    if (typeof entry === "string") models[tier] = entry;
  }
  return models;
}

// resolveAgentTierChoices fills empty or stale tier choices from saved
// providers. A choice pointing at a provider that still exists is kept
// exactly as the user set it, including a free-typed model.
export function resolveAgentTierChoices(
  providers: AgentProviderLike[],
  saved: AgentTierChoices,
  preferredProviderId = "",
): AgentTierChoices {
  const preferred = providers.find((provider) => provider.id === preferredProviderId) ?? providers[0];
  const choices = emptyTierChoices();
  for (const tier of Object.keys(tierLabels) as TaskTier[]) {
    const choice = saved[tier];
    const provider = providers.find((entry) => entry.id === choice.providerId);
    if (provider) {
      choices[tier] = { providerId: provider.id, model: choice.model.trim() || defaultTierModel(provider, tier) };
    } else if (preferred) {
      choices[tier] = { providerId: preferred.id, model: defaultTierModel(preferred, tier) };
    }
  }
  return choices;
}

// --- Usage ledger and fallback chain (agent slices 2 and 4) ---

export interface UsageGroup {
  key: string; providerId?: string; provider?: string; model?: string;
  tier?: string; task?: string; requests: number; failures: number;
  fallbacks: number; inputTokens: number; outputTokens: number;
  totalTokens: number; measuredRequests: number; estimatedRequests: number;
}
export interface ModelCooldown {
  providerId: string; provider: string; model: string;
  until: string; reason: string; status: number;
}
export interface UsageSummary {
  date: string; today: UsageGroup; byProvider: UsageGroup[];
  byModel: UsageGroup[]; byTier: UsageGroup[]; byTask: UsageGroup[];
  entries: number; cooldowns: ModelCooldown[];
}
export interface AnsweredBy {
  providerId: string; provider: string; model: string; tier: TaskTier;
}
export interface ChatUsage {
  inputTokens: number; outputTokens: number; totalTokens: number;
  measured: boolean; tier: string; task: string; fellBackFrom?: string;
}

// usageBadgeLabel names who answered and what it cost, honestly labelled
// measured (provider reported) or estimated (counted from text length).
export function usageBadgeLabel(
  answeredBy: AnsweredBy | undefined,
  usage: ChatUsage | undefined,
  fallbackNote?: string,
): string {
  if (!answeredBy) return "";
  const parts = [fallbackNote || `Answered by ${answeredBy.model}`];
  parts.push(`${tierLabels[answeredBy.tier] ?? answeredBy.tier} tier`);
  if (usage) {
    parts.push(`${usage.totalTokens.toLocaleString()} tokens ${usage.measured ? "measured" : "estimated"}`);
  }
  return parts.join(" · ");
}

export interface FallbackChoice { providerId: string; model: string; tier: TaskTier }

// buildFallbackChain walks tier-down from the chosen tier: heavy falls
// to standard then light, standard to light, light has nowhere to fall.
// Another provider only joins when the user opted in, because falling
// onto a paid provider spends money. Duplicates drop out.
export function buildFallbackChain(
  tier: TaskTier,
  choices: Record<TaskTier, { providerId: string; model: string }>,
  options: { enabled: boolean; allowCrossProvider: boolean },
): FallbackChoice[] {
  if (!options.enabled) return [];
  const order: TaskTier[] = ["heavy", "standard", "light"];
  const primary = choices[tier];
  if (!primary?.providerId || !primary.model) return [];
  const seen = new Set([`${primary.providerId}|${primary.model}`]);
  const chain: FallbackChoice[] = [];
  for (const lower of order.slice(order.indexOf(tier) + 1)) {
    const choice = choices[lower];
    if (!choice?.providerId || !choice.model) continue;
    if (choice.providerId !== primary.providerId && !options.allowCrossProvider) continue;
    const key = `${choice.providerId}|${choice.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    chain.push({ providerId: choice.providerId, model: choice.model, tier: lower });
  }
  return chain;
}

// estimateTokenCount mirrors the server estimate for harness turns,
// which report no token counts: roughly four characters per token.
export function estimateTokenCount(text: string): number {
  return text ? Math.ceil(text.length / 4) : 0;
}

// --- Quotas and prices (agent slice 5) ---

export type QuotaScope = "all" | "automatic" | "provider" | "model" | "tier";
export type QuotaPeriod = "day" | "month";
export interface QuotaRecord {
  id: string; scope: QuotaScope; providerId?: string; provider?: string;
  model?: string; tier?: string; automaticOnly?: boolean; period: QuotaPeriod;
  maxRequests?: number; maxTokens?: number; maxEstimatedCost?: number;
  currency?: string; enabled: boolean;
}
export interface PriceEntry {
  providerId?: string; provider?: string; model: string;
  inputPerMillion: number; outputPerMillion: number;
  currency?: string; checked?: string; edited?: boolean;
}
export interface QuotaStatus {
  quota: QuotaRecord; label: string; requests: number; tokens: number;
  estimatedCost: number; costUnknown?: boolean; percent: number;
  warning?: boolean; exceeded?: boolean; resetAt: string;
}
export interface QuotaData {
  quotas: QuotaRecord[]; prices: PriceEntry[]; statuses: QuotaStatus[];
}
export interface QuotaDecision {
  candidate: { providerId: string; provider?: string; model: string; tier?: string };
  allowed: boolean; warnings?: string[]; blockedBy?: string[];
}

// quotaStatusLabel is the one-line budget state for Settings: use against
// each set limit, percent, and reset time. Cost is always an estimate.
export function quotaStatusLabel(status: QuotaStatus): string {
  const quota = status.quota;
  const parts: string[] = [];
  if (quota.maxRequests) parts.push(`${status.requests}/${quota.maxRequests} requests`);
  if (quota.maxTokens) parts.push(`${status.tokens.toLocaleString()}/${quota.maxTokens.toLocaleString()} tokens`);
  if (quota.maxEstimatedCost) {
    parts.push(status.costUnknown
      ? "estimated cost unknown (add a price row)"
      : `${quota.currency ?? "USD"} ${status.estimatedCost.toFixed(4)}/${quota.maxEstimatedCost.toFixed(2)} estimated`);
  }
  const reset = new Date(status.resetAt);
  const resetText = Number.isNaN(reset.getTime()) ? "" : ` · resets ${reset.toLocaleString()}`;
  const state = !quota.enabled ? "disabled" : status.exceeded ? "limit reached" : status.warning ? "warning: 80% used" : "within budget";
  return `${parts.join(" · ")} · ${Math.round(status.percent)}% · ${state}${resetText}`;
}

// starterAutomaticQuota is the budget offered when auto-fix is first
// enabled: automatic work gets a bound before it can spend unattended.
export function starterAutomaticQuota(): QuotaRecord {
  return {
    id: "automatic-daily", scope: "automatic", automaticOnly: true,
    period: "day", maxRequests: 30, maxTokens: 200000,
    maxEstimatedCost: 1, currency: "USD", enabled: true,
  };
}

// quotaBlockedMessage turns preflight decisions into the plain stop text:
// automatic tasks pause, manual turns are asked before sending anyway.
export function quotaBlockedMessage(decisions: QuotaDecision[], automatic: boolean): string {
  const reasons = [...new Set(decisions.flatMap((decision) => decision.blockedBy ?? []))];
  const detail = reasons.length ? reasons.join("; ") : "a quota limit is reached";
  return automatic
    ? `Automatic task paused: quota reached — ${detail}.`
    : `This would pass your budget: ${detail}. Send anyway for this one turn?`;
}
