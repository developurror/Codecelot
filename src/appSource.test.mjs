import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Regression: the layout useState initializer runs immediately, so it
// must not reference consts declared below it (TDZ ReferenceError in
// the browser, which TypeScript does not flag inside a closure).
test("layout initializer does not use later-declared collapsed consts", () => {
  const source = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const initializerStart = source.indexOf("useState<LayoutState>");
  assert.notEqual(initializerStart, -1);
  for (const name of ["toolsCollapsed", "editorCollapsed"]) {
    const declaration = source.indexOf(`const ${name} =`);
    assert.notEqual(declaration, -1);
    const useMatch = new RegExp(`(?<![\\w.])${name}\\b`).exec(source.slice(initializerStart));
    const useInInitializer = useMatch ? initializerStart + useMatch.index : -1;
    assert.ok(
      useInInitializer === -1 || useInInitializer > declaration,
      `${name} is used in the layout initializer before its declaration`,
    );
  }
  // Migration reads the old settings fields instead.
  assert.match(source, /initial\.collapsed\.tools = settings\.inspectorCollapsed;/);
  assert.match(source, /initial\.collapsed\.editor = settings\.editorCollapsed;/);
});

// Regression: a popped-out view (?view=graph) rendered inside the slot
// grid with no inline tracks, so implicit auto tracks sized it to its
// content in the top-left cell instead of filling its window.
test("popped-out view fills its window, not a slot cell", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /singleView \? "app singleViewApp" : "app"/);
  assert.match(app, /"workspace slotWorkspace singleViewWorkspace"/);
  assert.match(styles, /\.singleViewApp \{ width: 100vw; height: 100dvh; \}/);
  assert.match(styles, /\.singleViewWorkspace \{[^}]*grid-template-columns: minmax\(0, 1fr\);[^}]*grid-template-rows: minmax\(0, 1fr\);/s);
  assert.match(styles, /\.singleViewWorkspace > \.graphPane,\s*\.singleViewWorkspace > \.editorPane,\s*\.singleViewWorkspace > \.inspector \{[^}]*grid-area: centre;[^}]*width: 100%;[^}]*height: 100%;[^}]*max-width: none;[^}]*max-height: none;/s);
  // Collapsed slot state must not shrink a popped-out tools/editor view.
  assert.match(app, /const toolsCollapsed = !singleView && layout\.collapsed\.tools;/);
  assert.match(app, /const editorCollapsed = !singleView && layout\.slots\.editor !== "centre" && layout\.collapsed\.editor;/);
});

// Regression: collapsing the graph on the right hid the canvas that
// contained its only restore chevron, leaving clipped graph-bar icons
// and no way back. Every side view now restores from a rail outside
// its content; expanded collapse buttons sit first in their bars.
test("every collapsed side view keeps a reachable restore rail", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /const collapseButton = \(view: ViewId\) => \{/);
  assert.match(app, /const collapsedViewRail = \(view: ViewId\) => \{/);
  assert.match(app, /\{graphCollapsed \? collapsedViewRail\("graph"\) : null\}/);
  assert.match(app, /\{editorCollapsed \? collapsedViewRail\("editor"\) : null\}/);
  assert.match(app, /<div className="graphBar">\s*\{collapseButton\("graph"\)\}/);
  assert.match(app, /<div className="editorBar">\s*\{collapseButton\("editor"\)\}/);
  assert.match(app, /\{collapseButton\("tools"\)\}/);
  assert.doesNotMatch(app, /layout\.collapsed\.graph \? "Show the Graph view"/);
  assert.match(styles, /\.graphPane\.collapsed \.graphBar,\s*\.graphPane\.collapsed \.graphScopeBar,\s*\.graphPane\.collapsed \.graphCanvas,\s*\.editorPane\.collapsed \.editorBar \{ display: none; \}/);
  assert.match(styles, /\.collapsedViewRail\.slot-left, \.collapsedViewRail\.slot-right \{[^}]*flex-direction: column; width: 44px;/s);
  assert.match(styles, /\.collapsedViewRail\.slot-top, \.collapsedViewRail\.slot-bottom \{[^}]*flex-direction: row; width: 100%; height: 44px;/s);
  assert.match(styles, /\.inspector\.slot-left \.inspectorTabs \.collapseToggleButton,[\s\S]*?position: sticky; bottom: 0;/);
  assert.match(styles, /\.inspector\.slot-top \.inspectorTabs \.collapseToggleButton,[\s\S]*?position: sticky; right: 0;/);
});

// Regression: live matching was fed allBlocksByFile, built from
// projectFiles — runnable JS only (.js/.mjs/.cjs). A Vue/TS project
// (Palette) therefore had zero blocks considered and /api/feed matched
// nothing, while synthetic matcher tests passed. The matcher must get
// every source file plus the open file overlay.
test("live matching considers vue/ts sources, not just runnable js", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /isLiveSourcePath\(entry\.path\) \|\| isRuleSourcePath\(entry\.path\)/);
  assert.match(app, /setLiveSourceFiles\(liveSources\);/);
  assert.match(app, /setSourceFiles\(ruleSources\);/);
  // Runner set stays runnable JS only.
  assert.match(app, /const loaded = allSources\.filter\(\(file\) => \/\\\.\(js\|mjs\|cjs\)\$\/\.test\(file\.path\)\);/);
  assert.match(app, /buildLiveFiles\(\s*liveSourceFiles\.length \? liveSourceFiles : projectFiles,/s);
  assert.match(app, /liveFilesRef\.current = liveFiles;/);
  assert.match(app, /diagnoseRealInputForBlocks\(focus, filePath, capturedEvents, liveFiles\)/);
  // Diagnostics say how much was considered, so zero is checkable.
  assert.match(app, /liveBlocksConsidered\} block/);
  assert.match(app, /considered/);
});

// Regression: a failed live request (server stopped, /api/feed rejected
// with browser status 0) pulsed green like a success. LiveHit carries
// ok, and block/wire/chip/status line all render the error variant.
test("failed live hits render red in block, wire, chip, and status line", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /useState<Record<string, LiveHit>>/);
  assert.match(app, /const hits = buildLiveHits\(matched, at\);/);
  assert.match(app, /const chip = pickLiveChip\(matched\)/);
  assert.match(app, /liveHit && !liveHit\.ok \? "liveHitError" : ""/);
  assert.match(app, /fromHit && !fromHit\.ok \|\| toHit && !toHit\.ok \? "liveWireError"/);
  assert.match(app, /isLiveEventError\(lastLive\.event\) \? "liveChip liveChipError" : "liveChip"/);
  assert.match(app, /liveHit\.ok \? "● live:" : "✕ live error:"/);
  assert.match(styles, /\.block\.liveHitError \{[^}]*border-color: var\(--errorRed\);[^}]*animation-name: liveErrorPulse;/s);
  assert.match(styles, /@keyframes liveErrorPulse/);
  assert.match(styles, /\.wire\.liveWireError \{ stroke: var\(--errorRed\);/);
  assert.match(styles, /\.liveChipError \{ color: var\(--errorRed\); border-color: var\(--errorRed\); \}/);
  assert.match(styles, /\.liveStatusLineError \{ color: var\(--errorRed\); \}/);
});

// Debugger cleanup: Preview internal id stays for saved sessions, but
// the visible tab is Debugger (bug + play), one graph chain panel
// replaces the duplicate selected-block panel, hints are tooltips, and
// capture status is compact with detail behind <details>.
test("debugger tab has one graph chain panel and compact capture status", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /Preview: "Debugger"/);
  assert.match(app, /Preview: "fa-bug"/);
  assert.match(app, /className="debuggerTabIcon"/);
  assert.match(app, /fa-solid fa-play debuggerTabPlay/);
  assert.match(app, /Run and Debug: visual debugger\. Run a graph chain/);
  assert.match(app, /<span>Graph chain<\/span>/);
  assert.match(app, /selectedBlock\s*\n\s*\? \[selectedBlock\]/);
  assert.doesNotMatch(app, /Block chain|Run selected block|renderRunPanel|previewRunSelected/);
  assert.doesNotMatch(app, /Click a block, hold Shift, then shift-click highlighted connected blocks to build a chain\./);
  assert.doesNotMatch(app, /Select a block in the graph to run an example\./);
  assert.doesNotMatch(app, /Events are arriving without bodies:/);
  assert.match(app, /mode === "debugger" \? "Network \+ runtime errors" : "Network"/);
  assert.match(app, /<details className="captureDetails">/);
  assert.match(styles, /\.debuggerTabPlay \{[^}]*position: absolute;/s);
});

// Top bar dedupe: Run graph / Step / Reset live in the Debugger Graph
// chain panel; unit tests and rules keep their own tab buttons. The
// top bar keeps only Project, Settings, and status.
test("run controls live in their tabs, not the top bar", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const header = app.slice(app.indexOf('<header className="topBar">'), app.indexOf("</header>"));
  assert.doesNotMatch(header, /Run graph|Run unit tests|Check rules|Reset steps|stepGraphAction|runGraphAction/);
  assert.match(header, /Project/);
  assert.match(header, /Settings/);
  // Settings lives in the top bar only, not duplicated in the Project modal.
  const projectModal = app.slice(app.indexOf("{projectModalOpen ? ("), app.indexOf("{settingsModalOpen ? ("));
  assert.doesNotMatch(projectModal, /Settings/);
  // Debugger Graph chain panel carries run/step/reset, even empty.
  const chainPanel = app.slice(app.indexOf("function renderChainPanel()"), app.indexOf("// --- Agent connection"));
  assert.match(chainPanel, /graphRunControls/);
  assert.match(chainPanel, /onClick=\{\(\) => void runGraphAction\(\)\}/);
  assert.match(chainPanel, /onClick=\{\(\) => void stepGraphAction\(\)\}/);
  assert.match(chainPanel, /onClick=\{resetStepRun\}/);
  assert.match(chainPanel, /fa-rotate-left" aria-hidden="true" \/> Reset/);
  // Tab buttons remain the one copy for tests and rules.
  assert.match(app, /onClick=\{\(\) => void runTestsScope\("all"\)\}/);
  assert.match(app, /onClick=\{\(\) => void checkRulesAction\(\)\}/);
  assert.doesNotMatch(app, /Run unit tests/);
});

// Network inspector: filterable request list, detail with headers /
// bodies / malformed flag, failed rows red, click jumps to the faulty
// editor line with the sandwiched annotation.
test("network inspector lists, filters, inspects, and jumps to faulty line", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /mode === "debugger" \? "Network \+ runtime errors" : "Network"/);
  assert.match(app, /networkFilter/);
  assert.match(app, /filterNetworkEvents\(allEvents, networkFilter\)/);
  // Tab-specific network: Monitor full, Debugger scoped errors,
  // Performance route timings; re-click collapses everywhere.
  assert.match(app, /renderCaptureStatus\("debugger"\)/);
  assert.match(app, /debuggerNetworkErrors\(allEvents, liveFiles/);
  assert.match(app, /Network \+ runtime errors/);
  assert.match(app, /Errors for \$\{debuggerScopeLabel\}\. Click a row to inspect\./);
  assert.match(app, /No network connected/);
  assert.match(app, /No errors\. Live network monitoring is off/);
  assert.doesNotMatch(app, /No network or runtime errors for/);
  assert.doesNotMatch(app, /No preview events seen yet/);
  assert.match(app, /Self time per block; nested measured calls/);
  assert.match(app, /Network performance/);
  assert.match(app, /networkPerformance\(allEvents\)/);
  assert.match(app, /slowestNetworkEvents\(allEvents, 10\)/);
  assert.match(app, /toggleNetworkSelection\(selectedNetworkKey, event\)/);
  assert.match(app, /aria-expanded=\{selected\}/);
  assert.match(app, /inspectNetworkEvent/);
  assert.match(app, /jumpToNetworkTarget/);
  assert.match(app, /networkTargets\(event, liveFiles, relevantLogs\)/);
  assert.match(app, /statusExplanation\(event\)/);
  assert.match(app, /formatCapturedBody\(value, headers, malformedFlag\)/);
  assert.match(app, /malformed JSON/);
  assert.match(app, /Live network monitoring is off\. Set it to Ask or On in Settings/);
  assert.match(app, /setErrorAnnotation\(\{/);
  assert.match(app, /ok: false/);
  assert.match(styles, /\.networkEventError \.networkStatus \{ color: var\(--errorRed\); \}/);
  assert.match(styles, /\.networkDetailError \{ border-color: var\(--errorRed\); \}/);
  assert.match(styles, /\.networkMalformed \{/);
  // Polish: six-row scrollable list, chevron before the status,
  // empty body says just "empty", JSON bodies use editor colours,
  // detail line is code/message, port, timestamp only.
  assert.match(styles, /max-height: calc\(6 \* var\(--network-row-height\)/);
  assert.match(styles, /\.networkEventList \{[\s\S]*?overflow-y: auto/);
  assert.match(app, /className="networkChevron"/);
  assert.match(styles, /\.networkEventSelected \.networkChevron \{ transform: rotate\(90deg\); \}/);
  assert.match(app, /<p className="panelText">empty<\/p>/);
  assert.doesNotMatch(app, /No body captured for this event/);
  assert.match(app, /highlightCode\(formatted\.text, "body\.json"\)/);
  assert.match(app, /\{statusMessage\(event\)\}/);
  assert.doesNotMatch(app, /statusExplanation\(event\)\} Source:/);
});


// Code errors: save runs a simple type check (loading.value = "potato"
// on ref(false)) with the sandwiched annotation + red block, Ctrl+S on
// an already-saved file still checks, and a Vite module 500 detail
// shows the parsed code error before the faulty-line jump.
test("save type check and vite code error detail are wired", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /findTypeMismatches\(text\)/);
  assert.match(app, /Type error: \$\{issue\.message\}/);
  assert.match(app, /setFailedBlockId\(block\?\.id \?\? ""\)/);
  assert.match(app, /Already saved \(the potato line is on disk\)/);
  assert.match(app, /No simple type mismatches in/);
  assert.match(app, /codeErrorForEvent\(event, relevantLogs\)/);
  assert.match(app, /isRuntimeEvent\(event\) \? "Runtime error" : "Code error"/);
  assert.match(app, /jumpToNetworkTarget\(event, target, relevantLogs\)/);
});

// Auto capture: runner arms capture, heartbeat status is shown, polls
// merge by revision/boot, baseline applies recent errors, and a live
// error annotates the editor without a Network click. A clean chain
// must not clear a live/type annotation.
test("auto capture arming, heartbeat status, and live annotation are wired", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /\/api\/agent\/capture\/arm/);
  assert.match(app, /runningCapturePorts/);
  assert.match(app, /captureStatusLabel\(\s*captureStatus, effectiveCaptureBodies, runningCapturePorts\(\),?\s*\)/);
  assert.match(app, /mergeCapturedEvents\(previous, incoming\)/);
  assert.match(app, /listed\.bootId/);
  assert.match(app, /liveIdOffsetRef/);
  assert.match(app, /Baseline does not skip/);
  assert.match(app, /source: "live"/);
  assert.match(app, /previous\.source === "live" \|\| previous\.source === "type"/);
  assert.match(app, /annotationDisplayLineFor\(annotationFileLine, slice/);
});

// Runtime errors + truncation: display values are capped/summarized,
// runtime events render with stack detail instead of headers/bodies.
test("runtime error detail and display truncation are wired", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /displayValue\(blockResults\[block\.id\]\.output, 500\)/);
  assert.match(app, /truncateDisplayText\(line\)/);
  assert.doesNotMatch(app, /safeJson/);
  assert.match(app, /isRuntimeEvent\(event\) \? "ERR"/);
  assert.match(app, /<strong>Stack<\/strong>/);
});

// Step annotation: a stepped block that runs clean clears its own run
// annotation (no stale "Block notify was not found"), live/type stay,
// and the failure line is the block's own line in the open file.
test("step run annotation is not stale and stays on the block", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /previous\.blockName === result\.blockName/);
  assert.match(app, /line: useLocated \? located\.line : block\?\.startLine/);
  assert.match(app, /source: "run"/);
});

test("provider cards and model overlay are wired", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /overlayModels\(form, fetched, modelLimits\[form\.id\]/);
  assert.match(app, /fetchedAgeLabel\(form\.modelsFetchedAt\)/);
  assert.match(app, /dataUseLabels\[form\.dataUse/);
  assert.match(app, /duplicateProvider\(form\)/);
  assert.match(app, /Search models/);
  // Presets named by company, cloud and local in their own sections,
  // and no local tick on a cloud card: category decides.
  for (const name of ["Google AI Studio", "OpenRouter", "Groq", "Meta", "Custom cloud", "Ollama", "llama.cpp", "LM Studio"]) {
    assert.match(app, new RegExp(`name: "${name.replace(".", "\\.")}"`));
  }
  assert.match(app, /<h4>Cloud providers<\/h4>/);
  assert.match(app, /<h4>Local providers<\/h4>/);
  assert.doesNotMatch(app, /Local provider \(this computer/);
  assert.match(app, /migrateSavedProvider\(provider\)/);
});

test("agent settings picker is wired and persisted", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /Agent card/);
  assert.match(app, /Connected model/);
  assert.match(app, /Harness \(OpenCode\)/);
  assert.match(app, /renderProviderOptions\(\)/);
  assert.match(app, /modelPickerOptions\(savedProviderWithModels\(provider\)\)/);
  assert.match(app, /Model by job size/);
  assert.match(app, /tierJobLabels\[tier\]/);
  assert.match(app, /harnessModelOptions\.map/);
  assert.match(app, /agentProviderId: typeof loaded\.agentProviderId/);
  assert.match(app, /sanitizeAgentTierChoices\(loaded\.agentTiers\)/);
  assert.match(app, /localStorage\.setItem\("codecelot\.settings", JSON\.stringify\(settings\)\)/);
  assert.match(app, /model: choice\.model/);
  assert.match(app, /"heavy",\n          \{ task: "auto-fix", automatic: true, requireProposal: mode === "ask" \},\n        \);/);
});

test("usage ledger and capacity fallback are wired", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /buildFallbackChain\(/);
  assert.match(app, /fallbackEnabled: settings\.fallbackEnabled/);
  assert.match(app, /allowCrossProvider: agentAutomationFor\(\)\.fallbackCrossProvider/);
  assert.match(app, /task: "auto-fix", automatic: true/);
  assert.match(app, /usageBadgeLabel\(entry\.answeredBy, entry\.usage, entry\.fallbackNote\)/);
  assert.match(app, /Usage per day, per agent/);
  assert.match(app, /Cooling down/);
  assert.match(app, /renderAutomationControl\("fallbackCrossProvider"\)/);
  assert.match(app, /apiJson\("\/api\/agent\/usage"/);
  assert.match(app, /estimateTokenCount\(promptText\)/);
});

test("quotas, prices, and stop-and-ask are wired", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /Quotas and budgets/);
  assert.match(app, /Add quota/);
  assert.match(app, /\/api\/agent\/quota-check/);
  assert.match(app, /quotaOverride,/);
  assert.match(app, /quotaBlockedMessage\(result\.decisions, automatic\)/);
  assert.match(app, /starterAutomaticQuota\(\)/);
  assert.match(app, /quotaStatusLabel\(status\)/);
  assert.match(app, /entry\.quotaWarnings/);
});

test("direct tools collapse in chat and light the graph; drafts keep structured", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /tools: !expectedProposal,/);
  assert.match(app, /appendToolToParts\(parts, call\)/);
  assert.match(app, /applyToolEvents\(result\.toolEvents\.map/);
  assert.match(app, /Codecelot tools are available over MCP/);
  assert.match(app, /Connected model/);
});

// Slice 7 write/run tools: permissions in Settings ▸ Agent, approval
// modal for ask mode, browser-run check jobs, tool-event polling with
// a baseline cursor, proposal/checkpoint diffs through one DiffView.
test("agent write/run tools are wired in the UI", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  // Permissions: load, segmented control, immediate save, hard refusals.
  assert.match(app, /<h3>Tool permissions /);
  assert.match(app, /api\/agent\/permissions\?agentId=/);
  assert.match(app, /method: "PUT",\n\s+headers: \{ "Content-Type": "application\/json" \},\n\s+body: JSON\.stringify\(\{ agentId: settings\.agentProviderId, permissions: nextPermissions \}\)/);
  assert.match(app, /\["allow", "ask", "deny"\] as PermissionMode\[\]/);
  assert.match(app, /Outside the project is always refused; secret files \(\.env, keys\) are always refused\./);
  // Approvals: poll, modal with exact action, three decisions, queue count.
  assert.match(app, /\/api\/agent\/approvals\?project=/);
  assert.match(app, /Agent approval needed/);
  assert.match(app, /1 of \$\{approvals\.length\}/);
  assert.match(app, /decideApproval\(approvals\[0\], "allow_once"\)/);
  assert.match(app, /Allow for this session/);
  assert.match(app, /decideApproval\(approvals\[0\], "deny"\)/);
  assert.match(app, /<DiffView diff=\{approvals\[0\]\.diff\} \/>/);
  // Rate-limit resume: streamed errors keep incomplete/retry state
  // so Continue appears, and Continue sends resume so the server
  // keeps the plan and exact tool history.
  assert.match(app, /streamError = event as/);
  assert.match(app, /incomplete: streamError\?\.incomplete === true/);
  assert.match(app, /resume: options\.resume === true/);
  assert.match(app, /\{ resume: true \}/);
  assert.match(app, /plan and tool history are saved/);
  // Browser-run jobs: poll, one at a time, handled ids, result post.
  assert.match(app, /\/api\/agent\/tool-jobs\?project=/);
  assert.match(app, /handledJobIdsRef\.current\.add\(job\.id\)/);
  assert.match(app, /job\.tool === "run_tests" \? await runAgentTestJob\(args\)/);
  assert.match(app, /job\.tool === "run_native_tests" \? await runAgentNativeJob\(args\)/);
  assert.match(app, /Native test suite/);
  // Drafted tests land in the matching .test.ts beside the source,
  // with suite assertions; misplaced tests block Accept.
  assert.match(app, /const matchingTestPath = matchingTestFile\(currentFile\)/);
  assert.match(app, /assertTrue\/assertEqual\/assertThrows are not defined in/);
  assert.match(app, /proposalTestIssues\.length > 0/);
  assert.match(app, /detectNativeSuites\(paths, texts\)/);
  assert.match(app, /nativeTestSuite: choice/);
  assert.match(app, /job\.tool === "check_rules" \? await runAgentRuleJob\(args\)/);
  assert.match(app, /job\.tool === "run_chain" \? await runAgentChainJob\(args\)/);
  assert.match(app, /job\.tool === "proof_obligation" \? await runAgentProofJob\(args\)/);
  assert.match(app, /contract-proof/);
  assert.match(app, /Proof obligation \(SMT-LIB\)/);
  assert.match(app, /\/result`, \{\n\s+method: "POST",/);
  assert.match(app, /runTestsAction\(tests, block \|\| file \|\| "all", files, \{ fromAgent: true \}\)/);
  assert.match(app, /checkRulesAction\(\{ file, block, files, sourceFiles: sources, meta, fromAgent: true \}\)/);
  assert.match(app, /previewRegistryFor\(/);
  assert.match(app, /Agent chain run/);
  // Agent runs never trigger auto-fix.
  assert.match(app, /if \(!options\.fromAgent && passed < results\.length\) maybeAutoFix/);
  assert.match(app, /if \(!options\.fromAgent && results\.some\(\(result\) => result\.ok === false\)\) maybeAutoFix/);
  // Tool events: baseline cursor, seen ids shared with direct chat,
  // dirty open file keeps user text with a note.
  assert.match(app, /\/api\/agent\/tool-events\?project=\$\{encodeURIComponent\(pollProject\)\}&since=\$\{since\}/);
  assert.match(app, /eventCursorRef\.current = data\.latest \?\? 0;/);
  assert.match(app, /seenToolEventIdsRef\.current\.has\(key\)/);
  assert.match(app, /applyToolEvents\(result\.toolEvents\.map/);
  assert.match(app, /Your unsaved edits are still in the editor/);
  // Proposals: normalised (draft + propose_change), diff card, file mode.
  assert.match(app, /normalizeProposal\(raw\)/);
  assert.match(app, /addProposal\(call\.proposal\)/);
  assert.match(app, /<DiffView diff=\{proposal\.diff\} \/>/);
  // Checkpoint diff modal next to Restore, truncated note.
  assert.match(app, /openCheckpointDiff\(checkpoint\)/);
  assert.match(app, /"\/api\/agent\/checkpoints\/diff"/);
  assert.match(app, /Diff truncated by the server/);
  // Write tool events name their checkpoint in chat.
  assert.match(app, /Checkpoint \{checkpointIdOf\(call\)\} — Restore in Chat ▸ Checkpoints/);
  // Poll cadence: approvals 1.5s, jobs 1s, events 2s.
  assert.match(app, /agentPollRef\.current\.approvals\(\), 1500\)/);
  assert.match(app, /agentPollRef\.current\.jobs\(\), 1000\)/);
  assert.match(app, /agentPollRef\.current\.events\(\), 2000\)/);
});

// Chat streaming: direct turns ask for NDJSON events and render
// deltas/tool events live; Stop aborts either route and keeps the
// partial entry; the final event carries badge and proposals.
test("chat streaming and stop are wired in the UI", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /stream: true,/);
  assert.match(app, /contentType\.includes\("application\/x-ndjson"\)/);
  assert.match(app, /parseChatStreamChunk\(buffer, decoder\.decode\(value, \{ stream: true \}\)\)/);
  assert.match(app, /event\.type === "delta" && event\.text/);
  assert.match(app, /event\.type === "tool" && event\.tool/);
  assert.match(app, /event\.type === "attempt" && event\.attempt\?\.model/);
  assert.match(app, /result = event\.result as DirectChatResult;/);
  assert.match(app, /answeredBy: result\.answeredBy,/);
  // Stop: one AbortController per turn, both routes, partial kept.
  assert.match(app, /const chatAbortRef = useRef<AbortController \| null>\(null\);/);
  assert.match(app, /function stopChat\(\) \{[\s\S]*?chatAbortRef\.current\.abort\(\);/);
  assert.equal((app.match(/signal: controller\.signal,/g) ?? []).length, 2);
  assert.match(app, /title="Stop this turn\. Partial text and finished tool calls stay in the chat\."/);
  assert.match(app, /onClick=\{stopChat\}/);
  assert.match(app, /const stopped = controller\.signal\.aborted/);
  assert.match(app, /appendLine\(stopped \? "Stopped\."/);
});

// Language support slice 1: configs detected read-only, effective
// editor rules layered from project configs, and import/export
// connections built from every source file (TS/Vue included).
test("language support wiring: detection, effective lint, connections", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /\/api\/language\?project=/);
  assert.match(app, /effectiveEditorSettings\(\s*languageConfigs, filePath, settings\.lint, settings\.honourProjectConfigs,/s);
  assert.match(app, /lintCode\(editorText, effective\.lint\)/);
  assert.match(app, /applyFileBasics\(repairStrayImports\(nextFileText\), effective\)/);
  assert.match(app, /renderAutomationControl\("honourProjectConfigs"\)/);
  assert.match(app, /Effective for \{currentFile\}/);
  // Tree blocks/connections use all sources, not runnable JS only.
  assert.match(app, /const treeSourceFiles = useMemo/);
  assert.match(app, /buildConnections\(treeSourceFiles, languageConfigs, testRows\)/);
  // Connections draw as angular wires inside the tree, not a list;
  // they hide on a slim panel while the count badges stay.
  assert.match(app, /function TreeWires\(/);
  assert.match(app, /treeWirePaths\(rows, geometry\.anchors, geometry\.width, currentFile\)/);
  // Lanes hug each row's measured content edge (name/badges), so a
  // wide panel does not push arrows to the far right.
  assert.match(app, /querySelectorAll<HTMLElement>\("\.treeMain > \*"\)/);
  assert.match(app, /wire\.targetRight \+ 2/);
  assert.match(app, /data-tree-path=\{node\.kind === "file" \? node\.path : undefined\}/);
  assert.match(app, /wrap\.dataset\.wires = wires\.length > 0 \? "shown" : "hidden"/);
  assert.doesNotMatch(app, /relationshipWires/);
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(styles, /@container \(max-width: 329px\) \{\s*\.treeWires \{ display: none; \}/);
  assert.match(styles, /\.projectTreeWrap\[data-wires="shown"\] \{ padding-right: 76px; \}/);
  assert.match(app, /connectionsByFile=\{connections\.byFile\}/);
  // Language server slice: sync + poll, completion popup keyboard,
  // hover, definition, diagnostics on graph blocks, honest note.
  assert.match(app, /\/api\/agent\/lsp/);
  assert.match(app, /action: "documents", project, path: currentFile, text: syncedText/);
  assert.match(app, /completeDocuments: true/);
  assert.match(app, /action: "prepareRename"/);
  assert.match(app, /action: "rename"/);
  assert.match(app, /action: "references"/);
  assert.match(app, /action: "codeActions"/);
  assert.match(app, /action: "resolveCodeAction"/);
  assert.match(app, /action: "executeCodeAction"/);
  assert.match(app, /applyWorkspaceEditToEditor/);
  assert.match(app, /Project diagnostics/);
  assert.match(app, /matchesBinding\(event, shortcuts\.rename\)/);
  assert.match(app, /matchesBinding\(event, shortcuts\.references\)/);
  assert.match(app, /matchesBinding\(event, shortcuts\.codeActions\)/);
  assert.match(app, /savedShortcutsVersion !== shortcutDefaultsVersion/);
  assert.match(app, /shortcutsVersion: shortcutDefaultsVersion/);
  assert.match(app, /Alt\+Enter is code actions, not completion accept/);
  // Peek definition: Ctrl/Cmd-hover underlines a symbol (called
  // function, imported name, module path, template tag/binding),
  // Ctrl/Cmd-click sandwiches a preview under its line, and only
  // the explicit Jump button navigates.
  assert.match(app, /definitionSymbolAt\(displayText, realOffset/);
  assert.match(app, /resolveModuleSpecifier\(currentFile, symbolName, projectPaths\)/);
  // Diagnostics hold while the completion popup is open on dirty
  // text, and resume when it closes.
  assert.match(app, /completionOpenRef\.current && isDirtyRef\.current/);
  assert.match(app, /Boolean\(completion\),\n    settings\.languageDiagnosticsMode|diagnosticsSyncDelay\(\n      settings\.languageDiagnosticsMode, isDirty, settings\.languageDiagnosticsDelayMs,\n      Boolean\(completion\),/);
  // Rename preview carries the exact file texts and lists every
  // row; apply refuses a file that changed since preview.
  assert.match(app, /fetchEditTexts\(edit\)/);
  assert.match(app, /changed since the preview/);
  assert.match(app, /Object\.entries\(renameDialog\.preview\.texts\)/);
  // Native suite failure output opens by default with its reason.
  assert.match(app, /<details open=\{nativeResult\.status !== "passed"\}>/);
  assert.match(app, /nativeResult\.reason/);
  assert.match(app, /editorOffsetAtPoint\(/);
  assert.match(app, /onMouseMove=\{onEditorMouseMove\}/);
  assert.match(app, /onMouseDown=\{onEditorMouseDown\}/);
  assert.match(app, /event\.ctrlKey \|\| event\.metaKey/);
  assert.match(app, /requestPeekDefinition\(call\)/);
  assert.match(app, /peekDefinitionPanel/);
  assert.match(app, /peekDefinitionCode/);
  assert.match(app, /definitionPreviewLines\(peekDefinition\.targetText, target\.line\)/);
  assert.match(app, /onClick=\{jumpFromPeek\}/);
  assert.match(app, /jumpToLocation\(target\.path, target\.line, target\.character\)/);
  assert.match(app, /Close peek \(Escape\)/);
  assert.match(app, /insertLineSpacers\(displayText, editorSpacers\)/);
  assert.match(app, /stripLineSpacers\(/);
  assert.match(styles, /\.peekDefinitionPanel \{/);
  assert.match(styles, /\.peekHoverName \{/);
  assert.match(styles, /\.peekDefinitionGutterSpacer \{ height: calc\(16 \* 1\.55em\)/);
  assert.match(app, /measureText\(expanded\)/);
  assert.match(app, /action: "diagnostics", project, path: currentFile/);
  assert.match(app, /completionContext\(nextReal, caret, currentFile\)/);
  assert.match(app, /scheduleCompletion\(\{ displayText: nextReal, caret \}, context\.trigger\)/);
  assert.match(app, /diagnosticsSyncDelay\(/);
  assert.match(app, /languageDiagnosticsMode/);
  assert.match(app, /languageCompletionDelayMs/);
  assert.match(app, /completionPopupPosition|completionAnchorAt/);
  assert.match(app, /completionPopupRef\.current\?\.contains/);
  assert.match(app, /tokensByLineWithMatches\(/);
  assert.match(app, /matchesBinding\(event, shortcuts\.completion\)/);
  assert.match(app, /matchesBinding\(event, shortcuts\.definition\)/);
  assert.match(app, /diagnosticsByBlock\(mergedDiagnostics, blocks\)/);
  assert.match(app, /Language server unavailable:/);
  assert.match(app, /renderAutomationControl\("languageServer"\)/);
  assert.match(app, /renderAutomationControl\("autoDetect"\)/);
  assert.match(app, /languagePreviewCode/);
  // Language support has its own Settings category; Linting stays
  // limited to lint rules and ESLint.
  assert.match(app, /"General", "Agent", "Providers", "Shortcuts", "Language support", "Linting", "Automation"/);
  const languageSection = app.slice(app.indexOf('{settingsTab === "Language support"'), app.indexOf('{settingsTab === "Linting"'));
  const lintingSection = app.slice(app.indexOf('{settingsTab === "Linting"'), app.indexOf('{settingsTab === "Automation"'));
  assert.match(languageSection, /renderAutomationControl\("autoDetect"\)/);
  assert.match(languageSection, /renderAutomationControl\("autoCompletion"\)/);
  assert.match(languageSection, /Project language/);
  assert.match(languageSection, /languagePreviewCode/);
  assert.match(languageSection, /Preview example/);
  assert.match(languageSection, /languagePreviewGroups/);
  assert.match(languageSection, /<optgroup key=\{group\.category\}/);
  assert.doesNotMatch(languageSection, /languagePreviewRow|click a language\/framework below/);
  assert.doesNotMatch(languageSection, /renderAutomationControl\("eslintEnabled"\)|renderAutomationControl\("importsFirst"\)/);
  assert.match(lintingSection, /renderAutomationControl\("eslintEnabled"\)/);
  assert.match(lintingSection, /renderAutomationControl\("importsFirst"\)/);
  assert.doesNotMatch(lintingSection, /renderAutomationControl\("autoDetect"\)|languagePreviewCode|Project language/);
  assert.match(styles, /\.completionPopup \{/);
  assert.match(styles, /\.block\.hasDiagnostics \{/);
});

// Automation toggles: each control lives in its home Settings tab and
// is regrouped in Settings \u25b8 Automation through the same
// renderAutomationControl, so both places share one state. Off/Ask/On
// semi-manual modes wire to real prompts for auto-fix, ESLint fix on
// save, and body capture.
test("automation toggles mirror home tabs in the Automation tab", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const registry = readFileSync(new URL("./automation.ts", import.meta.url), "utf8");
  assert.match(app, /settingsTab === "Automation"/);
  assert.match(app, /automationGroups\(\)\.filter\(\(group\) => group\.home !== "Agent"\)\.map/);
  assert.match(app, /group\.definitions\.map\(\(definition\) => renderAutomationControl\(definition\.id\)\)/);
  // Home tabs render their own controls.
  for (const id of ["rememberSession", "autoSnapshots", "fallback",
    "autoFix", "recheckAfterApply", "honourProjectConfigs", "languageServer",
    "autoDetect", "autoCompletion", "eslintEnabled", "eslintFixOnSave",
    "importsFirst", "trimTrailing", "applyWhileTyping"]) {
    assert.match(app, new RegExp(`renderAutomationControl\\("${id}"\\)`), id);
  }
  // Labels live once, in the registry.
  assert.match(registry, /Allow fallback to another saved provider/);
  assert.match(registry, /Auto-detect language by file type/);
  assert.match(registry, /Project ESLint in the agent container/);
  // Semi-manual Ask prompts and new toggles are wired, not decorative.
  assert.match(app, /mode === "ask"/);
  assert.match(app, /Auto-fix this error\?/);
  assert.match(app, /settings\.automation\.eslintFixOnSave === "ask"/);
  assert.match(app, /Apply ESLint fixes to/);
  assert.match(app, /settings\.automation\.captureBodies === "ask"/);
  assert.match(app, /Live network monitoring\?/);
  // Live network monitoring lives only in Automation, not duplicated
  // in General; its label is the plain name, bodies in the help.
  assert.doesNotMatch(app, /renderAutomationControl\("captureBodies"\)/);
  assert.match(registry, /label: "Live network monitoring"/);
  // Manual commands with no URL arm from the port in their logs,
  // and Debugger lists requests (bodies/headers), not only errors.
  assert.match(app, /portFromUrl\(config\?\.url \?\? manual\?\.url \?\? ""\) \?\? portFromLogs\(entry\.logs\)/);
  assert.doesNotMatch(app, /click a request for bodies\/headers/);
  assert.match(app, /if \(!settings\.automation\.autoCompletion\) return;/);
  assert.match(app, /if \(!settings\.automation\.autoSnapshots\) return;/);
  assert.match(app, /settings\.automation\.recheckAfterApply/);
  assert.match(app, /sanitizeAutomation\(savedAutomation, loaded\)/);
});

// History + Git: persistent undo stacks, timeline snapshots, and local
// Git share the History tab and the one DiffView. Push/pull attempt
// plainly with no stored credentials.
test("history tab, persistent undo, and local git wiring", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /"Build", "Run", "History", "Skills", "Chat with your agent"/);
  assert.match(app, /History: "fa-clock-rotate-left"/);
  assert.match(app, /activeTab === "History"/);
  assert.match(app, /\/api\/history\?project=/);
  assert.match(app, /\/api\/history\/restore/);
  assert.match(app, /\/api\/history\/snapshot/);
  assert.match(app, /\/api\/git\?project=/);
  assert.match(app, /\/api\/git\/diff\?project=/);
  assert.match(app, /runGitAction\("stage"/);
  assert.match(app, /runGitAction\("unstage"/);
  assert.match(app, /runGitAction\("commit"/);
  assert.match(app, /runGitAction\("branch-create-switch"/);
  assert.match(app, /runGitAction\("init"\)/);
  assert.match(app, /No credentials are stored; a remote that needs a login fails plainly/);
  assert.match(app, /runGitAction\("discard"/);
  assert.match(app, /runGitAction\("ignore"/);
  assert.match(app, /runGitAction\("push"\)/);
  assert.match(app, /runGitAction\("pull"\)/);
  assert.match(app, /gitCommitOpen/);
  assert.match(app, /gitBranchOpen/);
  assert.match(app, /className="gitToolbar"/);
  assert.match(app, /timelineEntries\.slice\(0, 5\)/);
  assert.match(app, /Show all \$\{timelineEntries\.length\} snapshots/);
  assert.match(app, /aria-expanded=\{timelineExpanded\}/);
  assert.match(app, /className="gitTitle"><i className="fa-solid fa-code-branch gitTitleIcon"/);
  assert.doesNotMatch(app, /gitBranchPick">\s*<i className="fa-solid fa-code-branch"/);
  assert.match(app, /className="historyDiffButton"[^>]*>[\s\S]*?fa-code-compare/);
  assert.match(app, /className="historyRestoreButton"[^>]*>[\s\S]*?fa-clock-rotate-left/);
  assert.match(app, /className="gitActionIgnore"[\s\S]*?fa-eye-slash/);
  assert.doesNotMatch(app, /Snapshot now/);
  assert.doesNotMatch(app, /Refresh timeline and Git status/);
  assert.match(app, /edit pause \(unsaved\)/);
  assert.match(app, /Preserve scroll and caret across save/);
  assert.match(app, /<DiffView diff=\{timelineDiff\.diff\} \/>/);
  assert.match(app, /<DiffView diff=\{gitDiffView\.diff\} \/>/);
  // Undo stacks persist in the browser and bind Ctrl+Z / Ctrl+Shift+Z.
  assert.match(app, /parseHistories\(localStorage\.getItem\("codecelot\.undo"\)\)/);
  assert.match(app, /serializeHistories\(Object\.fromEntries\(editHistoriesRef\.current\)\)/);
  assert.match(app, /recordEdit\(current, displayText, caret, Date\.now\(\)\)/);
  assert.match(app, /reconcileHistory\(editHistoriesRef\.current\.get\(undoKey\), displayText\)/);
  assert.match(app, /event\.key\.toLowerCase\(\) === "z"/);
  assert.match(app, /disabled=\{!undoAvailable\} onClick=\{doUndo\}/);
  assert.match(app, /disabled=\{!redoAvailable\} onClick=\{doRedo\}/);
  assert.match(styles, /\.historySection \{/);
  assert.match(styles, /\.gitBadge\.staged \{/);
  assert.match(styles, /\.gitActionStage i, \.gitActionCommit i \{ color: var\(--okGreen\); \}/);
  assert.match(styles, /\.gitActionDiscard i \{ color: var\(--errorRed\); \}/);
  assert.match(styles, /\.historyRestoreButton i \{ color: var\(--amber\); \}/);
  // Branch picker sits in the sticky bottom status bar (long names
  // ellipsize), not in the Git toolbar; sync/dirty/diagnostics counts
  // ride along, VS Code style.
  assert.match(app, /className="statusBar"/);
  assert.match(app, /aria-label="Git branch"/);
  assert.match(app, /statusSync/);
  assert.match(app, /statusDiagnostics/);
  assert.doesNotMatch(app, /gitBranchPick/);
  assert.match(styles, /\.statusBar \{[\s\S]*?position: sticky; bottom: 0;/);
  assert.match(styles, /\.statusBranch select \{[\s\S]*?text-overflow: ellipsis;/);
  // One colour per tool tab: sidebar icon, active tab, section header.
  assert.match(app, /const tabColors: Record<InspectorTab, string>/);
  assert.match(app, /"--tabColor": tabColors\[tab\]/);
  assert.match(app, /"--tabColor": tabColors\[activeTab\]/);
  assert.match(styles, /\.inspectorTabButton\.active \{[\s\S]*?background: var\(--tabColor/);
  assert.match(styles, /\.stickyPanelHeader \{[\s\S]*?border-top: 2px solid var\(--tabColor/);
});

// ESLint + Skills slice: project ESLint in the agent container merged
// into diagnostics, explicit/opt-in fix, Skills tab as the one home
// for agent markdown (no duplicates in Project/Settings/Chat).
test("eslint and skills tab wiring, duplicates removed", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /\/api\/agent\/eslint/);
  assert.match(app, /eslintFixOnSave: false/);
  assert.match(app, /Fix with ESLint/);
  // Project Prettier/Biome/Stylelint: explicit menu runs only.
  assert.match(app, /\/api\/agent\/project-tools/);
  assert.match(app, /openProjectTools/);
  assert.match(app, /runProjectTool/);
  assert.match(app, /explicit runs in the agent container/);
  assert.doesNotMatch(app, /detected, not run yet/);
  assert.match(styles, /\.languageList \{/);
  assert.match(app, /mergeDiagnostics\(lspDiagnostics, eslintDiagnostics\)/);
  assert.match(app, /activeTab === "Skills"/);
  assert.match(app, /Skills: "fa-book-open"/);
  assert.match(app, /\/api\/skills\?project=/);
  assert.match(app, /\/api\/skills\/toggle/);
  assert.match(app, /propose_skill_change/);
  assert.match(app, /enabledSkillPaths\(skillList\)/);
  // Bundled editor skill: virtual CODECELOT.md, badge just
  // "bundled", harness prompt carries its text, Write a copy makes
  // an editable duplicate that loads instead of it.
  assert.match(app, /bundledSkillsToEmbed\(skillList\)/);
  assert.match(app, /<span className="skillBadge">bundled<\/span>/);
  assert.doesNotMatch(app, /bundled · not written yet/);
  assert.match(app, /Write a copy/);
  assert.match(app, /path: skillDraft\.path, content: skillDraft\.text, createOnly: true/);
  assert.doesNotMatch(app, /No agent skill files in this project yet/);
  assert.doesNotMatch(app, /already loads with chat when its switch is on/);
  assert.match(styles, /\.skillList \{/);
  // One copy action per bundled skill in the modal, from one list.
  assert.match(app, /\["CODECELOT\.md", "RULE\.md", "TDD\.md", "TEACHER\.md"\]\.map/);
  // Teacher mode: one persisted switch in Chat and Settings ▸ Agent,
  // sent on direct turns, folded into the harness prompt and hint.
  assert.match(app, /teacherMode: false/);
  assert.match(app, /teacherMode: loaded\.teacherMode === true/);
  assert.equal((app.match(/ariaLabel="Teacher mode"/g) ?? []).length, 2);
  assert.match(app, /fa-chalkboard-user/);
  assert.match(app, /teacherMode: settings\.teacherMode/);
  assert.match(app, /Teacher mode is on: teach first, do not do the task/);
  assert.match(app, /setTeacherMode/);
  assert.match(app, /teacher mode teach learn/);
  // Chat-header switch shares the 14px inset of the pickers/actions.
  assert.match(app, /className="chatTeacherSwitch"/);
  assert.match(styles, /\.chatTeacherSwitch \{ display: flex; padding: 10px 14px 0; \}/);
  // Skills UI: Add skill opens a modal form, the list refreshes itself
  // after adding (no Refresh button). Load all skills flips every
  // individual switch (bulk toggle, in-between state shown); there is
  // no separate master gate setting. The in-tab editor can be
  // cancelled/closed, and Open in editor stays for written files.
  assert.match(app, /skillAddOpen/);
  assert.match(app, /aria-label="Add a skill"/);
  assert.doesNotMatch(app, /Refresh list/);
  assert.match(app, /role="switch"[\s\S]*?aria-label="Load all skills with chat"/);
  assert.match(app, /<span>Load all skills<\/span>/);
  assert.match(app, /toggleAllSkills\(event\.target\.checked\)/);
  assert.match(app, /all: true, enabled/);
  assert.match(app, /input\.indeterminate/);
  assert.doesNotMatch(app, /loadProjectSkills/);
  assert.match(app, /aria-label=\{`Load \$\{file\.bundled \? "bundled " : ""\}\$\{file\.path\} with chat`\}/);
  assert.match(app, /closeSkillDraft/);
  assert.match(app, /aria-label="Cancel editing and close the skill editor"/);
  assert.match(app, />\s*Cancel\s*<\/button>/);
  assert.match(app, /Open in editor/);
  assert.match(styles, /\.switchControl input:checked \+ \.switchTrack/);
  assert.match(styles, /\.switchControl input:indeterminate \+ \.switchTrack/);
  assert.match(styles, /\.skillsBody \{ padding: 12px 14px 16px; \}/);
  assert.doesNotMatch(app, /Load project skills/);
  assert.doesNotMatch(app, /skills: \{entry\.skillFiles/);
});

// Regression: project static rules checked parsed blocks from runnable
// JS only, so a Vue setup console.log held on 0 blocks. The checker
// must get every source file, and saved rules list as title cards with
// an on/off switch that persists at once.
test("project static rules scan all sources; rule cards expand with a switch", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /sourceFiles: scopedSources,/);
  assert.match(app, /sourceFiles: sources, meta, fromAgent: true/);
  assert.match(app, /className=\{`ruleCard\$\{enabled \? "" : " ruleCardOff"\}`\}/);
  assert.match(app, /aria-expanded=\{expanded\}/);
  assert.match(app, /role="switch"[\s\S]*?onChange=\{\(event\) => void toggleRule\(index, event\.target\.checked\)\}/);
  assert.match(app, /fa-trash-can[\s\S]*?Remove/);
  assert.match(app, /fa-plus ruleAddIcon[\s\S]*?Add rule/);
  assert.match(app, /fa-floppy-disk ruleSaveIcon/);
  assert.match(app, /fa-shield-halved ruleCheckIcon[\s\S]*?Check rules/);
  assert.match(styles, /\.ruleCard \{/);
  assert.match(styles, /\.ruleCardOff \{ opacity: 0\.65; \}/);
  // Broken results get Show buttons that open the file at the line.
  assert.match(app, /result\.ok === false && result\.locations\?\.length/);
  assert.match(app, /result\.locations\.slice\(0, 8\)\.map/);
  assert.match(app, /Show \{location\.file\}:\{location\.line\}/);
  assert.match(app, /onClick=\{\(\) => void showRuleLocation\(location\)\}/);
  assert.match(app, /await openFile\(project, location\.file, "pin"\);/);
  assert.match(app, /jumpToFileLine\(location\.line, location\.column, true\);/);
  assert.match(styles, /\.ruleLocations \{/);
  assert.match(styles, /\.ruleShowButton \{/);
  // Definition validation shows live on the card and blocks draft Accept.
  assert.match(app, /validateRuleDefinition\(rule, \{/);
  assert.match(app, /definition error/);
  assert.match(app, /ruleValidationIssues/);
  assert.match(app, /proposalRuleErrors\.length > 0/);
  assert.match(app, /Fix the errors above/);
  assert.match(styles, /\.ruleValidationError \{/);
});


// Proof step 2: templates in the Rules tab, saved counterexamples
// persisted and replayed, drift evidence and stale warnings shown.
test("rule templates, saved counterexamples, and drift guard are wired", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /ruleFromTemplate\(ruleTemplateId, selectedBlock\?\.inputs\[0\]\)/);
  assert.match(app, /Add template/);
  assert.match(app, /\[\.\.\.existing, input\]\.slice\(-20\)/);
  assert.match(app, /result\.evidence\?\.savedCounterexamples/);
  assert.match(app, /clearedSavedCounterexampleCount/);
  assert.match(app, /stale saved counterexample/);
  assert.match(app, /counterexample\$\{savedCounterexampleCount === 1 \? "" : "s"\} saved for replay/);
  assert.match(app, /clearSavedCounterexamples/);
  assert.match(app, /saved counterexample/);
  assert.match(app, /drift guard:/);
  assert.match(app, /result\.evidence\?\.warning/);
  assert.match(styles, /\.ruleTemplatePicker \{/);
  assert.match(styles, /\.savedCounterexamples \{/);
});


// Regression: agent rule drafts were plain text stored as an empty
// static rule, and the card list never refreshed (ruleDraft only
// followed selection), so accepted rules were invisible. Drafts now
// carry a structured rule, Accept persists it to project.json,
// refreshes the list, and checks it at once.
test("agent rule draft persists structured rule, refreshes list, checks", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /structured "rule" object/);
  assert.match(app, /contract-proof with post, domain, and model/);
  assert.match(app, /const rule = ruleFromProposal\(proposal\);/);
  assert.match(app, /if \(!await saveMetadata\(nextMeta\)\)/);
  assert.match(app, /setRuleDraft\(rules\);/);
  assert.match(app, /setExpandedRules\(new Set\(\[ruleIndex\]\)\);/);
  assert.match(app, /checkRulesAction\(\{ meta: nextMeta, fromAgent: true \}\)/);
  assert.match(app, /Rule verified in \.codecelot\/project\.json and checked/);
  assert.doesNotMatch(app, /put the rule in plain language as newCode/);
  assert.doesNotMatch(app, /Rule added\. Set how it is checked/);
});

// Regression: the draft template (instructions for the agent) was
// stored as the user chat bubble, so "no console.log" showed a wall
// of internal prompt text. The bubble now shows the friendly request
// (displayText, persisted beside the full prompt), with the template
// in collapsed details; legacy saved bubbles recover it on load.
test("draft template hides behind friendly chat display text", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /displayText\?: string;/);
  assert.match(app, /void sendChat\(ask, expectedProposal, false, undefined, \{ displayText \}\);/);
  assert.match(app, /\{ role: "user", text: trimmed, \.\.\.\(displayText \? \{ displayText \} : \{\}\) \}/);
  assert.match(app, /messages: history\.map\(\(entry\) => \(\{ role: entry\.role, content: entry\.text \}\)\)/);
  assert.match(app, /withChatDisplayText\(entry\)/);
  assert.match(app, /const text = cleanDraftRequest\(kind, draftInputs\[kind\] \?\? ""\);/);
  assert.match(app, /<p>\{chatDisplayText\(entry\)\}<\/p>/);
  assert.match(app, /<summary>Details sent to the agent<\/summary>/);
  assert.doesNotMatch(app, /<p>\{entry\.text\}<\/p>/);
});

// Proof step 3: rule checks pass the pure TS/Vue executor (Rules tab,
// agent check_rules via checkRulesAction, and recheck after apply).
test("pure block executor wiring in rule checks", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /createPureBlockExecutor/);
  const client = readFileSync(new URL("./pureBlocks.ts", import.meta.url), "utf8");
  assert.match(client, /\/api\/agent\/pure-blocks/);
  assert.equal((app.match(/pureExecutor: createPureBlockExecutor/g) ?? []).length, 2);
});

test("rules tab offers language scope and code-subset proof wording", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /any language/);
  assert.match(app, /ruleLanguages\.map/);
  assert.match(app, /proof \(Z3 code subset or model\)/);
  assert.match(app, /code-body proof:/);
});

// Debugger depth: gutter/block breakpoints, pause controls, watch
// pins, snapshot scrubber, evaluate, lit call path, honest limits.
test("debugger depth surface is wired with honest pause limits", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /Breakpoints, watches, snapshots/);
  assert.match(app, /toggleLineBreakpoint\(fileLine\)/);
  assert.match(app, /toggleBlockBreakpoint\(block\)/);
  assert.match(app, /resumeDebug\("continue"\)/);
  assert.match(app, /resumeDebug\("step"\)/);
  assert.match(app, /resumeDebug\("stop"\)/);
  assert.match(app, /Pause on error/);
  assert.match(
    app,
    /className="switchRow debugSwitch">\s*<span className="switchControl">\s*<input\s+type="checkbox"\s+role="switch"\s+aria-label="Pause on error"[\s\S]*?<span className="switchTrack" aria-hidden="true" \/>\s*<\/span>\s*<span>Pause on error<\/span>/,
  );
  assert.match(app, /Pin watch/);
  assert.match(app, /Snapshot scrubber/);
  assert.match(app, /Evaluate in snapshot/);
  assert.match(app, /callPathWireKeys/);
  assert.match(app, /codecelot\.debugger\.\$\{project\}/);
  assert.match(app, /Pauses between blocks, not mid-line\. Safe expressions only\./);
  assert.match(app, /debug: debugRunOptions\(\)/);
  assert.match(app, /args\.breakpoints/);
  // Concise UI: explanations live in tooltips, not repeated subtexts.
  assert.doesNotMatch(app, /No breakpoints yet\. Click a gutter/);
  assert.doesNotMatch(app, /Pin an expression to watch it change per snapshot/);
  assert.doesNotMatch(app, /Safe expressions only: input names/);
  assert.match(app, /Pin an expression, e\.g\. length\(todos\)\. Shown per snapshot\./);
  assert.match(app, /Track selected data/);
  assert.match(app, /selectedDataBlocks/);
  assert.match(app, /trackDataWatches\(previous\.watches, currentFile, names\)/);
  assert.match(app, /Shift-click for several/);
  assert.match(app, /Safe expressions: input names, result, previous/);
  // Vertical snapshot/call list, watched key: value under each title.
  assert.match(app, /className="snapshotList" aria-label="Snapshots in call order"/);
  assert.match(app, /snapshotWatchRows\[index\]/);
  assert.match(app, /className="snapshotWatchValues"/);
  assert.match(app, /setSelectedSnapshotId\(entry\.id\)/);
  assert.doesNotMatch(app, /callPathLine/);
  assert.match(styles, /\.wire\.callPathWire/);
  assert.match(styles, /\.gutterLine/);
  assert.match(styles, /\.debugPause/);
  assert.match(styles, /\.snapshotList \{[^}]*flex-direction: column/);
  assert.match(styles, /\.snapshotWatchValues \{[^}]*flex-direction: column/);
});

// Performance depth: heat view, budgets, baseline, honest heap wording,
// concise panel (tooltips, no verbose subtext).
test("performance depth surface is wired concisely", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /new PerformanceCollector\(\)/);
  assert.match(app, /recordPerformance\("graph", collector/);
  assert.match(app, /recordPerformance\("chain", collector/);
  assert.match(app, /recordPerformance\("unit tests", collector/);
  assert.match(app, /normalizePerformance\(parsed\.performance\)/);
  assert.match(app, /summarizePerformance\(metadata\.performance\)/);
  assert.match(app, /codecelot\.heatView/);
  assert.match(app, /heatBlock/);
  assert.match(app, /className="heatLine"/);
  assert.match(app, /Save baseline/);
  assert.match(app, /Clear baseline/);
  assert.match(app, /updateBudget\(row\.key, "maxAverageMs"/);
  assert.match(app, /updateBudget\(row\.key, "maxCalls"/);
  assert.match(app, /heap \{lastPerfRun\?\.memory \? formatBytes/);
  assert.match(app, /not measured/);
  assert.doesNotMatch(app, /No runs yet\. Run the graph/);
  assert.doesNotMatch(app, /runs kept \(last 50\)/);
  assert.match(styles, /\.block\.heatBlock/);
  assert.match(styles, /\.perfBudgetRow input/);
});

// Build/Run split: install and run are separate tabs, Monitor moved
// to Performance, and every on/off control is a switch.
test("build run split, performance monitor, and switches", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /"Preview", "Build", "Run", "History"/);
  assert.match(app, /Build: "fa-screwdriver-wrench"/);
  assert.match(app, /Run: "fa-rocket"/);
  assert.match(app, /if \(value === "Run project"\) return "Run"/);
  assert.match(app, /normalizeInspectorTab\(savedSession\.tab\)/);
  assert.match(app, /activeTab === "Build" \|\| activeTab === "Run"/);
  assert.match(app, /renderProjectRun\(activeTab === "Build" \? "build" : "run"\)/);
  assert.match(app, /mode === "build" \? \(\s*<>[\s\S]*?Build \/ install/);
  assert.match(app, /mode === "build" \? isInstallProcess\(entry\) : !isInstallProcess\(entry\)/);
  assert.match(app, /function renderMonitor\(\)/);
  assert.match(app, /\{renderMonitor\(\)\}\s*\{renderNetworkPerformance\(\)\}/);
  assert.match(app, /function openMonitor[\s\S]*?setActiveTab\("Performance"\)/);
  assert.match(app, /function showAgentPreview[\s\S]*?setActiveTab\("Performance"\)/);
  assert.match(app, /Performance ▸ Monitor/);
  assert.doesNotMatch(app, /activeTab === "Run project"/);
  // One shared Switch; any remaining native checkbox is switch-backed.
  assert.match(app, /function Switch\(\{/);
  assert.match(app, /className="settingsSwitch"/);
  assert.match(app, /className="findSwitch"/);
  assert.match(app, /label="Dev only"/);
  assert.doesNotMatch(app, /checkRow/);
  const checkboxes = [...app.matchAll(/type="checkbox"/g)];
  const switches = [...app.matchAll(/type="checkbox"\s+role="switch"|type="checkbox" role="switch"/g)];
  assert.equal(checkboxes.length, switches.length);
  assert.match(styles, /\.settingsSwitch \{/);
  assert.match(styles, /\.findSwitch \.switchControl/);
  assert.match(styles, /\.monitorPanel \{/);
});

// PTY terminal: xterm panel in Console, sessions, concise tooltip,
// old one-command box gone.
test("terminal panel surface is wired concisely", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const panel = readFileSync(new URL("./TerminalPanel.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(app, /<TerminalPanel/);
  assert.doesNotMatch(app, /runTerminalCommand|terminalCommand/);
  assert.match(panel, /from "@xterm\/xterm"/);
  assert.match(panel, /@xterm\/xterm\/css\/xterm\.css/);
  assert.match(panel, /\/api\/agent\/terminal\/start/);
  assert.match(panel, /\/api\/agent\/terminal\/stream\?id=/);
  assert.match(panel, /\/api\/agent\/terminal\/input/);
  assert.match(panel, /\/api\/agent\/terminal\/resize/);
  assert.match(panel, /\/api\/agent\/terminal\/stop/);
  assert.match(panel, /New terminal session/);
  assert.match(panel, /No terminal session\./);
  assert.match(panel, /Real shell in the agent container, project folder\. Checkpoint first\./);
  assert.doesNotMatch(panel, /No shell: no pipes/);
  assert.match(styles, /\.terminalHost \{/);
  assert.match(styles, /\.terminalTab\.active/);
});

test("all proposal types verify persistence before applied", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  // File proposals: node, test, skill, replace, and whole-file.
  assert.match(app, /Unsaved text is the real base for an append/);
  assert.match(app, /has unsaved edits\. Save or discard them before applying this proposal/);
  assert.match(app, /Proposal was not verified in \$\{proposal\.file\} after writing, so it is not marked applied/);
  assert.match(app, /\[\.\.\.sources, \.\.\.liveSources, \.\.\.loaded\]/);
  // Rules: fresh disk metadata, duplicate-safe, verified save.
  assert.match(app, /Rules append to fresh disk metadata/);
  assert.match(app, /duplicateIndex/);
  assert.match(app, /Rule was not verified in \.codecelot\/project\.json, so it is not marked applied/);
  assert.match(app, /metadata was not verified in \.codecelot\/project\.json after writing/);
  // Auto-fix must not mark older unrelated pending proposals.
  assert.match(app, /Mark only this auto-fix turn's proposals/);
  assert.match(app, /entryIndex !== lastEntryIndex/);
  // Accept-between-turns sync: settled states ride every chat so a
  // resumed agent knows the fix landed instead of reapplying it.
  assert.match(app, /proposalStates: chatEntriesRef\.current/);
  assert.match(app, /codeHash: proposalCodeHash\(proposal\.newCode\)/);
  assert.match(app, /must not reappear as pending/);
  assert.match(app, /proposalAlreadyApplied\(diskText, proposal\)/);
  assert.match(app, /Already applied and verified in/);
  assert.match(app, /clearProposalError\(proposal\)/);
});

test("graph scope levels selector and drill down are wired", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /aria-label="Graph scope level"/);
  assert.match(app, /buildScopeGraph\(graphScope/);
  assert.match(app, /onDoubleClick=\{\(\) => drillScopeNode\(node\)\}/);
  // The scope selector sits on its own bar below the graph tools,
  // not inside graphBar fighting Node/Class/Export/Import for width.
  const graphBar = app.indexOf('className="graphBar"');
  const scopeBar = app.indexOf('className="graphScopeBar"');
  const graphCanvas = app.indexOf('className="graphCanvas"');
  assert.ok(graphBar >= 0 && graphBar < scopeBar && scopeBar < graphCanvas);
  assert.ok(app.indexOf('className="graphCreate"') < scopeBar);
  // Up/down scope zoom pair: Font Awesome magnifying glass -/+,
  // each disabled at its end of the level range.
  assert.match(app, /fa-magnifying-glass-minus/);
  assert.match(app, /fa-magnifying-glass-plus/);
  assert.match(app, /Zoom out one scope level \(up\)/);
  assert.match(app, /Zoom in one scope level \(down\)/);
  assert.match(app, /disabled=\{scopeUp\(graphScope\) === null\}/);
  assert.match(app, /disabled=\{scopeDown\(graphScope\) === null\}/);
  const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(styles, /\.graphPane\.collapsed \.graphScopeBar/);
});

test("starting points list: title, snapshot rows, list/graph selection sync", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  // Title replaces the old paragraph note listing every method inline.
  assert.match(app, /file exposes \$\{entryPick\.length\} method/);
  assert.match(app, /pick one, then hit Run graph/);
  assert.doesNotMatch(app, /This file has \$\{entries\.length\} starting points/);
  // Snapshot-style rows, method name only, selectable from the list.
  assert.match(app, /className="snapshotList entryPickList" aria-label="Starting points"/);
  assert.match(app, /onClick=\{\(\) => pickEntryPoint\(entry\)\}/);
  assert.match(app, /<strong>\{entry\.blockName\}<\/strong>/);
  // List pick selects like a graph click (chain head + selected block);
  // graph click clears the list pick so the list follows the graph.
  assert.match(app, /function pickEntryPoint\(entry: EntryPoint\) \{[\s\S]*?setChainIds\(\[entry\.blockId\]\);[\s\S]*?selectBlock\(block\);/);
  assert.match(app, /setEntryPickSelection\(""\);\n\s+selectBlock\(block\);/);
  assert.match(app, /selectedBlockId === entry\.blockId \|\| chainIds\[0\] === entry\.blockId/);
});

test("P1-8 autofix: live trigger, existing error, Yes/No modal", () => {
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /maybeAutoFixRef\.current\([\s\S]*?undefined, true\)/);
  assert.match(app, /Switching Ask\/On acts on an error already on screen/);
  assert.match(app, /askYesNo\("Add a starter automatic-task budget\?"/);
  assert.match(app, /askYesNo\("Auto-fix this error\?"/);
  assert.doesNotMatch(app, /window\.confirm\("Add a starter/);
  assert.match(app, />No<\/button>[\s\S]*?>Yes<\/button>/);
  assert.match(app, /networkTargets\(liveError\.event, liveFilesRef\.current, logText\)/);
  assert.match(app, /entry\.reason\.startsWith\("stack frame"\)/);
  // Ask: propose_change required, card stays pending for Accept.
  assert.match(app, /One solution only: call propose_change/);
  assert.match(app, /requireProposal: mode === "ask"/);
  assert.match(app, /requireProposal: options\.requireProposal === true/);
  assert.match(app, /Auto-fix proposal ready[\s\S]*?Nothing applied yet/);
});

test("not-probed recheck never triggers autofix; stop resolves banner", async () => {
  const { readFile } = await import("node:fs/promises");
  const app = await readFile(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /Recheck not probed/);
  assert.match(app, /is not probed in the browser\|recheck could not run/);
  assert.doesNotMatch(app, /Auto-fix stopping/);
  assert.match(app, /findUndefinedCalls\(text, currentFile\)/);
});

test("error spacer never teleports caret to EOF in code files", async () => {
  const { readFile } = await import("node:fs/promises");
  const app = await readFile(new URL("./App.tsx", import.meta.url), "utf8");
  // Layout-effect restore after the padded value commits, guarded
  // to the EOF-teleport signature so real EOF carets stay put.
  assert.match(app, /useLayoutEffect\(\(\) => \{\n    const changed = prevPaddedDisplayTextRef/);
  assert.match(app, /area\.selectionStart !== area\.value\.length/);
  assert.match(app, /if \(start >= displayText\.length\) return;/);
});
