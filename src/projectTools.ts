// Project format/lint tools on the screen side: Prettier, Biome, and
// Stylelint run only on an explicit click, inside the agent container,
// using the project's own install. This file shapes requests/results;
// src/App.tsx owns the menu and applying returned text unsaved.
import type { LspDiagnostic } from "./lsp";

export type ProjectToolId = "prettier" | "biome" | "stylelint";
export type ProjectToolOperation = "format" | "check" | "fix";

export interface ProjectToolInfo {
  id: ProjectToolId;
  label: string;
  available: boolean;
  reason?: string;
  server?: string;
  configPath?: string;
  note?: string;
  operations: ProjectToolOperation[];
}

export interface ProjectToolResult {
  available: boolean;
  tool?: string;
  operation?: string;
  reason?: string;
  server?: string;
  configPath?: string;
  note?: string;
  diagnostics: LspDiagnostic[];
  formattedText?: string;
  fixedText?: string;
  changed?: boolean;
  ignored?: boolean;
  fixableCount?: number;
}

export interface ProjectToolStatus {
  available: boolean;
  tools: ProjectToolInfo[];
  diagnostics: LspDiagnostic[];
  reason?: string;
}

// operationLabel names one menu action in plain words.
export function operationLabel(toolLabel: string, operation: ProjectToolOperation): string {
  if (operation === "format") return `Format with ${toolLabel}`;
  if (operation === "fix") return `Fix with ${toolLabel}`;
  return `Check with ${toolLabel}`;
}

// operationIcon picks the Font Awesome class for one operation.
export function operationIcon(operation: ProjectToolOperation): string {
  if (operation === "format") return "fa-solid fa-wand-magic-sparkles";
  if (operation === "fix") return "fa-solid fa-screwdriver-wrench";
  return "fa-solid fa-list-check";
}

// resultText is the text a format/fix run wants in the editor, or
// null when the run produced none.
export function resultText(result: ProjectToolResult): string | null {
  if (typeof result.formattedText === "string") return result.formattedText;
  if (typeof result.fixedText === "string") return result.fixedText;
  return null;
}

// resultSummary is the one-line toast after an explicit run.
export function resultSummary(
  toolLabel: string,
  operation: ProjectToolOperation,
  result: ProjectToolResult,
): string {
  if (!result.available) return result.reason || `${toolLabel} could not run`;
  if (result.ignored) return `${toolLabel} ignores this file`;
  if (operation === "check") {
    const count = result.diagnostics.length;
    if (count === 0) return `${toolLabel}: no problems`;
    return `${toolLabel}: ${count} problem${count === 1 ? "" : "s"}`;
  }
  if (result.changed) {
    return operation === "format"
      ? `Formatted with ${toolLabel} (unsaved)`
      : `Fixed with ${toolLabel} (unsaved)`;
  }
  return `${toolLabel}: already ${operation === "format" ? "formatted" : "clean"}`;
}

// toolFileSupported mirrors agent/project-tools.mjs, so the menu can
// hide tools that never run on this file kind.
export function toolFileSupported(tool: ProjectToolId, filePath: string): boolean {
  const lower = String(filePath || "").toLowerCase();
  const extensions: Record<ProjectToolId, string[]> = {
    prettier: [
      ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts", ".vue",
      ".css", ".scss", ".less", ".html", ".json", ".jsonc", ".md", ".markdown",
      ".yaml", ".yml", ".graphql", ".gql",
    ],
    biome: [
      ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts",
      ".json", ".jsonc", ".css", ".graphql", ".gql",
    ],
    stylelint: [".css", ".scss", ".sass", ".less", ".vue", ".html"],
  };
  return extensions[tool].some((extension) => lower.endsWith(extension));
}
