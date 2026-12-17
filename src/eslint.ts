// ESLint client helpers. The project's own ESLint runs in the agent
// container (agent/eslint.mjs); this module only shapes the request,
// merges results with language-server diagnostics, and words the
// honest unavailable states. Diagnostics use the editor shape from
// lsp.ts (0-based line/character, severity 1 error / 2 warning).

import type { LspDiagnostic } from "./lsp.ts";

export interface EslintResult {
  available: boolean;
  reason?: string;
  configPath?: string;
  diagnostics: LspDiagnostic[];
  fixableCount: number;
  fixedText?: string;
  ignored?: boolean;
}

const eslintExtensions = [".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts", ".vue"];

// eslintFileSupported mirrors the runner's extension list.
export function eslintFileSupported(path: string): boolean {
  const lower = path.toLowerCase();
  return eslintExtensions.some((extension) => lower.endsWith(extension));
}

// emptyEslintResult is the no-run state for a file.
export function emptyEslintResult(): EslintResult {
  return { available: false, diagnostics: [], fixableCount: 0 };
}

// normalizeEslintResult defends the UI against a partial reply.
export function normalizeEslintResult(raw: unknown): EslintResult {
  const body = (raw ?? {}) as Partial<EslintResult>;
  return {
    available: body.available === true,
    reason: typeof body.reason === "string" ? body.reason : undefined,
    configPath: typeof body.configPath === "string" ? body.configPath : undefined,
    diagnostics: Array.isArray(body.diagnostics) ? body.diagnostics : [],
    fixableCount: typeof body.fixableCount === "number" ? body.fixableCount : 0,
    fixedText: typeof body.fixedText === "string" ? body.fixedText : undefined,
    ignored: body.ignored === true,
  };
}

// mergeDiagnostics puts ESLint and language-server findings in one
// list, sorted by position; each keeps its source label.
export function mergeDiagnostics(
  lspDiagnostics: LspDiagnostic[],
  eslintDiagnostics: LspDiagnostic[],
): LspDiagnostic[] {
  return [...lspDiagnostics, ...eslintDiagnostics].sort((left, right) =>
    left.line - right.line ||
    left.character - right.character ||
    left.severity - right.severity ||
    left.source.localeCompare(right.source));
}

// diagnosticCounts splits one list into error/warning counts, and
// the ESLint-only share for the status wording.
export function diagnosticCounts(diagnostics: LspDiagnostic[]): {
  errors: number; warnings: number; eslintErrors: number; eslintWarnings: number;
} {
  const counts = { errors: 0, warnings: 0, eslintErrors: 0, eslintWarnings: 0 };
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === 1) counts.errors += 1;
    else counts.warnings += 1;
    if (diagnostic.source === "eslint") {
      if (diagnostic.severity === 1) counts.eslintErrors += 1;
      else counts.eslintWarnings += 1;
    }
  }
  return counts;
}

// eslintStatusLabel is the one-line state shown by the editor:
// running, config in use, or the plain reason it cannot run.
export function eslintStatusLabel(
  result: EslintResult | null,
  enabled: boolean,
  supported: boolean,
): string {
  if (!enabled) return "ESLint off (Settings ▸ Linting)";
  if (!supported) return "ESLint does not lint this file type";
  if (!result) return "ESLint: not run yet";
  if (!result.available) return result.reason ?? "ESLint unavailable";
  if (result.ignored) return "ESLint ignores this file (project ignore rules)";
  const config = result.configPath ? ` (${result.configPath})` : "";
  if (result.diagnostics.length === 0) return `ESLint clean${config}`;
  const fixable = result.fixableCount > 0 ? `, ${result.fixableCount} fixable` : "";
  return `ESLint: ${result.diagnostics.length} problem${result.diagnostics.length === 1 ? "" : "s"}${fixable}${config}`;
}
