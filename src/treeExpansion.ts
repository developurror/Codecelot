// Pure Project tree expand/collapse decisions: explicit choices per
// folder/file path, defaults supplied by the caller. No React, no storage.

// TreeExpansion maps a tree path to its explicit expanded choice.
// Paths absent from the map use the caller's default (folders open,
// only the current file's blocks open).
export type TreeExpansion = Record<string, boolean>;

// isTreePathExpanded returns the explicit choice for path, else fallback.
export function isTreePathExpanded(expansion: TreeExpansion, path: string, fallback: boolean): boolean {
  return expansion[path] ?? fallback;
}

// toggleTreePath flips path from its current effective state, so the
// first click on a default-open folder collapses it (and vice versa).
export function toggleTreePath(expansion: TreeExpansion, path: string, fallback: boolean): TreeExpansion {
  if (!path) return expansion;
  return { ...expansion, [path]: !isTreePathExpanded(expansion, path, fallback) };
}

// setAllTreePathsExpanded records one explicit choice for every path,
// for collapse-all / expand-all.
export function setAllTreePathsExpanded(paths: string[], expanded: boolean): TreeExpansion {
  const next: TreeExpansion = {};
  for (const path of paths) {
    if (path) next[path] = expanded;
  }
  return next;
}

// sanitizeTreeExpansion keeps saved choices for paths that still exist,
// boolean values only, so stale entries never resurrect deleted rows.
export function sanitizeTreeExpansion(saved: unknown, existingPaths: string[]): TreeExpansion {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  const existing = new Set(existingPaths);
  const next: TreeExpansion = {};
  for (const [path, expanded] of Object.entries(saved as Record<string, unknown>)) {
    if (existing.has(path) && typeof expanded === "boolean") next[path] = expanded;
  }
  return next;
}

// remapTreeExpansion follows a file/folder move: exact path and
// children rename, keeping their expanded choices.
export function remapTreeExpansion(expansion: TreeExpansion, sourcePath: string, movedPath: string): TreeExpansion {
  const next: TreeExpansion = {};
  for (const [path, expanded] of Object.entries(expansion)) {
    if (path === sourcePath) next[movedPath] = expanded;
    else if (path.startsWith(`${sourcePath}/`)) next[`${movedPath}${path.slice(sourcePath.length)}`] = expanded;
    else next[path] = expanded;
  }
  return next;
}

// removeTreeExpansionUnder drops choices for a deleted file/folder subtree.
export function removeTreeExpansionUnder(expansion: TreeExpansion, path: string): TreeExpansion {
  const next: TreeExpansion = {};
  for (const [entryPath, expanded] of Object.entries(expansion)) {
    if (entryPath !== path && !entryPath.startsWith(`${path}/`)) next[entryPath] = expanded;
  }
  return next;
}

// expandableTreePaths lists every folder (including implied ancestors)
// and file path in entries, for sanitize and collapse/expand-all.
export function expandableTreePaths(entries: { path: string; kind: string }[]): string[] {
  const paths = new Set<string>();
  for (const entry of entries) {
    const parts = entry.path.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      paths.add(parts.slice(0, index).join("/"));
    }
    paths.add(entry.path);
  }
  return [...paths];
}
