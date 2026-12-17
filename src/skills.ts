// Agent skills tab helpers: the skill-file shapes the server returns
// and the small wording/path rules the tab shares with tests.

export interface AgentSkillFile {
  path: string;
  label: string;
  kind: string;
  enabled: boolean;
  bytes: number;
  // bundled: the Codecelot editor skill. written: false while it is
  // listed from the server and SKILLS.md is not in the project yet.
  bundled: boolean;
  written: boolean;
}

// skillKindIcons picks one Font Awesome icon per skill kind.
export const skillKindIcons: Record<string, string> = {
  skills: "fa-book-open",
  agents: "fa-robot",
  claude: "fa-message",
  copilot: "fa-plane",
  cursor: "fa-arrow-pointer",
  skill: "fa-wand-magic-sparkles",
};

// normalizeSkillFiles defends the tab against a partial reply.
export function normalizeSkillFiles(raw: unknown): AgentSkillFile[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is Record<string, unknown> =>
      typeof entry === "object" && entry !== null &&
      typeof (entry as Record<string, unknown>).path === "string")
    .map((entry) => ({
      path: String(entry.path),
      label: typeof entry.label === "string" ? entry.label : "Skill",
      kind: typeof entry.kind === "string" ? entry.kind : "skill",
      enabled: entry.enabled !== false,
      bytes: typeof entry.bytes === "number" ? entry.bytes : 0,
      bundled: entry.bundled === true,
      written: entry.written !== false,
    }));
}

// enabledSkillPaths is the harness read list, in server order: only
// written files can be read from disk. The unwritten bundled skill
// travels as text instead (bundledSkillNeedsEmbed).
export function enabledSkillPaths(files: AgentSkillFile[]): string[] {
  return files.filter((file) => file.enabled && file.written).map((file) => file.path);
}

// bundledSkillNeedsEmbed reports whether the enabled bundled editor
// skill is still unwritten, so harness chat must carry its text in
// the prompt rather than tell the agent to read SKILLS.md.
export function bundledSkillNeedsEmbed(files: AgentSkillFile[]): boolean {
  return files.some((file) => file.bundled && !file.written && file.enabled);
}

// newSkillPath validates the Add form: a plain name becomes
// skills/<name>.md; a path already in a skill shape is kept.
export function newSkillPath(input: string): { path: string } | { error: string } {
  const trimmed = input.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!trimmed) return { error: "Give the skill a name, for example testing" };
  if (trimmed.includes("..") || trimmed.startsWith("/")) {
    return { error: "Skill path must stay inside the project" };
  }
  if (/^(skills|agents|claude)\.md$/i.test(trimmed)) return { path: trimmed };
  if (!trimmed.includes("/")) {
    const name = trimmed.replace(/\.md$/i, "");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
      return { error: "Skill names use letters, numbers, dash, underscore, and dots" };
    }
    return { path: `skills/${name}.md` };
  }
  const lower = trimmed.toLowerCase();
  const shaped =
    /(^|\/)(skills|agents|claude)\.md$/.test(lower) ||
    lower.endsWith(".github/muse-instructions.md") ||
    (lower.includes(".cursor/rules/") && (lower.endsWith(".md") || lower.endsWith(".mdc"))) ||
    /(^|\/)skills\/[^/]+\.md$/.test(lower);
  if (!shaped) {
    return { error: "Path must be SKILLS.md, AGENTS.md, CLAUDE.md, .cursor/rules/*.md, .github/muse-instructions.md, or skills/*.md" };
  }
  return { path: trimmed };
}

// skillTemplate is the starter text for a new skill file.
export function skillTemplate(path: string): string {
  const name = path.split("/").pop()?.replace(/\.mdc?$/i, "") ?? "skill";
  return `# ${name}\n\nInstructions for agents working in this project.\n\n- \n`;
}

// skillsSummaryLine words the tab header count.
export function skillsSummaryLine(files: AgentSkillFile[], loadingEnabled: boolean): string {
  if (files.length === 0) return "No skills listed yet";
  const enabled = files.filter((file) => file.enabled).length;
  if (!loadingEnabled) return `${files.length} skill${files.length === 1 ? "" : "s"}; loading is off`;
  return `${files.length} skill${files.length === 1 ? "" : "s"}, ${enabled} loaded with chat`;
}
