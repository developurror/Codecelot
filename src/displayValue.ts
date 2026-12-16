// Display-only value summaries. Block status, console lines, and step
// output must never dump a whole HTML error page or a huge object:
// HTML bodies become a one-line diagnosis, long values are capped with
// their original size noted. Exact JSON (safeJson in runner.ts) stays
// for inputs and comparisons; this module is only for showing values.

const htmlStart = /^\s*(?:<!doctype\s+html|<html[\s>])/i;

// isHtmlBody reports whether a captured/returned value is an HTML page
// (usually a Vite/framework error overlay where JSON was expected).
export function isHtmlBody(value: unknown): value is string {
  return typeof value === "string" && htmlStart.test(value);
}

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// htmlBodySummary is the one-line form of an HTML body: size plus the
// most diagnostic text line (error message over markup/CSS noise).
export function htmlBodySummary(value: string): string {
  const size = value.length < 1024
    ? `${value.length} B`
    : `${(value.length / 1024).toFixed(1)} KiB`;
  const text = decodeEntities(value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n"));
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const diagnostic = lines.find((line) =>
    /(\[vue\/compiler-sfc\]|\[plugin:|ReferenceError|TypeError|SyntaxError|Unterminated|not assignable|is not defined|Internal server error)/i.test(line))
    ?? lines.find((line) => /\berror\b/i.test(line) && line.length > 12)
    ?? lines.find((line) => line.length > 12 && !/^(error|vite|overlay)$/i.test(line))
    ?? "";
  const clipped = diagnostic.length > 220 ? `${diagnostic.slice(0, 219)}…` : diagnostic;
  return `HTML error page (${size})${clipped ? `: ${clipped}` : ""}`;
}

// summarizeForDisplay deep-caps a value for showing: HTML strings become
// summaries, long strings/arrays/objects are clipped with counts.
function summarizeForDisplay(value: unknown, depth: number): unknown {
  if (isHtmlBody(value)) return htmlBodySummary(value);
  if (typeof value === "string") {
    return value.length > 400
      ? `${value.slice(0, 399)}… (${value.length} chars)`
      : value;
  }
  if (Array.isArray(value)) {
    const kept = value.slice(0, 8).map((entry) => summarizeForDisplay(entry, depth + 1));
    if (value.length > 8) kept.push(`… ${value.length - 8} more`);
    return kept;
  }
  if (value && typeof value === "object") {
    if (depth > 4) return "[object]";
    const entries = Object.entries(value as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const [key, entry] of entries.slice(0, 20)) {
      out[key] = typeof entry === "function"
        ? "[function]"
        : summarizeForDisplay(entry, depth + 1);
    }
    if (entries.length > 20) out["…"] = `${entries.length - 20} more keys`;
    return out;
  }
  return value;
}

// displayValue is the capped one-value text for status/console/output.
export function displayValue(value: unknown, limit = 600): string {
  if (isHtmlBody(value)) return htmlBodySummary(value);
  let text: string;
  try {
    text = JSON.stringify(summarizeForDisplay(value, 0)) ?? String(value);
  } catch {
    text = String(value);
  }
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 1))}… (${text.length} chars)`;
}

// truncateDisplayText caps one console/status line. An HTML page
// embedded in the line (label -> <!DOCTYPE html>...) is summarized
// from where it starts, so the label survives and the page does not.
export function truncateDisplayText(line: string, limit = 1200): string {
  const text = String(line ?? "");
  const htmlAt = text.search(/<!doctype\s+html|<html[\s>]/i);
  const kept = htmlAt >= 0
    ? `${text.slice(0, htmlAt)}${htmlBodySummary(text.slice(htmlAt))}`
    : text;
  if (kept.length <= limit) return kept;
  return `${kept.slice(0, Math.max(0, limit - 1))}… (${kept.length} chars)`;
}
