import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseBlocks, type CodeBlock } from "./blocks";

// Standalone parity slice 2: Space-matching layout (graph centre, inspector
// right by default, editor bottom), a real block graph parsed from the open
// file, whole-file/block editing, and per-block metadata in a sidecar file.

interface ProjectInfo { name: string; fileCount: number }
interface FileEntry { path: string; kind: "file" | "folder" }
interface TreeNode { name: string; path: string; kind: "file" | "folder"; children: TreeNode[] }
interface BlockMeta { description?: string; inputs?: string; outputs?: string; x?: number; y?: number }
interface ProjectMeta { blocks: Record<string, BlockMeta> }
interface Settings {
  panelSide: "left" | "right";
  rememberSession: boolean;
  inspectorWidth: number;
  editorHeight: number;
  inspectorCollapsed: boolean;
  editorCollapsed: boolean;
}

const inspectorTabs = ["Project", "Unit tests", "Rules", "Performance", "Preview", "Chat with your agent", "Console", "About"] as const;
type InspectorTab = (typeof inspectorTabs)[number];

const tabHelp: Record<InspectorTab, string> = {
  Project: "Project tree. Click a file to open it, manage files and folders, edit the selected block's description and ports.",
  "Unit tests": "Unit tests for the open file and selected block. Runner arrives in a later slice.",
  Rules: "Rules each block must obey, plus project-wide rules. Checker arrives in a later slice.",
  Performance: "Speed numbers from runs. Audits arrive with the run engine.",
  Preview: "The running app, when the project has one. Arrives in a later slice.",
  "Chat with your agent": "Talk to your agent about the selected block. Agent connection arrives in a later slice.",
  Console: "Messages from Codecelot itself: saves, loads, and problems.",
  About: "What this version does, and where its settings and metadata live.",
};

const defaultSettings: Settings = {
  panelSide: "right",
  rememberSession: true,
  inspectorWidth: 320,
  editorHeight: 280,
  inspectorCollapsed: false,
  editorCollapsed: false,
};

// loadJson reads one localStorage key, falling back when absent or corrupt.
function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...(JSON.parse(raw) as Partial<T>) } : fallback;
  } catch {
    return fallback;
  }
}

// apiJson calls the server and throws the server's error message on failure.
async function apiJson<T>(target: string, options?: RequestInit): Promise<T> {
  const response = await fetch(target, options);
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new Error(body.error ?? `request failed (${response.status})`);
  return body as T;
}

// buildTree nests flat entries into folders and files, folders first.
function buildTree(entries: FileEntry[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", kind: "folder", children: [] };
  for (const entry of entries) {
    const parts = entry.path.split("/");
    let current = root;
    parts.forEach((part, index) => {
      let next = current.children.find((child) => child.name === part);
      if (!next) {
        next = {
          name: part,
          path: parts.slice(0, index + 1).join("/"),
          kind: index === parts.length - 1 ? entry.kind : "folder",
          children: [],
        };
        current.children.push(next);
      }
      current = next;
    });
  }
  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => (a.kind !== b.kind ? (a.kind === "folder" ? -1 : 1) : a.name.localeCompare(b.name)));
    nodes.forEach((node) => sortNodes(node.children));
  };
  sortNodes(root.children);
  return root.children;
}

const isTestFile = (path: string) => path.includes(".test.");
const metaKey = (filePath: string, blockName: string) => `${filePath}::${blockName}`;

export function App() {
  const [settings, setSettings] = useState<Settings>(() => loadJson("codecelot.settings", defaultSettings));
  const savedSession = useMemo(
    () => loadJson("codecelot.session", { project: "", file: "", tab: "Project" as InspectorTab, zoom: 1, panX: 0, panY: 0 }),
    [],
  );
  const [serverState, setServerState] = useState<"checking" | "connected" | "missing">("checking");
  const [workspaceName, setWorkspaceName] = useState("");
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [project, setProject] = useState("");
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [currentFile, setCurrentFile] = useState("");
  const [fileText, setFileText] = useState("");
  const [editorText, setEditorText] = useState("");
  const [savedEditorText, setSavedEditorText] = useState("");
  const [editorMode, setEditorMode] = useState<"whole" | "block">("whole");
  const [selectedBlockId, setSelectedBlockId] = useState("");
  const [highlightBlockId, setHighlightBlockId] = useState("");
  const [activeTab, setActiveTab] = useState<InspectorTab>("Project");
  const [metadata, setMetadata] = useState<ProjectMeta>({ blocks: {} });
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [notice, setNotice] = useState("");
  const [consoleLines, setConsoleLines] = useState<string[]>([]);
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [treeSearch, setTreeSearch] = useState("");
  const [selectedTreePath, setSelectedTreePath] = useState("");
  const [newEntryKind, setNewEntryKind] = useState<"file" | "folder" | "">("");
  const [newEntryPath, setNewEntryPath] = useState("");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [fitOn, setFitOn] = useState(false);
  const [propertyDraft, setPropertyDraft] = useState({ description: "", inputs: "", outputs: "" });

  const graphRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<
    | { kind: "box"; blockId: string; startX: number; startY: number; originX: number; originY: number }
    | { kind: "pan"; startX: number; startY: number; originX: number; originY: number }
    | { kind: "inspector"; startX: number; originWidth: number }
    | { kind: "editor"; startY: number; originHeight: number }
    | null
  >(null);

  const blocks = useMemo(
    () => (currentFile && /\.(js|jsx|ts|tsx|mjs|cjs)$/.test(currentFile) ? parseBlocks(fileText) : []),
    [currentFile, fileText],
  );
  const selectedBlock = blocks.find((block) => block.id === selectedBlockId) ?? null;
  const isDirty = editorText !== savedEditorText;
  const visibleEntries = entries.filter((entry) => !entry.path.startsWith(".codecelot"));
  const fileTabs = visibleEntries.filter((entry) => entry.kind === "file");
  const tree = useMemo(() => {
    const filtered = treeSearch
      ? visibleEntries.filter((entry) => entry.path.toLowerCase().includes(treeSearch.toLowerCase()))
      : visibleEntries;
    return buildTree(filtered);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, treeSearch]);

  const log = useCallback((line: string) => {
    setConsoleLines((previous) => [...previous.slice(-99), line]);
    setNotice(line);
  }, []);

  // Persist settings and (when allowed) the session.
  useEffect(() => {
    localStorage.setItem("codecelot.settings", JSON.stringify(settings));
  }, [settings]);
  useEffect(() => {
    if (settings.rememberSession && project) {
      localStorage.setItem(
        "codecelot.session",
        JSON.stringify({ project, file: currentFile, tab: activeTab, zoom, panX: pan.x, panY: pan.y }),
      );
    }
  }, [settings.rememberSession, project, currentFile, activeTab, zoom, pan]);

  const loadEntries = useCallback(async (projectName: string) => {
    const result = await apiJson<{ entries: FileEntry[] }>(
      `/api/files?project=${encodeURIComponent(projectName)}`,
    );
    setEntries(result.entries);
    return result.entries;
  }, []);

  const loadMetadata = useCallback(async (projectName: string) => {
    try {
      const response = await fetch(
        `/api/file?project=${encodeURIComponent(projectName)}&path=${encodeURIComponent(".codecelot/project.json")}`,
      );
      if (!response.ok) {
        setMetadata({ blocks: {} });
        return;
      }
      const parsed = JSON.parse(await response.text()) as ProjectMeta;
      setMetadata({ blocks: parsed.blocks ?? {} });
    } catch {
      setMetadata({ blocks: {} });
      log("Metadata file .codecelot/project.json could not be read; treating it as empty.");
    }
  }, [log]);

  const saveMetadata = useCallback(
    async (next: ProjectMeta) => {
      setMetadata(next);
      if (!project) return;
      try {
        await apiJson(
          `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(".codecelot/project.json")}`,
          { method: "PUT", body: JSON.stringify(next, null, 2) },
        );
      } catch (error) {
        log(error instanceof Error ? error.message : "could not save metadata");
      }
    },
    [project, log],
  );

  const openFile = useCallback(
    async (projectName: string, path: string) => {
      const response = await fetch(
        `/api/file?project=${encodeURIComponent(projectName)}&path=${encodeURIComponent(path)}`,
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `could not open ${path}`);
      }
      const text = await response.text();
      setCurrentFile(path);
      setFileText(text);
      setEditorText(text);
      setSavedEditorText(text);
      setEditorMode("whole");
      setSelectedBlockId("");
      setSelectedTreePath(path);
    },
    [],
  );

  const openProject = useCallback(
    async (projectName: string, fileToOpen = "") => {
      setProject(projectName);
      setCurrentFile("");
      setFileText("");
      setEditorText("");
      setSavedEditorText("");
      setSelectedBlockId("");
      const loadedEntries = await loadEntries(projectName);
      await loadMetadata(projectName);
      const firstFile =
        loadedEntries.find((entry) => entry.path === fileToOpen && entry.kind === "file")?.path ??
        loadedEntries.find((entry) => entry.kind === "file" && entry.path.endsWith("main.js"))?.path ??
        loadedEntries.find((entry) => entry.kind === "file" && !entry.path.startsWith(".codecelot"))?.path ??
        "";
      if (firstFile) await openFile(projectName, firstFile);
    },
    [loadEntries, loadMetadata, openFile],
  );

  useEffect(() => {
    let cancelled = false;
    async function connect() {
      try {
        const health = await apiJson<{ workspace: string }>("/api/health");
        if (cancelled) return;
        setWorkspaceName(health.workspace);
        setServerState("connected");
        const result = await apiJson<{ projects: ProjectInfo[] }>("/api/projects");
        if (cancelled) return;
        setProjects(result.projects);
        const restore = loadJson("codecelot.settings", defaultSettings).rememberSession;
        const wanted = restore ? savedSession.project : "";
        const startProject =
          result.projects.find((entry) => entry.name === wanted)?.name ?? result.projects[0]?.name ?? "";
        if (restore) {
          setActiveTab(savedSession.tab);
          setZoom(savedSession.zoom || 1);
          setPan({ x: savedSession.panX || 0, y: savedSession.panY || 0 });
        }
        if (startProject) await openProject(startProject, restore ? savedSession.file : "");
      } catch {
        if (!cancelled) setServerState("missing");
      }
    }
    void connect();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Default box positions, with saved layout winning.
  useEffect(() => {
    const next: Record<string, { x: number; y: number }> = {};
    blocks.forEach((block, index) => {
      const saved = metadata.blocks[metaKey(currentFile, block.name)];
      next[block.id] = {
        x: saved?.x ?? 40 + (index % 3) * 340,
        y: saved?.y ?? 40 + Math.floor(index / 3) * 300,
      };
    });
    setPositions(next);
  }, [blocks, metadata, currentFile]);

  // Property draft follows the selected block.
  useEffect(() => {
    if (!selectedBlock) return;
    const saved = metadata.blocks[metaKey(currentFile, selectedBlock.name)];
    setPropertyDraft({
      description: saved?.description ?? "",
      inputs: saved?.inputs ?? selectedBlock.inputs.join(", "),
      outputs: saved?.outputs ?? selectedBlock.outputs.join(", "),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBlockId, currentFile]);

  const selectBlock = useCallback((block: CodeBlock) => {
    setSelectedBlockId(block.id);
    setEditorMode("block");
    setEditorText(block.code);
    setSavedEditorText(block.code);
  }, []);

  const showWholeFile = useCallback(() => {
    setSelectedBlockId("");
    setEditorMode("whole");
    setEditorText(fileText);
    setSavedEditorText(fileText);
  }, [fileText]);

  const saveEditor = useCallback(async () => {
    if (!project || !currentFile || !isDirty) return;
    try {
      let nextFileText = editorText;
      if (editorMode === "block" && selectedBlock) {
        nextFileText =
          fileText.slice(0, selectedBlock.startOffset) + editorText + fileText.slice(selectedBlock.endOffset);
      }
      await apiJson(
        `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(currentFile)}`,
        { method: "PUT", body: nextFileText },
      );
      setFileText(nextFileText);
      setSavedEditorText(editorText);
      log(editorMode === "block" && selectedBlock ? `Saved block ${selectedBlock.name}.` : `Saved ${currentFile}.`);
      await loadEntries(project);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not save");
    }
  }, [project, currentFile, isDirty, editorMode, selectedBlock, editorText, fileText, loadEntries, log]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveEditor();
      }
      if (event.key === "Escape") {
        setProjectModalOpen(false);
        setSettingsModalOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [saveEditor]);

  // Shift+scroll zooms the graph; plain scroll keeps its normal meaning.
  useEffect(() => {
    const graph = graphRef.current;
    if (!graph) return;
    function onWheel(event: WheelEvent) {
      if (!event.shiftKey) return;
      event.preventDefault();
      setFitOn(false);
      setZoom((previous) => Math.min(2.5, Math.max(0.2, previous * (event.deltaY < 0 ? 1.1 : 0.9))));
    }
    graph.addEventListener("wheel", onWheel, { passive: false });
    return () => graph.removeEventListener("wheel", onWheel);
  }, [serverState]);

  const fitView = useCallback(() => {
    const graph = graphRef.current;
    if (!graph || blocks.length === 0) return;
    const points = blocks.map((block) => positions[block.id] ?? { x: 40, y: 40 });
    const minX = Math.min(...points.map((point) => point.x)) - 24;
    const minY = Math.min(...points.map((point) => point.y)) - 24;
    const maxX = Math.max(...points.map((point) => point.x + 300));
    const maxY = Math.max(...points.map((point) => point.y + 280));
    const scale = Math.min(
      graph.clientWidth / Math.max(1, maxX - minX),
      graph.clientHeight / Math.max(1, maxY - minY),
      1.25,
    );
    setZoom(scale);
    setPan({ x: -minX * scale, y: -minY * scale });
  }, [blocks, positions]);

  useEffect(() => {
    if (!fitOn) return;
    fitView();
    const graph = graphRef.current;
    if (!graph) return;
    const observer = new ResizeObserver(() => fitView());
    observer.observe(graph);
    return () => observer.disconnect();
  }, [fitOn, fitView]);

  // One pointer handler set for box drag, graph pan, and panel resizing.
  useEffect(() => {
    function onMove(event: PointerEvent) {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.kind === "box") {
        setPositions((previous) => ({
          ...previous,
          [drag.blockId]: {
            x: drag.originX + (event.clientX - drag.startX) / zoom,
            y: drag.originY + (event.clientY - drag.startY) / zoom,
          },
        }));
      } else if (drag.kind === "pan") {
        setPan({ x: drag.originX + event.clientX - drag.startX, y: drag.originY + event.clientY - drag.startY });
      } else if (drag.kind === "inspector") {
        const delta = event.clientX - drag.startX;
        const width = drag.originWidth + (settings.panelSide === "right" ? -delta : delta);
        setSettings((previous) => ({ ...previous, inspectorWidth: Math.min(640, Math.max(220, width)) }));
      } else {
        const height = drag.originHeight - (event.clientY - drag.startY);
        setSettings((previous) => ({ ...previous, editorHeight: Math.min(720, Math.max(120, height)) }));
      }
    }
    function onUp() {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag?.kind === "box") {
        const block = blocks.find((entry) => entry.id === drag.blockId);
        const position = positions[drag.blockId];
        if (block && position) {
          const key = metaKey(currentFile, block.name);
          void saveMetadata({
            blocks: { ...metadata.blocks, [key]: { ...metadata.blocks[key], x: Math.round(position.x), y: Math.round(position.y) } },
          });
        }
      }
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [zoom, settings.panelSide, blocks, positions, currentFile, metadata, saveMetadata]);

  async function createProject() {
    const name = newProjectName.trim();
    if (!name) return;
    try {
      await apiJson("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const result = await apiJson<{ projects: ProjectInfo[] }>("/api/projects");
      setProjects(result.projects);
      setNewProjectName("");
      setProjectModalOpen(false);
      await openProject(name);
      log(`Project ${name} created in the workspace folder.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not create project");
    }
  }

  async function createEntry() {
    const path = newEntryPath.trim().replace(/^\/+/, "");
    if (!path || !newEntryKind || !project) return;
    try {
      if (newEntryKind === "folder") {
        await apiJson(`/api/folders?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`, { method: "POST" });
      } else {
        await apiJson(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`, { method: "PUT", body: "" });
      }
      setNewEntryPath("");
      setNewEntryKind("");
      await loadEntries(project);
      if (newEntryKind === "file") await openFile(project, path);
      log(`Created ${path}.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not create entry");
    }
  }

  async function deleteTreeEntry() {
    if (!selectedTreePath || !project) return;
    try {
      await apiJson(
        `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(selectedTreePath)}`,
        { method: "DELETE" },
      );
      log(`Deleted ${selectedTreePath}.`);
      if (selectedTreePath === currentFile) {
        setCurrentFile("");
        setFileText("");
        setEditorText("");
        setSavedEditorText("");
      }
      setSelectedTreePath("");
      await loadEntries(project);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not delete entry");
    }
  }

  async function saveProperties() {
    if (!selectedBlock) return;
    const key = metaKey(currentFile, selectedBlock.name);
    await saveMetadata({
      blocks: { ...metadata.blocks, [key]: { ...metadata.blocks[key], ...propertyDraft } },
    });
    log(`Saved properties for ${selectedBlock.name}.`);
  }

  // Caret line in whole-file view amber-highlights its block, no selection.
  function onEditorCaret() {
    const area = editorRef.current;
    if (!area || editorMode !== "whole") return;
    const line = editorText.slice(0, area.selectionStart).split("\n").length;
    const block = blocks.find((entry) => line >= entry.startLine && line <= entry.endLine);
    setHighlightBlockId(block?.id ?? "");
  }

  const wires = useMemo(() => {
    const result: { key: string; from: CodeBlock; to: CodeBlock }[] = [];
    for (const block of blocks) {
      for (const calledName of block.calls) {
        const target = blocks.find(
          (entry) => entry.name === calledName || entry.members.includes(calledName),
        );
        if (target && target.id !== block.id) {
          result.push({ key: `${target.id}->${block.id}`, from: target, to: block });
        }
      }
    }
    return result;
  }, [blocks]);

  if (serverState === "missing") {
    return (
      <div className="app">
        <main className="missingServer">
          <h1>No standalone server</h1>
          <p>This screen needs the Codecelot server, which owns the workspace folder. Start it with Docker:</p>
          <pre>docker compose up --build</pre>
          <p>Then open the address again.</p>
        </main>
      </div>
    );
  }

  const inspector = (
    <aside
      className={`inspector side-${settings.panelSide}`}
      style={settings.inspectorCollapsed ? undefined : { width: settings.inspectorWidth }}
      aria-label="Inspector"
    >
      {settings.inspectorCollapsed ? (
        <button
          type="button"
          className="collapseRail"
          title="Show the side panel"
          onClick={() => setSettings((previous) => ({ ...previous, inspectorCollapsed: false }))}
        >
          {settings.panelSide === "right" ? "‹" : "›"}
        </button>
      ) : (
        <>
          <nav className="panelTabs">
            {inspectorTabs.map((tab) => (
              <button
                key={tab}
                type="button"
                title={tabHelp[tab]}
                className={tab === activeTab ? "tab active" : "tab"}
                onClick={() => setActiveTab(tab)}
              >
                {tab}
              </button>
            ))}
            <button
              type="button"
              className="iconButton"
              title="Hide the side panel"
              onClick={() => setSettings((previous) => ({ ...previous, inspectorCollapsed: true }))}
            >
              {settings.panelSide === "right" ? "›" : "‹"}
            </button>
          </nav>
          <div className="inspectorBody">
            {activeTab === "Project" ? (
              <>
                <div className="panelHeading">
                  <span>Project</span>
                  <span className="lightbulb" title={tabHelp.Project}>💡</span>
                </div>
                <input
                  className="treeSearch"
                  value={treeSearch}
                  placeholder="Search files"
                  onChange={(event) => setTreeSearch(event.target.value)}
                />
                <div className="treeRoot">{project || "—"}/</div>
                <ul className="tree">
                  {tree.map((node) => (
                    <TreeRow
                      key={node.path}
                      node={node}
                      depth={0}
                      selectedPath={selectedTreePath}
                      onOpenFile={(path) => void openFile(project, path).catch((error) => log(String(error)))}
                      onSelectFolder={setSelectedTreePath}
                    />
                  ))}
                </ul>
                <div className="treeActions">
                  <button type="button" disabled={!project} onClick={() => setNewEntryKind(newEntryKind === "file" ? "" : "file")}>
                    New file
                  </button>
                  <button type="button" disabled={!project} onClick={() => setNewEntryKind(newEntryKind === "folder" ? "" : "folder")}>
                    New folder
                  </button>
                  <button type="button" disabled={!selectedTreePath} onClick={() => void deleteTreeEntry()}>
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
                {selectedBlock ? (
                  <div className="properties">
                    <div className="panelHeading">
                      <span>{selectedBlock.name}</span>
                      <span className="blockKind">{selectedBlock.kind}</span>
                    </div>
                    <label>
                      Description
                      <textarea
                        value={propertyDraft.description}
                        placeholder="Describe what this block of code does in plain language"
                        onChange={(event) => setPropertyDraft({ ...propertyDraft, description: event.target.value })}
                      />
                    </label>
                    <label>
                      Inputs
                      <input
                        value={propertyDraft.inputs}
                        placeholder="input"
                        onChange={(event) => setPropertyDraft({ ...propertyDraft, inputs: event.target.value })}
                      />
                    </label>
                    <label>
                      Outputs
                      <input
                        value={propertyDraft.outputs}
                        placeholder="result"
                        onChange={(event) => setPropertyDraft({ ...propertyDraft, outputs: event.target.value })}
                      />
                    </label>
                    <button type="button" onClick={() => void saveProperties()}>
                      Save properties
                    </button>
                  </div>
                ) : (
                  <p className="panelText">Select a block in the graph to edit its description and ports.</p>
                )}
              </>
            ) : activeTab === "Console" ? (
              <>
                <div className="panelHeading">
                  <span>Console</span>
                  <span className="lightbulb" title={tabHelp.Console}>💡</span>
                </div>
                {consoleLines.length === 0 ? <p className="panelText">Nothing yet.</p> : null}
                {consoleLines.map((line, index) => (
                  <p key={index} className="consoleLine">{line}</p>
                ))}
              </>
            ) : activeTab === "About" ? (
              <>
                <div className="panelHeading">
                  <span>About</span>
                  <span className="lightbulb" title={tabHelp.About}>💡</span>
                </div>
                <p className="panelText">
                  Standalone Codecelot. Projects live in the workspace folder; only that folder is shared
                  with the container.
                </p>
                <p className="panelText">
                  Block descriptions, ports, and box positions live in .codecelot/project.json inside each
                  project (hidden from the tree). Settings and last session live in this browser for now.
                </p>
                <p className="panelText">Graph, editor, and Project tree work. Tests, rules, performance, Preview, and agent chat arrive in later slices.</p>
              </>
            ) : (
              <>
                <div className="panelHeading">
                  <span>{activeTab}</span>
                  <span className="lightbulb" title={tabHelp[activeTab]}>💡</span>
                </div>
                <p className="panelText">Not wired yet in the standalone version.</p>
              </>
            )}
          </div>
        </>
      )}
    </aside>
  );

  const inspectorResize = settings.inspectorCollapsed ? null : (
    <div
      className="resizeHandle vertical"
      title="Drag to resize the side panel"
      onPointerDown={(event) => {
        dragRef.current = { kind: "inspector", startX: event.clientX, originWidth: settings.inspectorWidth };
      }}
    />
  );

  return (
    <div className="app">
      <header className="topBar">
        <span className="logo">Codecelot</span>
        <button type="button" onClick={() => setProjectModalOpen(true)}>
          Project ▾
        </button>
        <span className="topStatus">
          {project ? `${project}${currentFile ? ` · ${currentFile}` : ""}` : "no project open"}
        </span>
        <span className="serverState">
          {serverState === "connected" ? `workspace: ${workspaceName}` : "connecting…"}
        </span>
      </header>

      <main className="workspace">
        {settings.panelSide === "left" ? (
          <>
            {inspector}
            {inspectorResize}
          </>
        ) : null}

        <section className="graphPane" aria-label="Graph">
          <div className="graphBar">
            <div className="fileTabs">
              {fileTabs.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  title={`Open ${entry.path} as a whole file`}
                  className={[
                    "fileTab",
                    entry.path === currentFile ? "active" : "",
                    isTestFile(entry.path) ? "testFile" : "",
                  ].filter(Boolean).join(" ")}
                  onClick={() => void openFile(project, entry.path).catch((error) => log(String(error)))}
                >
                  {entry.path.split("/").pop()}
                  {isTestFile(entry.path) ? " TEST" : ""}
                </button>
              ))}
              {fileTabs.length === 0 ? <span className="muted">no files yet</span> : null}
            </div>
            <span className="lightbulb" title="Graph of the open file's code blocks. Click a box to edit it, drag to move it, right-drag to pan, Shift+scroll to zoom.">
              💡
            </span>
          </div>

          <div
            className="graphCanvas"
            ref={graphRef}
            onContextMenu={(event) => event.preventDefault()}
            onPointerDown={(event) => {
              if (event.button === 1 || event.button === 2) {
                event.preventDefault();
                setFitOn(false);
                dragRef.current = { kind: "pan", startX: event.clientX, startY: event.clientY, originX: pan.x, originY: pan.y };
              } else if (event.button === 0 && event.target === event.currentTarget) {
                showWholeFile();
                setFitOn(false);
                dragRef.current = { kind: "pan", startX: event.clientX, startY: event.clientY, originX: pan.x, originY: pan.y };
              }
            }}
          >
            <div
              className="graphWorld"
              style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
              onPointerDown={(event) => {
                if (event.button === 0 && event.target === event.currentTarget) {
                  showWholeFile();
                  setFitOn(false);
                  dragRef.current = { kind: "pan", startX: event.clientX, startY: event.clientY, originX: pan.x, originY: pan.y };
                }
              }}
            >
              <svg className="wireLayer" width="4000" height="3000">
                {wires.map((wire) => {
                  const from = positions[wire.from.id] ?? { x: 40, y: 40 };
                  const to = positions[wire.to.id] ?? { x: 40, y: 40 };
                  const startX = from.x + 300;
                  const startY = from.y + 90;
                  const endX = to.x;
                  const endY = to.y + 90;
                  const bend = Math.max(40, Math.abs(endX - startX) / 2);
                  return (
                    <path
                      key={wire.key}
                      d={`M ${startX} ${startY} C ${startX + bend} ${startY}, ${endX - bend} ${endY}, ${endX} ${endY}`}
                      className="wire"
                    />
                  );
                })}
              </svg>
              {blocks.map((block) => {
                const position = positions[block.id] ?? { x: 40, y: 40 };
                const saved = metadata.blocks[metaKey(currentFile, block.name)];
                return (
                  <article
                    key={block.id}
                    className={[
                      "block",
                      block.id === selectedBlockId ? "selected" : "",
                      block.id === highlightBlockId ? "highlighted" : "",
                    ].filter(Boolean).join(" ")}
                    style={{ left: position.x, top: position.y }}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return;
                      event.stopPropagation();
                      selectBlock(block);
                      dragRef.current = {
                        kind: "box",
                        blockId: block.id,
                        startX: event.clientX,
                        startY: event.clientY,
                        originX: position.x,
                        originY: position.y,
                      };
                    }}
                  >
                    <header className="blockHeader">
                      <span>{block.name}</span>
                      <span className="blockKind">
                        {block.kind}
                        {block.exported ? " · exported" : ""}
                        {block.kind === "import" && block.source ? ` · ${block.source}` : ""}
                      </span>
                    </header>
                    <p className="blockDescription">
                      {saved?.description || "No description yet. Select the box and write one in the Project panel."}
                    </p>
                    <div className="blockPorts">
                      <span>in: {saved?.inputs ?? (block.inputs.join(", ") || "—")}</span>
                      <span>out: {saved?.outputs ?? (block.outputs.join(", ") || "—")}</span>
                    </div>
                    <div className="blockStatus">
                      <span>lines {block.startLine}–{block.endLine}</span>
                      <span>{block.calls.length ? `calls ${block.calls.join(", ")}` : "calls nothing here"}</span>
                      <span>{block.members.length && block.kind === "class" ? block.members.join(", ") : block.exported ? "exported" : "local"}</span>
                    </div>
                  </article>
                );
              })}
              {currentFile && blocks.length === 0 ? (
                <p className="graphEmpty">No top-level code blocks found in {currentFile} yet.</p>
              ) : null}
              {!currentFile ? <p className="graphEmpty">Open a project file to see its blocks.</p> : null}
            </div>
            <div className="graphControls">
              <button type="button" title="Zoom out" onClick={() => { setFitOn(false); setZoom((value) => Math.max(0.2, value * 0.9)); }}>−</button>
              <button type="button" title="Zoom in" onClick={() => { setFitOn(false); setZoom((value) => Math.min(2.5, value * 1.1)); }}>+</button>
              <button
                type="button"
                title="Fit view. When on, the graph refits when the panel resizes."
                className={fitOn ? "active" : ""}
                onClick={() => {
                  const next = !fitOn;
                  setFitOn(next);
                  if (next) fitView();
                }}
              >
                Fit view{fitOn ? " ✓" : ""}
              </button>
            </div>
            <span className="graphHint">Right-drag to pan · Shift+scroll to zoom</span>
          </div>
        </section>

        {settings.panelSide === "right" ? (
          <>
            {inspectorResize}
            {inspector}
          </>
        ) : null}
      </main>

      {!settings.editorCollapsed ? (
        <div
          className="resizeHandle horizontal"
          title="Drag to resize the editor"
          onPointerDown={(event) => {
            dragRef.current = { kind: "editor", startY: event.clientY, originHeight: settings.editorHeight };
          }}
        />
      ) : null}
      <section
        className="editorPane"
        aria-label="Editor"
        style={settings.editorCollapsed ? undefined : { height: settings.editorHeight }}
      >
        <div className="editorBar">
          <span className="editorTitle" title={currentFile}>
            {currentFile
              ? editorMode === "block" && selectedBlock
                ? `${currentFile} · ${selectedBlock.name}`
                : currentFile
              : "no file open"}
            {isDirty ? " · unsaved" : ""}
          </span>
          <span className="lightbulb" title="Text editor. Whole file by default; selecting a box shows only its block. Ctrl+S saves. Nothing is rewritten while you type.">
            💡
          </span>
          <button type="button" disabled={!currentFile || !isDirty} onClick={() => void saveEditor()}>
            {editorMode === "block" ? "Save block (Ctrl+S)" : "Save file (Ctrl+S)"}
          </button>
          <button
            type="button"
            className="iconButton"
            title={settings.editorCollapsed ? "Show the editor" : "Hide the editor"}
            onClick={() => setSettings((previous) => ({ ...previous, editorCollapsed: !previous.editorCollapsed }))}
          >
            {settings.editorCollapsed ? "⌃" : "⌄"}
          </button>
        </div>
        {!settings.editorCollapsed ? (
          <div className="editorBody">
            <div className="lineNumbers" ref={gutterRef} aria-hidden="true">
              {editorText.split("\n").map((_, index) => (
                <span key={index}>{index + 1}</span>
              ))}
            </div>
            <textarea
              ref={editorRef}
              className="editor"
              value={editorText}
              disabled={!currentFile}
              spellCheck={false}
              placeholder={currentFile ? "" : "Open a file from the Project tree."}
              onChange={(event) => setEditorText(event.target.value)}
              onClick={onEditorCaret}
              onKeyUp={onEditorCaret}
              onScroll={(event) => {
                if (gutterRef.current) gutterRef.current.scrollTop = event.currentTarget.scrollTop;
              }}
              onKeyDown={(event) => {
                if (event.key === "Tab") {
                  event.preventDefault();
                  const area = event.currentTarget;
                  const start = area.selectionStart;
                  setEditorText(editorText.slice(0, start) + "\t" + editorText.slice(area.selectionEnd));
                  requestAnimationFrame(() => {
                    area.selectionStart = start + 1;
                    area.selectionEnd = start + 1;
                  });
                }
              }}
            />
          </div>
        ) : null}
      </section>

      {notice ? <footer className="notice">{notice}</footer> : null}

      {projectModalOpen ? (
        <div className="modalOverlay" onClick={() => setProjectModalOpen(false)}>
          <div className="modal" role="dialog" aria-label="Project" onClick={(event) => event.stopPropagation()}>
            <h2>Project</h2>
            <h3>New project</h3>
            <div className="entryForm">
              <input
                autoFocus
                value={newProjectName}
                placeholder="new project name"
                onChange={(event) => setNewProjectName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void createProject();
                }}
              />
              <button type="button" onClick={() => void createProject()}>Create</button>
            </div>
            <h3>Open project</h3>
            {projects.length === 0 ? <p className="panelText">No projects in the workspace yet.</p> : null}
            <ul className="projectList">
              {projects.map((entry) => (
                <li key={entry.name}>
                  <button
                    type="button"
                    className={entry.name === project ? "active" : ""}
                    onClick={() => {
                      setProjectModalOpen(false);
                      void openProject(entry.name).catch((error) => log(String(error)));
                    }}
                  >
                    {entry.name} ({entry.fileCount} files)
                  </button>
                </li>
              ))}
            </ul>
            <div className="modalActions">
              <button
                type="button"
                onClick={() => {
                  setProjectModalOpen(false);
                  setSettingsSaved(false);
                  setSettingsModalOpen(true);
                }}
              >
                Settings
              </button>
              <button type="button" onClick={() => setProjectModalOpen(false)}>Close</button>
            </div>
          </div>
        </div>
      ) : null}

      {settingsModalOpen ? (
        <div className="modalOverlay" onClick={() => setSettingsModalOpen(false)}>
          <div className="modal" role="dialog" aria-label="Settings" onClick={(event) => event.stopPropagation()}>
            <h2>Settings</h2>
            <fieldset>
              <legend>Side panel</legend>
              <label>
                <input
                  type="radio"
                  name="panelSide"
                  checked={settings.panelSide === "right"}
                  onChange={() => setSettings((previous) => ({ ...previous, panelSide: "right" }))}
                />
                Right
              </label>
              <label>
                <input
                  type="radio"
                  name="panelSide"
                  checked={settings.panelSide === "left"}
                  onChange={() => setSettings((previous) => ({ ...previous, panelSide: "left" }))}
                />
                Left
              </label>
            </fieldset>
            <label className="checkRow">
              <input
                type="checkbox"
                checked={settings.rememberSession}
                onChange={(event) =>
                  setSettings((previous) => ({ ...previous, rememberSession: event.target.checked }))
                }
              />
              Remember last session
            </label>
            {settingsSaved ? <p className="savedNote">Settings saved!</p> : null}
            <div className="modalActions">
              <button
                type="button"
                onClick={() => {
                  localStorage.setItem("codecelot.settings", JSON.stringify(settings));
                  if (!settings.rememberSession) localStorage.removeItem("codecelot.session");
                  setSettingsSaved(true);
                }}
              >
                Save settings
              </button>
              <button type="button" onClick={() => setSettingsModalOpen(false)}>Close</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// TreeRow renders one file or folder, and a folder's children under it.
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
  return (
    <li>
      <button
        type="button"
        title={node.path}
        className={[
          "treeRow",
          node.path === selectedPath ? "selected" : "",
          isTestFile(node.path) ? "testFile" : "",
        ].filter(Boolean).join(" ")}
        style={{ paddingLeft: `${10 + depth * 16}px` }}
        onClick={() => (node.kind === "file" ? onOpenFile(node.path) : onSelectFolder(node.path))}
      >
        {node.kind === "folder" ? `${node.name}/` : node.name}
        {isTestFile(node.path) ? " · TEST" : ""}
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
