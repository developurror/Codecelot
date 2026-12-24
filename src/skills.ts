// Agent skills tab helpers: the skill-file shapes the server returns
// and the small wording/path rules the tab shares with tests.

export interface AgentSkillFile {
  // id is the path for written files; the virtual bundled entry uses
  // "bundled:CODECELOT.md" so it stays apart from a written copy with
  // the same display name.
  id: string;
  path: string;
  label: string;
  kind: string;
  enabled: boolean;
  bytes: number;
  // bundled: the virtual Codecelot editor skill (written false, it
  // lives in the server). copy: a written duplicate of it. Bundled
  // and copy are one group; only one loads at a time.
  bundled: boolean;
  copy: boolean;
  written: boolean;
  group: string; // "codecelot" | "rule" | "tdd" | "teacher" for bundled/copy, else ""
}

// skillKindIcons picks one Font Awesome icon per skill kind.
export const skillKindIcons: Record<string, string> = {
  codecelot: "fa-book-open",
  rule: "fa-shield-halved",
  tdd: "fa-vial",
  teacher: "fa-chalkboard-user",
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
      id: typeof entry.id === "string" ? entry.id : String(entry.path),
      path: String(entry.path),
      label: typeof entry.label === "string" ? entry.label : "Skill",
      kind: typeof entry.kind === "string" ? entry.kind : "skill",
      enabled: entry.enabled !== false,
      bytes: typeof entry.bytes === "number" ? entry.bytes : 0,
      bundled: entry.bundled === true,
      copy: entry.copy === true,
      written: entry.written !== false,
      group: typeof entry.group === "string" ? entry.group : "",
    }));
}

// isBundledGroup: a bundled entry or a written copy of one. Each
// group (codecelot, rule, tdd, teacher) loads exactly one version at a time.
export function isBundledGroup(file: AgentSkillFile): boolean {
  return file.group !== "" || file.bundled || file.copy;
}

function groupKey(file: AgentSkillFile): string {
  return file.group || (file.path === "RULE.md" ? "rule" : file.path === "TDD.md" ? "tdd" : file.path === "TEACHER.md" ? "teacher" : "codecelot");
}

// allSkillsLoaded drives the Load all skills switch. Each bundled
// group counts as loaded when exactly one member is on.
export function allSkillsLoaded(files: AgentSkillFile[]): boolean {
  // TEACHER.md follows teacher mode, not load-all: it is off by
  // default and only loads while teacher mode is on.
  files = files.filter((file) => groupKey(file) !== "teacher" || !isBundledGroup(file));
  if (files.length === 0) return false;
  const groups = new Map<string, AgentSkillFile[]>();
  for (const file of files.filter(isBundledGroup)) {
    groups.set(groupKey(file), [...(groups.get(groupKey(file)) ?? []), file]);
  }
  const rest = files.filter((file) => !isBundledGroup(file));
  return rest.every((file) => file.enabled) &&
    [...groups.values()].every((group) => group.filter((file) => file.enabled).length === 1);
}

// someSkillsLoaded drives the switch's in-between state.
export function someSkillsLoaded(files: AgentSkillFile[]): boolean {
  return files.some((file) => file.enabled);
}

// enabledSkillPaths is the harness read list, in server order: only
// written files can be read from disk. Bundled entries travel as
// text instead (bundledSkillsToEmbed).
export function enabledSkillPaths(files: AgentSkillFile[]): string[] {
  return files.filter((file) => file.enabled && file.written).map((file) => file.path);
}

// bundledSkillsToEmbed lists enabled bundled skills whose text must
// ride in the harness prompt, since there is no project file to read.
export function bundledSkillsToEmbed(files: AgentSkillFile[]): AgentSkillFile[] {
  return files.filter((file) => file.bundled && file.enabled);
}

// bundledSkillNeedsEmbed kept for older callers/tests.
export function bundledSkillNeedsEmbed(files: AgentSkillFile[]): boolean {
  return bundledSkillsToEmbed(files).length > 0;
}

// newSkillPath validates the Add form: a plain name becomes
// skills/<name>.md; a path already in a skill shape is kept.
export function newSkillPath(input: string): { path: string } | { error: string } {
  const trimmed = input.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!trimmed) return { error: "Give the skill a name, for example testing" };
  if (trimmed.includes("..") || trimmed.startsWith("/")) {
    return { error: "Skill path must stay inside the project" };
  }
  const rootSkill = /^(codecelot|rule|tdd|teacher|skills|agents|claude)\.md$/i.exec(trimmed);
  if (rootSkill) return { path: `${rootSkill[1].toUpperCase()}.md` };
  if (!trimmed.includes("/")) {
    const name = trimmed.replace(/\.md$/i, "");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
      return { error: "Skill names use letters, numbers, dash, underscore, and dots" };
    }
    return { path: `skills/${name}.md` };
  }
  const lower = trimmed.toLowerCase();
  const shaped =
    /(^|\/)(codecelot|rule|tdd|teacher|skills|agents|claude)\.md$/.test(lower) ||
    lower.endsWith(".github/muse-instructions.md") ||
    (lower.includes(".cursor/rules/") && (lower.endsWith(".md") || lower.endsWith(".mdc"))) ||
    /(^|\/)skills\/[^/]+\.md$/.test(lower);
  if (!shaped) {
    return { error: "Path must be CODECELOT.md, RULE.md, TDD.md, TEACHER.md, SKILLS.md, AGENTS.md, CLAUDE.md, .cursor/rules/*.md, .github/muse-instructions.md, or skills/*.md" };
  }
  return { path: trimmed };
}

// skillTemplate is the starter text for a new skill file.
export function skillTemplate(path: string): string {
  const name = path.split("/").pop()?.replace(/\.mdc?$/i, "") ?? "skill";
  return `# ${name}\n\nInstructions for agents working in this project.\n\n- \n`;
}

// skillsSummaryLine words the tab header count. A skill whose switch
// is on is loaded; there is no separate master gate.
export function skillsSummaryLine(files: AgentSkillFile[]): string {
  if (files.length === 0) return "No skills listed yet";
  const enabled = files.filter((file) => file.enabled).length;
  return `${files.length} skill${files.length === 1 ? "" : "s"}, ${enabled} loaded with chat`;
}
