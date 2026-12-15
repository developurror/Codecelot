import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseBlocks, type CodeBlock } from "./blocks";
import {
  callBlock,
  checkRules,
  collectTests,
  loadRegistry,
  parseTestList,
  ruleLabels,
  runGraph,
  runTests,
  safeJson,
  type ProjectFile,
  type Rule,
  type RuleKind,
  type RuleResult,
  type RunResult,
  type TestResult,
} from "./runner";

// Standalone parity slice 2: Space-matching layout (graph centre, inspector
// right by default, editor bottom), a real block graph parsed from the open
// file, whole-file/block editing, and per-block metadata in a sidecar file.

interface ProjectInfo { name: string; fileCount: number }
interface FileEntry { path: string; kind: "file" | "folder" }
interface TreeNode { name: string; path: string; kind: "file" | "folder"; children: TreeNode[] }
interface BlockMeta { description?: string; inputs?: string; outputs?: string; x?: number; y?: number }
interface PerfRun { at: string; source: string; timings: Record<string, number> }
interface ProjectMeta {
  blocks: Record<string, BlockMeta>;
  blockRules: Record<string, Rule[]>;
  projectRules: Rule[];
  performance: { runs: PerfRun[]; baseline: Record<string, number> };
}
const emptyMeta = (): ProjectMeta => ({
  blocks: {},
  blockRules: {},
  projectRules: [],
  performance: { runs: [], baseline: {} },
});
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
  "Unit tests": "Unit tests for the open file or selected block. Write test(\"block\", \"what it should do\", { input, expected }) or test(\"name\", () => { assertEqual(a, b); assertTrue(x); assertThrows(fn); }) in a .test.js file.",
  Rules: "Rules each block must obey, plus project-wide rules when no block is selected. Results say how they were checked; none is a proof.",
  Performance: "Speed numbers from graph and test runs. Slowest block is marked; save a baseline to see changes.",
  Preview: "The running app when the project has one; otherwise run the selected block with JSON input.",
  "Chat with your agent": "Talk to your agent about the selected block. Agent connection arrives in a later slice.",
  Console: "Output from runs, tests, rules, and Preview. Latest line at the bottom.",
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
  const [metadata, setMetadata] = useState<ProjectMeta>(emptyMeta);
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
  const [projectFiles, setProjectFiles] = useState<ProjectFile[]>([]);
  const [busy, setBusy] = useState("");
  const [runInputText, setRunInputText] = useState('{ "title": "Buy milk", "todos": [], "id": 1 }');
  const [blockResults, setBlockResults] = useState<Record<string, RunResult>>({});
  const [failedBlockId, setFailedBlockId] = useState("");
  const [testResults, setTestResults] = useState<TestResult[]>([]);
  const [ruleResults, setRuleResults] = useState<RuleResult[]>([]);
  const [ruleDraft, setRuleDraft] = useState<Rule[]>([]);
  const [testEditor, setTestEditor] = useState<{ path: string; text: string; saved: string } | null>(null);
  const [previewTodos, setPreviewTodos] = useState<{ id: number; title: string; done: boolean }[]>([]);
  const [previewTitle, setPreviewTitle] = useState("");
  const [previewError, setPreviewError] = useState<{ block: string; message: string; stack: string } | null>(null);
  const [previewToast, setPreviewToast] = useState("");
  const [previewOutput, setPreviewOutput] = useState("");

  const graphRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const consoleRef = useRef<HTMLDivElement>(null);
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
  const showingTests = activeTab === "Unit tests" && testEditor !== null;
  const displayText = showingTests ? testEditor.text : editorText;
  const displayDirty = showingTests ? testEditor.text !== testEditor.saved : isDirty;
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
    setConsoleLines((previous) => [...previous.slice(-199), line]);
    setNotice(line);
  }, []);
  const consoleSink = useCallback((line: string) => {
    setConsoleLines((previous) => [...previous.slice(-199), line]);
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

  // loadProjectFiles reads every script file so the runner sees the project.
  const loadProjectFiles = useCallback(async (projectName: string, knownEntries?: FileEntry[]) => {
    const entriesToUse = knownEntries ?? (await loadEntries(projectName));
    const scripts = entriesToUse.filter(
      (entry) => entry.kind === "file" && /\.(js|mjs|cjs)$/.test(entry.path) && !entry.path.startsWith(".codecelot"),
    );
    const loaded: ProjectFile[] = [];
    for (const entry of scripts) {
      const response = await fetch(
        `/api/file?project=${encodeURIComponent(projectName)}&path=${encodeURIComponent(entry.path)}`,
      );
      if (response.ok) loaded.push({ path: entry.path, text: await response.text() });
    }
    setProjectFiles(loaded);
    return loaded;
  }, [loadEntries]);

  const loadMetadata = useCallback(async (projectName: string) => {
    try {
      const response = await fetch(
        `/api/file?project=${encodeURIComponent(projectName)}&path=${encodeURIComponent(".codecelot/project.json")}`,
      );
      if (!response.ok) {
        setMetadata(emptyMeta());
        return;
      }
      const parsed = JSON.parse(await response.text()) as Partial<ProjectMeta>;
      setMetadata({
        blocks: parsed.blocks ?? {},
        blockRules: parsed.blockRules ?? {},
        projectRules: parsed.projectRules ?? [],
        performance: {
          runs: parsed.performance?.runs ?? [],
          baseline: parsed.performance?.baseline ?? {},
        },
      });
    } catch {
      setMetadata(emptyMeta());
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
      setBlockResults({});
      setFailedBlockId("");
      setTestResults([]);
      setRuleResults([]);
      setRuleDraft([]);
      setTestEditor(null);
      setPreviewTodos([]);
      setPreviewError(null);
      setPreviewOutput("");
      const loadedEntries = await loadEntries(projectName);
      await loadMetadata(projectName);
      await loadProjectFiles(projectName, loadedEntries);
      const firstFile =
        loadedEntries.find((entry) => entry.path === fileToOpen && entry.kind === "file")?.path ??
        loadedEntries.find((entry) => entry.kind === "file" && entry.path.endsWith("main.js"))?.path ??
        loadedEntries.find((entry) => entry.kind === "file" && !entry.path.startsWith(".codecelot"))?.path ??
        "";
      if (firstFile) await openFile(projectName, firstFile);
    },
    [loadEntries, loadMetadata, loadProjectFiles, openFile],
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
    setBusy("Saving");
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
      await loadProjectFiles(project);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not save");
    } finally {
      setBusy("");
    }
  }, [project, currentFile, isDirty, editorMode, selectedBlock, editorText, fileText, loadProjectFiles, log]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (activeTab === "Unit tests" && testEditor) void saveTestEditor();
        else void saveEditor();
      }
      if (event.key === "Escape") {
        setProjectModalOpen(false);
        setSettingsModalOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [saveEditor, activeTab, testEditor, project, loadProjectFiles, log]);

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
            ...metadata,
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
      await loadProjectFiles(project);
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
      await loadProjectFiles(project);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not delete entry");
    }
  }

  async function saveProperties() {
    if (!selectedBlock) return;
    const key = metaKey(currentFile, selectedBlock.name);
    await saveMetadata({
      ...metadata,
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


  // parsedRunInput reads the JSON run input, reporting bad JSON plainly.
  function parsedRunInput(): unknown {
    try {
      return JSON.parse(runInputText) as unknown;
    } catch {
      log("Run input is not valid JSON.");
      return null;
    }
  }

  // recordPerformance appends one run's timings to metadata history (cap 50).
  const recordPerformance = useCallback(
    async (source: string, timings: Record<string, number>) => {
      if (Object.keys(timings).length === 0) return;
      const runs = [...metadata.performance.runs, { at: new Date().toISOString(), source, timings }].slice(-50);
      await saveMetadata({ ...metadata, performance: { ...metadata.performance, runs } });
    },
    [metadata, saveMetadata],
  );

  async function runGraphAction() {
    if (!currentFile || blocks.length === 0) return;
    const input = parsedRunInput();
    if (input === null) return;
    setBusy("Running graph");
    try {
      const results = await runGraph(projectFiles, currentFile, blocks, input, consoleSink);
      const byId: Record<string, RunResult> = {};
      const timings: Record<string, number> = {};
      for (const result of results) {
        const block = blocks.find((entry) => entry.name === result.blockName);
        if (block) byId[block.id] = result;
        timings[metaKey(currentFile, result.blockName)] = result.durationMs;
      }
      setBlockResults(byId);
      const failed = results.find((result) => !result.ok);
      setFailedBlockId(failed ? (blocks.find((entry) => entry.name === failed.blockName)?.id ?? "") : "");
      log(failed ? `Run failed in ${failed.blockName}: ${failed.error}` : `Graph run finished: ${results.length} blocks.`);
      await recordPerformance("graph", timings);
    } catch (error) {
      log(error instanceof Error ? error.message : "graph run failed");
    } finally {
      setBusy("");
    }
  }

  // visibleTests filters collected tests to the selected block or open file.
  const collectedTests = useMemo(() => parseTestList(projectFiles), [projectFiles]);
  const visibleTests = collectedTests.filter((test) => {
    if (selectedBlock) return test.blockName === selectedBlock.name || test.description.includes(selectedBlock.name);
    const base = currentFile.replace(/\.test\.(js|mjs|cjs)$/, "").replace(/\.(js|mjs|cjs)$/, "");
    return test.file.replace(/\.test\.(js|mjs|cjs)$/, "") === base || blocks.some((block) => block.name === test.blockName);
  });

  async function runTestsAction() {
    setBusy("Running unit tests");
    try {
      const wanted = new Set(visibleTests.map((test) => `${test.file}::${test.blockName}::${test.description}`));
      const realTests = collectTests(projectFiles, consoleSink).filter((test) =>
        wanted.has(`${test.file}::${test.blockName}::${test.description}`),
      );
      const results = await runTests(projectFiles, realTests, consoleSink);
      setTestResults(results);
      const timings: Record<string, number> = {};
      for (const result of results) {
        if (result.test.blockName) {
          const key = metaKey(currentFile, result.test.blockName);
          timings[key] = (timings[key] ?? 0) + result.durationMs;
        }
      }
      const passed = results.filter((result) => result.ok).length;
      log(`Unit tests: ${passed}/${results.length} passed.`);
      await recordPerformance("unit tests", timings);
    } catch (error) {
      log(error instanceof Error ? error.message : "unit tests failed to run");
    } finally {
      setBusy("");
    }
  }

  // matchingTestFile names the test file for the open source file.
  const matchingTestFile = currentFile.includes(".test.")
    ? currentFile
    : currentFile.replace(/\.(js|mjs|cjs)$/, ".test.$1");

  async function addTestAction() {
    if (!project || !currentFile) return;
    const blockName = selectedBlock?.name ?? blocks.find((block) => block.kind === "function")?.name ?? "blockName";
    const stub = `\ntest("${blockName}", "Describe what ${blockName} should do", {\n\tinput: {},\n\texpected: {},\n});\n`;
    setBusy("Adding test");
    try {
      const existing = projectFiles.find((file) => file.path === matchingTestFile);
      await apiJson(
        `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(matchingTestFile)}`,
        { method: "PUT", body: (existing?.text ?? `// Unit tests for ${currentFile}.\n`) + stub },
      );
      const loaded = await loadProjectFiles(project);
      const updated = loaded.find((file) => file.path === matchingTestFile);
      if (updated) setTestEditor({ path: updated.path, text: updated.text, saved: updated.text });
      log(`Test added to ${matchingTestFile}. Edit it in the editor, then Save tests.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not add test");
    } finally {
      setBusy("");
    }
  }

  // Rule draft follows selection: block rules, or project rules when none.
  useEffect(() => {
    setRuleDraft(
      selectedBlock
        ? (metadata.blockRules[metaKey(currentFile, selectedBlock.name)] ?? [])
        : metadata.projectRules,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBlockId, currentFile]);

  async function saveRulesAction() {
    setBusy("Saving rules");
    try {
      if (selectedBlock) {
        const key = metaKey(currentFile, selectedBlock.name);
        await saveMetadata({ ...metadata, blockRules: { ...metadata.blockRules, [key]: ruleDraft } });
      } else {
        await saveMetadata({ ...metadata, projectRules: ruleDraft });
      }
      log(selectedBlock ? `Saved rules for ${selectedBlock.name}.` : "Saved project rules.");
    } finally {
      setBusy("");
    }
  }

  async function checkRulesAction() {
    const input = parsedRunInput();
    if (input === null) return;
    setBusy("Checking rules");
    try {
      const blocksByFile = projectFiles
        .filter((file) => !file.path.includes(".test."))
        .map((file) => ({ file: file.path, blocks: parseBlocks(file.text) }));
      const results = await checkRules(
        projectFiles,
        blocksByFile,
        metadata.blockRules,
        metadata.projectRules,
        input,
        consoleSink,
      );
      setRuleResults(results);
      const held = results.filter((result) => result.ok).length;
      log(`Rules: ${held} held, ${results.length - held} broken. None is a proof.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "rule check failed");
    } finally {
      setBusy("");
    }
  }

  // Test editor follows the Unit tests tab: editor shows the test file.
  useEffect(() => {
    if (activeTab !== "Unit tests" || !matchingTestFile) return;
    const existing = projectFiles.find((file) => file.path === matchingTestFile);
    setTestEditor(
      existing
        ? { path: existing.path, text: existing.text, saved: existing.text }
        : { path: matchingTestFile, text: "", saved: "" },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, matchingTestFile]);

  async function saveTestEditor() {
    if (!project || !testEditor) return;
    setBusy("Saving tests");
    try {
      await apiJson(
        `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(testEditor.path)}`,
        { method: "PUT", body: testEditor.text },
      );
      setTestEditor({ ...testEditor, saved: testEditor.text });
      await loadProjectFiles(project);
      log(`Saved ${testEditor.path}.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not save tests");
    } finally {
      setBusy("");
    }
  }

  // Preview: Todo CRUD when the project has those blocks, else generic run.
  const hasTodoPreview = ["validateTitle", "createTodo", "listTodos", "toggleTodo", "renameTodo", "deleteTodo"].every(
    (name) => projectFiles.some((file) => parseBlocks(file.text).some((block) => block.name === name)),
  );

  async function previewCall(blockName: string, input: unknown): Promise<RunResult> {
    const registry = loadRegistry(projectFiles, consoleSink);
    const result = await callBlock(registry, blockName, input);
    const block = blocks.find((entry) => entry.name === blockName);
    if (block) setBlockResults((previous) => ({ ...previous, [block.id]: result }));
    if (!result.ok) {
      setFailedBlockId(block?.id ?? "");
      setPreviewError({ block: blockName, message: result.error, stack: result.stack });
    } else {
      setFailedBlockId("");
      setPreviewError(null);
    }
    return result;
  }

  async function previewToastHook(operation: string, todos: unknown, extra: Record<string, unknown> = {}) {
    try {
      const registry = loadRegistry(projectFiles, consoleSink);
      if (typeof registry.crudConfirmation !== "function" || typeof registry.showCrudToast !== "function") return;
      const confirmation = await callBlock(registry, "crudConfirmation", { operation, todos, ...extra });
      if (!confirmation.ok) return;
      const shown = await callBlock(registry, "showCrudToast", confirmation.output);
      const output = shown.output as { message?: string } | undefined;
      if (shown.ok && output?.message) {
        setPreviewToast(output.message);
        window.setTimeout(() => setPreviewToast(""), 3000);
      }
    } catch {
      // Toast is decoration; never fail the todo operation for it.
    }
  }

  async function previewAddTodo() {
    setBusy("Preview");
    try {
      const validated = await previewCall("validateTitle", { title: previewTitle });
      if (!validated.ok) return;
      const title = (validated.output as { title: string }).title;
      const created = await previewCall("createTodo", { title, todos: previewTodos });
      if (!created.ok) return;
      const todos = (created.output as { todos: typeof previewTodos }).todos;
      setPreviewTodos(todos);
      setPreviewTitle("");
      await previewToastHook("create", todos);
    } finally {
      setBusy("");
    }
  }

  async function previewTodoOperation(
    blockName: "toggleTodo" | "renameTodo" | "deleteTodo",
    input: Record<string, unknown>,
    operation: string,
  ) {
    setBusy("Preview");
    try {
      const result = await previewCall(blockName, { todos: previewTodos, ...input });
      if (!result.ok) return;
      const todos = (result.output as { todos: typeof previewTodos }).todos;
      setPreviewTodos(todos);
      await previewToastHook(operation, todos, input);
    } finally {
      setBusy("");
    }
  }

  async function previewRunSelected() {
    if (!selectedBlock) return;
    const input = parsedRunInput();
    if (input === null) return;
    setBusy("Preview");
    try {
      const result = await previewCall(selectedBlock.name, input);
      setPreviewOutput(result.ok ? safeJson(result.output) : "");
    } catch (error) {
      log(error instanceof Error ? error.message : "preview run failed");
    } finally {
      setBusy("");
    }
  }

  useEffect(() => {
    const body = consoleRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [consoleLines, activeTab]);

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
            ) : activeTab === "Unit tests" ? (
              <div className="testPanel">
                <div className="panelHeading">
                  <span>Unit tests</span>
                  <span className="lightbulb" title={tabHelp["Unit tests"]}>💡</span>
                </div>
                <p className="panelText">
                  {selectedBlock ? `Tests for ${selectedBlock.name}` : `Tests for ${currentFile || "this file"}`} · {matchingTestFile}
                </p>
                <div className="panelActions">
                  <button type="button" className="magentaButton" disabled={Boolean(busy) || visibleTests.length === 0} onClick={() => void runTestsAction()}>
                    {busy === "Running unit tests" ? <span className="spinner" /> : null} Run unit tests
                  </button>
                  <button type="button" disabled={Boolean(busy) || !currentFile} onClick={() => void addTestAction()}>
                    Add test
                  </button>
                </div>
                {visibleTests.length === 0 ? <p className="panelText">No tests yet. Add one, or write test(...) in {matchingTestFile}.</p> : null}
                <ul className="resultList">
                  {visibleTests.map((test, index) => {
                    const result = testResults.find(
                      (entry) => entry.test.file === test.file && entry.test.description === test.description && entry.test.blockName === test.blockName,
                    );
                    return (
                      <li key={`${test.file}-${index}`} className={result ? (result.ok ? "resultOk" : "resultBad") : ""}>
                        <span>{result ? (result.ok ? "✓" : "✕") : "·"} {test.blockName ? `${test.blockName}: ` : ""}{test.description}</span>
                        {result && !result.ok ? (
                          <>
                            <p className="errorText">{result.error}</p>
                            <details>
                              <summary>Stack trace</summary>
                              <pre className="stackTrace">{result.stack}</pre>
                            </details>
                          </>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : activeTab === "Rules" ? (
              <div>
                <div className="panelHeading">
                  <span>{selectedBlock ? `Rules · ${selectedBlock.name}` : "Project rules"}</span>
                  <span className="lightbulb" title={tabHelp.Rules}>💡</span>
                </div>
                <p className="panelText">Labelled by how each was checked. None is a proof.</p>
                {ruleDraft.map((rule, index) => (
                  <div key={index} className="ruleRow">
                    <input
                      value={rule.text}
                      placeholder="What must hold, in plain language"
                      onChange={(event) => setRuleDraft(ruleDraft.map((entry, at) => (at === index ? { ...entry, text: event.target.value } : entry)))}
                    />
                    <div className="ruleControls">
                      <select
                        value={rule.kind}
                        title="How this rule is checked"
                        onChange={(event) => setRuleDraft(ruleDraft.map((entry, at) => (at === index ? { ...entry, kind: event.target.value as RuleKind } : entry)))}
                      >
                        <option value="static-contains">code must contain</option>
                        <option value="static-forbids">code must not contain</option>
                        <option value="runtime-no-throw">runs without throwing</option>
                        <option value="generated-no-throw">generated inputs, no throw</option>
                      </select>
                      <input
                        value={rule.pattern}
                        placeholder={rule.kind.startsWith("static") ? "text" : "output key (optional)"}
                        onChange={(event) => setRuleDraft(ruleDraft.map((entry, at) => (at === index ? { ...entry, pattern: event.target.value } : entry)))}
                      />
                      <button type="button" title="Delete this rule" onClick={() => setRuleDraft(ruleDraft.filter((_, at) => at !== index))}>×</button>
                    </div>
                    <span className="ruleLabel">{ruleLabels[rule.kind]}</span>
                  </div>
                ))}
                <div className="panelActions">
                  <button type="button" onClick={() => setRuleDraft([...ruleDraft, { text: "", kind: "static-forbids", pattern: "" }])}>
                    Add rule
                  </button>
                  <button type="button" disabled={Boolean(busy)} onClick={() => void saveRulesAction()}>
                    {busy === "Saving rules" ? <span className="spinner" /> : null} {selectedBlock ? "Save rules" : "Save project rules"}
                  </button>
                  <button type="button" disabled={Boolean(busy)} onClick={() => void checkRulesAction()}>
                    {busy === "Checking rules" ? <span className="spinner" /> : null} Check rules
                  </button>
                </div>
                <ul className="resultList">
                  {ruleResults.map((result, index) => (
                    <li key={index} className={result.ok ? "resultOk" : "resultBad"}>
                      {result.ok ? "Held" : "Broken"} [{result.scope}] {result.rule.text} ({result.label}) — {result.detail}
                    </li>
                  ))}
                </ul>
              </div>
            ) : activeTab === "Performance" ? (
              <div>
                <div className="panelHeading">
                  <span>Performance</span>
                  <span className="lightbulb" title={tabHelp.Performance}>💡</span>
                </div>
                {metadata.performance.runs.length === 0 ? (
                  <p className="panelText">No runs yet. Run the graph or the unit tests.</p>
                ) : (
                  <>
                    <table className="perfTable">
                      <thead>
                        <tr><th>Block</th><th>Last</th><th>Avg</th><th>Runs</th><th>vs base</th></tr>
                      </thead>
                      <tbody>
                        {performanceRows(metadata).map((row) => (
                          <tr key={row.key} className={row.slowest ? "bottleneck" : ""}>
                            <td>{row.name}{row.slowest ? " · slowest" : ""}</td>
                            <td>{row.last.toFixed(2)} ms</td>
                            <td>{row.average.toFixed(2)} ms</td>
                            <td>{row.count}</td>
                            <td>{row.delta === null ? "—" : `${row.delta >= 0 ? "+" : ""}${row.delta.toFixed(2)} ms`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <div className="panelActions">
                      <button
                        type="button"
                        onClick={() => {
                          const baseline: Record<string, number> = {};
                          for (const row of performanceRows(metadata)) baseline[row.key] = row.average;
                          void saveMetadata({ ...metadata, performance: { ...metadata.performance, baseline } });
                          log("Performance baseline saved.");
                        }}
                      >
                        Save baseline
                      </button>
                    </div>
                    <p className="panelText">{metadata.performance.runs.length} runs kept (last 50).</p>
                  </>
                )}
              </div>
            ) : activeTab === "Preview" ? (
              <div>
                <div className="panelHeading">
                  <span>Preview</span>
                  <span className="lightbulb" title={tabHelp.Preview}>💡</span>
                </div>
                {previewError ? (
                  <div className="errorBanner">
                    <strong>{previewError.block} failed:</strong> {previewError.message}
                    <details>
                      <summary>Stack trace</summary>
                      <pre className="stackTrace">{previewError.stack}</pre>
                    </details>
                  </div>
                ) : null}
                {hasTodoPreview ? (
                  <div className="previewTodo">
                    <div className="entryForm">
                      <input
                        value={previewTitle}
                        placeholder="New todo title"
                        onChange={(event) => setPreviewTitle(event.target.value)}
                        onKeyDown={(event) => { if (event.key === "Enter") void previewAddTodo(); }}
                      />
                      <button type="button" disabled={Boolean(busy)} onClick={() => void previewAddTodo()}>
                        {busy === "Preview" ? <span className="spinner" /> : null} Add
                      </button>
                    </div>
                    <ul className="todoList">
                      {previewTodos.map((todo) => (
                        <li key={todo.id}>
                          <label>
                            <input
                              type="checkbox"
                              checked={todo.done}
                              onChange={() => void previewTodoOperation("toggleTodo", { id: todo.id }, "toggle")}
                            />
                            <span className={todo.done ? "todoDone" : ""}>{todo.title}</span>
                          </label>
                          <button
                            type="button"
                            title="Rename this todo"
                            onClick={() => {
                              const title = window.prompt("New title", todo.title);
                              if (title) void previewTodoOperation("renameTodo", { id: todo.id, title }, "rename");
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            title="Delete this todo"
                            onClick={() => void previewTodoOperation("deleteTodo", { id: todo.id, removedTitle: todo.title }, "delete")}
                          >
                            Delete
                          </button>
                        </li>
                      ))}
                    </ul>
                    {previewTodos.length === 0 ? <p className="panelText">No todos yet.</p> : null}
                    {previewToast ? <p className="previewToast">{previewToast}</p> : null}
                  </div>
                ) : (
                  <div>
                    <p className="panelText">Run the selected block with the JSON run input from the top bar.</p>
                    <div className="panelActions">
                      <button type="button" disabled={Boolean(busy) || !selectedBlock} onClick={() => void previewRunSelected()}>
                        {busy === "Preview" ? <span className="spinner" /> : null} Run {selectedBlock?.name ?? "selected block"}
                      </button>
                    </div>
                    {previewOutput ? <pre className="previewOutput">{previewOutput}</pre> : null}
                  </div>
                )}
              </div>
            ) : activeTab === "Console" ? (
              <>
                <div className="panelHeading">
                  <span>Console</span>
                  <span className="lightbulb" title={tabHelp.Console}>💡</span>
                  <button type="button" className="iconButton" title="Clear the console" onClick={() => setConsoleLines([])}>
                    Clear
                  </button>
                </div>
                <div className="consoleBody" ref={consoleRef}>
                  {consoleLines.length === 0 ? <p className="panelText">Nothing yet.</p> : null}
                  {consoleLines.map((line, index) => (
                    <p key={index} className="consoleLine">{line}</p>
                  ))}
                </div>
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
                  Block descriptions, ports, box positions, rules, and performance history live in .codecelot/project.json inside each
                  project (hidden from the tree). Settings and last session live in this browser for now.
                </p>
                <p className="panelText">Graph, editor, Project tree, unit tests, rules, performance, Preview, and Console work. Agent chat arrives in a later slice. Rules are labelled by check strength; none is a proof.</p>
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
        <input
          className="runInput"
          value={runInputText}
          title="JSON input for Run graph, runtime rules, and Preview"
          onChange={(event) => setRunInputText(event.target.value)}
        />
        <button type="button" disabled={Boolean(busy) || blocks.length === 0} onClick={() => void runGraphAction()}>
          {busy === "Running graph" ? <span className="spinner" /> : null} Run graph
        </button>
        <button type="button" className="magentaButton" disabled={Boolean(busy) || visibleTests.length === 0} onClick={() => void runTestsAction()}>
          {busy === "Running unit tests" ? <span className="spinner" /> : null} Run unit tests
        </button>
        <button type="button" disabled={Boolean(busy)} onClick={() => void checkRulesAction()}>
          {busy === "Checking rules" ? <span className="spinner" /> : null} Check rules
        </button>
        {busy ? <span className="busyNote"><span className="spinner" /> {busy}…</span> : null}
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
                      className={wire.from.id === failedBlockId || wire.to.id === failedBlockId ? "wire failedWire" : "wire"}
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
                      block.id === failedBlockId ? "failed" : "",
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
                      {blockResults[block.id] ? (
                        <>
                          <span>{safeJson(blockResults[block.id].input)}</span>
                          <span>
                            {blockResults[block.id].ok
                              ? `-> ${safeJson(blockResults[block.id].output)}`
                              : `✕ failed: ${blockResults[block.id].error}`}
                          </span>
                          <span>{blockResults[block.id].durationMs.toFixed(2)} ms</span>
                        </>
                      ) : (
                        <>
                          <span>lines {block.startLine}–{block.endLine}</span>
                          <span>{block.calls.length ? `calls ${block.calls.join(", ")}` : "calls nothing here"}</span>
                          <span>{block.members.length && block.kind === "class" ? block.members.join(", ") : block.exported ? "exported" : "local"}</span>
                        </>
                      )}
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
          <span className="editorTitle" title={showingTests ? testEditor.path : currentFile}>
            {showingTests
              ? testEditor.path
              : currentFile
                ? editorMode === "block" && selectedBlock
                  ? `${currentFile} · ${selectedBlock.name}`
                  : currentFile
                : "no file open"}
            {displayDirty ? " · unsaved" : ""}
          </span>
          <span className="lightbulb" title="Text editor. Whole file by default; selecting a box shows only its block. Ctrl+S saves. Nothing is rewritten while you type.">
            💡
          </span>
          <button
            type="button"
            className={showingTests ? "magentaButton" : ""}
            disabled={showingTests ? !displayDirty || Boolean(busy) : !currentFile || !isDirty || Boolean(busy)}
            onClick={() => void (showingTests ? saveTestEditor() : saveEditor())}
          >
            {busy === "Saving" || busy === "Saving tests" ? <span className="spinner" /> : null}
            {showingTests ? "Save tests (Ctrl+S)" : editorMode === "block" ? "Save block (Ctrl+S)" : "Save file (Ctrl+S)"}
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
              {displayText.split("\n").map((_, index) => (
                <span key={index}>{index + 1}</span>
              ))}
            </div>
            <textarea
              ref={editorRef}
              className="editor"
              value={displayText}
              disabled={!currentFile && !showingTests}
              spellCheck={false}
              placeholder={currentFile ? "" : "Open a file from the Project tree."}
              onChange={(event) =>
                showingTests
                  ? setTestEditor({ ...testEditor, text: event.target.value })
                  : setEditorText(event.target.value)
              }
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
                  const nextText = displayText.slice(0, start) + "\t" + displayText.slice(area.selectionEnd);
                  if (showingTests) setTestEditor({ ...testEditor, text: nextText });
                  else setEditorText(nextText);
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

// performanceRows summarises timing history per block, slowest last-run first.
function performanceRows(metadata: ProjectMeta) {
  const byKey = new Map<string, number[]>();
  for (const run of metadata.performance.runs) {
    for (const [key, ms] of Object.entries(run.timings)) {
      byKey.set(key, [...(byKey.get(key) ?? []), ms]);
    }
  }
  const rows = [...byKey.entries()].map(([key, values]) => {
    const average = values.reduce((sum, value) => sum + value, 0) / values.length;
    const baseline = metadata.performance.baseline[key];
    return {
      key,
      name: key.split("::").pop() ?? key,
      last: values[values.length - 1],
      average,
      count: values.length,
      delta: baseline === undefined ? null : average - baseline,
      slowest: false,
    };
  });
  rows.sort((a, b) => b.last - a.last);
  if (rows.length > 0) rows[0].slowest = true;
  return rows;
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
