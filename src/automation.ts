// Automation settings: every feature that acts without an explicit
// click, in one registry. Each control lives in its home Settings tab
// and is regrouped in Settings ▸ Automation; both render the same
// state, so changing one changes the other. Features that can pause
// for a decision offer Off / Ask / On (semi-manual); the rest are
// plain switches because asking every time would be the intrusion.

export type AutomationMode = "off" | "ask" | "on";

export type AutomationHomeTab = "General" | "Agent" | "Language support" | "Linting";

// Mode features store off/ask/on in AutomationSettings; switch
// features keep their existing boolean settings fields, so saved
// settings from before this registry keep working unchanged.
export interface AutomationSettings {
  captureBodies: AutomationMode;
  autoFix: AutomationMode;
  eslintFixOnSave: AutomationMode;
  autoCompletion: boolean;
  autoSnapshots: boolean;
  recheckAfterApply: boolean;
}

export type AutomationId =
  | "rememberSession" | "captureBodies" | "autoSnapshots"
  | "fallback" | "fallbackCrossProvider" | "autoFix" | "recheckAfterApply"
  | "honourProjectConfigs" | "languageServer" | "autoDetect" | "autoCompletion"
  | "eslintEnabled" | "eslintFixOnSave" | "importsFirst" | "trimTrailing"
  | "applyWhileTyping";

export interface AutomationDefinition {
  id: AutomationId;
  home: AutomationHomeTab;
  label: string;
  help: string;
  kind: "mode" | "switch";
}

export const automationDefinitions: AutomationDefinition[] = [
  {
    id: "rememberSession", home: "General", kind: "switch",
    label: "Remember last session",
    help: "Reopen the last project, file, tab, and graph view on startup.",
  },
  {
    id: "captureBodies", home: "General", kind: "mode",
    label: "Capture live request/response bodies and headers",
    help: "Opt-in. The agent preview interceptor reports JSON bodies and safe headers (16 KiB bodies, memory only, never on disk; cookie/auth values redacted) so Debugger Network can inspect requests and feed real inputs instead of mocks. Bodies can contain tokens or passwords; only enable for your own local app. On arms capture whenever a project command runs; Ask confirms once per running app before arming.",
  },
  {
    id: "autoSnapshots", home: "General", kind: "switch",
    label: "Timeline snapshots on edit pauses",
    help: "After an edit burst pauses, snapshot the whole file into History so the change can be diffed or restored. Save and agent-write snapshots happen either way.",
  },
  {
    id: "fallback", home: "Agent", kind: "switch",
    label: "Fall back to the next smaller tier on 429/503",
    help: "Only capacity failures fall back: rate-limited (429) or busy/unavailable (503). Heavy falls to Standard then Light; Standard falls to Light. A bad key or refused prompt stops and shows the real error. The answer badge names the model that actually answered.",
  },
  {
    id: "fallbackCrossProvider", home: "Agent", kind: "switch",
    label: "Allow fallback to another saved provider",
    help: "Off by default: fallback stays on the same provider. Turn this on only if the smaller tiers use a provider you are happy to spend on when the first provider is busy.",
  },
  {
    id: "autoFix", home: "Agent", kind: "mode",
    label: "Automatically report and fix errors",
    help: "Off by default. On sends each new error to the agent and applies its proposals, rechecking after each attempt up to the attempt cap. Ask confirms once per error before the loop starts; the manual Auto-fix button in Debugger works either way.",
  },
  {
    id: "recheckAfterApply", home: "Agent", kind: "switch",
    label: "Recheck tests and rules after agent edits",
    help: "After an accepted proposal or a harness turn, rerun all tests and rules on the fresh files and report the result. Auto-fix always rechecks, since its loop needs the verdict to know when to stop.",
  },
  {
    id: "honourProjectConfigs", home: "Language support", kind: "switch",
    label: "Honour project configs (EditorConfig, tsconfig, VS Code settings)",
    help: "Read the configs this project already has and apply their basics on save. Detection is read-only: config files are never rewritten.",
  },
  {
    id: "languageServer", home: "Language support", kind: "switch",
    label: "Language servers (diagnostics, completion, hover, definition, rename, references, code actions)",
    help: "Open LSP language servers run in the agent container. Off still leaves the built-in save-time type check.",
  },
  {
    id: "autoDetect", home: "Language support", kind: "switch",
    label: "Auto-detect language by file type",
    help: "Pick language support from the file extension. A file pick wins, then detection, then the project pick for unknown extensions. With auto-detect off, the project pick is forced.",
  },
  {
    id: "autoCompletion", home: "Language support", kind: "switch",
    label: "Completion popup while typing",
    help: "Show suggestions automatically after the completion pause when you type a dot. Off keeps manual completion (Ctrl+Space and the editor tools button) and nothing pops up on its own.",
  },
  {
    id: "eslintEnabled", home: "Linting", kind: "switch",
    label: "Project ESLint in the agent container (diagnostics for JavaScript, TypeScript, and Vue; uses the project's own ESLint and config)",
    help: "Diagnostics refresh after a typing pause or on save, matching the language-server timing. The project's own ESLint and config only; nothing is installed for you.",
  },
  {
    id: "eslintFixOnSave", home: "Linting", kind: "mode",
    label: "ESLint fix on save",
    help: "Off by default. On applies the project's ESLint fixes as part of saving; Ask confirms on each save first. The Fix with ESLint button in the editor always asks first by being clicked.",
  },
  {
    id: "importsFirst", home: "Linting", kind: "switch",
    label: "Imports first",
    help: "Move import statements to the top of the file when linting applies.",
  },
  {
    id: "trimTrailing", home: "Linting", kind: "switch",
    label: "Trim trailing whitespace",
    help: "Remove spaces at line ends when linting applies.",
  },
  {
    id: "applyWhileTyping", home: "Linting", kind: "switch",
    label: "Apply while typing (off by default; the editor should not yank control)",
    help: "Lint as you type instead of only on Save file. Off is the default so the editor never moves code under your caret.",
  },
];

export const defaultAutomation: AutomationSettings = {
  captureBodies: "off",
  autoFix: "off",
  eslintFixOnSave: "off",
  autoCompletion: true,
  autoSnapshots: true,
  recheckAfterApply: true,
};

// isAutomationMode reports whether a saved value is a valid mode.
// Args: value (unknown). Returns: type guard for AutomationMode.
export function isAutomationMode(value: unknown): value is AutomationMode {
  return value === "off" || value === "ask" || value === "on";
}

// sanitizeAutomation loads saved automation settings, migrating the
// old boolean fields (autoFixEnabled, captureLiveBodies,
// eslintFixOnSave) to modes when no automation record exists yet.
// Args: value (saved automation), legacy (saved settings object).
// Returns: a complete AutomationSettings.
export function sanitizeAutomation(
  value: unknown,
  legacy: { autoFixEnabled?: unknown; captureLiveBodies?: unknown; eslintFixOnSave?: unknown } = {},
): AutomationSettings {
  const saved = (value && typeof value === "object" ? value : {}) as Partial<AutomationSettings>;
  const mode = (savedMode: unknown, legacyOn: unknown): AutomationMode =>
    isAutomationMode(savedMode) ? savedMode : legacyOn === true ? "on" : "off";
  return {
    captureBodies: mode(saved.captureBodies, legacy.captureLiveBodies),
    autoFix: mode(saved.autoFix, legacy.autoFixEnabled),
    eslintFixOnSave: mode(saved.eslintFixOnSave, legacy.eslintFixOnSave),
    autoCompletion: saved.autoCompletion !== false,
    autoSnapshots: saved.autoSnapshots !== false,
    recheckAfterApply: saved.recheckAfterApply !== false,
  };
}

// automationGroups returns definitions grouped by home tab, in tab
// order, for the regrouped Automation settings tab.
// Returns: [{ home, definitions }] with empty groups omitted.
export function automationGroups(): { home: AutomationHomeTab; definitions: AutomationDefinition[] }[] {
  const homes: AutomationHomeTab[] = ["General", "Agent", "Language support", "Linting"];
  return homes
    .map((home) => ({ home, definitions: automationDefinitions.filter((entry) => entry.home === home) }))
    .filter((group) => group.definitions.length > 0);
}
