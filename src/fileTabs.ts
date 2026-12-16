// Pure VS Code-style file tab decisions: one preview tab at a time,
// pinned tabs stay, closing activates a neighbour. No React, no storage.

// FileTab is one open file; preview tabs are italic and get replaced by
// the next preview unless edited or pinned first.
export interface FileTab {
  path: string;
  preview: boolean;
}

// openTab returns tabs with path open. preview=true replaces the current
// preview tab in place; preview=false pins. Reopening a preview tab with
// preview=false pins it; reopening with preview=true keeps it preview.
export function openTab(tabs: FileTab[], path: string, preview: boolean): FileTab[] {
  if (!path) return tabs;
  const existing = tabs.find((tab) => tab.path === path);
  if (existing) {
    if (!preview && existing.preview) return pinTab(tabs, path);
    return tabs;
  }
  if (preview) {
    const previewIndex = tabs.findIndex((tab) => tab.preview);
    if (previewIndex >= 0) {
      const next = [...tabs];
      next[previewIndex] = { path, preview: true };
      return next;
    }
  }
  return [...tabs, { path, preview }];
}

// pinTab makes a preview tab permanent (double-click or first edit).
export function pinTab(tabs: FileTab[], path: string): FileTab[] {
  if (!tabs.some((tab) => tab.path === path && tab.preview)) return tabs;
  return tabs.map((tab) => (tab.path === path ? { ...tab, preview: false } : tab));
}

// closeTab removes path and picks the neighbour to activate when the
// closed tab was active: the tab to its right, else left, else none.
export function closeTab(
  tabs: FileTab[],
  path: string,
  activePath: string,
): { tabs: FileTab[]; active: string } {
  const index = tabs.findIndex((tab) => tab.path === path);
  if (index < 0) return { tabs, active: activePath };
  const next = tabs.filter((tab) => tab.path !== path);
  if (path !== activePath) return { tabs: next, active: activePath };
  const neighbour = next[index] ?? next[index - 1];
  return { tabs: next, active: neighbour?.path ?? "" };
}

// remapTabs follows a file/folder move: exact path and children rename.
export function remapTabs(tabs: FileTab[], sourcePath: string, movedPath: string): FileTab[] {
  return tabs.map((tab) => {
    if (tab.path === sourcePath) return { ...tab, path: movedPath };
    if (tab.path.startsWith(`${sourcePath}/`)) {
      return { ...tab, path: `${movedPath}${tab.path.slice(sourcePath.length)}` };
    }
    return tab;
  });
}

// removeTabsUnder drops tabs for a deleted file or folder subtree.
export function removeTabsUnder(tabs: FileTab[], path: string): FileTab[] {
  return tabs.filter((tab) => tab.path !== path && !tab.path.startsWith(`${path}/`));
}

// sanitizeTabs keeps saved tabs that still exist, deduped, at most one
// preview (the first saved one wins, later previews become pinned).
export function sanitizeTabs(saved: unknown, existingPaths: string[]): FileTab[] {
  if (!Array.isArray(saved)) return [];
  const existing = new Set(existingPaths);
  const seen = new Set<string>();
  const tabs: FileTab[] = [];
  let previewUsed = false;
  for (const entry of saved) {
    const path = typeof entry === "string" ? entry : (entry as FileTab | null)?.path;
    if (!path || seen.has(path) || !existing.has(path)) continue;
    seen.add(path);
    const wantsPreview = typeof entry === "object" && entry !== null && Boolean((entry as FileTab).preview);
    const preview = wantsPreview && !previewUsed;
    if (preview) previewUsed = true;
    tabs.push({ path, preview });
  }
  return tabs;
}

const sourcePattern = /\.(js|jsx|ts|tsx|mjs|cjs|vue|svelte|py|go|rs|java|cs|cpp|c|h|rb|php)$/i;

// pickInitialFile chooses the one file to show when a project opens:
// the preferred (last active) file, else a main/index entry point,
// else the shallowest source file, else the first plain file.
export function pickInitialFile(paths: string[], preferred = ""): string {
  const files = paths.filter((path) => !path.startsWith(".codecelot/"));
  if (preferred && files.includes(preferred)) return preferred;
  const base = (path: string) => path.split("/").pop() ?? path;
  const depth = (path: string) => path.split("/").length;
  const byDepthThenName = (left: string, right: string) =>
    depth(left) - depth(right) || left.localeCompare(right);
  const entryRank = (path: string) =>
    /^main\./i.test(base(path)) ? 0 : /^index\./i.test(base(path)) ? 1 : 2;
  const entryPoints = files
    .filter((path) => /^(main|index|app)\.(js|jsx|ts|tsx|mjs|cjs|vue|svelte|py|go|rs)$/i.test(base(path)))
    .sort((left, right) => entryRank(left) - entryRank(right) || byDepthThenName(left, right));
  if (entryPoints.length > 0) return entryPoints[0];
  const sources = files
    .filter((path) => sourcePattern.test(path) && !path.includes(".test.") && !base(path).startsWith("."))
    .sort(byDepthThenName);
  if (sources.length > 0) return sources[0];
  const plain = files.filter((path) => !base(path).startsWith(".")).sort(byDepthThenName);
  return plain[0] ?? files[0] ?? "";
}
