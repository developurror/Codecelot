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
interface Provider {
  id: string; name: string; kind: string; baseUrl: string; model: string;
  apiKeyRef?: string; hasKey: boolean; keySource: string; local?: boolean; note?: string;
}
interface ProviderForm extends Provider { apiKey: string; clearKey?: boolean; testNote?: string }
interface Proposal {
  title: string; file: string; blockName?: string; newCode: string; description?: string;
  state: "pending" | "applied" | "rejected";
}
interface ChatEntry { role: "user" | "assistant"; text: string; proposals?: Proposal[] }

const providerPresets: Omit<ProviderForm, "apiKey" | "hasKey" | "keySource">[] = [
  { id: "gemini", name: "Gemini free", kind: "direct-api", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite", note: "Free tier may train on prompts. Throwaway code only." },
  { id: "openrouter", name: "OpenRouter free", kind: "direct-api", baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free", note: "Free models: daily limit; roster changes." },
  { id: "groq", name: "Groq", kind: "direct-api", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b", note: "Check limits on your account page." },
  { id: "meta-muse", name: "Meta Muse", kind: "direct-api", baseUrl: "https://api.meta.ai/v1", model: "", note: "Edit the address and model to match your Meta account." },
  { id: "ollama", name: "Local Ollama", kind: "direct-api", baseUrl: "http://host.docker.internal:11434/v1", model: "qwen3-coder", local: true, note: "Runs on your computer. No key needed." },
  { id: "custom", name: "Custom", kind: "direct-api", baseUrl: "https://", model: "", note: "" },
];

interface Settings {
  panelSide: "left" | "right";
  rememberSession: boolean;
  autoFixEnabled: boolean;
  autoFixMaxAttempts: number;
  inspectorWidth: number;
  editorHeight: number;
  inspectorCollapsed: boolean;
  editorCollapsed: boolean;
  chatMode: "direct" | "harness";
}

interface Checkpoint { id: string; at: string; reason: string; kind: string }

const inspectorTabs = ["Project", "Unit tests", "Rules", "Performance", "Preview", "Chat with your agent", "Console", "About"] as const;
type InspectorTab = (typeof inspectorTabs)[number];

const tabHelp: Record<InspectorTab, string> = {
  Project: "Project tree. Click a file to open it, manage files and folders, edit the selected block's description and ports.",
  "Unit tests": "Unit tests for the open file or selected block. Write test(\"block\", \"what it should do\", { input, expected }) or test(\"name\", () => { assertEqual(a, b); assertTrue(x); assertThrows(fn); }) in a .test.js file.",
  Rules: "Rules each block must obey, plus project-wide rules when no block is selected. Results say how they were checked; none is a proof.",
  Performance: "Speed numbers from graph and test runs. Slowest block is marked; save a baseline to see changes.",
  Preview: "The running app when the project has one; otherwise run the selected block with JSON input.",
  "Chat with your agent": "Talk to your agent about the selected block. Direct API only proposes changes you accept or reject. Harness (OpenCode) edits inside its container after a checkpoint.",
  Console: "Output from runs, tests, rules, and Preview. Terminal (commands) runs one command in the agent container, no shell.",
  About: "What this version does, and where its settings and metadata live.",
};

const defaultSettings: Settings = {
  panelSide: "right",
  rememberSession: true,
  autoFixEnabled: false,
  autoFixMaxAttempts: 10,
  inspectorWidth: 320,
  editorHeight: 280,
  inspectorCollapsed: false,
  editorCollapsed: false,
  chatMode: "direct",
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
  const [providers, setProviders] = useState<Provider[]>([]);
  const [providerForms, setProviderForms] = useState<ProviderForm[]>([]);
  const [providerId, setProviderId] = useState("");
  const [chatEntries, setChatEntries] = useState<ChatEntry[]>([]);
  const [chatDraft, setChatDraft] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [draftInputs, setDraftInputs] = useState<Record<string, string>>({});
  const [autoFixNote, setAutoFixNote] = useState("");
  const [agentHealth, setAgentHealth] = useState("");
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [terminalCommand, setTerminalCommand] = useState("");
  const [terminalBusy, setTerminalBusy] = useState(false);
  const autoFixStopRef = useRef(false);
  const autoFixRunningRef = useRef(false);
  const chatBodyRef = useRef<HTMLDivElement>(null);
  const chatEntriesRef = useRef<ChatEntry[]>([]);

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
        const providerResult = await apiJson<{ providers: Provider[] }>("/api/providers").catch(() => ({ providers: [] as Provider[] }));
        setProviders(providerResult.providers);
        setProviderForms(providerResult.providers.map((provider) => ({ ...provider, apiKey: "" })));
        setProviderId(providerResult.providers[0]?.id ?? "");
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
      if (failed) maybeAutoFix(`Graph run failed in ${failed.blockName}: ${failed.error}`);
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
      if (passed < results.length) maybeAutoFix(`Unit tests failing: ${results.filter((result) => !result.ok).map((result) => `${result.test.description}: ${result.error}`).join("; ")}`);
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
      if (held < results.length) maybeAutoFix(`Rules broken: ${results.filter((result) => !result.ok).map((result) => `${result.rule.text}: ${result.detail}`).join("; ")}`);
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


  // --- Agent connection (direct API): model proposes, user accepts. ---

  const activeProvider = providers.find((provider) => provider.id === providerId) ?? providers[0] ?? null;

  // chatContext is the one-line summary plus the detail sent to the model.
  function chatContext(): { summary: string; detail: string } {
    const testSummary = testResults.length
      ? `tests ${testResults.filter((result) => result.ok).length}/${testResults.length}`
      : "tests not run";
    const ruleSummary = ruleResults.length
      ? `rules ${ruleResults.filter((result) => result.ok).length}/${ruleResults.length} held`
      : "rules not checked";
    const summary = `${project || "no project"} · ${currentFile || "no file"}${selectedBlock ? ` · ${selectedBlock.name}` : ""} · ${testSummary} · ${ruleSummary}`;
    const lines = [
      `Project: ${project}`,
      `Open file: ${currentFile}`,
      selectedBlock
        ? `Selected block ${selectedBlock.name} (${selectedBlock.kind}):\n${selectedBlock.code}`
        : "No block selected.",
      `Whole open file:\n${fileText.slice(0, 12000)}`,
      `Unit tests: ${visibleTests.map((test) => `${test.blockName}: ${test.description}`).join("; ") || "none"}`,
      `Project rules: ${metadata.projectRules.map((rule) => rule.text).join("; ") || "none"}`,
      selectedBlock
        ? `Block rules: ${(metadata.blockRules[metaKey(currentFile, selectedBlock.name)] ?? []).map((rule) => rule.text).join("; ") || "none"}`
        : "",
      previewError ? `Last Preview error: ${previewError.block}: ${previewError.message}` : "",
      `Last checks: ${testSummary}; ${ruleSummary}.`,
    ];
    return { summary, detail: lines.filter(Boolean).join("\n\n") };
  }

  // sendChat posts one turn; proposals land under the reply, unapplied.
  async function sendChat(text: string): Promise<Proposal[]> {
    const trimmed = text.trim();
    if (!trimmed || chatBusy) return [];
    if (settings.chatMode === "harness") {
      await sendHarnessChat(trimmed);
      return [];
    }
    if (!activeProvider) {
      setActiveTab("Chat with your agent");
      log("No agent provider yet. Add one in Project ▸ Settings ▸ Agent providers. Local Ollama needs no key.");
      return [];
    }
    const history: ChatEntry[] = [...chatEntriesRef.current, { role: "user", text: trimmed }];
    chatEntriesRef.current = history;
    setChatEntries(history);
    setChatBusy(true);
    try {
      const result = await apiJson<{ reply: string; proposals: Omit<Proposal, "state">[] }>("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerId: activeProvider.id,
          messages: history.map((entry) => ({ role: entry.role, content: entry.text })),
          context: chatContext().detail,
        }),
      });
      const proposals = result.proposals.map((proposal) => ({ ...proposal, state: "pending" as const }));
      chatEntriesRef.current = [...history, { role: "assistant", text: result.reply, proposals }];
      setChatEntries(chatEntriesRef.current);
      return proposals;
    } catch (error) {
      const message = error instanceof Error ? error.message : "agent request failed";
      chatEntriesRef.current = [...history, { role: "assistant", text: `Could not reach ${activeProvider.name}: ${message}` }];
      setChatEntries(chatEntriesRef.current);
      log(message);
      return [];
    } finally {
      setChatBusy(false);
    }
  }


  // --- Agent harness (OpenCode in its container, over ACP) ---

  async function refreshCheckpoints() {
    if (!project) return;
    try {
      const result = await apiJson<{ checkpoints: Checkpoint[] }>(
        `/api/agent/checkpoints?project=${encodeURIComponent(project)}`,
      );
      setCheckpoints([...result.checkpoints].reverse());
    } catch {
      setCheckpoints([]);
    }
  }

  async function checkAgentHealth() {
    setAgentHealth("Checking agent container…");
    try {
      const result = await apiJson<{ opencode: { available: boolean; version: string; note?: string }; permissionPolicy: string }>(
        "/api/agent/health",
      );
      setAgentHealth(
        result.opencode.available
          ? `Agent container up. OpenCode ${result.opencode.version}. Permission policy: ${result.permissionPolicy}.`
          : `Agent container up, but ${result.opencode.note ?? "opencode is missing"}.`,
      );
    } catch (error) {
      setAgentHealth(error instanceof Error ? error.message : "agent container not reachable");
    }
  }

  // sendHarnessChat streams ACP events into one assistant entry, then
  // refreshes files and rechecks tests/rules: the harness edits directly,
  // inside its container, after a checkpoint.
  async function sendHarnessChat(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed || chatBusy || !project) return;
    const history: ChatEntry[] = [...chatEntriesRef.current, { role: "user", text: trimmed }];
    chatEntriesRef.current = [...history, { role: "assistant", text: "" }];
    setChatEntries(chatEntriesRef.current);
    setChatBusy(true);
    const appendLine = (line: string) => {
      const entries = [...chatEntriesRef.current];
      const last = entries[entries.length - 1];
      entries[entries.length - 1] = { ...last, text: last.text ? `${last.text}\n${line}` : line };
      chatEntriesRef.current = entries;
      setChatEntries(entries);
    };
    try {
      const response = await fetch("/api/agent/prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project,
          prompt: `${trimmed}\n\nContext:\n${chatContext().detail}`,
        }),
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `agent request failed (${response.status})`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (!line) continue;
          const event = JSON.parse(line) as {
            type: string; text?: string; title?: string; status?: string;
            locations?: string[]; allowed?: boolean; message?: string;
            checkpoint?: Checkpoint; stopReason?: string;
          };
          if (event.type === "message" && event.text) {
            const entries = [...chatEntriesRef.current];
            const last = entries[entries.length - 1];
            entries[entries.length - 1] = { ...last, text: last.text + event.text };
            chatEntriesRef.current = entries;
            setChatEntries(entries);
          } else if (event.type === "checkpoint") {
            appendLine(`Checkpoint saved (${event.checkpoint?.kind ?? "copy"}). Restore it below if needed.`);
          } else if (event.type === "tool" || event.type === "file-changed") {
            appendLine(`${event.type === "file-changed" ? "Edited" : "Tool"}: ${event.title}${event.locations?.length ? ` (${event.locations.join(", ")})` : ""}${event.status ? ` · ${event.status}` : ""}`);
          } else if (event.type === "permission") {
            appendLine(`Permission ${event.allowed ? "allowed" : "denied"}: ${event.title}`);
          } else if (event.type === "error") {
            appendLine(`Agent error: ${event.message}`);
          } else if (event.type === "turn-done") {
            appendLine(`Turn done (${event.stopReason ?? "end_turn"}). Rechecking tests and rules…`);
          }
        }
      }
      await loadEntries(project);
      const loaded = await loadProjectFiles(project);
      if (currentFile && !isDirty) await openFile(project, currentFile).catch(() => {});
      const outcome = await recheckAfterApply(loaded);
      appendLine(outcome.summary);
      await refreshCheckpoints();
    } catch (error) {
      appendLine(error instanceof Error ? error.message : "agent harness failed");
    } finally {
      setChatBusy(false);
    }
  }

  async function restoreCheckpoint(checkpoint: Checkpoint) {
    if (!project) return;
    if (!window.confirm(`Restore checkpoint from ${checkpoint.at} (${checkpoint.reason})? Project files will be overwritten.`)) return;
    try {
      await apiJson("/api/agent/checkpoints/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, id: checkpoint.id }),
      });
      await loadEntries(project);
      await loadProjectFiles(project);
      if (currentFile) await openFile(project, currentFile).catch(() => {});
      log(`Checkpoint restored: ${checkpoint.at}`);
      await refreshCheckpoints();
    } catch (error) {
      log(error instanceof Error ? error.message : "could not restore checkpoint");
    }
  }

  // Terminal (commands): one argv command in the agent container, no shell,
  // so no pipes or redirects. A real PTY/xterm comes later.
  async function runTerminalCommand() {
    const words = terminalCommand.match(/"([^"]*)"|'([^']*)'|\S+/g)?.map((word) =>
      word.replace(/^["']|["']$/g, ""),
    ) ?? [];
    if (words.length === 0 || !project || terminalBusy) return;
    setTerminalBusy(true);
    consoleSink(`$ ${terminalCommand}`);
    try {
      const result = await apiJson<{ code: number; stdout: string; stderr: string }>("/api/agent/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, command: words }),
      });
      if (result.stdout) result.stdout.trimEnd().split("\n").forEach(consoleSink);
      if (result.stderr) result.stderr.trimEnd().split("\n").forEach((line) => consoleSink(`stderr: ${line}`));
      consoleSink(`exit code ${result.code}`);
      await loadEntries(project);
      await loadProjectFiles(project);
      await refreshCheckpoints();
    } catch (error) {
      consoleSink(error instanceof Error ? error.message : "command failed");
    } finally {
      setTerminalBusy(false);
    }
  }

  function draftRequest(kind: "node" | "test" | "rule") {
    const text = (draftInputs[kind] ?? "").trim();
    if (!text) return;
    setDraftInputs({ ...draftInputs, [kind]: "" });
    setActiveTab("Chat with your agent");
    const ask =
      kind === "node"
        ? `Draft a new code block for ${currentFile || "the open file"}: ${text}. Propose it as new code appended to that file.`
        : kind === "test"
          ? `Draft a new unit test${selectedBlock ? ` for ${selectedBlock.name}` : ""} in ${matchingTestFile}: ${text}`
          : `Draft a new ${selectedBlock ? `rule for ${selectedBlock.name}` : "project-wide rule"}: ${text}. Use file ".codecelot/rules" and put the rule in plain language as newCode.`;
    void sendChat(ask);
  }

  // recheckAfterApply reruns all tests and rules on fresh file contents.
  async function recheckAfterApply(loaded: ProjectFile[]): Promise<{ ok: boolean; summary: string }> {
    const tests = collectTests(loaded, consoleSink);
    const testOutcome = await runTests(loaded, tests, consoleSink);
    setTestResults(testOutcome);
    const blocksByFile = loaded
      .filter((file) => !file.path.includes(".test."))
      .map((file) => ({ file: file.path, blocks: parseBlocks(file.text) }));
    const input = (() => { try { return JSON.parse(runInputText) as unknown; } catch { return {}; } })();
    const ruleOutcome = await checkRules(loaded, blocksByFile, metadata.blockRules, metadata.projectRules, input, consoleSink);
    setRuleResults(ruleOutcome);
    const testsPassed = testOutcome.filter((result) => result.ok).length;
    const rulesHeld = ruleOutcome.filter((result) => result.ok).length;
    const failures = [
      ...testOutcome.filter((result) => !result.ok).map((result) => `test ${result.test.description}: ${result.error}`),
      ...ruleOutcome.filter((result) => !result.ok).map((result) => `rule ${result.rule.text}: ${result.detail}`),
    ];
    const summary = `Unit tests ${testsPassed}/${testOutcome.length} passed. Rules ${rulesHeld}/${ruleOutcome.length} held.${failures.length ? ` Failing: ${failures.join("; ")}` : ""}`;
    log(summary);
    return { ok: failures.length === 0, summary };
  }

  // applyProposal writes one accepted proposal, then rechecks tests/rules.
  async function applyProposal(proposal: Proposal): Promise<{ ok: boolean; summary: string }> {
    if (!project) return { ok: false, summary: "No project open." };
    if (proposal.file === ".codecelot/rules") {
      const rule: Rule = { text: proposal.newCode.trim(), kind: "static-forbids", pattern: "" };
      if (proposal.blockName) {
        const key = metaKey(currentFile, proposal.blockName);
        await saveMetadata({ ...metadata, blockRules: { ...metadata.blockRules, [key]: [...(metadata.blockRules[key] ?? []), rule] } });
      } else {
        await saveMetadata({ ...metadata, projectRules: [...metadata.projectRules, rule] });
      }
      log("Rule added. Set how it is checked in the Rules panel, then Check rules.");
      return { ok: true, summary: "Rule added; choose its check in the Rules panel." };
    }
    const existing = projectFiles.find((file) => file.path === proposal.file);
    let baseText = existing?.text ?? "";
    if (!existing) {
      const response = await fetch(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(proposal.file)}`);
      if (response.ok) baseText = await response.text();
    }
    let nextText: string;
    const target = proposal.blockName
      ? parseBlocks(baseText).find((block) => block.name === proposal.blockName)
      : undefined;
    if (target) {
      nextText = baseText.slice(0, target.startOffset) + proposal.newCode.trimEnd() + baseText.slice(target.endOffset);
    } else {
      nextText = baseText + (baseText && !baseText.endsWith("\n") ? "\n" : "") + proposal.newCode.trimEnd() + "\n";
    }
    await apiJson(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(proposal.file)}`, {
      method: "PUT",
      body: nextText,
    });
    const loaded = await loadProjectFiles(project);
    if (proposal.file === currentFile) {
      setFileText(nextText);
      if (!isDirty) {
        setEditorText(editorMode === "block" && selectedBlock
          ? (parseBlocks(nextText).find((block) => block.name === selectedBlock.name)?.code ?? nextText)
          : nextText);
        setSavedEditorText(editorMode === "block" && selectedBlock
          ? (parseBlocks(nextText).find((block) => block.name === selectedBlock.name)?.code ?? nextText)
          : nextText);
      }
    }
    log(`Applied proposal: ${proposal.title}`);
    return recheckAfterApply(loaded);
  }

  async function resolveProposal(entryIndex: number, proposalIndex: number, accept: boolean) {
    const entry = chatEntries[entryIndex];
    const proposal = entry?.proposals?.[proposalIndex];
    if (!proposal || proposal.state !== "pending") return;
    const mark = (state: Proposal["state"]) => {
      chatEntriesRef.current = chatEntriesRef.current.map((item, at) =>
        at === entryIndex
          ? { ...item, proposals: item.proposals?.map((entry2, at2) => (at2 === proposalIndex ? { ...entry2, state } : entry2)) }
          : item,
      );
      setChatEntries((previous) =>
        previous.map((item, at) =>
          at === entryIndex
            ? { ...item, proposals: item.proposals?.map((entry2, at2) => (at2 === proposalIndex ? { ...entry2, state } : entry2)) }
            : item,
        ),
      );
    };
    if (!accept) {
      mark("rejected");
      log(`Rejected proposal: ${proposal.title}`);
      return;
    }
    setBusy("Applying proposal");
    try {
      const outcome = await applyProposal(proposal);
      mark("applied");
      chatEntriesRef.current = [...chatEntriesRef.current, { role: "assistant", text: `Applied "${proposal.title}". ${outcome.summary}` }];
      setChatEntries(chatEntriesRef.current);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not apply proposal");
    } finally {
      setBusy("");
    }
  }

  // Auto-fix: opt-in, off by default. Attempts count per error; a different
  // error after a successful fix starts a fresh count.
  async function autoFixLoop(firstError: string) {
    if (!settings.autoFixEnabled || autoFixRunningRef.current || !activeProvider) return;
    autoFixRunningRef.current = true;
    autoFixStopRef.current = false;
    let errorText = firstError;
    let lastSignature = "";
    let attemptsForError = 0;
    try {
      while (!autoFixStopRef.current) {
        const signature = errorText.slice(0, 200);
        attemptsForError = signature === lastSignature ? attemptsForError + 1 : 1;
        lastSignature = signature;
        if (attemptsForError > settings.autoFixMaxAttempts) {
          setAutoFixNote(`Auto-fix stopped: same error after ${settings.autoFixMaxAttempts} attempts per error.`);
          break;
        }
        setAutoFixNote(`Auto-fix attempt ${attemptsForError} for this error…`);
        const proposals = await sendChat(
          `This error happened: ${errorText}. Explain it briefly and propose a fix.`,
        );
        if (autoFixStopRef.current) break;
        if (proposals.length === 0) {
          setAutoFixNote("Auto-fix stopped: the agent proposed no change.");
          break;
        }
        let outcome = { ok: false, summary: "" };
        for (const proposal of proposals) {
          outcome = await applyProposal(proposal);
        }
        chatEntriesRef.current = [
          ...chatEntriesRef.current.map((entry) => ({
            ...entry,
            proposals: entry.proposals?.map((proposal) =>
              proposal.state === "pending" ? { ...proposal, state: "applied" as const } : proposal,
            ),
          })),
          { role: "assistant", text: `Auto-fix applied ${proposals.length} proposal(s). ${outcome.summary}` },
        ];
        setChatEntries(chatEntriesRef.current);
        if (outcome.ok) {
          setAutoFixNote("Auto-fix: all errors cleared.");
          setPreviewError(null);
          setFailedBlockId("");
          break;
        }
        errorText = outcome.summary;
      }
      if (autoFixStopRef.current) setAutoFixNote("Auto-fix stopped by you.");
    } finally {
      autoFixRunningRef.current = false;
    }
  }

  function maybeAutoFix(errorText: string) {
    if (settings.autoFixEnabled && errorText) void autoFixLoop(errorText);
  }


  // Provider settings: keys are write-only from here; the server stores them
  // outside the workspace and only reports whether one is set.
  async function saveProviders() {
    try {
      const result = await apiJson<{ providers: Provider[] }>("/api/providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providers: providerForms.map((form) => ({
            id: form.id, name: form.name, kind: "direct-api", baseUrl: form.baseUrl,
            model: form.model, apiKeyRef: form.apiKeyRef ?? "", apiKey: form.apiKey,
            clearKey: Boolean(form.clearKey), local: Boolean(form.local), note: form.note ?? "",
          })),
        }),
      });
      setProviders(result.providers);
      setProviderForms(result.providers.map((provider) => ({ ...provider, apiKey: "" })));
      if (!result.providers.some((provider) => provider.id === providerId)) {
        setProviderId(result.providers[0]?.id ?? "");
      }
      setSettingsSaved(true);
      log("Agent providers saved. Keys stay outside the workspace.");
    } catch (error) {
      log(error instanceof Error ? error.message : "could not save providers");
    }
  }

  async function testProvider(form: ProviderForm) {
    const note = (message: string) =>
      setProviderForms((previous) => previous.map((entry) => (entry.id === form.id ? { ...entry, testNote: message } : entry)));
    note("Testing…");
    try {
      const result = await apiJson<{ ok: boolean; message: string }>("/api/providers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: {
            id: form.id, name: form.name, kind: "direct-api", baseUrl: form.baseUrl,
            model: form.model, apiKeyRef: form.apiKeyRef ?? "", apiKey: form.apiKey,
            clearKey: Boolean(form.clearKey), local: Boolean(form.local), note: form.note ?? "",
          },
        }),
      });
      note(result.message);
    } catch (error) {
      note(error instanceof Error ? error.message : "test failed");
    }
  }

  function addProviderPreset(preset: (typeof providerPresets)[number]) {
    let id = preset.id;
    let suffix = 2;
    while (providerForms.some((form) => form.id === id)) {
      id = `${preset.id}-${suffix}`;
      suffix += 1;
    }
    setProviderForms([...providerForms, { ...preset, id, apiKey: "", hasKey: false, keySource: "none" }]);
  }

  function updateProviderForm(id: string, patch: Partial<ProviderForm>) {
    setProviderForms((previous) => previous.map((form) => (form.id === id ? { ...form, ...patch } : form)));
  }

  useEffect(() => {
    const body = chatBodyRef.current;
    if (body && activeTab === "Chat with your agent") body.scrollTop = body.scrollHeight;
  }, [chatEntries, chatBusy, activeTab]);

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

  const draftBox = (kind: "node" | "test" | "rule", label: string, placeholder: string) => (
    <div className="draftBox">
      <div className="panelHeading"><span>{label}</span><span className="lightbulb" title="Ask your agent to draft this. It arrives as a proposal in Chat; nothing is applied until you accept.">💡</span></div>
      <textarea
        value={draftInputs[kind] ?? ""}
        placeholder={placeholder}
        onChange={(event) => setDraftInputs({ ...draftInputs, [kind]: event.target.value })}
      />
      <button type="button" disabled={chatBusy || !(draftInputs[kind] ?? "").trim()} onClick={() => draftRequest(kind)}>
        {chatBusy ? <span className="spinner" /> : null} Draft with agent
      </button>
    </div>
  );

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
                {draftBox("node", "Draft current new node", "Describe here what you want this code block to do")}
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
                {draftBox("test", "Draft a new unit test", "Describe what the test should check")}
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
                {draftBox("rule", selectedBlock ? "Draft a new rule" : "Draft a new project-wide rule", "Describe what must never happen")}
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
                    <div className="panelActions">
                      <button type="button" disabled={chatBusy} onClick={() => { setActiveTab("Chat with your agent"); void sendChat(`Explain this bug to me: ${previewError.block} failed: ${previewError.message}`); }}>
                        Ask your agent for help
                      </button>
                      {settings.autoFixEnabled ? (
                        <button type="button" disabled={chatBusy} onClick={() => void autoFixLoop(`Preview failed in ${previewError.block}: ${previewError.message}`)}>
                          Auto-fix this error
                        </button>
                      ) : null}
                    </div>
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
                        ) : activeTab === "Chat with your agent" ? (
              <div className="chatPanel">
                <div className="panelHeading">
                  <span>Chat with your agent</span>
                  <span className="lightbulb" title={tabHelp["Chat with your agent"]}>💡</span>
                </div>
                <label className="providerPicker">
                  Agent kind
                  <select
                    value={settings.chatMode}
                    onChange={(event) => {
                      const mode = event.target.value as Settings["chatMode"];
                      setSettings((previous) => ({ ...previous, chatMode: mode }));
                      if (mode === "harness") { void checkAgentHealth(); void refreshCheckpoints(); }
                    }}
                  >
                    <option value="direct">Direct API (proposals)</option>
                    <option value="harness">Harness (OpenCode)</option>
                  </select>
                </label>
                {settings.chatMode === "harness" ? (
                  <p className="panelText">
                    {agentHealth || "Harness runs in the agent container. Start it with: docker compose --profile agent up"}
                    {" "}
                    <button type="button" onClick={() => { void checkAgentHealth(); void refreshCheckpoints(); }}>Check agent</button>
                  </p>
                ) : null}
                {providers.length === 0 && settings.chatMode === "direct" ? (
                  <div className="chatEmpty">
                    <p className="panelText">No agent provider yet. Add one in Settings. Local Ollama needs no key; free cloud tiers work too. Or switch Agent kind to Harness (OpenCode).</p>
                    <button type="button" onClick={() => { setSettingsSaved(false); setSettingsModalOpen(true); }}>Open Settings</button>
                  </div>
                ) : (
                  <>
                    {settings.chatMode === "direct" ? (
                    <label className="providerPicker">
                      Provider
                      <select value={activeProvider?.id ?? ""} onChange={(event) => setProviderId(event.target.value)}>
                        {providers.map((provider) => (
                          <option key={provider.id} value={provider.id}>
                            {provider.name} · {provider.model}{provider.hasKey ? "" : provider.local ? " · no key needed" : " · no key set"}
                          </option>
                        ))}
                      </select>
                    </label>
                    ) : null}
                    <p className="chatContext" title="Context sent with each message">{chatContext().summary}</p>
                    {autoFixNote ? (
                      <div className="autoFixBanner">
                        <span>{chatBusy ? <span className="spinner" /> : null}{autoFixNote}</span>
                        <button type="button" onClick={() => { autoFixStopRef.current = true; setAutoFixNote("Auto-fix stopping…"); }}>Stop</button>
                        <button type="button" onClick={() => setAutoFixNote("")}>Dismiss</button>
                      </div>
                    ) : null}
                    <div className="chatBody" ref={chatBodyRef}>
                      {chatEntries.length === 0 ? <p className="panelText">Ask about the selected block, or ask for a change. Changes arrive as proposals.</p> : null}
                      {chatEntries.map((entry, entryIndex) => (
                        <div key={entryIndex} className={`chatEntry ${entry.role}`}>
                          <span className="chatRole">{entry.role === "user" ? "You" : settings.chatMode === "harness" ? "OpenCode" : activeProvider?.name ?? "Agent"}</span>
                          <p>{entry.text}</p>
                          {entry.proposals?.map((proposal, proposalIndex) => (
                            <div key={proposalIndex} className="proposalCard">
                              <strong>{proposal.state === "pending" ? "Proposal ready — not applied yet" : `Proposal ${proposal.state}`}: {proposal.title}</strong>
                              <span className="proposalMeta">{proposal.file}{proposal.blockName ? ` · ${proposal.blockName}` : ""}</span>
                              {proposal.description ? <p>{proposal.description}</p> : null}
                              <details>
                                <summary>Code</summary>
                                <pre className="stackTrace">{proposal.newCode}</pre>
                              </details>
                              {proposal.state === "pending" ? (
                                <div className="panelActions">
                                  <button type="button" disabled={Boolean(busy)} onClick={() => void resolveProposal(entryIndex, proposalIndex, true)}>
                                    {busy === "Applying proposal" ? <span className="spinner" /> : null} Accept and apply
                                  </button>
                                  <button type="button" disabled={Boolean(busy)} onClick={() => void resolveProposal(entryIndex, proposalIndex, false)}>Reject</button>
                                </div>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ))}
                      {chatBusy ? <p className="panelText"><span className="spinner" /> Your agent is working…</p> : null}
                    </div>
                    <div className="chatInputRow">
                      <textarea
                        value={chatDraft}
                        placeholder="Message your agent. Enter sends, Shift+Enter adds a line."
                        onChange={(event) => setChatDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            const text = chatDraft;
                            setChatDraft("");
                            void sendChat(text);
                          }
                        }}
                      />
                      <button
                        type="button"
                        disabled={chatBusy || !chatDraft.trim()}
                        onClick={() => { const text = chatDraft; setChatDraft(""); void sendChat(text); }}
                      >
                        {chatBusy ? <span className="spinner" /> : null} Send
                      </button>
                    </div>
                    <div className="checkpointList">
                      <div className="panelHeading">
                        <span>Checkpoints</span>
                        <span className="lightbulb" title="Saved before each harness turn and terminal command. Restore overwrites project files.">💡</span>
                        <button type="button" className="iconButton" onClick={() => void refreshCheckpoints()}>Refresh</button>
                      </div>
                      {checkpoints.length === 0 ? <p className="panelText">No checkpoints yet. They appear before harness turns and terminal commands.</p> : null}
                      {checkpoints.slice(0, 10).map((checkpoint) => (
                        <p key={checkpoint.id} className="checkpointRow">
                          <span>{new Date(checkpoint.at).toLocaleString()} · {checkpoint.kind} · {checkpoint.reason}</span>
                          <button type="button" onClick={() => void restoreCheckpoint(checkpoint)}>Restore</button>
                        </p>
                      ))}
                    </div>
                  </>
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
                <div className="terminalBox">
                  <span>Terminal (commands) <span className="lightbulb" title="Runs one command in the agent container, in the project folder. No shell: no pipes or redirects. A checkpoint is saved first. Start the agent with: docker compose --profile agent up">💡</span></span>
                  <div className="chatInputRow">
                    <input
                      value={terminalCommand}
                      placeholder="npm test"
                      onChange={(event) => setTerminalCommand(event.target.value)}
                      onKeyDown={(event) => { if (event.key === "Enter") void runTerminalCommand(); }}
                    />
                    <button type="button" disabled={terminalBusy || !terminalCommand.trim() || !project} onClick={() => void runTerminalCommand()}>
                      {terminalBusy ? <span className="spinner" /> : null} Run
                    </button>
                  </div>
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
                <p className="panelText">Graph, editor, Project tree, unit tests, rules, performance, Preview, and Console work. Agent chat uses direct model APIs (proposals) or the OpenCode harness in its own container (checkpoint first, then direct edits). Keys and harness logins live outside the workspace. Rules are labelled by check strength; none is a proof.</p>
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
          <div className="modal modalWide" role="dialog" aria-label="Settings" onClick={(event) => event.stopPropagation()}>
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
            
            <p className="panelText">Harness mode (OpenCode) needs the agent container: docker compose --profile agent up. First login once: docker compose exec agent opencode auth login. Logins stay in the agent-home volume.</p>
            <h3>Agent providers <span className="lightbulb" title="Ways to reach a model. Keys are stored outside the workspace and never shown again. Local Ollama needs no key.">💡</span></h3>
            <div className="presetRow">
              {providerPresets.map((preset) => (
                <button key={preset.id} type="button" onClick={() => addProviderPreset(preset)}>+ {preset.name}</button>
              ))}
            </div>
            {providerForms.length === 0 ? <p className="panelText">No providers yet. Add one above.</p> : null}
            {providerForms.map((form) => (
              <fieldset key={form.id} className="providerForm">
                <legend>{form.name || "Provider"} · key: {form.hasKey ? `set (${form.keySource})` : form.local ? "none needed" : "not set"}</legend>
                <label>Name<input value={form.name} onChange={(event) => updateProviderForm(form.id, { name: event.target.value })} /></label>
                <label>Address<input value={form.baseUrl} onChange={(event) => updateProviderForm(form.id, { baseUrl: event.target.value })} /></label>
                <label>Model<input value={form.model} placeholder="model name" onChange={(event) => updateProviderForm(form.id, { model: event.target.value })} /></label>
                <label>
                  API key
                  <input
                    type="password"
                    autoComplete="off"
                    value={form.apiKey}
                    placeholder={form.hasKey ? "set — leave empty to keep" : "paste once, stored outside workspace"}
                    onChange={(event) => updateProviderForm(form.id, { apiKey: event.target.value, clearKey: false })}
                  />
                </label>
                <label>Or key from environment variable<input value={form.apiKeyRef ?? ""} placeholder="GEMINI_API_KEY" onChange={(event) => updateProviderForm(form.id, { apiKeyRef: event.target.value })} /></label>
                <label>Note<input value={form.note ?? ""} placeholder="free tier — may train on prompts" onChange={(event) => updateProviderForm(form.id, { note: event.target.value })} /></label>
                <label className="checkRow">
                  <input type="checkbox" checked={Boolean(form.local)} onChange={(event) => updateProviderForm(form.id, { local: event.target.checked })} />
                  Local provider (this computer / home network)
                </label>
                {form.hasKey ? (
                  <label className="checkRow">
                    <input type="checkbox" checked={Boolean(form.clearKey)} onChange={(event) => updateProviderForm(form.id, { clearKey: event.target.checked, apiKey: "" })} />
                    Remove stored key on save
                  </label>
                ) : null}
                {form.testNote ? <p className="panelText">{form.testNote}</p> : null}
                <div className="panelActions">
                  <button type="button" onClick={() => void testProvider(form)}>Test connection</button>
                  <button type="button" onClick={() => setProviderForms(providerForms.filter((entry) => entry.id !== form.id))}>Delete</button>
                </div>
              </fieldset>
            ))}
            <div className="panelActions">
              <button type="button" onClick={() => void saveProviders()}>Save providers</button>
            </div>
            <h3>Auto-fix</h3>
            <label className="checkRow">
              <input
                type="checkbox"
                checked={settings.autoFixEnabled}
                onChange={(event) => setSettings((previous) => ({ ...previous, autoFixEnabled: event.target.checked }))}
              />
              Automatically report and fix errors
            </label>
            <label>
              Maximum fix attempts per error
              <input
                type="number"
                min={1}
                max={20}
                value={settings.autoFixMaxAttempts}
                onChange={(event) =>
                  setSettings((previous) => ({
                    ...previous,
                    autoFixMaxAttempts: Math.min(20, Math.max(1, Number(event.target.value) || 10)),
                  }))
                }
              />
            </label>
            <p className="panelText">Off by default. The count resets when a fix clears its error.</p>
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
