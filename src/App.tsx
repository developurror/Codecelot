import { useCallback, useEffect, useMemo, useState } from "react";

// Standalone slice 1: real projects from the workspace folder, a real file
// tree rooted at the project folder, and a plain editor that saves real
// files. The graph pane is an honest placeholder until the shared contracts
// land (see docs/architecture.md).

interface ProjectInfo {
  name: string;
  fileCount: number;
}

interface FileEntry {
  path: string;
  kind: "file" | "folder";
}

interface TreeNode {
  name: string;
  path: string;
  kind: "file" | "folder";
  children: TreeNode[];
}

// apiJson calls the server and throws the server's error message on failure.
async function apiJson<T>(target: string, options?: RequestInit): Promise<T> {
  const response = await fetch(target, options);
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) {
    throw new Error(body.error ?? `request failed (${response.status})`);
  }
  return body as T;
}

// buildTree nests flat project-relative entries into folders and files.
function buildTree(entries: FileEntry[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", kind: "folder", children: [] };
  for (const entry of entries) {
    const parts = entry.path.split("/");
    let current = root;
    parts.forEach((part, index) => {
      const partPath = parts.slice(0, index + 1).join("/");
      let next = current.children.find((child) => child.name === part);
      if (!next) {
        next = {
          name: part,
          path: partPath,
          kind: index === parts.length - 1 ? entry.kind : "folder",
          children: [],
        };
        current.children.push(next);
      }
      current = next;
    });
  }
  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === "folder" ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
    nodes.forEach((node) => sortNodes(node.children));
  };
  sortNodes(root.children);
  return root.children;
}

export function App() {
  const [serverState, setServerState] = useState<"checking" | "connected" | "missing">("checking");
  const [workspaceName, setWorkspaceName] = useState("");
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [selectedProject, setSelectedProject] = useState("");
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState("");
  const [selectedKind, setSelectedKind] = useState<"file" | "folder" | "">("");
  const [editorText, setEditorText] = useState("");
  const [savedText, setSavedText] = useState("");
  const [notice, setNotice] = useState("");
  const [newProjectName, setNewProjectName] = useState("");
  const [newEntryPath, setNewEntryPath] = useState("");
  const [newEntryKind, setNewEntryKind] = useState<"file" | "folder" | "">("");

  const isDirty = editorText !== savedText;
  const tree = useMemo(() => buildTree(entries), [entries]);

  const loadProjects = useCallback(async (keepSelection: string) => {
    const result = await apiJson<{ projects: ProjectInfo[] }>("/api/projects");
    setProjects(result.projects);
    const nextProject =
      result.projects.find((project) => project.name === keepSelection)?.name ??
      result.projects[0]?.name ??
      "";
    setSelectedProject(nextProject);
    return nextProject;
  }, []);

  const loadEntries = useCallback(async (projectName: string) => {
    if (!projectName) {
      setEntries([]);
      return;
    }
    const result = await apiJson<{ entries: FileEntry[] }>(
      `/api/files?project=${encodeURIComponent(projectName)}`,
    );
    setEntries(result.entries);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function connect() {
      try {
        const health = await apiJson<{ workspace: string }>("/api/health");
        if (cancelled) return;
        setWorkspaceName(health.workspace);
        setServerState("connected");
        const projectName = await loadProjects("");
        if (!cancelled) await loadEntries(projectName);
      } catch {
        if (!cancelled) setServerState("missing");
      }
    }
    void connect();
    return () => {
      cancelled = true;
    };
  }, [loadProjects, loadEntries]);

  async function chooseProject(projectName: string) {
    setSelectedProject(projectName);
    setSelectedPath("");
    setSelectedKind("");
    setEditorText("");
    setSavedText("");
    setNotice("");
    try {
      await loadEntries(projectName);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "could not load project");
    }
  }

  async function createProject() {
    const name = newProjectName.trim();
    if (!name) return;
    try {
      await apiJson("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      setNewProjectName("");
      const projectName = await loadProjects(name);
      await loadEntries(projectName);
      setNotice(`Project ${name} created in the workspace folder.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "could not create project");
    }
  }

  async function openFile(path: string) {
    try {
      const response = await fetch(
        `/api/file?project=${encodeURIComponent(selectedProject)}&path=${encodeURIComponent(path)}`,
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `could not open ${path}`);
      }
      const text = await response.text();
      setSelectedPath(path);
      setSelectedKind("file");
      setEditorText(text);
      setSavedText(text);
      setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "could not open file");
    }
  }

  const saveFile = useCallback(async () => {
    if (!selectedProject || !selectedPath || selectedKind !== "file") return;
    try {
      await apiJson(
        `/api/file?project=${encodeURIComponent(selectedProject)}&path=${encodeURIComponent(selectedPath)}`,
        { method: "PUT", body: editorText },
      );
      setSavedText(editorText);
      setNotice(`Saved ${selectedPath}.`);
      await loadEntries(selectedProject);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "could not save file");
    }
  }, [selectedProject, selectedPath, selectedKind, editorText, loadEntries]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveFile();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [saveFile]);

  async function createEntry() {
    const path = newEntryPath.trim().replace(/^\/+/, "");
    if (!path || !newEntryKind) return;
    try {
      if (newEntryKind === "folder") {
        await apiJson(
          `/api/folders?project=${encodeURIComponent(selectedProject)}&path=${encodeURIComponent(path)}`,
          { method: "POST" },
        );
      } else {
        await apiJson(
          `/api/file?project=${encodeURIComponent(selectedProject)}&path=${encodeURIComponent(path)}`,
          { method: "PUT", body: "" },
        );
      }
      setNewEntryPath("");
      setNewEntryKind("");
      await loadEntries(selectedProject);
      if (newEntryKind === "file") await openFile(path);
      setNotice(`Created ${path}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "could not create entry");
    }
  }

  async function deleteSelected() {
    if (!selectedPath) return;
    try {
      await apiJson(
        `/api/file?project=${encodeURIComponent(selectedProject)}&path=${encodeURIComponent(selectedPath)}`,
        { method: "DELETE" },
      );
      setNotice(`Deleted ${selectedPath}.`);
      setSelectedPath("");
      setSelectedKind("");
      setEditorText("");
      setSavedText("");
      await loadEntries(selectedProject);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "could not delete entry");
    }
  }

  return (
    <div className="app">
      <header className="topBar">
        <span className="logo">Codecelot</span>
        <label className="projectPicker">
          Project
          <select
            value={selectedProject}
            disabled={serverState !== "connected" || projects.length === 0}
            onChange={(event) => void chooseProject(event.target.value)}
          >
            {projects.length === 0 ? <option value="">no projects yet</option> : null}
            {projects.map((project) => (
              <option key={project.name} value={project.name}>
                {project.name} ({project.fileCount} files)
              </option>
            ))}
          </select>
        </label>
        <span className="newProject">
          <input
            value={newProjectName}
            placeholder="new project name"
            disabled={serverState !== "connected"}
            onChange={(event) => setNewProjectName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void createProject();
            }}
          />
          <button type="button" disabled={serverState !== "connected"} onClick={() => void createProject()}>
            New project
          </button>
        </span>
        <span className="serverState">
          {serverState === "connected"
            ? `workspace: ${workspaceName}`
            : serverState === "checking"
              ? "connecting…"
              : "no server"}
        </span>
      </header>

      {serverState === "missing" ? (
        <main className="missingServer">
          <h1>No standalone server</h1>
          <p>
            This screen needs the Codecelot server, which owns the workspace
            folder. Start it with Docker:
          </p>
          <pre>docker compose up --build</pre>
          <p>Then open http://localhost:8080 again.</p>
        </main>
      ) : (
        <>
          <main className="workspace">
            <aside className="sidePane" aria-label="Project">
              <div className="paneTitle">Project</div>
              <div className="treeRoot">{selectedProject || "—"}/</div>
              <ul className="tree">
                {tree.map((node) => (
                  <TreeRow
                    key={node.path}
                    node={node}
                    depth={0}
                    selectedPath={selectedPath}
                    onOpenFile={(path) => void openFile(path)}
                    onSelectFolder={(path) => { setSelectedPath(path); setSelectedKind("folder"); }}
                  />
                ))}
              </ul>
              {selectedProject && entries.length === 0 ? (
                <p className="panelText">This project folder is empty.</p>
              ) : null}
              <div className="treeActions">
                <button
                  type="button"
                  disabled={!selectedProject}
                  onClick={() => setNewEntryKind(newEntryKind === "file" ? "" : "file")}
                >
                  New file
                </button>
                <button
                  type="button"
                  disabled={!selectedProject}
                  onClick={() => setNewEntryKind(newEntryKind === "folder" ? "" : "folder")}
                >
                  New folder
                </button>
                <button type="button" disabled={!selectedPath} onClick={() => void deleteSelected()}>
                  Delete
                </button>
              </div>
              {newEntryKind ? (
                <div className="entryForm">
                  <input
                    autoFocus
                    value={newEntryPath}
                    placeholder={newEntryKind === "file" ? "path/to/file.js" : "path/to/folder"}
                    onChange={(event) => setNewEntryPath(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void createEntry();
                    }}
                  />
                  <button type="button" onClick={() => void createEntry()}>
                    Create {newEntryKind}
                  </button>
                </div>
              ) : null}
            </aside>

            <section className="graphPane" aria-label="Graph">
              <div className="paneTitle">Graph</div>
              <div className="graphPlaceholder">
                <p>
                  {selectedPath
                    ? `Selected: ${selectedPath}`
                    : "Select a file in the Project tree."}
                </p>
                <p className="muted">
                  The box graph arrives with the shared code-block contracts.
                  Until then this pane stays empty on purpose — no demo blocks.
                </p>
              </div>
            </section>
          </main>

          <section className="editorPane" aria-label="Editor">
            <div className="editorBar">
              <span className="paneTitle">
                {selectedPath || "no file open"}
                {isDirty ? " · unsaved" : ""}
              </span>
              <button type="button" disabled={selectedKind !== "file" || !isDirty} onClick={() => void saveFile()}>
                Save (Ctrl+S)
              </button>
            </div>
            <textarea
              className="editor"
              value={editorText}
              disabled={selectedKind !== "file"}
              spellCheck={false}
              placeholder={selectedPath ? "" : "Open a file from the Project tree."}
              onChange={(event) => setEditorText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Tab") {
                  event.preventDefault();
                  const area = event.currentTarget;
                  const start = area.selectionStart;
                  const nextText =
                    editorText.slice(0, start) + "\t" + editorText.slice(area.selectionEnd);
                  setEditorText(nextText);
                  requestAnimationFrame(() => {
                    area.selectionStart = start + 1;
                    area.selectionEnd = start + 1;
                  });
                }
              }}
            />
          </section>
        </>
      )}

      {notice ? <footer className="notice">{notice}</footer> : null}
    </div>
  );
}

// TreeRow renders one file or folder, and a folder's children under it.
// Test files are magenta, like the rest of Codecelot.
function TreeRow({
  node,
  depth,
  selectedPath,
  onOpenFile,
  onSelectFolder,
}: {
  node: TreeNode;
  depth: number;
  selectedPath: string;
  onOpenFile: (path: string) => void;
  onSelectFolder: (path: string) => void;
}) {
  const isTestFile = node.kind === "file" && node.name.includes(".test.");
  return (
    <li>
      <button
        type="button"
        className={[
          "treeRow",
          node.path === selectedPath ? "selected" : "",
          isTestFile ? "testFile" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        style={{ paddingLeft: `${10 + depth * 16}px` }}
        onClick={() =>
          node.kind === "file" ? onOpenFile(node.path) : onSelectFolder(node.path)
        }
      >
        {node.kind === "folder" ? `${node.name}/` : node.name}
        {isTestFile ? " · TEST" : ""}
      </button>
      {node.children.length > 0 ? (
        <ul className="tree">
          {node.children.map((child) => (
            <TreeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              onOpenFile={onOpenFile}
              onSelectFolder={onSelectFolder}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}
