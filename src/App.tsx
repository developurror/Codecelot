import { useEffect, useState } from "react";
import { demoBlocks, demoFiles, type DemoBlock } from "./demoProject";

// Standalone shell: layout direction only. Graph editing, test/rule runners,
// and real project state arrive with the shared contracts (see
// docs/architecture.md). Demo data is scaffold, clearly labelled as such.

type PanelTab = "Project" | "Unit tests" | "Rules" | "Performance";
const panelTabs: PanelTab[] = ["Project", "Unit tests", "Rules", "Performance"];

interface ServerState {
  reachable: boolean;
  projectName: string;
  fileCount: number;
}

export function App() {
  const [selectedBlock, setSelectedBlock] = useState<DemoBlock>(demoBlocks[0]);
  const [activeTab, setActiveTab] = useState<PanelTab>("Project");
  const [serverState, setServerState] = useState<ServerState>({
    reachable: false,
    projectName: "",
    fileCount: 0,
  });

  useEffect(() => {
    let cancelled = false;
    async function probeServer() {
      try {
        const healthResponse = await fetch("/api/health");
        if (!healthResponse.ok) return;
        const health = (await healthResponse.json()) as { project?: string };
        const filesResponse = await fetch("/api/files");
        const files = filesResponse.ok
          ? ((await filesResponse.json()) as { files?: string[] })
          : { files: [] };
        if (!cancelled) {
          setServerState({
            reachable: true,
            projectName: health.project ?? "",
            fileCount: files.files?.length ?? 0,
          });
        }
      } catch {
        // No standalone server (plain `npm run dev`): shell still renders.
      }
    }
    void probeServer();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="app">
      <header className="topBar">
        <span className="logo">Codecelot</span>
        <span className="badge">standalone scaffold</span>
        <span className="serverState">
          {serverState.reachable
            ? `server connected · project ${serverState.projectName} · ${serverState.fileCount} files`
            : "no standalone server — demo data only"}
        </span>
      </header>

      <main className="workspace">
        <section className="graphPane" aria-label="Graph">
          <div className="paneTitle">main.js · graph</div>
          <div className="graphCanvas">
            {demoBlocks.map((block) => (
              <button
                key={block.name}
                type="button"
                className={
                  block.name === selectedBlock.name ? "block selected" : "block"
                }
                onClick={() => setSelectedBlock(block)}
              >
                <span className="blockHeader">
                  {block.name}
                  <span className="blockKind">{block.kind}</span>
                </span>
                <span className="blockDescription">{block.description}</span>
                <span className="blockPorts">
                  in: {block.inputs.join(", ") || "—"}
                  <br />
                  out: {block.outputs.join(", ") || "—"}
                </span>
                <span className="blockStatus">{block.status}</span>
              </button>
            ))}
          </div>
          <div className="paneHint">
            Scaffold layout with demo data — not feature parity with the Space
            version yet.
          </div>
        </section>

        <aside className="sidePane" aria-label="Side panel">
          <nav className="panelTabs">
            {panelTabs.map((tab) => (
              <button
                key={tab}
                type="button"
                className={tab === activeTab ? "tab active" : "tab"}
                onClick={() => setActiveTab(tab)}
              >
                {tab}
              </button>
            ))}
          </nav>
          <PanelBody tab={activeTab} block={selectedBlock} />
        </aside>
      </main>

      <section className="editorPane" aria-label="Editor">
        <div className="paneTitle">{selectedBlock.name}.js · scaffold</div>
        <pre className="codeView">{selectedBlock.code}</pre>
      </section>
    </div>
  );
}

// One small body per tab; real panels replace these as contracts land.
function PanelBody({ tab, block }: { tab: PanelTab; block: DemoBlock }) {
  if (tab === "Project") {
    return (
      <ul className="fileList">
        {demoFiles.map((fileName) => (
          <li
            key={fileName}
            className={fileName.includes(".test.") ? "testFile" : ""}
          >
            {fileName}
            {fileName.includes(".test.") ? " · TEST" : ""}
          </li>
        ))}
      </ul>
    );
  }
  if (tab === "Unit tests") {
    return <p className="panelText">{block.name}: {block.testSummary}</p>;
  }
  if (tab === "Rules") {
    return <p className="panelText">{block.name}: {block.ruleSummary}</p>;
  }
  return (
    <p className="panelText">
      Performance audits land with the run engine; nothing measured yet.
    </p>
  );
}
