import { Fragment, Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseBlocks, type CodeBlock } from "./blocks";
import { isGeneratedPath } from "./generatedPaths.ts";
import { OcelotMark } from "./OcelotMark.tsx";
// xterm.js is heavy; load the terminal panel only when Console opens.
const TerminalPanel = lazy(() =>
  import("./TerminalPanel.tsx").then((module) => ({ default: module.TerminalPanel })));
import { applyProposalToText, formatTestPlacementIssues, isAppendProposal, normalizeProposal, proposalActionLabel, proposalAlreadyApplied, proposalCodeHash, proposalCodePresent, proposalSummary, ruleFromProposal, stripEchoedInstructions, testPlacementIssues, type ProposalMode, type TestPlacementIssue } from "./proposals.ts";
import {
  chainJobResult, diffLines, firstChainValues, permissionRows, ruleJobResult,
  testJobResult, testMatchesJob, withPermission,
  type Approval, type ChainJobStep, type JobResult, type PermissionMode,
  type PermissionsData, type ToolEvent, type ToolJob,
} from "./agentTools.ts";
import { panMoved, shouldDeselectOnPanRelease } from "./graph.ts";
import { buildScopeGraph, graphScopes, pushScopeTrail, scopeDown, scopeNodeEntryPoints, scopeNodeHasError, scopeUp, type GraphScope, type ScopeNode, type ScopeTrailStep } from "./graphScopes.ts";
import {
  automationDefinitions, automationGroups, defaultAutomation, sanitizeAutomation,
  type AutomationId, type AutomationMode, type AutomationSettings,
} from "./automation.ts";
import { applyChainClick, chainCandidates } from "./chain.ts";
import {
  appendSnapshot, blockForLine, debugContext, emptyDebuggerState,
  evaluateDebugExpression, litWireKeys, sanitizeDebuggerState,
  toggleBreakpoint, trackDataWatches, trackedDataValuesAt,
  validateDebugExpression, watchRowsForSnapshots, watchValues,
  type Breakpoint, type DebugPause, type DebugResume,
  type DebugSnapshot, type DebuggerState,
} from "./debugger.ts";
import {
  buildFallbackChain, codingModelPickerOptions, dataUseLabels, defaultTierModel, estimateTokenCount, fetchedAgeLabel,
  filterModelRows, harnessModelOptions, isLocalProvider, knownModelFor, migrateSavedProvider,
  modelPickerOptions, overlayModels, providerCategoryOf, providerHost, resolveAgentTierChoices,
  quotaBlockedMessage, quotaStatusLabel, sanitizeAgentTierChoices, sanitizeHarnessTierModels,
  starterAutomaticQuota, tierDefaultsFor, tierJobLabels, tierLabels,
  usageBadgeLabel, yesNoUnknown,
  type AgentTierChoices, type AnsweredBy, type ChatUsage, type DataUse, type FetchedModel,
  type ModelLimits, type PriceEntry, type ProviderCategory, type QuotaData, type QuotaDecision,
  type QuotaRecord, type TaskTier, type UsageSummary,
} from "./modelCatalog.ts";
import {
  closeTab as closeFileTab,
  openTab as openFileTab,
  pickInitialFile,
  pinTab as pinFileTab,
  remapTabs,
  removeTabsUnder,
  sanitizeTabs,
  type FileTab,
} from "./fileTabs.ts";
import {
  expandableTreePaths,
  isTreePathExpanded,
  remapTreeExpansion,
  removeTreeExpansionUnder,
  sanitizeTreeExpansion,
  setAllTreePathsExpanded,
  toggleTreePath,
  type TreeExpansion,
} from "./treeExpansion.ts";
import {
  appendLineToParts,
  appendTextToParts,
  clearDraftTextParts,
  finalChatParts,
  chatDisplayText,
  checkpointIdOf,
  cleanDraftRequest,
  agentPerformanceSummary,
  appendToolToParts,
  parseChatMarkdown,
  parseChatStreamChunk,
  partsToText,
  segmentsFromText,
  summarizeToolCalls,
  toolCallDetail,
  toolCallDiagnostics,
  withChatDisplayText,
  type ChatInline,
  type ChatPart,
  type ChatStreamEvent,
  type ToolCall,
} from "./chatTools.ts";
import {
  callBlock,
  checkRules,
  collectTests,
  createStepRun,
  duplicateBlocks,
  exampleFieldTexts,
  findDataConsumers,
  findImporters,
  isRuleSourcePath,
  locateInStack,
  loadPreviewRegistry,
  loadRegistry,
  parseExampleFields,
  parseTestList,
  ruleLabels,
  runChain,
  runDataConsumers,
  runExample,
  runGraph,
  runTests,
  type ProjectFile,
  type Rule,
  type RuleKind,
  type RuleLocation,
  type RuleResult,
  type ChainStepResult,
  type ConsumerRunResult,
  type ExampleRunResult,
  type RunResult,
  type TestCase,
  type TestResult,
} from "./runner.ts";
import { createPureBlockExecutor } from "./pureBlocks.ts";
import {
  detectNativeSuites, harnessTestFile, isNativeConfigPath, matchingTestFile,
  parseNativeResult, sanitizeNativeChoice, splitCustomCommand, usesInSourceVitest,
  type NativeChoice, type NativeResult, type NativeSuite,
} from "./nativeTests.ts";
import {
  PerformanceCollector, baselineFromRows, emptyPerformance, formatBytes,
  normalizePerformance, summarizePerformance,
  type PerfBudget, type PerformanceData,
} from "./performance.ts";
import type { PureBlockBatchResult } from "./runner.ts";
import type { StepRun } from "./runner.ts";
import { agentPreviewUrl, cliModules, detectInstallTargets, detectRunConfigs, filterRunConfigs, installStatusOf, isRunConfigPath, portFromLogs, portFromUrl, runStatusOf, type CliModule, type InstallTarget, type ManualRunCommand, type RunConfig, type RunStatus } from "./projectRun.ts";
import {
  allowedSlots,
  cancelPending,
  collapseChevron,
  defaultLayout,
  displacedOptions,
  moveView,
  occupantOf,
  popOutView,
  resolvePending,
  returnView,
  sanitizeLayout,
  slotLabels,
  viewIds,
  viewLabels,
  type LayoutState,
  type SlotId,
  type ViewId,
} from "./layoutSlots.ts";
import { apiMethodCalls, bodyExcerpt, buildLiveFiles, buildLiveHits, captureDiagnostics, captureStatusLabel, capturedBodyBytes, codeErrorForEvent, debuggerNetworkErrors, dedupeLiveEvents, diagnoseRealInputForBlocks, filterNetworkEvents, formatCapturedBody, isLiveEventError, isLiveSourcePath, isRuntimeEvent, liveEventLabel, matchLiveEvent, mergeCapturedEvents, networkEventKey, networkPerformance, networkTargets, parseLogRequestEvents, pickLiveChip, realResponsesForApiMethods, slowestNetworkEvents, statusExplanation, statusMessage, toggleNetworkSelection, type CaptureStatus, type LiveHit, type LiveMatch, type LiveRequestEvent, type NetworkFilter, type NetworkTarget } from "./liveEvents.ts";
import { displayValue, truncateDisplayText } from "./displayValue.ts";
import { inputSourceAutoLabel, inputSourceNote, resolveInputSource, type InputSourceOverride } from "./inputSource.ts";
import {
  formatRuleValidationIssues, parseDomain, proofObligation, ruleFromTemplate,
  ruleLanguageForPath, ruleLanguageLabel, ruleLanguages, ruleTemplates,
  ruleValidationErrors, validateRuleDefinition, type RuleValidationIssue,
} from "./proof.ts";
import { translateCodeBody } from "./codeProof.ts";
import { adaptedRunInput, buildMockEnvironment, collectMockNames, mockInputForBlock, type MockSpec } from "./mocks.ts";
import { findEntryPoints, reachableBlocks, type EntryPoint } from "./entryPoints.ts";
import { dedupeWirePairs, externalWirePath, rectWirePath } from "./graphWires.ts";
import { callerTargetBlock, endpointTargetForCaller, externalCallerDirection, externalCallerLayoutKey, externalCallerState, findExternalCallers, layoutExternalCallers, type ExternalCaller } from "./externalCallers.ts";
import {
  applyFileBasics,
  buildConnections,
  configKindLabels,
  effectiveEditorSettings,
  treeWirePaths,
  tsConfigInfo,
  viteConfigInfo,
  type ConfigKind,
  type ConnectionRow,
  type DetectedConfig,
  type FileConnections,
} from "./languageSupport.ts";
import {
  applyCompletion, applyWorkspaceEdit, clampLspDelay, completionContext, completionKindLabel,
  completionPopupPosition, definitionPreviewLines, diagnosticSeverityLabel, fileRenameForSymbol,
  diagnosticsByBlock, diagnosticsSyncDelay, filterCompletionItems,
  flattenProjectDiagnostics,
  hoverPlainText, importPathEdits, incompleteTemplateAtCaret, mergeWorkspaceEdits, offsetToPosition, positionToOffset,
  projectDiagnosticCounts, renamePreviewRows, resolveModuleSpecifier, wordAtCaret, wordBeforeCaret, worstSeverity,
  type LspCodeAction, type LspCompletionItem, type LspDefinition,
  type LspDiagnostic, type LspStatus, type LspWorkspaceEdit,
} from "./lsp.ts";
import {
  defaultLanguageSettings, detectedProjectLanguage, languageGroups, languagePreviewGroups, noLanguageId,
  resolveLanguage, sanitizeLanguageSettings, withFileLanguage,
  withProjectLanguage, type LanguageSettings,
} from "./languages.ts";
import { exampleForFramework, exampleForLanguage } from "./languageExamples.ts";
import {
  operationIcon, operationLabel, resultSummary, resultText,
  type ProjectToolId, type ProjectToolInfo, type ProjectToolOperation,
  type ProjectToolResult, type ProjectToolStatus,
} from "./projectTools.ts";
import {
  diagnosticCounts, eslintFileSupported, eslintStatusLabel, mergeDiagnostics,
  normalizeEslintResult, type EslintResult,
} from "./eslint.ts";
import {
  allSkillsLoaded, bundledSkillsToEmbed, enabledSkillPaths, newSkillPath,
  normalizeSkillFiles, skillKindIcons, skillTemplate, skillsSummaryLine,
  someSkillsLoaded, type AgentSkillFile,
} from "./skills.ts";
import {
  canRedo, canUndo, parseHistories, reconcileHistory, recordEdit,
  redoEdit, serializeHistories, undoEdit, type EditHistory,
} from "./history.ts";

interface AgentProcess {
  id: number;
  project: string;
  script: string;
  command?: string;
  dir: string;
  status: string;
  startedAt: string;
  exitCode: number | null;
  watch?: boolean;
  restarts?: number;
  lastRestartAt?: string | null;
  watchNote?: string;
  logs: string;
}
import {
  appendSpecTest,
  deleteSpecTest,
  parseSpecTests,
  replaceSpecTest,
  specDraftOf,
  testGroupLabel,
  validateSpecDraft,
  type SpecCardDraft,
  type SpecTest,
} from "./specTests.ts";
import {
  appendCodeToFile,
  definitionSymbolAt,
  defaultLint,
  defaultShortcuts,
  deleteLine,
  duplicateLine,
  editorOffsetAtPoint,
  findMatches,
  highlightCode,
  annotationDisplayLine as annotationDisplayLineFor,
  findTypeMismatches, findUndefinedCalls,
  formatBinding,
  indentLines,
  insertImportStatement,
  insertLineSpacers,
  lintCode,
  matchesBinding,
  moveLine,
  paddedOffsetToReal,
  realOffsetToPadded,
  repairStrayImports,
  sanitizeShortcuts,
  shortcutDefaultsVersion,
  shortcutLabels,
  spacerForLine,
  stripLineSpacers,
  tokensByLine,
  tokensByLineWithMatches,
  toggleComment,
  type CalledFunction,
  type LintSettings,
  type ShortcutAction,
  type TextEdit,
} from "./editor";

// Standalone parity slice 2: Space-matching layout (graph centre, inspector
// right by default, editor bottom), a real block graph parsed from the open
// file, whole-file/block editing, and per-block metadata in a sidecar file.

// Blank textarea lines reserved under a line for sandwiched panels, so
// they sit between editor lines like the Space version / VS Code peek.
const ANNOTATION_SPACER_LINES = 4;
const PEEK_SPACER_LINES = 16;

interface ProjectInfo { name: string; fileCount: number }
interface FileEntry { path: string; kind: "file" | "folder" }
interface TreeNode { name: string; path: string; kind: "file" | "folder"; children: TreeNode[] }
interface BlockMeta { description?: string; inputs?: string; outputs?: string; x?: number; y?: number }
interface VisualGroup { id: string; name: string; color: string; file: string; members: string[] }
interface ProjectMeta {
  blocks: Record<string, BlockMeta>;
  blockRules: Record<string, Rule[]>;
  projectRules: Rule[];
  performance: PerformanceData;
  groups: VisualGroup[];
  // User-chosen native test suite; MCP reads it from here too.
  nativeTestSuite?: NativeChoice;
}
const emptyMeta = (): ProjectMeta => ({
  blocks: {},
  blockRules: {},
  projectRules: [],
  performance: emptyPerformance(),
  groups: [],
});
interface Provider {
  id: string; name: string; kind: string; baseUrl: string; model: string;
  apiKeyRef?: string; hasKey: boolean; keySource: string; category?: ProviderCategory; local?: boolean; note?: string;
  structuredOutput?: "auto" | "on" | "off";
  apiStyle?: "chat" | "responses";
  dataUse?: DataUse;
  tierModels?: Partial<Record<TaskTier, string>>;
  segmentTokenBudget?: number;
  maxToolRounds?: number;
  maxToolCalls?: number;
  models?: string[]; modelEntries?: FetchedModel[]; modelCount?: number;
  modelsFetchedAt?: string; lastTestAt?: string; lastTestOk?: boolean; lastTestMessage?: string;
}
interface ProviderForm extends Provider { apiKey: string; clearKey?: boolean; testNote?: string; modelSearch?: string; showModels?: boolean }
interface Proposal {
  title: string; file: string; blockName?: string; mode?: ProposalMode;
  newCode: string; code?: string; description?: string; diff?: string;
  rule?: Rule;
  ruleIssues?: RuleValidationIssue[];
  testIssues?: TestPlacementIssue[];
  state: "pending" | "applied" | "rejected";
  appliedSummary?: string;
}
interface ExpectedProposal {
  kind: "node" | "test" | "rule"; file: string; mode: "append";
  // blockName is only a rule's scope. For node/test drafts the selected
  // block is context/example only, never a block to replace.
  blockName?: string; contextBlockName?: string;
  inSourceTests?: boolean;
}
interface ChatEntry {
  role: "user" | "assistant";
  // text is the full prompt sent to the agent and replayed as
  // history; displayText is the friendly request the bubble shows
  // when the prompt carries internal draft instructions.
  text: string;
  displayText?: string;
  // Harness turns keep structured parts so tool events render as one
  // collapsible group; text holds the flattened form for history/storage.
  parts?: ChatPart[];
  proposals?: Proposal[];
  retryDraft?: { prompt: string; displayText?: string; expectedProposal: ExpectedProposal };
  incomplete?: boolean;
  incompleteReason?: string;
  retryAt?: string;
  structured?: boolean;
  structuredFallback?: boolean;
  toolsFallback?: boolean;
  // Shared-log entries (Discord turns) carry their server id so
  // polling merges each one once; source labels where it came from.
  sharedId?: string;
  source?: string;
  skillFiles?: string[];
  answeredBy?: AnsweredBy;
  fallbackNote?: string;
  usage?: ChatUsage;
  quotaWarnings?: string[];
}

// DirectChatResult is the final object of a direct turn, streamed or
// not: reply, proposals, tool events, answered-by badge data.
interface DirectChatResult {
  reply: string;
  proposals?: unknown[];
  structured?: boolean;
  structuredFallback?: boolean;
  toolsFallback?: boolean;
  // Shared-log entries (Discord turns) carry their server id so
  // polling merges each one once; source labels where it came from.
  sharedId?: string;
  source?: string;
  streamed?: boolean;
  streamFallback?: boolean;
  toolEvents?: ToolCall[];
  skillFiles?: string[];
  skillsTruncated?: boolean;
  answeredBy?: AnsweredBy;
  fallbackNote?: string;
  usage?: ChatUsage;
  quotaWarnings?: string[];
  incomplete?: boolean;
  incompleteReason?: string;
  retryAt?: string;
}

// Presets are named by company. Cloud and local are separate sections:
// local means the model runs on this computer or the home network, so
// there is no local tick to set on a cloud card.
const providerPresets: Omit<ProviderForm, "apiKey" | "hasKey" | "keySource">[] = [
  { id: "gemini", name: "Google AI Studio", category: "cloud", kind: "direct-api", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.8-flash", dataUse: "free-training", tierModels: { light: "gemini-3.5-flash-lite", standard: "gemini-3.8-flash", heavy: "gemini-4-hydrogen" }, segmentTokenBudget: 80000, note: "Throwaway code only." },
  { id: "openrouter", name: "OpenRouter", category: "cloud", kind: "direct-api", baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free", dataUse: "unknown", note: "Free models: daily limit; roster changes." },
  { id: "groq", name: "Groq", category: "cloud", kind: "direct-api", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b", dataUse: "unknown", note: "Check limits on your account page." },
  { id: "meta-muse", name: "Meta", category: "cloud", kind: "direct-api", baseUrl: "https://api.meta.ai/v1", model: "", apiStyle: "responses", dataUse: "unknown", note: "Edit the address and model to match your Meta account. Responses style is a guess, not verified yet." },
  { id: "custom", name: "Custom cloud", category: "cloud", kind: "direct-api", baseUrl: "https://", model: "", dataUse: "unknown", note: "" },
  { id: "ollama", name: "Ollama", category: "local", local: true, kind: "direct-api", baseUrl: "http://host.docker.internal:11434/v1", model: "qwen3-coder", dataUse: "local-private", note: "Runs on your computer. No key needed." },
  { id: "llama-cpp", name: "llama.cpp", category: "local", local: true, kind: "direct-api", baseUrl: "http://host.docker.internal:8080/v1", model: "local-model", dataUse: "local-private", note: "llama-server on your computer. No key needed; pick a model from Models." },
  { id: "lm-studio", name: "LM Studio", category: "local", local: true, kind: "direct-api", baseUrl: "http://host.docker.internal:1234/v1", model: "local-model", dataUse: "local-private", note: "Runs on your computer. No key needed; pick a model from Models." },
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
  captureLiveBodies: boolean;
  chatMode: "direct" | "harness";
  teacherMode: boolean;
  agentProviderId: string;
  agentModel: string;
  agentTiers: AgentTierChoices;
  harnessModel: string;
  harnessTierModels: Record<TaskTier, string>;
  fallbackEnabled: boolean;
  fallbackCrossProvider: boolean;
  honourProjectConfigs: boolean;
  languageServer: boolean;
  languageSettings: LanguageSettings;
  languageDiagnosticsMode: "idle" | "save";
  languageDiagnosticsDelayMs: number;
  languageCompletionDelayMs: number;
  eslintEnabled: boolean;
  eslintFixOnSave: boolean;
  shortcuts: Record<ShortcutAction, string>;
  shortcutsVersion: number;
  lint: LintSettings;
  // Automation modes and new toggles; the older boolean fields above
  // stay synced (mode "on") for the code paths that read them.
  automation: AutomationSettings;
  agentAutomation: Record<string, AgentAutomationSettings>;
}

interface AgentAutomationSettings {
  fallbackEnabled?: boolean;
  fallbackCrossProvider?: boolean;
  autoFix?: AutomationMode;
  recheckAfterApply?: boolean;
  autoFixMaxAttempts?: number;
}

interface Checkpoint { id: string; at: string; reason: string; kind: string }

interface CheckpointDiffFile { path: string; status: string; diff: string }
interface CheckpointDiffState {
  checkpoint: Checkpoint;
  loading: boolean;
  error: string;
  files: CheckpointDiffFile[];
  truncated: boolean;
}

// Timeline snapshot metadata from /api/history (content stays server-side
// until a diff or restore asks for it).
interface TimelineEntry { id: string; at: string; reason: string; bytes: number }

interface GitFileStatus {
  path: string; origPath?: string; index: string; worktree: string;
  staged: boolean; unstaged: boolean; untracked: boolean;
  conflicted: boolean; outsideProject: boolean;
}
interface GitLogEntry { hash: string; short: string; author: string; date: string; subject: string }
interface GitStatusView {
  isRepo: boolean; repoRoot?: string; branch: string; upstream?: string;
  ahead: number; behind: number; detached: boolean;
  files: GitFileStatus[]; branches: string[]; log: GitLogEntry[]; note?: string;
}

// ChatMarkdown renders an agent reply's markdown subset (inline code,
// bold, lists, fenced blocks) so backticks and ** never show raw and
// split a sentence around a value. Spans are React text, never HTML.
function ChatInlineSpans({ spans }: { spans: ChatInline[] }) {
  return (
    <>
      {spans.map((span, index) => {
        if (span.kind === "code") return <code key={index} className="chatInlineCode">{span.text}</code>;
        if (span.kind === "bold") return <strong key={index}><ChatInlineSpans spans={span.spans} /></strong>;
        if (span.kind === "italic") return <em key={index}><ChatInlineSpans spans={span.spans} /></em>;
        if (span.kind === "break") return <br key={index} />;
        if (span.kind === "link") return <a key={index} href={span.href} target="_blank" rel="noreferrer">{span.text}</a>;
        return <span key={index}>{span.text}</span>;
      })}
    </>
  );
}

function ChatMarkdown({ text }: { text: string }) {
  return (
    <>
      {parseChatMarkdown(text).map((block, index) => {
        if (block.kind === "code") {
          return <pre key={index} className="chatCodeBlock"><code>{block.text}</code></pre>;
        }
        if (block.kind === "heading") {
          return <p key={index} className="chatHeading"><ChatInlineSpans spans={block.spans} /></p>;
        }
        if (block.kind === "list") {
          const items = block.items.map((item, itemIndex) => (
            <li key={itemIndex}><ChatInlineSpans spans={item} /></li>
          ));
          return block.ordered
            ? <ol key={index} className="chatList">{items}</ol>
            : <ul key={index} className="chatList">{items}</ul>;
        }
        return <p key={index}><ChatInlineSpans spans={block.spans} /></p>;
      })}
    </>
  );
}

// DiffView renders one unified diff: added lines green, removed red,
// context muted, headers amber. Shared by proposal cards, the approval
// prompt, and the checkpoint diff. Long diffs are capped with a count.
function DiffView({ diff }: { diff: string }) {
  const { lines, hidden } = diffLines(diff);
  const colors = {
    add: { color: "var(--okGreen)", background: "rgba(87, 201, 138, 0.08)" },
    remove: { color: "var(--errorRed)", background: "rgba(224, 108, 108, 0.08)" },
    context: { color: "var(--muted)", background: "transparent" },
    meta: { color: "var(--amber)", background: "transparent" },
  } as const;
  return (
    <pre className="stackTrace" style={{ margin: 0, maxHeight: 320 }}>
      {lines.map((line, index) => (
        <span key={index} style={{ display: "block", ...colors[line.kind] }}>
          {line.text || " "}
        </span>
      ))}
      {hidden > 0 ? <span style={{ display: "block", color: "var(--muted)" }}>… {hidden} more lines</span> : null}
    </pre>
  );
}

// Switch is the one on/off control used in tabs and config panels.
// The native checkbox stays underneath for keyboard and form behaviour.
function Switch({
  checked, onChange, label, ariaLabel, title, disabled = false, className = "",
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: React.ReactNode;
  ariaLabel?: string;
  title?: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <label className={`switchRow ${className}`.trim()} title={title}>
      <span className="switchControl">
        <input
          type="checkbox"
          role="switch"
          aria-label={ariaLabel}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="switchTrack" aria-hidden="true" />
      </span>
      {label ? <span>{label}</span> : null}
    </label>
  );
}

const inspectorTabs = ["Project", "Unit tests", "Rules", "Performance", "Preview", "Build", "Run", "History", "Skills", "Chat with your agent", "Agent logs", "Agent performance", "Console", "About"] as const;
type InspectorTab = (typeof inspectorTabs)[number];

// Saved sessions from before the Build/Run split name the old combined
// tab; land those users on Run instead of an unknown tab.
function normalizeInspectorTab(value: unknown): InspectorTab {
  if (value === "Run project") return "Run";
  return inspectorTabs.includes(value as InspectorTab) ? value as InspectorTab : "Project";
}

// Internal tab id stays "Preview" so saved sessions keep working; the
// visible name is Debugger, which is what the tab has become.
const tabLabels: Record<InspectorTab, string> = {
  Project: "Project",
  "Unit tests": "Unit tests",
  Rules: "Rules",
  Performance: "Performance",
  Preview: "Debugger",
  Build: "Build",
  Run: "Run",
  History: "History",
  Skills: "Skills",
  "Chat with your agent": "Chat with your agent",
  "Agent logs": "Agent logs",
  "Agent performance": "Agent performance",
  Console: "Console",
  About: "About",
};

const tabIcons: Record<InspectorTab, string> = {
  Project: "fa-diagram-project",
  "Unit tests": "fa-flask",
  Rules: "fa-shield-halved",
  Performance: "fa-gauge-high",
  Preview: "fa-bug",
  Build: "fa-screwdriver-wrench",
  Run: "fa-rocket",
  History: "fa-clock-rotate-left",
  Skills: "fa-book-open",
  "Chat with your agent": "fa-comments",
  "Agent logs": "fa-list-check",
  "Agent performance": "fa-chart-line",
  Console: "fa-terminal",
  About: "fa-circle-question",
};

// One colour per tool tab: sidebar icon, active tab, and the section
// header inside all match, so the current section is obvious at a glance.
const tabColors: Record<InspectorTab, string> = {
  Project: "#82b4e0",
  "Unit tests": "#d657c8",
  Rules: "#57c98a",
  Performance: "#e0a83e",
  Preview: "#e06c6c",
  Build: "#d98c5f",
  Run: "#4fc3c7",
  History: "#8b7cf6",
  Skills: "#f2a65a",
  "Chat with your agent": "#c792ea",
  "Agent logs": "#9ece6a",
  "Agent performance": "#e0a83e",
  Console: "#7fd8a4",
  About: "#d8c27a",
};

const tabHelp: Record<InspectorTab, string> = {
  Project: "Project tree. Click a file to open it, manage files and folders, edit the selected block's description and ports.",
  "Unit tests": "Tests live in the matching test file beside the source (PostCard.vue -> PostCard.test.ts, suite expect assertions), never inside the component unless the project already uses in-source Vitest. Codecelot spec cards live in .test.js with assertEqual/assertTrue/assertThrows.",
  Rules: "Rules each block must obey, plus project-wide rules when no block is selected. Contract rules state preconditions, postconditions, and invariants over a domain (numbers, text, lists, objects, operation sequences); results are labelled by strength: static, runtime, generated cases, bounded exhaustive, or proof checked (code subset) when Z3 proves a translated simple pure JS/TS/Vue body, or proof checked (model) when Z3 proves the stated result model. A model is also compared with the actual block on generated cases (drift guard); a mismatch is a stale-model warning. Counterexamples are saved on the rule and replayed first. Generated cases are never a proof.",
  Performance: "Block calls, self time, heat, budgets, regressions, live Monitor health and preview, and network timings. Heap delta only where the browser exposes it.",
  Preview: "Run and Debug: visual debugger. Run a graph chain (one selected block, or Shift-click connected blocks to add steps) and watch inputs, outputs, errors, mocks, and live capture from the running app.",
  Build: "Install project dependencies in the agent container. The lockfile picks the manager; node_modules lands in the workspace.",
  Run: "Run package and manual commands in the agent container, or copy host commands for compose and Dockerfile projects. Monitor lives in Performance.",
  History: "Timeline snapshots of the open file (automatic on edit pauses, save, and around agent writes; restore or diff any of them) and Git: branch, stage, discard, commit, push, pull, log, diff. No credentials are stored; a remote that needs a login fails plainly.",
  "Chat with your agent": "Talk to your agent about the selected block. Direct API and Harness (OpenCode) share the same tools over MCP: read, write, and run checks, each allowed, asked, or denied in Settings ▸ Agent ▸ Tool permissions. Edits take a checkpoint first; proposals wait for your Accept.",
  "Agent logs": "Agent activity only: tool calls, checkpoints, failures, and notices. Chat stays conversation.",
  "Agent performance": "Tool calls, failures, and estimated tokens per tool from this chat. Providers report tokens per turn, so each turn splits evenly across its calls.",
  Skills: "Four bundled skills, always listed and on by default except TEACHER.md, loading as-is with no file needed: CODECELOT.md (working in the editor), RULE.md (clean, safe, fast code and effective rules), TDD.md (agree minimum specs and limits, write tests and rules first), and TEACHER.md (teacher mode: teach while building, you try first; off by default, loads only while teacher mode is on, so it costs nothing while off). Plus every agent skill file here: SKILLS.md, AGENTS.md, CLAUDE.md, Cursor rules, Copilot instructions, skills/*.md. Load all skills switches every skill except TEACHER.md on or off (it follows teacher mode); each skill also has its own switch. Writing a copy of a bundled skill creates an editable file you can use instead — only one version of each loads. Ask the agent to improve a written skill and it proposes a change for your Accept.",
  Console: "Output from runs, tests, rules, and Debugger, plus a real terminal shell in the agent container.",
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
  captureLiveBodies: false,
  chatMode: "direct",
  teacherMode: false,
  agentProviderId: "",
  agentModel: "",
  agentTiers: {
    light: { providerId: "", model: "" },
    standard: { providerId: "", model: "" },
    heavy: { providerId: "", model: "" },
  },
  harnessModel: "opencode/muse-ember-1.1-free",
  harnessTierModels: { light: "", standard: "", heavy: "" },
  fallbackEnabled: true,
  fallbackCrossProvider: false,
  honourProjectConfigs: true,
  languageServer: true,
  languageSettings: defaultLanguageSettings,
  languageDiagnosticsMode: "idle",
  languageDiagnosticsDelayMs: 2500,
  languageCompletionDelayMs: 350,
  eslintEnabled: true,
  eslintFixOnSave: false,
  shortcuts: defaultShortcuts,
  shortcutsVersion: shortcutDefaultsVersion,
  lint: defaultLint,
  automation: defaultAutomation,
  agentAutomation: {},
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
  const [settings, setSettings] = useState<Settings>(() => {
    const loaded = loadJson("codecelot.settings", defaultSettings);
    // loadJson fills absent fields from defaults, so read the saved
    // shortcuts version separately to migrate old defaults only once.
    let savedShortcutsVersion: unknown;
    let savedAutomation: unknown;
    try {
      const rawSettings = JSON.parse(localStorage.getItem("codecelot.settings") ?? "null") as
        | { shortcutsVersion?: unknown; automation?: unknown }
        | null;
      savedShortcutsVersion = rawSettings?.shortcutsVersion;
      savedAutomation = rawSettings?.automation;
    } catch {
      savedShortcutsVersion = undefined;
      savedAutomation = undefined;
    }
    // Old settings carry booleans only; migrate them to modes once.
    const automation = sanitizeAutomation(savedAutomation, loaded);
    return {
      ...defaultSettings,
      ...loaded,
      // The old default model id is not offered by OpenCode logins; move
      // only that exact saved value to the working free default.
      harnessModel: loaded.harnessModel === undefined || loaded.harnessModel === "opencode/muse-spark-1.3-contributor-free" ? defaultSettings.harnessModel : loaded.harnessModel,
      agentProviderId: typeof loaded.agentProviderId === "string" ? loaded.agentProviderId : "",
      agentModel: typeof loaded.agentModel === "string" ? loaded.agentModel : "",
      agentTiers: sanitizeAgentTierChoices(loaded.agentTiers),
      harnessTierModels: sanitizeHarnessTierModels(loaded.harnessTierModels),
      teacherMode: loaded.teacherMode === true,
      fallbackEnabled: loaded.fallbackEnabled !== false,
      fallbackCrossProvider: loaded.fallbackCrossProvider === true,
      honourProjectConfigs: loaded.honourProjectConfigs !== false,
      languageServer: loaded.languageServer !== false,
      languageSettings: sanitizeLanguageSettings(loaded.languageSettings),
      languageDiagnosticsMode: loaded.languageDiagnosticsMode === "save" ? "save" : "idle",
      languageDiagnosticsDelayMs: clampLspDelay(loaded.languageDiagnosticsDelayMs, 2500, 500, 10000),
      eslintEnabled: loaded.eslintEnabled !== false,
      eslintFixOnSave: automation.eslintFixOnSave === "on",
      autoFixEnabled: automation.autoFix === "on",
      captureLiveBodies: automation.captureBodies === "on",
      automation,
      languageCompletionDelayMs: clampLspDelay(loaded.languageCompletionDelayMs, 350, 0, 2000),
      shortcuts: sanitizeShortcuts(
        loaded.shortcuts,
        savedShortcutsVersion !== shortcutDefaultsVersion,
      ),
      shortcutsVersion: shortcutDefaultsVersion,
      lint: { ...defaultLint, ...(loaded.lint ?? {}) },
    };
  });
  const rawSingleView = useMemo(() => new URLSearchParams(window.location.search).get("view") ?? "", []);
  const singleView = rawSingleView === "inspector" ? "tools" : rawSingleView;
  const [layout, setLayout] = useState<LayoutState>(() => {
    let saved: unknown = null;
    try { saved = JSON.parse(localStorage.getItem("codecelot.layout") ?? "null"); } catch { saved = null; }
    const initial = sanitizeLayout(saved, settings.panelSide);
    if (!saved) {
      initial.sizes.right = settings.inspectorWidth;
      initial.sizes.left = settings.inspectorWidth;
      initial.sizes.bottom = settings.editorHeight;
      initial.collapsed.tools = settings.inspectorCollapsed;
      initial.collapsed.editor = settings.editorCollapsed;
    }
    return initial;
  });
  const popOutWindowsRef = useRef<Partial<Record<ViewId, Window>>>({});
  const toolsSlot = layout.slots.tools ?? layout.home.tools;
  // A popped-out view always shows expanded in its own window; the
  // collapsed state belongs to its slot in the main window.
  const toolsCollapsed = !singleView && layout.collapsed.tools;
  const graphCollapsed = !singleView && layout.slots.graph !== "centre" && layout.collapsed.graph;
  const editorCollapsed = !singleView && layout.slots.editor !== "centre" && layout.collapsed.editor;
  const setViewCollapsed = (view: ViewId, collapsed: boolean) =>
    setLayout((previous) => ({ ...previous, collapsed: { ...previous.collapsed, [view]: collapsed } }));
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
  // Open file tabs, VS Code style: only files the user opened, one
  // italic preview tab replaced by the next preview. Persisted per project.
  const [openTabs, setOpenTabs] = useState<FileTab[]>([]);
  const [tabsProject, setTabsProject] = useState("");
  const [dirtyFiles, setDirtyFiles] = useState<string[]>([]);
  const [fileText, setFileText] = useState("");
  const [editorText, setEditorText] = useState("");
  const [savedEditorText, setSavedEditorText] = useState("");
  const [editorMode, setEditorMode] = useState<"whole" | "block" | "member">("whole");
  const [selectedMember, setSelectedMember] = useState<{ className: string; memberName: string } | null>(null);
  const [selectedBlockId, setSelectedBlockId] = useState("");
  const [highlightBlockId, setHighlightBlockId] = useState("");
  const [activeTab, setActiveTab] = useState<InspectorTab>("Project");
  const [agentLogFilter, setAgentLogFilter] = useState<"all"|"ok"|"warn"|"bad">("all");
  const [metadata, setMetadata] = useState<ProjectMeta>(emptyMeta);
  // Latest persisted metadata for async proposal applies, which can
  // run several times inside one chat closure.
  const metadataRef = useRef<ProjectMeta>(emptyMeta());
  // Drag overrides keyed by file+block; base positions derive
  // synchronously below so a file switch never renders wires against
  // the previous file's coordinates (or the {40,40} fallback).
  const [dragPositions, setDragPositions] = useState<Record<string, { x: number; y: number }>>({});
  // Measured box sizes for wire anchors; boxes grow with status
  // lines, so fixed-height anchors detach.
  const [blockSizes, setBlockSizes] = useState<Record<string, { width: number; height: number }>>({});
  const blockSizeObserversRef = useRef(new Map<string, ResizeObserver>());
  const [notice, setNotice] = useState("");
  const [consoleLines, setConsoleLines] = useState<string[]>([]);
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [showAllModels, setShowAllModels] = useState(false);
  const [agentCardTab, setAgentCardTab] = useState<"Config" | "Permissions" | "Usage" | "Quotas" | "Automation">("Config");
  const [quotaFormOpen, setQuotaFormOpen] = useState(false);
  const [editingQuotaId, setEditingQuotaId] = useState("");
  const [settingsTab, setSettingsTab] = useState<"General" | "Agent" | "Providers" | "Shortcuts" | "Language support" | "Linting" | "Automation">("General");
  const [languagePreview, setLanguagePreview] = useState<string | null>(null);
  const [usageSummary, setUsageSummary] = useState<UsageSummary | null>(null);
  const [usageNote, setUsageNote] = useState("");
  const [quotaData, setQuotaData] = useState<QuotaData | null>(null);
  const [quotaNote, setQuotaNote] = useState("");
  const [newQuota, setNewQuota] = useState({ scope: "automatic", providerId: "", model: "", tier: "heavy", period: "day", maxRequests: "", maxTokens: "", maxEstimatedCost: "", currency: "USD" });
  const [newPrice, setNewPrice] = useState({ providerId: "", model: "", inputPerMillion: "", outputPerMillion: "", currency: "USD" });
  // Project tree expand/collapse choices, persisted per project.
  const [treeExpansion, setTreeExpansion] = useState<TreeExpansion>({});
  const [treeExpansionProject, setTreeExpansionProject] = useState("");
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectError, setNewProjectError] = useState("");
  const [deleteProjectTarget, setDeleteProjectTarget] = useState<ProjectInfo | null>(null);
  const [deleteProjectError, setDeleteProjectError] = useState("");
  const [treeSearch, setTreeSearch] = useState("");
  const [selectedTreePath, setSelectedTreePath] = useState("");
  const [dragTreePath, setDragTreePath] = useState("");
  const [dropTreePath, setDropTreePath] = useState<string | null>(null);
  const [newEntryKind, setNewEntryKind] = useState<"file" | "folder" | "">("");
  const [newEntryPath, setNewEntryPath] = useState("");
  const [zoom, setZoom] = useState(1);
  // Graph scope level: blocks < components < apps/APIs < architecture.
  const [graphScope, setGraphScope] = useState<GraphScope>("block");
  const [scopeFocus, setScopeFocus] = useState("");
  const [selectedScopeNode, setSelectedScopeNode] = useState("");
  // Delve trail + per-scope selection: going down a scope and back up
  // restores scope, focus, selected box and open file; run results and
  // chain selection are never cleared by scope navigation.
  const [scopeTrail, setScopeTrail] = useState<ScopeTrailStep[]>([]);
  const [scopeSelections, setScopeSelections] = useState<Partial<Record<GraphScope, string>>>({});
  const [pendingEntry, setPendingEntry] = useState<EntryPoint | null>(null);
  const scopeRunRef = useRef<(() => void) | null>(null);
  // Latest runGraphAction, so the pending-entry timer runs with the
  // entry pick/selection it just set, not that render's stale closure.
  const runGraphRef = useRef<(() => Promise<void>) | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [fitOn, setFitOn] = useState(false);
  const [heatView, setHeatView] = useState(() => {
    try { return localStorage.getItem("codecelot.heatView") === "on"; } catch { return false; }
  });
  const [propertyDraft, setPropertyDraft] = useState({ description: "", inputs: "", outputs: "" });
  const [projectFiles, setProjectFiles] = useState<ProjectFile[]>([]);
  // Every source file (Vue/TS included) for live-traffic matching.
  // projectFiles stays runnable JS only, which is what the runner wants;
  // matching against that alone gave Vue/TS projects zero candidates.
  const [liveSourceFiles, setLiveSourceFiles] = useState<ProjectFile[]>([]);
  // Every code file a project static rule scans as whole text (Vue/TS
  // setup and code outside blocks included), wider than live matching.
  const [sourceFiles, setSourceFiles] = useState<ProjectFile[]>([]);
  // Configs the project already has (EditorConfig, tsconfig, ESLint…),
  // detected read-only by the server. Settings shows them with sources.
  const [languageConfigs, setLanguageConfigs] = useState<DetectedConfig[]>([]);
  const [busy, setBusy] = useState("");
  const [runInputText, setRunInputText] = useState('{ "title": "Buy milk", "todos": [], "id": 1 }');
  const [blockResults, setBlockResults] = useState<Record<string, RunResult>>({});
  // When the last manual run landed, so its box output is not hidden
  // behind an older live hit while the project is running.
  const [blockResultsAt, setBlockResultsAt] = useState(0);
  const [failedBlockId, setFailedBlockId] = useState("");
  const [testResults, setTestResults] = useState<TestResult[]>([]);
  // Native test suite: detected runners, the user's saved choice
  // (in project metadata, so MCP reads the same pick), last result.
  const [nativeSuites, setNativeSuites] = useState<NativeSuite[]>([]);
  const [nativeChoice, setNativeChoice] = useState<NativeChoice>({ suiteId: "", customCommand: "", customDir: "" });
  const [nativeResult, setNativeResult] = useState<NativeResult | null>(null);
  const [nativeError, setNativeError] = useState("");
  const [testRunNote, setTestRunNote] = useState("");
  const [ruleResults, setRuleResults] = useState<RuleResult[]>([]);
  const [ruleDraft, setRuleDraft] = useState<Rule[]>([]);
  // Saved rules list as title-only cards; expanding one shows its
  // full edit fields. Indexes into ruleDraft for the current scope.
  const [expandedRules, setExpandedRules] = useState<Set<number>>(new Set());
  const [ruleTemplateId, setRuleTemplateId] = useState(ruleTemplates[0].id);
  const [testEditor, setTestEditor] = useState<{ path: string; text: string; saved: string } | null>(null);
  const [specDrafts, setSpecDrafts] = useState<Record<string, SpecCardDraft>>({});
  const [previewTodos, setPreviewTodos] = useState<{ id: number; title: string; done: boolean }[]>([]);
  const [previewTitle, setPreviewTitle] = useState("");
  const [previewError, setPreviewError] = useState<{ block: string; message: string; stack: string } | null>(null);
  const [previewToast, setPreviewToast] = useState<{ message: string; status: string } | null>(null);
  const [renamingTodo, setRenamingTodo] = useState<{ id: number; title: string } | null>(null);
  const [stepState, setStepState] = useState<{ index: number; total: number; currentId: string } | null>(null);
  const [previewOutput, setPreviewOutput] = useState("");
  // Build/Run/Performance Monitor: configs detected from package.json/compose/
  // Dockerfile, localhost health, agent-container script processes.
  const [runConfigs, setRunConfigs] = useState<RunConfig[]>([]);
  const [installTargets, setInstallTargets] = useState<InstallTarget[]>([]);
  // CLI modules (ng, vite, uv, ...): catalog with per-project
  // detection, plus binaries already installed in the agent home.
  const [cliModuleList, setCliModuleList] = useState<CliModule[]>([]);
  const [installedCliBinaries, setInstalledCliBinaries] = useState<string[]>([]);
  const [selectedCliId, setSelectedCliId] = useState("");
  const [nodeModulesDirs, setNodeModulesDirs] = useState<string[]>([]);
  const [monitorUrl, setMonitorUrl] = useState("");
  const [monitorHealth, setMonitorHealth] = useState<{ up: boolean; status?: number; latencyMs?: number; error?: string } | null>(null);
  const [monitorFrame, setMonitorFrame] = useState(false);
  // Agent preview: which agent-run dev server port is shown embedded.
  const [agentPreview, setAgentPreview] = useState<{ port: number; label: string } | null>(null);
  const monitorSectionRef = useRef<HTMLDivElement>(null);
  const [agentProcesses, setAgentProcesses] = useState<AgentProcess[]>([]);
  const [processBusy, setProcessBusy] = useState(false);
  const [startingRunKey, setStartingRunKey] = useState("");
  const [runStartErrors, setRunStartErrors] = useState<Record<string, string>>({});
  const [runDevOnly, setRunDevOnly] = useState(true);
  // Live reload opt-in per project: watcher in the agent container
  // restarts the running command on file save, any language.
  const [liveReload, setLiveReload] = useState(false);
  const [runSearch, setRunSearch] = useState("");
  // Live graph lighting: preview-proxy requests and log request lines
  // flash the blocks that served them. Hits keyed file::blockId.
  const [liveHits, setLiveHits] = useState<Record<string, LiveHit>>({});
  const [lastLive, setLastLive] = useState<{ event: LiveRequestEvent; matches: LiveMatch[] } | null>(null);
  const [liveMatched, setLiveMatched] = useState({ events: 0, blocks: 0 });
  const liveSinceRef = useRef<number | null>(null);
  const liveBootRef = useRef("");
  const liveIdOffsetRef = useRef(0);
  const currentFileRef = useRef("");
  const seenLogEventsRef = useRef(new Set<number>());
  const [manualCommands, setManualCommands] = useState<ManualRunCommand[]>([]);
  const [manualDraft, setManualDraft] = useState({ command: "", dir: "", url: "" });
  // Run panel: one example for the selected block, fields per parameter.
  const [runMethod, setRunMethod] = useState("");
  const [runMethodFieldTexts, setRunMethodFieldTexts] = useState<Record<string, string>>({});
  const [runFieldError, setRunFieldError] = useState("");
  const [runExampleResult, setRunExampleResult] = useState<ExampleRunResult | null>(null);
  const [consumerResults, setConsumerResults] = useState<ConsumerRunResult[]>([]);
  // Graph chain: ordered block ids picked along graph wires.
  const [chainIds, setChainIds] = useState<string[]>([]);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [chainNote, setChainNote] = useState("");
  const [chainFieldTexts, setChainFieldTexts] = useState<Record<string, string>>({});
  const [chainFieldError, setChainFieldError] = useState("");
  const [chainResults, setChainResults] = useState<ChainStepResult[]>([]);
  // Debugger depth: breakpoints/watch pins persist per project in this
  // browser; snapshots and the current pause are run state only.
  const [debuggerState, setDebuggerState] = useState<DebuggerState>(emptyDebuggerState);
  const [debuggerProject, setDebuggerProject] = useState("");
  const [debugSnapshots, setDebugSnapshots] = useState<DebugSnapshot[]>([]);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState("");
  const [debugPause, setDebugPause] = useState<DebugPause | null>(null);
  const debugResumeRef = useRef<((resume: DebugResume) => void) | null>(null);
  const [watchDraft, setWatchDraft] = useState("");
  const [watchError, setWatchError] = useState("");
  const [evaluateDraft, setEvaluateDraft] = useState("");
  const [evaluateResult, setEvaluateResult] = useState<{ ok: boolean; text: string } | null>(null);
  // Isolated-run mocks: JSON overrides per mock name, and whether chain /
  // selected runs feed from mocks or the latest captured real input.
  const [mockOverrideTexts, setMockOverrideTexts] = useState<Record<string, string>>({});
  // Null override = Auto: Real while the project runs, Mock when it
  // does not. A manual pick wins until the project starts or stops.
  const [inputSourceOverride, setInputSourceOverride] = useState<InputSourceOverride>(null);
  const projectRunning = agentProcesses.some((entry) => entry.status === "running")
    || agentPreview !== null;
  const inputSource = resolveInputSource(inputSourceOverride, projectRunning);
  const [debuggerRunNote, setDebuggerRunNote] = useState<{ ok: boolean; text: string } | null>(null);
  // Entry-point pick: when a file has several starting points, Run
  // graph highlights them and waits for the user to click one.
  const [entryPick, setEntryPick] = useState<EntryPoint[]>([]);
  // Which starting point the list last picked (file::blockId), so a
  // pick in another file stays selected while that file opens. Graph
  // clicks clear it: the graph selection then drives the list.
  const [entryPickSelection, setEntryPickSelection] = useState("");
  // Selected external caller circle (Luna-style): click shows its
  // incoming/outgoing data in the Debugger panel; Ctrl+click jumps
  // to the caller's definition/file like peek definition.
  const [selectedExternalCallerId, setSelectedExternalCallerId] = useState("");
  // Cross-file Jump to caller: block to select once that file opens.
  const [pendingCallerJump, setPendingCallerJump] = useState<{ file: string; blockName: string; line: number } | null>(null);
  // Dragged external-caller circle positions (metaKey -> point);
  // persisted into project metadata on drag end, like block boxes.
  const [externalPositions, setExternalPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [capturedEvents, setCapturedEvents] = useState<LiveRequestEvent[]>([]);
  // Capture diagnostics: total preview events the sidecar has recorded
  // (its latest id) and the last poll error, so "none captured" is
  // verifiable in Debugger / Performance instead of a guess.
  const [liveEventsSeen, setLiveEventsSeen] = useState(0);
  const [livePollError, setLivePollError] = useState("");
  const [captureStatus, setCaptureStatus] = useState<CaptureStatus | null>(null);
  // Network inspector: filter + inspected event (source:id key).
  const [networkFilter, setNetworkFilter] = useState<NetworkFilter>("all");
  const [selectedNetworkKey, setSelectedNetworkKey] = useState("");
  const chainFieldKeyRef = useRef("");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [providerForms, setProviderForms] = useState<ProviderForm[]>([]);
  const [providerId, setProviderId] = useState(settings.agentProviderId);
  const [modelLimits, setModelLimits] = useState<Record<string, Record<string, ModelLimits>>>(() =>
    loadJson("codecelot.modelLimits", {}));
  const [chatEntries, setChatEntries] = useState<ChatEntry[]>([]);
  const [chatDraft, setChatDraft] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [chatStopping, setChatStopping] = useState(false);
  const chatAbortRef = useRef<AbortController | null>(null);
  const [draftInputs, setDraftInputs] = useState<Record<string, string>>({});
  const [autoFixNote, setAutoFixNote] = useState("");
  const [agentHealth, setAgentHealth] = useState("");
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  // Agent write/run tools: permissions (Settings), pending approvals
  // (modal), checkpoint diff, and a note when the agent changed the
  // open file under unsaved edits.
  const [permissionsData, setPermissionsData] = useState<PermissionsData | null>(null);
  const [permissionsNote, setPermissionsNote] = useState("");
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [approvalError, setApprovalError] = useState("");
  const [approvalBusy, setApprovalBusy] = useState<string | number>("");
  const [checkpointDiff, setCheckpointDiff] = useState<CheckpointDiffState | null>(null);
  const [agentFileNote, setAgentFileNote] = useState("");
  const [agentChainSteps, setAgentChainSteps] = useState<ChainJobStep[]>([]);
  // History tab: timeline snapshots for the open file + local Git.
  const [timelineEntries, setTimelineEntries] = useState<TimelineEntry[]>([]);
  const [timelineExpanded, setTimelineExpanded] = useState(false);
  const [timelineNote, setTimelineNote] = useState("");
  const [timelineDiff, setTimelineDiff] = useState<{ id: string; diff: string } | null>(null);
  const [gitStatus, setGitStatus] = useState<GitStatusView | null>(null);
  const [gitNote, setGitNote] = useState("");
  const [gitBusy, setGitBusy] = useState(false);
  const [gitDiffView, setGitDiffView] = useState<{ path: string; staged: boolean; diff: string } | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [newBranchName, setNewBranchName] = useState("");
  const [gitCommitOpen, setGitCommitOpen] = useState(false);
  const [gitBranchOpen, setGitBranchOpen] = useState(false);
  const autoSnapshotRef = useRef<{ key: string; text: string; at: number }>({ key: "", text: "", at: 0 });
  const [gitIdentity, setGitIdentity] = useState<{ name: string; email: string }>(() =>
    loadJson("codecelot.gitIdentity", { name: "", email: "" }));
  // Persistent undo/redo stacks per editor view, kept in this browser so
  // they survive save and reload. undoVersion re-renders the buttons.
  const editHistoriesRef = useRef<Map<string, EditHistory>>(
    new Map(Object.entries(parseHistories(localStorage.getItem("codecelot.undo")))),
  );
  const undoSeenRef = useRef<{ key: string; text: string }>({ key: "", text: "" });
  const applyingUndoRef = useRef(false);
  const [undoVersion, setUndoVersion] = useState(0);
  const [caretLine, setCaretLine] = useState(1);
  const [findOpen, setFindOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [findText, setFindText] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [findOptions, setFindOptions] = useState({ caseSensitive: false, wholeWord: false, regex: false });
  const [findIndex, setFindIndex] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const [goToLineText, setGoToLineText] = useState("");
  const [errorAnnotation, setErrorAnnotation] = useState<{ file: string; blockName: string; message: string; line?: number; source?: "live" | "type" | "run" } | null>(null);
  // Language server (agent container): status + diagnostics for the
  // open file, completion popup, hover text. Unavailable is a plain
  // note, never a silent gap.
  const [lspStatus, setLspStatus] = useState<LspStatus | null>(null);
  // Diagnostics on screen are frozen while typing: they only refresh
  // after the idle delay (or on save), never mid-keystroke.
  const [lspDisplayed, setLspDisplayed] = useState<{ key: string; diagnostics: LspDiagnostic[] } | null>(null);
  const [lspDiagnosticsPaused, setLspDiagnosticsPaused] = useState(false);
  // Project ESLint (agent container): same freeze-while-typing rule.
  const [eslintDisplayed, setEslintDisplayed] = useState<{ key: string; result: EslintResult } | null>(null);
  const [eslintBusy, setEslintBusy] = useState(false);
  const eslintRequestRef = useRef(0);
  // Skills tab: agent-markdown files, editor draft, add form.
  const [skillFiles, setSkillFiles] = useState<AgentSkillFile[]>([]);
  const [skillsNote, setSkillsNote] = useState("");
  const [skillDraft, setSkillDraft] = useState<{ id: string; path: string; text: string; saved: string; bundled: boolean; copy: boolean; written: boolean } | null>(null);
  const [newSkillName, setNewSkillName] = useState("");
  const [skillAddOpen, setSkillAddOpen] = useState(false);
  const [completion, setCompletion] = useState<{
    items: LspCompletionItem[]; index: number; fragment: string;
    anchor: { left: number; top: number; below: boolean };
    openedAt: number; navigated: boolean;
    requestText: string; requestCaret: number;
  } | null>(null);
  const [hoverText, setHoverText] = useState("");
  // Plain mouse hover: type/signature tooltip near the pointer,
  // debounced so moving across code does not spam the server.
  const [mouseHover, setMouseHover] = useState<{
    text: string; left: number; top: number; name: string;
  } | null>(null);
  const mouseHoverTimerRef = useRef(0);
  const mouseHoverSeqRef = useRef(0);
  const mouseHoverKeyRef = useRef("");
  // Peek definition: Ctrl-hover underlines a symbol (called function,
  // imported name, module path, template tag/binding), Ctrl-click
  // sandwiches a read-only preview under its line. It never jumps
  // on its own; the panel's Jump button is the explicit navigation.
  const [peekHover, setPeekHover] = useState<CalledFunction | null>(null);
  const [peekDefinition, setPeekDefinition] = useState<{
    sourceFile: string;
    sourceLine: number; // whole-file, 1-based
    sourceName: string;
    sourceOffset: number; // whole-file offset inside the called name
    sourceView: string;
    sourceText: string;
    definitions: LspDefinition[];
    index: number;
    targetText: string;
    hover: string;
    status: "loading" | "ready" | "error";
    error: string;
  } | null>(null);
  const peekRequestRef = useRef(0);
  const peekPanelRef = useRef<HTMLDivElement>(null);
  const peekCodeRef = useRef<HTMLDivElement>(null);
  const peekRevealedRef = useRef("");
  const lastEditorMouseRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const editorMetricsRef = useRef<{
    font: string; lineHeight: number; paddingTop: number;
    paddingLeft: number; charWidth: number; tabSize: number;
  } | null>(null);
  // Rename dialog, references/code-action/project-tool lists, and the
  // project-wide diagnostics list. All explicit-click surfaces.
  const [renameDialog, setRenameDialog] = useState<{
    name: string; oldName: string; line: number; character: number; busy: boolean;
    renameFile: boolean;
    preview: {
      newName: string; edit: LspWorkspaceEdit;
      texts: Record<string, string>; note: string;
      fileRename: { from: string; to: string } | null;
    } | null;
    error: string;
  } | null>(null);
  const [referencesList, setReferencesList] = useState<LspDefinition[] | null>(null);
  const [codeActionsList, setCodeActionsList] = useState<LspCodeAction[] | null>(null);
  const [codeActionBusy, setCodeActionBusy] = useState(false);
  const [projectDiagnosticsOpen, setProjectDiagnosticsOpen] = useState(false);
  const [projectToolsMenu, setProjectToolsMenu] = useState<ProjectToolInfo[] | null>(null);
  const [projectToolBusy, setProjectToolBusy] = useState(false);
  const [projectToolDiagnostics, setProjectToolDiagnostics] = useState<{
    label: string; diagnostics: LspDiagnostic[];
  } | null>(null);
  const lspRequestRef = useRef(0);
  const completionTimerRef = useRef(0);
  const completionSeqRef = useRef(0);
  const completionPopupRef = useRef<HTMLDivElement>(null);
  const [newBlockForm, setNewBlockForm] = useState<null | { name: string; kind: "function" | "data" | "class"; description: string; inputs: string; outputs: string }>(null);
  const [classInside, setClassInside] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState("");
  const [shortcutCapture, setShortcutCapture] = useState<ShortcutAction | "">("");
  const [titleSlide, setTitleSlide] = useState(0);
  const highlightRef = useRef<HTMLPreElement>(null);
  const prevCaretRef = useRef(0);
  // Real (unpadded) selection, so a spacer panel appearing can
  // restore the caret instead of the browser dropping it at EOF.
  const realSelectionRef = useRef({ start: 0, end: 0 });
  const annotationPanelRef = useRef<HTMLDivElement>(null);
  const syncStampRef = useRef(0);
  const runSyncStampRef = useRef(0);
  const applyingRunSyncRef = useRef(false);
  const autoFixStopRef = useRef(false);
  const autoFixRunningRef = useRef(false);
  // Ask mode: last error signature already prompted about.
  const autoFixAskRef = useRef("");
  const liveAutoFixRef = useRef("");
  // Route (method + path pattern) and time of the live error currently
  // annotated, so only a later success on that same route counts as
  // recovery — any other /api/ success must not clear it or the dedupe.
  const liveErrorRouteRef = useRef<{ route: string; at: number; blockId: string; file: string } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{ title: string; message: string } | null>(null);
  const confirmResolveRef = useRef<((yes: boolean) => void) | null>(null);
  function askYesNo(title: string, message: string): Promise<boolean> {
    return new Promise((resolve) => {
      confirmResolveRef.current?.(false);
      confirmResolveRef.current = resolve;
      setConfirmDialog({ title, message });
    });
  }
  function answerConfirm(yes: boolean) {
    setConfirmDialog(null);
    confirmResolveRef.current?.(yes);
    confirmResolveRef.current = null;
  }
  // Ask mode body capture: decision for the current running ports.
  const [captureAskDecision, setCaptureAskDecision] = useState<{ key: string; approved: boolean }>({ key: "", approved: false });
  const captureAskPromptRef = useRef("");
  const effectiveCaptureBodies = settings.automation.captureBodies === "on"
    || (settings.automation.captureBodies === "ask" && captureAskDecision.approved);
  const quotaStoppedRef = useRef(false);
  const chatBodyRef = useRef<HTMLDivElement>(null);
  const refreshedInstallIdsRef = useRef(new Set<number>());
  const chatEntriesRef = useRef<ChatEntry[]>([]);
  // Tool-event ids already applied (direct chat and the poll share this
  // set, so one edit never lights or reloads twice), job ids already
  // run, and the tool-events cursor (null until the baseline fetch).
  const seenToolEventIdsRef = useRef(new Set<string>());
  const handledJobIdsRef = useRef(new Set<string | number>());
  const jobRunningRef = useRef(false);
  const approvalPollBusyRef = useRef(false);
  const eventPollBusyRef = useRef(false);
  const eventCursorRef = useRef<number | null>(null);
  const agentPollRef = useRef({ approvals: async () => {}, jobs: async () => {}, events: async () => {} });
  // Unsaved editor drafts, keyed project::file::block (or ::whole / test path).
  // Selecting or deselecting never silently throws a draft away.
  const draftsRef = useRef(new Map<string, string>(
    (() => {
      try {
        return Object.entries(JSON.parse(localStorage.getItem("codecelot.drafts") ?? "{}") as Record<string, string>);
      } catch {
        return [];
      }
    })(),
  ));
  const stepRunRef = useRef<StepRun | null>(null);
  const stepCollectorRef = useRef<PerformanceCollector | null>(null);
  const runPanelKeyRef = useRef("");
  const toastTimerRef = useRef(0);
  const duplicateWarnedRef = useRef("");
  const stashDraftRef = useRef(() => {});

  const graphRef = useRef<HTMLDivElement>(null);
  // Latest external-caller layout for fitView (defined before the
  // layout memo); updated by an effect below.
  const externalLayoutRef = useRef<Record<string, { x: number; y: number }>>({});
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const consoleRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<
    | { kind: "box"; blockId: string; startX: number; startY: number; originX: number; originY: number }
    | { kind: "pan"; button: number; moved: boolean; deselectOnClick: boolean; startX: number; startY: number; originX: number; originY: number }
    | { kind: "slotResize"; slot: SlotId; startX: number; startY: number; originSize: number }
    | { kind: "group"; groupId: string; startX: number; startY: number; origins: Record<string, { x: number; y: number }> }
    | { kind: "external"; callerId: string; metaKey: string; moved: boolean; startX: number; startY: number; originX: number; originY: number }
    | { kind: "title"; startX: number; originSlide: number }
    | null
  >(null);

  const blocks = useMemo(
    () => (currentFile && /\.(js|jsx|ts|tsx|mjs|cjs|vue)$/.test(currentFile) ? parseBlocks(fileText, currentFile) : []),
    [currentFile, fileText],
  );
  const positions = useMemo(() => {
    const next: Record<string, { x: number; y: number }> = {};
    blocks.forEach((block, index) => {
      const saved = metadata.blocks[metaKey(currentFile, block.name)];
      next[block.id] = dragPositions[`${currentFile}::${block.id}`] ?? {
        x: saved?.x ?? 40 + (index % 3) * 340,
        y: saved?.y ?? 40 + Math.floor(index / 3) * 300,
      };
    });
    return next;
  }, [blocks, metadata, currentFile, dragPositions]);
  // observeBlockSize measures one graph box and keeps its size fresh
  // as content changes; wire anchors read these measured rects.
  const observeBlockSize = (key: string) => (element: HTMLElement | null) => {
    const observers = blockSizeObserversRef.current;
    if (!element) {
      observers.get(key)?.disconnect();
      observers.delete(key);
      return;
    }
    if (observers.has(key)) return;
    const measure = () => {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      if (!width || !height) return;
      setBlockSizes((previous) => {
        const old = previous[key];
        if (old && Math.abs(old.width - width) < 1 && Math.abs(old.height - height) < 1) return previous;
        return { ...previous, [key]: { width, height } };
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observers.set(key, observer);
  };
  const blockRect = (blockId: string) => {
    const position = positions[blockId] ?? { x: 40, y: 40 };
    const size = blockSizes[`${currentFile}::${blockId}`] ?? { width: 300, height: 180 };
    return { x: position.x, y: position.y, width: size.width, height: size.height };
  };
  // Matcher input for live lighting / real-input diagnosis: all source
  // files plus the open file's current blocks, never just runnable JS.
  const liveFiles = useMemo(
    () => buildLiveFiles(
      liveSourceFiles.length ? liveSourceFiles : projectFiles,
      currentFile ? { path: currentFile, text: fileText, blocks } : null,
    ),
    [liveSourceFiles, projectFiles, currentFile, fileText, blocks],
  );
  const liveBlocksConsidered = liveFiles.reduce((sum, entry) => sum + entry.blocks.length, 0);
  // lightToolBlocks flashes the blocks a read tool touched, same pulse as
  // live traffic, so the user sees where the agent looked.
  function lightToolBlocks(calls: ToolCall[]) {
    const at = Date.now();
    const hits: Record<string, LiveHit> = {};
    for (const call of calls) {
      const label = `tool: ${call.name || call.title}`;
      const ok = call.status !== "failed" && call.status !== "error";
      const refs = call.blocks?.length
        ? call.blocks
        : (call.files ?? call.locations ?? []).flatMap((file) =>
            (liveFiles.find((entry) => entry.file === file)?.blocks ?? [])
              .slice(0, 12)
              .map((block) => ({ file, name: block.name })));
      for (const ref of refs.slice(0, 40)) {
        const block = liveFiles.find((entry) => entry.file === ref.file)
          ?.blocks.find((entry) => entry.name === ref.name);
        if (block) hits[`${ref.file}::${block.id}`] = { at, label, ok };
      }
    }
    if (Object.keys(hits).length === 0) return;
    setLiveHits((previous) => ({ ...previous, ...hits }));
    window.setTimeout(() => {
      setLiveHits((previous) => {
        const next = { ...previous };
        for (const key of Object.keys(hits)) {
          if (next[key]?.at === at) delete next[key];
        }
        return next;
      });
    }, 3000);
  }
  currentFileRef.current = currentFile;
  const selectedBlock = blocks.find((block) => block.id === selectedBlockId) ?? null;
  const scopeName = selectedMember ? `${selectedMember.className}.${selectedMember.memberName}` : selectedBlock?.name ?? "";
  const isDirty = editorText !== savedEditorText;
  const showingTests = activeTab === "Unit tests" && testEditor !== null;
  const displayText = showingTests ? testEditor.text : editorText;
  const displayDirty = showingTests ? testEditor.text !== testEditor.saved : isDirty;
  // Language-server diagnostics for the open file, mapped onto blocks
  // for the graph. The first error also sandwiches in the editor when
  // no run/live/type annotation is already showing.
  const lspDiagnostics = lspDisplayed?.key === `${project}::${currentFile}`
    ? lspDisplayed.diagnostics : [];
  const eslintResult = eslintDisplayed?.key === `${project}::${currentFile}`
    ? eslintDisplayed.result : null;
  const eslintDiagnostics = eslintResult?.available ? eslintResult.diagnostics : [];
  // One merged list drives graph badges, the editor strip/annotation,
  // and status counts; each entry keeps its source label.
  const mergedDiagnostics = mergeDiagnostics(lspDiagnostics, eslintDiagnostics);
  const mergedCounts = diagnosticCounts(mergedDiagnostics);
  const projectCounts = projectDiagnosticCounts(lspStatus);
  const lspByBlock = diagnosticsByBlock(mergedDiagnostics, blocks);
  const firstLspError = mergedDiagnostics.find((entry) => entry.severity === 1);
  const lspAnnotation = firstLspError && currentFile
    ? {
        file: currentFile,
        blockName: blocks
          .filter((block) => firstLspError.line + 1 >= block.startLine && firstLspError.line + 1 <= block.endLine)
          .sort((left, right) => (left.endLine - left.startLine) - (right.endLine - right.startLine))[0]?.name ?? currentFile,
        message: `${firstLspError.message}${firstLspError.source ? ` (${firstLspError.source}${firstLspError.code ? ` ${firstLspError.code}` : ""})` : ""}`,
        line: firstLspError.line + 1,
      }
    : null;
  const shownAnnotation = errorAnnotation ?? lspAnnotation;
  // Error annotation position in the text currently shown. Block and member
  // views show a slice of the file, so the file line becomes relative.
  const annotationBlock = shownAnnotation
    ? blocks.find((block) => block.name === shownAnnotation.blockName || shownAnnotation.blockName.startsWith(`${block.name}.`))
    : undefined;
  const annotationMember = annotationBlock && shownAnnotation?.blockName.includes(".")
    ? annotationBlock.memberBlocks.find((member) => member.name === shownAnnotation.blockName.split(".").slice(1).join("."))
    : undefined;
  const annotationFileLine = shownAnnotation
    ? shownAnnotation.line ?? annotationMember?.startLine ?? annotationBlock?.startLine ?? -1
    : -1;
  const selectedMemberBlock = selectedMember
    ? selectedBlock?.memberBlocks.find((member) => member.name === selectedMember.memberName)
    : undefined;
  const annotationDisplayLine = (() => {
    if (!shownAnnotation || shownAnnotation.file !== currentFile || showingTests) return -1;
    // Range, not name: an error in loadFeed shows inside the Feed
    // component block that wraps the whole script. The component
    // block starts at its <script> tag line, which the helper accounts
    // for (file line 114, script at 74 -> display line 41).
    const slice = editorMode === "member" && selectedMemberBlock
      ? selectedMemberBlock
      : editorMode === "block" && selectedBlock ? selectedBlock : null;
    return annotationDisplayLineFor(annotationFileLine, slice, displayText.split("\n").length);
  })();
  const peekDisplayLine = (() => {
    if (!peekDefinition || peekDefinition.sourceFile !== currentFile || showingTests) return -1;
    const slice = editorMode === "member" && selectedMemberBlock
      ? selectedMemberBlock
      : editorMode === "block" && selectedBlock ? selectedBlock : null;
    return annotationDisplayLineFor(
      peekDefinition.sourceLine,
      slice,
      displayText.split("\n").length,
    );
  })();
  // Sandwiched panels in display order. On the same line the error
  // annotation sits first and the peek preview below it.
  const editorSpacerEntries = [
    ...(annotationDisplayLine > 0
      ? [{ kind: "annotation" as const, line: annotationDisplayLine, length: ANNOTATION_SPACER_LINES }]
      : []),
    ...(peekDisplayLine > 0
      ? [{ kind: "peek" as const, line: peekDisplayLine, length: PEEK_SPACER_LINES }]
      : []),
  ].sort((left, right) => left.line - right.line
    || (left.kind === "annotation" ? -1 : 1));
  const spacersForDisplayText = (text: string, includePeek = true) => editorSpacerEntries
    .filter((entry) => includePeek || entry.kind !== "peek")
    .map((entry) => spacerForLine(text, entry.line, entry.length));
  const editorSpacers = spacersForDisplayText(displayText);
  const paddedDisplayText = insertLineSpacers(displayText, editorSpacers);
  const spacerLinesBeforeLine = (line: number) => editorSpacerEntries
    .filter((entry) => entry.line < line)
    .reduce((sum, entry) => sum + entry.length, 0);
  const spacerLinesBeforePanel = (kind: "annotation" | "peek") => {
    let total = 0;
    for (const entry of editorSpacerEntries) {
      if (entry.kind === kind) return total;
      total += entry.length;
    }
    return total;
  };
  const sandwichedPanelTop = (kind: "annotation" | "peek", line: number, scrollTop: number) =>
    `calc(12px + ${line + spacerLinesBeforePanel(kind)} * 1.55em - ${scrollTop}px)`;
  // A spacer appearing/clearing above the viewport shifts the text
  // below it; compensate scroll so the view itself never moves.
  // Explicit debugger jumps set scroll themselves after this.
  const editorSpacerSignature = editorSpacerEntries
    .map((entry) => `${entry.kind}:${entry.line}:${entry.length}`)
    .join("|");
  const prevEditorSpacerEntriesRef = useRef<typeof editorSpacerEntries>([]);
  useEffect(() => {
    const previous = prevEditorSpacerEntriesRef.current;
    prevEditorSpacerEntriesRef.current = editorSpacerEntries;
    const area = editorRef.current;
    if (!area) return;
    const lineHeight = 20;
    const topPaddedLine = Math.floor(area.scrollTop / lineHeight) + 1;
    let realTopLine = topPaddedLine;
    for (const entry of previous) {
      if (entry.line < realTopLine) realTopLine -= entry.length;
    }
    const before = (entries: typeof editorSpacerEntries) => entries
      .filter((entry) => entry.line < realTopLine)
      .reduce((sum, entry) => sum + entry.length, 0);
    const delta = before(editorSpacerEntries) - before(previous);
    if (delta) area.scrollTop = Math.max(0, area.scrollTop + delta * lineHeight);
    // The padded value changed under the caret (error/peek panel
    // appeared or cleared): put the selection back where it was in
    // real coordinates. Without this the browser moves the caret
    // to the end of the file while the user is mid-typing.
    if (document.activeElement === area) {
      const { start, end } = realSelectionRef.current;
      area.selectionStart = realOffsetToPadded(
        Math.min(start, displayText.length), editorSpacers);
      area.selectionEnd = realOffsetToPadded(
        Math.min(end, displayText.length), editorSpacers);
      prevCaretRef.current = area.selectionStart;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorSpacerSignature]);
  // Typing in a code file while an error spacer is present rewrites
  // the padded textarea value on every keystroke; the browser drops
  // the caret at EOF and the onChange rAF restore can run before
  // React commits that value, so the commit teleports it again.
  // Restore in a layout effect, after the commit: only when the
  // padded value actually changed, a spacer is involved, and the
  // caret sits at EOF while the tracked real selection does not.
  const prevPaddedDisplayTextRef = useRef(paddedDisplayText);
  useLayoutEffect(() => {
    const changed = prevPaddedDisplayTextRef.current !== paddedDisplayText;
    prevPaddedDisplayTextRef.current = paddedDisplayText;
    if (!changed || editorSpacers.length === 0) return;
    const area = editorRef.current;
    if (!area || document.activeElement !== area) return;
    const { start, end } = realSelectionRef.current;
    if (start >= displayText.length) return;
    if (area.selectionStart !== area.value.length
      || area.selectionEnd !== area.value.length) return;
    area.selectionStart = realOffsetToPadded(
      Math.min(start, displayText.length), editorSpacers);
    area.selectionEnd = realOffsetToPadded(
      Math.min(end, displayText.length), editorSpacers);
    prevCaretRef.current = area.selectionStart;
  });
  // Editing, switching file/view, or turning the language server off
  // makes a peek preview stale; close it instead of showing old code.
  const peekViewKey = `${editorMode}:${selectedBlock?.id ?? ""}:${selectedMember ? `${selectedMember.className}.${selectedMember.memberName}` : ""}`;
  useEffect(() => {
    if (!peekDefinition) return;
    if (
      peekDefinition.sourceFile !== currentFile
      || peekDefinition.sourceText !== displayText
      || peekDefinition.sourceView !== peekViewKey
      || showingTests
      || !settings.languageServer
    ) {
      peekRequestRef.current += 1;
      setPeekDefinition(null);
    }
  }, [peekDefinition, currentFile, displayText, peekViewKey, showingTests, settings.languageServer]);
  useEffect(() => {
    setPeekHover(null);
  }, [currentFile, displayText, showingTests]);
  const visibleEntries = entries.filter((entry) => !entry.path.startsWith(".codecelot") && !isGeneratedPath(entry.path) && !(entry.kind === "folder" && isGeneratedPath(`${entry.path}/x`)));
  const allFiles = visibleEntries.filter((entry) => entry.kind === "file");
  const tree = useMemo(() => {
    const query = treeSearch.trim().toLowerCase();
    const filtered = query
      ? visibleEntries.filter((entry) => {
          if (entry.path.toLowerCase().includes(query)) return true;
          const file = projectFiles.find((candidate) => candidate.path === entry.path);
          return file ? parseBlocks(file.text, file.path).some((block) => block.name.toLowerCase().includes(query) || block.kind.includes(query)) : false;
        })
      : visibleEntries;
    return buildTree(filtered);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, treeSearch, projectFiles]);

  const log = useCallback((line: string) => {
    const kept = truncateDisplayText(line);
    setConsoleLines((previous) => [...previous.slice(-199), kept]);
    setNotice(kept);
  }, []);
  const consoleSink = useCallback((line: string) => {
    setConsoleLines((previous) => [...previous.slice(-199), truncateDisplayText(line)]);
  }, []);

  // refreshUsageSummary loads today's ledger totals and active model
  // cooldowns for Settings. "Today" is the browser's local day.
  const refreshUsageSummary = useCallback(async () => {
    try {
      const now = new Date();
      const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const summary = await apiJson<UsageSummary>(
        `/api/agent/usage?date=${date}&tzOffsetMinutes=${now.getTimezoneOffset()}`,
      );
      setUsageSummary(summary);
      setUsageNote("");
    } catch (error) {
      setUsageNote(error instanceof Error ? error.message : "usage unavailable");
    }
  }, []);
  const refreshQuotas = useCallback(async () => {
    try {
      const data = await apiJson<QuotaData>(`/api/agent/quotas?tzOffsetMinutes=${new Date().getTimezoneOffset()}`);
      setQuotaData(data);
      setQuotaNote("");
    } catch (error) {
      setQuotaNote(error instanceof Error ? error.message : "quotas unavailable");
    }
  }, []);
  useEffect(() => {
    if (settingsModalOpen) {
      void refreshUsageSummary();
      void refreshQuotas();
      if (settingsTab === "Agent") void refreshPermissions();
    }
    // refreshPermissions is a plain function declaration below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsModalOpen, settingsTab, refreshUsageSummary, refreshQuotas]);

  // Persist settings and (when allowed) the session.
  useEffect(() => {
    localStorage.setItem("codecelot.settings", JSON.stringify(settings));
  }, [settings]);
  useEffect(() => {
    if (!singleView) localStorage.setItem("codecelot.layout", JSON.stringify(layout));
  }, [layout, singleView]);
  // A popped-out view announces its close; the window handle poll is the
  // fallback when that message never arrives. Either way it returns home.
  useEffect(() => {
    if (singleView) {
      const channel = "BroadcastChannel" in window ? new BroadcastChannel("codecelot-popout") : null;
      const announce = () => channel?.postMessage({ type: "closed", view: singleView });
      window.addEventListener("beforeunload", announce);
      return () => { window.removeEventListener("beforeunload", announce); channel?.close(); };
    }
    const channel = "BroadcastChannel" in window ? new BroadcastChannel("codecelot-popout") : null;
    if (channel) {
      channel.onmessage = (event) => {
        const view = (event.data as { view?: string })?.view as ViewId | undefined;
        if (view && viewIds.includes(view)) {
          delete popOutWindowsRef.current[view];
          setLayout((previous) => (previous.poppedOut.includes(view) ? returnView(previous, view) : previous));
        }
      };
    }
    const timer = window.setInterval(() => {
      for (const view of viewIds) {
        const handle = popOutWindowsRef.current[view];
        if (handle?.closed) {
          delete popOutWindowsRef.current[view];
          setLayout((previous) => (previous.poppedOut.includes(view) ? returnView(previous, view) : previous));
        }
      }
    }, 700);
    return () => { window.clearInterval(timer); channel?.close(); };
  }, [singleView]);
  useEffect(() => {
    if (settings.rememberSession && project) {
      localStorage.setItem(
        "codecelot.session",
        JSON.stringify({ project, file: currentFile, tab: activeTab, zoom, panX: pan.x, panY: pan.y }),
      );
    }
  }, [settings.rememberSession, project, currentFile, activeTab, zoom, pan]);

  // Persist open tabs per project so reopening restores the same set.
  useEffect(() => {
    if (!project || tabsProject !== project) return;
    localStorage.setItem(
      `codecelot.openTabs.${project}`,
      JSON.stringify({ tabs: openTabs, active: currentFile }),
    );
  }, [project, tabsProject, openTabs, currentFile]);

  // Persist tree expand/collapse per project; the project guard stops a
  // project switch from writing one project's choices over another's.
  useEffect(() => {
    if (!project || treeExpansionProject !== project) return;
    localStorage.setItem(`codecelot.treeExpansion.${project}`, JSON.stringify(treeExpansion));
  }, [project, treeExpansionProject, treeExpansion]);

  // Editing pins the preview tab and marks the file dirty; saving or
  // undoing back to the saved text clears the dot when no draft remains.
  useEffect(() => {
    if (!currentFile) return;
    if (isDirty) {
      setOpenTabs((previous) => pinFileTab(previous, currentFile));
      setDirtyFiles((previous) => (previous.includes(currentFile) ? previous : [...previous, currentFile]));
    } else {
      const draftPrefix = `${project}::${currentFile}::`;
      const hasDraft = [...draftsRef.current.keys()].some((key) => key.startsWith(draftPrefix));
      if (!hasDraft) {
        setDirtyFiles((previous) => previous.filter((path) => path !== currentFile));
      }
    }
  }, [currentFile, isDirty, project]);

  // Persist chat per project; pop-out windows pick it up via storage events.
  useEffect(() => {
    if (!project) return;
    localStorage.setItem(`codecelot.chat.${project}`, JSON.stringify(chatEntries.slice(-100)));
  }, [project, chatEntries]);
  useEffect(() => {
    function onChatStorage(event: StorageEvent) {
      if (!project || event.key !== `codecelot.chat.${project}` || !event.newValue) return;
      try {
        const parsed = JSON.parse(event.newValue) as ChatEntry[];
        const entries = (Array.isArray(parsed) ? parsed : []).map((entry) =>
          entry.role === "user" ? withChatDisplayText(entry) : entry);
        if (JSON.stringify(entries) !== JSON.stringify(chatEntriesRef.current)) {
          chatEntriesRef.current = entries;
          setChatEntries(entries);
        }
      } catch {
        // Ignore malformed chat payloads from other windows.
      }
    }
    window.addEventListener("storage", onChatStorage);
    return () => window.removeEventListener("storage", onChatStorage);
  }, [project]);
  useEffect(() => {
    if (project) localStorage.setItem(`codecelot.chatDraft.${project}`, chatDraft);
  }, [project, chatDraft]);
  // Discord agent turns land in the shared server chat log; poll and
  // merge unseen entries so this editor shows that conversation too.
  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    async function pollSharedChat() {
      try {
        const response = await fetch(`/api/chat-log?project=${encodeURIComponent(project)}`);
        if (!response.ok || cancelled) return;
        const data = (await response.json()) as {
          entries?: { id: string; role: "user" | "assistant"; text: string; source: string }[];
        };
        const seen = new Set(chatEntriesRef.current.map((entry) => entry.sharedId).filter(Boolean));
        const fresh = (data.entries ?? [])
          .filter((entry) => entry.id && !seen.has(entry.id))
          .map((entry) => ({
            role: entry.role,
            text: entry.text,
            displayText: entry.role === "user" ? `[Discord] ${entry.text}` : undefined,
            sharedId: entry.id,
            source: entry.source,
          } satisfies ChatEntry));
        if (fresh.length > 0 && !cancelled) {
          chatEntriesRef.current = [...chatEntriesRef.current, ...fresh].slice(-100);
          setChatEntries(chatEntriesRef.current);
        }
      } catch {
        // Shared log is best-effort; local chat keeps working.
      }
    }
    void pollSharedChat();
    const timer = window.setInterval(() => void pollSharedChat(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [project]);

  // Chat opens at the latest message and follows new ones.
  useEffect(() => {
    if (activeTab !== "Chat with your agent") return;
    const body = chatBodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [activeTab, chatEntries, chatBusy]);

  // Duplicate block names: warn once per change, never silently later-win.
  useEffect(() => {
    const duplicates = duplicateBlocks(projectFiles);
    const signature = duplicates.map((entry) => `${entry.name}:${entry.files.join(",")}`).join("|");
    if (signature && signature !== duplicateWarnedRef.current) {
      duplicateWarnedRef.current = signature;
      for (const entry of duplicates) {
        log(`Warning: block ${entry.name} is declared in ${entry.files.join(" and ")}. Runs use the later one (${entry.files[entry.files.length - 1]}). Rename one to be sure.`);
      }
    }
    if (!signature) duplicateWarnedRef.current = "";
  }, [projectFiles, log]);

  // Pop-out windows sync project/file/tab through localStorage events.
  useEffect(() => {
    if (!project) return;
    const stamp = Date.now();
    syncStampRef.current = stamp;
    localStorage.setItem("codecelot.sync", JSON.stringify({ project, file: currentFile, tab: activeTab, stamp }));
  }, [project, currentFile, activeTab]);
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key !== "codecelot.sync" || !event.newValue) return;
      try {
        const sync = JSON.parse(event.newValue) as { project: string; file: string; tab: InspectorTab; stamp: number };
        if (sync.stamp <= syncStampRef.current) return;
        syncStampRef.current = sync.stamp;
        setActiveTab(normalizeInspectorTab(sync.tab));
        if (sync.project && sync.project !== project) {
          void openProject(sync.project, sync.file).catch(() => {});
        } else if (sync.file && sync.file !== currentFile && !isDirty) {
          void openFile(project, sync.file, "preview").catch(() => {});
        }
      } catch {
        // Ignore malformed sync payloads from other windows.
      }
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  });


  // Pop-out run-state sync: results, step, Debugger, console follow the
  // window that ran them, through localStorage. Stamp + applying guard
  // stop echo loops; outputs are JSON-safe copies.
  useEffect(() => {
    if (!project || applyingRunSyncRef.current) return;
    const stamp = Date.now();
    runSyncStampRef.current = stamp;
    const safe = (value: unknown) => {
      try { return JSON.parse(JSON.stringify(value ?? null)) as unknown; } catch { return null; }
    };
    localStorage.setItem(`codecelot.runState.${project}`, JSON.stringify({
      stamp,
      blockResults: safe(blockResults),
      failedBlockId,
      testResults: safe(testResults.map((result) => ({ ...result, test: { ...result.test, run: undefined } }))),
      ruleResults: safe(ruleResults),
      stepState,
      previewTodos,
      previewError,
      previewOutput,
      errorAnnotation,
      consoleLines: consoleLines.slice(-50),
    }));
  }, [project, blockResults, failedBlockId, testResults, ruleResults, stepState, previewTodos, previewError, previewOutput, errorAnnotation, consoleLines]);
  useEffect(() => {
    function onRunStorage(event: StorageEvent) {
      if (!project || event.key !== `codecelot.runState.${project}` || !event.newValue) return;
      try {
        const state = JSON.parse(event.newValue) as Record<string, unknown> & { stamp: number };
        if (!state.stamp || state.stamp <= runSyncStampRef.current) return;
        runSyncStampRef.current = state.stamp;
        applyingRunSyncRef.current = true;
        setBlockResults((state.blockResults as Record<string, RunResult>) ?? {});
        setFailedBlockId((state.failedBlockId as string) ?? "");
        setTestResults((state.testResults as TestResult[]) ?? []);
        setRuleResults((state.ruleResults as RuleResult[]) ?? []);
        setStepState((state.stepState as { index: number; total: number; currentId: string } | null) ?? null);
        setPreviewTodos((state.previewTodos as { id: number; title: string; done: boolean }[]) ?? []);
        setPreviewError((state.previewError as { block: string; message: string; stack: string } | null) ?? null);
        setPreviewOutput((state.previewOutput as string) ?? "");
        setErrorAnnotation((state.errorAnnotation as { file: string; blockName: string; message: string; line?: number; source?: "live" | "type" | "run" } | null) ?? null);
        if (Array.isArray(state.consoleLines)) setConsoleLines((state.consoleLines as string[]).map((line) => truncateDisplayText(String(line))));
        requestAnimationFrame(() => { applyingRunSyncRef.current = false; });
      } catch {
        applyingRunSyncRef.current = false;
      }
    }
    window.addEventListener("storage", onRunStorage);
    return () => window.removeEventListener("storage", onRunStorage);
  }, [project]);

  const loadEntries = useCallback(async (projectName: string) => {
    const result = await apiJson<{ entries: FileEntry[]; nodeModulesDirs?: string[] }>(
      `/api/files?project=${encodeURIComponent(projectName)}`,
    );
    setEntries(result.entries);
    setNodeModulesDirs(result.nodeModulesDirs ?? []);
    return result.entries;
  }, []);

  // loadProjectFiles reads every source file: runnable JS for the
  // runner (projectFiles, returned), plus Vue/TS/etc. kept separately
  // for live-traffic matching (liveSourceFiles).
  const loadLanguageConfigs = useCallback(async (projectName: string) => {
    try {
      const result = await apiJson<{ configs: DetectedConfig[] }>(
        `/api/language?project=${encodeURIComponent(projectName)}`,
      );
      setLanguageConfigs(result.configs ?? []);
    } catch {
      setLanguageConfigs([]);
    }
  }, []);

  // fetchProjectFiles reads every source file once and splits it into
  // the sets callers need: runnable JS for the runner, live-matching
  // sources, and all code files for project static rules. State is
  // updated here; the returned sets are fresh even before it lands.
  const fetchProjectFiles = useCallback(async (projectName: string, knownEntries?: FileEntry[]) => {
    void loadLanguageConfigs(projectName);
    const entriesToUse = knownEntries ?? (await loadEntries(projectName));
    const sources = entriesToUse.filter(
      (entry) => entry.kind === "file" && (isLiveSourcePath(entry.path) || isRuleSourcePath(entry.path)),
    );
    // Bounded batches: firing one request per source file at once
    // froze the page on larger projects.
    const fetched: (ProjectFile | null)[] = [];
    for (let start = 0; start < sources.length; start += 16) {
      fetched.push(...await Promise.all(sources.slice(start, start + 16).map(async (entry) => {
        const response = await fetch(
          `/api/file?project=${encodeURIComponent(projectName)}&path=${encodeURIComponent(entry.path)}`,
        );
        return response.ok ? { path: entry.path, text: await response.text() } : null;
      })));
    }
    const allSources = fetched.filter((file): file is ProjectFile => file !== null);
    const liveSources = allSources.filter((file) => isLiveSourcePath(file.path));
    const ruleSources = allSources.filter((file) => isRuleSourcePath(file.path));
    const loaded = allSources.filter((file) => /\.(js|mjs|cjs)$/.test(file.path));
    setLiveSourceFiles(liveSources);
    setSourceFiles(ruleSources);
    setProjectFiles(loaded);
    return { runnable: loaded, liveSources, sources: ruleSources };
  }, [loadEntries, loadLanguageConfigs]);

  const loadProjectFiles = useCallback(async (projectName: string, knownEntries?: FileEntry[]) => {
    const { runnable } = await fetchProjectFiles(projectName, knownEntries);
    return runnable;
  }, [fetchProjectFiles]);

  const loadMetadata = useCallback(async (projectName: string): Promise<ProjectMeta> => {
    try {
      const response = await fetch(
        `/api/file?project=${encodeURIComponent(projectName)}&path=${encodeURIComponent(".codecelot/project.json")}`,
      );
      if (!response.ok) {
        const empty = emptyMeta();
        metadataRef.current = empty;
        setMetadata(empty);
        return empty;
      }
      const parsed = JSON.parse(await response.text()) as Partial<ProjectMeta>;
      const loaded: ProjectMeta = {
        blocks: parsed.blocks ?? {},
        blockRules: parsed.blockRules ?? {},
        projectRules: parsed.projectRules ?? [],
        performance: normalizePerformance(parsed.performance),
        groups: parsed.groups ?? [],
        nativeTestSuite: parsed.nativeTestSuite ? sanitizeNativeChoice(parsed.nativeTestSuite) : undefined,
      };
      metadataRef.current = loaded;
      setMetadata(loaded);
      return loaded;
    } catch {
      const empty = emptyMeta();
      metadataRef.current = empty;
      setMetadata(empty);
      log("Metadata file .codecelot/project.json could not be read; treating it as empty.");
      return empty;
    }
  }, [log]);

  // saveMetadata writes project.json and reads it back before the UI
  // may call anything saved/applied. A failed write keeps old state.
  const saveMetadata = useCallback(
    async (next: ProjectMeta): Promise<boolean> => {
      if (!project) return false;
      const body = JSON.stringify(next, null, 2);
      try {
        await apiJson(
          `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(".codecelot/project.json")}`,
          { method: "PUT", body },
        );
        const verify = await fetch(
          `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(".codecelot/project.json")}`,
        );
        if (!verify.ok || await verify.text() !== body) {
          throw new Error("metadata was not verified in .codecelot/project.json after writing");
        }
      } catch (error) {
        log(error instanceof Error ? error.message : "could not save metadata");
        return false;
      }
      metadataRef.current = next;
      setMetadata(next);
      return true;
    },
    [project, log],
  );

  // Effective editor rules for one file: project configs (EditorConfig,
  // tsconfig, VS Code settings) layered over Codecelot's own lint
  // settings, unless the user turned honouring them off.
  const effectiveForFile = useCallback(
    (filePath: string) => effectiveEditorSettings(
      languageConfigs, filePath, settings.lint, settings.honourProjectConfigs,
    ),
    [languageConfigs, settings.lint, settings.honourProjectConfigs],
  );

  // --- Language server (LSP in the agent container) ---
  // The server always sees the whole file: block/member views splice
  // their slice back into the file text, unsaved edits included.
  const lspSlice = editorMode === "member" && selectedMemberBlock
    ? selectedMemberBlock
    : editorMode === "block" && selectedBlock ? selectedBlock : null;
  const lspWholeText = lspSlice
    ? fileText.slice(0, lspSlice.startOffset) + editorText + fileText.slice(lspSlice.endOffset)
    : editorText;
  const projectPaths = entries.map((entry) => entry.path);
  const resolvedLanguage = resolveLanguage(
    settings.languageSettings, project, currentFile, projectPaths,
  );
  const lspEnabled = settings.languageServer && Boolean(project) && Boolean(currentFile)
    && Boolean(resolvedLanguage.language) && !showingTests;

  const lspCall = useCallback(async (body: Record<string, unknown>): Promise<LspStatus | null> => {
    try {
      return await apiJson<LspStatus>("/api/agent/lsp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...body,
          language: body.language ?? resolvedLanguage.language?.id ?? "",
        }),
      });
    } catch (error) {
      // Agent container down is the common case; say so plainly in the
      // editor strip instead of failing silently.
      return {
        available: false, kind: "", diagnostics: [],
        note: error instanceof Error ? error.message : "language server unavailable",
      };
    }
  }, [resolvedLanguage.language?.id]);

  // Diagnostics refresh only after typing goes idle (or on save in
  // save mode). While dirty, the displayed diagnostics stay frozen:
  // no new error highlights, annotation panels, or graph badges
  // interrupt unfinished code. Clean text (open/save) syncs promptly,
  // then polls because servers publish diagnostics asynchronously.
  const lspWholeTextRef = useRef("");
  lspWholeTextRef.current = lspWholeText;
  // Completion popup + dirty mirrors for the diagnostics hold: while
  // the popup is open on unsaved text, diagnostics stay frozen even
  // when a poll answer lands mid-popup.
  const completionOpenRef = useRef(false);
  completionOpenRef.current = Boolean(completion);
  const isDirtyRef = useRef(false);
  isDirtyRef.current = isDirty;
  // buildLspDocuments is the whole project document set for multi-file
  // diagnostics: loaded source files, whole-file unsaved drafts, and
  // the open file's current text on top.
  const buildLspDocuments = useCallback((): { path: string; text: string; language: string }[] => {
    const byPath = new Map<string, string>();
    for (const file of [...liveSourceFiles, ...sourceFiles]) {
      if (resolveLanguage(settings.languageSettings, project, file.path, projectPaths).language) {
        byPath.set(file.path, file.text);
      }
    }
    const prefix = `${project}::`;
    for (const [key, text] of draftsRef.current) {
      if (!key.startsWith(prefix) || !key.endsWith("::whole")) continue;
      const path = key.slice(prefix.length, -"::whole".length);
      if (resolveLanguage(settings.languageSettings, project, path, projectPaths).language) {
        byPath.set(path, text);
      }
    }
    if (currentFile && resolvedLanguage.language) {
      byPath.set(currentFile, lspWholeTextRef.current);
    }
    return [...byPath.entries()].map(([path, text]) => ({
      path, text,
      language: resolveLanguage(settings.languageSettings, project, path, projectPaths).language?.id ?? "",
    }));
  }, [liveSourceFiles, sourceFiles, project, currentFile,
    settings.languageSettings, resolvedLanguage.language, entries]);
  const buildLspDocumentsRef = useRef(buildLspDocuments);
  buildLspDocumentsRef.current = buildLspDocuments;
  useEffect(() => {
    if (!lspEnabled) {
      setLspStatus(null);
      setLspDisplayed(null);
      setLspDiagnosticsPaused(false);
      setCompletion(null);
      setHoverText("");
      return;
    }
    const key = `${project}::${currentFile}`;
    const incomplete = isDirty && incompleteTemplateAtCaret(
      lspWholeText, realSelectionRef.current.start, currentFile);
    const delay = diagnosticsSyncDelay(
      settings.languageDiagnosticsMode, isDirty, settings.languageDiagnosticsDelayMs,
      Boolean(completion) || incomplete,
    );
    if (delay < 0) {
      // Save mode, completion open, or a half-typed template
      // construct on dirty text:
      // displayed diagnostics stay frozen until save / popup close.
      setLspDiagnosticsPaused(true);
      return;
    }
    setLspDiagnosticsPaused(isDirty);
    const requestId = ++lspRequestRef.current;
    const syncedText = lspWholeText;
    let poll = 0;
    const accept = (status: LspStatus | null) => {
      if (!status || lspRequestRef.current !== requestId) return;
      if (lspWholeTextRef.current !== syncedText) return;
      if (completionOpenRef.current && isDirtyRef.current) return;
      if (isDirtyRef.current && incompleteTemplateAtCaret(
        syncedText, realSelectionRef.current.start, currentFile)) return;
      setLspStatus((previous) => previous
        && previous.available === status.available
        && previous.server === status.server
        && previous.note === status.note
        && previous.documentsNote === status.documentsNote
        && JSON.stringify(previous.diagnostics) === JSON.stringify(status.diagnostics)
        && JSON.stringify(previous.projectDiagnostics ?? [])
          === JSON.stringify(status.projectDiagnostics ?? [])
        ? previous : status);
      setLspDisplayed((previous) => previous?.key === key
        && JSON.stringify(previous.diagnostics) === JSON.stringify(status.diagnostics ?? [])
        ? previous : { key, diagnostics: status.diagnostics ?? [] });
      setLspDiagnosticsPaused(false);
    };
    const timer = window.setTimeout(() => {
      void lspCall({
        action: "documents", project, path: currentFile, text: syncedText,
        documents: buildLspDocumentsRef.current(), completeDocuments: true,
      }).then(accept);
      poll = window.setInterval(() => {
        if (lspWholeTextRef.current !== syncedText) return;
        void lspCall({ action: "diagnostics", project, path: currentFile }).then(accept);
      }, 3000);
    }, delay);
    return () => { window.clearTimeout(timer); window.clearInterval(poll); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lspEnabled, project, currentFile, lspWholeText, isDirty, Boolean(completion),
    settings.languageDiagnosticsMode, settings.languageDiagnosticsDelayMs, lspCall,
    resolvedLanguage.language?.id, resolvedLanguage.source]);

  // --- Project ESLint (agent container) ---
  // Same timing rule as language diagnostics: refresh after typing
  // pauses, or on save in save mode; frozen while typing. The fix
  // action is explicit (button) or opt-in on save, never automatic.
  const eslintEnabledForFile = settings.eslintEnabled && Boolean(project) && Boolean(currentFile)
    && eslintFileSupported(currentFile) && !showingTests;
  const eslintCall = useCallback(async (
    path: string, text: string, fix: boolean,
  ): Promise<EslintResult> => {
    try {
      const body = await apiJson<unknown>("/api/agent/eslint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, path, text, fix }),
      });
      return normalizeEslintResult(body);
    } catch (error) {
      return {
        available: false, diagnostics: [], fixableCount: 0,
        reason: `ESLint unavailable: ${error instanceof Error ? error.message : "agent container not running"}`,
      };
    }
  }, [project]);
  useEffect(() => {
    if (!eslintEnabledForFile) {
      setEslintDisplayed(null);
      return;
    }
    const key = `${project}::${currentFile}`;
    const delay = diagnosticsSyncDelay(
      settings.languageDiagnosticsMode, isDirty, settings.languageDiagnosticsDelayMs,
      Boolean(completion),
    );
    if (delay < 0) return; // save mode / completion open: keep the last result
    const requestId = ++eslintRequestRef.current;
    const syncedText = lspWholeText;
    const timer = window.setTimeout(() => {
      void eslintCall(currentFile, syncedText, false).then((result) => {
        if (eslintRequestRef.current !== requestId) return;
        if (lspWholeTextRef.current !== syncedText) return;
        if (completionOpenRef.current && isDirtyRef.current) return;
        setEslintDisplayed({ key, result });
      });
    }, delay);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eslintEnabledForFile, project, currentFile, lspWholeText, isDirty, Boolean(completion),
    settings.languageDiagnosticsMode, settings.languageDiagnosticsDelayMs, eslintCall]);

  // applyEslintFix is the explicit Fix button: ask ESLint for the
  // fixed whole file, splice the shown slice back out of it, keep
  // scroll and caret. The edit stays unsaved until Save.
  const applyEslintFix = async () => {
    if (!project || !currentFile || eslintBusy) return;
    setEslintBusy(true);
    try {
      const result = await eslintCall(currentFile, lspWholeText, true);
      setEslintDisplayed({ key: `${project}::${currentFile}`, result });
      if (!result.available) {
        log(result.reason ?? "ESLint unavailable.");
        return;
      }
      if (result.fixedText === undefined || result.fixedText === lspWholeText) {
        log(`ESLint found nothing it can fix automatically in ${currentFile}.`);
        return;
      }
      const fixed = result.fixedText;
      const savedScrollTop = editorRef.current?.scrollTop ?? 0;
      const caret = editorRef.current?.selectionStart ?? 0;
      setFileText(fixed);
      if (editorMode === "whole") {
        setEditorText(fixed);
      } else if (editorMode === "block" && selectedBlock) {
        const candidate = parseBlocks(fixed, currentFile)
          .filter((entry) => entry.name === selectedBlock.name && entry.kind === selectedBlock.kind)
          .sort((left, right) =>
            Math.abs(left.startOffset - selectedBlock.startOffset)
            - Math.abs(right.startOffset - selectedBlock.startOffset))[0];
        if (candidate) setEditorText(candidate.code);
      } else if (editorMode === "member" && selectedBlock && selectedMember) {
        const owner = parseBlocks(fixed, currentFile)
          .find((entry) => entry.name === selectedBlock.name && entry.kind === selectedBlock.kind);
        const member = owner?.memberBlocks.find((entry) => entry.name === selectedMember.memberName);
        if (member) setEditorText(member.code);
      }
      requestAnimationFrame(() => {
        const area = editorRef.current;
        if (!area) return;
        const clamped = Math.max(0, Math.min(caret, area.value.length));
        area.selectionStart = clamped;
        area.selectionEnd = clamped;
        area.scrollTop = savedScrollTop;
      });
      log(`ESLint fixes applied to ${currentFile} (unsaved). Save to keep them.`);
    } finally {
      setEslintBusy(false);
    }
  };

  // Completion dismissal: Escape anywhere, or a click outside the
  // popup (including back into the editor), closes it.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!completionPopupRef.current?.contains(event.target as Node)) {
        window.clearTimeout(completionTimerRef.current);
        completionSeqRef.current += 1;
        setCompletion(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (completion && event.key === "Escape") { event.preventDefault(); setCompletion(null); }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [completion]);

  // lspPositionAtCaret maps the editor caret (display slice) to a
  // whole-file LSP position.
  function lspPositionAtCaret() {
    const area = editorRef.current;
    const caret = area
      ? paddedOffsetToReal(area.selectionStart, editorSpacers)
      : 0;
    const wholeOffset = (lspSlice?.startOffset ?? 0) + caret;
    return { caret, wholeOffset, ...offsetToPosition(lspWholeText, wholeOffset) };
  }

  // completionAnchorAt places the popup above the caret line, using
  // the textarea's scroll and size. Spacer lines above the caret
  // count, so the popup tracks the visible line.
  function completionAnchorAt(display: string, caret: number) {
    const area = editorRef.current;
    const caretLineNumber = display.slice(0, caret).split("\n").length;
    // Measure the real editor font: line height, padding, and the
    // caret line's rendered width (tabs expanded to tab stops), so
    // the popup sits at the caret in any font/zoom, not a guess.
    let metrics: {
      lineHeight?: number; paddingTop?: number; paddingLeft?: number;
      charWidth?: number; lineTextWidth?: number; tabSize?: number;
    } = {};
    if (area) {
      const style = window.getComputedStyle(area);
      const fontSize = Number.parseFloat(style.fontSize) || 13;
      const lineHeight = style.lineHeight.endsWith("px")
        ? Number.parseFloat(style.lineHeight)
        : fontSize * (Number.parseFloat(style.lineHeight) || 1.55);
      const tabSize = Number.parseInt(style.tabSize, 10) || 4;
      const canvas = document.createElement("canvas").getContext("2d");
      let lineTextWidth: number | undefined;
      let charWidth: number | undefined;
      if (canvas) {
        canvas.font = style.font || `${fontSize}px monospace`;
        charWidth = canvas.measureText("M").width;
        const before = display.slice(0, Math.max(0, caret));
        const lineText = before.slice(before.lastIndexOf("\n") + 1);
        let expanded = "";
        let column = 0;
        for (const character of lineText) {
          if (character === "\t") {
            const spaces = tabSize - (column % tabSize);
            expanded += " ".repeat(spaces);
            column += spaces;
          } else {
            expanded += character;
            column += 1;
          }
        }
        lineTextWidth = canvas.measureText(expanded).width;
      }
      metrics = {
        lineHeight,
        paddingTop: Number.parseFloat(style.paddingTop) || 12,
        paddingLeft: Number.parseFloat(style.paddingLeft) || 14,
        charWidth,
        lineTextWidth,
        tabSize,
      };
    }
    return completionPopupPosition({
      text: display,
      caret,
      scrollTop: area?.scrollTop ?? 0,
      scrollLeft: area?.scrollLeft ?? 0,
      width: area?.clientWidth ?? 640,
      height: area?.clientHeight ?? 480,
      spacerLines: spacerLinesBeforeLine(caretLineNumber),
      ...metrics,
    });
  }

  // Keep the completion popup glued to the caret on window resize;
  // scroll, caret moves, and typing update it in their handlers.
  useEffect(() => {
    if (!completion) return;
    const onResize = () => {
      const area = editorRef.current;
      if (!area) return;
      const caret = paddedOffsetToReal(area.selectionStart, editorSpacers);
      setCompletion((previous) => previous
        ? { ...previous, anchor: completionAnchorAt(editorText, caret) }
        : previous);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(completion), editorText, editorSpacerSignature]);

  async function requestCompletion(triggerCharacter = "", typed?: { displayText: string; caret: number }) {
    if (!lspEnabled) {
      log(lspStatus?.note || "Language server is off or unavailable for this file. Settings ▸ Language support has the toggle; the agent container must be running.");
      return;
    }
    const seq = ++completionSeqRef.current;
    const display = typed?.displayText ?? editorText;
    const caret = typed?.caret ?? lspPositionAtCaret().caret;
    const wholeText = lspSlice
      ? fileText.slice(0, lspSlice.startOffset) + display + fileText.slice(lspSlice.endOffset)
      : display;
    const { line, character } = offsetToPosition(wholeText, (lspSlice?.startOffset ?? 0) + caret);
    const status = await lspCall({
      action: "completion", project, path: currentFile, text: wholeText,
      line, character, triggerCharacter,
      documents: buildLspDocuments(), completeDocuments: true,
    });
    if (!status || completionSeqRef.current !== seq) return;
    // A completion response must not refresh diagnostics mid-typing.
    setLspStatus({ ...status, diagnostics: lspDiagnostics });
    const fragment = wordBeforeCaret(display, caret);
    const items = status.items ?? [];
    setCompletion(items.length ? {
      items, index: 0, fragment,
      anchor: completionAnchorAt(display, caret),
      openedAt: Date.now(), navigated: false,
      requestText: display, requestCaret: caret,
    } : null);
    if (!filterCompletionItems(items, fragment).length) {
      log(status.available ? "No completions here." : status.note || "Language server unavailable.");
    }
  }

  // scheduleCompletion debounces automatic completion: it fires only
  // after the configured pause since the last keystroke, with the
  // latest text and caret. Manual completion stays immediate.
  function scheduleCompletion(
    typed: { displayText: string; caret: number },
    trigger = ".",
  ) {
    // Automation toggle: no popup while typing; manual completion
    // (Ctrl+Space, editor tools) stays available either way.
    if (!settings.automation.autoCompletion) return;
    window.clearTimeout(completionTimerRef.current);
    completionSeqRef.current += 1;
    completionTimerRef.current = window.setTimeout(() => {
      void requestCompletion(trigger, typed);
    }, clampLspDelay(settings.languageCompletionDelayMs, 350, 0, 2000));
  }

  function cancelScheduledCompletion() {
    window.clearTimeout(completionTimerRef.current);
    completionSeqRef.current += 1;
  }

  function acceptCompletion(item: LspCompletionItem) {
    const { caret, wholeOffset } = lspPositionAtCaret();
    // Stale popup guard: only the typed fragment may have grown since
    // the request; anything else means the edit range no longer fits.
    if (completion) {
      const grew = editorText.slice(0, completion.requestCaret)
        === completion.requestText.slice(0, completion.requestCaret)
        && caret >= completion.requestCaret
        && /^[\w$]*$/.test(editorText.slice(completion.requestCaret, caret));
      if (!grew) {
        setCompletion(null);
        log("Completion closed because the code changed since it was suggested.");
        return;
      }
    }
    const applied = applyCompletion(lspWholeText, wholeOffset, item);
    const sliceStart = lspSlice?.startOffset ?? 0;
    const nextDisplay = lspSlice
      ? applied.text.slice(sliceStart, sliceStart + editorText.length + (applied.text.length - lspWholeText.length))
      : applied.text;
    setCompletion(null);
    peekRequestRef.current += 1;
    setPeekDefinition(null);
    setEditorText(nextDisplay);
    requestAnimationFrame(() => {
      const area = editorRef.current;
      if (!area) return;
      area.focus();
      const nextCaret = applied.caret - sliceStart;
      const spacers = spacersForDisplayText(nextDisplay, false);
      area.selectionStart = realOffsetToPadded(nextCaret, spacers);
      area.selectionEnd = area.selectionStart;
      prevCaretRef.current = area.selectionStart;
    });
    void caret;
  }

  async function requestHover() {
    if (!lspEnabled) {
      log(lspStatus?.note || "Language server is off or unavailable for this file.");
      return;
    }
    const { line, character } = lspPositionAtCaret();
    const status = await lspCall({
      action: "hover", project, path: currentFile, text: lspWholeText, line, character,
    });
    if (!status) return;
    setLspStatus({ ...status, diagnostics: lspDiagnostics });
    setHoverText(hoverPlainText(status.hover ?? ""));
    if (!status.hover) log(status.available ? "No hover information here." : status.note || "Language server unavailable.");
  }

  // moduleSpecifierDefinition resolves a relative import path to a
  // project file locally, for servers that answer definition on the
  // imported name and stay silent on the path itself.
  function moduleSpecifierDefinition(symbolName: string): LspDefinition | null {
    const resolved = resolveModuleSpecifier(currentFile, symbolName, projectPaths);
    if (!resolved) return null;
    return {
      path: resolved,
      name: resolved.split("/").pop() ?? resolved,
      line: 0, character: 0, endLine: 0, endCharacter: 0, snippet: "",
    };
  }

  async function requestDefinition() {
    if (!lspEnabled) {
      log(lspStatus?.note || "Language server is off or unavailable for this file.");
      return;
    }
    const { line, character, wholeOffset } = lspPositionAtCaret();
    const status = await lspCall({
      action: "definition", project, path: currentFile, text: lspWholeText, line, character,
      documents: buildLspDocuments(), completeDocuments: true,
    });
    if (!status) return;
    setLspStatus({ ...status, diagnostics: lspDiagnostics });
    const symbol = definitionSymbolAt(lspWholeText, wholeOffset, {
      template: /\.html?$/i.test(currentFile),
    });
    const target = (status.definitions ?? [])[0]
      ?? (symbol ? moduleSpecifierDefinition(symbol.name) : null);
    if (!target) {
      log(status.available ? "No definition found here." : status.note || "Language server unavailable.");
      return;
    }
    if (!target.path) {
      log(`Definition is in ${target.name} line ${target.line + 1}, outside this project.`);
      return;
    }
    if (target.path !== currentFile) {
      await openFile(project, target.path, "pin").catch((error) => log(String(error)));
    } else {
      showWholeFile();
    }
    requestAnimationFrame(() => {
      const area = editorRef.current;
      if (!area) return;
      const lines = area.value.split("\n");
      const wanted = Math.min(target.line + 1, lines.length);
      const offset = lines.slice(0, wanted - 1).reduce((sum, entry) => sum + entry.length + 1, 0)
        + target.character;
      area.focus();
      area.selectionStart = offset;
      area.selectionEnd = offset;
      area.scrollTop = Math.max(0, (wanted - 3) * 20);
      setCaretLine(wanted);
    });
  }

  function closePeekDefinition(focusEditor = false) {
    peekRequestRef.current += 1;
    setPeekDefinition(null);
    if (focusEditor) requestAnimationFrame(() => editorRef.current?.focus());
  }

  function peekTargetIsSecret(path: string) {
    const name = path.split("/").pop()?.toLowerCase() ?? "";
    return name === ".env"
      || name.startsWith(".env.")
      || /\.(pem|key|p12|pfx)$/.test(name)
      || /^(id_rsa|id_ed25519|credentials|secrets?)(\.|$)/.test(name);
  }

  // peekTargetText loads a definition file for preview: unsaved text
  // first, then loaded project sources, then the project file API.
  async function peekTargetText(target: LspDefinition): Promise<string> {
    if (!target.path) return "";
    if (peekTargetIsSecret(target.path)) {
      throw new Error("Peek stays off secret files.");
    }
    if (target.path === currentFile) return lspWholeText;
    const draft = draftsRef.current.get(`${project}::${target.path}::whole`);
    if (draft !== undefined) return draft;
    const loaded = [...sourceFiles, ...liveSourceFiles, ...projectFiles]
      .find((file) => file.path === target.path);
    if (loaded) return loaded.text;
    const response = await fetch(
      `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(target.path)}`,
    );
    if (!response.ok) throw new Error(await response.text() || "Could not load the definition file.");
    return response.text();
  }

  async function loadPeekTarget(
    request: number,
    sourceText: string,
    sourceOffset: number,
    definitions: LspDefinition[],
    index: number,
  ) {
    const target = definitions[index];
    if (!target) return;
    if (!target.path) {
      // Outside the project: show the language server's signature
      // text when it has one, never an arbitrary outside file.
      const position = offsetToPosition(lspWholeText, sourceOffset);
      const hoverStatus = await lspCall({
        action: "hover", project, path: currentFile,
        text: lspWholeText, line: position.line, character: position.character,
      }).catch(() => null);
      if (peekRequestRef.current !== request) return;
      setPeekDefinition((previous) => previous && previous.sourceText === sourceText
        ? {
            ...previous,
            definitions,
            index,
            targetText: "",
            hover: hoverPlainText(hoverStatus?.hover ?? ""),
            status: "ready",
            error: "",
          }
        : previous);
      return;
    }
    try {
      const targetText = await peekTargetText(target);
      if (peekRequestRef.current !== request) return;
      setPeekDefinition((previous) => previous && previous.sourceText === sourceText
        ? {
            ...previous,
            definitions,
            index,
            targetText,
            hover: "",
            status: "ready",
            error: "",
          }
        : previous);
    } catch (error) {
      if (peekRequestRef.current !== request) return;
      setPeekDefinition((previous) => previous && previous.sourceText === sourceText
        ? {
            ...previous,
            definitions,
            index,
            targetText: "",
            hover: "",
            status: "error",
            error: error instanceof Error ? error.message : "Could not load the definition.",
          }
        : previous);
    }
  }

  function selectPeekDefinition(index: number) {
    if (!peekDefinition || peekDefinition.definitions.length < 2) return;
    const wrapped = ((index % peekDefinition.definitions.length)
      + peekDefinition.definitions.length) % peekDefinition.definitions.length;
    const request = ++peekRequestRef.current;
    const sourceText = peekDefinition.sourceText;
    const sourceOffset = peekDefinition.sourceOffset;
    const definitions = peekDefinition.definitions;
    setPeekDefinition({ ...peekDefinition, index: wrapped, status: "loading", error: "" });
    void loadPeekTarget(request, sourceText, sourceOffset, definitions, wrapped);
  }

  function jumpFromPeek() {
    const target = peekDefinition?.definitions[peekDefinition.index];
    if (!target?.path) return;
    closePeekDefinition();
    void jumpToLocation(target.path, target.line, target.character);
  }

  // requestPeekDefinition asks the language server where a called
  // function is defined and sandwiches the preview under the call.
  // It deliberately does not move the editor; Jump does that.
  async function requestPeekDefinition(call: CalledFunction) {
    if (
      peekDefinition
      && peekDefinition.sourceFile === currentFile
      && peekDefinition.sourceText === displayText
      && peekDefinition.sourceName === call.name
      && peekDisplayLine === call.line
    ) {
      closePeekDefinition(true);
      return;
    }
    const request = ++peekRequestRef.current;
    const wholeLine = (lspSlice?.startLine ?? 1) + call.line - 1;
    const wholeOffset = (lspSlice?.startOffset ?? 0)
      + Math.min(call.end - 1, call.start + 1);
    setPeekDefinition({
      sourceFile: currentFile,
      sourceLine: wholeLine,
      sourceName: call.name,
      sourceOffset: wholeOffset,
      sourceView: peekViewKey,
      sourceText: displayText,
      definitions: [],
      index: 0,
      targetText: "",
      hover: "",
      status: "loading",
      error: "",
    });
    if (!lspEnabled) {
      setPeekDefinition((previous) => previous && previous.sourceText === displayText
        ? {
            ...previous,
            status: "error",
            error: lspStatus?.note
              || "Language server is off or unavailable for this file. Settings ▸ Language support has the toggle; the agent container must be running.",
          }
        : previous);
      return;
    }
    const position = offsetToPosition(lspWholeText, wholeOffset);
    const status = await lspCall({
      action: "definition", project, path: currentFile,
      text: lspWholeText, line: position.line, character: position.character,
      documents: buildLspDocuments(), completeDocuments: true,
    });
    if (peekRequestRef.current !== request) return;
    if (!status) {
      setPeekDefinition((previous) => previous && previous.sourceText === displayText
        ? { ...previous, status: "error", error: "Language server request failed." }
        : previous);
      return;
    }
    setLspStatus({ ...status, diagnostics: lspDiagnostics });
    const fallback = moduleSpecifierDefinition(call.name);
    const definitions = status.definitions?.length
      ? status.definitions : fallback ? [fallback] : [];
    if (!definitions.length) {
      setPeekDefinition((previous) => previous && previous.sourceText === displayText
        ? {
            ...previous,
            status: "error",
            error: status.available
              ? `No definition found for ${call.name}.`
              : status.note || "Language server unavailable.",
          }
        : previous);
      return;
    }
    setPeekDefinition((previous) => previous && previous.sourceText === displayText
      ? { ...previous, definitions, index: 0, status: "loading", error: "" }
      : previous);
    await loadPeekTarget(request, displayText, wholeOffset, definitions, 0);
  }

  function editorMetrics(area: HTMLTextAreaElement) {
    const style = window.getComputedStyle(area);
    const font = style.font || `${style.fontSize} ${style.fontFamily}`;
    const cached = editorMetricsRef.current;
    if (cached?.font === font) return cached;
    const fontSize = Number.parseFloat(style.fontSize) || 13;
    const lineHeight = style.lineHeight.endsWith("px")
      ? Number.parseFloat(style.lineHeight)
      : fontSize * (Number.parseFloat(style.lineHeight) || 1.55);
    const canvas = document.createElement("canvas").getContext("2d");
    if (canvas) canvas.font = font;
    const metrics = {
      font,
      lineHeight,
      paddingTop: Number.parseFloat(style.paddingTop) || 12,
      paddingLeft: Number.parseFloat(style.paddingLeft) || 14,
      charWidth: canvas?.measureText("M").width || fontSize * 0.6,
      tabSize: Number.parseInt(style.tabSize, 10) || 4,
    };
    editorMetricsRef.current = metrics;
    return metrics;
  }

  function definitionSymbolFromMouse(clientX: number, clientY: number) {
    const area = editorRef.current;
    if (!area || showingTests || !settings.languageServer) return null;
    const rect = area.getBoundingClientRect();
    const paddedOffset = editorOffsetAtPoint(
      paddedDisplayText,
      clientX - rect.left,
      clientY - rect.top,
      {
        ...editorMetrics(area),
        scrollLeft: area.scrollLeft,
        scrollTop: area.scrollTop,
      },
    );
    if (paddedOffset === null) return null;
    let shift = 0;
    for (const spacer of editorSpacers) {
      const paddedStart = spacer.start + shift;
      if (paddedOffset > paddedStart && paddedOffset <= paddedStart + spacer.length) {
        return null;
      }
      shift += spacer.length;
    }
    const realOffset = paddedOffsetToReal(paddedOffset, editorSpacers);
    return definitionSymbolAt(displayText, realOffset, {
      template: /\.html?$/i.test(currentFile),
    });
  }

  function updatePeekHover(clientX: number, clientY: number, modifier: boolean) {
    const call = modifier ? definitionSymbolFromMouse(clientX, clientY) : null;
    setPeekHover((previous) => (
      previous?.name === call?.name
      && previous?.start === call?.start
      && previous?.end === call?.end
        ? previous
        : call
    ));
  }

  function onEditorMouseMove(event: React.MouseEvent<HTMLTextAreaElement>) {
    lastEditorMouseRef.current = { clientX: event.clientX, clientY: event.clientY };
    updatePeekHover(event.clientX, event.clientY, event.ctrlKey || event.metaKey);
    // Plain hover shows the type/signature. Debounced, one request
    // per word; Ctrl-hover keeps its peek meaning instead.
    if (event.ctrlKey || event.metaKey || showingTests || !lspEnabled || completion) {
      window.clearTimeout(mouseHoverTimerRef.current);
      if (mouseHover) setMouseHover(null);
      mouseHoverKeyRef.current = "";
      return;
    }
    const symbol = definitionSymbolFromMouse(event.clientX, event.clientY);
    if (!symbol) {
      window.clearTimeout(mouseHoverTimerRef.current);
      if (mouseHover) setMouseHover(null);
      mouseHoverKeyRef.current = "";
      return;
    }
    const key = `${currentFile}:${symbol.start}:${symbol.name}`;
    if (key === mouseHoverKeyRef.current) return;
    mouseHoverKeyRef.current = key;
    window.clearTimeout(mouseHoverTimerRef.current);
    const area = editorRef.current;
    const rect = area?.getBoundingClientRect();
    const left = rect ? Math.max(8, event.clientX - rect.left + 12) : 14;
    const top = rect ? Math.max(8, event.clientY - rect.top + 18) : 12;
    const wholeOffset = (lspSlice?.startOffset ?? 0) + Math.min(symbol.end - 1, symbol.start + 1);
    mouseHoverTimerRef.current = window.setTimeout(() => {
      const seq = ++mouseHoverSeqRef.current;
      const position = offsetToPosition(lspWholeText, wholeOffset);
      void lspCall({
        action: "hover", project, path: currentFile, text: lspWholeText,
        line: position.line, character: position.character,
        documents: buildLspDocuments(), completeDocuments: true,
      }).then((status) => {
        if (!status || mouseHoverSeqRef.current !== seq
          || mouseHoverKeyRef.current !== key) return;
        const text = hoverPlainText(status.hover ?? "");
        setMouseHover(text ? { text, left, top, name: symbol.name } : null);
      }).catch(() => undefined);
    }, 450);
  }

  function onEditorMouseDown(event: React.MouseEvent<HTMLTextAreaElement>) {
    lastEditorMouseRef.current = { clientX: event.clientX, clientY: event.clientY };
    if (event.button !== 0 || !(event.ctrlKey || event.metaKey)) return;
    const call = definitionSymbolFromMouse(event.clientX, event.clientY);
    if (!call) return;
    event.preventDefault();
    const area = editorRef.current;
    if (area) {
      area.focus();
      area.selectionStart = realOffsetToPadded(call.start, editorSpacers);
      area.selectionEnd = realOffsetToPadded(call.end, editorSpacers);
      prevCaretRef.current = area.selectionStart;
      setCaretLine(call.line);
    }
    setPeekHover(call);
    void requestPeekDefinition(call);
  }

  function onEditorContextMenu(event: React.MouseEvent<HTMLTextAreaElement>) {
    if (!(event.ctrlKey || event.metaKey)) return;
    if (definitionSymbolFromMouse(event.clientX, event.clientY)) event.preventDefault();
  }

  // Pressing Ctrl/Cmd while already hovering shows the underline
  // without needing another mouse move; releasing it clears it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Control" && event.key !== "Meta") return;
      const mouse = lastEditorMouseRef.current;
      if (mouse) updatePeekHover(mouse.clientX, mouse.clientY, true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Control" || event.key === "Meta") setPeekHover(null);
    };
    const onBlur = () => setPeekHover(null);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayText, currentFile, showingTests, settings.languageServer, editorSpacerSignature]);

  // Reveal a newly opened peek once if its panel would sit below
  // the editor viewport; later scrolling is left alone.
  useEffect(() => {
    if (!peekDefinition || peekDisplayLine <= 0) return;
    const key = `${peekDefinition.sourceFile}:${peekDefinition.sourceOffset}:${peekDefinition.sourceView}`;
    if (peekRevealedRef.current === key) return;
    peekRevealedRef.current = key;
    const frame = requestAnimationFrame(() => {
      const area = editorRef.current;
      if (!area) return;
      const lineHeight = editorMetrics(area).lineHeight;
      const panelTop = 12
        + (peekDisplayLine + spacerLinesBeforePanel("peek")) * lineHeight;
      const panelBottom = panelTop + PEEK_SPACER_LINES * lineHeight;
      if (panelBottom > area.scrollTop + area.clientHeight) {
        area.scrollTop = Math.max(0, panelBottom - area.clientHeight + 8);
      } else if (panelTop < area.scrollTop) {
        area.scrollTop = Math.max(0, panelTop - 8);
      }
      if (peekPanelRef.current) {
        peekPanelRef.current.style.top = sandwichedPanelTop(
          "peek",
          peekDisplayLine,
          area.scrollTop,
        );
      }
      if (annotationPanelRef.current && annotationDisplayLine > 0) {
        annotationPanelRef.current.style.top = sandwichedPanelTop(
          "annotation",
          annotationDisplayLine,
          area.scrollTop,
        );
      }
      if (gutterRef.current) gutterRef.current.scrollTop = area.scrollTop;
      if (highlightRef.current) highlightRef.current.scrollTop = area.scrollTop;
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peekDefinition, peekDisplayLine]);

  // Keep the definition line in view inside the preview without
  // scrolling the main editor.
  useEffect(() => {
    if (!peekDefinition || peekDefinition.status !== "ready") return;
    const target = peekDefinition.definitions[peekDefinition.index];
    if (!target?.path || !peekDefinition.targetText) return;
    const frame = requestAnimationFrame(() => {
      const code = peekCodeRef.current;
      const row = code?.querySelector<HTMLElement>(".peekDefinitionTargetLine");
      if (!code || !row) return;
      code.scrollTop = Math.max(0, row.offsetTop - code.clientHeight / 3);
      code.scrollLeft = 0;
    });
    return () => cancelAnimationFrame(frame);
  }, [peekDefinition]);

  // persistDrafts writes the draft map to browser storage.
  function persistDrafts() {
    localStorage.setItem("codecelot.drafts", JSON.stringify(Object.fromEntries(draftsRef.current)));
  }

  // updateSourceFileTexts keeps the in-memory source sets in step
  // with unsaved whole-file edits, so connections and diagnostics
  // read the edited text.
  function updateSourceFileTexts(changed: Map<string, string>) {
    const apply = (files: ProjectFile[]) => files.map((file) =>
      changed.has(file.path) ? { ...file, text: changed.get(file.path) as string } : file);
    setLiveSourceFiles(apply);
    setSourceFiles(apply);
    setProjectFiles(apply);
  }

  // applyWholeFileText puts a tool's whole-file result in the editor
  // unsaved, splicing the shown block/member slice back out and
  // keeping scroll and caret. Shared by project format/fix tools.
  function applyWholeFileText(nextWholeText: string) {
    const savedScrollTop = editorRef.current?.scrollTop ?? 0;
    const caret = editorRef.current?.selectionStart ?? 0;
    setFileText(nextWholeText);
    if (editorMode === "whole") {
      setEditorText(nextWholeText);
    } else if (editorMode === "block" && selectedBlock) {
      const candidate = parseBlocks(nextWholeText, currentFile)
        .filter((entry) => entry.name === selectedBlock.name && entry.kind === selectedBlock.kind)
        .sort((left, right) =>
          Math.abs(left.startOffset - selectedBlock.startOffset)
          - Math.abs(right.startOffset - selectedBlock.startOffset))[0];
      if (candidate) setEditorText(candidate.code);
      else { setEditorMode("whole"); setEditorText(nextWholeText); }
    } else if (editorMode === "member" && selectedBlock && selectedMember) {
      const owner = parseBlocks(nextWholeText, currentFile)
        .find((entry) => entry.name === selectedBlock.name && entry.kind === selectedBlock.kind);
      const member = owner?.memberBlocks.find((entry) => entry.name === selectedMember.memberName);
      if (member) setEditorText(member.code);
      else { setEditorMode("whole"); setEditorText(nextWholeText); }
    }
    requestAnimationFrame(() => {
      const area = editorRef.current;
      if (!area) return;
      const clamped = Math.max(0, Math.min(caret, area.value.length));
      area.selectionStart = clamped;
      area.selectionEnd = clamped;
      area.scrollTop = savedScrollTop;
    });
  }

  // fetchEditTexts loads current text for every file an edit
  // touches: editor documents and whole-file drafts first, then the
  // project file API for files the editor has not loaded. A rename
  // preview/apply must cover those files with real before/after
  // lines, and apply must edit their actual text.
  async function fetchEditTexts(
    edit: LspWorkspaceEdit,
  ): Promise<Map<string, string> | null> {
    const texts = new Map<string, string>();
    for (const document of buildLspDocuments()) texts.set(document.path, document.text);
    texts.set(currentFile, lspWholeText);
    for (const file of edit.files) {
      if (texts.has(file.path)) continue;
      const draft = draftsRef.current.get(`${project}::${file.path}::whole`);
      if (draft !== undefined) {
        texts.set(file.path, draft);
        continue;
      }
      try {
        const response = await fetch(
          `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(file.path)}`,
        );
        if (!response.ok) return null;
        texts.set(file.path, await response.text());
      } catch {
        return null;
      }
    }
    return texts;
  }

  // applyWorkspaceEditToEditor applies a rename/code-action edit as
  // unsaved text: the open file in the editor, other files as
  // whole-file drafts. Nothing is written to disk here. Refuses the
  // whole edit when part of it cannot apply cleanly. previewTexts,
  // when given, is the exact text the preview showed: a file that
  // changed since preview refuses the apply, so stale ranges
  // are never edited.
  async function applyWorkspaceEditToEditor(
    edit: LspWorkspaceEdit | null,
    label: string,
    previewTexts?: Record<string, string>,
  ): Promise<boolean> {
    if (!edit || edit.files.length === 0) {
      if (edit?.unsupported.length) {
        log(`${label} needs ${edit.unsupported.join(", ")}, which Codecelot does not apply yet. Nothing was changed.`);
      } else {
        log(`${label} made no changes.`);
      }
      return false;
    }
    if (edit.unsupported.length) {
      log(`${label} needs ${edit.unsupported.join(", ")}, which Codecelot does not apply yet. Nothing was changed.`);
      return false;
    }
    const texts = await fetchEditTexts(edit);
    if (!texts) {
      log(`${label} touches a file Codecelot could not load. Nothing was changed.`);
      return false;
    }
    if (previewTexts) {
      for (const file of edit.files) {
        if (previewTexts[file.path] !== undefined
          && texts.get(file.path) !== previewTexts[file.path]) {
          log(`${label}: ${file.path} changed since the preview. Preview again; nothing was changed.`);
          return false;
        }
      }
    }
    // A block/member draft in a target file holds unsaved text the
    // server never saw; overwriting it would lose work.
    for (const file of edit.files) {
      const prefix = `${project}::${file.path}::`;
      const sliceKey = file.path === currentFile && editorMode === "member" && selectedMember
        ? `${prefix}${selectedMember.className}.${selectedMember.memberName}`
        : file.path === currentFile && editorMode === "block" && selectedBlock
          ? `${prefix}${selectedBlock.id}` : "";
      for (const key of draftsRef.current.keys()) {
        if (key.startsWith(prefix) && !key.endsWith("::whole") && key !== sliceKey) {
          log(`${label} touches ${file.path}, which has an unsaved block draft. Save or discard that draft first; nothing was changed.`);
          return false;
        }
      }
    }
    const changed = applyWorkspaceEdit(texts, edit);
    if (!changed) {
      log(`${label} did not apply cleanly to the current text. Nothing was changed.`);
      return false;
    }
    if (changed.size === 0) {
      log(`${label} made no changes.`);
      return false;
    }
    for (const [path, text] of changed) {
      if (path !== currentFile) draftsRef.current.set(`${project}::${path}::whole`, text);
    }
    persistDrafts();
    updateSourceFileTexts(changed);
    const currentChanged = changed.get(currentFile);
    if (currentChanged !== undefined) {
      const diskWholeText = editorMode === "whole" ? savedEditorText : fileText;
      const savedScrollTop = editorRef.current?.scrollTop ?? 0;
      const { wholeOffset } = lspPositionAtCaret();
      draftsRef.current.delete(`${project}::${currentFile}::whole`);
      persistDrafts();
      setFileText(currentChanged);
      setEditorMode("whole");
      setSelectedBlockId("");
      setSelectedMember(null);
      setSavedEditorText(diskWholeText);
      setEditorText(currentChanged);
      requestAnimationFrame(() => {
        const area = editorRef.current;
        if (!area) return;
        const clamped = Math.max(0, Math.min(wholeOffset, area.value.length));
        area.focus();
        area.selectionStart = clamped;
        area.selectionEnd = clamped;
        area.scrollTop = savedScrollTop;
      });
    }
    const fileCount = changed.size;
    log(`${label}: ${edit.editCount} edit${edit.editCount === 1 ? "" : "s"} in ${fileCount} file${fileCount === 1 ? "" : "s"} (unsaved). Save each file to keep them.`);
    return true;
  }

  async function requestRename() {
    const { line, character, wholeOffset } = lspPositionAtCaret();
    const word = wordAtCaret(lspWholeText, wholeOffset).word;
    if (!word) {
      log("Put the caret on a name to rename it.");
      return;
    }
    // Refactor tool: the dialog opens for any identifier in any
    // language. The language server answers when it can; the
    // project scan in previewRename covers the rest.
    if (lspEnabled) {
      const status = await lspCall({
        action: "prepareRename", project, path: currentFile, text: lspWholeText,
        line, character, documents: buildLspDocuments(), completeDocuments: true,
      });
      if (status) setLspStatus({ ...status, diagnostics: lspDiagnostics });
    }
    const candidate = fileRenameForSymbol(currentFile, word, `${word}Renamed`);
    setRenameDialog({
      name: word, oldName: word, line, character, busy: false,
      renameFile: Boolean(candidate), preview: null, error: "",
    });
  }

  // previewRename asks the server for the workspace edit and shows
  // every file/line it would touch (template uses included) before
  // anything changes. Apply then uses that exact edit.
  // scanRenameLocally is the refactor fallback when no language
  // server answers: exact identifier occurrences in loaded project
  // texts. Preview lists every line, so noise is visible.
  function scanRenameLocally(oldName: string, newName: string): LspWorkspaceEdit {
    const texts = new Map<string, string>();
    for (const document of buildLspDocuments()) texts.set(document.path, document.text);
    texts.set(currentFile, lspWholeText);
    const pattern = new RegExp(`\\b${oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g");
    const files: LspWorkspaceEdit["files"] = [];
    let editCount = 0;
    for (const [path, text] of texts) {
      const edits: LspWorkspaceEdit["files"][number]["edits"] = [];
      text.split("\n").forEach((lineText, line) => {
        for (const match of lineText.matchAll(pattern)) {
          edits.push({
            startLine: line, startCharacter: match.index,
            endLine: line, endCharacter: match.index + oldName.length,
            newText: newName,
          });
        }
      });
      if (edits.length) { files.push({ path, edits }); editCount += edits.length; }
    }
    return { files, unsupported: [], editCount };
  }

  async function previewRename() {
    if (!renameDialog || renameDialog.busy) return;
    const newName = renameDialog.name.trim();
    if (!newName || /\s/.test(newName) || newName === renameDialog.oldName) {
      setRenameDialog({ ...renameDialog, error: "Rename needs a different new name without spaces.", preview: null });
      return;
    }
    setRenameDialog({ ...renameDialog, busy: true, error: "" });
    let edit: LspWorkspaceEdit | null = null;
    let note = "";
    if (lspEnabled) {
      const status = await lspCall({
        action: "rename", project, path: currentFile, text: lspWholeText,
        line: renameDialog.line, character: renameDialog.character, newName,
        documents: buildLspDocuments(), completeDocuments: true,
      }).catch(() => null);
      if (status) {
        setLspStatus({ ...status, diagnostics: lspDiagnostics });
        edit = status.workspaceEdit ?? null;
        note = status.documentsNote ?? "";
        const unsupported = edit?.unsupported ?? [];
        if (unsupported.length) {
          setRenameDialog((current) => current
            ? { ...current, busy: false, preview: null,
              error: `Rename needs ${unsupported.join(", ")}, which Codecelot does not apply yet.` }
            : current);
          return;
        }
      }
    }
    if (!edit || edit.files.length === 0) {
      edit = scanRenameLocally(renameDialog.oldName, newName);
      note = "Project scan rename (language server found nothing): check each line before applying.";
    }
    if (edit.files.length === 0) {
      setRenameDialog((current) => current
        ? { ...current, busy: false, preview: null, error: "No occurrences found to rename." }
        : current);
      return;
    }
    // Optional file rename follows the symbol (exported class in a
    // matching file): import paths naming the old base rewrite too.
    const fileRename = renameDialog.renameFile
      ? fileRenameForSymbol(currentFile, renameDialog.oldName, newName) : null;
    if (fileRename) {
      const known = new Map<string, string>();
      for (const document of buildLspDocuments()) known.set(document.path, document.text);
      known.set(currentFile, lspWholeText);
      edit = mergeWorkspaceEdits(
        edit, importPathEdits(known, fileRename.oldBase, fileRename.newBase));
    }
    const texts = await fetchEditTexts(edit);
    if (!texts) {
      setRenameDialog((current) => current
        ? { ...current, busy: false, preview: null,
          error: "Rename touches a file Codecelot could not load, so the preview would be incomplete. Nothing was changed." }
        : current);
      return;
    }
    setRenameDialog((current) => current
      ? {
          ...current, busy: false, error: "",
          preview: {
            newName, edit,
            texts: Object.fromEntries(
              edit.files.map((file) => [file.path, texts.get(file.path) ?? ""]),
            ),
            note,
            fileRename: fileRename
              ? { from: fileRename.from, to: fileRename.to } : null,
          },
        }
      : current);
  }

  async function applyRenamePreview() {
    if (!renameDialog?.preview) return;
    const { newName, edit, texts, fileRename } = renameDialog.preview;
    const applied = await applyWorkspaceEditToEditor(edit, `Rename to ${newName}`, texts);
    if (!applied) {
      setRenameDialog((current) => current
        ? { ...current, preview: null, error: "Rename did not apply. See the console, then preview again." }
        : current);
      return;
    }
    setRenameDialog(null);
    if (!fileRename) return;
    // Symbol edits are unsaved drafts; the file itself moves on
    // disk now, and editor paths/drafts follow it.
    try {
      const folder = fileRename.from.includes("/")
        ? fileRename.from.slice(0, fileRename.from.lastIndexOf("/")) : "";
      const newFileName = fileRename.to.split("/").pop() ?? "";
      const result = await apiJson<{ moved: string }>(
        `/api/move?project=${encodeURIComponent(project)}&path=${encodeURIComponent(fileRename.from)}&to=${encodeURIComponent(folder)}&name=${encodeURIComponent(newFileName)}`,
        { method: "POST" },
      );
      const remap = (path: string) => path === fileRename.from ? result.moved : path;
      if (currentFile === fileRename.from) setCurrentFile(result.moved);
      setOpenTabs((previous) => remapTabs(previous, fileRename.from, result.moved));
      setDirtyFiles((previous) => previous.map(remap));
      setSelectedTreePath(result.moved);
      const draftEntries = [...draftsRef.current.entries()];
      for (const [key, value] of draftEntries) {
        if (key.startsWith(`${project}::${fileRename.from}::`)) {
          draftsRef.current.delete(key);
          draftsRef.current.set(
            key.replace(`${project}::${fileRename.from}::`, `${project}::${result.moved}::`),
            value);
        }
      }
      persistDrafts();
      await loadProjectFiles(project);
      log(`Renamed file ${fileRename.from} to ${result.moved}. Save the edited files to keep the symbol rename.`);
    } catch (error) {
      log(`Symbol renamed (unsaved), file rename failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // confirmRename is the dialog primary action: first press previews,
  // second press (same name, preview shown) applies.
  async function confirmRename() {
    if (renameDialog?.preview && renameDialog.preview.newName === renameDialog.name.trim()) {
      await applyRenamePreview();
      return;
    }
    await previewRename();
  }

  async function requestReferences() {
    if (!lspEnabled) {
      log(lspStatus?.note || "Language server is off or unavailable for this file.");
      return;
    }
    const { line, character } = lspPositionAtCaret();
    const status = await lspCall({
      action: "references", project, path: currentFile, text: lspWholeText,
      line, character, includeDeclaration: true,
      documents: buildLspDocuments(), completeDocuments: true,
    });
    if (!status) return;
    setLspStatus({ ...status, diagnostics: lspDiagnostics });
    const references = status.references ?? [];
    setReferencesList(references.length ? references : null);
    if (!references.length) {
      log(status.available ? "No references found here." : status.note || "Language server unavailable.");
    }
  }

  async function requestCodeActions() {
    if (!lspEnabled) {
      log(lspStatus?.note || "Language server is off or unavailable for this file.");
      return;
    }
    const area = editorRef.current;
    const sliceStart = lspSlice?.startOffset ?? 0;
    const startOffset = sliceStart + (area
      ? paddedOffsetToReal(area.selectionStart, editorSpacers)
      : 0);
    const endOffset = sliceStart + (area
      ? paddedOffsetToReal(area.selectionEnd, editorSpacers)
      : startOffset);
    const start = offsetToPosition(lspWholeText, startOffset);
    const end = offsetToPosition(lspWholeText, Math.max(startOffset, endOffset));
    const status = await lspCall({
      action: "codeActions", project, path: currentFile, text: lspWholeText,
      line: start.line, character: start.character,
      selection: {
        startLine: start.line, startCharacter: start.character,
        endLine: end.line, endCharacter: end.character,
      },
      documents: buildLspDocuments(), completeDocuments: true,
    });
    if (!status) return;
    setLspStatus({ ...status, diagnostics: lspDiagnostics });
    const actions = status.codeActions ?? [];
    setCodeActionsList(actions.length ? actions : null);
    if (!actions.length) {
      log(status.available ? "No code actions here." : status.note || "Language server unavailable.");
    }
  }

  // applyCodeAction runs one explicitly clicked action: resolve it
  // first when the server left it unresolved, apply its edit, then
  // execute its command and apply any edit the command asked for.
  async function applyCodeAction(action: LspCodeAction) {
    if (codeActionBusy) return;
    if (action.disabledReason) {
      log(`${action.title}: ${action.disabledReason}`);
      return;
    }
    setCodeActionBusy(true);
    try {
      let current = action;
      if (!current.edit && !current.command && current.data !== undefined) {
        const { line, character } = lspPositionAtCaret();
        const status = await lspCall({
          action: "resolveCodeAction", project, path: currentFile,
          text: lspWholeText, line, character,
          codeAction: { title: current.title, kind: current.kind, data: current.data },
          documents: buildLspDocuments(), completeDocuments: true,
        });
        const resolved = status?.codeActions?.[0];
        if (!resolved) {
          log(status?.note || `Could not resolve “${action.title}”.`);
          return;
        }
        current = resolved;
      }
      if (current.edit) {
        if (!(await applyWorkspaceEditToEditor(current.edit, current.title))) return;
      }
      if (current.command) {
        const { line, character } = lspPositionAtCaret();
        const status = await lspCall({
          action: "executeCodeAction", project, path: currentFile,
          text: lspWholeText, line, character, command: current.command,
          documents: buildLspDocuments(), completeDocuments: true,
        });
        if (!status) return;
        if (status.workspaceEdit) {
          await applyWorkspaceEditToEditor(status.workspaceEdit, current.title);
        } else if (!current.edit) {
          log(status.commandNote
            ? `${current.title}: ${status.commandNote}`
            : `${current.title} ran; it asked for no editor changes.`);
        }
      }
      setCodeActionsList(null);
    } finally {
      setCodeActionBusy(false);
    }
  }

  // jumpToLocation opens a reference/diagnostic target explicitly.
  async function jumpToLocation(path: string, line: number, character: number) {
    if (!path) return;
    if (path !== currentFile) {
      await openFile(project, path, "pin").catch((error) => log(String(error)));
      jumpToFileLine(line + 1, character, true);
    } else {
      jumpToFileLine(line + 1, character);
    }
  }

  // --- Project format/lint tools (explicit clicks only) ---
  const projectToolCall = useCallback(async (
    body: Record<string, unknown>,
  ): Promise<ProjectToolStatus | ProjectToolResult> => {
    try {
      return await apiJson<ProjectToolStatus | ProjectToolResult>("/api/agent/project-tools", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (error) {
      return {
        available: false, tools: [], diagnostics: [],
        reason: error instanceof Error ? error.message : "agent container not running",
      } as ProjectToolStatus;
    }
  }, []);

  async function openProjectTools() {
    if (!project || !currentFile || showingTests) return;
    const status = await projectToolCall({
      action: "status", project, path: currentFile, text: lspWholeText,
    }) as ProjectToolStatus;
    if (!status.available && !(status.tools?.length)) {
      log(status.reason || "Project tools unavailable. The agent container must be running.");
      return;
    }
    setProjectToolsMenu(status.tools ?? []);
  }

  async function runProjectTool(tool: ProjectToolInfo, operation: ProjectToolOperation) {
    if (projectToolBusy) return;
    setProjectToolBusy(true);
    try {
      const result = await projectToolCall({
        action: "run", project, path: currentFile, text: lspWholeText,
        tool: tool.id, operation,
      }) as ProjectToolResult;
      log(resultSummary(tool.label, operation, result));
      if (result.diagnostics?.length) {
        setProjectToolDiagnostics({ label: tool.label, diagnostics: result.diagnostics });
      } else if (operation === "check") {
        setProjectToolDiagnostics(null);
      }
      const nextText = resultText(result);
      if (result.available && nextText !== null && nextText !== lspWholeText) {
        applyWholeFileText(nextText);
        updateSourceFileTexts(new Map([[currentFile, nextText]]));
      }
      setProjectToolsMenu(null);
    } finally {
      setProjectToolBusy(false);
    }
  }

  // jumpToFileLine moves the caret to a whole-file line (1-based),
  // switching to whole-file view when the line is outside the slice.
  // assumeWholeFile is for callers that already opened/switched to the
  // whole file, where the slice in this render is stale.
  function jumpToFileLine(line: number, character = 0, assumeWholeFile = false) {
    if (!assumeWholeFile && lspSlice
      && (line < lspSlice.startLine || line > lspSlice.endLine)) showWholeFile();
    requestAnimationFrame(() => {
      const area = editorRef.current;
      if (!area) return;
      const lines = area.value.split("\n");
      const displayLine = !assumeWholeFile && lspSlice
        && line >= lspSlice.startLine && line <= lspSlice.endLine
        ? line - lspSlice.startLine + 1
        : line;
      const wanted = Math.max(1, Math.min(displayLine, lines.length));
      const offset = lines.slice(0, wanted - 1).reduce((sum, entry) => sum + entry.length + 1, 0)
        + Math.min(character, lines[wanted - 1]?.length ?? 0);
      area.focus();
      area.selectionStart = offset;
      area.selectionEnd = offset;
      area.scrollTop = Math.max(0, (wanted - 3) * 20);
      setCaretLine(wanted);
    });
  }

  // showRuleLocation opens the file a broken rule points at and puts
  // the caret on its line. Explicit click only: checking rules never
  // moves the editor on its own.
  async function showRuleLocation(location: RuleLocation) {
    if (!project) return;
    try {
      if (location.file !== currentFile) {
        await openFile(project, location.file, "pin");
      } else if (editorMode !== "whole") {
        showWholeFile();
      }
    } catch (error) {
      log(String(error));
      return;
    }
    jumpToFileLine(location.line, location.column, true);
  }

  // tabMode: "preview" (tree click, replaced by next preview), "pin"
  // (double-click, new file), "activate" (tab click, keep as-is).
  const openFile = useCallback(
    async (projectName: string, path: string, tabMode: "preview" | "pin" | "activate" = "pin") => {
      stashDraftRef.current();
      const response = await fetch(
        `/api/file?project=${encodeURIComponent(projectName)}&path=${encodeURIComponent(path)}`,
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `could not open ${path}`);
      }
      const text = await response.text();
      if (tabMode !== "activate") {
        setOpenTabs((previous) => openFileTab(previous, path, tabMode === "preview"));
      } else {
        setOpenTabs((previous) =>
          previous.some((tab) => tab.path === path) ? previous : openFileTab(previous, path, true),
        );
      }
      setCurrentFile(path);
      setFileText(text);
      setEditorText(draftsRef.current.get(`${projectName}::${path}::whole`) ?? text);
      setSavedEditorText(text);
      setEditorMode("whole");
      setSelectedBlockId("");
      setSelectedGroupId("");
      setSelectedExternalCallerId("");
      setSelectedTreePath(path);
    },
    [],
  );

  const openProject = useCallback(
    async (projectName: string, fileToOpen = "") => {
      stashDraftRef.current();
      setProject(projectName);
      // Chat history is kept per project in this browser, proposals included.
      try {
        const savedChat = JSON.parse(localStorage.getItem(`codecelot.chat.${projectName}`) ?? "[]") as ChatEntry[];
        chatEntriesRef.current = Array.isArray(savedChat)
          ? savedChat.slice(-100).map((entry) =>
            entry.role === "user" ? withChatDisplayText(entry) : entry)
          : [];
      } catch {
        chatEntriesRef.current = [];
      }
      setChatEntries(chatEntriesRef.current);
      setChatDraft(localStorage.getItem(`codecelot.chatDraft.${projectName}`) ?? "");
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
      // The old project's preview/processes must not keep this project
      // reading as "running" (Auto input source included). The process
      // poll refills the list for the project just opened.
      setAgentPreview(null);
      setAgentProcesses([]);
      liveErrorRouteRef.current = null;
      const loadedEntries = await loadEntries(projectName);
      try {
        const savedExpansion = JSON.parse(localStorage.getItem(`codecelot.treeExpansion.${projectName}`) ?? "{}") as unknown;
        setTreeExpansion(sanitizeTreeExpansion(savedExpansion, expandableTreePaths(loadedEntries)));
      } catch {
        setTreeExpansion({});
      }
      setTreeExpansionProject(projectName);
      await loadMetadata(projectName);
      await loadProjectFiles(projectName, loadedEntries);
      const filePaths = loadedEntries.filter((entry) => entry.kind === "file").map((entry) => entry.path);
      let savedTabs: FileTab[] = [];
      let savedActive = "";
      try {
        const saved = JSON.parse(localStorage.getItem(`codecelot.openTabs.${projectName}`) ?? "{}") as {
          tabs?: unknown;
          active?: string;
        };
        savedTabs = sanitizeTabs(saved.tabs, filePaths);
        savedActive = typeof saved.active === "string" ? saved.active : "";
      } catch {
        savedTabs = [];
      }
      const firstFile = pickInitialFile(filePaths, fileToOpen || savedActive);
      const initialTabs =
        savedTabs.length > 0
          ? firstFile && !savedTabs.some((tab) => tab.path === firstFile)
            ? openFileTab(savedTabs, firstFile, false)
            : savedTabs
          : firstFile
            ? [{ path: firstFile, preview: false }]
            : [];
      setOpenTabs(initialTabs);
      setTabsProject(projectName);
      setDirtyFiles([]);
      if (firstFile) await openFile(projectName, firstFile, "activate");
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
        const savedProviders = providerResult.providers.map((provider) => migrateSavedProvider(provider));
        setProviders(savedProviders);
        const savedModels = loadJson<Record<string, { models?: string[]; modelCount?: number; testNote?: string }>>(
          "codecelot.providerModels",
          {},
        );
        setProviderForms(
          savedProviders.map((provider) => ({ ...provider, apiKey: "", ...(savedModels[provider.id] ?? {}) })),
        );
        const preferredProvider = savedProviders.find((provider) => provider.id === settings.agentProviderId) ?? savedProviders[0];
        setProviderId(preferredProvider?.id ?? "");
        if (preferredProvider) {
          setSettings((previous) => ({
            ...previous,
            agentProviderId: preferredProvider.id,
            agentModel: previous.agentModel.trim() || defaultTierModel(preferredProvider, "standard"),
            agentTiers: resolveAgentTierChoices(savedProviders, previous.agentTiers, preferredProvider.id),
          }));
        }
        const result = await apiJson<{ projects: ProjectInfo[] }>("/api/projects");
        if (cancelled) return;
        setProjects(result.projects);
        const restore = loadJson("codecelot.settings", defaultSettings).rememberSession;
        const wanted = restore ? savedSession.project : "";
        const startProject =
          result.projects.find((entry) => entry.name === wanted)?.name ?? result.projects[0]?.name ?? "";
        if (restore) {
          setActiveTab(normalizeInspectorTab(savedSession.tab));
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

  // Property draft follows the selected block.
  useEffect(() => {
    if (!selectedBlock) return;
    const saved = metadata.blocks[metaKey(currentFile, scopeName)];
    const member = selectedMember ? selectedBlock.memberBlocks.find((entry) => entry.name === selectedMember.memberName) : null;
    setPropertyDraft({
      description: saved?.description ?? "",
      inputs: saved?.inputs ?? (member ? member.inputs.join(", ") : selectedBlock.inputs.join(", ")),
      outputs: saved?.outputs ?? selectedBlock.outputs.join(", "),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBlockId, selectedMember, currentFile]);

  // stashDraft keeps the current unsaved editor text before switching view.
  const stashDraft = useCallback(() => {
    if (!project || !currentFile) return;
    const key = `${project}::${currentFile}::${editorMode === "member" && selectedMember ? `${selectedMember.className}.${selectedMember.memberName}` : editorMode === "block" && selectedBlockId ? selectedBlockId : "whole"}`;
    if (editorText !== savedEditorText) draftsRef.current.set(key, editorText);
    else draftsRef.current.delete(key);
    localStorage.setItem("codecelot.drafts", JSON.stringify(Object.fromEntries(draftsRef.current)));
  }, [project, currentFile, editorMode, selectedBlockId, selectedMember, editorText, savedEditorText]);

  stashDraftRef.current = stashDraft;

  const selectBlock = useCallback((block: CodeBlock) => {
    stashDraft();
    setSelectedGroupId("");
    setSelectedMember(null);
    setSelectedBlockId(block.id);
    setEditorMode("block");
    setSavedEditorText(block.code);
    setEditorText(draftsRef.current.get(`${project}::${currentFile}::${block.id}`) ?? block.code);
  }, [stashDraft, project, currentFile]);

  const showWholeFile = useCallback(() => {
    stashDraft();
    setSelectedMember(null);
    setSelectedBlockId("");
    setEditorMode("whole");
    setSavedEditorText(fileText);
    setEditorText(draftsRef.current.get(`${project}::${currentFile}::whole`) ?? fileText);
  }, [stashDraft, project, currentFile, fileText]);

  // selectMember edits one class method on its own range.
  const selectMember = useCallback((classBlock: CodeBlock, memberName: string) => {
    const member = classBlock.memberBlocks.find((entry) => entry.name === memberName);
    if (!member) { selectBlock(classBlock); return; }
    stashDraft();
    setSelectedGroupId("");
    setSelectedBlockId(classBlock.id);
    setSelectedMember({ className: classBlock.name, memberName });
    setEditorMode("member");
    setSavedEditorText(member.code);
    setEditorText(draftsRef.current.get(`${project}::${currentFile}::${classBlock.name}.${memberName}`) ?? member.code);
  }, [stashDraft, project, currentFile, selectBlock]);

  const saveEditor = useCallback(async () => {
    if (!project || !currentFile) return;
    // Save-time type check: primitive ref/typed variables assigned a
    // literal of another type (loading.value = "potato" on ref(false)).
    // The annotation sandwiches under the faulty line and its block
    // goes red, instead of waiting for Vite's module 500.
    const checkTypes = (text: string) => {
      const typeIssue = findTypeMismatches(text)[0] ?? null;
      const undef = typeIssue ? null : findUndefinedCalls(text, currentFile)[0] ?? null;
      const issue = typeIssue ?? (undef ? { line: undef.line, target: undef.name, message: undef.message } : null);
      if (!issue) {
        // Only clear our own type annotation; a live/run error from
        // the running app is not this check's to dismiss.
        setErrorAnnotation((previous) => previous?.source === "type" ? null : previous);
        return null;
      }
      const savedBlocks = /\.(js|jsx|ts|tsx|mjs|cjs|vue)$/.test(currentFile)
        ? parseBlocks(text, currentFile)
        : [];
      const block = savedBlocks
        .filter((candidate) => candidate.kind !== "import"
          && issue.line >= candidate.startLine && issue.line <= candidate.endLine)
        .sort((left, right) =>
          (left.endLine - left.startLine) - (right.endLine - right.startLine))[0] ?? null;
      setErrorAnnotation({
        file: currentFile,
        blockName: block?.name ?? issue.target,
        message: typeIssue ? `Type error: ${issue.message}` : issue.message,
        line: issue.line,
        source: "type",
      });
      setFailedBlockId(block?.id ?? "");
      void maybeAutoFixRef.current(`${currentFile}:${issue.line} ${issue.message}`);
      return { issue, block };
    };
    if (!isDirty) {
      // Already saved but broken by an older save (imports above the
      // <template>): Ctrl+S repairs the whole file without an edit first.
      const repaired = editorMode === "whole" ? repairStrayImports(fileText) : fileText;
      if (repaired !== fileText) {
        setBusy("Saving");
        try {
          await apiJson(
            `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(currentFile)}`,
            { method: "PUT", body: repaired },
          );
          setFileText(repaired);
          setEditorText(repaired);
          setSavedEditorText(repaired);
          await loadProjectFiles(project);
          const found = checkTypes(repaired);
          log(found
            ? `Repaired imports in ${currentFile}. Type error line ${found.issue.line}: ${found.issue.message}`
            : `Repaired imports in ${currentFile}: moved them inside the script section.`);
        } catch (error) {
          log(error instanceof Error ? error.message : "could not save");
        } finally {
          setBusy("");
        }
        return;
      }
      // Already saved (the potato line is on disk): Save still runs the
      // type check, so Ctrl+S catches it without an edit first.
      const found = checkTypes(fileText);
      log(found
        ? `Type error in ${currentFile}:${found.issue.line}: ${found.issue.message}`
        : `No simple type mismatches in ${currentFile}.`);
      // No view yank: the annotation shows in place; jumping to an
      // error is the visual debugger's explicit action, not saving's.
      return;
    }
    setBusy("Saving");
    try {
      // Linting applies on save only, unless the user opted into typing mode.
      // The textarea offset may include sandwiched-panel spacers; translate it.
      const savedScrollTop = editorRef.current?.scrollTop ?? 0;
      const savedSelectionEnd = editorRef.current?.selectionEnd ?? 0;
      const rawCaret = editorRef.current?.selectionStart ?? 0;
      const caret = paddedOffsetToReal(rawCaret, spacersForDisplayText(editorText));
      const savedSelectionEndReal = paddedOffsetToReal(
        savedSelectionEnd,
        spacersForDisplayText(editorText),
      );
      const effective = effectiveForFile(currentFile);
      let lintedEditor = lintCode(editorText, effective.lint);
      let nextFileText = lintedEditor;
      if (editorMode === "member" && selectedBlock && selectedMember) {
        const member = selectedBlock.memberBlocks.find((entry) => entry.name === selectedMember.memberName);
        if (member) nextFileText = fileText.slice(0, member.startOffset) + lintedEditor + fileText.slice(member.endOffset);
      } else if (editorMode === "block" && selectedBlock) {
        nextFileText =
          fileText.slice(0, selectedBlock.startOffset) + lintedEditor + fileText.slice(selectedBlock.endOffset);
      }
      // A block/member save still repairs stray imports elsewhere in the
      // file; the editor slice then re-reads its block from repaired text.
      // End-of-line and final-newline rules apply to the whole file.
      const assembledFileText = nextFileText;
      nextFileText = applyFileBasics(repairStrayImports(nextFileText), effective);
      // Opt-in ESLint fix on save: the project's own ESLint fixes the
      // assembled file before it lands. Unavailable never blocks the
      // save; the note says why it did not run.
      let eslintSaveNote = "";
      if (settings.eslintEnabled && settings.automation.eslintFixOnSave !== "off" && eslintFileSupported(currentFile)
        && (settings.automation.eslintFixOnSave === "on"
          || window.confirm(`Apply ESLint fixes to ${currentFile} as part of this save?`))) {
        const result = await eslintCall(currentFile, nextFileText, true);
        setEslintDisplayed({ key: `${project}::${currentFile}`, result });
        if (result.available && result.fixedText !== undefined) {
          if (result.fixedText !== nextFileText) {
            nextFileText = result.fixedText;
            eslintSaveNote = " ESLint fixes applied.";
          }
        } else if (!result.available) {
          eslintSaveNote = ` ${result.reason ?? "ESLint unavailable"}; saved without ESLint fixes.`;
        }
      } else if (settings.eslintEnabled && settings.automation.eslintFixOnSave === "ask" && eslintFileSupported(currentFile)) {
        eslintSaveNote = " ESLint fixes skipped (you declined).";
      }
      if (nextFileText !== assembledFileText) {
        // Repair/EOL/final-newline changed the whole file: re-read the
        // shown slice from what will land on disk, so the editor never
        // silently differs from the saved file (stale diagnostics).
        if (editorMode === "whole") {
          lintedEditor = nextFileText;
        } else if (editorMode === "block" && selectedBlock) {
          const candidate = parseBlocks(nextFileText, currentFile)
            .filter((entry) => entry.name === selectedBlock.name && entry.kind === selectedBlock.kind)
            .sort((left, right) =>
              Math.abs(left.startOffset - selectedBlock.startOffset)
              - Math.abs(right.startOffset - selectedBlock.startOffset))[0];
          if (candidate) lintedEditor = candidate.code;
        } else if (editorMode === "member" && selectedBlock && selectedMember) {
          const owner = parseBlocks(nextFileText, currentFile)
            .find((entry) => entry.name === selectedBlock.name && entry.kind === selectedBlock.kind);
          const member = owner?.memberBlocks.find((entry) => entry.name === selectedMember.memberName);
          if (member) lintedEditor = member.code;
        }
      }
      await apiJson(
        `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(currentFile)}`,
        { method: "PUT", body: nextFileText },
      );
      setFileText(nextFileText);
      draftsRef.current.delete(
        `${project}::${currentFile}::${editorMode === "member" && selectedMember ? `${selectedMember.className}.${selectedMember.memberName}` : editorMode === "block" && selectedBlock ? selectedBlock.id : "whole"}`,
      );
      setEditorText(lintedEditor);
      setSavedEditorText(lintedEditor);
      const found = checkTypes(nextFileText);
      const savedLabel = (editorMode === "member" && selectedMember ? `Saved ${selectedMember.className}.${selectedMember.memberName} (linting applied).` : editorMode === "block" && selectedBlock ? `Saved block ${selectedBlock.name} (linting applied).` : `Saved ${currentFile} (linting applied).`) + eslintSaveNote;
      log(found
        ? `${savedLabel} Type error line ${found.issue.line}: ${found.issue.message}`
        : savedLabel);
      await loadProjectFiles(project);
      // Preserve scroll and caret across save/lint/annotation changes.
      // Saving never yanks the view to an error or another line; only
      // explicit debugger jumps move the view.
      requestAnimationFrame(() => {
        const area = editorRef.current;
        if (!area) return;
        // A lint-changed save closes the peek as stale, so its spacer
        // is gone from the restored caret mapping.
        const spacers = spacersForDisplayText(lintedEditor, lintedEditor === editorText);
        const clamp = (offset: number) => Math.max(0, Math.min(offset, lintedEditor.length));
        const start = clamp(caret);
        const end = clamp(savedSelectionEndReal);
        area.selectionStart = realOffsetToPadded(start, spacers);
        area.selectionEnd = realOffsetToPadded(Math.max(start, end), spacers);
        area.scrollTop = savedScrollTop;
        prevCaretRef.current = area.selectionStart;
      });
    } catch (error) {
      log(error instanceof Error ? error.message : "could not save");
    } finally {
      setBusy("");
    }
  }, [project, currentFile, isDirty, editorMode, selectedBlock, selectedMember, editorText, fileText, loadProjectFiles, log, effectiveForFile, annotationDisplayLine, peekDisplayLine, settings.eslintEnabled, settings.automation.eslintFixOnSave, eslintCall]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (matchesBinding(event, settings.shortcuts.save)) {
        event.preventDefault();
        if (activeTab === "Unit tests" && testEditor) void saveTestEditor();
        else void saveEditor();
      }
      if (matchesBinding(event, settings.shortcuts.closeDialog)) {
        setProjectModalOpen(false);
        setSettingsModalOpen(false);
        setFindOpen(false);
        setHelpOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [saveEditor, activeTab, testEditor, project, loadProjectFiles, log, settings.shortcuts]);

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
    // Include the external-caller bands (incoming above, outgoing
    // below) so Fit view never crops the circles.
    const bandPoints = Object.values(externalLayoutRef.current);
    const minX = Math.min(...points.map((point) => point.x), ...bandPoints.map((point) => point.x)) - 24;
    const minY = Math.min(...points.map((point) => point.y), ...bandPoints.map((point) => point.y)) - 24;
    const maxX = Math.max(...blocks.map((block) => { const rect = blockRect(block.id); return rect.x + rect.width; }), ...bandPoints.map((point) => point.x + 185));
    const maxY = Math.max(...blocks.map((block) => { const rect = blockRect(block.id); return rect.y + rect.height; }), ...bandPoints.map((point) => point.y + 150));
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
        setDragPositions((previous) => ({
          ...previous,
          [`${currentFile}::${drag.blockId}`]: {
            x: drag.originX + (event.clientX - drag.startX) / zoom,
            y: drag.originY + (event.clientY - drag.startY) / zoom,
          },
        }));
      } else if (drag.kind === "pan") {
        if (!drag.moved && panMoved(drag.startX, drag.startY, event.clientX, event.clientY)) {
          drag.moved = true;
          setFitOn(false);
        }
        if (drag.moved) {
          setPan({ x: drag.originX + event.clientX - drag.startX, y: drag.originY + event.clientY - drag.startY });
        }
      } else if (drag.kind === "group") {
        const deltaX = (event.clientX - drag.startX) / zoom;
        const deltaY = (event.clientY - drag.startY) / zoom;
        setDragPositions((previous) => {
          const next = { ...previous };
          for (const [blockId, origin] of Object.entries(drag.origins)) {
            next[`${currentFile}::${blockId}`] = { x: origin.x + deltaX, y: origin.y + deltaY };
          }
          return next;
        });
      } else if (drag.kind === "external") {
        if (Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) > 3) drag.moved = true;
        setExternalPositions((previous) => ({
          ...previous,
          [drag.metaKey]: {
            x: drag.originX + (event.clientX - drag.startX) / zoom,
            y: drag.originY + (event.clientY - drag.startY) / zoom,
          },
        }));
      } else if (drag.kind === "title") {
        setTitleSlide(Math.max(-320, Math.min(0, drag.originSlide + event.clientX - drag.startX)));
      } else if (drag.kind === "slotResize") {
        const delta = drag.slot === "left" ? event.clientX - drag.startX
          : drag.slot === "right" ? drag.startX - event.clientX
          : drag.slot === "top" ? event.clientY - drag.startY
          : drag.startY - event.clientY;
        const size = Math.min(900, Math.max(140, drag.originSize + delta));
        setLayout((previous) => ({ ...previous, sizes: { ...previous.sizes, [drag.slot]: size } }));
      }
    }
    function onUp(event: PointerEvent) {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag?.kind === "pan" && shouldDeselectOnPanRelease({ ...drag, button: event.button })) {
        setSelectedGroupId("");
        setChainIds([]);
        setChainResults([]);
        setChainNote("");
        showWholeFile();
      }
      if (drag?.kind === "external" && drag.moved) {
        const position = externalPositions[drag.metaKey];
        if (position) {
          void saveMetadata({
            ...metadata,
            blocks: {
              ...metadata.blocks,
              [drag.metaKey]: { ...metadata.blocks[drag.metaKey], x: Math.round(position.x), y: Math.round(position.y) },
            },
          });
        }
      }
      if (drag?.kind === "box" || drag?.kind === "group") {
        const movedIds = drag.kind === "box" ? [drag.blockId] : Object.keys(drag.origins);
        const nextBlocks = { ...metadata.blocks };
        for (const blockId of movedIds) {
          const block = blocks.find((entry) => entry.id === blockId);
          const position = positions[blockId];
          if (block && position) {
            const key = metaKey(currentFile, block.name);
            nextBlocks[key] = { ...nextBlocks[key], x: Math.round(position.x), y: Math.round(position.y) };
          }
        }
        void saveMetadata({ ...metadata, blocks: nextBlocks });
      }
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [zoom, blocks, positions, externalPositions, currentFile, metadata, saveMetadata, showWholeFile]);

  // closeOpenTab closes one file tab; unsaved drafts stay stashed, so
  // closing never loses work, it just leaves the tab bar.
  async function closeOpenTab(path: string) {
    const result = closeFileTab(openTabs, path, currentFile);
    setOpenTabs(result.tabs);
    if (path === currentFile) {
      if (result.active) {
        await openFile(project, result.active, "activate").catch((error) => log(String(error)));
      } else {
        stashDraftRef.current();
        setCurrentFile("");
        setFileText("");
        setEditorText("");
        setSavedEditorText("");
        setSelectedBlockId("");
        setSelectedTreePath("");
      }
    }
  }

  async function createProject() {
    const name = newProjectName.trim();
    if (!name) {
      setNewProjectError("Enter a project name.");
      return;
    }
    setNewProjectError("");
    try {
      await apiJson("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const result = await apiJson<{ projects: ProjectInfo[] }>("/api/projects");
      setProjects(result.projects);
      setNewProjectName("");
      setNewProjectError("");
      setProjectModalOpen(false);
      await openProject(name);
      log(`Project ${name} created in the workspace folder.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "could not create project";
      setNewProjectError(message);
      log(message);
    }
  }

  async function deleteProject() {
    if (!deleteProjectTarget) return;
    const target = deleteProjectTarget;
    setDeleteProjectError("");
    try {
      await apiJson(`/api/projects?name=${encodeURIComponent(target.name)}`, { method: "DELETE" });
      const result = await apiJson<{ projects: ProjectInfo[] }>("/api/projects");
      setProjects(result.projects);
      setDeleteProjectTarget(null);
      log(`Project ${target.name} deleted.`);
      if (target.name === project) {
        if (result.projects[0]) await openProject(result.projects[0].name);
        else window.location.reload();
      }
    } catch (error) {
      setDeleteProjectError(error instanceof Error ? error.message : "could not delete project");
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
      const remainingTabs = removeTabsUnder(openTabs, selectedTreePath);
      setOpenTabs(remainingTabs);
      setTreeExpansion((previous) => removeTreeExpansionUnder(previous, selectedTreePath));
      setDirtyFiles((previous) => previous.filter((path) => path !== selectedTreePath && !path.startsWith(`${selectedTreePath}/`)));
      if (currentFile === selectedTreePath || currentFile.startsWith(`${selectedTreePath}/`)) {
        const neighbour = remainingTabs[remainingTabs.length - 1]?.path ?? "";
        if (neighbour) {
          await openFile(project, neighbour, "activate").catch(() => {});
        } else {
          setCurrentFile("");
          setFileText("");
          setEditorText("");
          setSavedEditorText("");
          setSelectedBlockId("");
        }
      }
      setSelectedTreePath("");
      await loadProjectFiles(project);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not delete entry");
    }
  }

  // moveTreeEntry moves a dragged file/folder into a folder ("" = root).
  // The server refuses overwrites and folder-into-itself; the tree, open
  // file path, and selection follow the move.
  async function moveTreeEntry(sourcePath: string, targetFolder: string) {
    if (!project || !sourcePath) return;
    const parent = sourcePath.includes("/") ? sourcePath.slice(0, sourcePath.lastIndexOf("/")) : "";
    if (parent === targetFolder) return;
    if (targetFolder === sourcePath || targetFolder.startsWith(`${sourcePath}/`)) {
      log(`Cannot move ${sourcePath} into itself or its own subfolder.`);
      return;
    }
    try {
      const result = await apiJson<{ moved: string }>(
        `/api/move?project=${encodeURIComponent(project)}&path=${encodeURIComponent(sourcePath)}&to=${encodeURIComponent(targetFolder)}`,
        { method: "POST" },
      );
      await loadProjectFiles(project);
      const remap = (path: string) =>
        path === sourcePath ? result.moved : path.startsWith(`${sourcePath}/`) ? `${result.moved}${path.slice(sourcePath.length)}` : path;
      if (currentFile === sourcePath || currentFile.startsWith(`${sourcePath}/`)) setCurrentFile(remap(currentFile));
      setOpenTabs((previous) => remapTabs(previous, sourcePath, result.moved));
      setDirtyFiles((previous) => previous.map(remap));
      setSelectedTreePath(result.moved);
      setTreeExpansion((previous) => remapTreeExpansion(previous, sourcePath, result.moved));
      log(`Moved ${sourcePath} to ${result.moved}.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not move entry");
    } finally {
      setDragTreePath("");
      setDropTreePath(null);
    }
  }

  async function saveProperties() {
    if (!selectedBlock) return;
    const key = metaKey(currentFile, scopeName);
    await saveMetadata({
      ...metadata,
      blocks: { ...metadata.blocks, [key]: { ...metadata.blocks[key], ...propertyDraft } },
    });
    log(`Saved properties for ${selectedBlock.name}.`);
  }

  // Caret line in whole-file view amber-highlights its block, no selection.
  function onEditorCaret() {
    const area = editorRef.current;
    if (!area) return;
    const text = showingTests ? testEditor.text : editorText;
    // Arrow keys can land the caret in a sandwiched-panel spacer, where
    // the panel covers it. Snap through to the next real line, or back up.
    if (area.selectionStart === area.selectionEnd) {
      const caret = area.selectionStart;
      let shift = 0;
      for (const spacer of editorSpacers) {
        const paddedStart = spacer.start + shift;
        if (caret > paddedStart && caret <= paddedStart + spacer.length) {
          const target = prevCaretRef.current <= paddedStart
            ? Math.min(area.value.length, paddedStart + spacer.length + 1)
            : paddedStart;
          area.selectionStart = target;
          area.selectionEnd = target;
          break;
        }
        shift += spacer.length;
      }
    }
    prevCaretRef.current = area.selectionStart;
    realSelectionRef.current = {
      start: paddedOffsetToReal(area.selectionStart, editorSpacers),
      end: paddedOffsetToReal(area.selectionEnd, editorSpacers),
    };
    const realCaret = realSelectionRef.current.start;
    const line = text.slice(0, realCaret).split("\n").length;
    setCaretLine(line);
    if (completion) {
      setCompletion({ ...completion, anchor: completionAnchorAt(text, realCaret) });
    }
    if (editorMode !== "whole") return;
    const block = blocks.find((entry) => line >= entry.startLine && line <= entry.endLine);
    setHighlightBlockId(block?.id ?? "");
  }


  // parsedRunInput reads the JSON run input, reporting bad JSON plainly.
  function parsedRunInput(): unknown {
    try {
      return JSON.parse(runInputText) as unknown;
    } catch {
      log("Sample input is not valid JSON.");
      return null;
    }
  }

  // resolveEntryForRun picks the one starting point a graph run begins
  // at: the highlighted block the user just clicked, else the file's
  // only entry point. Several (or none) highlights the candidates and
  // asks, instead of forcing one sample through every block.
  function resolveEntryForRun(): CodeBlock | null {
    const picked = entryPick.find((entry) => entry.blockId === selectedBlockId)
      ?? entryPick.find((entry) => entry.blockId === chainIds[0]);
    if (picked) {
      setEntryPick([]);
      setEntryPickSelection("");
      return blocks.find((block) => block.id === picked.blockId) ?? null;
    }
    // Every source file (TS/Vue included), like the scope entry list:
    // projectFiles is runnable JS only, so callers in TS/Vue files were
    // invisible and their blocks looked like (or missed) entry points.
    const entries = findEntryPoints(blocks, treeSourceFiles, currentFile);
    if (entries.length === 1) {
      setEntryPick([]);
      setEntryPickSelection("");
      return blocks.find((block) => block.id === entries[0].blockId) ?? null;
    }
    const candidates = entries.length
      ? entries
      : blocks
        .filter((block) => block.kind === "function" || block.kind === "class")
        .map((block) => ({
          file: currentFile, blockId: block.id, blockName: block.name,
          label: "starting point", reason: "no clear starting point found",
        }));
    setEntryPick(candidates);
    setEntryPickSelection("");
    // The starting-points list under the run controls carries the
    // title and the picks; no paragraph note repeating them.
    setDebuggerRunNote(null);
    return null;
  }

  // graphRunInput is what Run graph / Step feed the entry chain: Real
  // (project running, Auto) uses the newest captured real fields;
  // anything still missing gets a per-parameter guessed mock, labelled.
  // Sample fields only fill parameters a block actually asks for, and
  // only in Mock — manual pick or Auto while stopped — never over real.
  function graphRunInput(subset: CodeBlock[]): { input: Record<string, unknown>; label: string } | null {
    const sample = inputSource === "mock" ? parsedRunInput() : {};
    if (sample === null) return null;
    let realFields: Record<string, unknown> = {};
    let realLabel = "";
    if (inputSource === "real") {
      const choice = realDiagnosisFor(subset).choice;
      if (choice) {
        realFields = {
          ...(choice.body && typeof choice.body === "object" && !Array.isArray(choice.body)
            ? choice.body as Record<string, unknown> : {}),
          ...choice.values,
        };
        realLabel = choice.label;
      }
    }
    const adapted = adaptedRunInput(subset, sample, realFields, fileText);
    const parts = [inputSource === "real"
      ? (realLabel ? `real input (${realLabel})` : "real requested, no captured body yet")
      : "mock input"];
    if (adapted.guessedFields.length) {
      parts.push(`guessed mock fields: ${adapted.guessedFields.join(", ")}`);
    }
    return { input: adapted.input, label: parts.join("; ") };
  }

  // recordPerformance appends one measured run to metadata history
  // (cap 50). Fallback entries cover data/component results the
  // collector could not wrap; wrapped blocks are never double-counted.
  const recordPerformance = useCallback(
    async (
      source: string,
      collector: PerformanceCollector,
      fallback: { key: string; durationMs: number; ok: boolean }[] = [],
    ) => {
      for (const entry of fallback) collector.recordResult(entry.key, entry.durationMs, entry.ok);
      const measured = collector.snapshot();
      if (Object.keys(measured.blocks).length === 0) return;
      const current = metadataRef.current;
      const run = {
        at: new Date().toISOString(), source,
        timings: Object.fromEntries(
          Object.entries(measured.blocks).map(([key, sample]) => [key, sample.totalMs]),
        ),
        blocks: measured.blocks,
        memory: measured.memory,
      };
      const runs = [...current.performance.runs, run].slice(-50);
      await saveMetadata({ ...current, performance: { ...current.performance, runs } });
    },
    [saveMetadata],
  );

  async function runGraphAction() {
    if (graphScope !== "block") { scopeRunRef.current?.(); return; }
    if (!currentFile || blocks.length === 0) return;
    const entry = resolveEntryForRun();
    if (!entry) return; // candidates highlighted; user picks one first
    const subset = reachableBlocks(entry, blocks);
    const prepared = graphRunInput(subset);
    if (!prepared) {
      setDebuggerRunNote({ ok: false, text: "Run graph did not start: Sample input is not valid JSON." });
      return;
    }
    const input = prepared.input;
    setDebuggerRunNote({ ok: true, text: `Running graph from ${entry.name} (${prepared.label})…` });
    setBusy("Running graph");
    setDebugSnapshots([]);
    setSelectedSnapshotId("");
    try {
      const collector = new PerformanceCollector();
      const results = await runGraph(projectFiles, currentFile, subset, input, consoleSink, debugRunOptions(), collector);
      const byId: Record<string, RunResult> = {};
      for (const result of results) {
        const block = blocks.find((entry) => entry.name === result.blockName);
        if (block) byId[block.id] = result;
      }
      setBlockResults(byId);
      setBlockResultsAt(Date.now());
      const failed = results.find((result) => !result.ok);
      setFailedBlockId(failed ? (blocks.find((entry) => entry.name === failed.blockName)?.id ?? "") : "");
      const located = failed ? locateInStack(failed.stack, projectFiles) : null;
      setErrorAnnotation(
        failed
          ? { file: located?.file ?? currentFile, blockName: failed.blockName, message: failed.error, line: located?.line }
          : null,
      );
      const skipped = results.filter((result) => result.skipped);
      const ranOk = results.filter((result) => result.ok && !result.skipped).length;
      log(failed ? `Run failed in ${failed.blockName}: ${failed.error}` : `Graph run finished: ${results.length} blocks.`);
      setDebuggerRunNote(failed
        ? { ok: false, text: `Run graph from ${entry.name}: ${ranOk} ok${skipped.length ? `, ${skipped.length} not probed (${skipped.map((r) => r.blockName).join(", ")})` : ""} — ${failed.blockName} failed: ${failed.error}` }
        : { ok: true, text: `Run graph from ${entry.name} finished: ${ranOk} blocks ok${skipped.length ? `, ${skipped.length} not probed (${skipped.map((r) => r.blockName).join(", ")})` : ""} (${prepared.label}). Box output is on each block.` });
      if (failed) maybeAutoFix(`Graph run failed in ${failed.blockName}: ${failed.error}`);
      await recordPerformance("graph", collector, results.map((result) => ({
        key: metaKey(currentFile, result.blockName), durationMs: result.durationMs, ok: result.ok,
      })));
    } catch (error) {
      const message = error instanceof Error ? error.message : "graph run failed";
      log(message);
      // File-level failure (no block ran): annotate the file so the
      // error highlights at every graph scope, not only in this note.
      setFailedBlockId("");
      setErrorAnnotation({ file: currentFile, blockName: "", message, source: "run" });
      setDebuggerRunNote({ ok: false, text: `Run graph failed before finishing: ${message}` });
    } finally {
      setBusy("");
    }
  }

  runGraphRef.current = runGraphAction;

  // A scope run with one starting point opens its file, then runs it
  // here once that file's blocks are parsed. Selection/results from
  // before the delve stay put; Back on the scope bar returns.
  useEffect(() => {
    if (!pendingEntry || graphScope !== "block" || currentFile !== pendingEntry.file) return;
    if (!blocks.some((block) => block.id === pendingEntry.blockId)) return;
    const entry = pendingEntry;
    setEntryPick([entry]);
    setChainIds([entry.blockId]);
    setSelectedBlockId(entry.blockId);
    // pendingEntry clears inside the timer, not before it: clearing it
    // here re-ran this effect, whose cleanup cancelled the timer, so
    // the scope run cancelled itself before it ever ran.
    const timer = window.setTimeout(() => {
      setPendingEntry(null);
      void runGraphRef.current?.();
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingEntry, graphScope, currentFile, blocks]);

  // stepGraphAction runs one block per click, in dependency order, so the
  // graph shows values arriving block by block. Reset starts over.
  async function stepGraphAction() {
    if (!currentFile || blocks.length === 0 || debugPause) return;
    if (!stepRunRef.current) {
      const entry = resolveEntryForRun();
      if (!entry) return; // candidates highlighted; user picks one first
      const subset = reachableBlocks(entry, blocks);
      const prepared = graphRunInput(subset);
      if (!prepared) {
        setDebuggerRunNote({ ok: false, text: "Step did not start: Sample input is not valid JSON." });
        return;
      }
      const input = prepared.input;
      try {
        setDebugSnapshots([]);
        setSelectedSnapshotId("");
        stepCollectorRef.current = new PerformanceCollector();
        stepRunRef.current = createStepRun(projectFiles, currentFile, subset, input, consoleSink, debugRunOptions(), stepCollectorRef.current);
      } catch (error) {
        const message = error instanceof Error ? error.message : "step run could not start";
        log(message);
        setErrorAnnotation({ file: currentFile, blockName: "", message, source: "run" });
        setDebuggerRunNote({ ok: false, text: `Step could not start: ${message}` });
        return;
      }
      setBlockResults({});
      setFailedBlockId("");
      setErrorAnnotation((previous) =>
        previous && (previous.source === "live" || previous.source === "type") ? previous : null);
      log(`Stepping ${stepRunRef.current.order.length} blocks in dependency order. Click Step for each one.`);
      setDebuggerRunNote({ ok: true, text: `Stepping ${stepRunRef.current.order.length} blocks — click Step for each one.` });
    }
    const stepRun = stepRunRef.current;
    const result = await stepRun.next();
    if (!result) {
      stepRunRef.current = null;
      setStepState(null);
      log("Step run finished.");
      setDebuggerRunNote({ ok: true, text: "Step run finished." });
      return;
    }
    const block = blocks.find((entry) => entry.name === result.blockName);
    if (block) {
      setBlockResults((previous) => ({ ...previous, [block.id]: result }));
      setBlockResultsAt(Date.now());
      setHighlightBlockId(block.id);
    }
    setStepState({
      index: stepRun.results.length,
      total: stepRun.order.length,
      currentId: block?.id ?? "",
    });
    if (!result.ok) {
      setFailedBlockId(block?.id ?? "");
      const located = locateInStack(result.stack, projectFiles);
      // A stack frame in another file (or generated code) must not move
      // the annotation off the stepped block in the open file.
      const useLocated = located && located.file === currentFile;
      setErrorAnnotation({
        file: currentFile,
        blockName: result.blockName,
        message: result.error,
        line: useLocated ? located.line : block?.startLine,
        source: "run",
      });
      log(`Step failed in ${result.blockName}: ${result.error}`);
      setDebuggerRunNote({ ok: false, text: `Step ${stepRun.results.length}/${stepRun.order.length}: ${result.blockName} failed: ${result.error}` });
    } else {
      // This block ran clean now: its old run annotation is stale.
      // Live/type annotations and other blocks' failures stay.
      setErrorAnnotation((previous) =>
        previous && previous.source !== "live" && previous.source !== "type"
          && previous.blockName === result.blockName
          ? null
          : previous);
      setFailedBlockId((previous) => (previous === block?.id ? "" : previous));
    }
    if (result.ok) {
      setDebuggerRunNote({ ok: true, text: result.skipped
        ? `Step ${stepRun.results.length}/${stepRun.order.length}: ${result.blockName} not probed — ${result.skipped}`
        : `Step ${stepRun.results.length}/${stepRun.order.length}: ${result.blockName} -> ${displayValue(result.output, 200)}` });
    }
    if (stepRun.results.length >= stepRun.order.length) {
      stepRunRef.current = null;
      log(`Step run finished: ${stepRun.results.length} blocks.`);
      if (stepCollectorRef.current) {
        await recordPerformance("step run", stepCollectorRef.current, stepRun.results.map((entry) => ({
          key: metaKey(currentFile, entry.blockName), durationMs: entry.durationMs, ok: entry.ok,
        })));
        stepCollectorRef.current = null;
      }
    }
  }

  function resetStepRun() {
    if (debugResumeRef.current) resumeDebug("stop");
    setEntryPick([]);
    setEntryPickSelection("");
    stepRunRef.current = null;
    stepCollectorRef.current = null;
    setStepState(null);
    setHighlightBlockId("");
    setFailedBlockId("");
    setBlockResults({});
    setDebuggerRunNote(null);
    setDebugSnapshots([]);
    setSelectedSnapshotId("");
    setErrorAnnotation((previous) =>
      previous && previous.source !== "live" && previous.source !== "type" ? null : previous);
    log("Graph run reset.");
  }

  // Tests grouped per block, with selected/file/all run scopes like Space.
  const collectedTests = useMemo(() => parseTestList(projectFiles), [projectFiles]);
  const testGroupName = (test: TestCase) => testGroupLabel(test, blocks.map((block) => block.name));
  const selectedTests = scopeName
    ? collectedTests.filter((test) => test.blockName === scopeName || test.description.includes(scopeName))
    : [];
  const fileTests = collectedTests.filter((test) => {
    const base = currentFile.replace(/\.test\.(js|mjs|cjs)$/, "").replace(/\.(js|mjs|cjs)$/, "");
    return test.file.replace(/\.test\.(js|mjs|cjs)$/, "") === base || blocks.some((block) => block.name === test.blockName);
  });
  const visibleTests = scopeName ? selectedTests : fileTests;
  const groupedVisibleTests = [...visibleTests.reduce((groups, test) => {
    const group = testGroupName(test);
    groups.set(group, [...(groups.get(group) ?? []), test]);
    return groups;
  }, new Map<string, TestCase[]>()).entries()];

  // Spec cards for the selected block, read from the .test.js files where
  // spec tests already live. Editing a card rewrites only that call.
  const selectedSpecs = useMemo(
    () => scopeName
      ? projectFiles
          .filter((file) => file.path.includes(".test."))
          .flatMap((file) => parseSpecTests(file.path, file.text))
          .filter((spec) => spec.blockName === scopeName)
      : [],
    [projectFiles, scopeName],
  );
  const specKey = (spec: SpecTest) => `${spec.file}:${spec.startOffset}:${spec.index}`;
  const specDraft = (spec: SpecTest): SpecCardDraft => specDrafts[specKey(spec)] ?? specDraftOf(spec);

  function updateSpecDraft(spec: SpecTest, patch: Partial<SpecCardDraft>) {
    const key = specKey(spec);
    setSpecDrafts((previous) => ({
      ...previous,
      [key]: { ...(previous[key] ?? specDraftOf(spec)), ...patch, error: undefined },
    }));
  }

  // writeTestFile saves one test file, refusing to clobber unsaved editor
  // text for that same file. Returns false when it refused.
  async function writeTestFile(path: string, text: string): Promise<boolean> {
    if (!project) return false;
    if (testEditor?.path === path && testEditor.text !== testEditor.saved) {
      log(`Save ${path} in the editor first, then edit its test cards.`);
      return false;
    }
    await apiJson(
      `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`,
      { method: "PUT", body: text },
    );
    if (testEditor?.path === path) setTestEditor({ path, text, saved: text });
    return true;
  }

  // saveSpecCard validates and writes one edited card (on blur).
  async function saveSpecCard(spec: SpecTest) {
    const key = specKey(spec);
    const draft = specDrafts[key];
    if (!draft) return;
    const saved = specDraftOf(spec);
    if (draft.title === saved.title && draft.inputText === saved.inputText && draft.expectedText === saved.expectedText) {
      setSpecDrafts((previous) => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
      return;
    }
    const checked = validateSpecDraft(draft);
    if (!checked.ok) {
      setSpecDrafts((previous) => ({ ...previous, [key]: { ...draft, error: checked.error } }));
      log(checked.error);
      return;
    }
    const file = projectFiles.find((entry) => entry.path === spec.file);
    if (!file) return;
    try {
      if (!(await writeTestFile(spec.file, replaceSpecTest(file.text, spec, checked)))) return;
      setSpecDrafts((previous) => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
      await loadProjectFiles(project);
      log(`Saved test "${checked.description}" in ${spec.file}.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not save test");
    }
  }

  async function deleteSpecCard(spec: SpecTest) {
    const file = projectFiles.find((entry) => entry.path === spec.file);
    if (!file) return;
    try {
      if (!(await writeTestFile(spec.file, deleteSpecTest(file.text, spec)))) return;
      setSpecDrafts((previous) => {
        const next = { ...previous };
        delete next[specKey(spec)];
        return next;
      });
      await loadProjectFiles(project);
      log(`Deleted test "${spec.description}" from ${spec.file}.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not delete test");
    }
  }

  // flushSpecDrafts writes every edited selected card before a run, so
  // runs use what the cards show. Null means a card is invalid: no run.
  async function flushSpecDrafts(): Promise<ProjectFile[] | null> {
    const edited = selectedSpecs.filter((spec) => specDrafts[specKey(spec)]);
    if (edited.length === 0) return projectFiles;
    const checkedByKey = new Map<string, { description: string; input: unknown; expected: unknown }>();
    for (const spec of edited) {
      const draft = specDrafts[specKey(spec)];
      const checked = validateSpecDraft(draft);
      if (!checked.ok) {
        setSpecDrafts((previous) => ({ ...previous, [specKey(spec)]: { ...draft, error: checked.error } }));
        log(checked.error);
        return null;
      }
      checkedByKey.set(specKey(spec), checked);
    }
    try {
      const byFile = new Map<string, SpecTest[]>();
      for (const spec of edited) byFile.set(spec.file, [...(byFile.get(spec.file) ?? []), spec]);
      for (const [path, specs] of byFile) {
        const file = projectFiles.find((entry) => entry.path === path);
        if (!file) continue;
        // Rewrite from the last call backwards so offsets stay valid.
        let text = file.text;
        for (const spec of [...specs].sort((a, b) => b.startOffset - a.startOffset)) {
          text = replaceSpecTest(text, spec, checkedByKey.get(specKey(spec))!);
        }
        if (!(await writeTestFile(path, text))) return null;
      }
      setSpecDrafts((previous) => {
        const next = { ...previous };
        for (const spec of edited) delete next[specKey(spec)];
        return next;
      });
      return await loadProjectFiles(project);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not save test cards");
      return null;
    }
  }

  // runTestsAction is the one test runner: Unit tests tab and the
  // agent run_tests job both land results here. Agent runs return the
  // results, rethrow load errors, and never trigger auto-fix.
  async function runTestsAction(
    testsToRun: TestCase[] = visibleTests,
    scopeLabel = scopeName || currentFile || "file",
    files: ProjectFile[] = projectFiles,
    options: { fromAgent?: boolean } = {},
  ): Promise<TestResult[]> {
    setBusy("Running unit tests");
    try {
      const wanted = new Set(testsToRun.map((test) => `${test.file}::${test.blockName}::${test.description}`));
      const realTests = collectTests(files, consoleSink).filter((test) =>
        wanted.has(`${test.file}::${test.blockName}::${test.description}`),
      );
      const collector = new PerformanceCollector();
      const results = await runTests(files, realTests, consoleSink, collector);
      setTestResults((previous) => {
        const merged = new Map(previous.map((result) => [`${result.test.file}::${result.test.blockName}::${result.test.description}`, result]));
        for (const result of results) merged.set(`${result.test.file}::${result.test.blockName}::${result.test.description}`, result);
        return [...merged.values()];
      });
      const fallback = new Map<string, { key: string; durationMs: number; ok: boolean }>();
      for (const result of results) {
        if (!result.test.blockName) continue;
        const key = metaKey(blockFileIn(files, result.test.blockName) ?? currentFile, result.test.blockName);
        const entry = fallback.get(key) ?? { key, durationMs: 0, ok: true };
        entry.durationMs += result.durationMs;
        entry.ok = entry.ok && result.ok;
        fallback.set(key, entry);
      }
      const firstFailure = results.find((result) => !result.ok);
      if (firstFailure?.test.blockName) {
        const located = locateInStack(firstFailure.stack, files);
        setErrorAnnotation({
          file: located?.file ?? currentFile,
          blockName: firstFailure.test.blockName,
          message: firstFailure.error,
          line: located?.line,
        });
        const failedBlock = blocks.find((entry) => entry.name === firstFailure.test.blockName);
        if (failedBlock) setFailedBlockId(failedBlock.id);
      } else if (!firstFailure) setErrorAnnotation(null);
      const passed = results.filter((result) => result.ok).length;
      log(`Unit tests (${scopeLabel}): ${passed}/${results.length} passed.`);
      if (!options.fromAgent && passed < results.length) maybeAutoFix(`Unit tests failing: ${results.filter((result) => !result.ok).map((result) => `${result.test.description}: ${result.error}`).join("; ")}`);
      await recordPerformance("unit tests", collector, [...fallback.values()]);
      return results;
    } catch (error) {
      log(error instanceof Error ? error.message : "unit tests failed to run");
      if (options.fromAgent) throw error;
      return [];
    } finally {
      setBusy("");
    }
  }

  // runTestsScope flushes edited cards first, then runs one scope from
  // the freshly loaded files.
  async function runTestsScope(scope: "selected" | "file" | "all") {
    setTestRunNote("Running tests…");
    const files = await flushSpecDrafts();
    if (!files) { setTestRunNote("Could not load project files to run tests."); return; }
    const nativeFile = files.some((file) => /\.test\./.test(file.path)
      && /(?:require\(|from\s+)["'](?:node:test|vitest|jest)["']/.test(file.text));
    if ((nativeFile || nativeSuites.length > 0) && scope !== "selected") {
      try {
        const result = await runNativeSuite();
        setTestRunNote(result.summary);
      } catch (error) {
        setTestRunNote(error instanceof Error ? error.message : "Native tests failed to run.");
      }
      return;
    }
    const all = parseTestList(files);
    const testsToRun = scope === "all"
      ? all
      : scope === "selected"
        ? all.filter((test) => test.blockName === scopeName || test.description.includes(scopeName))
        : all.filter((test) => {
            const base = currentFile.replace(/\.test\.(js|mjs|cjs)$/, "").replace(/\.(js|mjs|cjs)$/, "");
            return test.file.replace(/\.test\.(js|mjs|cjs)$/, "") === base || blocks.some((block) => block.name === test.blockName);
          });
    const results = await runTestsAction(testsToRun, scope === "selected" ? scopeName : scope === "file" ? currentFile : "all", files);
    setTestRunNote(results.length
      ? `Unit tests: ${results.filter((result) => result.ok).length}/${results.length} passed.`
      : "No runnable spec tests found. Native tests run with Run suite below.");
  }

  // chosenNativeSuite resolves the saved choice against detected
  // suites; custom carries the typed command. Null = nothing chosen
  // and nothing detected.
  function chosenNativeSuite(choice: NativeChoice = nativeChoice, suites: NativeSuite[] = nativeSuites): NativeSuite | { error: string } | null {
    if (choice.suiteId === "custom") {
      const split = splitCustomCommand(choice.customCommand);
      if ("error" in split) return split;
      return {
        id: "custom", runner: "custom", label: "Custom command",
        dir: choice.customDir.trim().replace(/^\/+|\/+$/g, ""),
        command: split.argv, evidence: "typed by you",
      };
    }
    return suites.find((suite) => suite.id === choice.suiteId) ?? suites[0] ?? null;
  }

  async function saveNativeChoice(choice: NativeChoice) {
    setNativeChoice(choice);
    await saveMetadata({ ...metadataRef.current, nativeTestSuite: choice });
  }

  // runNativeSuite runs the chosen suite in the agent container
  // (checkpoint first, argv without a shell) and parses the result.
  async function runNativeSuite(
    choice: NativeChoice = nativeChoice,
    suites: NativeSuite[] = nativeSuites,
  ): Promise<NativeResult> {
    const suite = chosenNativeSuite(choice, suites);
    if (!suite) throw new Error("No native test suite detected. Pick Custom command and type one.");
    if ("error" in suite) throw new Error(suite.error);
    setBusy("Running native tests");
    setNativeError("");
    log(`Running native tests: ${suite.label} — ${suite.command.join(" ")} (agent container, output lands here when it finishes, 5 minute cap).`);
    try {
      const body = await apiJson<{ code: number; stdout: string; stderr: string }>(
        "/api/agent/run",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            project, dir: suite.dir, command: suite.command, timeoutMs: 300000,
          }),
        },
      );
      const result = parseNativeResult(suite, body.code, body.stdout ?? "", body.stderr ?? "");
      setNativeResult(result);
      log(result.summary);
      for (const failure of result.failures.slice(0, 10)) {
        log(`  ✕ ${failure.name}${failure.detail ? ` — ${failure.detail}` : ""}`);
      }
      if (result.status !== "passed" && result.failures.length === 0 && result.outputTail) {
        // No parsed failures: the output tail is the explanation
        // (compile error, browser start failure), so it lands in
        // the console, where it is visible without opening the panel expander.
        for (const line of result.outputTail.split("\n").slice(-12)) {
          if (line.trim()) log(`  ${line.trimEnd()}`);
        }
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "native tests failed to run";
      setNativeError(message);
      log(message);
      throw error;
    } finally {
      setBusy("");
    }
  }

  // matchingTestPath is the native test file beside the open source
  // (PostCard.vue -> PostCard.test.ts); harnessTestPath is Codecelot's
  // own spec-card file. Drafted tests go to the matching file, never
  // inside the component/source itself.
  const matchingTestPath = matchingTestFile(currentFile);
  const harnessTestPath = harnessTestFile(currentFile);
  const inSourceTestsUsed = useMemo(
    () => usesInSourceVitest([...sourceFiles, ...liveSourceFiles, ...projectFiles]),
    [sourceFiles, liveSourceFiles, projectFiles],
  );

  async function addTestAction() {
    if (!project || !currentFile) return;
    if (!scopeName) {
      log("Select a block in the graph first, then Add test creates a card for it.");
      return;
    }
    setBusy("Adding test");
    try {
      const existing = projectFiles.find((file) => file.path === harnessTestPath);
      const text = appendSpecTest(existing?.text ?? `// Unit tests for ${currentFile}.\n`, {
        blockName: scopeName,
        description: "New test",
        input: {},
        expected: {},
      });
      if (!(await writeTestFile(harnessTestPath, text))) return;
      const loaded = await loadProjectFiles(project);
      const updated = loaded.find((file) => file.path === harnessTestPath);
      if (updated) setTestEditor({ path: updated.path, text: updated.text, saved: updated.text });
      log(`Test card added for ${scopeName} in ${harnessTestPath}. Edit its title, input, and expected output.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not add test");
    } finally {
      setBusy("");
    }
  }

  // Rule draft follows selection: block rules, or project rules when none.
  useEffect(() => {
    setRuleDraft(
      scopeName
        ? (metadata.blockRules[metaKey(currentFile, scopeName)] ?? [])
        : metadata.projectRules,
    );
    setExpandedRules(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBlockId, selectedMember, currentFile]);

  // refreshRuleDraftFromMeta shows persisted rules in the card list.
  // Unsaved card edits win unless force is set (an accepted agent rule
  // must appear at once, which was the reported invisible-rule bug).
  function refreshRuleDraftFromMeta(meta: ProjectMeta, force = false) {
    if (!force && JSON.stringify(ruleDraft) !== JSON.stringify(savedScopeRules())) return;
    setRuleDraft(scopeName
      ? (meta.blockRules[metaKey(currentFile, scopeName)] ?? [])
      : meta.projectRules);
  }

  async function saveRulesAction() {
    setBusy("Saving rules");
    try {
      const saved = scopeName
        ? await saveMetadata({ ...metadata, blockRules: { ...metadata.blockRules, [metaKey(currentFile, scopeName)]: ruleDraft } })
        : await saveMetadata({ ...metadata, projectRules: ruleDraft });
      if (saved) log(scopeName ? `Saved rules for ${scopeName}.` : "Saved project rules.");
    } finally {
      setBusy("");
    }
  }

  // savedScopeRules is the persisted list for the current scope, used
  // by the card switch/remove so they take effect at once without
  // saving unrelated draft edits.
  function savedScopeRules(): Rule[] {
    return scopeName
      ? (metadata.blockRules[metaKey(currentFile, scopeName)] ?? [])
      : metadata.projectRules;
  }

  async function persistScopeRules(rules: Rule[]): Promise<boolean> {
    return scopeName
      ? saveMetadata({ ...metadata, blockRules: { ...metadata.blockRules, [metaKey(currentFile, scopeName)]: rules } })
      : saveMetadata({ ...metadata, projectRules: rules });
  }

  // toggleRule flips one card's switch and persists it right away, so
  // the next Check rules already skips (or runs) it. A rule that only
  // exists in the draft just flips there until Save.
  async function toggleRule(index: number, enabled: boolean) {
    setRuleDraft(ruleDraft.map((entry, at) => (at === index ? { ...entry, enabled } : entry)));
    const saved = savedScopeRules();
    if (index >= saved.length) return;
    if (!await persistScopeRules(saved.map((entry, at) => (at === index ? { ...entry, enabled } : entry)))) return;
    log(`Rule ${enabled ? "on" : "off"}: ${ruleDraft[index]?.text || "untitled rule"}${enabled ? "" : " (skipped when checking)"}.`);
  }

  // removeRule deletes one card from the draft and, when it was saved,
  // from the persisted list at once.
  async function removeRule(index: number) {
    const removed = ruleDraft[index];
    setRuleDraft(ruleDraft.filter((_, at) => at !== index));
    setExpandedRules(new Set([...expandedRules]
      .filter((at) => at !== index)
      .map((at) => (at > index ? at - 1 : at))));
    const saved = savedScopeRules();
    if (index < saved.length && !await persistScopeRules(saved.filter((_, at) => at !== index))) return;
    log(`Rule removed: ${removed?.text || "untitled rule"}.`);
  }

  // clearSavedCounterexamples empties one rule's replay list in the
  // draft and, when saved, in the persisted list at once.
  async function clearSavedCounterexamples(index: number) {
    setRuleDraft(ruleDraft.map((entry, at) => (
      at === index ? { ...entry, savedCounterexamples: [] } : entry
    )));
    const saved = savedScopeRules();
    if (index < saved.length && !await persistScopeRules(saved.map((entry, at) => (
      at === index ? { ...entry, savedCounterexamples: [] } : entry
    )))) return;
    log("Saved counterexamples cleared for this rule.");
  }

  // checkRulesAction is the one rule checker: Rules tab and the agent
  // check_rules job both land results here. Agent runs may filter to
  // one file/block, pass fresh files/metadata, and get results back.
  async function checkRulesAction(options: {
    file?: string;
    block?: string;
    files?: ProjectFile[];
    sourceFiles?: ProjectFile[];
    meta?: ProjectMeta;
    fromAgent?: boolean;
  } = {}): Promise<RuleResult[]> {
    const parsedInput = parsedRunInput();
    if (parsedInput === null && !options.fromAgent) return [];
    const input = parsedInput ?? {};
    const files = options.files ?? projectFiles;
    // Project static rules scan every source file as whole text, not
    // just runnable JS blocks: Vue setup and code outside blocks
    // count. A check from the editor overlays the open file's unsaved
    // text; agent/recheck runs pass fresh disk sources instead.
    const allSources = options.sourceFiles ?? (() => {
      const known = sourceFiles.length ? sourceFiles : liveSourceFiles.length ? liveSourceFiles : projectFiles;
      if (!currentFile || !isRuleSourcePath(currentFile)) return known;
      const byPath = new Map(known.map((file) => [file.path, file]));
      byPath.set(currentFile, { path: currentFile, text: lspWholeText });
      return [...byPath.values()];
    })();
    const meta = options.meta ?? metadata;
    setBusy("Checking rules");
    try {
      const ruleBlocksByFile = allSources
        .map((file) => {
          const parsed = parseBlocks(file.text, file.path);
          const memberBlocks = parsed.flatMap((block) =>
            block.memberBlocks.map((member) => ({
              ...block,
              id: `${block.name}.${member.name}@${member.startLine}`,
              name: `${block.name}.${member.name}`,
              kind: "function" as const,
              startLine: member.startLine,
              endLine: member.endLine,
              startOffset: member.startOffset,
              endOffset: member.endOffset,
              code: member.code,
              inputs: member.inputs,
              outputs: ["result"],
              members: [],
              memberBlocks: [],
              calls: [],
            })),
          );
          return { file: file.path, blocks: [...parsed, ...memberBlocks] };
        });
      // Agent filter: one file and/or one block (a class name includes
      // its members). Project rules then check only what is in scope.
      let blocksByFile = ruleBlocksByFile;
      if (options.file) {
        blocksByFile = blocksByFile.filter((entry) => entry.file === options.file);
        if (blocksByFile.length === 0) {
          throw new Error(`check_rules: no source file ${options.file} in this project.`);
        }
      }
      if (options.block) {
        const wanted = options.block;
        blocksByFile = blocksByFile
          .map((entry) => ({
            file: entry.file,
            blocks: entry.blocks.filter(
              (block) => block.name === wanted || block.name.startsWith(`${wanted}.`),
            ),
          }))
          .filter((entry) => entry.blocks.length > 0);
        if (blocksByFile.length === 0) {
          throw new Error(`check_rules: no block ${wanted} found${options.file ? ` in ${options.file}` : ""}.`);
        }
      }
      // Static scan scope follows the same filter: whole project, one
      // file's whole text, or the selected blocks' text padded to its
      // real lines so locations still report file:line. A class and
      // its members overlap, so contained blocks drop out.
      const scopedSources = options.block
        ? blocksByFile.flatMap((entry) => {
            const widestFirst = [...entry.blocks]
              .sort((left, right) => (right.endOffset - right.startOffset) - (left.endOffset - left.startOffset));
            const kept: typeof entry.blocks = [];
            for (const block of widestFirst) {
              if (!kept.some((other) => block.startOffset >= other.startOffset && block.endOffset <= other.endOffset)) {
                kept.push(block);
              }
            }
            return kept.map((block) => ({
              path: entry.file,
              text: "\n".repeat(Math.max(0, block.startLine - 1)) + block.code,
            }));
          })
        : options.file
          ? allSources.filter((file) => file.path === options.file)
          : allSources;
      const results = await checkRules(
        files,
        blocksByFile,
        meta.blockRules,
        meta.projectRules,
        input,
        consoleSink,
        async (obligation) => {
          try {
            return await apiJson<{ status: "sat" | "unsat" | "unknown" | "unavailable"; model?: string; detail?: string }>(
              "/api/proof/check",
              { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ obligation }) },
            );
          } catch (error) {
            return { status: "unavailable" as const, detail: error instanceof Error ? error.message : "solver unreachable" };
          }
        },
        {
          sourceFiles: scopedSources,
          pureExecutor: createPureBlockExecutor({
            project,
            sourceFiles: allSources,
            post: (path, body) => apiJson<PureBlockBatchResult>(path, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
          }),
        },
      );
      // Persist new counterexamples on their rules so the next check
      // replays them first, and clear stale saved cases whose keys no
      // longer match the rule domain. Only input counterexamples are
      // saved; a solver model string is evidence, not a replayable input.
      let savedCounterexampleCount = 0;
      let clearedSavedCounterexampleCount = 0;
      {
        let nextMeta = meta;
        const withCounterexamples = (
          rules: Rule[],
          index: number,
          cleaned: Record<string, unknown>[] | undefined,
          input: Record<string, unknown> | undefined,
          cleared: number,
        ) => {
          const rule = rules[index];
          if (!rule) return rules;
          const existing = cleaned ?? rule.savedCounterexamples ?? [];
          const next = input && !existing.some((entry) => JSON.stringify(entry) === JSON.stringify(input))
            ? [...existing, input].slice(-20)
            : existing;
          if (JSON.stringify(next) === JSON.stringify(rule.savedCounterexamples ?? [])) return rules;
          if (input && next.length > existing.length) savedCounterexampleCount += 1;
          clearedSavedCounterexampleCount += cleared;
          return rules.map((entry, at) => at === index
            ? { ...entry, savedCounterexamples: next }
            : entry);
        };
        for (const result of results) {
          const cleaned = result.evidence?.savedCounterexamples;
          const input = result.evidence?.savedCounterexample;
          if ((!cleaned && !input) || result.ruleIndex === undefined || !result.ruleKey) continue;
          const cleared = result.evidence?.clearedSavedCounterexamples ?? 0;
          if (result.ruleKey === "project") {
            const rules = withCounterexamples(
              nextMeta.projectRules, result.ruleIndex, cleaned, input, cleared,
            );
            if (rules !== nextMeta.projectRules) nextMeta = { ...nextMeta, projectRules: rules };
          } else {
            const current = nextMeta.blockRules[result.ruleKey] ?? [];
            const rules = withCounterexamples(current, result.ruleIndex, cleaned, input, cleared);
            if (rules !== current) {
              nextMeta = { ...nextMeta, blockRules: { ...nextMeta.blockRules, [result.ruleKey]: rules } };
            }
          }
        }
        if (savedCounterexampleCount > 0 || clearedSavedCounterexampleCount > 0) {
          const draftMatchesSaved = JSON.stringify(ruleDraft) === JSON.stringify(savedScopeRules());
          await saveMetadata(nextMeta);
          if (draftMatchesSaved) refreshRuleDraftFromMeta(nextMeta, true);
        }
      }
      setRuleResults(results);
      const held = results.filter((result) => result.ok === true).length;
      const disabled = results.filter((result) => result.label === "disabled").length;
      const unchecked = results.filter((result) => result.ok === null && result.label !== "disabled").length;
      log(`Rules: ${held} held, ${results.length - held - unchecked - disabled} broken${unchecked ? `, ${unchecked} not checked` : ""}${disabled ? `, ${disabled} skipped (disabled)` : ""}${savedCounterexampleCount ? `; ${savedCounterexampleCount} counterexample${savedCounterexampleCount === 1 ? "" : "s"} saved for replay` : ""}${clearedSavedCounterexampleCount ? `; ${clearedSavedCounterexampleCount} stale saved counterexample${clearedSavedCounterexampleCount === 1 ? "" : "s"} cleared` : ""}. Labels say how strong each check is.`);
      if (!options.fromAgent && results.some((result) => result.ok === false)) maybeAutoFix(`Rules broken: ${results.filter((result) => result.ok === false).map((result) => `${result.rule.text}: ${result.detail}`).join("; ")}`);
      return results;
    } catch (error) {
      log(error instanceof Error ? error.message : "rule check failed");
      if (options.fromAgent) throw error;
      return [];
    } finally {
      setBusy("");
    }
  }

  // Test editor follows the Unit tests tab: editor shows the test file.
  useEffect(() => {
    if (activeTab !== "Unit tests" || !harnessTestPath) return;
    const existing = projectFiles.find((file) => file.path === harnessTestPath);
    const saved = existing?.text ?? "";
    const draft = draftsRef.current.get(`${project}::${harnessTestPath}::test`);
    setTestEditor({ path: harnessTestPath, text: draft ?? saved, saved });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, harnessTestPath]);

  async function saveTestEditor() {
    if (!project || !testEditor) return;
    setBusy("Saving tests");
    try {
      const effective = effectiveForFile(testEditor.path);
      const linted = applyFileBasics(lintCode(testEditor.text, effective.lint), effective);
      await apiJson(
        `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(testEditor.path)}`,
        { method: "PUT", body: linted },
      );
      draftsRef.current.delete(`${project}::${testEditor.path}::test`);
      localStorage.setItem("codecelot.drafts", JSON.stringify(Object.fromEntries(draftsRef.current)));
      setTestEditor({ ...testEditor, text: linted, saved: linted });
      await loadProjectFiles(project);
      log(`Saved ${testEditor.path}.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not save tests");
    } finally {
      setBusy("");
    }
  }

  // Debugger Todo app: Todo CRUD when the project has those blocks.
  const hasTodoPreview = ["validateTitle", "createTodo", "listTodos", "toggleTodo", "renameTodo", "deleteTodo"].every(
    (name) => projectFiles.some((file) => parseBlocks(file.text, file.path).some((block) => block.name === name)),
  );

  async function previewCall(blockName: string, input: unknown): Promise<RunResult> {
    const registry = loadRegistry(projectFiles, consoleSink);
    const result = await callBlock(registry, blockName, input);
    const block = blocks.find((entry) => entry.name === blockName);
    if (block) setBlockResults((previous) => ({ ...previous, [block.id]: result }));
    if (!result.ok) {
      setFailedBlockId(block?.id ?? "");
      const located = locateInStack(result.stack, projectFiles);
      setErrorAnnotation({ file: located?.file ?? currentFile, blockName, message: result.error, line: located?.line });
      setPreviewError({ block: blockName, message: result.error, stack: result.stack });
    } else {
      setFailedBlockId("");
      setErrorAnnotation(null);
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
      const output = shown.output as { message?: string; status?: string; durationMs?: number } | undefined;
      const confirmationOutput = confirmation.output as { message?: string; status?: string; durationMs?: number } | undefined;
      const message = output?.message ?? confirmationOutput?.message;
      if (shown.ok && message) {
        // Duration and status come from the project's toast nodes.
        const durationMs = Math.min(15000, Math.max(500, output?.durationMs ?? confirmationOutput?.durationMs ?? 3000));
        setPreviewToast({ message, status: output?.status ?? confirmationOutput?.status ?? "ok" });
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = window.setTimeout(() => setPreviewToast(null), durationMs);
      }
    } catch {
      // Toast is decoration; never fail the todo operation for it.
    }
  }

  async function previewAddTodo() {
    setBusy("Debugger");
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
    setBusy("Debugger");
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

  // One graph chain panel: a single selected block is a chain of one.
  // Shift-clicking connected blocks extends it; clearing returns to the
  // selected block instead of showing a second, duplicate run panel.
  const storedChainBlocks = chainIds
    .map((id) => blocks.find((block) => block.id === id))
    .filter((block): block is CodeBlock => Boolean(block));
  const chainBlocks = storedChainBlocks.length
    ? storedChainBlocks
    : selectedBlock
      ? [selectedBlock]
      : [];
  const effectiveChainIds = chainBlocks.map((block) => block.id);
  const firstChainBlock = chainBlocks[0] ?? null;
  // Class handling belongs to the first chain block: constructor fields
  // plus a method picker. A selected member preselects that method.
  const runMethods = firstChainBlock?.kind === "class"
    ? firstChainBlock.memberBlocks.length
      ? firstChainBlock.memberBlocks.filter((member) => member.name !== "constructor")
      : firstChainBlock.members
          .filter((name) => name !== "constructor")
          .map((name) => ({ name, inputs: [] as string[] }))
    : [];
  const runMember = runMethods.find((member) => member.name === runMethod) ?? null;
  const selectedGroup = metadata.groups.find(
    (group) => group.id === selectedGroupId && group.file === currentFile,
  ) ?? null;
  const dataConsumers = useMemo(
    () => selectedBlock?.kind === "data" ? findDataConsumers(projectFiles, selectedBlock.name, currentFile) : [],
    [projectFiles, selectedBlock, currentFile],
  );
  const importers = useMemo(
    () => selectedBlock?.kind === "import" ? findImporters(projectFiles, currentFile, selectedBlock) : [],
    [projectFiles, selectedBlock, currentFile],
  );
  const currentTestFileTests = isTestFile(currentFile)
    ? collectedTests.filter((test) => test.file === currentFile)
    : [];

  useEffect(() => {
    setConsumerResults([]);
  }, [selectedBlockId, currentFile, project]);

  // A chain belongs to one file's graph; changing file or project clears it.
  useEffect(() => {
    setChainIds([]);
    setChainResults([]);
    setChainNote("");
    setChainFieldError("");
    chainFieldKeyRef.current = "";
  }, [currentFile, project]);

  // Holding Shift highlights the next connected blocks. Escape clears
  // the chain unless the user is typing in a field.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Shift") setShiftHeld(true);
      if (event.key === "Escape") {
        const target = event.target as HTMLElement | null;
        if (target?.closest("input, textarea, select, [contenteditable]")) return;
        setChainIds(selectedBlockId ? [selectedBlockId] : []);
        setChainResults([]);
        setChainNote("");
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Shift") setShiftHeld(false);
    };
    const onBlur = () => setShiftHeld(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [selectedBlockId]);

  // Breakpoints and watch pins load per project and persist in this
  // browser (like undo stacks): they are the user's marks, not project
  // files, so they never travel with the folder or reach Git.
  useEffect(() => {
    if (!project || debuggerProject === project) return;
    setDebuggerProject(project);
    let loaded: unknown = null;
    try { loaded = JSON.parse(localStorage.getItem(`codecelot.debugger.${project}`) ?? "null"); } catch { loaded = null; }
    setDebuggerState(sanitizeDebuggerState(loaded));
    setDebugSnapshots([]);
    setSelectedSnapshotId("");
    if (debugResumeRef.current) resumeDebug("stop");
    setDebugPause(null);
  }, [project, debuggerProject]);
  useEffect(() => {
    if (!project || debuggerProject !== project) return;
    localStorage.setItem(`codecelot.debugger.${project}`, JSON.stringify(debuggerState));
  }, [project, debuggerProject, debuggerState]);

  // Chain first-block fields prefill from Sample input, like the Run panel.
  useEffect(() => {
    const first = chainBlocks[0];
    const key = first ? `${currentFile}::${first.id}::${first.inputs.join(",")}` : "";
    if (key === chainFieldKeyRef.current) return;
    chainFieldKeyRef.current = key;
    setChainFieldError("");
    if (!first) {
      setChainFieldTexts({});
      return;
    }
    let sample: unknown;
    try {
      sample = JSON.parse(runInputText) as unknown;
    } catch {
      sample = undefined;
    }
    // Prefill per parameter: Sample value when it matches, else a
    // mock guessed from the parameter's type/structure. Editable
    // before running; clearing a field re-guesses it at run time.
    const texts = exampleFieldTexts(first.inputs, sample);
    const guessed = mockInputForBlock(first, fileText);
    for (const name of first.inputs) {
      if (!texts[name] && guessed[name] !== undefined
        && typeof guessed[name] !== "function") {
        texts[name] = JSON.stringify(guessed[name]);
      }
    }
    setChainFieldTexts(texts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chainIds, selectedBlockId, currentFile]);

  useEffect(() => {
    const first = firstChainBlock;
    const memberName = first && selectedBlock?.id === first.id && selectedMember?.memberName !== "constructor"
      ? selectedMember?.memberName ?? ""
      : "";
    const key = first ? `${currentFile}::${first.id}::${memberName}::${first.memberBlocks.map((member) => `${member.name}(${member.inputs.join(",")})`).join(";")}` : "";
    if (key === runPanelKeyRef.current) return;
    // Appending a step changes the selection, not the first block:
    // keep its picked class method and fields.
    const sameFirst = first && runPanelKeyRef.current.startsWith(`${currentFile}::${first.id}::`);
    runPanelKeyRef.current = key;
    if (sameFirst && selectedBlock?.id !== first.id) return;
    setRunExampleResult(null);
    setRunFieldError("");
    if (!first) {
      setRunMethod("");
      setRunMethodFieldTexts({});
      return;
    }
    let sample: unknown;
    try {
      sample = JSON.parse(runInputText) as unknown;
    } catch {
      sample = undefined;
    }
    setRunMethod(memberName);
    const member = first.memberBlocks.find((entry) => entry.name === memberName);
    setRunMethodFieldTexts(member ? exampleFieldTexts(member.inputs, sample) : {});
    // Data blocks need no run: show the value as soon as one is selected.
    if (selectedBlock?.kind === "data") void runSelectedExample(selectedBlock, "", {}, {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chainIds, selectedBlockId, selectedMember, currentFile]);

  // pickRunMethod switches the class method and prefills its fields.
  function pickRunMethod(methodName: string) {
    setRunMethod(methodName);
    setRunExampleResult(null);
    setRunFieldError("");
    let sample: unknown;
    try {
      sample = JSON.parse(runInputText) as unknown;
    } catch {
      sample = undefined;
    }
    const member = runMethods.find((entry) => entry.name === methodName);
    setRunMethodFieldTexts(member ? exampleFieldTexts(member.inputs, sample) : {});
  }

  // parseMockOverrides reads the per-mock JSON override fields.
  function parseMockOverrides(): { overrides: Record<string, unknown>; error: string } {
    const overrides: Record<string, unknown> = {};
    for (const [name, text] of Object.entries(mockOverrideTexts)) {
      if (!text.trim()) continue;
      try {
        overrides[name] = JSON.parse(text) as unknown;
      } catch {
        return { overrides: {}, error: `Mock override for ${name} is not valid JSON.` };
      }
    }
    return { overrides, error: "" };
  }

  // realDiagnosisFor finds the latest captured real input for a block
  // or chain (any block in it: Feed, loadFeed, its api.feed() call),
  // with a plain reason when nothing captured matches.
  function realDiagnosisFor(focus: CodeBlock[], filePath = currentFile) {
    return diagnoseRealInputForBlocks(focus, filePath, capturedEvents, liveFiles);
  }

  function realChoiceFor(block: CodeBlock, focus: CodeBlock[] = [block], filePath = currentFile) {
    return realDiagnosisFor(focus, filePath).choice;
  }

  // realResponsesForFocus maps each api method used in this file to the
  // newest captured response whose path matches it (api.feed -> the
  // real /api/feed body), for api mocks in isolated runs.
  function realResponsesForFocus(focus: CodeBlock[], sourceText = fileText) {
    const methods = [...new Set([
      ...apiMethodCalls(sourceText),
      ...focus.flatMap((block) => apiMethodCalls(block.code)),
    ].map((call) => call.method))];
    return realResponsesForApiMethods(methods, capturedEvents);
  }

  // previewRegistryFor builds the isolated registry with mocks (or the
  // real captured response) for the given focus blocks. The Debugger
  // passes the open file; an agent chain may name another file, with
  // its fresh text and blocks, and fresh project files as the base.
  function previewRegistryFor(
    focus: CodeBlock[],
    firstBlock: CodeBlock | null,
    filePath = currentFile,
    fileBlocks: CodeBlock[] = blocks,
    sourceText = fileText,
    baseFiles: ProjectFile[] = projectFiles,
    collector?: PerformanceCollector,
  ) {
    const { overrides, error } = parseMockOverrides();
    if (error) throw new Error(error);
    const real = inputSource === "real" && firstBlock ? realChoiceFor(firstBlock, focus, filePath) : null;
    const realResponses = inputSource === "real" ? realResponsesForFocus(focus, sourceText) : undefined;
    const { registry } = loadPreviewRegistry(
      baseFiles,
      filePath,
      fileBlocks,
      focus,
      {
        overrides,
        realResponse: real?.body,
        realResponses,
        realBlockValues: real && firstBlock && firstBlock.kind === "data"
          ? { [firstBlock.name]: real.body }
          : undefined,
        collector,
      },
      consoleSink,
    );
    return { registry, real };
  }

  // runSelectedExample runs the panel example and mirrors the result onto
  // the graph box, error annotation, and Debugger banner, like other runs.
  async function runSelectedExample(
    block: CodeBlock,
    methodName: string,
    values: Record<string, unknown>,
    methodValues: Record<string, unknown>,
  ) {
    setBusy("Debugger");
    try {
      const { registry, real } = previewRegistryFor([block], block);
      const mergedValues = real
        ? Object.fromEntries(Object.entries(values).map(([name, value]) => [
            name, real.values[name] !== undefined ? real.values[name] : value,
          ]))
        : values;
      if (real) log(`Input source: ${real.label}`);
      const result = await runExample(registry, block, { methodName, values: mergedValues, methodValues }, currentFile);
      setRunExampleResult(result);
      setBlockResults((previous) => ({ ...previous, [block.id]: result }));
      setPreviewOutput(result.ok ? displayValue(result.output, 2000) : "");
      if (!result.ok) {
        const located = locateInStack(result.stack, projectFiles);
        setFailedBlockId(block.id);
        setErrorAnnotation({ file: located?.file ?? currentFile, blockName: result.label, message: result.error, line: located?.line });
        setPreviewError({ block: result.label, message: result.error, stack: result.stack });
      } else {
        setFailedBlockId("");
        setErrorAnnotation(null);
        setPreviewError(null);
      }
      log(result.ok ? `${result.label} -> ${displayValue(result.output, 2000)}` : `${result.label} failed: ${result.error}`);
    } catch (error) {
      log(error instanceof Error ? error.message : "run failed");
    } finally {
      setBusy("");
    }
  }

  // runConsumersAction traces the selected data value through every
  // runnable consumer in dependency order, Sample input filling the rest.
  async function runConsumersAction() {
    if (!selectedBlock || selectedBlock.kind !== "data") return;
    let sample: unknown;
    try {
      sample = JSON.parse(runInputText) as unknown;
    } catch {
      setRunFieldError("Sample input is not valid JSON. Fix it by the graph actions, then run consumers again.");
      return;
    }
    setRunFieldError("");
    setBusy("Debugger");
    try {
      const results = await runDataConsumers(projectFiles, selectedBlock, currentFile, sample, consoleSink);
      setConsumerResults(results);
      setBlockResults((previous) => {
        const next = { ...previous };
        for (const entry of results) {
          if (entry.consumer.file === currentFile && entry.consumer.block) {
            next[entry.consumer.block.id] = entry.result;
          }
        }
        return next;
      });
      const failed = results.find((entry) => !entry.result.ok);
      if (failed) {
        const located = locateInStack(failed.result.stack, projectFiles);
        setFailedBlockId(failed.consumer.file === currentFile ? failed.consumer.block?.id ?? "" : "");
        setErrorAnnotation({
          file: located?.file ?? failed.consumer.file,
          blockName: failed.consumer.label,
          message: failed.result.error,
          line: located?.line,
        });
        setPreviewError({ block: failed.consumer.label, message: failed.result.error, stack: failed.result.stack });
      } else {
        setFailedBlockId("");
        setErrorAnnotation(null);
        setPreviewError(null);
      }
      log(`Consumers of ${selectedBlock.name}: ${results.filter((entry) => entry.result.ok).length}/${results.length} ran clean.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "consumer run failed");
    } finally {
      setBusy("");
    }
  }

  // --- Debugger depth helpers ---
  // resumeDebug answers a held pause from the Debugger panel buttons.
  function resumeDebug(resume: DebugResume) {
    const resolve = debugResumeRef.current;
    debugResumeRef.current = null;
    setDebugPause(null);
    resolve?.(resume);
  }

  // debugRunOptions wires stored breakpoints/watches into a run. The
  // pause holds between blocks; jumping the editor to the line is the
  // explicit debugger action the user asked for by setting the mark.
  function debugRunOptions() {
    return {
      breakpoints: debuggerState.breakpoints,
      watches: debuggerState.watches,
      pauseOnError: debuggerState.pauseOnError,
      onLogpoint: (hit: { message: string }) => log(hit.message),
      onSnapshot: (snapshot: DebugSnapshot) => {
        setDebugSnapshots((previous) => appendSnapshot(previous, snapshot));
        setSelectedSnapshotId(snapshot.id);
      },
      onPause: (pause: DebugPause) => new Promise<DebugResume>((resolve) => {
        debugResumeRef.current = resolve;
        setDebugPause(pause);
        setSelectedSnapshotId(pause.snapshot.id);
        setStepState({ index: 0, total: 0, currentId: pause.block.id });
        log(pause.message);
        if (pause.file === currentFile) {
          if (editorMode !== "whole") showWholeFile();
          setSelectedBlockId(pause.block.id);
          jumpToFileLine(pause.line ?? pause.block.startLine, 0, true);
        }
      }),
    };
  }

  // toggleBlockBreakpoint / toggleLineBreakpoint are the graph, chain,
  // and gutter marks. A line outside every block cannot pause a block
  // run, so it says so instead of storing a mark that never fires.
  function toggleBlockBreakpoint(block: CodeBlock) {
    setDebuggerState((previous) => ({
      ...previous,
      breakpoints: toggleBreakpoint(previous.breakpoints, {
        file: currentFile, blockName: block.name, kind: "block",
      }),
    }));
  }
  function toggleLineBreakpoint(line: number) {
    const block = blockForLine(blocks, line);
    if (!block) {
      log(`Line ${line} is outside every block in ${currentFile}; a breakpoint there cannot pause a block run. Put it on a line inside a block.`);
      return;
    }
    setDebuggerState((previous) => ({
      ...previous,
      breakpoints: toggleBreakpoint(previous.breakpoints, {
        file: currentFile, blockName: block.name, line, kind: "line",
      }),
    }));
  }
  function updateBreakpoint(id: string, patch: Partial<Breakpoint>) {
    setDebuggerState((previous) => ({
      ...previous,
      breakpoints: previous.breakpoints.map((entry) =>
        entry.id === id ? { ...entry, ...patch } : entry),
    }));
  }

  // selectedSnapshot is the scrubber moment; the pause snapshot wins
  // while held, then the user's pick, then the newest recorded moment.
  const selectedSnapshot = debugPause?.snapshot
    ?? debugSnapshots.find((entry) => entry.id === selectedSnapshotId)
    ?? debugSnapshots[debugSnapshots.length - 1]
    ?? null;
  const selectedSnapshotIndex = selectedSnapshot
    ? debugSnapshots.findIndex((entry) => entry.id === selectedSnapshot.id) : -1;
  // snapshotWatchRows is shared by the snapshot list, watch list, and
  // graph box: current pins (including tracked data) per moment, so
  // pins added after a run still show against recorded snapshots.
  const snapshotWatchRows = watchRowsForSnapshots(
    debugSnapshots, debuggerState.watches,
  );
  const selectedSnapshotWatchRows = snapshotWatchRows[selectedSnapshotIndex]
    ?? selectedSnapshot?.watches ?? [];
  // Selected data nodes: the single selected block plus every data
  // block in a Shift-clicked multi-selection (the graph chain).
  const selectedDataBlocks = [...new Map(
    [...chainBlocks, ...(selectedBlock ? [selectedBlock] : [])]
      .filter((block) => block.kind === "data")
      .map((block) => [block.id, block]),
  ).values()];
  const untrackedDataBlocks = selectedDataBlocks.filter((block) =>
    !debuggerState.watches.some((watch) => watch.dataName === block.name
      && (watch.dataFile ?? currentFile) === currentFile));

  // trackSelectedData adds selected data nodes to the watch list.
  function trackSelectedData() {
    if (untrackedDataBlocks.length === 0) return;
    const names = untrackedDataBlocks.map((block) => block.name);
    setDebuggerState((previous) => ({
      ...previous,
      watches: trackDataWatches(previous.watches, currentFile, names),
    }));
    setWatchError("");
    log(`Tracking data: ${names.join(", ")}`);
  }

  // evaluateInSnapshot runs one safe expression against the selected
  // moment. Read-only by construction: the expression language has no
  // calls into project code and no assignment.
  function evaluateInSnapshot() {
    if (!selectedSnapshot) {
      setEvaluateResult({ ok: false, text: "Run a chain or graph first; evaluate needs a recorded snapshot." });
      return;
    }
    const values = selectedSnapshot.input && typeof selectedSnapshot.input === "object"
      ? selectedSnapshot.input as Record<string, unknown> : {};
    const checked = evaluateDebugExpression(evaluateDraft, debugContext({
      values: {
        ...values,
        ...trackedDataValuesAt(
          debugSnapshots, debuggerState.watches, selectedSnapshotIndex,
        ),
      },
      output: selectedSnapshot.output, instance: selectedSnapshot.instance,
      previous: selectedSnapshot.previous,
      blockName: selectedSnapshot.blockName, file: selectedSnapshot.file,
    }));
    setEvaluateResult(checked.ok
      ? { ok: true, text: displayValue(checked.value, 2000) }
      : { ok: false, text: checked.error });
  }

  // runChainAction runs the picked chain in order, updating each graph
  // box as its step lands and stopping at the first error.
  async function runChainAction() {
    if (chainBlocks.length === 0) return;
    let sample: unknown;
    try {
      sample = JSON.parse(runInputText) as unknown;
    } catch {
      setChainFieldError("Sample input is not valid JSON. Fix it by the graph actions, then run the chain again.");
      return;
    }
    const fields = parseExampleFields(chainFieldTexts);
    const methodFields = parseExampleFields(runMethodFieldTexts);
    const fieldError = fields.error || methodFields.error;
    setChainFieldError(fieldError);
    if (fieldError) return;
    setChainResults([]);
    setDebugSnapshots([]);
    setSelectedSnapshotId("");
    setChainNote("");
    setPreviewError(null);
    setDebuggerRunNote({ ok: true, text: `Running chain (${inputSource} input)…` });
    setBusy("Debugger");
    try {
      const collector = new PerformanceCollector();
      const { registry, real } = previewRegistryFor(
        chainBlocks, chainBlocks[0], currentFile, blocks, fileText, projectFiles, collector,
      );
      // Empty fields are guessed from the parameter's type/structure,
      // labelled below; Real captured values win while running.
      const guessed = mockInputForBlock(chainBlocks[0], fileText);
      const guessedNames: string[] = [];
      const filled = Object.fromEntries(Object.entries(fields.values).map(([name, value]) => {
        if (value === undefined && guessed[name] !== undefined) {
          guessedNames.push(name);
          return [name, guessed[name]];
        }
        return [name, value];
      }));
      const firstValues = real
        ? Object.fromEntries(Object.entries(filled).map(([name, value]) => [
            name, real.values[name] !== undefined ? real.values[name] : value,
          ]))
        : filled;
      log(real ? `Chain input source: ${real.label}` : "Chain input source: mock");
      if (guessedNames.length) log(`Guessed mock fields: ${guessedNames.join(", ")}`);
      const steps = await runChain(
        registry,
        chainBlocks,
        firstValues,
        sample,
        currentFile,
        async (step, index) => {
          setChainResults((previous) => [...previous, step]);
          setBlockResults((previous) => ({ ...previous, [step.block.id]: step.result }));
          setBlockResultsAt(Date.now());
          setStepState({ index, total: chainBlocks.length, currentId: step.block.id });
          setPreviewOutput(step.result.ok ? displayValue(step.result.output, 2000) : "");
          log(step.result.ok
            ? `Chain ${index + 1}/${chainBlocks.length} ${step.result.label} -> ${displayValue(step.result.output, 2000)}`
            : `Chain ${index + 1}/${chainBlocks.length} ${step.result.label} failed: ${step.result.error}`);
          if (!step.result.ok) {
            const located = locateInStack(step.result.stack, projectFiles);
            setFailedBlockId(step.block.id);
            setErrorAnnotation({
              file: located?.file ?? currentFile,
              blockName: step.result.label,
              message: step.result.error,
              line: located?.line,
            });
            setPreviewError({ block: step.result.label, message: step.result.error, stack: step.result.stack });
          }
          // A short pause lets the eye follow state moving along the chain.
          if (index + 1 < chainBlocks.length && step.result.ok) {
            await new Promise((resolve) => window.setTimeout(resolve, 160));
          }
        },
        {
          firstMethodName: firstChainBlock?.kind === "class" ? runMethod : "",
          firstMethodValues: methodFields.values,
          debug: debugRunOptions(),
          fileBlocks: blocks,
        },
      );
      await recordPerformance("chain", collector, steps.map((step) => ({
        key: metaKey(currentFile, step.block.name), durationMs: step.result.durationMs, ok: step.result.ok,
      })));
      const failed = steps.find((step) => !step.result.ok);
      if (failed) {
        setDebuggerRunNote({ ok: false, text: `Chain stopped at ${failed.result.label}: ${failed.result.error}` });
      }
      if (!failed) {
        // A clean isolated chain does not fix a live/type error in
        // the running app; keep that annotation until it is fixed.
        setErrorAnnotation((previous) =>
          previous && (previous.source === "live" || previous.source === "type") ? previous : null);
        setPreviewError(null);
        log(`Chain finished: ${steps.length}/${chainBlocks.length} blocks ran clean.`);
        setDebuggerRunNote({ ok: true, text: `Chain finished: ${steps.length}/${chainBlocks.length} blocks ran clean (${inputSource} input).` });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "chain run failed";
      log(message);
      setChainNote(message);
      setDebuggerRunNote({ ok: false, text: `Chain run failed: ${message}` });
    } finally {
      setStepState(null);
      setBusy("");
    }
  }

  // runCurrentTestFile runs only the open test file's tests.
  async function runCurrentTestFile() {
    const files = await flushSpecDrafts();
    if (!files) return;
    const tests = parseTestList(files).filter((test) => test.file === currentFile);
    await runTestsAction(tests, currentFile, files);
  }

  // runFieldInputs renders one JSON field per parameter name.
  function runFieldInputs(
    parameters: string[],
    texts: Record<string, string>,
    setTexts: (next: Record<string, string>) => void,
  ) {
    if (parameters.length === 0) return <p className="panelText">No parameters.</p>;
    return parameters.map((name) => (
      <label key={name} className="runField">
        {name}
        <input
          value={texts[name] ?? ""}
          placeholder='JSON value, e.g. "lady" or 3'
          title={`Value for ${name}, as JSON. Empty means undefined.`}
          onChange={(event) => setTexts({ ...texts, [name]: event.target.value })}
          onKeyDown={(event) => { if (event.key === "Enter") void runChainAction(); }}
        />
      </label>
    ));
  }

  // renderUsedBy lists where the selected data value goes, in run order.
  function renderUsedBy() {
    if (!selectedBlock || selectedBlock.kind !== "data") return null;
    const runnable = dataConsumers.filter((consumer) => consumer.runnable);
    return (
      <div className="usedBy">
        <p className="runPanelLabel">
          Used by{" "}
          <span className="lightbulb" title="Blocks that reference this value or receive it as an argument, in dependency order. Test files are listed but not run here.">
            <i className="fa-solid fa-lightbulb" aria-hidden="true" />
          </span>
        </p>
        {dataConsumers.length === 0 ? (
          <p className="panelText">Nothing in the project uses {selectedBlock.name} yet.</p>
        ) : (
          <ul className="usedByList">
            {dataConsumers.map((consumer) => (
              <li key={consumer.id}>
                <span>
                  <strong>{consumer.label}</strong>
                  {consumer.isTest ? <span className="testBadge">TEST</span> : null}
                  {" · "}{consumer.reference}
                  {consumer.via ? ` via ${consumer.via}` : ""}
                  {consumer.leadsTo.length ? ` · leads to ${consumer.leadsTo.join(", ")}` : ""}
                </span>
                <span className="usedByFile">{consumer.file}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="panelActions">
          <button type="button" disabled={Boolean(busy) || runnable.length === 0} onClick={() => void runConsumersAction()}>
            {busy === "Debugger" ? <span className="spinner" /> : null} Run consumers
          </button>
        </div>
        {consumerResults.length ? (
          <ol className="usedByList consumerResults">
            {consumerResults.map((entry) => (
              <li key={entry.consumer.id}>
                <span className={entry.result.ok ? "runResultOk" : "runResultFailed"}>
                  {entry.result.ok ? "✓" : "✕"} {entry.consumer.label} · {entry.result.durationMs.toFixed(1)} ms
                  {entry.consumer.leadsTo.length ? ` · leads to ${entry.consumer.leadsTo.join(", ")}` : ""}
                </span>
                <span className="usedByFile">{entry.consumer.file}</span>
                {entry.result.ok
                  ? <pre className="previewOutput">{displayValue(entry.result.output, 2000)}</pre>
                  : <p className="runFieldError">{entry.result.error}</p>}
              </li>
            ))}
          </ol>
        ) : null}
      </div>
    );
  }

  // renderImporters lists other files importing the selected import's module.
  function renderImporters() {
    if (!selectedBlock || selectedBlock.kind !== "import") return null;
    return (
      <div className="usedBy">
        <p className="runPanelLabel">Importers</p>
        {importers.length === 0 ? (
          <p className="panelText">No other file imports {selectedBlock.source || "this module"}.</p>
        ) : (
          <ul className="usedByList">
            {importers.map((entry, index) => (
              <li key={`${entry.file}-${index}`}>
                <span>
                  <strong>{entry.file}</strong>
                  {entry.isTest ? <span className="testBadge">TEST</span> : null}
                </span>
                <span className="usedByFile">{entry.names.join(", ") || "side effects"} from {entry.source}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  // renderGroupPanel lists the selected visual group's members.
  function renderGroupPanel() {
    if (!selectedGroup) return null;
    return (
      <div className="runPanel">
        <div className="panelHeading">
          <span style={{ color: selectedGroup.color }}>▦ {selectedGroup.name}</span>
          <span className="lightbulb" title="A visual group only: it moves blocks together and has no code meaning.">
            <i className="fa-solid fa-lightbulb" aria-hidden="true" />
          </span>
        </div>
        <p className="runPanelLabel">Members</p>
        {selectedGroup.members.length === 0 ? (
          <p className="panelText">No members yet.</p>
        ) : (
          <ul className="usedByList">
            {selectedGroup.members.map((name) => {
              const member = blocks.find((block) => block.name === name);
              return (
                <li key={name}>
                  <span><strong>{name}</strong>{member ? ` · ${member.kind}` : " · not in this file"}</span>
                  <span className="usedByFile">{selectedGroup.file}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  }

  // renderTestFilePanel runs the open test file's tests from Debugger.
  function renderTestFilePanel() {
    if (!isTestFile(currentFile)) return null;
    return (
      <div className="runPanel">
        <div className="panelHeading">
          <span>{currentFile}</span>
          <span className="testBadge">TEST</span>
        </div>
        {currentTestFileTests.length === 0 ? (
          <p className="panelText">No tests in this file yet.</p>
        ) : (
          <ul className="usedByList">
            {currentTestFileTests.map((test, index) => {
              const result = testResults.find(
                (entry) => entry.test.file === test.file
                  && entry.test.description === test.description
                  && entry.test.blockName === test.blockName,
              );
              return (
                <li key={`${test.description}-${index}`}>
                  <span>
                    {result ? (result.ok ? "✓ " : "✕ ") : ""}{test.description}
                    {result ? ` · ${result.durationMs.toFixed(1)} ms` : ""}
                  </span>
                  <span className="usedByFile">{test.blockName || currentFile}</span>
                  {result && !result.ok ? <p className="runFieldError">{result.error}</p> : null}
                </li>
              );
            })}
          </ul>
        )}
        <div className="panelActions">
          <button
            type="button"
            className="magentaButton"
            disabled={Boolean(busy) || currentTestFileTests.length === 0}
            onClick={() => void runCurrentTestFile()}
          >
            {busy === "Running unit tests" ? <span className="spinner" /> : <i className="fa-solid fa-flask" aria-hidden="true" />}
            {" "}Run tests in this file
          </button>
        </div>
      </div>
    );
  }


  // Detect native test suites whenever the file list changes: config
  // texts (package.json, pyproject.toml, go.mod…) name the runner.
  useEffect(() => {
    if (!project) { setNativeSuites([]); return; }
    let cancelled = false;
    void (async () => {
      const paths = entries.filter((entry) => entry.kind === "file").map((entry) => entry.path);
      const texts: Record<string, string> = {};
      for (const path of paths.filter(isNativeConfigPath).slice(0, 40)) {
        const response = await fetch(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`);
        if (response.ok) texts[path] = await response.text();
      }
      if (!cancelled) setNativeSuites(detectNativeSuites(paths, texts));
    })();
    return () => { cancelled = true; };
  }, [project, entries]);

  // The saved native-suite choice lives in project metadata.
  useEffect(() => {
    if (metadata.nativeTestSuite) setNativeChoice(metadata.nativeTestSuite);
  }, [metadata.nativeTestSuite]);

  // Load run configs and install targets whenever the file list changes.
  useEffect(() => {
    if (!project) { setRunConfigs([]); setInstallTargets([]); setCliModuleList([]); return; }
    let cancelled = false;
    void (async () => {
      const paths = entries.filter((entry) => entry.kind === "file" && isRunConfigPath(entry.path)).map((entry) => entry.path);
      const files = [];
      for (const path of paths.slice(0, 40)) {
        const response = await fetch(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`);
        if (response.ok) files.push({ path, text: await response.text() });
      }
      // Plain Node servers (node server.js) name no port in the script;
      // fetch likely entry files so their listen port can be read.
      const sourcePaths = entries
        .filter((entry) => entry.kind === "file" && /(^|\/)(server|index|app|main)\.(mjs|cjs|js|mts|cts|ts)$/.test(entry.path) && !entry.path.includes("node_modules/"))
        .map((entry) => entry.path).slice(0, 40);
      const sourceFiles = [];
      for (const path of sourcePaths) {
        const response = await fetch(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`);
        if (response.ok) sourceFiles.push({ path, text: (await response.text()).slice(0, 200000) });
      }
      if (cancelled) return;
      const configs = detectRunConfigs(project, files, sourceFiles);
      setRunConfigs(configs);
      const filePaths = entries.filter((entry) => entry.kind === "file").map((entry) => entry.path);
      setInstallTargets(detectInstallTargets(filePaths, files, nodeModulesDirs));
      setCliModuleList(cliModules(filePaths, files));
      const saved = localStorage.getItem(`codecelot.monitorUrl.${project}`) ?? "";
      setMonitorUrl(saved || configs.find((config) => config.url)?.url || "");
    })();
    return () => { cancelled = true; };
  }, [project, entries, nodeModulesDirs]);

  useEffect(() => {
    if (!project) { setManualCommands([]); return; }
    setRunDevOnly(localStorage.getItem(`codecelot.runDevOnly.${project}`) !== "off");
    setLiveReload(localStorage.getItem(`codecelot.liveReload.${project}`) === "on");
    setRunSearch("");
    try {
      const saved = JSON.parse(localStorage.getItem(`codecelot.manualRunCommands.${project}`) ?? "[]") as ManualRunCommand[];
      setManualCommands(Array.isArray(saved) ? saved.filter((entry) => entry.command) : []);
    } catch {
      setManualCommands([]);
    }
  }, [project]);

  // Poll monitor health and agent processes while Build, Run, or the
  // Performance Monitor is open.
  useEffect(() => {
    if (!["Build", "Run", "Performance"].includes(activeTab) || !project) return;
    let cancelled = false;
    const poll = async () => {
      if (monitorUrl.trim()) {
        try {
          const health = await apiJson<{ up: boolean; status?: number; latencyMs?: number; error?: string }>(
            `/api/project-health?url=${encodeURIComponent(monitorUrl.trim())}`,
          );
          if (!cancelled) setMonitorHealth(health);
        } catch (error) {
          if (!cancelled) setMonitorHealth({ up: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
      try {
        const listed = await apiJson<{ processes: AgentProcess[] }>(`/api/agent/process?project=${encodeURIComponent(project)}`);
        if (!cancelled) setAgentProcesses(listed.processes);
        const cli = await apiJson<{ binaries: string[] }>("/api/agent/cli-modules");
        if (!cancelled) setInstalledCliBinaries(cli.binaries ?? []);
      } catch { /* agent profile off; section says so on start */ }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [activeTab, project, monitorUrl]);

  // A finished install creates node_modules on disk; reload the file list
  // once per finished install so the card flips to Installed for real.
  useEffect(() => {
    if (!project) return;
    const finished = agentProcesses.filter((entry) =>
      entry.status === "exited" && entry.exitCode === 0 && entry.command &&
      installTargets.some((target) => target.command === entry.command && target.dir === entry.dir) &&
      !refreshedInstallIdsRef.current.has(entry.id));
    if (finished.length === 0) return;
    for (const entry of finished) refreshedInstallIdsRef.current.add(entry.id);
    void loadEntries(project);
  }, [agentProcesses, installTargets, project, loadEntries]);

  async function copyHostCommand(command: string) {
    try {
      await navigator.clipboard.writeText(command);
      log(`Copied host command: ${command}`);
    } catch {
      log(`Run on your host: ${command}`);
    }
  }

  // openMonitor points the monitor at one address, shows the embedded
  // view, and scrolls it into sight so the click has visible feedback.
  function openMonitor(url: string) {
    if (!url) return;
    setActiveTab("Performance");
    setMonitorUrl(url);
    localStorage.setItem(`codecelot.monitorUrl.${project}`, url);
    setMonitorFrame(true);
    window.setTimeout(() => monitorSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }

  // showAgentPreview embeds one agent-run dev server through the preview
  // proxy and scrolls the Monitor section into sight.
  function showAgentPreview(port: number, label: string) {
    setActiveTab("Performance");
    setAgentPreview({ port, label });
    window.setTimeout(() => monitorSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }

  async function startAgentScript(config: RunConfig) {
    setProcessBusy(true);
    setStartingRunKey(config.id);
    setRunStartErrors((previous) => ({ ...previous, [config.id]: "" }));
    try {
      const result = await apiJson<{ process: AgentProcess }>("/api/agent/process/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, dir: config.dir, script: config.script, watch: liveReload }),
      });
      setAgentProcesses((previous) => [...previous.filter((entry) => entry.id !== result.process.id), result.process]);
      if (config.url) {
        setMonitorUrl(config.url);
        localStorage.setItem(`codecelot.monitorUrl.${project}`, config.url);
      }
      log(`Running ${config.label} in the agent container (checkpoint saved). Open Agent preview on its card to see it in Performance; the monitor watches ${config.url || "the address you enter"} for a host-run app.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setRunStartErrors((previous) => ({ ...previous, [config.id]: message }));
      log(message);
    } finally {
      setProcessBusy(false);
      setStartingRunKey("");
    }
  }

  function saveManualCommands(next: ManualRunCommand[]) {
    setManualCommands(next);
    localStorage.setItem(`codecelot.manualRunCommands.${project}`, JSON.stringify(next));
  }

  function addManualCommand() {
    const command = manualDraft.command.trim();
    if (!command) return;
    saveManualCommands([...manualCommands, {
      id: `${Date.now()}-${manualCommands.length}`,
      command,
      dir: manualDraft.dir.trim().replace(/^\/+|\/+$/g, ""),
      url: manualDraft.url.trim(),
    }]);
    setManualDraft({ command: "", dir: "", url: "" });
  }

  async function startManualCommand(entry: ManualRunCommand) {
    setProcessBusy(true);
    setStartingRunKey(entry.id);
    setRunStartErrors((previous) => ({ ...previous, [entry.id]: "" }));
    try {
      const result = await apiJson<{ process: AgentProcess }>("/api/agent/process/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, dir: entry.dir, command: entry.command, watch: liveReload }),
      });
      setAgentProcesses((previous) => [...previous.filter((item) => item.id !== result.process.id), result.process]);
      if (entry.url) {
        setMonitorUrl(entry.url);
        localStorage.setItem(`codecelot.monitorUrl.${project}`, entry.url);
      }
      log(`Running "${entry.command}" in the agent container (checkpoint saved). Performance Monitor watches ${entry.url || "the address you enter"}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setRunStartErrors((previous) => ({ ...previous, [entry.id]: message }));
      log(message);
    } finally {
      setProcessBusy(false);
      setStartingRunKey("");
    }
  }

  // Install runs through the manual-command process path: checkpoint
  // first, logs and Stop on the card, node_modules lands in the workspace.
  async function startInstall(target: InstallTarget) {
    setProcessBusy(true);
    setStartingRunKey(target.id);
    setRunStartErrors((previous) => ({ ...previous, [target.id]: "" }));
    try {
      const result = await apiJson<{ process: AgentProcess }>("/api/agent/process/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, dir: target.dir, command: target.command }),
      });
      setAgentProcesses((previous) => [...previous.filter((item) => item.id !== result.process.id), result.process]);
      log(`Installing ${target.label} dependencies in the agent container (checkpoint saved). node_modules lands in the workspace folder on disk.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setRunStartErrors((previous) => ({ ...previous, [target.id]: message }));
      log(message);
    } finally {
      setProcessBusy(false);
      setStartingRunKey("");
    }
  }

  async function installAll() {
    for (const target of installTargets) {
      const running = agentProcesses.some((entry) =>
        entry.status === "running" && entry.command === target.command && entry.dir === target.dir);
      if (!running) await startInstall(target);
    }
  }

  // CLI module install: into the agent home ($HOME/.local/bin, on
  // PATH for run/manual/terminal), never into the project folder.
  async function startCliInstall(module: CliModule) {
    setProcessBusy(true);
    setStartingRunKey(`cli:${module.id}`);
    setRunStartErrors((previous) => ({ ...previous, [`cli:${module.id}`]: "" }));
    try {
      const result = await apiJson<{ process: AgentProcess }>("/api/agent/process/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, dir: "", command: module.command }),
      });
      setAgentProcesses((previous) => [...previous.filter((entry) => entry.id !== result.process.id), result.process]);
      log(`Installing ${module.label} (${module.binary}) into the agent container home. It will be on PATH for run, manual, and terminal commands; a project-local copy still wins.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setRunStartErrors((previous) => ({ ...previous, [`cli:${module.id}`]: message }));
      log(message);
    } finally {
      setProcessBusy(false);
      setStartingRunKey("");
    }
  }

  async function setProcessLiveReload(id: number, watch: boolean) {
    try {
      const result = await apiJson<{ process: AgentProcess }>("/api/agent/process/watch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, watch }),
      });
      setAgentProcesses((previous) => previous.map((entry) => (entry.id === id ? result.process : entry)));
    } catch (error) {
      log(error instanceof Error ? error.message : String(error));
    }
  }

  async function toggleLiveReload(checked: boolean) {
    setLiveReload(checked);
    localStorage.setItem(`codecelot.liveReload.${project}`, checked ? "on" : "off");
    // Apply to commands already running, not just the next start.
    for (const entry of agentProcesses.filter((item) => item.status === "running")) {
      await setProcessLiveReload(entry.id, checked);
    }
    log(checked
      ? "Live reload on: saving a project file restarts the running command (watcher in the agent container, any language)."
      : "Live reload off: file saves no longer restart running commands.");
  }

  async function stopAgentScript(id: number, key = "") {
    setProcessBusy(true);
    try {
      const result = await apiJson<{ process: AgentProcess }>("/api/agent/process/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      setAgentProcesses((previous) => previous.map((entry) => (entry.id === id ? result.process : entry)));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (key) setRunStartErrors((previous) => ({ ...previous, [key]: message }));
      log(message);
    } finally {
      setProcessBusy(false);
    }
  }

  // renderProjectRun is split by job: Build installs dependencies;
  // Run starts dev-first configs and manual commands. Monitor lives
  // in Performance. Docker configs are host commands to copy:
  // Codecelot has no Docker socket, by design.
  function renderProjectRun(mode: "build" | "run") {
    if (!project) return null;
    const visibleConfigs = filterRunConfigs(runConfigs, { devOnly: runDevOnly, query: runSearch });
    const hiddenCount = runConfigs.length - visibleConfigs.length;
    const folders = [...new Set(entries.filter((entry) => entry.kind === "folder").map((entry) => entry.path))].sort();
    const sameUrl = (left: string, right: string) =>
      left.trim().replace(/\/+$/, "") === right.trim().replace(/\/+$/, "");
    const monitorUpFor = (url: string) =>
      url && sameUrl(url, monitorUrl) ? monitorHealth?.up ?? null : null;
    // Prefer a live duplicate over a newer stopped entry: stopping
    // one copy while another still serves must keep showing Running
    // with a Stop button, not "Not running" over a live port.
    const latestProcess = (match: (entry: AgentProcess) => boolean) => {
      const sorted = [...agentProcesses].sort((left, right) => right.id - left.id);
      return sorted.find((entry) => match(entry) && (entry.status === "running" || entry.status === "stopping"))
        ?? sorted.find(match);
    };
    const renderRunStatus = (status: RunStatus, startError: string) => (
      <>
        <p className={`runStatus runStatus-${status.kind}`} role="status">
          <i className="fa-solid fa-gear runStatusGear" aria-hidden="true" />
          <strong>{status.label}</strong>
          {status.message ? <span>{status.message}</span> : null}
        </p>
        {startError ? <p className="runError" role="alert">{startError}</p> : null}
        {status.kind === "crashed" && status.errorLines.length > 0 ? (
          <pre className="runError" role="alert">{status.errorLines.join("\n")}</pre>
        ) : null}
      </>
    );
    const runButtons = (key: string, running: AgentProcess | undefined, start: () => void) =>
      running ? (
        <button type="button" disabled={processBusy} onClick={() => void stopAgentScript(running.id, key)}>
          <i className="fa-solid fa-stop runStopIcon" aria-hidden="true" /> Stop command
        </button>
      ) : (
        <button type="button" disabled={processBusy} title="Run in the agent container, then open its preview. Checkpoint first; its port is not published to your host." onClick={start}>
          {startingRunKey === key ? <span className="spinner" /> : <i className="fa-solid fa-play runPlayIcon" aria-hidden="true" />} Run command
        </button>
      );
    // Agent preview buttons appear while a command with a known port is
    // running: embed here, or a separate browser window like a pop-out.
    const agentPreviewButtons = (url: string, label: string, running: AgentProcess | undefined) => {
      // Known monitor URL first; otherwise the address the running
      // server printed (SSR/API servers often only announce it there).
      const port = portFromUrl(url) ?? (running ? portFromLogs(running.logs) : undefined);
      if (!running) return null;
      if (!port) {
        return <span className="panelText">Preview appears once the server prints its localhost address, or add a monitor URL.</span>;
      }
      const previewUrl = agentPreviewUrl(port, window.location, effectiveCaptureBodies);
      return (
        <>
          <button type="button" title="Show the agent-run app in Performance ▸ Monitor." onClick={() => showAgentPreview(port, label)}>
            <i className="fa-solid fa-eye runPlayIcon" aria-hidden="true" /> Agent preview
          </button>
          <button type="button" title="Open the agent-run app in a separate browser window." onClick={() => window.open(previewUrl, "_blank", "noopener")}>
            <i className="fa-solid fa-up-right-from-square" aria-hidden="true" /> Open agent preview
          </button>
        </>
      );
    };
    const isInstallProcess = (entry: AgentProcess) =>
      installTargets.some((target) => entry.command === target.command && entry.dir === target.dir)
      || cliModuleList.some((module) => entry.command === module.command);
    const visibleProcesses = agentProcesses.filter((entry) =>
      mode === "build" ? isInstallProcess(entry) : !isInstallProcess(entry));
    return (
      <div className="projectRun">
        {mode === "build" ? (
          <>
        <div className="panelHeading">
          <span><i className="fa-solid fa-screwdriver-wrench runPlayIcon" aria-hidden="true" /> Build / install</span>
          <span className="lightbulb" title="Install dependencies before running. The lockfile picks the manager; installs run in the agent container and node_modules lands in the workspace folder on disk. A custom install command can go in Run ▸ Manual dev commands."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
        </div>
        {installTargets.length === 0 ? (
          <p className="panelText">No package.json found in this project, nothing to install.</p>
        ) : (
          <>
            <div className="panelActions runConfigActions installAllActions">
              <button type="button" disabled={processBusy} title="Install every package.json folder, one after another. Checkpoint first." onClick={() => void installAll()}>
                <i className="fa-solid fa-screwdriver-wrench runPlayIcon" aria-hidden="true" /> Install all
              </button>
            </div>
            {installTargets.map((target) => {
              const latest = latestProcess((entry) => entry.command === target.command && entry.dir === target.dir);
              const running = latest?.status === "running" || latest?.status === "stopping" ? latest : undefined;
              const status = installStatusOf(latest, {
                starting: startingRunKey === target.id,
                installed: target.installed,
              });
              return (
                <div className={`runConfig runConfig-${status.kind}`} key={target.id}>
                  <div className="runConfigHead">
                    <strong>{target.label}</strong>
                    <span className="runConfigKind">{target.manager} install</span>
                  </div>
                  <p className="panelText runConfigDetail">{target.detail}</p>
                  {renderRunStatus(status, runStartErrors[target.id] ?? "")}
                  <div className="panelActions runConfigActions">
                    {running ? (
                      <button type="button" disabled={processBusy} onClick={() => void stopAgentScript(running.id, target.id)}>
                        <i className="fa-solid fa-stop runStopIcon" aria-hidden="true" /> Stop install
                      </button>
                    ) : (
                      <button type="button" disabled={processBusy} title="Install in the agent container. Checkpoint first; node_modules lands in the workspace folder on disk." onClick={() => void startInstall(target)}>
                        {startingRunKey === target.id ? <span className="spinner" /> : <i className="fa-solid fa-screwdriver-wrench runPlayIcon" aria-hidden="true" />}
                        {" "}{target.installed || status.kind === "installed" ? "Reinstall" : "Install"}
                      </button>
                    )}
                  </div>
                  <code className="hostCommand">{target.command}</code>
                </div>
              );
            })}
          </>
        )}
        <div className="panelHeading">
          <span><i className="fa-solid fa-terminal runPlayIcon" aria-hidden="true" /> Framework / language CLIs</span>
          <span className="lightbulb" title="Optional CLI tools (ng, vite, uv, air, ...) installed into the agent container home and put on PATH for run, manual, and terminal commands. The project folder is untouched and a project-local copy in node_modules/.bin still wins. npm CLIs pin to the major version your project declares."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
        </div>
        {cliModuleList.filter((module) => module.detected).length === 0 ? (
          <p className="panelText">No framework CLI detected in this project. Pick one below to install it into the agent container anyway.</p>
        ) : cliModuleList.filter((module) => module.detected).map((module) => {
          const latest = latestProcess((entry) => entry.command === module.command);
          const running = latest?.status === "running" || latest?.status === "stopping" ? latest : undefined;
          const installed = installedCliBinaries.includes(module.binary);
          const status = installStatusOf(latest, {
            starting: startingRunKey === `cli:${module.id}`,
            installed,
          });
          return (
            <div className={`runConfig runConfig-${status.kind}`} key={module.id}>
              <div className="runConfigHead">
                <strong>{module.label}</strong>
                <span className="runConfigKind">{module.binary}{installed ? " · installed in container" : ""}</span>
              </div>
              <p className="panelText runConfigDetail">{module.detail} · {module.reason}</p>
              {renderRunStatus(status, runStartErrors[`cli:${module.id}`] ?? "")}
              <div className="panelActions runConfigActions">
                {running ? (
                  <button type="button" disabled={processBusy} onClick={() => void stopAgentScript(running.id, `cli:${module.id}`)}>
                    <i className="fa-solid fa-stop runStopIcon" aria-hidden="true" /> Stop install
                  </button>
                ) : (
                  <button type="button" disabled={processBusy} title="Install into the agent container home ($HOME/.local/bin). The project folder is untouched." onClick={() => void startCliInstall(module)}>
                    {startingRunKey === `cli:${module.id}` ? <span className="spinner" /> : <i className="fa-solid fa-screwdriver-wrench runPlayIcon" aria-hidden="true" />}
                    {" "}{installed || status.kind === "installed" ? "Reinstall CLI" : "Install CLI"}
                  </button>
                )}
              </div>
              <code className="hostCommand">{module.command}</code>
            </div>
          );
        })}
        <div className="manualRunForm">
          <select
            value={selectedCliId}
            aria-label="Other CLI module"
            onChange={(event) => setSelectedCliId(event.target.value)}
          >
            <option value="">Other CLI module…</option>
            {cliModuleList.filter((module) => !module.detected).map((module) => (
              <option key={module.id} value={module.id}>
                {module.label} ({module.binary}){installedCliBinaries.includes(module.binary) ? " · installed" : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={processBusy || !selectedCliId}
            onClick={() => {
              const module = cliModuleList.find((entry) => entry.id === selectedCliId);
              if (module) void startCliInstall(module);
            }}
          >
            Install CLI
          </button>
        </div>
          </>
        ) : (
          <>
        <div className="panelHeading">
          <span>Run commands</span>
          <span className="lightbulb" title="Development commands first. Package and manual commands run in the agent container; compose and Dockerfile commands run on your host, Performance ▸ Monitor watches the localhost address."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
        </div>
        <div className="runFilter">
          <input
            value={runSearch}
            placeholder="Filter commands, e.g. dev client"
            aria-label="Filter run commands"
            onChange={(event) => setRunSearch(event.target.value)}
          />
          <Switch
            className="runDevToggle"
            title="Show development commands only"
            label="Dev only"
            checked={runDevOnly}
            onChange={(checked) => {
              setRunDevOnly(checked);
              localStorage.setItem(`codecelot.runDevOnly.${project}`, checked ? "on" : "off");
            }}
          />
          <Switch
            className="runDevToggle"
            title="Live reload: a watcher in the agent container restarts the running command when a project file is saved. Works for any language; node_modules, .git, build output and data folders are ignored."
            label="Live reload on save"
            checked={liveReload}
            onChange={(checked) => void toggleLiveReload(checked)}
          />
        </div>
        {liveReload ? (
          <p className="panelText" role="status">
            Live reload on — saves restart the running command.
            {agentProcesses.filter((entry) => entry.status === "running" && entry.watch).map((entry) => (
              <span key={entry.id}> {entry.command || `npm run ${entry.script}`}: {entry.restarts ?? 0} restart{(entry.restarts ?? 0) === 1 ? "" : "s"}{entry.lastRestartAt ? `, last ${new Date(entry.lastRestartAt).toLocaleTimeString()}` : ""}.</span>
            ))}
          </p>
        ) : null}
        {runConfigs.length === 0 ? (
          <p className="panelText">No package.json script, compose file, or Dockerfile found in this project.</p>
        ) : visibleConfigs.length === 0 ? (
          <p className="panelText">No commands match. {hiddenCount} hidden by the filter.</p>
        ) : visibleConfigs.map((config) => {
          const latest = config.kind === "package"
            ? latestProcess((entry) => entry.script === config.script && entry.dir === config.dir && !entry.command)
            : undefined;
          const running = latest?.status === "running" || latest?.status === "stopping" ? latest : undefined;
          const monitorUp = monitorUpFor(config.url);
          const status: RunStatus = config.kind === "package"
            ? runStatusOf(latest, { starting: startingRunKey === config.id, monitorUp })
            : monitorUp
              ? { kind: "running", label: "Running", message: "Monitor is answering.", errorLines: [] }
              : monitorUp === false
                ? { kind: "idle", label: "Not answering", message: "Run the host command, then the monitor watches this address.", errorLines: [] }
                : runStatusOf(null);
          return (
            <div className={`runConfig runConfig-${status.kind}`} key={config.id}>
              <div className="runConfigHead">
                <strong>{config.label}</strong>
                <span className="runConfigKind">{config.kind}{config.dev ? " · dev" : ""}</span>
              </div>
              <p className="panelText runConfigDetail">{config.detail}</p>
              {renderRunStatus(status, runStartErrors[config.id] ?? "")}
              <div className="panelActions runConfigActions">
                {config.kind === "package" ? (
                  runButtons(config.id, running, () => void startAgentScript(config))
                ) : (
                  <button type="button" title="Codecelot cannot run Docker on your host. Copy this command, run it there, then monitor the address." onClick={() => void copyHostCommand(config.hostCommand)}>Copy host command</button>
                )}
                {config.kind === "package" ? agentPreviewButtons(config.url, config.label, running) : null}
                {config.url ? (
                  <button type="button" title="Watch this localhost address in Performance ▸ Monitor, with the app embedded." onClick={() => openMonitor(config.url)}>Monitor {config.url}</button>
                ) : null}
              </div>
              <code className="hostCommand">{config.hostCommand}</code>
            </div>
          );
        })}
        {hiddenCount > 0 && visibleConfigs.length > 0 ? (
          <p className="panelText">{hiddenCount} more hidden. Turn off Dev only or clear the filter to see them.</p>
        ) : null}
        <div className="panelHeading">
          <span>Manual dev commands</span>
          <span className="lightbulb" title="Your own command, run in the agent container in the chosen project folder. Checkpoint first; logs and Stop are below. Saved for this project."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
        </div>
        {manualCommands.map((entry) => {
          const latest = latestProcess((item) => item.command === entry.command && item.dir === entry.dir);
          const running = latest?.status === "running" || latest?.status === "stopping" ? latest : undefined;
          const status = runStatusOf(latest, {
            starting: startingRunKey === entry.id,
            monitorUp: monitorUpFor(entry.url),
          });
          return (
            <div className={`runConfig runConfig-${status.kind}`} key={entry.id}>
              <div className="runConfigHead">
                <strong>{entry.command}</strong>
                <span className="runConfigKind">manual</span>
              </div>
              <p className="panelText runConfigDetail">{entry.dir || "project root"}{entry.url ? ` · monitor ${entry.url}` : ""}</p>
              {renderRunStatus(status, runStartErrors[entry.id] ?? "")}
              <div className="panelActions runConfigActions">
                {runButtons(entry.id, running, () => void startManualCommand(entry))}
                {agentPreviewButtons(entry.url, entry.command, running)}
                {entry.url ? (
                  <button type="button" title="Watch this localhost address in Performance ▸ Monitor, with the app embedded." onClick={() => openMonitor(entry.url)}>Monitor {entry.url}</button>
                ) : null}
                <button type="button" onClick={() => saveManualCommands(manualCommands.filter((item) => item.id !== entry.id))}>Delete</button>
              </div>
            </div>
          );
        })}
        <div className="manualRunForm">
          <input
            value={manualDraft.command}
            placeholder="Command, e.g. npm run dev -- --host"
            aria-label="Manual command"
            onChange={(event) => setManualDraft({ ...manualDraft, command: event.target.value })}
            onKeyDown={(event) => { if (event.key === "Enter") addManualCommand(); }}
          />
          <input
            value={manualDraft.dir}
            placeholder="Folder (blank = project root)"
            aria-label="Manual command folder"
            list="manualRunFolders"
            onChange={(event) => setManualDraft({ ...manualDraft, dir: event.target.value })}
          />
          <datalist id="manualRunFolders">
            {folders.map((folder) => <option key={folder} value={folder} />)}
          </datalist>
          <input
            value={manualDraft.url}
            placeholder="Monitor URL, e.g. http://localhost:5173"
            aria-label="Manual command monitor URL"
            onChange={(event) => setManualDraft({ ...manualDraft, url: event.target.value })}
            onKeyDown={(event) => { if (event.key === "Enter") addManualCommand(); }}
          />
          <button type="button" disabled={!manualDraft.command.trim()} onClick={addManualCommand}>Add command</button>
        </div>
          </>
        )}
        {visibleProcesses.length > 0 ? (
          <div className="panelHeading">
            <span>Running commands & logs</span>
            <span className="lightbulb" title={mode === "build" ? "Install process output." : "Run process output."}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
          </div>
        ) : null}
        {visibleProcesses.length > 0 ? (
          <div className="agentProcesses">
            {visibleProcesses.map((entry) => (
              <details key={entry.id} open={entry.status === "running"}>
                <summary>{entry.dir ? `${entry.dir}/` : ""}{entry.command || `npm run ${entry.script}`} · {entry.status === "running" && runStatusOf(entry).kind === "crashed" ? "crashed (watcher still running)" : entry.status}{entry.exitCode !== null ? ` · exit ${entry.exitCode}` : ""}</summary>
                {entry.status === "running" ? <button type="button" disabled={processBusy} onClick={() => void stopAgentScript(entry.id)}>Stop process {entry.id}</button> : null}
                {entry.status === "running" && mode === "run" ? (
                  <button type="button" title={entry.watchNote || "Restart this command when a project file is saved"} onClick={() => void setProcessLiveReload(entry.id, !entry.watch)}>
                    Live reload: {entry.watch ? `on (${entry.restarts ?? 0} restarts)` : "off"}
                  </button>
                ) : null}
                <pre className="previewOutput processLogs">{entry.logs || "(no output yet)"}</pre>
              </details>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  // renderMonitor is the live-app half of Performance: agent preview,
  // localhost health/latency, embedded host app, and the full network
  // inspector. Run cards jump here instead of duplicating it.
  function renderMonitor() {
    if (!project) return null;
    return (
      <div className="projectRun monitorPanel">
        <div className="panelHeading" ref={monitorSectionRef}>
          <span>Monitor</span>
          <span className="lightbulb" title="Watches a localhost address where your app runs on the host, and embeds agent-run apps through the preview proxy. Only localhost addresses are allowed."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
        </div>
        {agentPreview ? (
          <>
            <p className="panelText">Agent preview: {agentPreview.label} (port {agentPreview.port} in the agent container)</p>
            <iframe className="monitorFrame" title="Agent-run app" src={agentPreviewUrl(agentPreview.port, window.location, effectiveCaptureBodies)} />
            <div className="panelActions">
              <button type="button" onClick={() => window.open(agentPreviewUrl(agentPreview.port, window.location, effectiveCaptureBodies), "_blank", "noopener")}>Open in new window</button>
              <button type="button" onClick={() => setAgentPreview(null)}>Hide agent preview</button>
            </div>
            <p className="panelText">Blank or broken assets usually mean the app expects a different base path or HMR host; check its logs, or run it on the host and monitor that address.</p>
          </>
        ) : null}
        {renderCaptureStatus()}
        <div className="entryForm monitorForm">
          <input
            value={monitorUrl}
            placeholder="http://localhost:5173"
            aria-label="Monitor URL"
            onChange={(event) => { setMonitorUrl(event.target.value); localStorage.setItem(`codecelot.monitorUrl.${project}`, event.target.value); }}
          />
          <span className={`monitorStatus ${monitorHealth?.up ? "up" : "down"}`}>
            {!monitorUrl.trim() ? "no address" : !monitorHealth ? "checking…" : monitorHealth.up
              ? `up · HTTP ${monitorHealth.status} · ${monitorHealth.latencyMs} ms`
              : "down"}
          </span>
        </div>
        {monitorHealth && !monitorHealth.up && monitorHealth.error ? <p className="panelText">{monitorHealth.error}</p> : null}
        <div className="panelActions">
          <button type="button" disabled={!monitorUrl.trim()} onClick={() => window.open(monitorUrl.trim(), "_blank", "noopener")}>Open in new window</button>
          <button type="button" disabled={!monitorUrl.trim()} onClick={() => setMonitorFrame(!monitorFrame)}>{monitorFrame ? "Hide embedded view" : "Embed here"}</button>
        </div>
        {monitorFrame && monitorUrl.trim() ? (
          <>
            <iframe className="monitorFrame" title="Project app" src={monitorUrl.trim()} />
            <p className="panelText">Blank frame usually means the app sends X-Frame-Options or frame-ancestors; use Open in new window then.</p>
          </>
        ) : null}

      </div>
    );
  }

  // inspectNetworkEvent selects one Network row; clicking the selected
  // row again collapses its detail. A failed event keeps its matched
  // blocks red (no 3s expiry) while it is being inspected.
  function inspectNetworkEvent(event: LiveRequestEvent) {
    const nextKey = toggleNetworkSelection(selectedNetworkKey, event);
    setSelectedNetworkKey(nextKey);
    if (!nextKey) return;
    if (!isLiveEventError(event)) return;
    const targets = networkTargets(event, liveFiles);
    const at = Date.now();
    setLiveHits((previous) => {
      const next = { ...previous };
      for (const target of targets) {
        if (target.blockId) next[`${target.file}::${target.blockId}`] = { at, label: liveEventLabel(event), ok: false };
      }
      return next;
    });
    const matches = matchLiveEvent(event, liveFiles);
    if (matches.length) setLastLive({ event, matches });
  }

  // jumpToNetworkTarget opens the target file/block and sandwiches the
  // failure annotation under the faulty call/handler/stack line.
  async function jumpToNetworkTarget(event: LiveRequestEvent, target: NetworkTarget, extraText = "") {
    if (!project) return;
    try {
      if (target.file !== currentFile) await openFile(project, target.file, "pin");
      else stashDraft();
    } catch (error) {
      log(error instanceof Error ? error.message : `could not open ${target.file}`);
      return;
    }
    const entry = liveFiles.find((file) => file.file === target.file);
    const block = entry?.blocks.find((candidate) => candidate.id === target.blockId)
      ?? entry?.blocks.find((candidate) => candidate.name === target.blockName);
    setSelectedGroupId("");
    setSelectedMember(null);
    if (block) {
      setSelectedBlockId(block.id);
      setEditorMode("block");
      setSavedEditorText(block.code);
      setEditorText(draftsRef.current.get(`${project}::${target.file}::${block.id}`) ?? block.code);
    } else {
      setSelectedBlockId("");
      setEditorMode("whole");
      if (entry) { setSavedEditorText(entry.text); setEditorText(entry.text); }
    }
    const failed = isLiveEventError(event);
    setFailedBlockId(failed && block ? block.id : "");
    if (failed) {
      const codeError = codeErrorForEvent(event, extraText);
      const excerpt = target.message || codeError?.message
        || bodyExcerpt(event.responseBody) || bodyExcerpt(event.requestBody);
      setErrorAnnotation({
        file: target.file,
        blockName: block?.name ?? target.blockName,
        message: `${liveEventLabel(event)}${excerpt ? ` — ${excerpt}` : ` — ${statusExplanation(event)}`}`,
        line: target.line || block?.startLine,
      });
      if (block) {
        setLiveHits((previous) => ({
          ...previous,
          [`${target.file}::${block.id}`]: { at: Date.now(), label: liveEventLabel(event), ok: false },
        }));
      }
    }
    log(`Network: ${liveEventLabel(event)} → ${target.file}${target.line ? `:${target.line}` : ""} (${target.blockName})`);
    window.setTimeout(() => {
      const area = editorRef.current;
      if (!area || !target.line) return;
      const displayLine = block ? target.line - block.startLine + 1 : target.line;
      const lineHeight = Number.parseFloat(window.getComputedStyle(area).lineHeight) || 21;
      area.scrollTop = Math.max(0, (displayLine - 3) * lineHeight);
    }, 60);
  }

  // allNetworkEvents merges preview/browser capture with request lines
  // parsed from process logs, skipping log copies of captured calls.
  function allNetworkEvents(): LiveRequestEvent[] {
    const capturedKeys = new Set(capturedEvents.map((event) =>
      `${event.method} ${event.path} ${event.status}`));
    const logEvents = agentProcesses.flatMap((entry) => parseLogRequestEvents(entry.logs, entry.id))
      .filter((event) => !capturedKeys.has(`${event.method} ${event.path} ${event.status}`));
    return [...capturedEvents, ...logEvents];
  }

  function formatNetworkTime(at: string): string {
    if (!at) return "";
    const date = new Date(at);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString();
  }

  function formatNetworkSize(bytes?: number): string {
    return bytes === undefined ? "—"
      : bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;
  }

  function networkEventSize(event: LiveRequestEvent): number | undefined {
    return event.responseSize
      ?? (event.responseBody !== undefined ? capturedBodyBytes(event.responseBody) : undefined);
  }

  // renderNetworkDetail is the shared per-request detail: status line,
  // matched blocks / stack frames to jump to, headers, and bodies.
  // Monitor, Debugger, and Performance slowest rows all open this.
  function renderNetworkDetail(event: LiveRequestEvent) {
    const renderHeaders = (title: string, headers?: Record<string, string>) => (
      <div className="networkDetailSection">
        <strong>{title}</strong>
        {headers && Object.keys(headers).length ? (
          <table className="networkHeaders">
            <tbody>
              {Object.entries(headers).map(([name, value]) => (
                <tr key={name}><th>{name}</th><td>{value}</td></tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="panelText">No headers captured. Headers ride with live network monitoring (Settings ▸ Automation: Off, Ask, or On). Cookie/auth values are always redacted.</p>
        )}
      </div>
    );
    const renderBody = (
      title: string,
      value: unknown,
      headers: Record<string, string> | undefined,
      malformedFlag: boolean | undefined,
      size: number | undefined,
    ) => {
      const formatted = formatCapturedBody(value, headers, malformedFlag);
      return (
        <div className="networkDetailSection">
          <strong>{title}{size !== undefined ? ` · ${formatNetworkSize(size)}` : ""}</strong>
          {formatted.malformed ? <span className="networkMalformed">malformed JSON</span> : null}
          {value === undefined && !effectiveCaptureBodies ? (
            <p className="panelText">
              Live network monitoring is off. Set it to Ask or On in Settings ▸ Automation. Bodies stay in memory only.
            </p>
          ) : !formatted.text.trim() ? (
            <p className="panelText">empty</p>
          ) : (
            <>
              {formatted.note ? <p className="runFieldError">{formatted.note}</p> : null}
              <pre className="previewOutput networkBody">
                {formatted.json
                  ? highlightCode(formatted.text, "body.json").map((token, index) => (
                    <span key={index} className={token.className}>{token.text}</span>
                  ))
                  : formatted.text}
              </pre>
            </>
          )}
        </div>
      );
    };
    const failed = isLiveEventError(event);
    // Stack frames from server logs count when the logs mention this
    // call; body stack fields always count. For a failed module, take
    // the log window around its last mention: Vite prints the code
    // error (message/frame/loc) there, not a request line.
    const logText = agentProcesses.map((entry) => entry.logs).join("\n");
    const moduleBase = event.path.split("/").pop() ?? "";
    const moduleAt = moduleBase ? logText.lastIndexOf(moduleBase) : -1;
    const relevantLogs = !failed ? ""
      : moduleAt >= 0 && /\.(?:vue|svelte|[tj]sx?|mjs|cjs)$/i.test(event.path)
        ? logText.slice(Math.max(0, moduleAt - 1500), moduleAt + 4000)
        : logText.includes(event.path) || logText.includes(String(event.status))
          ? logText : "";
    const targets = networkTargets(event, liveFiles, relevantLogs);
    const codeError = failed ? codeErrorForEvent(event, relevantLogs) : null;
    const showCodeError = Boolean((codeError && (codeError.message || codeError.line)) || targets[0]?.message);
    return (
      <div className={`networkDetail${failed ? " networkDetailError" : ""}`}>
        <p className="networkDetailTitle">
          <code>{isRuntimeEvent(event)
            ? liveEventLabel(event)
            : `${event.method} ${event.path}${event.query ? `?${event.query}` : ""}`}</code>
        </p>
        <p className="panelText">
          {statusMessage(event)}
          {event.port ? ` · port ${event.port}` : ""}
          {formatNetworkTime(event.at) ? ` · ${formatNetworkTime(event.at)}` : ""}
        </p>
        {showCodeError ? (
          <div className="networkDetailSection">
            <strong>{isRuntimeEvent(event) ? "Runtime error" : "Code error"}</strong>
            {(targets[0]?.message || codeError?.message) ? <p className="runFieldError">{targets[0]?.message || codeError?.message}</p> : null}
            <p className="panelText">
              {codeError?.plugin ? `Plugin: ${codeError.plugin}` : ""}
              {codeError?.plugin && (targets[0]?.line || codeError.line) ? " · " : ""}
              {(targets[0]?.line || codeError?.line)
                ? `${targets[0]?.file ?? codeError?.file}:${targets[0]?.line || codeError?.line}${codeError?.column ? `:${codeError.column}` : ""}`
                : ""}
            </p>
            {codeError?.frames?.length
              ? codeError.frames.map((entry, index) => (
                <pre key={index} className="previewOutput networkBody">{entry.frame}</pre>
              ))
              : codeError?.frame
                ? <pre className="previewOutput networkBody">{codeError.frame}</pre>
                : null}
          </div>
        ) : null}
        <div className="networkDetailSection">
          <strong>{failed ? "Faulty blocks / stack frames" : "Matched blocks"}</strong>
          {targets.length ? (
            <ul className="networkTargets">
              {targets.map((target) => (
                <li key={`${target.file}:${target.line}:${target.blockId}`}>
                  <button
                    type="button"
                    className={failed ? "networkTargetError" : ""}
                    title={`Open ${target.file} at line ${target.line} and highlight it in the editor.`}
                    onClick={() => void jumpToNetworkTarget(event, target, relevantLogs)}
                  >
                    {target.blockName} · {target.file}{target.line ? `:${target.line}` : ""}
                  </button>
                  <span className="usedByFile">{target.reason}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="panelText">No block matched this request yet. Open the file that calls or serves it, or check the path against its route registration.</p>
          )}
        </div>
        {isRuntimeEvent(event) ? (
          <div className="networkDetailSection">
            <strong>Stack</strong>
            {event.stack
              ? <pre className="previewOutput networkBody">{event.stack}</pre>
              : <p className="panelText">No stack reported by the browser for this error.</p>}
          </div>
        ) : (
          <>
            {renderHeaders("Request headers", event.requestHeaders)}
            {renderBody("Request body", event.requestBody, event.requestHeaders, event.requestBodyMalformed, event.requestSize)}
            {renderHeaders("Response headers", event.responseHeaders)}
            {renderBody("Response body", event.responseBody, event.responseHeaders, event.responseBodyMalformed, event.responseSize)}
          </>
        )}
      </div>
    );
  }

  // renderNetworkRow is one request row plus its detail when selected.
  // Clicking the selected row again collapses the detail, in every tab.
  function renderNetworkRow(event: LiveRequestEvent) {
    const failed = isLiveEventError(event);
    const key = networkEventKey(event);
    const selected = key === selectedNetworkKey;
    return (
      <li key={key}>
        <button
          type="button"
          className={`networkEventRow${failed ? " networkEventError" : ""}${selected ? " networkEventSelected" : ""}`}
          aria-expanded={selected}
          title={selected
            ? "Collapse this request detail."
            : "Inspect this request: status, headers, bodies, matched blocks."}
          onClick={() => inspectNetworkEvent(event)}
        >
          <span className="networkChevron" aria-hidden="true">
            <i className="fa-solid fa-chevron-right" />
          </span>
          <span className="networkStatus">{isRuntimeEvent(event) ? "ERR" : event.status || (failed ? "0" : "—")}</span>
          <span className="networkMethod">{isRuntimeEvent(event) ? "runtime" : event.method}</span>
          <span className="networkPath">{isRuntimeEvent(event)
            ? liveEventLabel(event)
            : `${event.path}${event.query ? `?${event.query}` : ""}`}</span>
          <span className="networkMeta">
            {event.durationMs ? `${Math.round(event.durationMs)} ms · ` : ""}
            {formatNetworkSize(networkEventSize(event))}
            {formatNetworkTime(event.at) ? ` · ${formatNetworkTime(event.at)}` : ""}
          </span>
        </button>
        {selected ? renderNetworkDetail(event) : null}
      </li>
    );
  }

  // renderCaptureStatus: Monitor (Performance) keeps the full
  // filterable Network inspector. Debugger lists scoped errors
  // first, then recent requests, so live network monitoring
  // bodies/headers are inspectable where the user is debugging.
  function renderCaptureStatus(mode: "monitor" | "debugger" = "monitor") {
    const diagnostics = captureDiagnostics(capturedEvents, liveEventsSeen);
    const allEvents = allNetworkEvents();
    const debuggerScopeLabel = currentFile
      ? `${currentFile}${chainBlocks.length ? ` · ${chainBlocks.map((block) => block.name).join(" → ")}` : ""}`
      : "no file open";
    const scopedErrors = mode === "debugger"
      ? debuggerNetworkErrors(allEvents, liveFiles, {
          file: currentFile,
          blockIds: effectiveChainIds,
        })
      : [];
    // Debugger shows scoped errors first, then the recent requests
    // themselves, so monitoring On/Ask-approved bodies and headers
    // are inspectable here — not only in Performance. Clicking a
    // row opens the shared detail (headers redacted sidecar-side).
    const visibleEvents = mode === "debugger"
      ? [...scopedErrors, ...[...allEvents].reverse()
          .filter((event) => !scopedErrors.some((error) =>
            networkEventKey(error) === networkEventKey(event)))].slice(0, 60)
      : filterNetworkEvents(allEvents, networkFilter).slice(0, 60);
    const selectedEvent = allEvents.find((event) =>
      networkEventKey(event) === selectedNetworkKey) ?? null;
    const noBodies = effectiveCaptureBodies && diagnostics.eventsSeen > 0 && diagnostics.bodiesCaptured === 0;
    const networkStatus = captureStatusLabel(
      captureStatus, effectiveCaptureBodies, runningCapturePorts(),
    );
    const networkDisconnected = networkStatus === "No network connected"
      && allEvents.length === 0;
    const filters: { id: NetworkFilter; label: string }[] = [
      { id: "all", label: "All" },
      { id: "errors", label: "Errors" },
      { id: "api", label: "API" },
      { id: "modules", label: "Modules" },
    ];
    return (
      <div className="captureStatus networkInspector">
        <div className="panelHeading">
          <span>{mode === "debugger" ? "Network + runtime errors" : "Network"}</span>
          <span
            className="lightbulb"
            title={mode === "debugger"
              ? `Errors for ${debuggerScopeLabel}. Click a row to inspect. Full list: Performance ▸ Monitor.`
              : "Click a row to inspect. Capture: Settings ▸ Automation."}
          >
            <i className="fa-solid fa-lightbulb" aria-hidden="true" />
          </span>
        </div>
        {networkDisconnected ? (
          <p className="panelText">No network connected</p>
        ) : mode === "debugger" ? (
          <p className="panelText">
            {networkStatus} · {scopedErrors.length} error{scopedErrors.length === 1 ? "" : "s"}
            {" "}· {allEvents.length} request{allEvents.length === 1 ? "" : "s"}
          </p>
        ) : (
          <p className="panelText">
            {networkStatus} · {diagnostics.eventsSeen} events · {diagnostics.bodiesCaptured} with bodies
            {" "}· {liveMatched.events} matched / {liveMatched.blocks} block hits
            {noBodies ? " · no bodies yet" : ""}
            {lastLive ? <> · last {liveEventLabel(lastLive.event)} → {lastLive.matches.map((match) => match.blockName).join(", ")}</> : ""}
          </p>
        )}
        {livePollError ? (
          <p className="runFieldError">Capture poll failing: {livePollError}</p>
        ) : null}
        {mode === "monitor" && !networkDisconnected ? (
          <div className="panelActions networkFilters" role="group" aria-label="Network filter">
            {filters.map((filter) => (
              <button
                key={filter.id}
                type="button"
                className={networkFilter === filter.id ? "networkFilterActive" : ""}
                aria-pressed={networkFilter === filter.id}
                onClick={() => setNetworkFilter(filter.id)}
              >
                {filter.label} ({filterNetworkEvents(allEvents, filter.id).length})
              </button>
            ))}
          </div>
        ) : null}
        {visibleEvents.length === 0 && !networkDisconnected ? (
          <p className="panelText">
            {mode === "debugger"
              ? effectiveCaptureBodies
                ? "No requests yet. Poke the running app, then look again."
                : "No errors. Live network monitoring is off (Settings ▸ Automation)."
              : `No ${networkFilter === "all" ? "" : `${networkFilter} `}requests yet.`}
          </p>
        ) : (
          <ul className="networkEventList">
            {visibleEvents.map((event) => renderNetworkRow(event))}
          </ul>
        )}
        {mode === "monitor" && !networkDisconnected ? (
          <>
            <details className="captureDetails">
              <summary>Capture detail</summary>
              <p className="panelText">
                {diagnostics.requestBodies} request bodies · {diagnostics.responseBodies} response bodies · {liveFiles.length} files / {liveBlocksConsidered} blocks considered
              </p>
            </details>
            {selectedEvent && !visibleEvents.some((event) => networkEventKey(event) === selectedNetworkKey)
              ? renderNetworkDetail(selectedEvent)
              : null}
          </>
        ) : null}
      </div>
    );
  }

  // renderNetworkPerformance is the Performance tab's network view:
  // response-time evidence per route, under call stack performance.
  // Detail inspection is shared; the full list is in Monitor above.
  function renderNetworkPerformance() {
    const allEvents = allNetworkEvents();
    const routes = networkPerformance(allEvents);
    const slowest = slowestNetworkEvents(allEvents, 10);
    const networkStatus = captureStatusLabel(
      captureStatus, effectiveCaptureBodies, runningCapturePorts(),
    );
    const formatMs = (value: number) => value ? `${Math.round(value)} ms` : "—";
    return (
      <div className="captureStatus networkInspector networkPerformance">
        <div className="panelHeading">
          <span>Network performance</span>
          <span
            className="lightbulb"
            title="Response times by route. Click a request to inspect."
          >
            <i className="fa-solid fa-lightbulb" aria-hidden="true" />
          </span>
        </div>
        {allEvents.length === 0 ? (
          <p className="panelText">
            {networkStatus === "No network connected" ? networkStatus : "No requests captured yet."}
          </p>
        ) : (
          <>
            <table className="perfTable networkPerfTable">
              <thead>
                <tr><th>Route</th><th>Avg</th><th>p95</th><th>Max</th><th>Calls</th><th>Errors</th></tr>
              </thead>
              <tbody>
                {routes.slice(0, 20).map((route) => (
                  <tr key={route.key} className={route.errors ? "networkPerfErrors" : ""}>
                    <td>{route.method} {route.route}</td>
                    <td>{formatMs(route.averageMs)}</td>
                    <td>{formatMs(route.p95Ms)}</td>
                    <td>{formatMs(route.maxMs)}</td>
                    <td>{route.count}</td>
                    <td>{route.errors} ({Math.round(route.errorRate * 100)}%)</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {slowest.length ? (
              <>
                <div className="panelHeading">
                  <span>Slowest requests</span>
                </div>
                <ul className="networkEventList">
                  {slowest.map((event) => renderNetworkRow(event))}
                </ul>
              </>
            ) : (
              <p className="panelText">No timed requests yet.</p>
            )}
          </>
        )}
      </div>
    );
  }

  // renderInputSource picks mock inputs or the latest captured real
  // input for the first/selected block, labelled either way. The whole
  // chain counts for matching, and no-match says why.
  function renderInputSource(block: CodeBlock | null, focus: CodeBlock[] = block ? [block] : []) {
    const diagnosis = block ? realDiagnosisFor(focus.length ? focus : [block]) : null;
    const real = diagnosis?.choice ?? null;
    const networkStatus = captureStatusLabel(
      captureStatus, effectiveCaptureBodies, runningCapturePorts(),
    );
    return (
      <div className="inputSource">
        <label className="runField">
          <span>
            Input source{" "}
            <span
              className="lightbulb"
              title="Auto: Real while the project runs, Mock when it does not. Pick Mock or Real to override for an isolated chain; the override resets when the project starts or stops."
            >
              <i className="fa-solid fa-lightbulb" aria-hidden="true" />
            </span>
          </span>
          <select
            value={inputSourceOverride ?? "auto"}
            onChange={(event) => setInputSourceOverride(
              event.target.value === "auto" ? null : event.target.value as "mock" | "real",
            )}
          >
            <option value="auto">{inputSourceAutoLabel(projectRunning)}</option>
            <option value="mock">Mock (guessed, manual)</option>
            <option value="real" disabled={!real && inputSourceOverride !== "real"}>
              {real ? `${real.label} (manual)` : "Real (none captured yet)"}
            </option>
          </select>
        </label>
        <p className="panelText">{inputSourceNote(inputSourceOverride, projectRunning)}</p>
        {real ? (
          <p className="panelText">Matched: {real.matchReason}.</p>
        ) : (
          <p className="panelText">
            {networkStatus.startsWith("Connected")
              ? "No matching real input."
              : networkStatus}
          </p>
        )}
      </div>
    );
  }

  // renderMocksPanel lists the mocks an isolated run will use, with a
  // JSON override field per mock. Empty override keeps the guess.
  function renderMocksPanel(focus: CodeBlock[]) {
    if (focus.length === 0) return null;
    const { overrides } = parseMockOverrides();
    const real = inputSource === "real" ? realChoiceFor(focus[0], focus) : null;
    const { specs } = buildMockEnvironment(
      collectMockNames(focus, blocks),
      fileText,
      {
        overrides,
        realResponse: real?.body,
        realResponses: inputSource === "real" ? realResponsesForFocus(focus) : undefined,
        props: focus[0]?.inputs ?? [],
      },
    );
    if (specs.length === 0) return null;
    return (
      <details className="mocksPanel">
        <summary title="Guessed mocks. Override with JSON; empty keeps the guess.">
          Mocks used ({specs.length})
        </summary>
        {specs.map((spec: MockSpec) => (
          <div key={spec.name} className="mockRow">
            <p className="mockHead">
              <strong>{spec.name}</strong>
              <span className="usedByFile">{spec.kind} · {spec.source}</span>
            </p>
            <p className="panelText">{spec.description}</p>
            <pre className="previewOutput">{displayValue(spec.preview, 2000)}</pre>
            <label className="runField">
              Override {spec.name} (JSON)
              <input
                value={mockOverrideTexts[spec.name] ?? ""}
                placeholder="empty = guessed mock"
                title={`JSON value replacing the ${spec.name} mock for isolated runs.`}
                onChange={(event) => setMockOverrideTexts({ ...mockOverrideTexts, [spec.name]: event.target.value })}
              />
            </label>
          </div>
        ))}
      </details>
    );
  }

  // renderChainPanel is the one Debugger runner: the selected block is
  // a graph chain of one, Shift-click adds connected steps. First-block
  // fields, class method picker, data/import detail, input source, and
  // mocks all live here instead of a separate selected-block panel.
  // renderAgentChainSteps shows the last agent run_chain steps, even
  // when the chain lives in a file that is not open in the graph.
  function renderAgentChainSteps() {
    if (agentChainSteps.length === 0) return null;
    return (
      <div className="runPanel">
        <div className="panelHeading">
          <span>Agent chain run</span>
          <button type="button" className="iconButton" onClick={() => setAgentChainSteps([])}>Clear</button>
        </div>
        <ol className="chainList">
          {agentChainSteps.map((step, index) => (
            <li key={`${step.file}-${step.name}-${index}`} className={step.ok ? "" : "chainStepFailed"}>
              <span className="chainBadge">{index + 1}</span>
              <span className="chainStepMain">
                <strong>{step.name}</strong>
                <span className="usedByFile">{step.file}</span>
                <span className={step.ok ? "runResultOk" : "runResultFailed"}>
                  {step.ok ? "✓" : "✕"} {step.durationMs.toFixed(1)} ms
                </span>
                {step.ok
                  ? <pre className="previewOutput">{displayValue(step.output, 2000)}</pre>
                  : <p className="runFieldError">{step.error}</p>}
              </span>
            </li>
          ))}
        </ol>
      </div>
    );
  }

  // renderDebuggerPanel is the depth surface: pause controls,
  // breakpoints, watch pins, snapshot scrubber, and evaluate. Manual
  // Show/scrub only — nothing here moves the editor on its own except
  // a breakpoint pause the user set.
  function renderDebuggerPanel() {
    const snapshot = selectedSnapshot;
    const watchRows = snapshot
      ? snapshotWatchRows[selectedSnapshotIndex]
        ?? watchValues(debuggerState.watches, debugContext({
          values: {
            ...(snapshot.input && typeof snapshot.input === "object"
              ? snapshot.input as Record<string, unknown> : {}),
            ...trackedDataValuesAt(
              debugSnapshots, debuggerState.watches, selectedSnapshotIndex,
            ),
          },
          output: snapshot.output, instance: snapshot.instance,
          previous: snapshot.previous,
          blockName: snapshot.blockName, file: snapshot.file,
        }))
      : [];
    const sectionLabel = (label: string, title: string) => (
      <div className="runPanelLabel debugSectionLabel">
        <span>{label}</span>
        <span className="lightbulb" title={title}>
          <i className="fa-solid fa-lightbulb" aria-hidden="true" />
        </span>
      </div>
    );
    return (
      <div className="runPanel debuggerPanel">
        <div className="panelHeading">
          <span><i className="fa-solid fa-bug" aria-hidden="true" /> Breakpoints, watches, snapshots</span>
          <span
            className="lightbulb"
            title="Gutter line or block dot toggles a breakpoint. Pauses between blocks, not mid-line. Safe expressions only."
          >
            <i className="fa-solid fa-lightbulb" aria-hidden="true" />
          </span>
        </div>
        {debugPause ? (
          <div className="debugPause" role="status">
            <p><i className="fa-solid fa-circle-pause" aria-hidden="true" /> {debugPause.message}</p>
            <div className="panelActions">
              <button type="button" onClick={() => resumeDebug("continue")}>
                <i className="fa-solid fa-play" aria-hidden="true" /> Continue
              </button>
              {debugPause.reason !== "error" ? (
                <button type="button" onClick={() => resumeDebug("step")}>
                  <i className="fa-solid fa-forward-step" aria-hidden="true" /> Step
                </button>
              ) : null}
              <button type="button" onClick={() => resumeDebug("stop")}>
                <i className="fa-solid fa-stop" aria-hidden="true" /> Stop
              </button>
            </div>
          </div>
        ) : null}
        <label className="switchRow debugSwitch">
          <span className="switchControl">
            <input
              type="checkbox"
              role="switch"
              aria-label="Pause on error"
              checked={debuggerState.pauseOnError}
              onChange={(event) => setDebuggerState((previous) => ({
                ...previous, pauseOnError: event.target.checked,
              }))}
            />
            <span className="switchTrack" aria-hidden="true" />
          </span>
          <span>Pause on error</span>
        </label>
        {debuggerState.breakpoints.length === 0 ? null : (
          <ul className="breakpointList">
            {debuggerState.breakpoints.map((breakpoint) => (
              <li key={breakpoint.id} className={breakpoint.enabled ? "" : "breakpointOff"}>
                <span className="breakpointHead">
                  <button
                    type="button"
                    className="breakpointDotButton"
                    title={breakpoint.enabled ? "Disable breakpoint" : "Enable breakpoint"}
                    aria-label={breakpoint.enabled ? "Disable breakpoint" : "Enable breakpoint"}
                    onClick={() => updateBreakpoint(breakpoint.id, { enabled: !breakpoint.enabled })}
                  >
                    <i className={breakpoint.logpoint !== undefined
                      ? "fa-solid fa-comment-dots breakpointLogpointIcon"
                      : "fa-solid fa-circle breakpointIcon"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="breakpointWhere"
                    title="Show this breakpoint in the editor"
                    onClick={() => void showRuleLocation({
                      file: breakpoint.file,
                      line: breakpoint.line ?? blocks.find((block) => block.name === breakpoint.blockName)?.startLine ?? 1,
                      column: 0, snippet: "",
                    })}
                  >
                    {breakpoint.file}:{breakpoint.line ?? breakpoint.blockName}
                    {breakpoint.kind === "block" ? ` · ${breakpoint.blockName}` : ""}
                  </button>
                  <button
                    type="button"
                    className="iconButton breakpointRemove"
                    title="Remove breakpoint"
                    aria-label="Remove breakpoint"
                    onClick={() => setDebuggerState((previous) => ({
                      ...previous,
                      breakpoints: previous.breakpoints.filter((entry) => entry.id !== breakpoint.id),
                    }))}
                  >
                    <i className="fa-solid fa-trash-can" aria-hidden="true" />
                  </button>
                </span>
                <label className="runField">
                  Condition (optional)
                  <input
                    value={breakpoint.condition ?? ""}
                    placeholder="length(todos) > 3"
                    onChange={(event) => updateBreakpoint(breakpoint.id, {
                      condition: event.target.value || undefined,
                    })}
                  />
                </label>
                {breakpoint.condition && validateDebugExpression(breakpoint.condition) ? (
                  <p className="runFieldError">{validateDebugExpression(breakpoint.condition)}</p>
                ) : null}
                <Switch
                  className="debugSwitch"
                  label="Logpoint (print, do not pause)"
                  checked={breakpoint.logpoint !== undefined}
                  onChange={(checked) => updateBreakpoint(breakpoint.id, {
                    logpoint: checked ? "{input}" : undefined,
                  })}
                />
                {breakpoint.logpoint !== undefined ? (
                  <label className="runField">
                    Message, {"{expression}"} parts are filled in
                    <input
                      value={breakpoint.logpoint}
                      placeholder="title={title}"
                      onChange={(event) => updateBreakpoint(breakpoint.id, {
                        logpoint: event.target.value,
                      })}
                    />
                  </label>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {sectionLabel("Watch pins", "Pin an expression, e.g. length(todos). Shown per snapshot.")}
        <div className="debugAddRow">
          <button
            type="button"
            disabled={untrackedDataBlocks.length === 0}
            title={selectedDataBlocks.length === 0
              ? "Select one or more data nodes in the graph (Shift-click for several)."
              : untrackedDataBlocks.length === 0
                ? "Selected data already tracked."
                : `Track ${untrackedDataBlocks.map((block) => block.name).join(", ")} in the watch list.`}
            onClick={trackSelectedData}
          >
            <i className="fa-solid fa-database" aria-hidden="true" /> Track selected data
            {selectedDataBlocks.length ? ` (${selectedDataBlocks.length})` : ""}
          </button>
        </div>
        {debuggerState.watches.length === 0 ? null : (
          <ul className="watchList">
            {debuggerState.watches.map((watch) => {
              const row = watchRows.find((entry) => entry.id === watch.id);
              return (
                <li key={watch.id} className={row?.changed ? "watchChanged" : ""}>
                  <code title={watch.dataName ? `Tracked data · ${watch.dataFile ?? currentFile}` : undefined}>
                    {watch.dataName ? (
                      <i className="fa-solid fa-database" aria-hidden="true" />
                    ) : null}{" "}
                    {watch.label || watch.expression}
                  </code>
                  <span>{row
                    ? row.ok ? displayValue(row.value, 500) : `✕ ${row.error}`
                    : "—"}</span>
                  <button
                    type="button"
                    className="iconButton"
                    title="Remove watch pin"
                    aria-label="Remove watch pin"
                    onClick={() => setDebuggerState((previous) => ({
                      ...previous,
                      watches: previous.watches.filter((entry) => entry.id !== watch.id),
                    }))}
                  >
                    <i className="fa-solid fa-xmark" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="debugAddRow">
          <input
            value={watchDraft}
            placeholder="length(todos) or result.total"
            aria-label="Watch expression"
            onChange={(event) => setWatchDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") (event.currentTarget.nextElementSibling as HTMLButtonElement | null)?.click(); }}
          />
          <button
            type="button"
            onClick={() => {
              const expression = watchDraft.trim();
              const error = validateDebugExpression(expression);
              if (!expression || error) { setWatchError(error || "Type an expression first."); return; }
              setWatchError("");
              setWatchDraft("");
              setDebuggerState((previous) => previous.watches.some((entry) => entry.expression === expression)
                ? previous
                : { ...previous, watches: [...previous.watches, { id: `watch:${expression}`, expression }] });
            }}
          >
            <i className="fa-solid fa-thumbtack" aria-hidden="true" /> Pin watch
          </button>
        </div>
        {watchError ? <p className="runFieldError">{watchError}</p> : null}
        {sectionLabel("Snapshots", "Click a snapshot to inspect. Scrubbing does not re-run.")}
        {debugSnapshots.length === 0 ? (
          <p className="panelText">No snapshots yet.</p>
        ) : (
          <>
            <div className="debugAddRow">
              <button
                type="button"
                disabled={selectedSnapshotIndex <= 0}
                title="Previous snapshot"
                onClick={() => setSelectedSnapshotId(debugSnapshots[selectedSnapshotIndex - 1]?.id ?? "")}
              >
                <i className="fa-solid fa-backward-step" aria-hidden="true" />
              </button>
              <input
                type="range"
                min={0}
                max={debugSnapshots.length - 1}
                value={Math.max(0, selectedSnapshotIndex)}
                aria-label="Snapshot scrubber"
                onChange={(event) => setSelectedSnapshotId(
                  debugSnapshots[Number(event.target.value)]?.id ?? "",
                )}
              />
              <button
                type="button"
                disabled={selectedSnapshotIndex >= debugSnapshots.length - 1}
                title="Next snapshot"
                onClick={() => setSelectedSnapshotId(debugSnapshots[selectedSnapshotIndex + 1]?.id ?? "")}
              >
                <i className="fa-solid fa-forward-step" aria-hidden="true" />
              </button>
            </div>
            <ol className="snapshotList" aria-label="Snapshots in call order">
              {debugSnapshots.map((entry, index) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    className={[
                      "snapshotListItem",
                      index === selectedSnapshotIndex ? "snapshotListSelected" : "",
                      entry.phase === "error" ? "snapshotListError" : "",
                    ].join(" ")}
                    aria-current={index === selectedSnapshotIndex ? "true" : undefined}
                    title={`Inspect snapshot ${index + 1}: ${entry.phase} ${entry.blockName}`}
                    onClick={() => setSelectedSnapshotId(entry.id)}
                  >
                    <span className="snapshotListHead">
                      <span className="chainBadge">{index + 1}</span>
                      <strong>{entry.phase} {entry.blockName}</strong>
                      {entry.durationMs !== undefined ? (
                        <span className="snapshotListTime">
                          {entry.durationMs.toFixed(1)} ms
                        </span>
                      ) : null}
                    </span>
                    {snapshotWatchRows[index]?.length ? (
                      <span className="snapshotWatchValues">
                        {snapshotWatchRows[index].map((row) => (
                          <span
                            key={row.id}
                            className={row.changed ? "watchChanged" : ""}
                          >
                            <code>{row.expression}</code>
                            {": "}
                            {row.ok ? displayValue(row.value, 200) : `✕ ${row.error}`}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ol>
            {snapshot ? (
              <div className="snapshotDetail">
                <p className="panelText">
                  {selectedSnapshotIndex + 1}/{debugSnapshots.length} · {snapshot.phase} {snapshot.blockName}
                  {snapshot.line ? ` · line ${snapshot.line}` : ""}
                  {snapshot.durationMs !== undefined ? ` · ${snapshot.durationMs.toFixed(1)} ms` : ""}
                </p>
                <span className="runPanelLabel">Input</span>
                <pre className="previewOutput">{displayValue(snapshot.input, 2000)}</pre>
                {snapshot.error ? (
                  <p className="runFieldError">{snapshot.error}</p>
                ) : snapshot.phase === "after" ? (
                  <>
                    <span className="runPanelLabel">Output</span>
                    <pre className="previewOutput">{displayValue(snapshot.output, 2000)}</pre>
                  </>
                ) : null}
                <button
                  type="button"
                  title="Show this snapshot's block line in the editor"
                  onClick={() => void showRuleLocation({
                    file: snapshot.file,
                    line: snapshot.line
                      ?? blocks.find((block) => block.id === snapshot.blockId)?.startLine ?? 1,
                    column: 0, snippet: "",
                  })}
                >
                  <i className="fa-solid fa-location-dot" aria-hidden="true" /> Show {snapshot.file}:{snapshot.line ?? snapshot.blockName}
                </button>
              </div>
            ) : null}
          </>
        )}
        {sectionLabel(
          "Evaluate in snapshot",
          "Safe expressions: input names, result, previous, length(), contains(). No project calls or mutation.",
        )}
        <div className="debugAddRow">
          <input
            value={evaluateDraft}
            placeholder="result.total - previous.total"
            aria-label="Evaluate expression"
            onChange={(event) => setEvaluateDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") evaluateInSnapshot(); }}
          />
          <button type="button" onClick={evaluateInSnapshot}>
            <i className="fa-solid fa-calculator" aria-hidden="true" /> Evaluate
          </button>
        </div>
        {evaluateResult ? (
          <pre className={evaluateResult.ok ? "previewOutput" : "runFieldError"}>{evaluateResult.text}</pre>
        ) : null}
      </div>
    );
  }

  // External caller detail: data in, data back out, and how it
  // changes across the chain (run input -> entry output when known).
  function renderExternalCaller() {
    const caller = selectedExternalCaller;
    if (!caller) return null;
    const result = blockResults[caller.entryBlockId];
    const live = lastLive && lastLive.matches.some(
      (match) => match.file === currentFile && match.blockName === caller.entryBlockName)
      ? lastLive : null;
    return (
      <div className="externalCallerPanel">
        <div className="panelHeading">
          <span>◯ {caller.label} → {caller.entryBlockName}</span>
          <button type="button" className="graphScopeButton" title="Close external caller detail" onClick={() => setSelectedExternalCallerId("")}>✕</button>
        </div>
        <p className="panelText">
          External caller ({caller.kind}) of starting point {caller.entryBlockName} ({caller.entryLabel})
          {caller.callerFile ? <> at {caller.callerFile}:{caller.callerLine}</> : null}.
          Ctrl+click the circle to jump to the caller.
        </p>
        {caller.callText ? <pre className="previewOutput">{caller.callText}</pre> : null}
        <span className="runPanelLabel">Incoming data</span>
        <pre className="previewOutput">{live
          ? `${liveEventLabel(live.event)}${live.event.requestBody !== undefined ? `\n${displayValue(live.event.requestBody, 1000)}` : ""}`
          : result ? displayValue(result.input, 1000) : caller.incoming}</pre>
        <span className="runPanelLabel">Outgoing data</span>
        <pre className="previewOutput">{live
          ? `${live.event.status}${live.event.responseBody !== undefined ? `\n${displayValue(live.event.responseBody, 1000)}` : ""}`
          : result
            ? result.skipped ? `not probed: ${result.skipped}`
              : result.ok ? displayValue(result.output, 1000) : `✕ ${result.error}`
            : caller.outgoing}</pre>
        <p className="panelText">{caller.outgoing}. Run graph or use the app and this panel shows the real values crossing the circle.</p>
        {caller.callerFile ? (
          <div className="panelActions">
            <button type="button" title="Open the caller's file at the call site, graph included" onClick={() => jumpToExternalCaller(caller)}>
              <i className="fa-solid fa-arrow-up-right-from-square" aria-hidden="true" /> Jump to caller
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  // pickEntryPoint selects a starting point from the list exactly
  // like clicking its highlighted graph node: chain head + selected
  // block, so Run graph resolves it and the graph shows it selected.
  // A pick in another file opens that file at block scope first; the
  // effect below selects the block once it is parsed.
  function pickEntryPoint(entry: EntryPoint) {
    setEntryPickSelection(`${entry.file}::${entry.blockId}`);
    setChainIds([entry.blockId]);
    setChainResults([]);
    setChainNote("");
    if (entry.file !== currentFile) {
      changeScope("block", "", "");
      void openFile(project, entry.file, "activate").catch((error) => log(String(error)));
      return;
    }
    const block = blocks.find((candidate) => candidate.id === entry.blockId);
    if (block) selectBlock(block);
  }

  useEffect(() => {
    if (!entryPickSelection) return;
    const entry = entryPick.find(
      (candidate) => `${candidate.file}::${candidate.blockId}` === entryPickSelection,
    );
    if (!entry || entry.file !== currentFile) return;
    if (selectedBlockId === entry.blockId && chainIds[0] === entry.blockId) return;
    const block = blocks.find((candidate) => candidate.id === entry.blockId);
    if (!block) return;
    setChainIds([entry.blockId]);
    selectBlock(block);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryPickSelection, entryPick, currentFile, blocks]);

  // Starting-points list: snapshot-style rows, method name only.
  // Selectable here or on the graph; both selections stay in sync
  // through selectedBlockId / chainIds.
  function renderEntryPickList() {
    if (entryPick.length === 0) return null;
    const sameFile = entryPick.every((entry) => entry.file === currentFile);
    const noClear = entryPick.every(
      (entry) => entry.reason === "no clear starting point found",
    );
    const title = sameFile
      ? `${noClear ? "No clear starting point — this" : "This"} file exposes ${entryPick.length} method${entryPick.length === 1 ? "" : "s"} — pick one, then hit Run graph`
      : `${entryPick.length} starting points — pick one, then hit Run graph`;
    return (
      <div className="entryPickPanel">
        <p className="runResultOk entryPickTitle">{title}</p>
        <ol className="snapshotList entryPickList" aria-label="Starting points">
          {entryPick.map((entry, index) => {
            const selected = entryPickSelection
              ? entryPickSelection === `${entry.file}::${entry.blockId}`
              : selectedBlockId === entry.blockId || chainIds[0] === entry.blockId;
            return (
              <li key={`${entry.file}::${entry.blockId}`}>
                <button
                  type="button"
                  className={[
                    "snapshotListItem",
                    selected ? "snapshotListSelected" : "",
                  ].join(" ")}
                  aria-current={selected ? "true" : undefined}
                  aria-pressed={selected}
                  title={`${entry.blockName} — ${entry.label}${sameFile ? "" : ` (${entry.file})`}. Pick it, then hit Run graph.`}
                  onClick={() => pickEntryPoint(entry)}
                >
                  <span className="snapshotListHead">
                    <span className="chainBadge">{index + 1}</span>
                    <strong>{entry.blockName}</strong>
                    {sameFile ? null : (
                      <span className="snapshotListTime">{entry.file}</span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    );
  }

  function renderChainPanel() {
    const heading = (
      <div className="panelHeading">
        <span>Graph chain</span>
        <span
          className="lightbulb"
          title="Shift-click connected blocks to extend the chain. Output feeds the next block."
        >
          <i className="fa-solid fa-lightbulb" aria-hidden="true" />
        </span>
      </div>
    );
    // Whole-graph run/step live here, not in the top bar: they are
    // Debugger actions. Unit tests and rules keep their own tab buttons.
    const graphRunControls = (
      <>
      <div className="panelActions">
        <button type="button" disabled={Boolean(busy) || (graphScope === "block" && blocks.length === 0)} onClick={() => void runGraphAction()}>
          {busy === "Running graph" ? <span className="spinner" /> : <i className="fa-solid fa-play" aria-hidden="true" />} Run graph
        </button>
        <button
          type="button"
          disabled={Boolean(busy) || blocks.length === 0 || Boolean(debugPause)}
          title="Run one block at a time, in dependency order. Input comes from Sample input by the graph actions."
          onClick={() => void stepGraphAction()}
        >
          <i className="fa-solid fa-forward-step" aria-hidden="true" />
          {stepState ? `Step ${stepState.index}/${stepState.total}` : "Step"}
        </button>
        <button
          type="button"
          disabled={Boolean(busy)}
          title="Clear run results, errors, and stepping so you can fix the input and run again."
          onClick={resetStepRun}
        >
          <i className="fa-solid fa-rotate-left" aria-hidden="true" /> Reset
        </button>
      </div>
      {renderEntryPickList()}
      {debuggerRunNote ? (
        <p className={debuggerRunNote.ok ? "runResultOk" : "runResultFailed"}>{debuggerRunNote.text}</p>
      ) : null}
      </>
    );
    if (chainBlocks.length === 0) {
      return (
        <>
          <div className="runPanel chainPanel">
            {heading}
            {graphRunControls}
            {renderExternalCaller()}
            {chainNote ? <p className="runFieldError">{chainNote}</p> : null}
          </div>
          {renderDebuggerPanel()}
          {renderAgentChainSteps()}
          {renderGroupPanel()}
          {renderTestFilePanel()}
        </>
      );
    }
    const first = chainBlocks[0];
    const firstDataValue = first.kind === "data" && runExampleResult?.blockName === first.name
      ? runExampleResult
      : null;
    return (
      <>
      <div className="runPanel chainPanel">
        {heading}
        {graphRunControls}
        {renderExternalCaller()}
        <ol className="chainList">
          {chainBlocks.map((block, index) => {
            const step = chainResults[index];
            return (
              <li key={block.id} className={step && !step.result.ok ? "chainStepFailed" : ""}>
                <span className="chainBadge">{index + 1}</span>
                <span className="chainStepMain">
                  <strong>
                    <button
                      type="button"
                      className="blockBreakpointButton"
                      title={`Toggle breakpoint on ${block.name} (pauses before it runs)`}
                      aria-label={`Toggle breakpoint on ${block.name}`}
                      onClick={() => toggleBlockBreakpoint(block)}
                    >
                      <i className={`fa-solid fa-circle${debuggerState.breakpoints.some((entry) => entry.file === currentFile && entry.blockName === block.name && entry.kind === "block")
                        ? " breakpointIcon" : " breakpointIconOff"}`} aria-hidden="true" />
                    </button>
                    {block.name}
                  </strong>
                  <span className="usedByFile">{block.kind}</span>
                  {step ? (
                    <>
                      <span className={step.result.ok ? "runResultOk" : "runResultFailed"}>
                        {step.result.ok ? "✓" : "✕"} {step.result.label} · {step.result.durationMs.toFixed(1)} ms
                      </span>
                      <span className="runPanelLabel">Input</span>
                      <pre className="previewOutput">{displayValue(step.inputValues, 2000)}</pre>
                      {step.result.instance !== undefined ? (
                        <>
                          <span className="runPanelLabel">Instance</span>
                          <pre className="previewOutput">{displayValue(step.result.instance, 2000)}</pre>
                        </>
                      ) : null}
                      {step.result.ok ? (
                        <>
                          <span className="runPanelLabel">{block.kind === "data" ? "Value" : "Output"}</span>
                          <pre className="previewOutput">{displayValue(step.result.output, 2000)}</pre>
                        </>
                      ) : (
                        <p className="runFieldError">{step.result.error}</p>
                      )}
                      {step.mocksUsed.length ? (
                        <>
                          <span className="runPanelLabel">Mocks</span>
                          <span className="panelText">
                            {step.mocksUsed.map((spec) => `${spec.name} (${spec.source})`).join(", ")}
                          </span>
                        </>
                      ) : null}
                    </>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
        {first.kind === "data" ? (
          firstDataValue && chainResults.length === 0 ? (
            <>
              <p className="runPanelLabel">Value</p>
              {firstDataValue.ok
                ? <pre className="previewOutput">{displayValue(firstDataValue.output, 2000)}</pre>
                : <p className="runFieldError">{firstDataValue.error}</p>}
            </>
          ) : null
        ) : first.kind === "import" ? (
          <p className="panelText">Import from {first.source || "another file"}: {first.members.join(", ") || "nothing named"}.</p>
        ) : first.kind === "class" ? (
          <>
            <p className="runPanelLabel">Constructor</p>
            {runFieldInputs(first.inputs, chainFieldTexts, setChainFieldTexts)}
            <label className="runField">
              Method
              <select value={runMethod} onChange={(event) => pickRunMethod(event.target.value)}>
                <option value="">Constructor only</option>
                {runMethods.map((member) => (
                  <option key={member.name} value={member.name}>{member.name}()</option>
                ))}
              </select>
            </label>
            {runMember ? (
              <>
                <p className="runPanelLabel">{runMember.name} parameters</p>
                {runFieldInputs(runMember.inputs, runMethodFieldTexts, setRunMethodFieldTexts)}
              </>
            ) : null}
          </>
        ) : (
          <>
            <p className="runPanelLabel">{first.name} parameters</p>
            {runFieldInputs(first.inputs, chainFieldTexts, setChainFieldTexts)}
          </>
        )}
        {renderInputSource(first, chainBlocks)}
        {renderMocksPanel(chainBlocks)}
        {chainFieldError ? <p className="runFieldError">{chainFieldError}</p> : null}
        {runFieldError ? <p className="runFieldError">{runFieldError}</p> : null}
        {chainNote ? <p className="runFieldError">{chainNote}</p> : null}
        <div className="panelActions">
          <button type="button" disabled={Boolean(busy)} onClick={() => void runChainAction()}>
            {busy === "Debugger" ? <span className="spinner" /> : <i className="fa-solid fa-play runPlayIcon" aria-hidden="true" />}
            {" "}{first.kind === "class" && chainBlocks.length === 1
              ? runMethod ? `Construct and run ${first.name}.${runMethod}()` : `Construct ${first.name}`
              : "Run chain"}
          </button>
          <button
            type="button"
            disabled={Boolean(busy) || chainBlocks.length <= 1}
            title="Remove added steps and keep the selected block as a chain of one."
            onClick={() => {
              setChainIds(selectedBlockId ? [selectedBlockId] : [first.id]);
              setChainResults([]);
              setChainNote("");
            }}
          >
            Clear chain
          </button>
        </div>
        {renderUsedBy()}
        {renderImporters()}
      </div>
      {renderDebuggerPanel()}
      {renderAgentChainSteps()}
      {renderGroupPanel()}
      {renderTestFilePanel()}
      </>
    );
  }

  // --- Agent connection (direct API): model proposes, user accepts. ---

  const activeProvider = providers.find((provider) => provider.id === providerId)
    ?? providers.find((provider) => provider.id === settings.agentProviderId)
    ?? providers[0] ?? null;

  function agentAutomationFor(providerId = settings.agentProviderId): Required<AgentAutomationSettings> {
    return {
      fallbackEnabled: settings.fallbackEnabled,
      fallbackCrossProvider: settings.fallbackCrossProvider,
      autoFix: settings.automation.autoFix,
      recheckAfterApply: settings.automation.recheckAfterApply,
      autoFixMaxAttempts: settings.autoFixMaxAttempts,
      ...((settings.agentAutomation ?? {})[providerId] ?? {}),
    };
  }

  function updateAgentAutomation(patch: AgentAutomationSettings) {
    const providerId = settings.agentProviderId || activeProvider?.id || "";
    if (!providerId) return;
    setSettings((previous) => ({
      ...previous,
      agentAutomation: {
        ...previous.agentAutomation,
        [providerId]: { ...((previous.agentAutomation ?? {})[providerId] ?? {}), ...patch },
      },
    }));
  }

  // agentChoiceForTier resolves one job size to a saved provider + model.
  // Tier choices win; the main provider/model is the standard fallback.
  function agentChoiceForTier(tier: TaskTier): { provider: Provider; model: string } | null {
    const choice = settings.agentTiers[tier];
    const provider = providers.find((entry) => entry.id === choice.providerId) ?? activeProvider;
    if (!provider) return null;
    const model = choice.model.trim()
      || (tier === "standard" ? settings.agentModel.trim() : "")
      || defaultTierModel(provider, tier);
    return { provider, model };
  }

  function harnessModelForTier(tier: TaskTier): string {
    return settings.harnessTierModels[tier].trim()
      || (tier === "standard" ? settings.harnessModel.trim() : "")
      || settings.harnessModel.trim();
  }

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
      selectedBlock ? "" : `Whole open file:\n${fileText.slice(0, 6000)}`,
      `Unit tests: ${visibleTests.map((test) => `${test.blockName}: ${test.description}`).join("; ") || "none"}`,
      `Project rules: ${metadata.projectRules.map((rule) => rule.enabled === false ? `${rule.text} (off)` : rule.text).join("; ") || "none"}`,
      selectedBlock
        ? `Block rules: ${(metadata.blockRules[metaKey(currentFile, selectedBlock.name)] ?? []).map((rule) => rule.text).join("; ") || "none"}`
        : "",
      previewError ? `Last Debugger error: ${previewError.block}: ${previewError.message}` : "",
      `Last checks: ${testSummary}; ${ruleSummary}.`,
    ];
    return { summary, detail: lines.filter(Boolean).join("\n\n") };
  }


  // quotaPreflight checks candidates before a turn spends anything.
  // Fallback candidates count: one allowed model is enough to proceed.
  // Manual turns stop-and-ask; automatic tasks pause. Returns the
  // one-turn override flag, or null when the turn must not send.
  async function quotaPreflight(
    candidates: { providerId: string; provider?: string; model: string; tier: TaskTier }[],
    task: string,
    automatic: boolean,
    estimatedTokens: number,
  ): Promise<boolean | null> {
    try {
      const result = await apiJson<{ allowed: boolean; decisions: QuotaDecision[] }>("/api/agent/quota-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidates: candidates.map((candidate) => ({ ...candidate, task, automatic, estimatedTokens })),
          tzOffsetMinutes: new Date().getTimezoneOffset(),
        }),
      });
      const warnings = [...new Set(result.decisions.flatMap((decision) => decision.warnings ?? []))];
      warnings.forEach((warning) => log(`Quota warning: ${warning}`));
      if (result.allowed) return false;
      const message = quotaBlockedMessage(result.decisions, automatic);
      if (automatic) {
        quotaStoppedRef.current = true;
        setAutoFixNote(message);
        log(message);
        return null;
      }
      return window.confirm(message) ? true : null;
    } catch {
      // A failed preflight must not block the editor; the server still
      // enforces quotas inside /api/chat for direct turns.
      return false;
    }
  }

  async function saveQuotas(next: QuotaData) {
    try {
      const saved = await apiJson<QuotaData>(`/api/agent/quotas?tzOffsetMinutes=${new Date().getTimezoneOffset()}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quotas: next.quotas, prices: next.prices }),
      });
      setQuotaData(saved);
      setQuotaNote("Quotas saved.");
    } catch (error) {
      setQuotaNote(error instanceof Error ? error.message : "could not save quotas");
    }
  }

  // stopChat aborts the running turn, direct or harness. Partial
  // text and finished tool calls stay in the chat; the server cancels
  // the provider call or ACP session through the dropped connection.
  function stopChat() {
    if (autoFixRunningRef.current) {
      autoFixStopRef.current = true;
      setAutoFixNote("Auto-fix stopped by you.");
    }
    if (!chatAbortRef.current) return;
    setChatStopping(true);
    chatAbortRef.current.abort();
  }

  // sendChat posts one turn; proposals land under the reply, unapplied.
  // Direct turns stream: tokens and tool events land live, then the
  // final event carries proposals and the answered-by badge.
  async function sendChat(
    text: string,
    expectedProposal?: ExpectedProposal,
    structured = false,
    tier: TaskTier = expectedProposal && expectedProposal.kind !== "node" ? "light" : "standard",
    options: { task?: string; automatic?: boolean; displayText?: string; resume?: boolean; requireProposal?: boolean } = {},
  ): Promise<Proposal[]> {
    const trimmed = text.trim();
    if (!trimmed || chatBusy) return [];
    // The bubble shows the friendly request; the full prompt (draft
    // template included) is what the agent gets and history replays.
    const derivedDisplay = chatDisplayText({ text: trimmed });
    const displayText = options.displayText?.trim()
      || (derivedDisplay !== trimmed ? derivedDisplay : "");
    const task = options.task
      ?? (expectedProposal ? `draft-${expectedProposal.kind}` : "chat");
    if (settings.chatMode === "harness") {
      await sendHarnessChat(trimmed, tier, task, options.automatic === true, displayText);
      return [];
    }
    const choice = agentChoiceForTier(tier);
    if (!choice) {
      setActiveTab("Chat with your agent");
      log("No agent provider yet. Add one in Settings ▸ Providers, then pick it in Settings ▸ Agent. Local providers need no key.");
      return [];
    }
    const history: ChatEntry[] = [
      ...chatEntriesRef.current,
      { role: "user", text: trimmed, ...(displayText ? { displayText } : {}) },
    ];
    chatEntriesRef.current = history;
    setChatEntries(history);
    setChatBusy(true);
    setChatStopping(false);
    const controller = new AbortController();
    chatAbortRef.current = controller;
    // Live parts build the assistant entry as events arrive; the
    // final event then adds proposals and the answered-by badge.
    let liveParts: ChatPart[] = [];
    let liveProposalRaws: unknown[] = [];
    let streamError: { incomplete?: boolean; retryAt?: string; toolEvents?: ToolCall[] } | null = null;
    let placeholderAdded = false;
    const updateLiveParts = (change: (parts: ChatPart[]) => ChatPart[]) => {
      liveParts = change(liveParts);
      const entries = [...chatEntriesRef.current];
      // The placeholder sits right after history; tool-event polling
      // may append its own entry meanwhile, so never assume last.
      const placeholderIndex = history.length;
      if (!entries[placeholderIndex]) return;
      entries[placeholderIndex] = {
        ...entries[placeholderIndex],
        parts: liveParts,
        text: partsToText(liveParts),
      };
      chatEntriesRef.current = entries;
      setChatEntries(entries);
    };
    try {
      const tierChoices = {
        light: agentChoiceForTier("light"),
        standard: agentChoiceForTier("standard"),
        heavy: agentChoiceForTier("heavy"),
      };
      const fallbacks = buildFallbackChain(
        tier,
        {
          light: { providerId: tierChoices.light?.provider.id ?? "", model: tierChoices.light?.model ?? "" },
          standard: { providerId: tierChoices.standard?.provider.id ?? "", model: tierChoices.standard?.model ?? "" },
          heavy: { providerId: tierChoices.heavy?.provider.id ?? "", model: tierChoices.heavy?.model ?? "" },
        },
        { enabled: agentAutomationFor().fallbackEnabled, allowCrossProvider: agentAutomationFor().fallbackCrossProvider },
      );
      const quotaOverride = await quotaPreflight(
        [
          { providerId: choice.provider.id, provider: choice.provider.name, model: choice.model, tier },
          ...fallbacks.map((fallback) => ({
            providerId: fallback.providerId,
            provider: providers.find((entry) => entry.id === fallback.providerId)?.name,
            model: fallback.model,
            tier: fallback.tier,
          })),
        ],
        task,
        options.automatic === true,
        estimateTokenCount(trimmed + chatContext().detail),
      );
      if (quotaOverride === null) {
        const message = options.automatic
          ? "Automatic task paused: quota reached. Raise it in Settings ▸ Agent to continue."
          : "Not sent: quota limit reached and you chose not to send anyway.";
        chatEntriesRef.current = [...history, { role: "assistant", text: message }];
        setChatEntries(chatEntriesRef.current);
        log(message);
        return [];
      }
      if (controller.signal.aborted) throw new DOMException("Stopped.", "AbortError");
      chatEntriesRef.current = [...history, { role: "assistant", text: "", parts: [] }];
      setChatEntries(chatEntriesRef.current);
      placeholderAdded = true;
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          providerId: choice.provider.id,
          model: choice.model,
          tier,
          task,
          automatic: options.automatic === true,
          quotaOverride,
          tzOffsetMinutes: new Date().getTimezoneOffset(),
          fallbacks,
          fallbackEnabled: agentAutomationFor().fallbackEnabled,
          allowCrossProvider: agentAutomationFor().fallbackCrossProvider,
          project,
          loadSkills: true,
          messages: history.map((entry) => ({ role: entry.role, content: entry.text })),
          context: chatContext().detail,
          expectedProposal,
          structured,
          // Tools on normal turns; draft turns keep structured output
          // (Gemini refuses tools + structured in one request).
          tools: !expectedProposal,
          stream: true,
          resume: options.resume === true,
          // Authoritative UI proposal states: resume replaces history
          // with the saved snapshot, so without this the agent never
          // learns a proposal was accepted between turns and reapplies it.
          proposalStates: chatEntriesRef.current
            .flatMap((entry) => entry.proposals ?? [])
            .filter((proposal) => proposal.state !== "pending")
            .slice(-20)
            .map((proposal) => ({
              title: proposal.title, file: proposal.file,
              blockName: proposal.blockName, mode: proposal.mode,
              state: proposal.state, summary: proposal.appliedSummary ?? "",
              codeHash: proposalCodeHash(proposal.newCode),
            })),
          teacherMode: settings.teacherMode,
          requireProposal: options.requireProposal === true,
        }),
      });
      let result: DirectChatResult | null = null;
      const contentType = response.headers.get("Content-Type") ?? "";
      if (response.ok && response.body && contentType.includes("application/x-ndjson")) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        const handleEvent = (event: ChatStreamEvent) => {
          if (event.type === "delta" && event.text) {
            updateLiveParts((parts) => appendTextToParts(parts, event.text!));
          } else if (event.type === "tool" && event.tool) {
            const call = event.tool;
            updateLiveParts((parts) => appendToolToParts(parts, call));
            if (call.status === "completed" || call.status === "failed") {
              if (call.proposal) liveProposalRaws = [...liveProposalRaws, call.proposal];
              // Light the graph and reload edited files as each tool
              // finishes; the final apply sees the same ids and skips.
              void applyToolEvents([{
                id: call.id ?? call.toolCallId ?? `direct-${Date.now()}`,
                tool: call.name ?? call.title,
                summary: call.summary ?? call.detail,
                blocks: call.blocks,
                files: call.files ?? call.locations,
                edited: call.edited,
                checkpoint: call.checkpoint,
                diff: call.diff,
                proposal: call.proposal,
              }], false);
            }
          } else if (event.type === "attempt" && event.attempt?.model) {
            const attempt = event.attempt;
            const line = attempt.skipped
              ? `Skipped ${attempt.model}: ${attempt.reason ?? "not available"}.`
              : `${attempt.model} was ${attempt.reason ?? "unavailable"} — trying the next model…`;
            updateLiveParts((parts) => appendLineToParts(parts, line));
          } else if (event.type === "reset-draft") {
            updateLiveParts((parts) => clearDraftTextParts(parts));
          } else if (event.type === "notice" && event.message) {
            updateLiveParts((parts) => appendLineToParts(parts, event.message!));
          } else if (event.type === "done") {
            result = event.result as DirectChatResult;
          } else if (event.type === "error") {
            // Keep incomplete/retry state: a rate limit after tool
            // work must still offer Continue with plan + history.
            streamError = event as { incomplete?: boolean; retryAt?: string; toolEvents?: ToolCall[] };
            throw new Error(event.error ?? "agent request failed");
          }
        };
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const parsed = parseChatStreamChunk(buffer, decoder.decode(value, { stream: true }));
          buffer = parsed.buffer;
          parsed.events.forEach(handleEvent);
        }
        const tail = parseChatStreamChunk(buffer, decoder.decode());
        tail.events.forEach(handleEvent);
        if (!result) throw new Error("The agent stream ended before the final answer. Try again.");
      } else {
        const body = (await response.json().catch(() => ({}))) as DirectChatResult & { error?: string };
        if (!response.ok) {
          streamError = body;
          throw new Error(body.error ?? `agent request failed (${response.status})`);
        }
        result = body;
      }
      // Proposals arrive as draft cards and/or propose_change tool
      // calls; both normalise to the same card, duplicates dropped.
      const proposals: Proposal[] = [];
      const addProposal = (raw: unknown) => {
        const proposal = normalizeProposal(raw);
        if (!proposal) return;
        const duplicate = proposals.some((entry) =>
          entry.file === proposal.file && entry.mode === proposal.mode
          && entry.newCode === proposal.newCode)
          // A resumed turn returns its saved proposals; one the user
          // already accepted/rejected must not reappear as pending.
          || chatEntriesRef.current.some((entry) => (entry.proposals ?? []).some((settled) =>
            settled.state !== "pending" && settled.file === proposal.file
            && settled.mode === proposal.mode && settled.newCode === proposal.newCode));
        if (!duplicate) proposals.push({ ...proposal, state: "pending" as const });
      };
      (result.proposals ?? []).forEach(addProposal);
      (result.toolEvents ?? []).forEach((call) => addProposal(call.proposal));
      liveProposalRaws.forEach(addProposal);
      // One final answer: tool groups plus result.reply once.
      // Streamed preambles/drafts from earlier rounds are dropped
      // so the same explanation never stacks in one bubble.
      const parts: ChatPart[] | undefined = finalChatParts(liveParts, result.reply);
      if (result.toolEvents?.length) {
        void applyToolEvents(result.toolEvents.map((call, index) => ({
          id: call.id ?? `direct-${Date.now()}-${index}`,
          tool: call.name ?? call.title,
          summary: call.summary ?? call.detail,
          blocks: call.blocks,
          files: call.files ?? call.locations,
          edited: call.edited,
          checkpoint: call.checkpoint,
          diff: call.diff,
          proposal: call.proposal,
        })), false);
      }
      chatEntriesRef.current = [
        ...history,
        {
          role: "assistant",
          text: result.reply,
          parts,
          proposals,
          structured: result.structured,
          structuredFallback: result.structuredFallback,
          toolsFallback: result.toolsFallback,
          skillFiles: result.skillFiles,
          answeredBy: result.answeredBy,
          fallbackNote: result.fallbackNote,
          usage: result.usage,
          quotaWarnings: result.quotaWarnings,
          incomplete: result.incomplete,
          incompleteReason: result.incompleteReason,
          retryAt: result.retryAt,
          retryDraft:
            expectedProposal && proposals.length === 0
              ? { prompt: trimmed, displayText: displayText || undefined, expectedProposal }
              : undefined,
        },
      ];
      setChatEntries(chatEntriesRef.current);
      if (result.fallbackNote) log(result.fallbackNote);
      result.quotaWarnings?.forEach((warning) => log(`Quota warning: ${warning}`));
      void refreshUsageSummary();
      void refreshQuotas();
      if (result.structuredFallback) {
        log(`${choice.provider.name} rejected structured output; retried without it and will skip it this session.`);
      }
      if (result.toolsFallback) {
        log(`${choice.provider.name} model ${choice.model} rejected tools; answered without them and will skip tools this session.`);
      }
      if (result.streamFallback) {
        log(`${choice.provider.name} rejected streaming; answered without it and will skip streaming this session.`);
      }
      if (result.skillFiles && result.skillFiles.length > 0) {
        log(`Loaded project skills: ${result.skillFiles.join(", ")}${result.skillsTruncated ? " (trimmed at the skill cap)" : ""}.`);
      }
      return proposals;
    } catch (error) {
      const stopped = controller.signal.aborted
        || (error instanceof DOMException && error.name === "AbortError");
      const message = stopped
        ? "Stopped."
        : error instanceof Error ? error.message : "agent request failed";
      // Partial text, finished tools, and any proposal already made
      // stay in the chat; only the missing final badge is lost.
      const proposals: Proposal[] = [];
      for (const call of streamError?.toolEvents ?? []) {
        if (call.proposal) liveProposalRaws = [...liveProposalRaws, call.proposal];
      }
      for (const raw of liveProposalRaws) {
        const proposal = normalizeProposal(raw);
        if (proposal && !proposals.some((entry) => entry.file === proposal.file && entry.newCode === proposal.newCode)
          && !chatEntriesRef.current.some((entry) => (entry.proposals ?? []).some((settled) =>
            settled.state !== "pending" && settled.file === proposal.file && settled.newCode === proposal.newCode))) {
          proposals.push({ ...proposal, state: "pending" as const });
        }
      }
      const settledParts = liveParts.map((part) => part.kind === "tools"
        ? { ...part, calls: part.calls.map((call) => call.status === "running" ? { ...call, status: "failed" } : call) }
        : part);
      const parts = placeholderAdded
        ? appendLineToParts(settledParts, message)
        : undefined;
      chatEntriesRef.current = [
        ...history,
        {
          role: "assistant", text: parts ? partsToText(parts) : message, parts, proposals,
          incomplete: streamError?.incomplete === true,
          retryAt: streamError?.retryAt,
        },
      ];
      void refreshUsageSummary();
      void refreshQuotas();
      setChatEntries(chatEntriesRef.current);
      log(message);
      return proposals;
    } finally {
      if (chatAbortRef.current === controller) chatAbortRef.current = null;
      setChatStopping(false);
      setChatBusy(false);
    }
  }

  // askAgentAboutError sends the editor annotation to Chat, through the
  // selected provider or harness, with the faulty lines as context.
  function askAgentAboutError() {
    if (!shownAnnotation || chatBusy) return;
    const lines = displayText.split("\n");
    const from = Math.max(0, annotationDisplayLine - 4);
    const snippet = lines.slice(from, annotationDisplayLine + 3).join("\n").slice(0, 2000);
    setActiveTab("Chat with your agent");
    void sendChat(
      `Explain this bug to me: ${shownAnnotation.blockName} failed in ${shownAnnotation.file}` +
      `${annotationFileLine > 0 ? ` at line ${annotationFileLine}` : ""}: ${shownAnnotation.message}` +
      (snippet ? `\n\nThe code around the error${displayDirty ? " (with my unsaved edits)" : ""}:\n\`\`\`\n${snippet}\n\`\`\`` : ""),
      undefined, false, "standard", { task: "ask-agent" },
    );
  }

  // --- Agent harness (OpenCode in its container, over ACP) ---

  // --- Skills tab ---
  // refreshSkills reloads the agent-markdown list; returns it so the
  // harness prompt can name exactly the enabled files.
  const refreshSkills = useCallback(async (): Promise<AgentSkillFile[]> => {
    if (!project) { setSkillFiles([]); return []; }
    try {
      const body = await apiJson<{ skills: unknown }>(
        `/api/skills?project=${encodeURIComponent(project)}`,
      );
      const files = normalizeSkillFiles(body.skills);
      setSkillFiles(files);
      setSkillsNote("");
      return files;
    } catch (error) {
      setSkillsNote(error instanceof Error ? error.message : "could not list skill files");
      return [];
    }
  }, [project]);
  useEffect(() => { void refreshSkills(); }, [refreshSkills]);
  useEffect(() => {
    if (activeTab === "Skills") void refreshSkills();
  }, [activeTab, refreshSkills]);

  const openSkillDraft = async (file: Pick<AgentSkillFile, "id" | "path">) => {
    if (skillDraft && skillDraft.id === file.id) return;
    if (skillDraft && skillDraft.text !== skillDraft.saved
      && !window.confirm(`${skillDraft.path} has unsaved edits. Discard them?`)) return;
    try {
      const body = await apiJson<{ id?: string; path: string; content: string; bundled?: boolean; copy?: boolean; written?: boolean }>(
        `/api/skills/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(file.path)}&id=${encodeURIComponent(file.id)}`,
      );
      setSkillDraft({
        id: body.id ?? file.id, path: body.path, text: body.content, saved: body.content,
        bundled: body.bundled === true, copy: body.copy === true,
        written: body.written !== false,
      });
      setSkillsNote("");
    } catch (error) {
      setSkillsNote(error instanceof Error ? error.message : "could not open the skill file");
    }
  };

  // closeSkillDraft cancels editing and closes the in-tab editor.
  const closeSkillDraft = () => {
    if (!skillDraft) return;
    if (skillDraft.text !== skillDraft.saved
      && !window.confirm(`Discard unsaved edits to ${skillDraft.path}?`)) return;
    setSkillDraft(null);
  };

  const saveSkillDraft = async () => {
    if (!skillDraft || !project) return;
    try {
      if (skillDraft.bundled) {
        // Writing the bundled skill makes an editable copy beside it;
        // the copy takes over loading so the two never load together.
        await apiJson<{ skills: unknown }>("/api/skills/file", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            project, path: skillDraft.path, content: skillDraft.text, createOnly: true,
          }),
        });
        const body = await apiJson<{ skills: unknown }>("/api/skills/toggle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ project, path: skillDraft.path, id: skillDraft.path, enabled: true }),
        });
        setSkillFiles(normalizeSkillFiles(body.skills));
        setSkillDraft({
          ...skillDraft, id: skillDraft.path, saved: skillDraft.text,
          bundled: false, copy: true, written: true,
        });
        setSkillsNote("");
        log(`Wrote a copy to ${skillDraft.path} in the project. The copy now loads instead of the bundled skill.`);
        await loadProjectFiles(project);
        return;
      }
      const body = await apiJson<{ skills: unknown }>("/api/skills/file", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, path: skillDraft.path, content: skillDraft.text }),
      });
      setSkillFiles(normalizeSkillFiles(body.skills));
      setSkillDraft({ ...skillDraft, saved: skillDraft.text, written: true });
      setSkillsNote("");
      log(`Saved ${skillDraft.path}. The old version is in History (timeline).`);
      await loadProjectFiles(project);
    } catch (error) {
      setSkillsNote(error instanceof Error ? error.message : "could not save the skill file");
    }
  };

  const toggleSkill = async (file: AgentSkillFile) => {
    try {
      const body = await apiJson<{ skills: unknown }>("/api/skills/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, path: file.path, id: file.id, enabled: !file.enabled }),
      });
      setSkillFiles(normalizeSkillFiles(body.skills));
      if (file.group === "teacher") {
        setSettings((previous) => ({ ...previous, teacherMode: !file.enabled }));
      }
      log(`${file.bundled ? `Bundled ${file.path}` : file.path} ${file.enabled ? "will no longer load" : "will load"} with chat.`);
    } catch (error) {
      setSkillsNote(error instanceof Error ? error.message : "could not change skill loading");
    }
  };

  // setTeacherMode flips teacher mode and mirrors it onto the
  // TEACHER.md skill switch: on loads the skill (the copy when one
  // exists), off unloads it. The server also gates loading on
  // teacher mode itself, so the two can never disagree in a prompt.
  const setTeacherMode = async (checked: boolean) => {
    setSettings((previous) => ({ ...previous, teacherMode: checked }));
    if (!project) return;
    const files = skillFiles.length ? skillFiles : await refreshSkills();
    const teacherFiles = files.filter((file) => file.group === "teacher");
    const target = teacherFiles.find((file) => file.copy) ?? teacherFiles[0];
    if (!target || target.enabled === checked) return;
    try {
      const body = await apiJson<{ skills: unknown }>("/api/skills/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, path: target.path, id: target.id, enabled: checked }),
      });
      setSkillFiles(normalizeSkillFiles(body.skills));
    } catch (error) {
      setSkillsNote(error instanceof Error ? error.message : "could not change teacher skill loading");
    }
  };

  // toggleAllSkills is the Load all skills switch: it flips every
  // individual switch on or off (the server keeps bundled/copy to
  // one loaded version). Individual switches stay in charge after.
  const toggleAllSkills = async (enabled: boolean) => {
    try {
      const body = await apiJson<{ skills: unknown }>("/api/skills/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, all: true, enabled }),
      });
      setSkillFiles(normalizeSkillFiles(body.skills));
      log(enabled ? "All skills will load with chat." : "No skills will load with chat.");
    } catch (error) {
      setSkillsNote(error instanceof Error ? error.message : "could not change skill loading");
    }
  };

  const addSkillFile = async () => {
    const checked = newSkillPath(newSkillName);
    if ("error" in checked) { setSkillsNote(checked.error); return; }
    try {
      const body = await apiJson<{ skills: unknown }>("/api/skills/file", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project, path: checked.path, content: skillTemplate(checked.path), createOnly: true,
        }),
      });
      setSkillFiles(normalizeSkillFiles(body.skills));
      setNewSkillName("");
      setSkillAddOpen(false);
      setSkillsNote("");
      log(`Created ${checked.path}.`);
      await loadProjectFiles(project);
      await openSkillDraft({ id: checked.path, path: checked.path });
    } catch (error) {
      setSkillsNote(error instanceof Error ? error.message : "could not create the skill file");
    }
  };

  // askAgentToImproveSkill hands the file to chat with one rule: the
  // agent proposes, the user accepts. propose_skill_change writes
  // nothing until Accept, and accepting checkpoints first.
  const askAgentToImproveSkill = (path: string) => {
    if (chatBusy) return;
    setActiveTab("Chat with your agent");
    void sendChat(
      `Improve the agent skill file ${path} in this project. First read it (read_file), ` +
      `then use propose_skill_change with the complete improved content and a short description ` +
      `of what you changed and why. Do not edit the file directly: I will accept or reject the proposal.`,
      undefined, false, "standard", { task: "improve-skill" },
    );
  };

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

  // --- Agent write/run tools: permissions, approvals, tool events,
  // browser-run check jobs, checkpoint diff. The server enforces the
  // permissions; this side shows them, asks when told to, runs the
  // checks in this browser, and keeps files/graph in step. ---

  const projectRef = useRef("");
  projectRef.current = project;
  // Latest editor state for reload decisions made after an await: the
  // closure that started a poll may predate the user's last keystroke.
  const editorStateRef = useRef({
    currentFile: "", isDirty: false, dirtyFiles: [] as string[],
    editorMode: "whole" as "whole" | "block" | "member",
    selectedBlockName: "", selectedMemberName: "",
    testPath: "", testDirty: false,
  });
  editorStateRef.current = {
    currentFile,
    isDirty,
    dirtyFiles,
    editorMode,
    selectedBlockName: selectedBlock?.name ?? "",
    selectedMemberName: selectedMember?.memberName ?? "",
    testPath: testEditor?.path ?? "",
    testDirty: Boolean(testEditor && testEditor.text !== testEditor.saved),
  };

  async function refreshPermissions(agentId = settings.agentProviderId) {
    try {
      const data = await apiJson<PermissionsData>(`/api/agent/permissions?agentId=${encodeURIComponent(agentId)}`);
      setPermissionsData(data);
      setPermissionsNote("");
    } catch (error) {
      setPermissionsNote(`Tool permissions unavailable: ${error instanceof Error ? error.message : "request failed"}`);
    }
  }

  // savePermission applies one Allow/Ask/Deny change right away and
  // puts the old mode back if the server refuses it.
  async function savePermission(classId: string, mode: PermissionMode) {
    if (!permissionsData) return;
    const previous = permissionsData;
    const nextPermissions = withPermission(previous, classId, mode);
    setPermissionsData({
      permissions: nextPermissions,
      classes: previous.classes.map((entry) => (entry.id === classId ? { ...entry, mode } : entry)),
    });
    setPermissionsNote("");
    try {
      const saved = await apiJson<PermissionsData>("/api/agent/permissions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: settings.agentProviderId, permissions: nextPermissions }),
      });
      setPermissionsData(saved);
    } catch (error) {
      setPermissionsData(previous);
      setPermissionsNote(`Could not save tool permissions: ${error instanceof Error ? error.message : "request failed"}`);
    }
  }

  // pollApprovals fetches actions waiting on the user. The agent turn
  // is paused server-side, so the modal below is hard to miss; a
  // hidden tab just waits until it is visible again.
  async function pollApprovals() {
    if (!project || approvalPollBusyRef.current || document.hidden) return;
    approvalPollBusyRef.current = true;
    try {
      const data = await apiJson<{ approvals: Approval[] }>(
        `/api/agent/approvals?project=${encodeURIComponent(project)}`,
      );
      if (projectRef.current === project) {
        setApprovals((data.approvals ?? []).filter((entry) => !entry.project || entry.project === project));
      }
    } catch {
      // No approvals endpoint yet, or server busy: stay quiet, retry.
    } finally {
      approvalPollBusyRef.current = false;
    }
  }

  async function decideApproval(approval: Approval, decision: "allow_once" | "allow_session" | "deny") {
    setApprovalBusy(approval.id);
    try {
      await apiJson(`/api/agent/approvals/${encodeURIComponent(approval.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      setApprovals((previous) => previous.filter((entry) => entry.id !== approval.id));
      setApprovalError("");
    } catch (error) {
      setApprovalError(error instanceof Error ? error.message : "could not send the decision");
    } finally {
      setApprovalBusy("");
    }
  }

  // openCheckpointDiff loads what one checkpoint would change back.
  async function openCheckpointDiff(checkpoint: Checkpoint) {
    setCheckpointDiff({ checkpoint, loading: true, error: "", files: [], truncated: false });
    try {
      const data = await apiJson<{ files: CheckpointDiffFile[]; truncated?: boolean }>(
        "/api/agent/checkpoints/diff",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ project, id: checkpoint.id }),
        },
      );
      setCheckpointDiff({
        checkpoint, loading: false, error: "",
        files: data.files ?? [], truncated: Boolean(data.truncated),
      });
    } catch (error) {
      setCheckpointDiff({
        checkpoint, loading: false, files: [], truncated: false,
        error: error instanceof Error ? error.message : "could not load the checkpoint diff",
      });
    }
  }

  // reloadAfterAgentEdit refreshes the tree and file contents after a
  // write tool. The open file reloads only when it has no unsaved
  // edits; a dirty editor keeps the user's text and gets a note.
  async function reloadAfterAgentEdit(editedFiles: string[]) {
    const startProject = project;
    await loadEntries(startProject);
    const { runnable, sources, liveSources } = await fetchProjectFiles(startProject);
    const loaded = [...sources, ...liveSources, ...runnable];
    if (projectRef.current !== startProject) return;
    if (editedFiles.includes(".codecelot/project.json")) {
      const meta = await loadMetadata(startProject);
      if (projectRef.current !== startProject) return;
      refreshRuleDraftFromMeta(meta);
    }
    const editor = editorStateRef.current;
    if (editor.testPath && editedFiles.includes(editor.testPath)) {
      if (editor.testDirty) {
        setAgentFileNote(`Agent changed ${editor.testPath} on disk. Your unsaved test edits are still in the editor; saving will overwrite the agent's change.`);
      } else {
        const updated = loaded.find((file) => file.path === editor.testPath);
        if (updated) setTestEditor({ path: updated.path, text: updated.text, saved: updated.text });
      }
    }
    if (!editor.currentFile || !editedFiles.includes(editor.currentFile)) return;
    const draft = draftsRef.current.get(`${startProject}::${editor.currentFile}::whole`);
    if (editor.isDirty || editor.dirtyFiles.includes(editor.currentFile) || draft !== undefined) {
      const note = `Agent changed ${editor.currentFile} on disk. Your unsaved edits are still in the editor; saving will overwrite the agent's change.`;
      setAgentFileNote(note);
      log(note);
      return;
    }
    const response = await fetch(
      `/api/file?project=${encodeURIComponent(startProject)}&path=${encodeURIComponent(editor.currentFile)}`,
    );
    if (!response.ok || projectRef.current !== startProject) return;
    const text = await response.text();
    setFileText(text);
    const block = parseBlocks(text, editor.currentFile)
      .find((entry) => entry.name === editor.selectedBlockName);
    const member = block?.memberBlocks.find((entry) => entry.name === editor.selectedMemberName);
    const shown = editor.editorMode === "member" && member ? member.code
      : editor.editorMode === "block" && block ? block.code
        : text;
    setEditorText(shown);
    setSavedEditorText(shown);
    setAgentFileNote("");
  }

  // applyToolEvents lights the graph and reloads files for tool calls
  // seen once, whichever path reported them (direct chat response or
  // the tool-events poll for harness/MCP calls). Proposals from the
  // poll become chat cards; direct proposals already render as cards.
  async function applyToolEvents(events: ToolEvent[], renderProposals: boolean) {
    const fresh = events.filter((event) => {
      const key = String(event.id);
      if (seenToolEventIdsRef.current.has(key)) return false;
      seenToolEventIdsRef.current.add(key);
      return true;
    });
    if (fresh.length === 0) return;
    lightToolBlocks(fresh.map((event) => ({
      id: event.id,
      title: event.tool || "tool",
      name: event.tool,
      summary: event.summary,
      blocks: event.blocks,
      files: event.files,
      edited: event.edited,
      checkpoint: event.checkpoint,
      status: "completed",
    })));
    if (renderProposals) {
      const proposals = fresh
        .map((event) => normalizeProposal(event.proposal))
        .filter((proposal): proposal is NonNullable<typeof proposal> => Boolean(proposal));
      if (proposals.length > 0) {
        chatEntriesRef.current = [
          ...chatEntriesRef.current,
          {
            role: "assistant",
            text: "Agent proposed a change. Nothing is applied until you accept.",
            proposals: proposals.map((proposal) => ({ ...proposal, state: "pending" as const })),
          },
        ];
        setChatEntries(chatEntriesRef.current);
      }
    }
    if (fresh.some((event) => event.edited || event.checkpoint)) void refreshCheckpoints();
    const editedFiles = [...new Set(
      fresh.filter((event) => event.edited).flatMap((event) => event.files ?? []),
    )];
    if (editedFiles.length > 0) {
      await reloadAfterAgentEdit(editedFiles);
      const summary = fresh.find((event) => event.edited && event.summary)?.summary;
      log(summary ?? `Agent edited ${editedFiles.join(", ")}.`);
    }
  }

  // pollToolEvents keeps the graph and files in step with harness/MCP
  // tool calls, which do not stream through chat. The first fetch only
  // learns the cursor, so old events never replay on project open.
  async function pollToolEvents() {
    if (!project || eventPollBusyRef.current) return;
    eventPollBusyRef.current = true;
    const pollProject = project;
    try {
      const since = eventCursorRef.current ?? 0;
      const data = await apiJson<{ events: ToolEvent[]; latest: number }>(
        `/api/agent/tool-events?project=${encodeURIComponent(pollProject)}&since=${since}`,
      );
      if (projectRef.current !== pollProject) return;
      if (eventCursorRef.current === null) {
        eventCursorRef.current = data.latest ?? 0;
        return;
      }
      eventCursorRef.current = data.latest ?? eventCursorRef.current;
      const fresh = (data.events ?? []).filter(
        (event) => !event.project || event.project === pollProject,
      );
      if (fresh.length > 0) await applyToolEvents(fresh, true);
    } catch {
      // Endpoint not there yet, or server busy: stay quiet, retry.
    } finally {
      eventPollBusyRef.current = false;
    }
  }

  // stringArg reads one optional string tool argument, plainly.
  function stringArg(args: Record<string, unknown>, name: string): string | undefined {
    const value = args[name];
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }

  // freshProjectFiles reloads entries and runnable files from disk, so
  // a check job sees the agent's latest writes, not stale state.
  async function freshProjectFiles() {
    const freshEntries = await loadEntries(project);
    const { runnable: files, sources } = await fetchProjectFiles(project, freshEntries);
    return { entries: freshEntries, files, sources };
  }

  // blockFileIn names the file a block (or Class.member) lives in.
  function blockFileIn(files: ProjectFile[], blockName: string): string | undefined {
    const baseName = blockName.split(".")[0];
    return files.find((file) => !file.path.includes(".test.")
      && parseBlocks(file.text, file.path).some((block) => block.name === baseName))?.path;
  }

  // lightJobBlocks pulses the blocks a check job touched. Member
  // scopes light their class block, which is what the graph draws.
  function lightJobBlocks(tool: string, result: JobResult) {
    lightToolBlocks([{
      title: tool,
      name: tool,
      status: "completed",
      blocks: result.blocks.map((ref) => ({ file: ref.file, name: ref.name.split(".")[0] })),
      files: result.files,
    }]);
  }

  async function runAgentTestJob(args: Record<string, unknown>): Promise<JobResult> {
    const file = stringArg(args, "file");
    const block = stringArg(args, "block");
    const flushed = await flushSpecDrafts();
    if (!flushed) {
      throw new Error("run_tests: a test card has invalid JSON. Fix it in the Unit tests tab first.");
    }
    const { entries: freshEntries, files } = await freshProjectFiles();
    if (file && !freshEntries.some((entry) => entry.path === file)) {
      throw new Error(`run_tests: no file ${file} in this project.`);
    }
    const tests = parseTestList(files).filter((test) => testMatchesJob(test, { file, block }));
    const results = await runTestsAction(tests, block || file || "all", files, { fromAgent: true });
    const result = testJobResult(results, (name) => blockFileIn(files, name));
    if (tests.length === 0) {
      result.summary = `No tests matched${file ? ` file ${file}` : ""}${block ? ` block ${block}` : ""} (0/0 tests passed)`;
    }
    lightJobBlocks("run_tests", result);
    return result;
  }

  // runAgentNativeJob runs the native suite for the agent: the user's
  // chosen suite by default, or an explicit runner/dir/command
  // override. Detection is fresh from disk so the command is correct
  // even when the panel has not been opened.
  async function runAgentNativeJob(args: Record<string, unknown>): Promise<JobResult> {
    const { entries: freshEntries } = await freshProjectFiles();
    const paths = freshEntries.filter((entry) => entry.kind === "file").map((entry) => entry.path);
    const texts: Record<string, string> = {};
    for (const path of paths.filter(isNativeConfigPath).slice(0, 40)) {
      const response = await fetch(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`);
      if (response.ok) texts[path] = await response.text();
    }
    const suites = detectNativeSuites(paths, texts);
    setNativeSuites(suites);
    const runner = stringArg(args, "runner");
    const dir = stringArg(args, "dir") ?? "";
    const command = stringArg(args, "command");
    let choice: NativeChoice = metadataRef.current.nativeTestSuite ?? nativeChoice;
    if (runner === "custom") {
      choice = {
        suiteId: "custom",
        customCommand: command ?? choice.customCommand,
        customDir: dir || choice.customDir,
      };
    } else if (runner) {
      const match = suites.find((suite) => suite.runner === runner && suite.dir === dir)
        ?? suites.find((suite) => suite.runner === runner);
      if (!match) {
        throw new Error(`run_native_tests: no ${runner} suite detected in this project. Detected: ${suites.map((suite) => suite.id).join(", ") || "none"}. Call list_native_tests and use the chosen suite.`);
      }
      choice = { ...choice, suiteId: match.id };
    }
    const result = await runNativeSuite(choice, suites);
    return {
      summary: result.summary,
      data: {
        status: result.status, runner: result.runner, label: result.label,
        dir: result.dir, command: result.command, exitCode: result.exitCode,
        passed: result.passed, failed: result.failed, skipped: result.skipped,
        total: result.total, durationMs: result.durationMs,
        failures: result.failures, outputTail: result.outputTail,
        detectedSuites: suites.map((suite) => ({
          id: suite.id, runner: suite.runner, dir: suite.dir,
          command: suite.command, evidence: suite.evidence,
        })),
      },
      blocks: [],
      files: [],
    };
  }

  async function runAgentRuleJob(args: Record<string, unknown>): Promise<JobResult> {
    const file = stringArg(args, "file");
    const block = stringArg(args, "block");
    const { entries: freshEntries, files, sources } = await freshProjectFiles();
    if (file && !freshEntries.some((entry) => entry.path === file)) {
      throw new Error(`check_rules: no file ${file} in this project.`);
    }
    // Rules live in the metadata sidecar; read it fresh in case the
    // agent just changed a rule.
    let meta = metadata;
    try {
      const response = await fetch(
        `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(".codecelot/project.json")}`,
      );
      if (response.ok) {
        const parsed = JSON.parse(await response.text()) as Partial<ProjectMeta>;
        meta = {
          ...emptyMeta(),
          blocks: parsed.blocks ?? {},
          blockRules: parsed.blockRules ?? {},
          projectRules: parsed.projectRules ?? [],
          performance: normalizePerformance(parsed.performance),
          groups: parsed.groups ?? [],
          nativeTestSuite: parsed.nativeTestSuite ? sanitizeNativeChoice(parsed.nativeTestSuite) : undefined,
        };
        metadataRef.current = meta;
        setMetadata(meta);
        refreshRuleDraftFromMeta(meta);
      }
    } catch {
      // Keep the metadata already in state.
    }
    const results = await checkRulesAction({ file, block, files, sourceFiles: sources, meta, fromAgent: true });
    const result = ruleJobResult(results, (scope) => blockFileIn(sources, scope));
    if (results.length === 0) {
      result.summary = `No rules matched${file ? ` file ${file}` : ""}${block ? ` block ${block}` : ""} (0/0 rules held)`;
    }
    lightJobBlocks("check_rules", result);
    return result;
  }

  // runAgentProofJob exports SMT-LIB obligations for contract-proof
  // rules. Exporting is not proving: check_rules runs Z3 on them.
  async function runAgentProofJob(args: Record<string, unknown>): Promise<JobResult> {
    const file = stringArg(args, "file");
    const block = stringArg(args, "block");
    const obligations: { scope: string; rule: string; obligation?: string; error?: string }[] = [];
    const add = (scope: string, rule: Rule, ruleFile = "", ruleBlock = "") => {
      if (rule.kind !== "contract-proof" || rule.enabled === false) return;
      try {
        if (rule.model?.trim() || !ruleBlock) {
          obligations.push({ scope, rule: rule.text, obligation: proofObligation(rule) });
          return;
        }
        const source = sourceFiles.find((candidate) => candidate.path === ruleFile)
          ?? projectFiles.find((candidate) => candidate.path === ruleFile);
        const fileBlocks = source ? parseBlocks(source.text, ruleFile) : [];
        const target = fileBlocks.find((candidate) => candidate.name === ruleBlock);
        if (!source || !target) throw new Error("no code body found to translate");
        const translation = translateCodeBody(
          { name: target.name, code: target.code, inputs: target.inputs },
          [...fileBlocks.map((candidate) => ({
            name: candidate.name, code: candidate.code, inputs: candidate.inputs,
          })), { name: "", code: source.text }],
          parseDomain(rule.domain),
        );
        obligations.push({
          scope, rule: rule.text,
          obligation: proofObligation({
            ...rule, model: translation.model, resultFields: translation.resultFields,
          }),
        });
      } catch (error) {
        obligations.push({ scope, rule: rule.text, error: error instanceof Error ? error.message : "no obligation" });
      }
    };
    if (!block) for (const rule of metadata.projectRules) add("project", rule);
    for (const [key, rules] of Object.entries(metadata.blockRules)) {
      const [ruleFile, ruleBlock] = key.split("::");
      if (file && ruleFile !== file) continue;
      if (block && ruleBlock !== block) continue;
      for (const rule of rules) add(ruleBlock, rule, ruleFile, ruleBlock);
    }
    return {
      summary: obligations.length
        ? `${obligations.filter((entry) => entry.obligation).length}/${obligations.length} proof obligations exported (not yet checked; check_rules runs Z3)`
        : "No contract-proof rules matched; nothing to export",
      data: { obligations },
      blocks: [], files: file ? [file] : [],
    };
  }

  // runAgentChainJob runs the named blocks through the same preview
  // registry and chain runner as the Debugger Graph chain panel, so
  // mocks, Vue handling, step results, and graph boxes all match.
  async function runAgentChainJob(args: Record<string, unknown>): Promise<JobResult> {
    const rawBlocks = Array.isArray(args.blocks) ? args.blocks : [];
    const refs = rawBlocks.map((entry) => {
      const item = (entry ?? {}) as Record<string, unknown>;
      return {
        file: typeof item.file === "string" ? item.file.trim() : "",
        name: typeof item.name === "string" ? item.name.trim() : "",
      };
    });
    if (refs.length === 0 || refs.some((ref) => !ref.file || !ref.name)) {
      throw new Error("run_chain needs blocks: [{ file, name }, ...] with both parts filled in.");
    }
    if (args.input !== undefined
      && (!args.input || typeof args.input !== "object" || Array.isArray(args.input))) {
      throw new Error("run_chain input must be an object of parameter values.");
    }
    // Debugger depth for agents: breakpoints/watches/evaluate are
    // recorded and returned; an agent run cannot hold a pause open, so
    // breakpoint hits auto-continue and the result says so plainly.
    const agentDebug = sanitizeDebuggerState({
      breakpoints: args.breakpoints,
      watches: args.watches,
      pauseOnError: args.pauseOnError === true,
    });
    const evaluateExpressions = (Array.isArray(args.evaluate) ? args.evaluate : [])
      .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      .slice(0, 20);
    const { files } = await freshProjectFiles();
    // Fetch each named file fresh: a Vue/TS file is not in the runnable
    // set, and the agent may have just edited it.
    const fileTexts = new Map<string, string>();
    for (const file of [...new Set(refs.map((ref) => ref.file))]) {
      const response = await fetch(
        `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(file)}`,
      );
      if (!response.ok) throw new Error(`run_chain: file ${file} was not found in this project.`);
      fileTexts.set(file, await response.text());
    }
    interface ChainTarget { file: string; name: string; block: CodeBlock; memberName: string }
    const targets: ChainTarget[] = [];
    const unknown: string[] = [];
    for (const ref of refs) {
      const parsed = parseBlocks(fileTexts.get(ref.file) ?? "", ref.file);
      const exact = parsed.find((block) => block.name === ref.name);
      if (exact) {
        targets.push({ ...ref, block: exact, memberName: "" });
        continue;
      }
      const [className, memberName] = ref.name.split(".", 2);
      const owner = memberName ? parsed.find((block) => block.name === className) : undefined;
      if (owner && owner.memberBlocks.some((member) => member.name === memberName)) {
        targets.push({ ...ref, block: owner, memberName });
      } else {
        unknown.push(`${ref.name} in ${ref.file}`);
      }
    }
    if (unknown.length > 0) {
      throw new Error(`run_chain: unknown block${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}.`);
    }
    // One preview registry per named file, merged: the open-file
    // overlay logic (mocks, Vue component, sibling state) per file,
    // runnable JS from the whole project underneath.
    let registry: Record<string, unknown> = {};
    const collector = new PerformanceCollector();
    let firstReal: ReturnType<typeof realChoiceFor> = null;
    for (const file of [...new Set(refs.map((ref) => ref.file))]) {
      const focus = targets.filter((target) => target.file === file).map((target) => target.block);
      const built = previewRegistryFor(
        focus, focus[0] ?? null, file,
        parseBlocks(fileTexts.get(file) ?? "", file), fileTexts.get(file) ?? "", files, collector,
      );
      registry = { ...registry, ...built.registry };
      if (file === refs[0].file) firstReal = built.real;
    }
    let sample: Record<string, unknown> = {};
    if (args.input) {
      sample = args.input as Record<string, unknown>;
    } else {
      try {
        const parsedSample = JSON.parse(runInputText) as unknown;
        if (parsedSample && typeof parsedSample === "object" && !Array.isArray(parsedSample)) {
          sample = parsedSample as Record<string, unknown>;
        }
      } catch {
        sample = {};
      }
    }
    const first = targets[0];
    const member = first.memberName
      ? first.block.memberBlocks.find((entry) => entry.name === first.memberName)
      : undefined;
    const pickValues = (parameters: string[]) => Object.fromEntries(
      parameters.filter((name) => name in sample).map((name) => [name, sample[name]]),
    );
    let firstValues = member ? pickValues(first.block.inputs) : firstChainValues(first.block.inputs, sample);
    if (firstReal) {
      firstValues = Object.fromEntries(Object.entries(firstValues).map(([name, value]) => [
        name, firstReal.values[name] !== undefined ? firstReal.values[name] : value,
      ]));
      log(`Chain input source: ${firstReal.label}`);
    }
    setChainResults([]);
    setDebugSnapshots([]);
    setSelectedSnapshotId("");
    setAgentChainSteps([]);
    if (targets.every((target) => target.file === currentFile)) {
      if (!editorStateRef.current.isDirty) await reloadAfterAgentEdit([currentFile]);
      setChainIds(targets.map((target) => target.block.id));
    }
    setBusy("Debugger");
    const shapedSteps: ChainJobStep[] = [];
    try {
      const steps = await runChain(
        registry,
        targets.map((target) => target.block),
        firstValues,
        sample,
        first.file,
        async (step, index) => {
          const target = targets[index];
          const shaped: ChainJobStep = {
            file: target.file, name: target.name, ok: step.result.ok,
            input: step.inputValues,
            output: step.result.output, error: step.result.error,
            durationMs: step.result.durationMs,
            snapshot: step.snapshot,
            callPath: step.callPath,
            breakpointHits: step.breakpointHits.map((hit) => ({
              file: hit.breakpoint.file, block: hit.breakpoint.blockName,
              line: hit.breakpoint.line, message: hit.message,
            })),
            logpoints: step.logpoints.map((hit) => ({
              file: hit.breakpoint.file, block: hit.breakpoint.blockName,
              line: hit.breakpoint.line, message: hit.message,
            })),
            watches: step.watches,
          };
          shapedSteps.push(shaped);
          setAgentChainSteps([...shapedSteps]);
          setChainResults((previous) => [...previous, step]);
          setBlockResults((previous) => ({ ...previous, [step.block.id]: step.result }));
          setStepState({ index, total: targets.length, currentId: step.block.id });
          setPreviewOutput(step.result.ok ? displayValue(step.result.output, 2000) : "");
          log(step.result.ok
            ? `Chain ${index + 1}/${targets.length} ${step.result.label} -> ${displayValue(step.result.output, 2000)}`
            : `Chain ${index + 1}/${targets.length} ${step.result.label} failed: ${step.result.error}`);
          if (!step.result.ok) {
            const located = locateInStack(step.result.stack, files);
            setFailedBlockId(step.block.id);
            setErrorAnnotation({
              file: located?.file ?? target.file,
              blockName: step.result.label,
              message: step.result.error,
              line: located?.line,
            });
            setPreviewError({ block: step.result.label, message: step.result.error, stack: step.result.stack });
          }
        },
        {
          firstMethodName: first.memberName,
          firstMethodValues: member ? firstChainValues(member.inputs, sample) : {},
          blockFiles: targets.map((target) => target.file),
          debug: {
            breakpoints: agentDebug.breakpoints,
            watches: agentDebug.watches,
            pauseOnError: agentDebug.pauseOnError,
            onLogpoint: (hit) => log(hit.message),
            onSnapshot: (snapshot) => {
              setDebugSnapshots((previous) => appendSnapshot(previous, snapshot));
              setSelectedSnapshotId(snapshot.id);
            },
            // No onPause: agent breakpoint hits are recorded above and
            // execution continues; the job result states that plainly.
          },
        },
      );
      await recordPerformance("agent chain", collector, steps.map((step, index) => ({
        key: metaKey(targets[index].file, step.block.name),
        durationMs: step.result.durationMs, ok: step.result.ok,
      })));
      if (!steps.some((step) => !step.result.ok)) {
        setErrorAnnotation((previous) =>
          previous && (previous.source === "live" || previous.source === "type") ? previous : null);
        setPreviewError(null);
      }
    } finally {
      setStepState(null);
      setBusy("");
    }
    const lastSnapshot = [...shapedSteps].reverse()
      .map((step) => step.snapshot as DebugSnapshot | undefined)
      .find((entry) => entry !== undefined);
    const evaluations = evaluateExpressions.map((expression) => {
      if (!lastSnapshot) {
        return { expression, ok: false, value: undefined, error: "no snapshot was recorded" };
      }
      const agentSnapshots = shapedSteps
        .map((step) => step.snapshot as DebugSnapshot | undefined)
        .filter((entry): entry is DebugSnapshot => entry !== undefined);
      const checked = evaluateDebugExpression(expression, debugContext({
        values: {
          ...(lastSnapshot.input && typeof lastSnapshot.input === "object"
            ? lastSnapshot.input as Record<string, unknown> : {}),
          ...trackedDataValuesAt(
            agentSnapshots, agentDebug.watches, agentSnapshots.length - 1,
          ),
        },
        output: lastSnapshot.output, instance: lastSnapshot.instance,
        previous: lastSnapshot.previous,
        blockName: lastSnapshot.blockName, file: lastSnapshot.file,
      }));
      return { expression, ok: checked.ok, value: checked.value, error: checked.error };
    });
    const result = chainJobResult(shapedSteps, targets.length, {
      snapshots: shapedSteps.map((step) => step.snapshot).filter(Boolean),
      evaluations: evaluateExpressions.length ? evaluations : undefined,
      breakpointHits: shapedSteps.flatMap((step) =>
        Array.isArray(step.breakpointHits) ? step.breakpointHits : []),
      logpoints: shapedSteps.flatMap((step) =>
        Array.isArray(step.logpoints) ? step.logpoints : []),
      note: agentDebug.breakpoints.length
        ? "Agent run: breakpoint hits were recorded and execution continued; only the editor UI holds a pause. Pauses are between blocks, line breakpoints pause before their containing block."
        : "Snapshots are plain-data copies per block; evaluate/watch expressions are safe and read-only, with no locals from inside a running block.",
    });
    lightJobBlocks("run_chain", result);
    log(result.summary);
    return result;
  }

  // runToolJob runs one browser check job and posts its result back.
  // The id is marked handled first, so a poll overlap never runs it
  // twice; a failure posts the plain error instead of timing out.
  async function runToolJob(job: ToolJob) {
    handledJobIdsRef.current.add(job.id);
    const args = job.arguments ?? {};
    try {
      const result = job.tool === "run_tests" ? await runAgentTestJob(args)
        : job.tool === "run_native_tests" ? await runAgentNativeJob(args)
        : job.tool === "check_rules" ? await runAgentRuleJob(args)
          : job.tool === "proof_obligation" ? await runAgentProofJob(args)
          : job.tool === "run_chain" ? await runAgentChainJob(args)
            : null;
      if (!result) throw new Error(`Unknown browser tool: ${job.tool}`);
      await apiJson(`/api/agent/tool-jobs/${encodeURIComponent(job.id)}/result`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ result }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : `${job.tool} failed in the browser`;
      log(message);
      try {
        await apiJson(`/api/agent/tool-jobs/${encodeURIComponent(job.id)}/result`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ error: message }),
        });
      } catch {
        log(`Could not report ${job.tool} result to the server.`);
      }
    }
  }

  // pollToolJobs runs queued browser check jobs one at a time. Jobs
  // for another project are left alone; the server times them out.
  async function pollToolJobs() {
    if (!project || jobRunningRef.current) return;
    jobRunningRef.current = true;
    try {
      const data = await apiJson<{ jobs: ToolJob[] }>(
        `/api/agent/tool-jobs?project=${encodeURIComponent(project)}`,
      );
      for (const job of data.jobs ?? []) {
        if (job.project && job.project !== project) continue;
        if (handledJobIdsRef.current.has(job.id)) continue;
        await runToolJob(job);
      }
    } catch {
      // Endpoint not there yet, or server busy: stay quiet, retry.
    } finally {
      jobRunningRef.current = false;
    }
  }

  // Polling runs through a ref so intervals always call the latest
  // render's handlers, with current file/dirty/project state.
  agentPollRef.current = { approvals: pollApprovals, jobs: pollToolJobs, events: pollToolEvents };
  useEffect(() => {
    seenToolEventIdsRef.current.clear();
    eventCursorRef.current = null;
    setApprovals([]);
    setApprovalError("");
    setAgentFileNote("");
    setAgentChainSteps([]);
  }, [project]);
  useEffect(() => {
    if (!project || singleView) return;
    void agentPollRef.current.approvals();
    void agentPollRef.current.jobs();
    void agentPollRef.current.events();
    const approvalTimer = window.setInterval(() => void agentPollRef.current.approvals(), 1500);
    const jobTimer = window.setInterval(() => void agentPollRef.current.jobs(), 1000);
    const eventTimer = window.setInterval(() => void agentPollRef.current.events(), 2000);
    return () => {
      window.clearInterval(approvalTimer);
      window.clearInterval(jobTimer);
      window.clearInterval(eventTimer);
    };
  }, [project, singleView]);

  // sendHarnessChat streams ACP events into one assistant entry, then
  // refreshes files and rechecks tests/rules: the harness edits directly,
  // inside its container, after a checkpoint.
  async function sendHarnessChat(
    text: string,
    tier: TaskTier = "standard",
    task = "chat",
    automatic = false,
    displayText = "",
  ): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed || chatBusy || !project) return;
    const history: ChatEntry[] = [
      ...chatEntriesRef.current,
      { role: "user", text: trimmed, ...(displayText ? { displayText } : {}) },
    ];
    chatEntriesRef.current = [...history, { role: "assistant", text: "", parts: [] }];
    setChatEntries(chatEntriesRef.current);
    setChatBusy(true);
    setChatStopping(false);
    const controller = new AbortController();
    chatAbortRef.current = controller;
    // Tool events fold into one collapsible group in parts; text stays the
    // flattened summary so history and storage never carry the flood.
    const updateParts = (change: (parts: ChatPart[]) => ChatPart[]) => {
      const entries = [...chatEntriesRef.current];
      const last = entries[entries.length - 1];
      const parts = change(last.parts ?? []);
      entries[entries.length - 1] = { ...last, parts, text: partsToText(parts) };
      chatEntriesRef.current = entries;
      setChatEntries(entries);
    };
    const appendLine = (line: string) => updateParts((parts) => appendLineToParts(parts, line));
    const startedAt = Date.now();
    const skillList = await refreshSkills();
    // TEACHER.md only rides while teacher mode is on, matching the
    // direct route's gating; bundled text below is gated
    // server-side by the hint.
    const teacherTurn = settings.teacherMode;
    const enabledSkills = enabledSkillPaths(skillList)
      .filter((path) => teacherTurn || path !== "TEACHER.md");
    // Bundled skills have no project file to read, so their text
    // rides in the prompt; written skills are read from disk.
    let bundledSkillText = "";
    const embedList = bundledSkillsToEmbed(skillList)
      .filter((bundled) => bundled.group !== "teacher" || settings.teacherMode);
    if (settings.teacherMode && !embedList.some((bundled) => bundled.group === "teacher")
      && !skillList.some((file) => file.group === "teacher" && file.copy && file.enabled)) {
      const teacher = skillList.find((file) => file.group === "teacher" && file.bundled);
      if (teacher) embedList.push(teacher);
    }
    for (const bundled of embedList) {
      try {
        const body = await apiJson<{ content: string }>(
          `/api/skills/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(bundled.path)}&id=${encodeURIComponent(bundled.id)}&hint=${encodeURIComponent((settings.teacherMode ? "teacher mode teach learn " : "") + trimmed.slice(0, 500))}`,
        );
        if (body.content.trim()) {
          bundledSkillText += `Bundled skill ${bundled.path} (enabled in the Skills tab; follow this text directly):\n\n${body.content}\n\n`;
        }
      } catch {
        log(`Could not fetch bundled ${bundled.path} for this harness turn; it was not included.`);
      }
    }
    const teacherJustDoIt = /\b(just do it|do it for me|just show me|show me the (code|answer|solution))\b/i.test(trimmed);
    const teacherPrompt = !settings.teacherMode ? "" : teacherJustDoIt
      ? "Teacher mode is on, and the user said just do it: do the work yourself, verify it as always, then explain briefly what you did and why. Answer style: state what is true directly. Save contrast phrasing ('X, not Y', 'everything is in A, not B') for correcting an assumption the user actually made or choosing between options they raised; when they made no assumption, leave the unmentioned alternative out. Put a line break after each sentence in prose. Inline code for short names and values; a fenced block for a multi-line snippet or a full rule.\n\n"
      : "Teacher mode is on: teach first, do not do the task. Inspect if needed, then reply once with one small step only, in plain language — no recap of earlier answers, no second explanation of the same step — (name the step and why, the exact file/block to touch, what working looks like) and end with exactly one next action labelled \"Your turn:\". Do not edit, write, or propose the change this turn; the user tries first, hints come before answers. Reliability is unchanged: anything written still gets verified. Answer style: state what is true directly. Save contrast phrasing ('X, not Y', 'everything is in A, not B') for correcting an assumption the user actually made or choosing between options they raised; when they made no assumption, leave the unmentioned alternative out. Put a line break after each sentence in prose. Inline code for short names and values; a fenced block for a multi-line snippet or a full rule.\n\n";
    const skillPrompt = `${teacherPrompt}${bundledSkillText}${enabledSkills.length ? `Before starting, read these agent skill files and follow them: ${enabledSkills.join(", ")}.\n\n` : ""}`;
    // Recent turns ride along (capped): a fresh ACP session with no
    // history re-claims or redoes earlier work.
    const recentHistory = history.slice(0, -1).slice(-6)
      .map((entry) => `${entry.role}: ${entry.text.slice(0, 1500)}`).join("\n");
    const promptText = `${skillPrompt}Codecelot tools are available over MCP (work in order, once each: set_plan, read, decide, act, verify with tests/rules, then one final answer; never redo a finished step unless a check failed or a file changed since; retry only what a failed check names; set_plan one item per part of the request; update_plan done with evidence; a passing check after the last edit before claiming done; read tools: (read tools: list_files, read_file, search_code, list_blocks, read_block, block_wires, relationships, list_tests, list_rules, rule_templates, network_errors, runtime_errors, live_events, performance_report, network_performance, list_skills; plus write/run tools such as propose_change, propose_skill_change, run_tests, check_rules, proof_obligation, rule_templates, run_chain; names may carry a codecelot prefix). Use them to inspect blocks, tests, rules, debugger errors, and performance instead of asking for pasted context, and to make and check changes. Tool permissions in Settings decide what runs, asks first, or is refused; edits take a checkpoint first. Answer style: state what is true directly. Save contrast phrasing ('X, not Y', 'everything is in A, not B') for correcting an assumption the user actually made or choosing between options they raised; when they made no assumption, leave the unmentioned alternative out. Put a line break after each sentence in prose. Inline code for short names and values; a fenced block for a multi-line snippet or a full rule.${recentHistory ? `\n\nRecent conversation:\n${recentHistory}` : ""}\n\n${trimmed}\n\nContext:\n${chatContext().detail}`;
    let harnessOk = false;
    let quotaBlockedHarness = false;
    try {
      const quotaOverride = await quotaPreflight(
        [{ providerId: "harness", provider: "OpenCode harness", model: harnessModelForTier(tier) || "harness model", tier }],
        task, automatic, estimateTokenCount(promptText),
      );
      if (quotaOverride === null) {
        quotaBlockedHarness = true;
        throw new Error(automatic
          ? "Automatic task paused: quota reached. Raise it in Settings ▸ Agent to continue."
          : "Not sent: quota limit reached and you chose not to send anyway.");
      }
      if (controller.signal.aborted) throw new DOMException("Stopped.", "AbortError");
      const response = await fetch("/api/agent/prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          project,
          model: harnessModelForTier(tier),
          prompt: promptText,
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
            type: string; text?: string; title?: string; status?: string; model?: string;
            id?: string; name?: string; locations?: string[]; allowed?: boolean; message?: string;
            checkpoint?: Checkpoint; stopReason?: string;
          };
          if (event.type === "message" && event.text) {
            updateParts((parts) => appendTextToParts(parts, event.text!));
          } else if (event.type === "model") {
            appendLine(`Model: ${event.model}`);
          } else if (event.type === "checkpoint") {
            appendLine(`Checkpoint saved (${event.checkpoint?.kind ?? "copy"}). Restore it below if needed.`);
          } else if (event.type === "tool" || event.type === "file-changed") {
            const call: ToolCall = {
              id: event.id,
              title: event.title ?? "tool",
              status: event.status,
              locations: event.locations,
              edited: event.type === "file-changed",
              name: event.name,
              files: event.locations,
            };
            updateParts((parts) => appendToolToParts(parts, call));
            if (event.name) lightToolBlocks([call]);
          } else if (event.type === "permission") {
            appendLine(`Permission ${event.allowed ? "allowed" : "denied"}: ${event.title}`);
          } else if (event.type === "error") {
            appendLine(`Agent error: ${event.message}`);
          } else if (event.type === "turn-done") {
            appendLine(`Turn done (${event.stopReason ?? "end_turn"}).${agentAutomationFor().recheckAfterApply ? " Rechecking tests and rules…" : ""}`);
          }
        }
      }
      if (controller.signal.aborted) throw new DOMException("Stopped.", "AbortError");
      harnessOk = true;
      await loadEntries(project);
      const { runnable: loaded, sources } = await fetchProjectFiles(project);
      if (currentFile && !isDirty) await openFile(project, currentFile, "activate").catch(() => {});
      const outcome = await recheckAfterApply(loaded, sources);
      appendLine(outcome.summary);
      await refreshCheckpoints();
    } catch (error) {
      const stopped = controller.signal.aborted
        || (error instanceof DOMException && error.name === "AbortError");
      appendLine(stopped ? "Stopped." : error instanceof Error ? error.message : "agent harness failed");
      if (stopped) {
        // Edits made before the stop are already on disk; refresh so
        // the tree and graph match, without rechecking tests/rules.
        await loadEntries(project).catch(() => {});
        await loadProjectFiles(project).catch(() => {});
        await refreshCheckpoints().catch(() => {});
      }
    } finally {
      // Harness turns report no token counts, so this entry is estimated
      // from text length and labelled that way in the ledger.
      const answerText = chatEntriesRef.current[chatEntriesRef.current.length - 1]?.text ?? "";
      if (!quotaBlockedHarness) void apiJson("/api/agent/usage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerId: "harness", provider: "OpenCode harness",
          model: harnessModelForTier(tier) || "harness model",
          tier, task, automatic,
          inputTokens: estimateTokenCount(promptText),
          outputTokens: estimateTokenCount(answerText),
          ok: harnessOk, milliseconds: Date.now() - startedAt,
        }),
      }).then(() => { void refreshUsageSummary(); void refreshQuotas(); }).catch(() => {});
      if (chatAbortRef.current === controller) chatAbortRef.current = null;
      setChatStopping(false);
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
      if (currentFile) await openFile(project, currentFile, "activate").catch(() => {});
      log(`Checkpoint restored: ${checkpoint.at}`);
      await refreshCheckpoints();
    } catch (error) {
      log(error instanceof Error ? error.message : "could not restore checkpoint");
    }
  }

  function draftRequest(kind: "node" | "test" | "rule") {
    // Strip a redundant "Draft a new ..." lead: the generated prompt
    // below adds the correct target (for tests, the matching test
    // file), so a lead naming the source file must not survive.
    const text = cleanDraftRequest(kind, draftInputs[kind] ?? "");
    if (!text) return;
    setDraftInputs({ ...draftInputs, [kind]: "" });
    setActiveTab("Chat with your agent");
    // A drafted test lands in the matching test file beside the source
    // (PostCard.vue -> PostCard.test.ts), never inside the component.
    // In-source Vitest is the exception, only when the project already
    // uses it. Assertions follow the file: suite expect(...) in a
    // native .test.ts, Codecelot assert helpers only in .test.js.
    const suite = chosenNativeSuite();
    const nativeRunner = suite && !("error" in suite) ? suite.runner : null;
    const testTarget = inSourceTestsUsed && currentFile && !/\.test\./.test(currentFile)
      ? currentFile
      : matchingTestPath || "main.test.js";
    const existingTest = [...sourceFiles, ...liveSourceFiles, ...projectFiles]
      .find((file) => file.path === testTarget);
    const nativeAssertions = testTarget === currentFile && inSourceTestsUsed
      ? `This project already uses in-source Vitest tests, so append inside if (import.meta.vitest) { const { describe, expect, it } = import.meta.vitest; ... } and use expect(...). assertTrue/assertEqual/assertThrows are not defined there.`
      : /\.test\.(ts|tsx|mts|cts)$/.test(testTarget) || nativeRunner === "vitest" || nativeRunner === "jest"
        ? `Use the native suite's assertions: import { describe, expect, it } from "vitest" (Jest: its globals) plus an import of the component/module under test, and write expect(value).toBe(true) / expect(actual).toEqual(expected). assertTrue/assertEqual/assertThrows are not defined in ${testTarget}; they exist only in Codecelot's own .test.js harness. Never use import.meta.vitest or put the test inside ${currentFile || "the source file"}.`
        : `Use exactly test("name", () => { ... }) with assertEqual(actual, expected), assertTrue(value), assertThrows(fn). No expect().toBe, no jest/vitest APIs in Codecelot's .test.js harness.`;
    const testGuidance = `${nativeAssertions}${existingTest ? ` ${testTarget} already exists; reuse its imports and helpers, do not redeclare them. Existing text:\n${existingTest.text.slice(0, 4000)}` : ""} Use the real method names from the selected block code${selectedBlock ? `:\n${selectedBlock.code}` : ""}.`;
    const ask =
      kind === "node"
        ? `Draft a new component for ${currentFile || "the open file"}: ${text}. Component is universal: choose the form the request and project call for—a function, data, class, UI component, API client or handler, whole-file module, or abstract representation of a larger system. Propose the coherent new component as code appended to that file (mode "append").${selectedBlock ? ` The selected block ${selectedBlock.name} is context/example only: do not replace, remove, or rename it.` : ""} newCode is only the new component and its supporting declarations.`
        : kind === "test"
          ? `Draft a new unit test${selectedBlock ? ` for ${selectedBlock.name}` : ""} in ${testTarget}: ${text}. Append it (mode "append"); do not replace ${selectedBlock ? selectedBlock.name : "any existing block"}. ${testGuidance}`
          : `Draft a new ${selectedBlock ? `rule for ${selectedBlock.name}` : "project-wide rule"}: ${text}. Use file ".codecelot/rules", mode "append", newCode as the plain-language rule text, and a structured "rule" object: {"text":"what must hold","kind":"static-forbids|static-contains|runtime-no-throw|generated-no-throw|contract-generated|contract-bounded|contract-proof","pattern":"for static kinds","pre":"caller obligation","post":"result promise, for example result >= 1","invariant":"before and after","domain":{"page":{"min":0,"max":200}},"model":"result == min(100, max(0, score)) for contract-proof","cases":100,"seed":1}. Fill every field the request implies: a page/result bound is contract-generated with post and domain; a clamp proof is contract-proof with post, domain, and model; no console.log is static-forbids with pattern "console.log". Never send only plain language when a checkable kind fits. Reply, title, and description: one short sentence each; never repeat these instructions.`;
    const expectedProposal: ExpectedProposal =
      kind === "node"
        ? { kind, file: currentFile || "main.js", mode: "append", contextBlockName: selectedBlock?.name }
        : kind === "test"
          ? { kind, file: testTarget, mode: "append", contextBlockName: selectedBlock?.name, inSourceTests: testTarget === currentFile && inSourceTestsUsed }
          : { kind, file: ".codecelot/rules", mode: "append", blockName: selectedBlock?.name, contextBlockName: selectedBlock?.name };
    // The chat bubble shows only the user's request; the template
    // above is instructions for the agent, kept in collapsed details.
    const displayText =
      kind === "node"
        ? `Draft a new component for ${currentFile || "the open file"}: ${text}`
        : kind === "test"
          ? `Draft a new unit test${selectedBlock ? ` for ${selectedBlock.name}` : ""} in ${testTarget}: ${text}`
          : `Draft a ${selectedBlock ? `rule for ${selectedBlock.name}` : "project-wide rule"}: ${text}`;
    void sendChat(ask, expectedProposal, false, undefined, { displayText });
  }

  // recheckAfterApply reruns all tests and rules on fresh file contents.
  // The Automation toggle can turn it off for accepted proposals and
  // harness turns; auto-fix forces it, since its loop needs the verdict.
  async function recheckAfterApply(loaded: ProjectFile[], sources: ProjectFile[] = loaded, force = false): Promise<{ ok: boolean; summary: string }> {
    if (!force && !agentAutomationFor().recheckAfterApply) {
      return { ok: true, summary: "Recheck is off (Settings ▸ Automation); tests and rules were not rerun." };
    }
    const tests = collectTests(loaded, consoleSink);
    const testOutcome = await runTests(loaded, tests, consoleSink);
    setTestResults(testOutcome);
    const blocksByFile = sources
      .map((file) => {
        const parsed = parseBlocks(file.text, file.path);
        const memberBlocks = parsed.flatMap((block) =>
          block.memberBlocks.map((member) => ({
            ...block,
            id: `${block.name}.${member.name}@${member.startLine}`,
            name: `${block.name}.${member.name}`,
            kind: "function" as const,
            startLine: member.startLine,
            endLine: member.endLine,
            startOffset: member.startOffset,
            endOffset: member.endOffset,
            code: member.code,
            inputs: member.inputs,
            outputs: ["result"],
            members: [],
            memberBlocks: [],
            calls: [],
          })),
        );
        return { file: file.path, blocks: [...parsed, ...memberBlocks] };
      });
    const input = (() => { try { return JSON.parse(runInputText) as unknown; } catch { return {}; } })();
    const ruleOutcome = await checkRules(
      loaded, blocksByFile, metadata.blockRules, metadata.projectRules, input, consoleSink,
      async (obligation) => {
        try {
          return await apiJson<{ status: "sat" | "unsat" | "unknown" | "unavailable"; model?: string; detail?: string }>(
            "/api/proof/check",
            { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ obligation }) },
          );
        } catch (error) {
          return { status: "unavailable" as const, detail: error instanceof Error ? error.message : "solver unreachable" };
        }
      },
      {
        sourceFiles: sources,
        pureExecutor: createPureBlockExecutor({
          project,
          sourceFiles: sources,
          post: (path, body) => apiJson<PureBlockBatchResult>(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
        }),
      },
    );
    setRuleResults(ruleOutcome);
    const testsPassed = testOutcome.filter((result) => result.ok).length;
    const rulesHeld = ruleOutcome.filter((result) => result.ok === true).length;
    const rulesDisabled = ruleOutcome.filter((result) => result.label === "disabled").length;
    const rulesUnchecked = ruleOutcome.filter((result) => result.ok === null && result.label !== "disabled").length;
    // Not-probed is an honest skip, never a failure to fix.
    const failures = [
      ...testOutcome.filter((result) => !result.ok && !/is not probed in the browser/.test(result.error ?? "")).map((result) => `test ${result.test.description}: ${result.error}`),
      ...ruleOutcome.filter((result) => result.ok === false).map((result) => `rule ${result.rule.text}: ${result.detail}`),
    ];
    const summary = `Unit tests ${testsPassed}/${testOutcome.length} passed. Rules ${rulesHeld}/${ruleOutcome.length} held${rulesUnchecked ? `, ${rulesUnchecked} not checked` : ""}${rulesDisabled ? `, ${rulesDisabled} skipped (disabled)` : ""}.${failures.length ? ` Failing: ${failures.join("; ")}` : ""}`;
    log(summary);
    return { ok: failures.length === 0, summary };
  }

  // clearProposalError drops the stale error views for a proposal
  // whose fix is verified on disk: annotation, red block, preview.
  function clearProposalError(proposal: Proposal) {
    const annotationHere = errorAnnotation?.file === proposal.file;
    setErrorAnnotation((current) => current?.file === proposal.file ? null : current);
    setFailedBlockId((current) =>
      annotationHere || (proposal.blockName && current.startsWith(`${proposal.blockName}@`)) ? "" : current);
    setPreviewError((current) =>
      annotationHere || (proposal.blockName && current?.block === proposal.blockName) ? null : current);
  }

  // applyProposal writes one accepted proposal, then rechecks tests/rules.
  async function applyProposal(proposal: Proposal): Promise<{ ok: boolean; summary: string }> {
    if (!project) return { ok: false, summary: "No project open." };
    if (proposal.file === ".codecelot/rules") {
      const rule = ruleFromProposal(proposal);
      if (!rule) throw new Error("The agent proposal did not carry a usable structured rule; nothing was added.");
      const targetBlock = proposal.blockName
        ? blocks.flatMap((block) => [block, ...block.memberBlocks])
          .find((block) => block.name === proposal.blockName)
        : undefined;
      const ruleIssues = validateRuleDefinition(rule, {
        scope: proposal.blockName ? "block" : "project",
        blockName: proposal.blockName,
        blockInputs: targetBlock?.inputs,
      });
      if (ruleValidationErrors(ruleIssues).length) {
        throw new Error(`Rule definition needs fixing before it can be added: ${formatRuleValidationIssues(ruleValidationErrors(ruleIssues))}`);
      }
      const currentMeta = metadataRef.current;
      const key = proposal.blockName ? metaKey(currentFile, proposal.blockName) : "project";
      // Rules append to fresh disk metadata, not a stale in-memory copy:
      // otherwise Accept could show a rule that reload then loses, or
      // overwrite rules saved since this chat closure was created.
      let diskRules: { blockRules: Record<string, Rule[]>; projectRules: Rule[] } =
        { blockRules: {}, projectRules: [] };
      const diskResponse = await fetch(
        `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(".codecelot/project.json")}`,
      );
      if (diskResponse.ok) {
        try {
          const parsed = JSON.parse(await diskResponse.text()) as Partial<ProjectMeta>;
          diskRules = {
            blockRules: parsed.blockRules ?? {},
            projectRules: parsed.projectRules ?? [],
          };
        } catch {
          throw new Error(".codecelot/project.json is not valid JSON; the rule was not added. Fix that file first.");
        }
      } else if (diskResponse.status !== 404) {
        throw new Error(`could not read .codecelot/project.json before adding the rule (${diskResponse.status}); nothing was added.`);
      }
      const existing = proposal.blockName
        ? (diskRules.blockRules[key] ?? [])
        : diskRules.projectRules;
      const duplicateIndex = existing.findIndex(
        (entry) => JSON.stringify(entry) === JSON.stringify(rule),
      );
      const ruleIndex = duplicateIndex >= 0 ? duplicateIndex : existing.length;
      const rules = duplicateIndex >= 0 ? existing : [...existing, rule];
      const nextMeta: ProjectMeta = proposal.blockName
        ? { ...currentMeta, blockRules: { ...diskRules.blockRules, [key]: rules }, projectRules: diskRules.projectRules }
        : { ...currentMeta, blockRules: diskRules.blockRules, projectRules: rules };
      if (!await saveMetadata(nextMeta)) {
        throw new Error("Rule was not verified in .codecelot/project.json, so it is not marked applied.");
      }
      // Show the accepted rule in the card list at once. A project
      // rule clears the block selection so Project rules is the list
      // on screen; a block rule selects that block when it is here.
      if (!proposal.blockName) {
        setSelectedMember(null);
        setSelectedBlockId("");
      } else if (proposal.blockName !== scopeName) {
        const target = blocks.find((block) => block.name === proposal.blockName);
        if (target) {
          setSelectedMember(null);
          setSelectedBlockId(target.id);
        }
      }
      setRuleDraft(rules);
      setExpandedRules(new Set([ruleIndex]));
      const results = await checkRulesAction({ meta: nextMeta, fromAgent: true });
      const result = results.find((entry) => entry.ruleKey === key && entry.ruleIndex === ruleIndex)
        ?? results.find((entry) => entry.rule.text === rule.text && entry.rule.kind === rule.kind);
      const verdict = !result ? "not checked"
        : result.ok === true ? "held"
          : result.ok === false ? "broken" : "not checked";
      const summary = result
        ? `Rule verified in .codecelot/project.json and checked: ${verdict} (${result.label}) — ${result.detail}`
        : "Rule verified in .codecelot/project.json; check produced no result for it.";
      log(summary);
      clearProposalError(proposal);
      return { ok: result?.ok === true, summary };
    }
    const suiteForProposal = chosenNativeSuite();
    const liveTestIssues = testPlacementIssues(proposal, {
      inSourceTestsUsed,
      nativeRunner: suiteForProposal && !("error" in suiteForProposal)
        ? suiteForProposal.runner : null,
    });
    if (liveTestIssues.length) {
      throw new Error(`Test placement needs fixing before it can be applied: ${formatTestPlacementIssues(liveTestIssues)} Nothing was changed.`);
    }
    const isTestFile = /\.(test|spec)\.(js|mjs|cjs|jsx|ts|mts|cts|tsx)$/.test(proposal.file);
    const appendProposal = isAppendProposal(proposal);
    // Unsaved text is the real base for an append. Writing from stale
    // disk text, then leaving the dirty editor on screen, made an
    // applied test invisible and let a later save overwrite it.
    // Replace/file proposals refuse a dirty target instead of clobbering it.
    const targetPrefix = `${project}::${proposal.file}::`;
    const wholeDraft = draftsRef.current.get(`${targetPrefix}whole`);
    const sliceDrafts = [...draftsRef.current.keys()].filter(
      (key) => key.startsWith(targetPrefix) && !key.endsWith("::whole"),
    );
    const currentTargetDirty = proposal.file === currentFile && isDirty;
    const targetDirty = currentTargetDirty || wholeDraft !== undefined || sliceDrafts.length > 0;
    const currentSliceKey = proposal.file === currentFile && editorMode === "member" && selectedMember
      ? `${targetPrefix}${selectedMember.className}.${selectedMember.memberName}`
      : proposal.file === currentFile && editorMode === "block" && selectedBlock
        ? `${targetPrefix}${selectedBlock.id}` : "";
    let baseText = "";
    let fileExisted = false;
    if (currentTargetDirty) {
      baseText = lspWholeText;
      fileExisted = true;
    } else if (wholeDraft !== undefined) {
      baseText = wholeDraft;
      fileExisted = true;
    } else {
      const response = await fetch(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(proposal.file)}`);
      if (response.ok) {
        baseText = await response.text();
        fileExisted = true;
      } else if (response.status !== 404) {
        throw new Error(`could not read ${proposal.file} before applying the proposal (${response.status})`);
      }
    }
    if (isTestFile && !baseText.trim()) baseText = "// Unit tests.\n";
    // Already-applied is a no-op, checked against disk (a dirty
    // editor containing the fix is not proof it landed). It must not
    // bypass the dirty check either: unsaved text that differs from
    // disk would silently overwrite the landed fix on the next save,
    // so that case falls through to the dirty refusal below (append
    // mode instead merges onto the dirty base, as before).
    const diskResponse = await fetch(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(proposal.file)}`);
    const diskText = diskResponse.ok ? await diskResponse.text() : "";
    const dirtyDiffersFromDisk = sliceDrafts.length > 0
      || (currentTargetDirty && lspWholeText !== diskText)
      || (wholeDraft !== undefined && wholeDraft !== diskText);
    if (diskResponse.ok && !dirtyDiffersFromDisk && proposalAlreadyApplied(diskText, proposal)) {
      log(`Proposal already applied in ${proposal.file}; no write needed: ${proposal.title}`);
      const { runnable: loaded, sources } = await fetchProjectFiles(project);
      try {
        const recheck = await recheckAfterApply(loaded, sources, autoFixRunningRef.current);
        // Errors clear only when the recheck actually passes; a
        // failing or unrun recheck leaves them on screen.
        if (recheck.ok) clearProposalError(proposal);
        return { ok: recheck.ok, summary: recheck.ok
          ? `Already applied and verified in ${proposal.file}; no write was needed. ${recheck.summary}`
          : `Already applied in ${proposal.file} (checked on disk); no write was needed, but the recheck did not pass. ${recheck.summary}` };
      } catch (error) {
        const message = error instanceof Error ? error.message : "recheck failed";
        return { ok: false, summary: `Already applied in ${proposal.file} (checked on disk); no write was needed, but it was not verified. Recheck not probed: ${message}` };
      }
    }
    if (targetDirty && !appendProposal) {
      throw new Error(`${proposal.file} has unsaved edits. Save or discard them before applying this proposal; nothing was changed.`);
    }
    if (sliceDrafts.some((key) => key !== currentSliceKey)) {
      throw new Error(`${proposal.file} has an unsaved block draft. Save or discard it before applying this proposal; nothing was changed.`);
    }
    const alreadyPresent = appendProposal && proposalCodePresent(baseText, proposal);
    // Append mode never replaces an existing block, even when blockName
    // matches one; a duplicate declared name throws before any write.
    const nextText = applyProposalToText(baseText, { ...proposal, testIssues: undefined });
    await apiJson(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(proposal.file)}`, {
      method: "PUT",
      body: nextText,
    });
    // Verify from disk before resolveProposal may mark this applied.
    const verifyResponse = await fetch(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(proposal.file)}`);
    const verifiedText = verifyResponse.ok ? await verifyResponse.text() : "";
    if (!verifyResponse.ok || verifiedText !== nextText || !proposalCodePresent(verifiedText, proposal)) {
      throw new Error(`Proposal was not verified in ${proposal.file} after writing, so it is not marked applied. Check the file before retrying.`);
    }
    for (const key of [...draftsRef.current.keys()]) {
      if (key.startsWith(targetPrefix)) draftsRef.current.delete(key);
    }
    persistDrafts();
    // Reloading project files also reloads tree entries, so a newly created
    // test file appears in the tree and the Unit tests list right away.
    // Native .test.ts files are in sources/liveSources, not runnable JS.
    const { runnable: loaded, sources, liveSources } = await fetchProjectFiles(project);
    if (isTestFile) {
      const updated = [...sources, ...liveSources, ...loaded].find((file) => file.path === proposal.file);
      if (updated) setTestEditor({ path: updated.path, text: updated.text, saved: updated.text });
      log(alreadyPresent
        ? `Drafted test was already in ${proposal.file}; verified it there.`
        : fileExisted
          ? `Added drafted test to ${proposal.file} and verified it there.`
          : `Created ${proposal.file}, added the drafted test, and verified it there.`);
    }
    if (proposal.file === currentFile) {
      setFileText(nextText);
      if (currentTargetDirty || editorMode === "whole") {
        // Show the merged, saved whole file: the appended code must be
        // searchable immediately, not hidden behind the old draft.
        setEditorMode("whole");
        setSelectedBlockId("");
        setSelectedMember(null);
        setEditorText(nextText);
        setSavedEditorText(nextText);
      } else {
        const parsed = parseBlocks(nextText, proposal.file);
        const sliceText = editorMode === "member" && selectedBlock && selectedMember
          ? (parsed.find((block) => block.name === selectedBlock.name)
            ?.memberBlocks.find((member) => member.name === selectedMember.memberName)?.code ?? nextText)
          : editorMode === "block" && selectedBlock
            ? (parsed.find((block) => block.name === selectedBlock.name)?.code ?? nextText)
            : nextText;
        setEditorText(sliceText);
        setSavedEditorText(sliceText);
      }
    }
    log(`Applied proposal: ${proposal.title}`);
    // The write is verified on disk; clear the stale error for this
    // file so views stop showing a fix that already landed as broken.
    clearProposalError(proposal);
    try {
      return await recheckAfterApply(loaded, sources, autoFixRunningRef.current);
    } catch (error) {
      const message = error instanceof Error ? error.message : "recheck failed";
      return { ok: true, summary: `Applied and verified in ${proposal.file}. Recheck not probed: ${message}` };
    }
  }

  async function resolveProposal(entryIndex: number, proposalIndex: number, accept: boolean) {
    const entry = chatEntries[entryIndex];
    const proposal = entry?.proposals?.[proposalIndex];
    if (!proposal || proposal.state !== "pending") return;
    const mark = (state: Proposal["state"], appliedSummary?: string) => {
      const settle = (item: ChatEntry, at: number) => at === entryIndex
        ? { ...item, proposals: item.proposals?.map((entry2, at2) => (at2 === proposalIndex ? { ...entry2, state, appliedSummary } : entry2)) }
        : item;
      chatEntriesRef.current = chatEntriesRef.current.map(settle);
      setChatEntries((previous) => previous.map(settle));
    };
    if (!accept) {
      mark("rejected");
      log(`Rejected proposal: ${proposal.title}`);
      return;
    }
    setBusy("Applying proposal");
    try {
      const outcome = await applyProposal(proposal);
      mark("applied", outcome.summary);
      if (outcome.ok) {
        // Recovery, same as a fixed endpoint returning 200: the
        // auto-fix dedupe and stale attempt banner must not outlive
        // a fix the user just accepted by hand.
        liveAutoFixRef.current = "";
        autoFixAskRef.current = "";
        liveErrorRouteRef.current = null;
        setAutoFixNote((note) => note.startsWith("Auto-fix attempt") ? "" : note);
      }
      chatEntriesRef.current = [...chatEntriesRef.current, { role: "assistant", text: `Applied "${proposal.title}". ${outcome.summary}` }];
      setChatEntries(chatEntriesRef.current);
    } catch (error) {
      const message = error instanceof Error ? error.message : "could not apply proposal";
      log(message);
      chatEntriesRef.current = [...chatEntriesRef.current, { role: "assistant", text: `Could not apply "${proposal.title}": ${message}` }];
      setChatEntries(chatEntriesRef.current);
    } finally {
      setBusy("");
    }
  }

  // Auto-fix: opt-in, off by default. Attempts count per error; a different
  // error after a successful fix starts a fresh count.
  async function autoFixLoop(firstError: string, modeOverride?: AutomationMode) {
    const mode = modeOverride ?? agentAutomationFor().autoFix;
    if (mode === "off" || autoFixRunningRef.current) return;
    if (settings.chatMode === "direct" && !agentChoiceForTier("heavy")) return;
    autoFixRunningRef.current = true;
    autoFixStopRef.current = false;
    quotaStoppedRef.current = false;
    let errorText = firstError;
    let lastSignature = "";
    let attemptsForError = 0;
    try {
      while (!autoFixStopRef.current) {
        const signature = errorText.slice(0, 200);
        attemptsForError = signature === lastSignature ? attemptsForError + 1 : 1;
        lastSignature = signature;
        if (attemptsForError > agentAutomationFor().autoFixMaxAttempts) {
          setAutoFixNote(`Auto-fix stopped: same error after ${agentAutomationFor().autoFixMaxAttempts} attempts per error.`);
          break;
        }
        setAutoFixNote(`Auto-fix attempt ${attemptsForError} for this error…`);
        const proposals = await sendChat(
          mode === "ask"
            ? `This error happened: ${errorText}. One solution only: call propose_change with the fix so the user gets an Accept card, then stop. Do not edit files directly, do not restate the explanation, and do not ask permission in prose — the proposal card is how the user decides, and tests/rules run after Accept.`
            : `This error happened: ${errorText}. One solution only: call propose_change with the fix and stop; auto-fix applies it and runs tests/rules, retrying only if they fail. Do not restate the explanation.`,
          undefined,
          true,
          "heavy",
          { task: "auto-fix", automatic: true, requireProposal: mode === "ask" },
        );
        if (autoFixStopRef.current) break;
        if (quotaStoppedRef.current) break;
        if (proposals.length === 0) {
          setAutoFixNote(mode === "ask"
            ? "Auto-fix stopped: the agent explained but made no proposal to Accept. Nothing was applied."
            : "Auto-fix stopped: the agent proposed no change.");
          break;
        }
        if (mode === "ask") {
          // Ask means the user decides on the card, not that the
          // loop applies it after the yes/no prompt.
          setAutoFixNote(`Auto-fix proposal ready (${proposals.length}) — review it in Chat and Accept or Reject. Nothing applied yet.`);
          setActiveTab("Chat with your agent");
          break;
        }
        // One outcome per proposal actually applied, in order. Stop
        // or a throwing apply leaves the rest pending — never marked
        // applied, and the failed one is reported, not hidden.
        let outcome = { ok: false, summary: "" };
        const appliedSummaries = new Map<string, string[]>();
        let appliedCount = 0;
        let applyFailure = "";
        for (const proposal of proposals) {
          if (autoFixStopRef.current) break;
          try {
            outcome = await applyProposal(proposal);
          } catch (error) {
            const message = error instanceof Error ? error.message : "could not apply proposal";
            applyFailure = `Could not apply "${proposal.title}": ${message}`;
            outcome = { ok: false, summary: applyFailure };
            log(applyFailure);
            break;
          }
          appliedCount += 1;
          const key = `${proposal.file}\0${proposal.mode ?? ""}\0${proposal.blockName ?? ""}\0${proposal.newCode}`;
          appliedSummaries.set(key, [...(appliedSummaries.get(key) ?? []), outcome.summary]);
        }
        // Mark only this auto-fix turn's proposals that were actually
        // applied, each with its own outcome. Identical duplicates
        // consume one outcome each, so an unapplied twin stays pending. Older
        // pending proposals were not applied and must stay pending.
        const lastEntryIndex = chatEntriesRef.current.length - 1;
        chatEntriesRef.current = [
          ...chatEntriesRef.current.map((entry, entryIndex) => entryIndex !== lastEntryIndex ? entry : ({
            ...entry,
            proposals: entry.proposals?.map((proposal) => {
              if (proposal.state !== "pending") return proposal;
              const queue = appliedSummaries.get(
                `${proposal.file}\0${proposal.mode ?? ""}\0${proposal.blockName ?? ""}\0${proposal.newCode}`,
              );
              const summary = queue?.shift();
              return summary === undefined
                ? proposal
                : { ...proposal, state: "applied" as const, appliedSummary: summary };
            }),
          })),
          { role: "assistant", text: applyFailure
            ? `Auto-fix applied ${appliedCount} of ${proposals.length} proposal(s), then failed. ${applyFailure} The rest stay pending.`
            : appliedCount < proposals.length
              ? `Auto-fix applied ${appliedCount} of ${proposals.length} proposal(s) before stopping. ${outcome.summary} The rest stay pending.`
              : `Auto-fix applied ${appliedCount} proposal(s). ${outcome.summary}` },
        ];
        setChatEntries(chatEntriesRef.current);
        if (applyFailure) {
          setAutoFixNote(`Auto-fix failed: ${applyFailure}`);
          break;
        }
        if (autoFixStopRef.current) break;
        // A recheck that could not run is not a fixable error to feed
        // back to the agent, and not "all cleared" either, even when
        // the write itself verified: stop and say so plainly.
        if (/Recheck not probed/.test(outcome.summary)) {
          setAutoFixNote("Auto-fix applied, but the recheck was not probed — errors are not claimed cleared.");
          break;
        }
        if (outcome.ok && appliedCount === proposals.length) {
          setAutoFixNote("Auto-fix: all errors cleared.");
          setPreviewError(null);
          setFailedBlockId("");
          setErrorAnnotation(null);
          liveAutoFixRef.current = "";
          liveErrorRouteRef.current = null;
          break;
        }
        errorText = outcome.summary;
      }
      if (autoFixStopRef.current) setAutoFixNote("Auto-fix stopped by you.");
    } catch (error) {
      // Nothing escapes with the banner stuck on "attempt N…".
      const message = error instanceof Error ? error.message : "auto-fix failed";
      log(message);
      setAutoFixNote(`Auto-fix failed: ${message}`);
    } finally {
      autoFixRunningRef.current = false;
    }
  }

  async function maybeAutoFix(errorText: string, modeOverride?: AutomationMode, dedupeLive = false) {
    const mode = modeOverride ?? agentAutomationFor().autoFix;
    if (!errorText || mode === "off") return;
    if (/is not probed in the browser|recheck could not run|Recheck not probed/.test(errorText)) return;
    const signature = errorText.slice(0, 300);
    if (dedupeLive) {
      if (liveAutoFixRef.current === signature) return;
      liveAutoFixRef.current = signature;
    }
    if (mode === "ask") {
      if (autoFixAskRef.current === signature) return;
      autoFixAskRef.current = signature;
      if (!await askYesNo("Auto-fix this error?", errorText.slice(0, 500))) {
        setAutoFixNote("Auto-fix skipped for this error (Ask mode).");
        return;
      }
    }
    void autoFixLoop(errorText, mode);
  }
  const maybeAutoFixRef = useRef(maybeAutoFix);
  maybeAutoFixRef.current = maybeAutoFix;

  // Automation controls: one render function for the home Settings
  // tab and the regrouped Automation tab, reading and writing the
  // same settings fields, so the two places can never drift apart.
  function automationSwitchValue(id: AutomationId): boolean {
    switch (id) {
      case "rememberSession": return settings.rememberSession;
      case "autoSnapshots": return settings.automation.autoSnapshots;
      case "fallback": return agentAutomationFor().fallbackEnabled;
      case "fallbackCrossProvider": return agentAutomationFor().fallbackCrossProvider;
      case "recheckAfterApply": return agentAutomationFor().recheckAfterApply;
      case "honourProjectConfigs": return settings.honourProjectConfigs;
      case "languageServer": return settings.languageServer;
      case "autoDetect": return settings.languageSettings.autoDetect;
      case "autoCompletion": return settings.automation.autoCompletion;
      case "eslintEnabled": return settings.eslintEnabled;
      case "importsFirst": return settings.lint.importsFirst;
      case "trimTrailing": return settings.lint.trimTrailing;
      case "applyWhileTyping": return settings.lint.applyWhileTyping;
      default: return false;
    }
  }

  function setAutomationSwitch(id: AutomationId, checked: boolean) {
    if (id === "fallback") { updateAgentAutomation({ fallbackEnabled: checked }); return; }
    if (id === "fallbackCrossProvider") { updateAgentAutomation({ fallbackCrossProvider: checked }); return; }
    if (id === "recheckAfterApply") { updateAgentAutomation({ recheckAfterApply: checked }); return; }
    setSettings((previous) => {
      switch (id) {
        case "rememberSession": return { ...previous, rememberSession: checked };
        case "autoSnapshots":
          return { ...previous, automation: { ...previous.automation, autoSnapshots: checked } };
        case "honourProjectConfigs": return { ...previous, honourProjectConfigs: checked };
        case "languageServer": return { ...previous, languageServer: checked };
        case "autoDetect":
          return { ...previous, languageSettings: { ...previous.languageSettings, autoDetect: checked } };
        case "autoCompletion":
          return { ...previous, automation: { ...previous.automation, autoCompletion: checked } };
        case "eslintEnabled": return { ...previous, eslintEnabled: checked };
        case "importsFirst": return { ...previous, lint: { ...previous.lint, importsFirst: checked } };
        case "trimTrailing": return { ...previous, lint: { ...previous.lint, trimTrailing: checked } };
        case "applyWhileTyping":
          return { ...previous, lint: { ...previous.lint, applyWhileTyping: checked } };
        default: return previous;
      }
    });
  }

  function setAutomationMode(id: "captureBodies" | "autoFix" | "eslintFixOnSave", mode: AutomationMode) {
    if (id === "autoFix") updateAgentAutomation({ autoFix: mode });
    setSettings((previous) => ({
      ...previous,
      automation: { ...previous.automation, [id]: mode },
      // Keep the older boolean fields synced for paths that read them.
      ...(id === "autoFix" ? { autoFixEnabled: mode === "on" } : {}),
      ...(id === "captureBodies" ? { captureLiveBodies: mode === "on" } : {}),
      ...(id === "eslintFixOnSave" ? { eslintFixOnSave: mode === "on" } : {}),
    }));
    if (id === "autoFix" && mode !== "off") {
      if (quotaData && !quotaData.quotas.some((quota) => quota.scope === "automatic" || quota.automaticOnly)) {
        void askYesNo("Add a starter automatic-task budget?",
          "30 requests / 200k tokens per day. Automatic work pauses at the limit; you can edit it in Settings ▸ Agent ▸ Quotas.")
          .then((yes) => { if (yes) void saveQuotas({ ...quotaData, quotas: [...quotaData.quotas, starterAutomaticQuota()] }); });
      }
      // Switching Ask/On acts on an error already on screen, no reload.
      const existing = errorAnnotation
        ? `${errorAnnotation.file}${errorAnnotation.line ? `:${errorAnnotation.line}` : ""} ${errorAnnotation.blockName}: ${errorAnnotation.message}`
        : previewError ? `Debugger failed in ${previewError.block}: ${previewError.message}` : "";
      if (existing) {
        liveAutoFixRef.current = "";
        autoFixAskRef.current = "";
        void maybeAutoFix(existing, mode, true);
      }
    }
  }

  function renderAutomationControl(id: AutomationId) {
    const definition = automationDefinitions.find((entry) => entry.id === id);
    if (!definition) return null;
    const label = (
      <>{definition.label} <span className="lightbulb" title={definition.help}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></>
    );
    if (definition.kind === "mode") {
      const modeId = id as "captureBodies" | "autoFix" | "eslintFixOnSave";
      const disabled = id === "eslintFixOnSave" && !settings.eslintEnabled;
      return (
        <div className="automationRow" key={id}>
          <span>{label}</span>
          <span role="group" aria-label={`${definition.label} mode`} className="automationModes">
            {(["off", "ask", "on"] as AutomationMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                disabled={disabled}
                aria-pressed={(modeId === "autoFix" ? agentAutomationFor().autoFix : settings.automation[modeId]) === mode}
                title={mode === "off" ? "Never do this automatically"
                  : mode === "ask" ? "Ask me first each time it would happen"
                    : "Do this automatically"}
                className={(modeId === "autoFix" ? agentAutomationFor().autoFix : settings.automation[modeId]) === mode ? "automationMode active" : "automationMode"}
                onClick={() => setAutomationMode(modeId, mode)}
              >
                {mode === "off" ? "Off" : mode === "ask" ? "Ask" : "On"}
              </button>
            ))}
          </span>
        </div>
      );
    }
    return (
      <Switch
        key={id}
        className="settingsSwitch"
        label={label}
        checked={automationSwitchValue(id)}
        disabled={id === "fallbackCrossProvider" && !agentAutomationFor().fallbackEnabled}
        onChange={(checked) => setAutomationSwitch(id, checked)}
      />
    );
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
            clearKey: Boolean(form.clearKey), category: providerCategoryOf(form), local: isLocalProvider(form), note: form.note ?? "",
            structuredOutput: form.structuredOutput ?? "auto", apiStyle: form.apiStyle ?? "chat",
            dataUse: form.dataUse ?? "unknown", tierModels: form.tierModels ?? {}, segmentTokenBudget: form.segmentTokenBudget ?? 0, maxToolRounds: form.maxToolRounds ?? 0, maxToolCalls: form.maxToolCalls ?? 0,
          })),
        }),
      });
      setProviders(result.providers);
      setProviderForms(result.providers.map((provider) => {
        const previous = providerForms.find((form) => form.id === provider.id);
        return { ...provider, apiKey: "", models: provider.models ?? previous?.models, modelEntries: provider.modelEntries ?? previous?.modelEntries, modelCount: provider.modelCount ?? previous?.modelCount, modelsFetchedAt: provider.modelsFetchedAt ?? previous?.modelsFetchedAt, testNote: previous?.testNote };
      }));
      const preferredProvider = result.providers.find((provider) => provider.id === settings.agentProviderId)
        ?? result.providers.find((provider) => provider.id === providerId)
        ?? result.providers[0];
      setProviderId(preferredProvider?.id ?? "");
      setSettings((previous) => ({
        ...previous,
        agentProviderId: preferredProvider?.id ?? "",
        agentModel: preferredProvider
          ? (previous.agentProviderId === preferredProvider.id && previous.agentModel.trim()
            ? previous.agentModel
            : defaultTierModel(preferredProvider, "standard"))
          : "",
        agentTiers: resolveAgentTierChoices(result.providers, previous.agentTiers, preferredProvider?.id ?? ""),
      }));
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
      const result = await apiJson<{ ok: boolean; message: string; models?: string[]; modelEntries?: FetchedModel[]; modelCount?: number; modelsFetchedAt?: string; lastTestAt?: string; lastTestOk?: boolean }>("/api/providers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: {
            id: form.id, name: form.name, kind: "direct-api", baseUrl: form.baseUrl,
            model: form.model, apiKeyRef: form.apiKeyRef ?? "", apiKey: form.apiKey,
            clearKey: Boolean(form.clearKey), category: providerCategoryOf(form), local: isLocalProvider(form), note: form.note ?? "",
            structuredOutput: form.structuredOutput ?? "auto", apiStyle: form.apiStyle ?? "chat",
            dataUse: form.dataUse ?? "unknown", tierModels: form.tierModels ?? {}, segmentTokenBudget: form.segmentTokenBudget ?? 0, maxToolRounds: form.maxToolRounds ?? 0, maxToolCalls: form.maxToolCalls ?? 0,
          },
        }),
      });
      setProviderForms((previous) => previous.map((entry) => (entry.id === form.id
        ? { ...entry, testNote: result.message, models: result.models ?? entry.models, modelEntries: result.modelEntries ?? entry.modelEntries, modelCount: result.modelCount ?? entry.modelCount, modelsFetchedAt: result.modelsFetchedAt ?? entry.modelsFetchedAt, lastTestAt: result.lastTestAt ?? entry.lastTestAt, lastTestOk: result.lastTestOk ?? result.ok, lastTestMessage: result.message }
        : entry)));
      // Remember the model list across reloads; Test connection refreshes it.
      try {
        const saved = JSON.parse(localStorage.getItem("codecelot.providerModels") ?? "{}") as Record<string, unknown>;
        saved[form.id] = { models: result.models ?? form.models, modelEntries: result.modelEntries ?? form.modelEntries, modelCount: result.modelCount ?? form.modelCount, modelsFetchedAt: result.modelsFetchedAt, testNote: result.message };
        localStorage.setItem("codecelot.providerModels", JSON.stringify(saved));
      } catch {
        // Model list is a convenience; failing to save it is not an error.
      }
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

  function duplicateProvider(form: ProviderForm) {
    let id = `${form.id}-copy`;
    let suffix = 2;
    while (providerForms.some((entry) => entry.id === id)) { id = `${form.id}-copy-${suffix}`; suffix += 1; }
    setProviderForms([...providerForms, { ...form, id, name: `${form.name} copy`, apiKey: "", hasKey: false, keySource: "none", testNote: undefined, lastTestOk: undefined }]);
  }

  function updateModelLimit(providerIdValue: string, modelId: string, field: keyof ModelLimits, raw: string) {
    setModelLimits((previous) => {
      const next = { ...previous, [providerIdValue]: { ...(previous[providerIdValue] ?? {}) } };
      const entry = { ...(next[providerIdValue][modelId] ?? {}) };
      const value = Number(raw);
      if (raw.trim() === "" || Number.isNaN(value) || value < 0) delete entry[field];
      else entry[field] = value;
      next[providerIdValue][modelId] = entry;
      try { localStorage.setItem("codecelot.modelLimits", JSON.stringify(next)); } catch { /* convenience only */ }
      return next;
    });
  }

  // Agent picker: saved providers only. Fresh model lists from an unsaved
  // provider form still show, because Test refreshes them before Save.
  function savedProviderWithModels(provider: Provider): Provider {
    const form = providerForms.find((entry) => entry.id === provider.id);
    if (!form) return provider;
    return {
      ...provider,
      models: form.models ?? provider.models,
      modelEntries: form.modelEntries ?? provider.modelEntries,
      modelCount: form.modelCount ?? provider.modelCount,
      modelsFetchedAt: form.modelsFetchedAt ?? provider.modelsFetchedAt,
    };
  }

  function selectAgentProvider(providerIdValue: string) {
    const provider = providers.find((entry) => entry.id === providerIdValue);
    setProviderId(providerIdValue);
    setSettings((previous) => ({
      ...previous,
      agentProviderId: providerIdValue,
      agentModel: provider ? defaultTierModel(provider, "standard") : previous.agentModel,
      agentTiers: provider
        ? {
          ...resolveAgentTierChoices(providers, previous.agentTiers, provider.id),
          standard: { providerId: provider.id, model: defaultTierModel(provider, "standard") },
        }
        : previous.agentTiers,
    }));
    void refreshPermissions(providerIdValue);
  }

  function selectAgentModel(model: string) {
    setSettings((previous) => ({
      ...previous,
      agentModel: model,
      agentTiers: {
        ...previous.agentTiers,
        standard: { providerId: previous.agentProviderId || activeProvider?.id || "", model },
      },
    }));
  }

  function selectTierProvider(tier: TaskTier, providerIdValue: string) {
    const provider = providers.find((entry) => entry.id === providerIdValue);
    setSettings((previous) => ({
      ...previous,
      agentTiers: {
        ...previous.agentTiers,
        [tier]: { providerId: providerIdValue, model: provider ? defaultTierModel(provider, tier) : "" },
      },
      ...(tier === "standard" && provider
        ? { agentProviderId: provider.id, agentModel: defaultTierModel(provider, "standard") }
        : {}),
    }));
    if (tier === "standard") setProviderId(providerIdValue);
  }

  function selectTierModel(tier: TaskTier, model: string) {
    setSettings((previous) => ({
      ...previous,
      agentTiers: {
        ...previous.agentTiers,
        [tier]: { ...previous.agentTiers[tier], model },
      },
      ...(tier === "standard" ? { agentModel: model } : {}),
    }));
  }

  function selectHarnessModel(model: string) {
    setSettings((previous) => ({
      ...previous,
      harnessModel: model,
      harnessTierModels: { ...previous.harnessTierModels, standard: model },
    }));
  }

  function selectHarnessTierModel(tier: TaskTier, model: string) {
    setSettings((previous) => ({
      ...previous,
      harnessTierModels: { ...previous.harnessTierModels, [tier]: model },
      ...(tier === "standard" ? { harnessModel: model } : {}),
    }));
  }

  function renderProviderOptions() {
    return (["cloud", "local"] as ProviderCategory[]).map((category) => {
      const group = providers.filter((provider) => providerCategoryOf(provider) === category);
      if (group.length === 0) return null;
      return (
        <optgroup key={category} label={category === "cloud" ? "Cloud providers" : "Local providers"}>
          {group.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.name}{provider.hasKey ? "" : isLocalProvider(provider) ? " · no key needed" : " · no key set"}
            </option>
          ))}
        </optgroup>
      );
    });
  }

  function renderModelDatalist(id: string, provider: Provider | null) {
    if (!provider) return null;
    return (
      <datalist id={id}>
        {modelPickerOptions(savedProviderWithModels(provider)).map((option) => (
          <option key={option.id} value={option.id} label={option.label} />
        ))}
      </datalist>
    );
  }

  function renderModelSelect(provider: Provider | null, value: string, onChange: (model: string) => void) {
    if (!provider) return null;
    const options = codingModelPickerOptions(savedProviderWithModels(provider), showAllModels);
    const hasValue = options.some((option) => option.id === value);
    return (
      <>
        <select value={value} onChange={(event) => onChange(event.target.value)}>
          {!hasValue && value ? <option value={value}>{value} · current</option> : null}
          {options.map((option) => (
            <option key={option.id} value={option.id}>{option.id} · {option.label}</option>
          ))}
        </select>
      </>
    );
  }

  function renderHarnessModelDatalist(id: string) {
    return (
      <datalist id={id}>
        {harnessModelOptions.map((option) => (
          <option key={option.id} value={option.id} label={option.label} />
        ))}
      </datalist>
    );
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
    // Repeated calls to one name must not duplicate wire keys.
    return dedupeWirePairs(result.map((wire) => ({ ...wire, fromId: wire.from.id, toId: wire.to.id })));
  }, [blocks]);
  const chainCandidateIds = shiftHeld
    ? chainCandidates(effectiveChainIds, wires.map((wire) => ({ fromId: wire.from.id, toId: wire.to.id })))
    : [];
  const chainWireKeys = new Set(
    effectiveChainIds.slice(1).map((id, index) => `${effectiveChainIds[index]}->${id}`),
  );
  // Lit call path from the selected/pause snapshot: numbered boxes and
  // lit wires in call order, over the chain highlight.
  const callPath = selectedSnapshot?.callPath ?? [];
  const callPathIndex = new Map(callPath.map((entry, index) => [entry.blockId, index]));
  const callPathWireKeys = litWireKeys(
    callPath, wires.map((wire) => ({ fromId: wire.from.id, toId: wire.to.id })),
  );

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

  // --- Editor parity helpers ---
  const setDisplayText = (text: string) => {
    if (showingTests) {
      setTestEditor({ ...testEditor, text });
      const key = `${project}::${testEditor.path}::test`;
      if (text !== testEditor.saved) draftsRef.current.set(key, text);
      else draftsRef.current.delete(key);
      localStorage.setItem("codecelot.drafts", JSON.stringify(Object.fromEntries(draftsRef.current)));
    } else setEditorText(text);
  };
  const applyTextEdit = (edit: TextEdit) => {
    const textChanged = edit.text !== displayText;
    if (textChanged) {
      peekRequestRef.current += 1;
      setPeekDefinition(null);
    }
    setDisplayText(edit.text);
    realSelectionRef.current = {
      start: edit.selectionStart, end: edit.selectionEnd,
    };
    requestAnimationFrame(() => {
      const area = editorRef.current;
      if (!area) return;
      area.focus();
      // Selection offsets are real-text; the textarea value may be padded
      // with sandwiched-panel spacers. A text change closes the peek.
      const spacers = spacersForDisplayText(edit.text, !textChanged);
      area.selectionStart = realOffsetToPadded(edit.selectionStart, spacers);
      area.selectionEnd = realOffsetToPadded(edit.selectionEnd, spacers);
      prevCaretRef.current = area.selectionStart;
      setCaretLine(edit.text.slice(0, edit.selectionStart).split("\n").length);
    });
  };
  const editorSelection = () => {
    const area = editorRef.current;
    const start = area?.selectionStart ?? 0;
    const end = area?.selectionEnd ?? 0;
    return {
      start: paddedOffsetToReal(start, editorSpacers),
      end: paddedOffsetToReal(end, editorSpacers),
    };
  };
  // Persistent undo/redo: one stack per editor view (whole file, block,
  // member, test file), stored in this browser. Saving does not clear
  // it, and it is still there after a reload. Typing bursts group into
  // one step (see src/history.ts).
  const undoKey = !project
    ? ""
    : showingTests
      ? `${project}::${testEditor.path}::test`
      : currentFile
        ? `${project}::${currentFile}::${editorMode === "member" && selectedMember
            ? `${selectedMember.className}.${selectedMember.memberName}`
            : editorMode === "block" && selectedBlock ? selectedBlock.id : "whole"}`
        : "";
  const persistEditHistories = () => {
    try {
      localStorage.setItem(
        "codecelot.undo",
        serializeHistories(Object.fromEntries(editHistoriesRef.current)),
      );
    } catch { /* convenience only; a full storage must not break typing */ }
  };
  useEffect(() => {
    if (!undoKey) return;
    const seen = undoSeenRef.current;
    if (applyingUndoRef.current) {
      applyingUndoRef.current = false;
      undoSeenRef.current = { key: undoKey, text: displayText };
      return;
    }
    if (seen.key !== undoKey) {
      // Opening a view: keep its stack when the text still matches the
      // stack top (save + reload), else start fresh on the real text.
      const reconciled = reconcileHistory(editHistoriesRef.current.get(undoKey), displayText);
      editHistoriesRef.current.set(undoKey, reconciled);
      undoSeenRef.current = { key: undoKey, text: displayText };
      persistEditHistories();
      setUndoVersion((version) => version + 1);
      return;
    }
    if (seen.text === displayText) return;
    const current = editHistoriesRef.current.get(undoKey)
      ?? reconcileHistory(undefined, seen.text);
    const caret = editorSelection().start;
    editHistoriesRef.current.set(undoKey, recordEdit(current, displayText, caret, Date.now()));
    undoSeenRef.current = { key: undoKey, text: displayText };
    persistEditHistories();
    setUndoVersion((version) => version + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [undoKey, displayText]);
  const currentEditHistory = undoKey ? editHistoriesRef.current.get(undoKey) : undefined;
  void undoVersion; // read so the buttons re-render when stacks change
  const undoAvailable = currentEditHistory ? canUndo(currentEditHistory) : false;
  const redoAvailable = currentEditHistory ? canRedo(currentEditHistory) : false;
  const applyUndoStep = (step: (history: EditHistory) => EditHistory | null) => {
    if (!undoKey) return;
    const current = editHistoriesRef.current.get(undoKey);
    if (!current) return;
    const next = step(current);
    if (!next) return;
    editHistoriesRef.current.set(undoKey, next);
    applyingUndoRef.current = true;
    persistEditHistories();
    setUndoVersion((version) => version + 1);
    applyTextEdit({
      text: next.present.text,
      selectionStart: Math.min(next.present.caret, next.present.text.length),
      selectionEnd: Math.min(next.present.caret, next.present.text.length),
    });
  };
  const doUndo = () => applyUndoStep(undoEdit);
  const doRedo = () => applyUndoStep(redoEdit);

  // History tab data: timeline snapshots for the open file and the
  // project's local Git status. Both refresh on tab open, file change,
  // and after every action; failures land in a plain note.
  const refreshGitStatus = useCallback(async () => {
    if (!project) { setGitStatus(null); return; }
    try {
      const status = await apiJson<GitStatusView>(`/api/git?project=${encodeURIComponent(project)}`);
      setGitStatus(status);
      setGitNote("");
    } catch (error) {
      setGitStatus(null);
      setGitNote(error instanceof Error ? error.message : String(error));
    }
  }, [project]);
  const refreshHistoryGit = useCallback(async () => {
    if (!project) return;
    if (currentFile) {
      try {
        const body = await apiJson<{ entries: TimelineEntry[] }>(
          `/api/history?project=${encodeURIComponent(project)}&path=${encodeURIComponent(currentFile)}`,
        );
        setTimelineEntries(body.entries ?? []);
        setTimelineNote("");
      } catch (error) {
        setTimelineEntries([]);
        setTimelineNote(error instanceof Error ? error.message : String(error));
      }
    } else {
      setTimelineEntries([]);
    }
    await refreshGitStatus();
  }, [project, currentFile, refreshGitStatus]);
  // Auto-refresh: opening the tab, switching files, and every save
  // (fileText changes) reload the timeline and Git status. No manual
  // Refresh button.
  useEffect(() => {
    if (activeTab === "History") void refreshHistoryGit();
  }, [activeTab, refreshHistoryGit, fileText]);
  // The bottom status bar always shows the branch, so Git status loads
  // with the project and after saves, not only in the History tab.
  useEffect(() => { void refreshGitStatus(); }, [refreshGitStatus, fileText]);
  // Each file starts with the newest five snapshots; older ones are one
  // expand click away instead of pushing Git far down the panel.
  useEffect(() => {
    setTimelineExpanded(false);
    setTimelineDiff(null);
  }, [project, currentFile]);

  // Major-change snapshots: after an edit burst pauses (2.5s), snapshot
  // the whole file once if it changed by a word or more since the last
  // auto snapshot. Not every letter: debounce + minimum change + a
  // 15s floor between snapshots, size-capped, whole-file view only.
  useEffect(() => {
    if (!settings.automation.autoSnapshots) return;
    if (!project || !currentFile || editorMode !== "whole" || showingTests || !isDirty) return;
    if (editorText.length > 262144) return;
    const key = `${project}::${currentFile}`;
    const timer = window.setTimeout(() => {
      const last = autoSnapshotRef.current;
      const baseline = last.key === key ? last.text : fileText;
      const changed = Math.abs(editorText.length - baseline.length);
      const wordChanged = editorText !== baseline
        && (changed >= 8 || /\s/.test(editorText.slice(Math.max(0, Math.min(editorText.length, baseline.length) - 1), Math.min(editorText.length, baseline.length) + 8)));
      if (!wordChanged) return;
      if (last.key === key && Date.now() - last.at < 15000 && changed < 200) return;
      autoSnapshotRef.current = { key, text: editorText, at: Date.now() };
      void apiJson<{ entries: TimelineEntry[] }>("/api/history/snapshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, path: currentFile, content: editorText, reason: "edit pause (unsaved)" }),
      }).then((body) => {
        if (activeTab === "History") setTimelineEntries(body.entries ?? []);
      }).catch(() => {});
    }, 2500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorText, project, currentFile, editorMode, showingTests, isDirty, settings.automation.autoSnapshots]);

  const runGitAction = async (action: string, extra: Record<string, unknown> = {}) => {
    if (!project || gitBusy) return;
    setGitBusy(true);
    try {
      const body = await apiJson<{ summary: string; status: GitStatusView }>("/api/git", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, action, ...extra }),
      });
      setGitStatus(body.status);
      setGitNote("");
      log(body.summary);
      if (action === "commit") { setCommitMessage(""); setGitCommitOpen(false); }
      if (action === "branch-create-switch" || action === "branch-create") { setNewBranchName(""); setGitBranchOpen(false); }
      // A branch switch can change files on disk; reload the open file
      // when it has no unsaved edits, and refresh the tree either way.
      await loadProjectFiles(project).catch(() => {});
      if (((action === "branch-switch" || action === "branch-create-switch" || action === "pull" || action === "discard")
        || (action === "ignore" && currentFile === ".gitignore")) && currentFile && !isDirty) {
        await openFile(project, currentFile, "activate").catch(() => {});
      }
    } catch (error) {
      setGitNote(error instanceof Error ? error.message : String(error));
    } finally {
      setGitBusy(false);
    }
  };

  const showGitDiff = async (path: string, staged: boolean) => {
    if (gitDiffView?.path === path && gitDiffView.staged === staged) {
      setGitDiffView(null);
      return;
    }
    try {
      const body = await apiJson<{ diff: string }>(
        `/api/git/diff?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}${staged ? "&staged=1" : ""}`,
      );
      setGitDiffView({ path, staged, diff: body.diff });
    } catch (error) {
      setGitNote(error instanceof Error ? error.message : String(error));
    }
  };

  const showTimelineDiff = async (entry: TimelineEntry) => {
    if (timelineDiff?.id === entry.id) {
      setTimelineDiff(null);
      return;
    }
    try {
      const body = await apiJson<{ diff: string }>(
        `/api/history/entry?project=${encodeURIComponent(project)}&path=${encodeURIComponent(currentFile)}&id=${encodeURIComponent(entry.id)}`,
      );
      setTimelineDiff({ id: entry.id, diff: body.diff });
    } catch (error) {
      setTimelineNote(error instanceof Error ? error.message : String(error));
    }
  };

  const restoreTimeline = async (entry: TimelineEntry) => {
    if (!project || !currentFile) return;
    if (!window.confirm(
      `Restore ${currentFile} to the snapshot from ${new Date(entry.at).toLocaleString()} (${entry.reason})? `
      + "The current file is snapshotted first, so this can be undone from the same list.",
    )) return;
    try {
      if (isDirty && editorMode === "whole" && !showingTests) {
        // Keep the unsaved draft reachable in the timeline too.
        await apiJson("/api/history/snapshot", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            project, path: currentFile, content: editorText,
            reason: "unsaved draft before restore",
          }),
        }).catch(() => {});
      }
      const body = await apiJson<{ content: string; entries: TimelineEntry[] }>("/api/history/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, path: currentFile, id: entry.id }),
      });
      draftsRef.current.delete(`${project}::${currentFile}::whole`);
      localStorage.setItem("codecelot.drafts", JSON.stringify(Object.fromEntries(draftsRef.current)));
      setFileText(body.content);
      setEditorText(body.content);
      setSavedEditorText(body.content);
      setEditorMode("whole");
      setSelectedBlockId("");
      setTimelineEntries(body.entries ?? []);
      setTimelineDiff(null);
      setTimelineNote("");
      log(`Restored ${currentFile} from the ${entry.reason} snapshot.`);
      await loadProjectFiles(project).catch(() => {});
      void refreshHistoryGit();
    } catch (error) {
      setTimelineNote(error instanceof Error ? error.message : String(error));
    }
  };

  const lineOp = (op: (text: string, start: number, end: number) => TextEdit) => {
    const { start, end } = editorSelection();
    applyTextEdit(op(displayText, start, end));
  };
  const matches = useMemo(
    () => (findOpen ? findMatches(displayText, findText, findOptions) : []),
    [findOpen, displayText, findText, findOptions],
  );
  const goToMatch = (index: number) => {
    if (matches.length === 0) return;
    const wrapped = ((index % matches.length) + matches.length) % matches.length;
    setFindIndex(wrapped);
    const match = matches[wrapped];
    requestAnimationFrame(() => {
      const area = editorRef.current;
      if (!area) return;
      area.focus();
      area.selectionStart = realOffsetToPadded(match.start, editorSpacers);
      area.selectionEnd = realOffsetToPadded(match.end, editorSpacers);
      prevCaretRef.current = area.selectionStart;
      const line = displayText.slice(0, match.start).split("\n").length;
      const paddedLine = line + spacerLinesBeforeLine(line);
      area.scrollTop = Math.max(0, (paddedLine - 3) * 20);
      setCaretLine(line);
    });
  };
  const replaceCurrent = () => {
    const match = matches[findIndex];
    if (!match) return;
    setDisplayText(displayText.slice(0, match.start) + replaceText + displayText.slice(match.end));
    log("Replaced 1 match.");
  };
  const replaceAll = () => {
    if (matches.length === 0) return;
    let next = displayText;
    for (const match of [...matches].reverse()) {
      next = next.slice(0, match.start) + replaceText + next.slice(match.end);
    }
    setDisplayText(next);
    log(`Replaced ${matches.length} matches.`);
  };
  const goToLine = () => {
    const wanted = Math.max(1, Number(goToLineText) || 1);
    const lines = displayText.split("\n");
    const line = Math.min(wanted, lines.length);
    const offset = lines.slice(0, line - 1).reduce((sum, entry) => sum + entry.length + 1, 0);
    applyTextEdit({ text: displayText, selectionStart: offset, selectionEnd: offset });
    requestAnimationFrame(() => {
      const paddedLine = line + spacerLinesBeforeLine(line);
      if (editorRef.current) editorRef.current.scrollTop = Math.max(0, (paddedLine - 3) * 20);
    });
  };
  const openPopOut = (view: ViewId) => {
    const target = `${window.location.pathname}?view=${encodeURIComponent(view)}`;
    const handle = window.open(target, `codecelot-${view}`, "width=1100,height=800");
    if (!handle) {
      log("The browser blocked the pop-out window, so the view stayed here.");
      return;
    }
    popOutWindowsRef.current[view] = handle;
    if (!singleView) setLayout((previous) => popOutView(previous, view));
  };
  const bringBack = (view: ViewId) => {
    popOutWindowsRef.current[view]?.close();
    delete popOutWindowsRef.current[view];
    setLayout((previous) => returnView(previous, view));
  };
  const popOutButton = (view: ViewId, label: string) => singleView ? null : (
    <button type="button" className="iconButton popOutButton" title={`Open ${label} in its own window. It leaves the main window until that window closes.`} onClick={() => openPopOut(view)}>
      <i className="fa-solid fa-up-right-from-square" aria-hidden="true" />
    </button>
  );
  // One collapse control for every side view. It lives outside the
  // view's own content, so hiding that content can never hide restore.
  const collapseButton = (view: ViewId) => {
    const slot = layout.slots[view];
    if (singleView || !slot || slot === "centre") return null;
    const collapsed = layout.collapsed[view];
    const label = collapsed ? `Show the ${viewLabels[view]}` : `Hide the ${viewLabels[view]}`;
    return (
      <button
        type="button"
        className="iconButton collapseToggleButton"
        title={label}
        aria-label={label}
        aria-expanded={!collapsed}
        onClick={() => setViewCollapsed(view, !collapsed)}
      >
        <i className={`fa-solid fa-chevron-${collapseChevron(slot, collapsed)}`} aria-hidden="true" />
      </button>
    );
  };
  const collapsedViewRail = (view: ViewId) => {
    const slot = layout.slots[view];
    if (!slot || slot === "centre") return null;
    const icons: Record<ViewId, string> = {
      editor: "fa-code",
      graph: "fa-diagram-project",
      tools: "fa-screwdriver-wrench",
    };
    return (
      <div className={`collapsedViewRail slot-${slot}`} aria-label={`${viewLabels[view]} collapsed`}>
        {collapseButton(view)}
        <span className="collapsedViewIcon" title={viewLabels[view]} aria-hidden="true">
          <i className={`fa-solid ${icons[view]}`} />
        </span>
        <span className="collapsedViewLabel">{viewLabels[view]}</span>
      </div>
    );
  };

  // Apply-while-typing lint is opt-in; default never touches typed text.
  useEffect(() => {
    if (!settings.lint.applyWhileTyping || !displayDirty || showingTests) return;
    const timer = window.setTimeout(() => {
      // Never reorder imports while typing, even when opted in.
      const linted = lintCode(editorText, { ...effectiveForFile(currentFile).lint, importsFirst: false });
      if (linted !== editorText) setEditorText(linted);
    }, Math.max(1500, settings.languageDiagnosticsDelayMs));
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorText, settings.lint.applyWhileTyping, settings.languageDiagnosticsDelayMs, effectiveForFile, currentFile]);

  // --- Side view parity: relationships, export/import, blocks, groups ---
  // Tree blocks and import/export wires consider every source file
  // (TS/Vue included); projectFiles alone is runnable JS only, which
  // left TS/Vue projects with no blocks or connections in the tree.
  const treeSourceFiles = useMemo(() => {
    const sources = liveSourceFiles.length ? liveSourceFiles : projectFiles;
    return sources.map((file) =>
      file.path === currentFile && fileText ? { ...file, text: fileText } : file);
  }, [liveSourceFiles, projectFiles, currentFile, fileText]);
  const allBlocksByFile = useMemo(
    () => treeSourceFiles.map((file) => ({ file: file.path, blocks: parseBlocks(file.text, file.path) })),
    [treeSourceFiles],
  );
  // Files with a current error: the annotated failure plus live
  // error hits. Scope boxes containing one highlight red at every
  // level, so zooming out never hides where the error lives.
  const graphErrorFiles = useMemo(() => {
    const files = new Set<string>();
    if (errorAnnotation?.file) files.add(errorAnnotation.file);
    for (const [key, hit] of Object.entries(liveHits)) {
      if (!hit.ok) files.add(key.split("::")[0]);
    }
    return files;
  }, [errorAnnotation, liveHits]);
  const scopeGraph = useMemo(
    () => graphScope === "block" ? { nodes: [], wires: [] }
      : buildScopeGraph(graphScope, treeSourceFiles.map((file) => ({
          path: file.path, text: file.text,
          blocks: allBlocksByFile.find((entry) => entry.file === file.path)?.blocks ?? [],
        })), scopeFocus),
    [graphScope, treeSourceFiles, allBlocksByFile, scopeFocus],
  );
  // Starting points across the whole project, so every scope box can
  // highlight where a run can begin (Blocks already does per file).
  const projectEntryPoints = useMemo(
    () => allBlocksByFile.flatMap((entry) =>
      findEntryPoints(entry.blocks, treeSourceFiles, entry.file)),
    [allBlocksByFile, treeSourceFiles],
  );
  // External caller circles for the open file: who calls each
  // starting point from outside it (route, other file, wiring).
  const externalCallers = useMemo(
    () => currentFile && blocks.length
      // Only circles whose entry block is in the open file: a stale
      // list from the previous file must never render here.
      ? findExternalCallers(blocks, treeSourceFiles, currentFile)
        .filter((caller) => blocks.some((block) => block.id === caller.entryBlockId))
      : [],
    [blocks, treeSourceFiles, currentFile],
  );
  const selectedBlockParents = new Set(blocks.filter((b)=>selectedBlock && b.id!==selectedBlock.id && b.calls.includes(selectedBlock.name)).map((b)=>b.id));
  const selectedBlockNext = new Set(blocks.filter((b)=>selectedBlock?.calls.includes(b.name)).map((b)=>b.id));
  const selectedExternalCaller = externalCallers.find(
    (caller) => caller.id === selectedExternalCallerId) ?? null;
  // Circle layout: incoming callers in a band above the file's
  // nodes, outgoing/exports below; a dragged position (this session
  // or saved in metadata) wins over the band slot.
  const externalLayout = useMemo(() => {
    const saved: Record<string, { x: number; y: number }> = {};
    for (const caller of externalCallers) {
      const key = metaKey(currentFile, externalCallerLayoutKey(caller));
      const kept = externalPositions[key] ?? metadata.blocks[key];
      if (kept && typeof kept.x === "number" && typeof kept.y === "number") {
        saved[externalCallerLayoutKey(caller)] = { x: kept.x, y: kept.y };
      }
    }
    return layoutExternalCallers(externalCallers, positions, saved);
  }, [externalCallers, positions, externalPositions, metadata, currentFile]);
  useEffect(() => { externalLayoutRef.current = externalLayout; }, [externalLayout]);
  function externalCallerPosition(caller: ExternalCaller) {
    return externalLayout[caller.id] ?? { x: 40, y: -150, direction: externalCallerDirection(caller) };
  }
  // Ctrl+click a circle: navigate to the caller's file/line and its
  // graph (block scope), like peek definition's Jump. Plain click
  // only selects and shows data; it never moves the editor.
  // Jump lands on the caller METHOD: its block selected in the
  // graph and open in the editor, not just a caret move nobody sees.
  // Top-level wiring / listeners have no caller block, so those land
  // on the wiring line in whole-file view.
  function jumpToExternalCaller(caller: ExternalCaller) {
    if (!caller.callerFile) {
      setDebuggerRunNote({ ok: true, text: `${caller.label} calls ${caller.entryBlockName} from outside the project — no definition here to jump to.` });
      return;
    }
    // Client wrapper call (api('/api/todos',{method:'POST'})):
    // follow the fetch endpoint to the server handler method.
    const endpoint = endpointTargetForCaller(caller, treeSourceFiles);
    if (endpoint && endpoint.file !== currentFile) {
      changeScope("block", "", "");
      setPendingCallerJump({ file: endpoint.file, blockName: endpoint.blockName, line: endpoint.line });
      void openFile(project, endpoint.file, "pin")
        .catch((error) => { setPendingCallerJump(null); log(String(error)); });
      setDebuggerRunNote({ ok: true, text: `${caller.label} → ${endpoint.label} handler ${endpoint.blockName || "dispatch"} in ${endpoint.file}:${endpoint.line}. Back on the scope bar returns.` });
      return;
    }
    changeScope("block", "", "");
    const callerBlocks = caller.callerFile === currentFile
      ? blocks
      : allBlocksByFile.find((entry) => entry.file === caller.callerFile)?.blocks ?? [];
    const target = callerTargetBlock(callerBlocks, caller);
    if (caller.callerFile === currentFile) {
      if (target) {
        selectBlock(target);
        setChainIds([target.id]);
        setHighlightBlockId(target.id);
      } else {
        showWholeFile();
        jumpToFileLine(Math.max(1, caller.callerLine), 0, true);
      }
    } else {
      setPendingCallerJump({
        file: caller.callerFile, blockName: target?.name ?? "", line: caller.callerLine,
      });
      void openFile(project, caller.callerFile, "pin")
        .catch((error) => { setPendingCallerJump(null); log(String(error)); });
    }
    setDebuggerRunNote({
      ok: true,
      text: target
        ? `Caller of ${caller.entryBlockName}: ${target.name} in ${caller.callerFile} (call at line ${caller.callerLine}). Back on the scope bar returns.`
        : `Caller of ${caller.entryBlockName}: ${caller.label} wiring at ${caller.callerFile}:${caller.callerLine}. Back on the scope bar returns.`,
    });
  }
  // Finish a cross-file caller jump once the file's blocks parse:
  // select the caller block so graph + editor both show the method.
  useEffect(() => {
    if (!pendingCallerJump || pendingCallerJump.file !== currentFile || blocks.length === 0) return;
    const target = callerTargetBlock(blocks, {
      callerName: pendingCallerJump.blockName, callerLine: pendingCallerJump.line,
    });
    setPendingCallerJump(null);
    if (target) {
      selectBlock(target);
      setChainIds([target.id]);
      setHighlightBlockId(target.id);
    } else {
      jumpToFileLine(Math.max(1, pendingCallerJump.line), 0, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingCallerJump, currentFile, blocks]);
  // changeScope is the one way scope level changes: it records the
  // delve trail and per-scope selection, and never touches run
  // results, chain, or entry pick, so down-and-back is lossless.
  function changeScope(scope: GraphScope, focus: string, selected?: string) {
    if (scope === graphScope && focus === scopeFocus && selected === undefined) return;
    setScopeTrail((trail) => pushScopeTrail(trail, {
      scope: graphScope, focus: scopeFocus, selectedNode: selectedScopeNode, file: currentFile,
    }));
    setScopeSelections((previous) => ({ ...previous, [graphScope]: selectedScopeNode }));
    setSelectedScopeNode(selected ?? scopeSelections[scope] ?? "");
    setScopeFocus(focus);
    setGraphScope(scope);
  }
  function backScopeTrail() {
    const step = scopeTrail[scopeTrail.length - 1];
    if (!step) return;
    setScopeTrail(scopeTrail.slice(0, -1));
    setScopeSelections((previous) => ({ ...previous, [graphScope]: selectedScopeNode }));
    setSelectedScopeNode(step.selectedNode);
    setScopeFocus(step.focus);
    setGraphScope(step.scope);
    if (step.file && step.file !== currentFile) {
      void openFile(project, step.file, "activate").catch((error) => log(String(error)));
    }
  }
  // drillScopeNode delves one level below a scope box: a component
  // opens its file's blocks, an app opens its components, a system
  // part opens the apps. Back on the scope bar returns up the trail.
  function drillScopeNode(node: ScopeNode) {
    if (!node.drillScope) return;
    if (node.drillFile) {
      changeScope("block", "", "");
      void openFile(project, node.drillFile, "activate").catch((error) => log(String(error)));
      return;
    }
    changeScope(node.drillScope, node.focus);
  }
  // runScopeNode runs the graph from a scope box: one starting point
  // inside runs it directly; several delves a level down with those
  // starting points highlighted, so the user picks the exact chain.
  function runScopeNode(node: ScopeNode) {
    const entries = scopeNodeEntryPoints(node, projectEntryPoints);
    if (entries.length === 0) {
      setDebuggerRunNote({ ok: false, text: `No starting point inside ${node.label} — delve into it or pick a highlighted box.` });
      return;
    }
    if (entries.length === 1) {
      const entry = entries[0];
      setDebuggerRunNote({ ok: true, text: `Running ${node.label} from its starting point ${entry.blockName} (${entry.label}) in ${entry.file}…` });
      changeScope("block", "", "");
      setPendingEntry(entry);
      if (entry.file !== currentFile) {
        void openFile(project, entry.file, "activate").catch((error) => log(String(error)));
      }
      return;
    }
    setEntryPick(entries);
    setEntryPickSelection("");
    setDebuggerRunNote(null);
    drillScopeNode(node);
  }
  // Run graph at a higher scope runs the selected box, or asks for a
  // pick among the highlighted entry-bearing boxes.
  function runScopeGraph() {
    const selected = scopeGraph.nodes.find((node) => node.id === selectedScopeNode);
    if (selected) { runScopeNode(selected); return; }
    const bearing = scopeGraph.nodes.filter((node) => scopeNodeEntryPoints(node, projectEntryPoints).length > 0);
    if (bearing.length === 1) { setSelectedScopeNode(bearing[0].id); runScopeNode(bearing[0]); return; }
    setDebuggerRunNote({
      ok: true,
      text: bearing.length
        ? `This scope has starting points in ${bearing.map((node) => node.label).join(", ")}. Pick one of the highlighted boxes, then hit Run graph again — or delve into it to inspect its call chain.`
        : "No starting point at this scope. Delve into a box to inspect its call chain.",
    });
  }
  scopeRunRef.current = runScopeGraph;
  // selectGraphScope is the one way the scope bar changes level:
  // selector pills and the zoom pair share the focus rules.
  function selectGraphScope(scope: GraphScope) {
    changeScope(scope, scope === "component" ? scopeFocus : "");
  }
  function graphScopeUp() {
    const up = scopeUp(graphScope);
    if (up) selectGraphScope(up);
  }
  function graphScopeDown() {
    const down = scopeDown(graphScope);
    if (down) selectGraphScope(down);
  }

  const testCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const test of collectedTests) {
      if (test.blockName) counts.set(test.blockName, (counts.get(test.blockName) ?? 0) + 1);
    }
    return counts;
  }, [collectedTests]);
  // Poll preview request events while a project is open (graph is always
  // on screen) and light matching blocks. First poll only sets the
  // baseline, so old buffer entries do not flash on load. Process-log
  // request lines feed the same pipeline when processes refresh.
  const liveFilesRef = useRef(liveFiles);
  liveFilesRef.current = liveFiles;
  const agentProcessesRef = useRef(agentProcesses);
  agentProcessesRef.current = agentProcesses;
  const applyLiveEvents = useCallback((events: LiveRequestEvent[]) => {
    // One batch, one state update, one expiry timer. A reload lands
    // hundreds of module events (proxy + browser copies of the same
    // calls); applying them one by one churned timers and could leave
    // the pulse already expired by the time React rendered.
    const matched: { event: LiveRequestEvent; matches: LiveMatch[] }[] = [];
    for (const event of dedupeLiveEvents(events)) {
      const matches = matchLiveEvent(event, liveFilesRef.current);
      if (matches.length > 0) matched.push({ event, matches });
    }
    if (matched.length === 0) return;
    const at = Date.now();
    // Error wins a mixed batch: a reload with the server stopped lands
    // successful module loads and a failed API call for the same blocks,
    // and the failure must pulse red, not green.
    const hits = buildLiveHits(matched, at);
    // Chip shows the most informative hit: a failure first, then an API
    // call over a module load.
    const chip = pickLiveChip(matched) ?? matched[matched.length - 1];
    setLastLive(chip);
    setLiveMatched((previous) => ({
      events: previous.events + matched.length,
      blocks: previous.blocks + Object.keys(hits).length,
    }));
    setLiveHits((previous) => ({ ...previous, ...hits }));
    // Ordering decides, per route: the newest event for an endpoint
    // wins. A reload batch landing an old 500 then a 200 for the same
    // route must not annotate or retrigger auto-fix, and a success on
    // some other /api/ route must not clear this route's annotation
    // or dedupe. Ids in the path fold to :id, so /api/todos/3
    // recovering clears /api/todos/4 failing, same route pattern.
    const routeOf = (event: LiveRequestEvent) =>
      `${(event.method || "").toUpperCase()} ${(event.path ?? "").split(/[?#]/)[0]
        .replace(/\/+$/, "")
        .replace(/\/(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=\/|$)/gi, "/:id")}`;
    const timeOf = (event: LiveRequestEvent) => {
      const time = Date.parse(event.at);
      return Number.isFinite(time) ? time : 0;
    };
    const ordered = matched.map((entry, index) => ({ ...entry, index, time: timeOf(entry.event) }));
    const successes = ordered.filter(({ event }) =>
      !isLiveEventError(event) && (event.status ?? 200) < 400
      && /\/api\//.test(event.path ?? ""));
    const isAfter = (
      left: { time: number; index: number }, right: { time: number; index: number },
    ) => left.time > right.time || (left.time === right.time && left.index > right.index);
    // A fresh live error annotates the editor line itself, not only
    // after clicking its Network row — unless a newer success on the
    // same route in this batch already recovered it. Newest
    // unrecovered error wins when several routes fail at once.
    const liveError = ordered
      .filter(({ event, time }) => isLiveEventError(event) && Date.now() - time < 120_000)
      .sort((left, right) => right.time - left.time || right.index - left.index)
      .find((error) => !successes.some((success) =>
        routeOf(success.event) === routeOf(error.event) && isAfter(success, error)));
    if (!liveError) {
      // Recovery of the error annotated by an earlier batch: only a
      // later success on that same route clears it and the dedupe.
      const previous = liveErrorRouteRef.current;
      const recovered = previous !== null && successes.some((success) =>
        routeOf(success.event) === previous.route && success.time > previous.at);
      if (recovered && previous) {
        setErrorAnnotation((current) =>
          current?.source === "live" && previous.file && current.file === previous.file
            ? null : current);
        if (previous.blockId) {
          setFailedBlockId((current) => current === previous.blockId ? "" : current);
        }
        liveAutoFixRef.current = "";
        autoFixAskRef.current = "";
        liveErrorRouteRef.current = null;
      }
    }
    if (liveError) {
      // Server stack in process logs names the actual throw line
      // (handleApi replaaaaace), ahead of matched sendJson blocks.
      const logText = agentProcessesRef.current.map((entry) => entry.logs).join("\n");
      const targets = networkTargets(liveError.event, liveFilesRef.current, logText);
      const target = targets.find((entry) => entry.reason.startsWith("stack frame") && entry.line > 0)
        ?? targets.find((entry) => entry.file === currentFileRef.current && entry.line > 0)
        ?? targets[0];
      if (target && target.line > 0) {
        const codeError = codeErrorForEvent(liveError.event, logText);
        const excerpt = target.message || codeError?.message
          || bodyExcerpt(liveError.event.responseBody)
          || bodyExcerpt(liveError.event.requestBody);
        setErrorAnnotation({
          file: target.file,
          blockName: target.blockName,
          message: `${liveEventLabel(liveError.event)}${excerpt ? ` — ${excerpt}` : ` — ${statusExplanation(liveError.event)}`}`,
          line: target.line,
          source: "live",
        });
        if (target.blockId) setFailedBlockId(target.blockId);
        liveErrorRouteRef.current = {
          route: routeOf(liveError.event), at: liveError.time,
          blockId: target.blockId ?? "", file: target.file,
        };
        void maybeAutoFixRef.current(
          `${target.file}:${target.line} ${target.blockName}: ${liveEventLabel(liveError.event)}${excerpt ? ` — ${excerpt}` : ""}`,
          undefined, true);
      } else {
        // No annotation landed, but the dedupe is set below: a later
        // same-route success still clears it (file "" clears nothing).
        liveErrorRouteRef.current = {
          route: routeOf(liveError.event), at: liveError.time, blockId: "", file: "",
        };
        void maybeAutoFixRef.current(liveEventLabel(liveError.event), undefined, true);
      }
    }
    window.setTimeout(() => {
      setLiveHits((previous) => {
        const next = { ...previous };
        for (const key of Object.keys(hits)) {
          if (next[key]?.at === at) delete next[key];
        }
        return next;
      });
    }, 3000);
  }, []);
  useEffect(() => {
    if (!project) return;
    liveSinceRef.current = null;
    let cancelled = false;
    let failures = 0;
    let inFlight = false;
    let polls = 0;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try { await pollOnce(); } finally { inFlight = false; }
    };
    const pollOnce = async () => {
      // Agent profile off: back off instead of a 502 every second.
      if (failures > 0 && failures % 10 !== 0) { failures += 1; return; }
      try {
        const since = liveSinceRef.current ?? 0;
        const listed = await apiJson<{
          events: LiveRequestEvent[]; latest: number; bootId?: string; capture?: CaptureStatus;
        }>(`/api/agent/preview-events?since=${since}`);
        if (cancelled) return;
        failures = 0;
        setLivePollError("");
        if (listed.capture) setCaptureStatus(listed.capture);
        // Sidecar restarted: revisions/ids reset. Keep the events
        // already held (bodies are evidence), offset new ids past
        // them, and refetch from revision 0 next poll.
        if (listed.bootId && liveBootRef.current && listed.bootId !== liveBootRef.current) {
          liveBootRef.current = listed.bootId;
          liveIdOffsetRef.current += 1_000_000;
          liveSinceRef.current = 0;
          return;
        }
        if (listed.bootId) liveBootRef.current = listed.bootId;
        setLiveEventsSeen((previous) => Math.max(previous, listed.latest));
        const baseline = liveSinceRef.current === null;
        liveSinceRef.current = listed.latest;
        const incoming = listed.events.map((event) => ({
          ...event, id: event.id + liveIdOffsetRef.current,
        }));
        if (incoming.length) {
          setCapturedEvents((previous) => mergeCapturedEvents(previous, incoming));
        }
        // Baseline does not skip: recent events and the latest error
        // light/annotate right away; only old history stays quiet.
        // Keep the process list fresh outside Build/Run too, so a
        // runner started before a Codecelot reload still auto-arms.
        polls += 1;
        if (polls % 5 === 1) {
          try {
            const listedProcesses = await apiJson<{ processes: AgentProcess[] }>(
              `/api/agent/process?project=${encodeURIComponent(project)}`,
            );
            if (!cancelled) setAgentProcesses(listedProcesses.processes);
          } catch { /* agent off; poll error above covers it */ }
        }
        // Baseline after reload: only recent events. An old 500 from
        // before a fix must not re-annotate or retrigger auto-fix.
        const fresh = baseline
          ? incoming.filter((event) => Date.now() - Date.parse(event.at) < 120_000)
          : incoming;
        if (fresh.length) applyLiveEvents(fresh);
      } catch (error) {
        failures += 1;
        if (!cancelled) setLivePollError(error instanceof Error ? error.message : "request failed");
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [project, applyLiveEvents]);

  // Auto-arm capture for running project ports. The runner being up
  // is the signal; the opt-in setting is the permission. Arming is
  // remembered sidecar-side and pushed to an already-open page by
  // its heartbeat, so order of opening things stops mattering.
  function runningCapturePorts(): number[] {
    const ports = new Set<number>();
    for (const entry of agentProcesses) {
      if (entry.status !== "running") continue;
      const config = runConfigs.find((candidate) =>
        candidate.kind === "package" && candidate.script === entry.script
        && candidate.dir === entry.dir && !entry.command);
      const manual = manualCommands.find((candidate) =>
        candidate.command === entry.command && candidate.dir === entry.dir);
      // Manual commands often have no URL: the port the server
      // printed in its logs is the address (same source the Agent
      // preview buttons use), or Ask/On never arm for them.
      const port = portFromUrl(config?.url ?? manual?.url ?? "") ?? portFromLogs(entry.logs);
      if (port) ports.add(port);
    }
    if (agentPreview) ports.add(agentPreview.port);
    const monitorPort = portFromUrl(monitorUrl);
    if (monitorPort && agentProcesses.some((entry) => entry.status === "running")) {
      ports.add(monitorPort);
    }
    return [...ports].sort((a, b) => a - b);
  }
  const runningCapturePortsKey = runningCapturePorts().join(",");
  // Starting or stopping the project (or switching project) clears a
  // manual Mock/Real pick back to Auto, so live data is never hidden
  // by a stale override from an earlier isolated chain run.
  useEffect(() => {
    setInputSourceOverride(null);
  }, [project, projectRunning]);
  // A preview of a stopped/crashed agent process is not "project
  // running": once no agent process runs, drop the stale preview so
  // Auto falls back to Mock instead of sticking on Real.
  useEffect(() => {
    if (agentPreview && !agentProcesses.some((entry) => entry.status === "running")) {
      setAgentPreview(null);
    }
  }, [agentPreview, agentProcesses]);
  useEffect(() => {
    if (!project || !runningCapturePortsKey) {
      // App stopped: the next run asks again in Ask mode.
      if (captureAskDecision.key) setCaptureAskDecision({ key: "", approved: false });
      return;
    }
    const ports = runningCapturePortsKey.split(",").map(Number);
    const runKey = `${project}:${runningCapturePortsKey}`;
    void (async () => {
      // Ask mode: confirm once per running app before monitoring
      // arms. The prompt guard stops effect reruns stacking modals
      // while the first answer is still pending.
      let capture = settings.automation.captureBodies === "on"
        || (settings.automation.captureBodies === "ask"
          && captureAskDecision.key === runKey && captureAskDecision.approved);
      if (settings.automation.captureBodies === "ask" && captureAskDecision.key !== runKey) {
        if (captureAskPromptRef.current === runKey) return;
        captureAskPromptRef.current = runKey;
        const approved = await askYesNo(
          "Live network monitoring?",
          `Monitor live network traffic for the app on port ${ports.join(", ")}? Request/response bodies and headers stay in memory only; cookie/auth values are redacted.`,
        );
        captureAskPromptRef.current = "";
        setCaptureAskDecision({ key: runKey, approved });
        capture = approved;
      }
      // Self-heal: captureStatus polls every second, so a port the
      // sidecar reports disarmed (old preview window reload, sidecar
      // restart) re-arms instead of sticking at "capture starting".
      // When status already matches, skip the POST.
      const statusMatches = captureStatus !== null && ports.every((port) =>
        captureStatus.ports.find((entry) => entry.port === port)?.capture === capture);
      if (statusMatches) return;
      try {
        const result = await apiJson<{ capture: CaptureStatus }>("/api/agent/capture/arm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ports, capture }),
        });
        setCaptureStatus(result.capture);
      } catch {
        // Agent profile off: the poll error already says so plainly.
      }
    })();
  }, [project, runningCapturePortsKey, effectiveCaptureBodies, settings.automation.captureBodies, captureAskDecision.key, captureStatus]);

  useEffect(() => {
    const fresh: LiveRequestEvent[] = [];
    for (const entry of agentProcesses) {
      for (const event of parseLogRequestEvents(entry.logs, entry.id)) {
        if (seenLogEventsRef.current.has(event.id)) continue;
        seenLogEventsRef.current.add(event.id);
        fresh.push(event);
      }
    }
    // First sight of a process backlog should not flash history.
    if (fresh.length > 0 && seenLogEventsRef.current.size > fresh.length) applyLiveEvents(fresh);
  }, [agentProcesses, applyLiveEvents]);

  const connections = useMemo(() => {
    const testRows = [];
    for (const { file } of allBlocksByFile) {
      if (!isTestFile(file)) continue;
      const tested = [...new Set(collectedTests.filter((test) => test.file === file).map((test) => test.blockName).filter(Boolean))];
      for (const name of tested) {
        // Wire target is the file defining the tested block, so the
        // magenta test wire can run between the two tree rows.
        const defining = allBlocksByFile.find((entry) =>
          !isTestFile(entry.file) && entry.blocks.some((block) => block.name === name));
        testRows.push({
          key: `test-${file}-${name}`,
          kind: "test" as const,
          label: `${file} → tests ${name}`,
          fromFile: file,
          toFile: defining?.file ?? "",
          blockName: name,
        });
      }
    }
    return buildConnections(treeSourceFiles, languageConfigs, testRows);
  }, [allBlocksByFile, treeSourceFiles, languageConfigs, collectedTests]);
  const relationships = connections.rows;

  const writeProjectFile = async (path: string, text: string) => {
    await apiJson(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`, { method: "PUT", body: text });
    await loadProjectFiles(project);
    if (path === currentFile) {
      setFileText(text);
      if (!isDirty) { setEditorText(text); setSavedEditorText(text); }
    }
  };

  // addBundledSkillCopy writes an editable copy of one bundled
  // skill (CODECELOT.md, RULE.md, TDD.md, or TEACHER.md) into the project. The bundled
  // entry stays listed beside it; the copy takes over loading, so
  // only one version of that skill is ever sent to chat.
  const addBundledSkillCopy = async (path: string) => {
    if (!project) return;
    const copy = skillFiles.find((file) => file.copy && file.path === path);
    if (copy) {
      setSkillAddOpen(false);
      await openSkillDraft(copy);
      return;
    }
    try {
      const bundled = skillFiles.find((file) => file.bundled && file.path === path);
      const body = await apiJson<{ content: string }>(
        `/api/skills/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}&id=${encodeURIComponent(bundled?.id ?? `bundled:${path}`)}`,
      );
      await apiJson<{ skills: unknown }>("/api/skills/file", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, path, content: body.content, createOnly: true }),
      });
      const enabledBody = await apiJson<{ skills: unknown }>("/api/skills/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, path, id: path, enabled: true }),
      });
      setSkillFiles(normalizeSkillFiles(enabledBody.skills));
      setSkillAddOpen(false);
      await loadProjectFiles(project);
      await openSkillDraft({ id: path, path });
      log(`Wrote a copy to ${path} in the project. The copy now loads instead of the bundled skill.`);
    } catch (error) {
      log(error instanceof Error ? error.message : "could not write the bundled skill copy");
    }
  };

  const toggleExport = async (filePath: string, block: CodeBlock) => {
    const file = treeSourceFiles.find((entry) => entry.path === filePath);
    if (!file) return;
    let next = file.text;
    if (block.exported) {
      next = next.replace(new RegExp(`export\\s*\\{([^}]*)\\}\\s*;?`), (whole, inner: string) => {
        const names = inner.split(",").map((part) => part.trim()).filter((part) => part && part.split(/\s+as\s+/)[0].trim() !== block.name);
        return names.length ? `export { ${names.join(", ")} };` : "";
      });
      next = next.replace(new RegExp(`^export\\s+(?=(?:async\\s+)?function\\s+${block.name}\\b|class\\s+${block.name}\\b|(?:const|let|var)\\s+${block.name}\\b)`, "m"), "");
    } else {
      const listMatch = next.match(/export\s*\{([^}]*)\}\s*;?/);
      if (listMatch) {
        const names = listMatch[1].split(",").map((part) => part.trim()).filter(Boolean);
        next = next.replace(listMatch[0], `export { ${[...names, block.name].join(", ")} };`);
      } else {
        next = appendCodeToFile(next, `export { ${block.name} };`);
      }
    }
    await writeProjectFile(filePath, next);
    log(block.exported ? `${block.name} is no longer exported from ${filePath}.` : `${block.name} exported from ${filePath}.`);
  };

  const relativeImportPath = (fromFile: string, toFile: string) => {
    const fromParts = fromFile.split("/").slice(0, -1);
    const toParts = toFile.split("/");
    let common = 0;
    while (common < fromParts.length && fromParts[common] === toParts[common]) common += 1;
    const ups = fromParts.length - common;
    const rest = toParts.slice(common).join("/");
    return ups > 0 ? `${"../".repeat(ups)}${rest}` : `./${rest}`;
  };

  const importBlock = async (sourceFile: string, block: CodeBlock) => {
    if (!currentFile || currentFile === sourceFile) return;
    const file = treeSourceFiles.find((entry) => entry.path === currentFile);
    if (!file) return;
    if (parseBlocks(file.text, file.path).some((entry) => entry.kind === "import" && entry.members.includes(block.name))) {
      log(`${block.name} is already imported in ${currentFile}.`);
      return;
    }
    const statement = `import { ${block.name} } from "${relativeImportPath(currentFile, sourceFile)}";`;
    await writeProjectFile(currentFile, insertImportStatement(file.text, statement));
    log(`Imported ${block.name} into ${currentFile}.`);
  };

  const createBlockFromForm = async () => {
    if (!newBlockForm || !currentFile) return;
    const name = newBlockForm.name.trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) { log("Block name must be a valid identifier."); return; }
    if (blocks.some((block) => block.name === name)) { log(`A block named ${name} already exists in ${currentFile}.`); return; }
    const inputs = newBlockForm.inputs.trim() || "input";
    const code =
      newBlockForm.kind === "class"
        ? `class ${name} {\n\tconstructor(${inputs}) {\n\t\tthis.${inputs.split(",")[0].trim().split("=")[0].trim()} = ${inputs.split(",")[0].trim().split("=")[0].trim()};\n\t}\n\tdescribe() {\n\t\treturn "${name}";\n\t}\n}\n`
        : newBlockForm.kind === "data"
          ? `const ${name} = null;\n`
          : `function ${name}(${inputs}) {\n\treturn { ${newBlockForm.outputs.trim() || "result"}: null };\n}\n`;
    const file = projectFiles.find((entry) => entry.path === currentFile);
    const base = file?.text ?? fileText;
    await writeProjectFile(currentFile, appendCodeToFile(base, code));
    const key = metaKey(currentFile, name);
    await saveMetadata({
      ...metadata,
      blocks: { ...metadata.blocks, [key]: { ...metadata.blocks[key], description: newBlockForm.description, inputs: newBlockForm.inputs, outputs: newBlockForm.outputs } },
    });
    setNewBlockForm(null);
    log(`New code block ${name} added to ${currentFile}.`);
  };

  const createGroup = async () => {
    const members = selectedBlock ? [selectedBlock.name] : blocks.filter((block) => block.kind !== "import").map((block) => block.name);
    if (members.length === 0) { log("No blocks to group in this file yet."); return; }
    const colors = ["#8b7cf6", "#57c98a", "#e0a83e", "#d657c8", "#5aa9e6"];
    const group: VisualGroup = {
      id: `group-${Date.now()}`,
      name: `Group ${metadata.groups.length + 1}`,
      color: colors[metadata.groups.length % colors.length],
      file: currentFile,
      members,
    };
    await saveMetadata({ ...metadata, groups: [...metadata.groups, group] });
    setSelectedGroupId(group.id);
    log(`Visual group created around ${members.join(", ")}. Drag its header to move the blocks.`);
  };

  const updateGroup = async (group: VisualGroup) => {
    await saveMetadata({ ...metadata, groups: metadata.groups.map((entry) => (entry.id === group.id ? group : entry)) });
  };

  const renameSelectedBlock = async (newName: string) => {
    if (!selectedBlock || !/^[A-Za-z_$][\w$]*$/.test(newName) || newName === selectedBlock.name) return;
    const renamedCode = selectedBlock.code.replace(new RegExp(`\\b${selectedBlock.name}\\b`), newName);
    const next = fileText.slice(0, selectedBlock.startOffset) + renamedCode + fileText.slice(selectedBlock.endOffset);
    await writeProjectFile(currentFile, next);
    const oldKey = metaKey(currentFile, selectedBlock.name);
    const nextBlocks = { ...metadata.blocks, [metaKey(currentFile, newName)]: metadata.blocks[oldKey] ?? {} };
    delete nextBlocks[oldKey];
    await saveMetadata({ ...metadata, blocks: nextBlocks });
    setSelectedBlockId("");
    showWholeFile();
    log(`Renamed ${selectedBlock.name} to ${newName}. Call sites were not changed.`);
  };

  const moveSelectedBlock = async (targetFile: string) => {
    if (!selectedBlock || !targetFile || targetFile === currentFile) return;
    const target = projectFiles.find((entry) => entry.path === targetFile);
    if (!target) return;
    await writeProjectFile(targetFile, appendCodeToFile(target.text, selectedBlock.code));
    const remaining = (fileText.slice(0, selectedBlock.startOffset) + fileText.slice(selectedBlock.endOffset)).replace(/\n{3,}/g, "\n\n");
    await writeProjectFile(currentFile, remaining);
    setSelectedBlockId("");
    log(`Moved ${selectedBlock.name} to ${targetFile}.`);
  };

  const assignSelectedToGroup = async (groupId: string) => {
    if (!selectedBlock) return;
    const groups = metadata.groups.map((group) => ({
      ...group,
      members: group.id === groupId
        ? [...new Set([...group.members, selectedBlock.name])]
        : group.file === currentFile
          ? group.members.filter((member) => member !== selectedBlock.name)
          : group.members,
    }));
    await saveMetadata({ ...metadata, groups });
  };

  const draftBox = (kind: "node" | "test" | "rule", label: string, placeholder: string) => (
    <div className="draftBox">
      <div className="panelHeading"><span>{label}</span><span className="lightbulb" title="Ask your agent to draft this. It arrives as a proposal in Chat; nothing is applied until you accept."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></div>
      <textarea
        value={draftInputs[kind] ?? ""}
        placeholder={`${placeholder}. Enter sends, Shift+Enter adds a line.`}
        onChange={(event) => setDraftInputs({ ...draftInputs, [kind]: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (!chatBusy && (draftInputs[kind] ?? "").trim()) draftRequest(kind);
          }
        }}
      />
      <button type="button" disabled={chatBusy || !(draftInputs[kind] ?? "").trim()} onClick={() => draftRequest(kind)}>
        {chatBusy ? <span className="spinner" /> : <i className="fa-solid fa-wand-magic-sparkles" aria-hidden="true" />} Draft with agent
      </button>
    </div>
  );

  const slotTrack = (slot: SlotId) => {
    const occupant = occupantOf(layout, slot);
    if (!occupant) return "0px";
    return layout.collapsed[occupant] ? "44px" : `${layout.sizes[slot]}px`;
  };
  const slotResizeHandle = (view: ViewId) => {
    const slot = layout.slots[view];
    if (singleView || !slot || slot === "centre" || layout.collapsed[view]) return null;
    return (
      <div
        className={`slotResizeHandle slotResize-${slot}`}
        title={`Drag to resize the ${slotLabels[slot].toLowerCase()}`}
        onPointerDown={(event) => {
          dragRef.current = { kind: "slotResize", slot, startX: event.clientX, startY: event.clientY, originSize: layout.sizes[slot] };
        }}
      />
    );
  };
  const viewVisible = (view: ViewId) => singleView ? singleView === view : layout.slots[view] !== null;


  // Performance rows drive the panel table and the graph heat view.
  const perfRows = summarizePerformance(metadata.performance);
  const perfRowByKey = new Map(perfRows.map((row) => [row.key, row]));
  const lastPerfRun = metadata.performance.runs[metadata.performance.runs.length - 1];
  const toggleHeatView = () => {
    setHeatView((previous) => {
      try { localStorage.setItem("codecelot.heatView", previous ? "off" : "on"); } catch { /* convenience only */ }
      return !previous;
    });
  };
  // updateBudget saves one budget limit; empty or invalid clears it.
  const updateBudget = (key: string, field: keyof PerfBudget, text: string) => {
    const value = Number(text);
    const budget: PerfBudget = { ...(metadata.performance.budgets[key] ?? {}) };
    if (text.trim() && Number.isFinite(value) && value > 0) {
      budget[field] = field === "maxCalls" ? Math.round(value) : value;
    } else {
      delete budget[field];
    }
    const budgets = { ...metadata.performance.budgets };
    if (Object.keys(budget).length) budgets[key] = budget;
    else delete budgets[key];
    void saveMetadata({ ...metadata, performance: { ...metadata.performance, budgets } });
  };

  const inspector = (
    <aside
      className={`inspector slot-${toolsSlot}${toolsCollapsed ? " collapsed" : ""}`}
      style={singleView ? undefined : { gridArea: layout.slots.tools ?? undefined }}
      aria-label="Tool view"
    >
      {slotResizeHandle("tools")}
      <nav className="inspectorTabs" aria-label="Tool view tabs">
        {inspectorTabs.map((tab) => (
          <button
            key={tab}
            type="button"
            title={`${tabLabels[tab]} — ${tabHelp[tab]}`}
            aria-label={tabLabels[tab]}
            aria-pressed={tab === activeTab && !toolsCollapsed}
            className={tab === activeTab && !toolsCollapsed ? "inspectorTabButton active" : "inspectorTabButton"}
            style={{ "--tabColor": tabColors[tab] } as React.CSSProperties}
            onClick={() => {
              setActiveTab(tab);
              setViewCollapsed("tools", false);
              if (tab === "Chat with your agent") void refreshCheckpoints();
            }}
          >
            {tab === "Preview" ? (
              <span className="debuggerTabIcon" aria-hidden="true">
                <i className="fa-solid fa-bug" />
                <i className="fa-solid fa-play debuggerTabPlay" />
              </span>
            ) : (
              <i className={`fa-solid ${tabIcons[tab]}`} aria-hidden="true" />
            )}
          </button>
        ))}
        <span className="inspectorTabsSpacer" />
        {popOutButton("tools", "the Tool view")}
        {collapseButton("tools")}
      </nav>
      {toolsCollapsed ? null : (
        <div
          className="inspectorMain"
          data-tab={activeTab}
          style={{ "--tabColor": tabColors[activeTab] } as React.CSSProperties}
        >
          <div className="inspectorBody">
            {activeTab === "Project" ? (
              <>
                <div className="panelHeading projectHeading stickyPanelHeader">
                  <span>Project</span>
                  <span className="lightbulb" title={tabHelp.Project}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  <span className="projectName">{project || "—"}</span>
                </div>
                <div className="relationshipLegend" title="Wires in the tree connect importing files to the files they take from: cyan import, gold re-export, magenta tests. They hide when the panel is too slim; the count badges stay. Gold arrow on a block: exported from this file.">
                  <span className="legendExport">● exported</span>
                  <span className="legendImport">● imports</span>
                  <span className="legendTest">● tests</span>
                </div>
                <div className="treeActions treeActionsTop">
                  <button type="button" disabled={!project} onClick={() => setNewEntryKind(newEntryKind === "file" ? "" : "file")}><i className="fa-solid fa-file-circle-plus treeIconFile" aria-hidden="true" /> New file</button>
                  <button type="button" disabled={!project} onClick={() => setNewEntryKind(newEntryKind === "folder" ? "" : "folder")}><i className="fa-solid fa-folder-plus treeIconFolder" aria-hidden="true" /> New folder</button>
                  <span className="treeActionsSpacer" />
                  <button type="button" className="iconButton" title="Expand all folders and files" disabled={!project} onClick={() => setTreeExpansion(setAllTreePathsExpanded(expandableTreePaths(visibleEntries), true))}><i className="fa-solid fa-angles-down" aria-hidden="true" /></button>
                  <button type="button" className="iconButton" title="Collapse all folders and files" disabled={!project} onClick={() => setTreeExpansion(setAllTreePathsExpanded(expandableTreePaths(visibleEntries), false))}><i className="fa-solid fa-angles-up" aria-hidden="true" /></button>
                  <button type="button" className="iconButton" title="Delete the selected file or folder" disabled={!selectedTreePath} onClick={() => void deleteTreeEntry()}><i className="fa-solid fa-trash" aria-hidden="true" /></button>
                </div>
                {newEntryKind ? (
                  <div className="entryForm">
                    <input
                      autoFocus
                      value={newEntryPath}
                      placeholder={newEntryKind === "file" ? "path/to/file.js" : "path/to/folder"}
                      onChange={(event) => setNewEntryPath(event.target.value)}
                      onKeyDown={(event) => { if (event.key === "Enter") void createEntry(); }}
                    />
                    <button type="button" onClick={() => void createEntry()}>Create {newEntryKind}</button>
                  </div>
                ) : null}
                <input
                  className="treeSearch"
                  value={treeSearch}
                  placeholder="Filter folders, files, nodes and tests…"
                  onChange={(event) => setTreeSearch(event.target.value)}
                />
                <div className="projectTreeWrap">
                  {dragTreePath ? (
                    <div
                      className={dropTreePath === "" ? "treeRootDrop dropTarget" : "treeRootDrop"}
                      onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; setDropTreePath(""); }}
                      onDragLeave={() => setDropTreePath(null)}
                      onDrop={(event) => { event.preventDefault(); void moveTreeEntry(event.dataTransfer.getData("text/plain") || dragTreePath, ""); }}
                    >
                      <i className="fa-solid fa-folder-open treeIconFolder" aria-hidden="true" /> Drop here for project root
                    </div>
                  ) : null}
                  <ul className="tree">
                    {tree.map((node) => (
                      <TreeRow
                        key={node.path}
                        node={node}
                        depth={0}
                        selectedPath={selectedTreePath}
                        currentFile={currentFile}
                        search={treeSearch.trim().toLowerCase()}
                        blocksByFile={allBlocksByFile}
                        connectionsByFile={connections.byFile}
                        testCounts={testCounts}
                        treeExpansion={treeExpansion}
                        onTogglePath={(path, fallback) => setTreeExpansion((previous) => toggleTreePath(previous, path, fallback))}
                        onOpenFile={(path, pin) => { setSelectedTreePath(path); void openFile(project, path, pin ? "pin" : "preview").catch((error) => log(String(error))); }}
                        onSelectFolder={setSelectedTreePath}
                        onOpenBlock={(file, block) => {
                          setSelectedTreePath(file);
                          void openFile(project, file, "preview").then(() => {
                            const opened = parseBlocks(treeSourceFiles.find((entry) => entry.path === file)?.text ?? "", file).find((entry) => entry.name === block.name);
                            if (opened) selectBlock(opened);
                          }).catch((error) => log(String(error)));
                        }}
                        onToggleExport={(file, block) => void toggleExport(file, block)}
                        onImportBlock={(file, block) => void importBlock(file, block)}
                        dragPath={dragTreePath}
                        dropPath={dropTreePath}
                        onDragStart={setDragTreePath}
                        onDragEnd={() => { setDragTreePath(""); setDropTreePath(null); }}
                        onDropTarget={setDropTreePath}
                        onDrop={(source, target) => void moveTreeEntry(source, target)}
                      />
                    ))}
                  </ul>
                  <TreeWires
                    rows={relationships}
                    currentFile={currentFile}
                    onOpenFile={(path) => {
                      setSelectedTreePath(path);
                      void openFile(project, path, "preview").catch((error) => log(String(error)));
                    }}
                  />
                  {relationships.length === 0 ? (
                    <p className="panelText relationshipEmpty">No import or export connections found in this project's source files yet.</p>
                  ) : null}
                </div>
                {newBlockForm ? (
                  <div className="properties newBlockForm">
                    <div className="panelHeading"><span>New code block</span><span className="lightbulb" title="Creates a real block in the open file. Draft a new component below asks your agent instead."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></div>
                    <label>
                      Kind
                      <select value={newBlockForm.kind} onChange={(event) => setNewBlockForm({ ...newBlockForm, kind: event.target.value as typeof newBlockForm.kind })}>
                        <option value="function">function</option>
                        <option value="data">data</option>
                        <option value="class">class</option>
                      </select>
                    </label>
                    <label>
                      {newBlockForm.kind === "data" ? "Variable name" : newBlockForm.kind === "class" ? "Class name" : "Function name"}
                      <input value={newBlockForm.name} placeholder="newBlock" onChange={(event) => setNewBlockForm({ ...newBlockForm, name: event.target.value })} />
                    </label>
                    <label>
                      Description
                      <textarea value={newBlockForm.description} placeholder="Describe what this block of code does in plain language" onChange={(event) => setNewBlockForm({ ...newBlockForm, description: event.target.value })} />
                    </label>
                    <label>Inputs<input value={newBlockForm.inputs} placeholder="input" onChange={(event) => setNewBlockForm({ ...newBlockForm, inputs: event.target.value })} /></label>
                    <label>Outputs<input value={newBlockForm.outputs} placeholder="result" onChange={(event) => setNewBlockForm({ ...newBlockForm, outputs: event.target.value })} /></label>
                    <div className="panelActions">
                      <button type="button" disabled={!currentFile || !newBlockForm.name.trim()} onClick={() => void createBlockFromForm()}>Create block</button>
                      <button type="button" onClick={() => setNewBlockForm(null)}>Cancel</button>
                    </div>
                  </div>
                ) : null}
                {metadata.groups.filter((group) => group.file === currentFile).map((group) => (
                  <div key={group.id} className="properties groupEditor">
                    <div className="panelHeading">
                      <span style={{ color: group.color }}>▦ {group.name}</span>
                      <button type="button" className="iconButton" title="Remove this visual group. Blocks stay." onClick={() => void saveMetadata({ ...metadata, groups: metadata.groups.filter((entry) => entry.id !== group.id) })}>×</button>
                    </div>
                    <label>Name<input value={group.name} onChange={(event) => void updateGroup({ ...group, name: event.target.value })} /></label>
                    <label>Colour<input type="color" value={group.color} onChange={(event) => void updateGroup({ ...group, color: event.target.value })} /></label>
                    <p className="panelText">Members: {group.members.join(", ") || "none"}. Drag the group header in the graph to move them together.</p>
                  </div>
                ))}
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
                    <label>
                      Rename block
                      <span className="inlineRow">
                        <input id="renameBlockInput" defaultValue={selectedBlock.name} key={selectedBlock.id} />
                        <button type="button" onClick={() => void renameSelectedBlock((document.getElementById("renameBlockInput") as HTMLInputElement | null)?.value.trim() ?? "")}>Rename</button>
                      </span>
                    </label>
                    <label>
                      Kind
                      <select value={selectedBlock.kind} disabled title="Kind follows the code. Rewrite the declaration to change it.">
                        <option value="function">function</option>
                        <option value="data">data</option>
                        <option value="class">class</option>
                        <option value="import">import</option>
                      </select>
                    </label>
                    <label>
                      Move to file
                      <select value="" onChange={(event) => void moveSelectedBlock(event.target.value)}>
                        <option value="">Choose a file…</option>
                        {allFiles.filter((entry) => entry.path !== currentFile && !isTestFile(entry.path)).map((entry) => (
                          <option key={entry.path} value={entry.path}>{entry.path}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Visual group
                      <select
                        value={metadata.groups.find((group) => group.file === currentFile && group.members.includes(selectedBlock.name))?.id ?? ""}
                        onChange={(event) => void assignSelectedToGroup(event.target.value)}
                      >
                        <option value="">No group</option>
                        {metadata.groups.filter((group) => group.file === currentFile).map((group) => (
                          <option key={group.id} value={group.id}>{group.name}</option>
                        ))}
                      </select>
                    </label>
                    {selectedBlock.kind === "class" ? (
                      <button type="button" onClick={() => setClassInside(selectedBlock.name)}>Open class inside</button>
                    ) : null}
                  </div>
                ) : (
                  <p className="panelText">Select a block in the graph to edit its description and ports.</p>
                )}
                {draftBox("node", "Draft a new component", "Describe the component: function, data, class, UI, API, file, or system")}
              </>
            ) : activeTab === "Unit tests" ? (
              <div className="testPanel">
                <div className="panelHeading stickyPanelHeader">
                  <span>Unit tests</span>
                  <span className="lightbulb" title={tabHelp["Unit tests"]}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                </div>
                <p className="panelText">
                  {nativeSuites.length
                    ? `Project test suite detected (${nativeSuites[0].label}); Run file / Run all use it. Codecelot spec cards are fallback.`
                    : scopeName ? `Tests for ${scopeName}` : `Tests for ${currentFile || "this file"} · ${matchingTestPath}`}
                </p>
                <div className="panelActions testRunActions">
                  <button type="button" className="magentaButton" disabled={Boolean(busy) || selectedTests.length === 0} title={scopeName ? `Run tests for ${scopeName}` : "Select a block first"} onClick={() => void runTestsScope("selected")}>
                    {busy === "Running unit tests" ? <span className="spinner" /> : <i className="fa-solid fa-flask" aria-hidden="true" />} Run selected
                  </button>
                  <button type="button" className="magentaButton" disabled={Boolean(busy) || (fileTests.length === 0 && nativeSuites.length === 0)} onClick={() => void runTestsScope("file")}>
                    Run file
                  </button>
                  <button type="button" className="magentaButton" disabled={Boolean(busy) || (collectedTests.length === 0 && nativeSuites.length === 0)} onClick={() => void runTestsScope("all")}>
                    Run all
                  </button>
                  <button type="button" disabled={Boolean(busy) || !currentFile} title={scopeName ? `Add a test card for ${scopeName}` : "Select a block first"} onClick={() => void addTestAction()}>
                    <i className="fa-solid fa-plus" aria-hidden="true" /> Add test
                  </button>
                </div>
                {testRunNote ? <p className="panelText" role="status">{testRunNote}</p> : null}
                {nativeSuites.length === 0 ? <div className="selectedSpecSection">
                  {!scopeName ? (
                    <p className="panelText">Select a block in the graph to see its test cards here.</p>
                  ) : selectedSpecs.length === 0 ? (
                    <p className="panelText">No spec tests for {scopeName} yet. Add test creates a card.</p>
                  ) : selectedSpecs.map((spec) => {
                    const draft = specDraft(spec);
                    return (
                      <div key={specKey(spec)} className="specCard">
                        <div className="specCardHeader">
                          <input
                            className="specCardTitle"
                            value={draft.title}
                            aria-label={`Test title for ${spec.blockName}`}
                            onChange={(event) => updateSpecDraft(spec, { title: event.target.value })}
                            onBlur={() => void saveSpecCard(spec)}
                          />
                          <button type="button" className="specDeleteButton" disabled={Boolean(busy)} onClick={() => void deleteSpecCard(spec)}>
                            Delete
                          </button>
                        </div>
                        <label>
                          Input (JSON)
                          <textarea
                            className="specCardJson"
                            rows={4}
                            spellCheck={false}
                            value={draft.inputText}
                            onChange={(event) => updateSpecDraft(spec, { inputText: event.target.value })}
                            onBlur={() => void saveSpecCard(spec)}
                          />
                        </label>
                        <label>
                          Expected output (JSON)
                          <textarea
                            className="specCardJson"
                            rows={4}
                            spellCheck={false}
                            value={draft.expectedText}
                            onChange={(event) => updateSpecDraft(spec, { expectedText: event.target.value })}
                            onBlur={() => void saveSpecCard(spec)}
                          />
                        </label>
                        {spec.expectedError ? <p className="panelText">Also expects an error containing “{spec.expectedError}” until Expected output is edited.</p> : null}
                        {draft.error ? <p className="errorText">{draft.error}</p> : null}
                        <p className="testFileLabel">{spec.file}</p>
                      </div>
                    );
                  })}
                </div> : null}
                {nativeSuites.length === 0 ? <p className="panelText testSummary">
                  {visibleTests.length} shown · {fileTests.length} in file · {collectedTests.length} in project
                  {testResults.length ? ` · ${testResults.filter((result) => result.ok).length}/${testResults.length} passed` : " · not run yet"}
                </p> : null}
                {nativeSuites.length === 0 && visibleTests.length === 0 ? <p className="panelText">No tests yet. Add one, or write test(...) in {matchingTestPath}.</p> : null}
                {groupedVisibleTests.map(([group, tests]) => (
                  <div key={group} className="testGroup">
                    <div className="testGroupHeading">
                      <i className="fa-solid fa-flask" aria-hidden="true" />
                      <span>{group}</span>
                      <span className="testCountBadge">{tests.length} {tests.length === 1 ? "test" : "tests"}</span>
                    </div>
                    <ul className="resultList">
                      {tests.map((test, index) => {
                        const result = testResults.find(
                          (entry) => entry.test.file === test.file && entry.test.description === test.description && entry.test.blockName === test.blockName,
                        );
                        return (
                          <li key={`${test.file}-${index}`} className={result ? (result.ok ? "resultOk" : "resultBad") : ""}>
                            <span>
                              <i className={`fa-solid ${result ? (result.ok ? "fa-circle-check" : "fa-circle-xmark") : "fa-circle"}`} aria-hidden="true" />{" "}
                              {test.description}
                              {result ? <span className="testDuration"> {result.durationMs.toFixed(1)} ms</span> : null}
                            </span>
                            <span className="testFileLabel">{test.file}</span>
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
                ))}
                <div className="nativeSuiteSection">
                  <div className="panelHeading">
                    <span>Native test suite</span>
                    <span className="lightbulb" title="Your project's own test runner, detected from its files. Runs in the agent container; the choice is saved in the project and shared with the agent. Custom commands run as words, no shell pipes."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  </div>
                  <div className="panelActions">
                    <select
                      aria-label="Native test suite"
                      value={nativeChoice.suiteId === "custom" ? "custom"
                        : (nativeSuites.find((suite) => suite.id === nativeChoice.suiteId)?.id ?? nativeSuites[0]?.id ?? "custom")}
                      onChange={(event) => void saveNativeChoice({ ...nativeChoice, suiteId: event.target.value })}
                    >
                      {nativeSuites.map((suite) => (
                        <option key={suite.id} value={suite.id} title={suite.evidence}>
                          {suite.label} — {suite.command.join(" ")}
                        </option>
                      ))}
                      <option value="custom">Custom command</option>
                    </select>
                    <button
                      type="button"
                      className="magentaButton"
                      disabled={Boolean(busy) || !project}
                      onClick={() => void runNativeSuite().catch(() => {})}
                    >
                      {busy === "Running native tests" ? <span className="spinner" /> : <i className="fa-solid fa-play" aria-hidden="true" />} Run suite
                    </button>
                  </div>
                  {nativeChoice.suiteId === "custom" || nativeSuites.length === 0 ? (
                    <div className="nativeCustomRow">
                      <input
                        value={nativeChoice.customCommand}
                        placeholder="npm test"
                        aria-label="Custom test command"
                        spellCheck={false}
                        onChange={(event) => setNativeChoice({ ...nativeChoice, suiteId: "custom", customCommand: event.target.value })}
                        onBlur={() => void saveNativeChoice({ ...nativeChoice, suiteId: "custom" })}
                      />
                      <input
                        value={nativeChoice.customDir}
                        placeholder="folder (root)"
                        aria-label="Custom test folder"
                        spellCheck={false}
                        onChange={(event) => setNativeChoice({ ...nativeChoice, suiteId: "custom", customDir: event.target.value })}
                        onBlur={() => void saveNativeChoice({ ...nativeChoice, suiteId: "custom" })}
                      />
                    </div>
                  ) : null}
                  {busy === "Running native tests" ? (
                    <p className="panelText"><span className="spinner" /> Running in the agent container… Angular/Karma suites can take a minute on first build. Output appears below and in the console when the run finishes.</p>
                  ) : null}
                  {nativeError ? <p className="errorText">{nativeError}</p> : null}
                  {nativeResult ? (
                    <div className={nativeResult.status === "passed" ? "nativeResultOk" : "nativeResultBad"}>
                      <p className="panelText">
                        <i className={`fa-solid ${nativeResult.status === "passed" ? "fa-circle-check" : "fa-circle-xmark"}`} aria-hidden="true" />{" "}
                        {nativeResult.summary}
                        {nativeResult.durationMs !== null ? ` · ${(nativeResult.durationMs / 1000).toFixed(1)}s` : ""}
                      </p>
                      {nativeResult.failures.length ? (
                        <ul className="resultList">
                          {nativeResult.failures.slice(0, 20).map((failure, index) => (
                            <li key={index} className="resultBad">
                              <span><i className="fa-solid fa-circle-xmark" aria-hidden="true" /> {failure.name}</span>
                              {failure.detail ? <p className="errorText">{failure.detail}</p> : null}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {nativeResult.reason && nativeResult.status !== "passed" ? (
                        <p className="errorText">{nativeResult.reason}</p>
                      ) : null}
                      <details open={nativeResult.status !== "passed"}>
                        <summary>Output</summary>
                        <pre className="stackTrace">{nativeResult.outputTail || "(no output)"}</pre>
                      </details>
                    </div>
                  ) : null}
                </div>
                {draftBox("test", "Draft a new unit test", "Describe what the test should check")}
              </div>
            ) : activeTab === "Rules" ? (
              <div>
                <div className="panelHeading stickyPanelHeader">
                  <span>{scopeName ? `Rules · ${scopeName}` : "Project rules"}</span>
                  <span className="lightbulb" title={tabHelp.Rules}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                </div>
                <p className="panelText">Create global rules that your project code must follow. Breaking these logic rules prevents code compilation and execution when applicable. Note that a poorly defined rule can still cause false positives or let some errors slip through.</p>
                {ruleDraft.map((rule, index) => {
                  const expanded = expandedRules.has(index);
                  const enabled = rule.enabled !== false;
                  const ruleIssues = validateRuleDefinition(rule, {
                    scope: scopeName ? "block" : "project",
                    blockName: scopeName || undefined,
                    blockInputs: scopeName
                      ? (selectedMemberBlock?.inputs ?? selectedBlock?.inputs ?? [])
                      : undefined,
                    fileLanguage: scopeName ? ruleLanguageForPath(currentFile) : null,
                  });
                  const ruleErrors = ruleValidationErrors(ruleIssues);
                  return (
                  <div key={index} className={`ruleCard${enabled ? "" : " ruleCardOff"}`}>
                    <div className="ruleCardHeader">
                      <button
                        type="button"
                        className="ruleCardTitle"
                        aria-expanded={expanded}
                        title={expanded ? "Collapse this rule" : "Expand to edit this rule"}
                        onClick={() => setExpandedRules(new Set(
                          expanded
                            ? [...expandedRules].filter((at) => at !== index)
                            : [...expandedRules, index],
                        ))}
                      >
                        <i className={`fa-solid fa-chevron-${expanded ? "down" : "right"}`} aria-hidden="true" />
                        <span>{rule.text.trim() || "Untitled rule"}</span>
                        {!enabled ? <span className="ruleOffLabel">off</span> : null}
                        {ruleErrors.length ? (
                          <span className="ruleIssueLabel" title="This rule definition needs fixing before checking can run. Expand the card for plain fixes.">
                            {ruleErrors.length} definition error{ruleErrors.length === 1 ? "" : "s"}
                          </span>
                        ) : ruleIssues.length ? (
                          <span className="ruleWarningLabel" title="This rule can be checked, but its definition may be imprecise. Expand the card for details.">
                            {ruleIssues.length} warning{ruleIssues.length === 1 ? "" : "s"}
                          </span>
                        ) : null}
                      </button>
                      <label
                        className="switchControl"
                        title={enabled
                          ? "Rule is on. Switch off to skip it when checking (it stays saved)."
                          : "Rule is off and skipped when checking. Switch on to run it again."}
                      >
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label={`${enabled ? "Disable" : "Enable"} rule ${rule.text.trim() || "untitled"}`}
                          checked={enabled}
                          onChange={(event) => void toggleRule(index, event.target.checked)}
                        />
                        <span className="switchTrack" aria-hidden="true" />
                      </label>
                    </div>
                    {expanded ? (
                    <div className="ruleCardBody">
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
                        <option value="contract-generated">contract, generated cases</option>
                        <option value="contract-bounded">contract, bounded exhaustive</option>
                        <option value="contract-proof">contract, proof (Z3 code subset or model)</option>
                      </select>
                      <select
                        value={rule.language ?? ""}
                        title="Language scope. Any language checks matching files; a scoped rule only checks that language (JavaScript/TypeScript scopes also cover Vue script), and type promises the language cannot express are flagged."
                        onChange={(event) => setRuleDraft(ruleDraft.map((entry, at) => (at === index ? { ...entry, language: event.target.value || undefined } : entry)))}
                      >
                        <option value="">any language</option>
                        {ruleLanguages.map((language) => (
                          <option key={language} value={language}>{ruleLanguageLabel(language)} only</option>
                        ))}
                      </select>
                      {!rule.kind.startsWith("contract-") ? (
                        <input
                          value={rule.pattern}
                          placeholder={rule.kind.startsWith("static") ? "text" : "output key (optional)"}
                          onChange={(event) => setRuleDraft(ruleDraft.map((entry, at) => (at === index ? { ...entry, pattern: event.target.value } : entry)))}
                        />
                      ) : null}
                    </div>
                    {rule.kind.startsWith("contract-") ? (
                      <div className="contractFields">
                        {([
                          ["pre", "precondition (caller must make true)", "score >= 0"],
                          ["post", "postcondition (result must satisfy)", "result >= 0 && result <= 100"],
                          ["invariant", "invariant (before and after)", "balance >= 0"],
                          ["domain", "domain JSON (numbers, text, lists, objects, sequences)", '{"items":{"type":"array","items":{"min":-5,"max":20},"minLength":0,"maxLength":6}}'],
                          ["model", rule.kind === "contract-proof"
                            ? "result model (optional when the body translates; else Z3 proves it and drift guard compares it)"
                            : "result model (optional; drift guard compares it with the block)",
                            "result == min(100, max(0, score))"],
                        ] as const).map(([field, label, placeholder]) => (
                          <label key={field} className="contractField">
                            <span>{label}</span>
                            <input
                              value={rule[field] ?? ""}
                              placeholder={placeholder}
                              spellCheck={false}
                              onChange={(event) => setRuleDraft(ruleDraft.map((entry, at) => (at === index ? { ...entry, [field]: event.target.value } : entry)))}
                            />
                          </label>
                        ))}
                        {rule.kind === "contract-generated" || rule.kind === "contract-proof" ? (
                          <div className="contractNumbers">
                            <label>cases
                              <input type="number" min={1} max={1000} value={rule.cases ?? 100}
                                onChange={(event) => setRuleDraft(ruleDraft.map((entry, at) => (at === index ? { ...entry, cases: Number(event.target.value) } : entry)))} />
                            </label>
                            <label>seed
                              <input type="number" value={rule.seed ?? 1}
                                onChange={(event) => setRuleDraft(ruleDraft.map((entry, at) => (at === index ? { ...entry, seed: Number(event.target.value) } : entry)))} />
                            </label>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {ruleIssues.length ? (
                      <div className="ruleValidationIssues" role={ruleErrors.length ? "alert" : undefined}>
                        <strong>{ruleErrors.length
                          ? "Fix this rule definition before checking:"
                          : "Rule definition warnings:"}</strong>
                        <ul>
                          {ruleIssues.map((issue, issueIndex) => (
                            <li key={issueIndex} className={issue.severity === "error" ? "ruleValidationError" : "ruleValidationWarning"}>
                              <i className={`fa-solid ${issue.severity === "error" ? "fa-circle-exclamation" : "fa-triangle-exclamation"}`} aria-hidden="true" />{" "}
                              <strong>{issue.field}:</strong> {issue.message} <span>Fix: {issue.suggestion}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {(rule.savedCounterexamples?.length ?? 0) > 0 ? (
                      <div className="savedCounterexamples">
                        <span>
                          <i className="fa-solid fa-rotate-left" aria-hidden="true" />{" "}
                          {rule.savedCounterexamples!.length} saved counterexample{rule.savedCounterexamples!.length === 1 ? "" : "s"} (replayed first)
                        </span>
                        <button type="button" title="Forget saved counterexamples for this rule" onClick={() => void clearSavedCounterexamples(index)}>
                          <i className="fa-solid fa-eraser" aria-hidden="true" /> Clear
                        </button>
                        <details>
                          <summary>Saved inputs</summary>
                          <pre className="stackTrace">{JSON.stringify(rule.savedCounterexamples, null, 2)}</pre>
                        </details>
                      </div>
                    ) : null}
                    <div className="ruleCardFooter">
                      <span className="ruleLabel">{enabled ? ruleLabels[rule.kind] : "disabled"}</span>
                      <button type="button" className="ruleRemoveButton" title="Remove this rule" onClick={() => void removeRule(index)}>
                        <i className="fa-solid fa-trash-can" aria-hidden="true" /> Remove
                      </button>
                    </div>
                    </div>
                    ) : null}
                  </div>
                  );
                })}
                <div className="ruleTemplatePicker">
                  <label>
                    <span>Rule template</span>
                    <select
                      value={ruleTemplateId}
                      title="Common contract shapes. The added rule is editable; adjust bounds and domain to this block."
                      onChange={(event) => setRuleTemplateId(event.target.value)}
                    >
                      {ruleTemplates.map((template) => (
                        <option key={template.id} value={template.id} title={template.description}>
                          {template.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    title={ruleTemplates.find((template) => template.id === ruleTemplateId)?.description}
                    onClick={() => {
                      const rule = ruleFromTemplate(ruleTemplateId, selectedBlock?.inputs[0]);
                      setRuleDraft([...ruleDraft, rule]);
                      setExpandedRules(new Set([...expandedRules, ruleDraft.length]));
                      log(`Template rule added: ${rule.text} Edit it, Save rules, then Check rules.`);
                    }}
                  >
                    <i className="fa-solid fa-wand-magic-sparkles ruleTemplateIcon" aria-hidden="true" /> Add template
                  </button>
                </div>
                <div className="panelActions">
                  <button type="button" onClick={() => {
                    setRuleDraft([...ruleDraft, { text: "", kind: "static-forbids", pattern: "", enabled: true }]);
                    setExpandedRules(new Set([...expandedRules, ruleDraft.length]));
                  }}>
                    <i className="fa-solid fa-plus ruleAddIcon" aria-hidden="true" /> Add rule
                  </button>
                  <button type="button" disabled={Boolean(busy)} onClick={() => void saveRulesAction()}>
                    {busy === "Saving rules" ? <span className="spinner" /> : <i className="fa-solid fa-floppy-disk ruleSaveIcon" aria-hidden="true" />} {selectedBlock ? "Save rules" : "Save project rules"}
                  </button>
                  <button type="button" disabled={Boolean(busy)} onClick={() => void checkRulesAction()}>
                    {busy === "Checking rules" ? <span className="spinner" /> : <i className="fa-solid fa-shield-halved ruleCheckIcon" aria-hidden="true" />} Check rules
                  </button>
                </div>
                <ul className="resultList">
                  {ruleResults.map((result, index) => (
                    <li key={index} className={result.ok === null ? "resultUnchecked" : result.ok ? "resultOk" : "resultBad"}>
                      {result.label === "disabled" ? "Skipped" : result.ok === null ? "Not checked" : result.ok ? "Held" : "Broken"} [{result.scope}] {result.rule.text} ({result.label}) — {result.detail}
                      {result.ok === false && result.locations?.length ? (
                        <div className="ruleLocations">
                          {result.locations.slice(0, 8).map((location, at) => (
                            <button
                              key={`${location.file}:${location.line}:${location.column}:${at}`}
                              type="button"
                              className="ruleShowButton"
                              title={`Open ${location.file} at line ${location.line}`}
                              onClick={() => void showRuleLocation(location)}
                            >
                              <i className="fa-solid fa-location-dot" aria-hidden="true" /> Show {location.file}:{location.line}
                            </button>
                          ))}
                          {(result.locationCount ?? result.locations.length) > 8 ? (
                            <span className="ruleLocationsMore">
                              and {(result.locationCount ?? result.locations.length) - 8} more
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                      {result.evidence?.counterexample !== undefined ? (
                        <div className="ruleEvidence">counterexample: {displayValue(result.evidence.counterexample)}</div>
                      ) : null}
                      {result.evidence?.warning ? (
                        <div className="ruleEvidence ruleWarning">
                          <i className="fa-solid fa-triangle-exclamation" aria-hidden="true" /> {result.evidence.warning}
                        </div>
                      ) : null}
                      {result.evidence?.codeProof ? (
                        <div className="ruleEvidence">
                          code-body proof: {result.evidence.codeProof.status}
                          {result.evidence.codeProof.model ? ` · ${result.evidence.codeProof.model}` : ""}
                        </div>
                      ) : null}
                      {result.evidence?.drift ? (
                        <div className="ruleEvidence">
                          drift guard: {result.evidence.drift.status}
                          {result.evidence.drift.casesRun ? ` on ${result.evidence.drift.casesRun} cases` : ""}
                          {result.evidence.replayedSavedCounterexamples
                            ? ` · ${result.evidence.replayedSavedCounterexamples} saved replayed`
                            : ""}
                        </div>
                      ) : result.evidence?.replayedSavedCounterexamples ? (
                        <div className="ruleEvidence">
                          {result.evidence.replayedSavedCounterexamples} saved counterexample{result.evidence.replayedSavedCounterexamples === 1 ? "" : "s"} replayed first
                        </div>
                      ) : null}
                      {result.evidence?.obligation ? (
                        <details className="ruleEvidence">
                          <summary>Proof obligation (SMT-LIB)</summary>
                          <pre className="stackTrace">{result.evidence.obligation}</pre>
                        </details>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {draftBox("rule", scopeName ? "Draft a new rule" : "Draft a new project-wide rule", "Describe what must never happen")}
              </div>
            ) : activeTab === "Performance" ? (
              <div>
                <div className="panelHeading stickyPanelHeader">
                  <span>Performance</span>
                  <span className="lightbulb" title={tabHelp.Performance}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                </div>
                <div className="panelHeading">
                  <span>Blocks</span>
                  <span className="lightbulb" title="Self time per block; nested measured calls count on the called block. Budgets and regressions check the last run."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  <label className="switchRow perfHeatSwitch" title="Colour graph boxes by last-run share">
                    <span className="switchControl">
                      <input type="checkbox" role="switch" aria-label="Heat view" checked={heatView} onChange={toggleHeatView} />
                      <span className="switchTrack" aria-hidden="true" />
                    </span>
                    Heat
                  </label>
                </div>
                {metadata.performance.runs.length === 0 ? (
                  <p className="panelText">No runs yet.</p>
                ) : (
                  <>
                    <div className="perfSummary">
                      <span title="Saved runs (last 50)">{metadata.performance.runs.length} runs</span>
                      <span title="Measured calls in the last run">{Object.values(lastPerfRun?.blocks ?? {}).reduce((sum, sample) => sum + sample.calls, 0)} calls</span>
                      <span title="Last-run self time">{Object.values(lastPerfRun?.blocks ?? {}).reduce((sum, sample) => sum + sample.totalMs, 0).toFixed(2)} ms</span>
                      <span title={lastPerfRun?.memory ? `JS heap change (${lastPerfRun.memory.source}); GC makes this approximate` : "This browser does not expose JS heap size"}>
                        heap {lastPerfRun?.memory ? formatBytes(lastPerfRun.memory.deltaBytes) : "not measured"}
                      </span>
                      {perfRows.some((row) => row.regression === "regression") ? (
                        <span className="perfBad" title="Blocks slower or called more than baseline">
                          {perfRows.filter((row) => row.regression === "regression").length} regressions
                        </span>
                      ) : null}
                      {perfRows.some((row) => row.budgetBreaches.length) ? (
                        <span className="perfBad" title="Blocks over budget on the last run">
                          {perfRows.filter((row) => row.budgetBreaches.length).length} over budget
                        </span>
                      ) : null}
                    </div>
                    <table className="perfTable">
                      <thead>
                        <tr><th>Block</th><th>Calls</th><th title="Average self ms per call, last run">Avg ms</th><th title="Total self ms, last run">Total ms</th><th title="p95 average ms across saved runs">p95</th><th>vs base</th></tr>
                      </thead>
                      <tbody>
                        {perfRows.map((row) => (
                          <Fragment key={row.key}>
                            <tr className={[row.slowest ? "bottleneck" : "", row.regression === "regression" || row.budgetBreaches.length ? "perfRegression" : ""].filter(Boolean).join(" ")}>
                              <td title={`${row.file} · ${row.runs} runs · max ${row.maxMs.toFixed(2)} ms${row.errors ? ` · ${row.errors} errors` : ""}${row.memoryDeltaBytes !== null ? ` · heap ${formatBytes(row.memoryDeltaBytes)}` : ""}`}>
                                <span className="heatDot" style={{ "--heat": row.heat } as React.CSSProperties} aria-hidden="true" />
                                {row.name}
                                {row.slowest ? <span className="perfBadge">slowest</span> : null}
                                {row.regression === "regression" ? <span className="perfBadge perfBadgeBad" title={row.regressionReasons.join("; ")}>regression</span> : null}
                                {row.regression === "improved" ? <span className="perfBadge perfBadgeGood" title={row.regressionReasons.join("; ")}>faster</span> : null}
                                {row.budgetBreaches.length ? <span className="perfBadge perfBadgeBad" title={row.budgetBreaches.join("; ")}>budget</span> : null}
                              </td>
                              <td title={`${row.calls} calls across saved runs`}>{row.lastCalls}</td>
                              <td>{row.lastAverageMs.toFixed(2)}</td>
                              <td>{row.lastMs.toFixed(2)}</td>
                              <td>{row.p95AverageMs.toFixed(2)}</td>
                              <td>{row.deltaPercent === null ? "—" : `${row.deltaPercent >= 0 ? "+" : ""}${row.deltaPercent.toFixed(0)}%`}</td>
                            </tr>
                            <tr className="perfBudgetRow">
                              <td colSpan={6}>
                                <label title="Budget: max average ms per call on a run">
                                  avg ≤ <input key={`avg-${row.budget.maxAverageMs ?? ""}`} type="number" min="0" step="0.1" placeholder="ms" defaultValue={row.budget.maxAverageMs ?? ""} onBlur={(event) => updateBudget(row.key, "maxAverageMs", event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
                                </label>
                                <label title="Budget: max calls on a run">
                                  calls ≤ <input key={`calls-${row.budget.maxCalls ?? ""}`} type="number" min="0" step="1" placeholder="n" defaultValue={row.budget.maxCalls ?? ""} onBlur={(event) => updateBudget(row.key, "maxCalls", event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
                                </label>
                                <label title="Budget: max total self ms on a run">
                                  total ≤ <input key={`total-${row.budget.maxTotalMs ?? ""}`} type="number" min="0" step="0.1" placeholder="ms" defaultValue={row.budget.maxTotalMs ?? ""} onBlur={(event) => updateBudget(row.key, "maxTotalMs", event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
                                </label>
                              </td>
                            </tr>
                          </Fragment>
                        ))}
                      </tbody>
                    </table>
                    <div className="panelActions">
                      <button
                        type="button"
                        title="Use the last run as the regression baseline"
                        onClick={() => {
                          void saveMetadata({
                            ...metadata,
                            performance: { ...metadata.performance, baseline: baselineFromRows(perfRows) },
                          });
                          log("Performance baseline saved.");
                        }}
                      >
                        <i className="fa-solid fa-bookmark" aria-hidden="true" /> Save baseline
                      </button>
                      {Object.keys(metadata.performance.baseline.blocks).length ? (
                        <button
                          type="button"
                          title={metadata.performance.baseline.savedAt ? `Baseline saved ${metadata.performance.baseline.savedAt}` : "Clear the saved baseline"}
                          onClick={() => {
                            void saveMetadata({
                              ...metadata,
                              performance: { ...metadata.performance, baseline: { blocks: {} } },
                            });
                            log("Performance baseline cleared.");
                          }}
                        >
                          <i className="fa-solid fa-trash-can" aria-hidden="true" /> Clear baseline
                        </button>
                      ) : null}
                      <button
                        type="button"
                        title="Delete saved performance runs; budgets stay"
                        onClick={() => {
                          void saveMetadata({
                            ...metadata,
                            performance: { ...metadata.performance, runs: [] },
                          });
                          log("Performance history cleared.");
                        }}
                      >
                        <i className="fa-solid fa-eraser" aria-hidden="true" /> Clear history
                      </button>
                    </div>
                  </>
                )}
                {renderMonitor()}
                {renderNetworkPerformance()}
              </div>
            ) : activeTab === "Preview" ? (
              <div>
                <div className="panelHeading stickyPanelHeader">
                  <span>Debugger</span>
                  <span className="lightbulb" title={tabHelp.Preview}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                </div>
                {previewError ? (
                  <div className="errorBanner">
                    <strong>{previewError.block} failed:</strong> {previewError.message}
                    <details>
                      <summary>Stack trace</summary>
                      <pre className="stackTrace">{previewError.stack}</pre>
                    </details>
                    <div className="panelActions">
                      <button type="button" disabled={chatBusy} onClick={() => { setActiveTab("Chat with your agent"); void sendChat(`Explain this bug to me: ${previewError.block} failed: ${previewError.message}`, undefined, false, "standard", { task: "ask-agent" }); }}>
                        Ask your agent for help
                      </button>
                      {agentAutomationFor().autoFix !== "off" ? (
                        <button type="button" disabled={chatBusy} onClick={() => void autoFixLoop(`Debugger failed in ${previewError.block}: ${previewError.message}`)}>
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
                        {busy === "Debugger" ? <span className="spinner" /> : null} Add
                      </button>
                    </div>
                    <ul className="todoList">
                      {previewTodos.map((todo) => (
                        <li key={todo.id}>
                          <Switch
                            label={<span className={todo.done ? "todoDone" : ""}>{todo.title}</span>}
                            checked={todo.done}
                            onChange={() => void previewTodoOperation("toggleTodo", { id: todo.id }, "toggle")}
                          />
                          {renamingTodo?.id === todo.id ? (
                            <>
                              <input
                                autoFocus
                                value={renamingTodo.title}
                                aria-label="New title"
                                onChange={(event) => setRenamingTodo({ id: todo.id, title: event.target.value })}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter" && renamingTodo.title.trim()) {
                                    void previewTodoOperation("renameTodo", { id: todo.id, title: renamingTodo.title.trim() }, "rename");
                                    setRenamingTodo(null);
                                  }
                                  if (event.key === "Escape") setRenamingTodo(null);
                                }}
                              />
                              <button
                                type="button"
                                disabled={!renamingTodo.title.trim()}
                                onClick={() => {
                                  void previewTodoOperation("renameTodo", { id: todo.id, title: renamingTodo.title.trim() }, "rename");
                                  setRenamingTodo(null);
                                }}
                              >
                                Save
                              </button>
                              <button type="button" onClick={() => setRenamingTodo(null)}>Cancel</button>
                            </>
                          ) : (
                            <button
                              type="button"
                              title="Rename this todo inline"
                              onClick={() => setRenamingTodo({ id: todo.id, title: todo.title })}
                            >
                              Rename
                            </button>
                          )}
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
                    {previewToast ? (
                      <p className={`previewToast ${previewToast.status === "error" || previewToast.status === "failed" ? "error" : ""}`}>
                        {previewToast.message}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {renderChainPanel()}
                {renderCaptureStatus("debugger")}
              </div>
            ) : activeTab === "Build" || activeTab === "Run" ? (
              <div>
                <div className="panelHeading stickyPanelHeader">
                  <span>{tabLabels[activeTab]}</span>
                  <span className="lightbulb" title={tabHelp[activeTab]}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                </div>
                {renderProjectRun(activeTab === "Build" ? "build" : "run")}
              </div>
            ) : activeTab === "Skills" ? (
              <div className="skillsPanel">
                <div className="panelHeading stickyPanelHeader">
                  <span>Skills</span>
                  <span className="lightbulb" title={tabHelp.Skills}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  <button
                    type="button"
                    className="skillsAddButton"
                    disabled={!project}
                    title="Add or import an agent skill file"
                    onClick={() => setSkillAddOpen(true)}
                  >
                    <i className="fa-solid fa-plus" aria-hidden="true" /> Add skill
                  </button>
                </div>
                <div className="skillsBody">
                  <p className="skillsSummary">{skillsSummaryLine(skillFiles)}</p>
                  <div className="skillsLoadRow">
                    <label className="switchRow">
                      <span className="switchControl">
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label="Load all skills with chat"
                          checked={allSkillsLoaded(skillFiles)}
                          disabled={!project || skillFiles.length === 0}
                          ref={(input) => {
                            if (input) input.indeterminate =
                              someSkillsLoaded(skillFiles) && !allSkillsLoaded(skillFiles);
                          }}
                          onChange={(event) => void toggleAllSkills(event.target.checked)}
                        />
                        <span className="switchTrack" aria-hidden="true" />
                      </span>
                      <span>Load all skills</span>
                    </label>
                    <span className="lightbulb" title="Switches every skill on or off. Each skill also has its own switch; a skill that is on is loaded with chat (direct chat adds enabled skills to the system prompt, capped at 36 KiB; harness chat reads the enabled written files and gets the bundled text in its prompt). The bundled skill and a written copy never load together: Load all keeps the version in use."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  </div>
                  {skillsNote ? <p className="skillsNote">{skillsNote}</p> : null}
                  {!project ? <p className="skillsEmpty">Open a project to see its skills. The bundled skills are listed for every project.</p> : null}
                  <ul className="skillList">
                    {skillFiles.map((file) => (
                      <li key={file.id} className={`skillRow${file.enabled ? "" : " skillDisabled"}${skillDraft?.id === file.id ? " skillSelected" : ""}`}>
                        <i className={`fa-solid ${skillKindIcons[file.kind] ?? "fa-book-open"} skillIcon`} aria-hidden="true" />
                        <span className="skillPath" title={`${file.label} · ${file.bytes} bytes${file.bundled ? " · bundled with Codecelot, loads as-is" : ""}`}>{file.path}</span>
                        {file.bundled ? <span className="skillBadge">bundled</span> : null}
                        {file.copy ? <span className="skillBadge">copy</span> : null}
                        {!file.bundled && !file.copy ? <span className="skillLabel">{file.label}</span> : null}
                        <button type="button" className="iconButton" title={file.bundled ? "View the bundled skill here. Write a copy to customize it." : "View and edit here"} onClick={() => void openSkillDraft(file)}>
                          <i className="fa-solid fa-pen" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="iconButton"
                          title={file.written
                            ? "Ask the agent to improve this skill. It proposes a change in chat; nothing is written until you Accept (accepting checkpoints first)."
                            : "Write a copy of the bundled skill first (open it and use Write a copy, or Add skill), then the agent can propose improvements to the copy."}
                          disabled={chatBusy || !file.written}
                          onClick={() => askAgentToImproveSkill(file.path)}
                        >
                          <i className="fa-solid fa-wand-magic-sparkles" aria-hidden="true" />
                        </button>
                        <label
                          className="switchControl skillSwitch"
                          title={file.enabled
                            ? `Loaded with chat. Switch off to stop loading it${file.written ? " (the file stays)" : " (it stays listed here)"}.`
                            : file.bundled || file.copy
                              ? "Not loaded with chat. Switch on to load this version instead of the other."
                              : "Not loaded with chat. Switch on to load it."}
                        >
                          <input
                            type="checkbox"
                            role="switch"
                            aria-label={`Load ${file.bundled ? "bundled " : ""}${file.path} with chat`}
                            checked={file.enabled}
                            onChange={() => void toggleSkill(file)}
                          />
                          <span className="switchTrack" aria-hidden="true" />
                        </label>
                      </li>
                    ))}
                  </ul>
                  {skillDraft ? (
                    <div className="skillEditor">
                      <div className="panelHeading skillEditorHeading">
                        <span>{skillDraft.path}</span>
                        {skillDraft.bundled ? <span className="skillBadge">bundled</span> : null}
                        {skillDraft.copy ? <span className="skillBadge">copy</span> : null}
                        {skillDraft.text !== skillDraft.saved ? <span className="skillDirty">unsaved</span> : null}
                        <button
                          type="button"
                          className="iconButton skillEditorClose"
                          title="Cancel editing and close"
                          aria-label="Cancel editing and close the skill editor"
                          onClick={closeSkillDraft}
                        >
                          <i className="fa-solid fa-xmark" aria-hidden="true" />
                        </button>
                      </div>
                      <textarea
                        className="skillText"
                        value={skillDraft.text}
                        spellCheck={false}
                        onChange={(event) => setSkillDraft({ ...skillDraft, text: event.target.value })}
                      />
                      <div className="skillEditorActions">
                        <button
                          type="button"
                          disabled={skillDraft.bundled
                            ? skillFiles.some((file) => file.copy && file.path === skillDraft.path)
                            : skillDraft.text === skillDraft.saved}
                          title={skillDraft.bundled
                            ? skillFiles.some((file) => file.copy && file.path === skillDraft.path)
                              ? "A written copy already exists. Open the copy row to edit it."
                              : `Write this text as an editable ${skillDraft.path} copy in the project. The copy loads instead of the bundled skill.`
                            : undefined}
                          onClick={() => void saveSkillDraft()}
                        >
                          {skillDraft.bundled ? "Write a copy" : "Save skill"}
                        </button>
                        <button
                          type="button"
                          disabled={skillDraft.text === skillDraft.saved}
                          onClick={() => setSkillDraft({ ...skillDraft, text: skillDraft.saved })}
                        >
                          Revert
                        </button>
                        <button type="button" onClick={closeSkillDraft}>
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={!skillDraft.written}
                          title={skillDraft.written ? undefined : "The bundled skill has no project file. Write a copy first, then it opens in the editor."}
                          onClick={() => void openFile(project, skillDraft.path)}
                        >
                          Open in editor
                        </button>
                      </div>
                      {skillDraft.written ? (
                        <p className="skillsEditorNote">Saving snapshots the old version in History (timeline) first.</p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {skillAddOpen ? (
                  <div className="modalOverlay" onClick={() => setSkillAddOpen(false)}>
                    <div className="modal skillAddModal" role="dialog" aria-modal="true" aria-label="Add a skill" onClick={(event) => event.stopPropagation()}>
                      <h2>Add a skill</h2>
                      <p className="panelText skillModalText">
                        Create a skill file by name or path. The bundled skills (CODECELOT.md, RULE.md, TDD.md, and TEACHER.md) already load as-is; write a copy only to customize one.
                      </p>
                      <label className="skillAddField">
                        Skill name or path
                        <input
                          autoFocus
                          value={newSkillName}
                          placeholder="testing  (or skills/testing.md, AGENTS.md…)"
                          disabled={!project}
                          onChange={(event) => setNewSkillName(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") void addSkillFile();
                            if (event.key === "Escape") setSkillAddOpen(false);
                          }}
                        />
                      </label>
                      {skillsNote ? <p className="skillsNote skillModalNote">{skillsNote}</p> : null}
                      <div className="skillModalActions">
                        {["CODECELOT.md", "RULE.md", "TDD.md", "TEACHER.md"].map((path) => (
                          <button
                            key={path}
                            type="button"
                            disabled={!project}
                            title={skillFiles.some((file) => file.copy && file.path === path)
                              ? `Open the written ${path} copy to customize it.`
                              : `Write an editable ${path} copy into this project and load it instead of the bundled skill.`}
                            onClick={() => void addBundledSkillCopy(path)}
                          >
                            {skillFiles.some((file) => file.copy && file.path === path)
                              ? `Open ${path} copy`
                              : `Write ${path} copy`}
                          </button>
                        ))}
                        <span className="skillModalSpacer" />
                        <button type="button" onClick={() => setSkillAddOpen(false)}>Cancel</button>
                        <button type="button" disabled={!project || !newSkillName.trim()} onClick={() => void addSkillFile()}>
                          Add skill
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : activeTab === "Chat with your agent" ? (
              <div className="chatPanel">
                <div className="chatStickyHeader">
                <div className="panelHeading">
                  <span>Chat with your agent</span>
                  <span className="lightbulb" title={tabHelp["Chat with your agent"]}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                </div>
                <label className="providerPicker">
                  Provider
                  <select
                    value={settings.chatMode}
                    onChange={(event) => {
                      const mode = event.target.value as Settings["chatMode"];
                      setSettings((previous) => ({ ...previous, chatMode: mode }));
                      if (mode === "harness") { void checkAgentHealth(); void refreshCheckpoints(); }
                    }}
                  >
                    <option value="direct">Connected model</option>
                    <option value="harness">OpenCode harness</option>
                  </select>
                </label>
                <Switch
                  className="chatTeacherSwitch"
                  checked={settings.teacherMode}
                  ariaLabel="Teacher mode"
                  title="Teacher mode: the agent teaches while building — small steps simple to complex, you try first, hints before answers, docs summarised, practice in this project. Loads the bundled TEACHER.md skill. Off costs nothing."
                  label={<><i className="fa-solid fa-chalkboard-user" aria-hidden="true" /> Teacher mode</>}
                  onChange={(checked) => void setTeacherMode(checked)}
                />
                <div className="panelActions chatHeaderActions">
                  {settings.chatMode === "harness" ? (
                    <button type="button" title="Check the OpenCode harness in the agent container" onClick={() => { void checkAgentHealth(); void refreshCheckpoints(); }}>Check agent</button>
                  ) : null}
                  <button
                    type="button"
                    disabled={chatBusy || chatEntries.length === 0}
                    title="Clear this project's chat history"
                    onClick={() => { chatEntriesRef.current = []; setChatEntries([]); }}
                  >
                    Clear chat
                  </button>
                  {settings.chatMode === "harness" && agentHealth ? <span className="chatHealthStatus">{agentHealth}</span> : null}
                </div>
                </div>
                {providers.length === 0 && settings.chatMode === "direct" ? (
                  <div className="chatEmpty">
                    <p className="panelText">No agent provider yet. Add one in Settings. Local providers need no key; free cloud tiers work too. Or switch Provider to Harness (OpenCode).</p>
                    <button type="button" onClick={() => { setSettingsSaved(false); setSettingsModalOpen(true); }}>Open Settings</button>
                  </div>
                ) : (
                  <>
                    {settings.chatMode === "direct" ? (
                    <label className="providerPicker">
                      Provider
                      <select value={activeProvider?.id ?? ""} onChange={(event) => selectAgentProvider(event.target.value)}>
                        {renderProviderOptions()}
                      </select>
                      <span>Standard model: {agentChoiceForTier("standard")?.model || "not set"} · tiers in Settings ▸ Agent</span>
                    </label>
                    ) : null}
                    <p className="chatContext" title="Context sent with each message">{chatContext().summary}</p>
                    {autoFixNote ? (
                      <div className="autoFixBanner">
                        <span>{chatBusy ? <span className="spinner" /> : null}{autoFixNote}</span>
                        <button type="button" onClick={() => { autoFixStopRef.current = true; setAutoFixNote("Auto-fix stopped by you."); stopChat(); }}>Stop</button>
                        <button type="button" onClick={() => setAutoFixNote("")}>Dismiss</button>
                      </div>
                    ) : null}
                    <div className="chatBody" ref={chatBodyRef}>
                      {chatEntries.length === 0 ? <p className="panelText">{settings.teacherMode ? "Teacher mode: ask to build or learn something. The agent gives you a small first step to try, hints before answers, and checks it with you." : "Ask about the selected block, or ask for a change. The agent reads, edits, and runs checks within your tool permissions (Settings ▸ Agent)."}</p> : null}
                      {chatEntries.map((entry, entryIndex) => (
                        <div key={entryIndex} className={`chatEntry ${entry.role}`}>
                          <span className="chatRole">{entry.role === "user" ? "You" : settings.chatMode === "harness" ? "OpenCode" : activeProvider?.name ?? "Agent"}</span>
                          {entry.role === "assistant" ? (
                            (entry.parts ?? segmentsFromText(entry.text)).map((part, partIndex) =>
                              part.kind === "text" ? (
                                <ChatMarkdown key={partIndex} text={entry.proposals?.some((proposal) => proposal.file === ".codecelot/rules") ? proposalSummary(part.text, "Proposal ready — not applied yet.") : stripEchoedInstructions(part.text)} />
                              ) : (
                                <button key={partIndex} type="button" className={`toolGroupLink ${part.calls.some((call) => call.status === "failed") ? "logBad" : part.calls.some((call) => call.status === "running") ? "logWarn" : "logOk"}`} onClick={() => setActiveTab("Agent logs")}>{summarizeToolCalls(part.calls)} — view in Agent logs</button>
                              ),
                            )
                          ) : (
                            <>
                              <p>{chatDisplayText(entry)}</p>
                              {chatDisplayText(entry) !== entry.text ? (
                                <details className="chatPromptDetails">
                                  <summary>Details sent to the agent</summary>
                                  <pre className="stackTrace">{entry.text}</pre>
                                </details>
                              ) : null}
                            </>
                          )}
                          {entry.answeredBy ? <span className="structuredChip answeredByChip" title="Model that actually answered this turn, its tier, and token count. Measured means the provider reported it; estimated means counted from text length.">{usageBadgeLabel(entry.answeredBy, entry.usage, entry.fallbackNote)}</span> : null}
                          {entry.quotaWarnings?.map((warning) => <span key={warning} className="structuredChip quotaWarningChip" title="A quota budget is at least 80% used. Nothing stops yet; automatic tasks pause at the limit and manual turns ask.">⚠ {warning}</span>)}
                          {entry.structured ? <span className="structuredChip" title="The provider answered in the enforced reply + proposals format.">structured output</span> : null}
                          {entry.structuredFallback ? <span className="structuredChip" title="This provider rejected structured output, so Codecelot retried without it.">structured output rejected — plain reply</span> : null}
                          {entry.toolsFallback ? <span className="structuredChip" title="This model rejected tools, so Codecelot answered without them.">tools rejected — plain reply</span> : null}
                          {entry.retryDraft ? (
                            <div className="draftWarning">
                              <span>Agent replied without a proposal — nothing was applied. Try again or ask it to return a proposal.</span>
                              <button
                                type="button"
                                disabled={chatBusy}
                                onClick={() => void sendChat(entry.retryDraft!.prompt, entry.retryDraft!.expectedProposal, false, undefined, { displayText: entry.retryDraft!.displayText })}
                              >
                                {chatBusy ? <span className="spinner" /> : null} Retry draft
                              </button>
                            </div>
                          ) : null}
                          {entry.incomplete ? (
                            <div className="draftWarning">
                              <span>Incomplete{entry.incompleteReason ? `: ${entry.incompleteReason}` : ""} — plan and tool history are saved.{entry.retryAt ? ` Rate limit clears around ${new Date(entry.retryAt).toLocaleTimeString()}; Continue waits for it if needed.` : ""}</span>
                              <button type="button" disabled={chatBusy}
                                onClick={() => void sendChat("Continue: finish every open plan item from the original request, run a passing check after the last edit, and update_plan each item done with evidence. Do not claim done until verified.", undefined, false, "standard", { resume: true })}>
                                {chatBusy ? <span className="spinner" /> : null} Continue
                              </button>
                            </div>
                          ) : null}
                          {entry.proposals?.map((proposal, proposalIndex) => {
                            const proposalBlockMatches = proposal.blockName
                              ? allBlocksByFile.flatMap((entry) => entry.blocks)
                                .flatMap((block) => [block, ...block.memberBlocks])
                                .filter((block) => block.name === proposal.blockName)
                              : [];
                            const proposalRuleIssues = proposal.rule
                              ? validateRuleDefinition(proposal.rule, {
                                scope: proposal.blockName ? "block" : "project",
                                blockName: proposal.blockName,
                                blockInputs: proposalBlockMatches.length === 1
                                  ? proposalBlockMatches[0].inputs : undefined,
                              })
                              : proposal.ruleIssues ?? [];
                            const proposalRuleErrors = ruleValidationErrors(proposalRuleIssues);
                            const cardSuite = chosenNativeSuite();
                            const proposalTestIssues = testPlacementIssues(proposal, {
                              inSourceTestsUsed,
                              nativeRunner: cardSuite && !("error" in cardSuite)
                                ? cardSuite.runner : null,
                            });
                            return (
                            <div key={proposalIndex} className="proposalCard">
                              <strong>{proposal.state === "pending" ? "Proposal ready — not applied yet" : `Proposal ${proposal.state}`}: {proposal.title}</strong>
                              <span className="proposalMeta">{proposalActionLabel(proposal)}</span>
                              {proposal.description ? <ChatMarkdown text={proposal.description} /> : null}
                              {proposal.diff && proposal.file !== ".codecelot/rules" ? (
                                <details open>
                                  <summary>Diff</summary>
                                  <DiffView diff={proposal.diff} />
                                </details>
                              ) : null}
                              {proposalRuleIssues.length ? (
                                <div className="ruleValidationIssues" role={proposalRuleErrors.length ? "alert" : undefined}>
                                  <strong>{proposalRuleErrors.length
                                    ? "This drafted rule needs fixing before Accept:"
                                    : "Drafted rule warnings:"}</strong>
                                  <ul>
                                    {proposalRuleIssues.map((issue, issueIndex) => (
                                      <li key={issueIndex} className={issue.severity === "error" ? "ruleValidationError" : "ruleValidationWarning"}>
                                        <i className={`fa-solid ${issue.severity === "error" ? "fa-circle-exclamation" : "fa-triangle-exclamation"}`} aria-hidden="true" />{" "}
                                        <strong>{issue.field}:</strong> {issue.message} <span>Fix: {issue.suggestion}</span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              ) : null}
                              {proposalTestIssues.length ? (
                                <div className="ruleValidationIssues" role="alert">
                                  <strong>This drafted test needs fixing before Accept:</strong>
                                  <ul>
                                    {proposalTestIssues.map((issue, issueIndex) => (
                                      <li key={issueIndex} className="ruleValidationError">
                                        <i className="fa-solid fa-circle-exclamation" aria-hidden="true" />{" "}
                                        <strong>{issue.field}:</strong> {issue.message} <span>Fix: {issue.suggestion}</span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              ) : null}
                              <details>
                                <summary>{proposal.file === ".codecelot/rules" ? "Structured rule" : "Code"}</summary>
                                <pre className="stackTrace">{proposal.rule ? JSON.stringify(proposal.rule, null, 2) : proposal.newCode}</pre>
                              </details>
                              {proposal.state === "pending" ? (
                                <div className="panelActions">
                                  <button
                                    type="button"
                                    disabled={Boolean(busy) || proposalRuleErrors.length > 0 || proposalTestIssues.length > 0}
                                    title={proposalRuleErrors.length || proposalTestIssues.length
                                      ? "Fix the errors above, or Reject and ask the agent to redraft it."
                                      : undefined}
                                    onClick={() => void resolveProposal(entryIndex, proposalIndex, true)}
                                  >
                                    {busy === "Applying proposal" ? <span className="spinner" /> : null} Accept and apply
                                  </button>
                                  <button type="button" disabled={Boolean(busy)} onClick={() => void resolveProposal(entryIndex, proposalIndex, false)}>Reject</button>
                                </div>
                              ) : null}
                            </div>
                            );
                          })}
                        </div>
                      ))}
                      {chatBusy ? <p className="panelText"><span className="spinner" /> {chatStopping ? "Stopping…" : "Your agent is working…"}</p> : null}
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
                      {chatBusy ? (
                        <button
                          type="button"
                          disabled={chatStopping}
                          title="Stop this turn. Partial text and finished tool calls stay in the chat."
                          onClick={stopChat}
                        >
                          <span className="spinner" /> {chatStopping ? "Stopping…" : "Stop"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={!chatDraft.trim()}
                          onClick={() => { const text = chatDraft; setChatDraft(""); void sendChat(text); }}
                        >
                          Send
                        </button>
                      )}
                    </div>
                    <div className="checkpointList">
                      <div className="panelHeading">
                        <span>Checkpoints</span>
                        <span className="lightbulb" title="Saved before agent edits, harness turns, and terminal commands. Diff shows what changed since; Restore overwrites project files."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                        <button type="button" className="iconButton" onClick={() => void refreshCheckpoints()}>Refresh</button>
                      </div>
                      {checkpoints.length === 0 ? <p className="panelText">No checkpoints yet. They appear before agent edits, harness turns, and terminal commands.</p> : null}
                      {checkpoints.slice(0, 10).map((checkpoint) => (
                        <p key={checkpoint.id} className="checkpointRow">
                          <span>{new Date(checkpoint.at).toLocaleString()} · {checkpoint.kind} · {checkpoint.reason}</span>
                          <span style={{ display: "flex", gap: 6 }}>
                            <button
                              type="button"
                              className="historyDiffButton"
                              title="Show what changed since this checkpoint"
                              onClick={() => void openCheckpointDiff(checkpoint)}
                            >
                              <i className="fa-solid fa-code-compare" aria-hidden="true" /> Diff
                            </button>
                            <button type="button" className="historyRestoreButton" title="Restore project files from this checkpoint" onClick={() => void restoreCheckpoint(checkpoint)}>
                              <i className="fa-solid fa-clock-rotate-left" aria-hidden="true" /> Restore
                            </button>
                          </span>
                        </p>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : activeTab === "Agent logs" ? (
              <div>
                <div className="panelHeading stickyPanelHeader"><span>Agent logs</span><span className="lightbulb" title={tabHelp["Agent logs"]}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></div><div>{([["all","All"],["ok","OK"],["warn","Warnings"],["bad","Errors"]] as const).map(([value,label]) => <button key={value} type="button" className={value==="ok"?"logOk":value==="warn"?"logWarn":value==="bad"?"logBad":""} aria-pressed={agentLogFilter===value} onClick={() => setAgentLogFilter(value)}>{label}</button>)}</div>
                {chatEntries.flatMap((entry) => (entry.parts ?? []).filter((part) => part.kind === "tools")).length === 0
                  ? <p className="panelText">No agent activity yet. Tool calls and failures will appear here; chat stays conversation.</p>
                  : chatEntries.map((entry, entryIndex) => (entry.parts ?? []).filter((part) => part.kind === "tools").map((part, partIndex) => (
                    <details key={`${entryIndex}-${partIndex}`} className={`toolGroup ${part.calls.some((call) => call.status === "failed") ? "logBad" : part.calls.some((call) => call.status === "running") ? "logWarn" : "logOk"}`} open>
                      <summary>{summarizeToolCalls(part.calls)}</summary>
                      <ul>{part.calls.filter((call) => agentLogFilter === "all" || (agentLogFilter === "bad" ? call.status === "failed" : agentLogFilter === "warn" ? call.status === "running" : call.status !== "failed" && call.status !== "running")).map((call, callIndex) => <li key={callIndex} className={call.status === "failed" ? "logBad" : call.status === "running" ? "logWarn" : "logOk"}>{toolCallDetail(call)}{checkpointIdOf(call) ? <span style={{ display: "block", color: "var(--muted)", fontSize: 11 }}>Checkpoint {checkpointIdOf(call)} — Restore in Chat ▸ Checkpoints</span> : null}{call.status === "failed" && toolCallDiagnostics(call).length ? <details style={{ fontSize: 11 }}><summary>diagnostics</summary>{toolCallDiagnostics(call).map((line) => <span key={line} style={{ display: "block", color: "var(--muted)" }}>{line}</span>)}</details> : null}</li>)}</ul>
                    </details>
                  )))}
              </div>
            ) : activeTab === "Agent performance" ? (() => {
              const summary = agentPerformanceSummary(chatEntries);
              try { localStorage.setItem("codecelot-agent-metrics", JSON.stringify({ at: new Date().toISOString(), calls: summary.calls, failed: summary.failed, tokens: summary.tokens, attributedTokens: summary.attributedTokens, byTool: summary.rows })); } catch {}
              return <div><div className="panelHeading stickyPanelHeader"><span>Agent performance</span><span className="lightbulb" title={tabHelp["Agent performance"]}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></div>
                <p className="panelText">Tool calls: {summary.calls} · <span className="logBad">failed {summary.failed} ({summary.calls ? Math.round(summary.failed / summary.calls * 100) : 0}%)</span> · ~{summary.attributedTokens.toLocaleString()} tokens</p>
                <ul>{summary.rows.map((row) => <li key={row.name} className={row.failed ? "logBad" : "logOk"}>{row.name}: {row.total} calls, {row.failed} failed, ~{row.tokens.toLocaleString()} tokens</li>)}</ul></div>;
            })(
) : activeTab === "History" ? (
              <>
                <div className="panelHeading stickyPanelHeader">
                  <span>History</span>
                  <span className="lightbulb" title={tabHelp.History}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                </div>
                <div className="historySection">
                  <h3>
                    Timeline{currentFile ? ` — ${currentFile}` : ""}{" "}
                    <span className="lightbulb" title="Snapshots are saved automatically on edit pauses, on save, and around agent writes, outside the project folder. Undo in the editor (Ctrl+Z) also survives save and reload."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  </h3>
                  {!currentFile ? <p className="panelText">Open a file to see its snapshots.</p> : null}
                  {timelineNote ? <p className="panelText historyNote">{timelineNote}</p> : null}
                  {currentFile && timelineEntries.length === 0 && !timelineNote ? (
                    <p className="panelText">No snapshots yet. Edit or save the file and they appear here automatically.</p>
                  ) : null}
                  {(timelineExpanded ? timelineEntries : timelineEntries.slice(0, 5)).map((entry) => (
                    <div key={entry.id} className="historyRow">
                      <span className="historyRowMain">
                        <strong>{new Date(entry.at).toLocaleString()}</strong>
                        <span className="historyReason">{entry.reason} · {entry.bytes} bytes</span>
                      </span>
                      <span className="historyRowActions">
                        <button type="button" className="historyDiffButton" title="Diff the current file against this snapshot (what Restore would change)" onClick={() => void showTimelineDiff(entry)}>
                          <i className={`fa-solid ${timelineDiff?.id === entry.id ? "fa-eye-slash" : "fa-code-compare"}`} aria-hidden="true" />
                          {timelineDiff?.id === entry.id ? "Hide diff" : "Diff"}
                        </button>
                        <button type="button" className="historyRestoreButton" title="Write this snapshot back to the file. The current file is snapshotted first." onClick={() => void restoreTimeline(entry)}>
                          <i className="fa-solid fa-clock-rotate-left" aria-hidden="true" /> Restore
                        </button>
                      </span>
                      {timelineDiff?.id === entry.id ? (
                        <div className="historyDiff">
                          {timelineDiff.diff ? <DiffView diff={timelineDiff.diff} /> : <p className="panelText">Same as the current file.</p>}
                        </div>
                      ) : null}
                    </div>
                  ))}
                  {timelineEntries.length > 5 ? (
                    <button
                      type="button"
                      className="historyExpandButton"
                      aria-expanded={timelineExpanded}
                      title={timelineExpanded ? "Show only the newest five snapshots" : "Show every snapshot for this file"}
                      onClick={() => setTimelineExpanded(!timelineExpanded)}
                    >
                      <i className={`fa-solid ${timelineExpanded ? "fa-chevron-up" : "fa-chevron-down"}`} aria-hidden="true" />
                      {timelineExpanded ? "Show fewer snapshots" : `Show all ${timelineEntries.length} snapshots`}
                    </button>
                  ) : null}
                </div>
                <div className="historySection">
                  <h3 className="gitTitle"><i className="fa-solid fa-code-branch gitTitleIcon" aria-hidden="true" /> Git</h3>
                  {gitNote ? <p className="panelText historyNote">{gitNote}</p> : null}
                  {gitStatus && !gitStatus.isRepo ? (
                    <>
                      <p className="panelText">{gitStatus.note || "This project is not in a Git repository yet."}</p>
                      <button type="button" className="gitActionBranch" disabled={gitBusy || !project} onClick={() => void runGitAction("init")}>
                        {gitBusy ? <span className="spinner" /> : <i className="fa-solid fa-code-branch" aria-hidden="true" />} Start Git repository
                      </button>
                    </>
                  ) : null}
                  {gitStatus?.isRepo ? (
                    <>
                      <div className="gitToolbar">
                        <button type="button" className="gitActionBranch" disabled={gitBusy} title="Create a new branch" onClick={() => setGitBranchOpen(true)}>
                          <i className="fa-solid fa-plus" aria-hidden="true" /> Branch
                        </button>
                        <button
                          type="button"
                          className="gitActionStage"
                          disabled={gitBusy || !(gitStatus.files ?? []).some((file) => (file.unstaged || file.untracked) && !file.outsideProject)}
                          title="Stage all changed files in this project"
                          onClick={() => void runGitAction("stage", {
                            paths: (gitStatus.files ?? [])
                              .filter((file) => (file.unstaged || file.untracked) && !file.outsideProject)
                              .map((file) => file.path),
                          })}
                        >
                          <i className="fa-solid fa-layer-group" aria-hidden="true" /> Stage all
                        </button>
                        <button
                          type="button"
                          className="gitActionDiscard"
                          disabled={gitBusy || !(gitStatus.files ?? []).some((file) => (file.unstaged || file.untracked) && !file.outsideProject)}
                          title="Discard unstaged changes. A timeline snapshot is kept first."
                          onClick={() => {
                            const paths = (gitStatus.files ?? [])
                              .filter((file) => (file.unstaged || file.untracked) && !file.outsideProject)
                              .map((file) => file.path);
                            if (window.confirm(`Discard unstaged changes in ${paths.length} file${paths.length === 1 ? "" : "s"}? Untracked files are deleted. A timeline snapshot is kept first.`)) {
                              void runGitAction("discard", { paths });
                            }
                          }}
                        >
                          <i className="fa-solid fa-trash-can" aria-hidden="true" /> Discard
                        </button>
                        <button
                          type="button"
                          className="gitActionCommit"
                          disabled={gitBusy || !(gitStatus.files ?? []).some((file) => file.staged && !file.outsideProject)}
                          title="Commit the staged files"
                          onClick={() => setGitCommitOpen(true)}
                        >
                          <i className="fa-solid fa-check" aria-hidden="true" /> Commit
                        </button>
                        <button
                          type="button"
                          className="gitActionPull"
                          disabled={gitBusy}
                          title="Pull from the remote. No credentials are stored; a remote that needs a login fails plainly."
                          onClick={() => { if (window.confirm("Pull from the remote? This can change files in the project.")) void runGitAction("pull"); }}
                        >
                          <i className="fa-solid fa-arrow-down" aria-hidden="true" /> Pull
                        </button>
                        <button
                          type="button"
                          className="gitActionPush"
                          disabled={gitBusy}
                          title="Push to the remote. No credentials are stored; a remote that needs a login fails plainly."
                          onClick={() => void runGitAction("push")}
                        >
                          <i className="fa-solid fa-arrow-up" aria-hidden="true" /> Push
                        </button>
                        {gitBusy ? <span className="spinner" /> : null}
                      </div>
                      {gitStatus.upstream ? (
                        <p className="panelText historyReason">
                          {gitStatus.upstream}
                          {gitStatus.ahead ? ` · ${gitStatus.ahead} ahead` : ""}
                          {gitStatus.behind ? ` · ${gitStatus.behind} behind` : ""}
                        </p>
                      ) : null}
                      <h4>Changed files ({(gitStatus.files ?? []).length})</h4>
                      {(gitStatus.files ?? []).length === 0 ? <p className="panelText">Working tree clean.</p> : null}
                      {(gitStatus.files ?? []).map((file) => (
                        <div key={`${file.path}-${file.index}${file.worktree}`} className="historyRow">
                          <span className="historyRowMain">
                            <span className="gitBadges">
                              {file.conflicted ? <span className="gitBadge conflict">conflict</span> : null}
                              {file.untracked ? <span className="gitBadge untracked">untracked</span> : null}
                              {file.staged ? <span className="gitBadge staged">staged</span> : null}
                              {file.unstaged && !file.untracked ? <span className="gitBadge unstaged">modified</span> : null}
                            </span>
                            <button
                              type="button"
                              className="gitFileName"
                              title={file.outsideProject
                                ? "Outside this project folder; shown for context, not editable here"
                                : "Show the diff (staged diff when only staged changes exist)"}
                              disabled={file.outsideProject}
                              onClick={() => void showGitDiff(file.path, file.staged && !file.unstaged)}
                            >
                              {file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                            </button>
                          </span>
                          {!file.outsideProject ? (
                            <span className="historyRowActions">
                              {file.unstaged || file.untracked ? (
                                <button type="button" className="gitActionStage" disabled={gitBusy} title="Stage this file" onClick={() => void runGitAction("stage", { paths: [file.path] })}>
                                  <i className="fa-solid fa-plus" aria-hidden="true" /> Stage
                                </button>
                              ) : null}
                              {file.staged ? (
                                <button type="button" className="gitActionUnstage" disabled={gitBusy} title="Remove this file from the staged changes" onClick={() => void runGitAction("unstage", { paths: [file.path] })}>
                                  <i className="fa-solid fa-minus" aria-hidden="true" /> Unstage
                                </button>
                              ) : null}
                              {file.untracked && file.path !== ".gitignore" ? (
                                <button
                                  type="button"
                                  className="gitActionIgnore"
                                  disabled={gitBusy}
                                  title={`Add ${file.path} to this project's .gitignore so Git stops listing it as untracked`}
                                  onClick={() => void runGitAction("ignore", { paths: [file.path] })}
                                >
                                  <i className="fa-solid fa-eye-slash" aria-hidden="true" /> Ignore
                                </button>
                              ) : null}
                              {file.unstaged || file.untracked ? (
                                <button
                                  type="button"
                                  className="gitActionDiscard"
                                  disabled={gitBusy}
                                  title="Discard this file's unstaged changes. A timeline snapshot is kept first."
                                  onClick={() => {
                                    if (window.confirm(`Discard changes in ${file.path}?${file.untracked ? " The untracked file is deleted." : ""} A timeline snapshot is kept first.`)) {
                                      void runGitAction("discard", { paths: [file.path] });
                                    }
                                  }}
                                >
                                  <i className="fa-solid fa-trash-can" aria-hidden="true" /> Discard
                                </button>
                              ) : null}
                              {file.staged && file.unstaged ? (
                                <button type="button" className="historyDiffButton" title="Diff the staged version" onClick={() => void showGitDiff(file.path, true)}>
                                  <i className="fa-solid fa-code-compare" aria-hidden="true" /> Staged diff
                                </button>
                              ) : null}
                            </span>
                          ) : null}
                          {gitDiffView?.path === file.path ? (
                            <div className="historyDiff">
                              <p className="panelText">{gitDiffView.staged ? "Staged diff" : "Working-tree diff"}</p>
                              {gitDiffView.diff ? <DiffView diff={gitDiffView.diff} /> : <p className="panelText">No diff.</p>}
                            </div>
                          ) : null}
                        </div>
                      ))}
                      <h4>Commit history</h4>
                      {(gitStatus.log ?? []).length === 0 ? <p className="panelText">No commits yet.</p> : null}
                      {(gitStatus.log ?? []).map((entry) => (
                        <p key={entry.hash} className="gitLogRow" title={`${entry.hash}\n${entry.author} · ${entry.date}`}>
                          <code>{entry.short}</code> {entry.subject}
                          <span className="historyReason"> — {entry.author}, {new Date(entry.date).toLocaleDateString()}</span>
                        </p>
                      ))}
                    </>
                  ) : null}
                  {!gitStatus && !gitNote ? <p className="panelText">Reading Git status…</p> : null}
                </div>
                {gitCommitOpen && gitStatus?.isRepo ? (
                  <div className="modalOverlay" onClick={() => setGitCommitOpen(false)}>
                    <div className="modal" role="dialog" aria-label="Commit staged files" onClick={(event) => event.stopPropagation()}>
                      <h2>Commit staged files</h2>
                      <p className="panelText">
                        {(gitStatus.files ?? []).filter((file) => file.staged).map((file) => file.path).join(", ") || "Nothing staged."}
                      </p>
                      <div className="gitCommitBox">
                        <input
                          autoFocus
                          value={commitMessage}
                          placeholder="Commit message"
                          onChange={(event) => setCommitMessage(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && commitMessage.trim()) {
                              void runGitAction("commit", {
                                message: commitMessage.trim(),
                                authorName: gitIdentity.name.trim(),
                                authorEmail: gitIdentity.email.trim(),
                              });
                            }
                          }}
                        />
                        <div className="entryForm">
                          <input
                            value={gitIdentity.name}
                            placeholder="Author name (if repo has none)"
                            title="Used only when the repo has no local git identity. Kept in this browser."
                            onChange={(event) => {
                              const next = { ...gitIdentity, name: event.target.value };
                              setGitIdentity(next);
                              localStorage.setItem("codecelot.gitIdentity", JSON.stringify(next));
                            }}
                          />
                          <input
                            value={gitIdentity.email}
                            placeholder="Author email"
                            title="Used only when the repo has no local git identity. Kept in this browser."
                            onChange={(event) => {
                              const next = { ...gitIdentity, email: event.target.value };
                              setGitIdentity(next);
                              localStorage.setItem("codecelot.gitIdentity", JSON.stringify(next));
                            }}
                          />
                        </div>
                        <p className="panelText">Hooks and signing are not run. Nothing is pushed.</p>
                      </div>
                      <div className="modalActions">
                        <button type="button" onClick={() => setGitCommitOpen(false)}>Cancel</button>
                        <button
                          type="button"
                          disabled={gitBusy || !commitMessage.trim() || !(gitStatus.files ?? []).some((file) => file.staged)}
                          onClick={() => void runGitAction("commit", {
                            message: commitMessage.trim(),
                            authorName: gitIdentity.name.trim(),
                            authorEmail: gitIdentity.email.trim(),
                          })}
                        >
                          {gitBusy ? <span className="spinner" /> : null} Commit
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
                {gitBranchOpen && gitStatus?.isRepo ? (
                  <div className="modalOverlay" onClick={() => setGitBranchOpen(false)}>
                    <div className="modal" role="dialog" aria-label="Create branch" onClick={(event) => event.stopPropagation()}>
                      <h2>Create branch</h2>
                      <div className="gitCommitBox">
                        <input
                          autoFocus
                          value={newBranchName}
                          placeholder="new branch name"
                          onChange={(event) => setNewBranchName(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && newBranchName.trim()) {
                              void runGitAction("branch-create-switch", { branch: newBranchName.trim() });
                            }
                          }}
                        />
                      </div>
                      <div className="modalActions">
                        <button type="button" onClick={() => setGitBranchOpen(false)}>Cancel</button>
                        <button
                          type="button"
                          disabled={gitBusy || !newBranchName.trim()}
                          title="Create this branch without switching"
                          onClick={() => void runGitAction("branch-create", { branch: newBranchName.trim() })}
                        >
                          Create only
                        </button>
                        <button
                          type="button"
                          disabled={gitBusy || !newBranchName.trim()}
                          title="Create this branch and switch to it"
                          onClick={() => void runGitAction("branch-create-switch", { branch: newBranchName.trim() })}
                        >
                          Create and switch
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </>
) : activeTab === "Console" ? (
              <>
                <div className="panelHeading stickyPanelHeader">
                  <span>Console</span>
                  <span className="lightbulb" title={tabHelp.Console}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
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
                <Suspense fallback={<p className="panelText">Loading terminal…</p>}>
                <TerminalPanel
                  project={project}
                  onSessionChange={() => {
                    if (!project) return;
                    void loadEntries(project).then(() => loadProjectFiles(project)).catch(() => {});
                    void refreshCheckpoints().catch(() => {});
                  }}
                />
                </Suspense>
              </>
            ) : activeTab === "About" ? (
              <>
                <div className="panelHeading stickyPanelHeader">
                  <span>About</span>
                  <span className="lightbulb" title={tabHelp.About}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                </div>
                <p className="panelText">
                  Standalone Codecelot. Projects live in the workspace folder; only that folder is shared
                  with the container.
                </p>
                <p className="panelText">
                  Block descriptions, ports, box positions, rules, and performance history live in .codecelot/project.json inside each
                  project (hidden from the tree). Settings and last session live in this browser for now.
                </p>
                <p className="panelText">Update from the install folder with ./update.sh (or ./install.sh on startup): it checks the repo, asks first, and only fast-forwards a clean checkout, so uncommitted changes are never overwritten. The editor cannot update itself from inside its container.</p>
                <p className="panelText">Icons: Font Awesome Free solid, by Fonticons, Inc. (CC BY 4.0 icons, SIL OFL 1.1 font).</p>
                <p className="panelText">Graph, editor, Project tree, unit tests, rules, performance, Debugger, Build, Run, and Console work. Agent chat uses direct model APIs (proposals) or the OpenCode harness in its own container (checkpoint first, then direct edits). Keys and harness logins live outside the workspace. Rules are labelled by check strength; generated cases are not a proof, and only a Z3-checked model earns the proof label.</p>
              </>
            ) : (
              <>
                <div className="panelHeading">
                  <span>{tabLabels[activeTab]}</span>
                  <span className="lightbulb" title={tabHelp[activeTab]}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                </div>
                <p className="panelText">Not wired yet in the standalone version.</p>
              </>
            )}
          </div>
        </div>
      )}
    </aside>
  );

  return (
    <div className={singleView ? "app singleViewApp" : "app"}>
      <header className="topBar">
        <span className="logo"><OcelotMark size={24} />Codecelot</span>
        <button type="button" onClick={() => setProjectModalOpen(true)}>
          <i className="fa-solid fa-diagram-project" aria-hidden="true" /> Project
          <i className="fa-solid fa-chevron-down" aria-hidden="true" />
        </button>
        <button
          type="button"
          title="View layout, providers, shortcuts, linting, auto-fix"
          onClick={() => { setSettingsSaved(false); setSettingsModalOpen(true); }}
        >
          <i className="fa-solid fa-gear" aria-hidden="true" /> Settings
        </button>
        <span className="topStatus">
          {project ? `${project}${currentFile ? ` · ${currentFile}` : ""}` : "no project open"}
        </span>
        {busy ? <span className="busyNote"><span className="spinner" /> {busy}…</span> : null}
        <span className="serverState">
          {serverState === "connected" ? `workspace: ${workspaceName}` : "connecting…"}
        </span>
      </header>

      <main
        className={singleView ? "workspace slotWorkspace singleViewWorkspace" : "workspace slotWorkspace"}
        style={singleView ? undefined : {
          gridTemplateColumns: `${slotTrack("left")} minmax(0, 1fr) ${slotTrack("right")}`,
          gridTemplateRows: `${slotTrack("top")} minmax(0, 1fr) ${slotTrack("bottom")}`,
        }}
      >
        {!singleView && !occupantOf(layout, "centre") ? (
          <section className="centrePlaceholder" aria-label="Centre">
            <p>{layout.poppedOut.length ? "The centre view is in its own window." : "Nothing sits in the centre right now."}</p>
            {layout.poppedOut.map((view) => (
              <button key={view} type="button" onClick={() => bringBack(view)}>Bring back {viewLabels[view]}</button>
            ))}
          </section>
        ) : null}
        {viewVisible("tools") ? inspector : null}
        {viewVisible("graph") ? (
        <section
          className={`graphPane slot-${layout.slots.graph ?? layout.home.graph}${graphCollapsed ? " collapsed" : ""}`}
          aria-label="Graph view"
          style={singleView ? undefined : { gridArea: layout.slots.graph ?? undefined }}
        >
          {slotResizeHandle("graph")}
          {graphCollapsed ? collapsedViewRail("graph") : null}
          <div className="graphBar">
            {collapseButton("graph")}
            <div className="fileTabs" role="tablist" aria-label="Open files">
              {openTabs.map((tab) => {
                const dirty = dirtyFiles.includes(tab.path);
                return (
                  <span
                    key={tab.path}
                    role="tab"
                    aria-selected={tab.path === currentFile}
                    title={`${tab.path}${tab.preview ? " (preview — double-click to keep open)" : ""}`}
                    className={[
                      "fileTab",
                      tab.path === currentFile ? "active" : "",
                      tab.preview ? "preview" : "",
                      isTestFile(tab.path) ? "testFile" : "",
                    ].filter(Boolean).join(" ")}
                    onClick={() => void openFile(project, tab.path, "activate").catch((error) => log(String(error)))}
                    onDoubleClick={() => setOpenTabs((previous) => pinFileTab(previous, tab.path))}
                    onMouseDown={(event) => {
                      if (event.button === 1) {
                        event.preventDefault();
                        void closeOpenTab(tab.path);
                      }
                    }}
                  >
                    <span className="fileTabName">{tab.path.split("/").pop()}</span>
                    {isTestFile(tab.path) ? <span className="testBadge">TEST</span> : null}
                    {dirty ? <span className="fileTabDirty" title="Unsaved changes" aria-label="Unsaved changes" /> : null}
                    <button
                      type="button"
                      className="fileTabClose"
                      title={`Close ${tab.path}`}
                      aria-label={`Close ${tab.path}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        void closeOpenTab(tab.path);
                      }}
                    >
                      <i className="fa-solid fa-xmark" aria-hidden="true" />
                    </button>
                  </span>
                );
              })}
              {openTabs.length === 0 ? <span className="muted">No file open — pick one in the Project tree</span> : null}
            </div>
            <div className="graphCreate">
              <button type="button" className="graphAction nodeAction" title="Add a new code block to the open file" disabled={!currentFile} onClick={() => { setActiveTab("Project"); setNewBlockForm({ name: "", kind: "function", description: "", inputs: "input", outputs: "result" }); }}><i className="fa-solid fa-square-plus" aria-hidden="true" /> Node</button>
              <button type="button" className="graphAction classAction" title="Add a class with constructor and method to the open file" disabled={!currentFile} onClick={() => { setActiveTab("Project"); setNewBlockForm({ name: "NewClass", kind: "class", description: "", inputs: "name", outputs: "instance" }); }}><i className="fa-solid fa-cubes" aria-hidden="true" /> Class</button>
              <button
                type="button"
                className="graphAction exportAction"
                title={selectedBlock ? (selectedBlock.exported ? `Stop exporting ${selectedBlock.name}` : `Export ${selectedBlock.name} so other files can import it`) : "Select a block, then Export shares it with other files"}
                disabled={!selectedBlock || selectedBlock.kind === "import"}
                onClick={() => { if (selectedBlock) void toggleExport(currentFile, selectedBlock); }}
              >
                <i className="fa-solid fa-upload" aria-hidden="true" /> Export
              </button>
              <button
                type="button"
                className="graphAction importAction"
                title="Import another file's exported block: use the down arrow beside it in the Project tree"
                disabled={!currentFile}
                onClick={() => { setActiveTab("Project"); setViewCollapsed("tools", false); }}
              >
                <i className="fa-solid fa-download" aria-hidden="true" /> Import
              </button>
              <button type="button" className="graphAction groupAction" title="Draw a visual group around the selected block, or every block when none is selected" disabled={blocks.length === 0} onClick={() => void createGroup()}><i className="fa-solid fa-object-group" aria-hidden="true" /> Group</button>
              <details className="sampleInput">
                <summary
                  className="graphAction sampleInputSummary"
                  title="Sample JSON given to every block on Run graph, Step, runtime rules, and Debugger. Values wired from blocks it calls override these fields."
                >
                  <i className="fa-solid fa-flask" aria-hidden="true" /> Sample input
                  <i className="fa-solid fa-chevron-right sampleInputChevron" aria-hidden="true" />
                </summary>
                <div className="sampleInputPanel">
                  <label>
                    Sample input (JSON)
                    <textarea
                      className="runInput"
                      rows={4}
                      spellCheck={false}
                      value={runInputText}
                      onChange={(event) => setRunInputText(event.target.value)}
                    />
                  </label>
                </div>
              </details>
              {duplicateBlocks(projectFiles).map((entry) => (
              <span key={entry.name} className="duplicateChip" title={`Declared in ${entry.files.join(" and ")}. Runs use ${entry.winner} (later file wins). Rename one to be sure.`}>
                <i className="fa-solid fa-triangle-exclamation" aria-hidden="true" /> {entry.name}: runs {entry.winner}
              </span>
            ))}
            {errorAnnotation && graphScope === "block" ? (
              <span className="liveChip liveChipError" title={`Error in ${errorAnnotation.file}${errorAnnotation.blockName ? ` (${errorAnnotation.blockName})` : ""}: ${errorAnnotation.message}`}>
                <i className="fa-solid fa-triangle-exclamation" aria-hidden="true" /> {errorAnnotation.file}{errorAnnotation.blockName ? ` · ${errorAnnotation.blockName}` : ""}: {errorAnnotation.message}
              </span>
            ) : null}
            {lastLive ? (
              <span
                className={isLiveEventError(lastLive.event) ? "liveChip liveChipError" : "liveChip"}
                title={`Live request ${isLiveEventError(lastLive.event) ? "failed" : "matched"}: ${lastLive.matches.map((match) => `${match.blockName} (${match.file})`).join(", ")}`}
              >
                <i className={isLiveEventError(lastLive.event) ? "fa-solid fa-triangle-exclamation" : "fa-solid fa-bolt"} aria-hidden="true" /> {liveEventLabel(lastLive.event)} → {lastLive.matches.map((match) => match.blockName).join(", ")}
              </span>
            ) : null}
            {classInside ? <button type="button" title="Back to the whole file graph" onClick={() => setClassInside("")}><i className="fa-solid fa-arrow-left" aria-hidden="true" /> {classInside} inside</button> : null}
            </div>
            <span className="lightbulb" title="Graph of the open file's code blocks. Click a box to edit it and start a chain, hold Shift to highlight connected next blocks, shift-click to add one, drag to move, right-drag to pan, Shift+scroll to zoom.">
              <i className="fa-solid fa-lightbulb" aria-hidden="true" />
            </span>
          </div>
          <div className="graphScopeBar" role="group" aria-label="Graph scope level">
            {graphScopes.map((scope) => (
              <button
                key={scope.id}
                type="button"
                className={graphScope === scope.id ? "graphScopeButton active" : "graphScopeButton"}
                title={scope.hint}
                aria-pressed={graphScope === scope.id}
                onClick={() => selectGraphScope(scope.id)}
              >{scope.label}</button>
            ))}
            {scopeTrail.length ? (
              <button type="button" className="graphScopeButton" title="Back up the delve trail, restoring scope, selection and file" onClick={backScopeTrail}>
                <i className="fa-solid fa-arrow-left" aria-hidden="true" /> Back
              </button>
            ) : null}
            {scopeTrail.length ? (
              <span className="graphScopeFocus" title="Delve trail: scopes you came down through">
                {[...scopeTrail.map((step) => graphScopes.find((scope) => scope.id === step.scope)?.label ?? step.scope),
                  graphScopes.find((scope) => scope.id === graphScope)?.label ?? graphScope].join(" › ")}
              </span>
            ) : null}
            {scopeFocus ? <span className="graphScopeFocus" title="Drilled into this app group">{scopeFocus}</span> : null}
            <span className="graphScopeZoom">
              <button
                type="button"
                className="graphScopeZoomButton"
                title="Zoom out one scope level (up)"
                aria-label="Zoom out one scope level (up)"
                disabled={scopeUp(graphScope) === null}
                onClick={graphScopeUp}
              ><i className="fa-solid fa-magnifying-glass-minus" aria-hidden="true" /></button>
              <button
                type="button"
                className="graphScopeZoomButton"
                title="Zoom in one scope level (down)"
                aria-label="Zoom in one scope level (down)"
                disabled={scopeDown(graphScope) === null}
                onClick={graphScopeDown}
              ><i className="fa-solid fa-magnifying-glass-plus" aria-hidden="true" /></button>
            </span>
          </div>

          <div
            className="graphCanvas"
            ref={graphRef}
            onContextMenu={(event) => event.preventDefault()}
            onPointerDown={(event) => {
              if (event.button === 1 || event.button === 2) {
                event.preventDefault();
                dragRef.current = { kind: "pan", button: event.button, moved: false, deselectOnClick: false, startX: event.clientX, startY: event.clientY, originX: pan.x, originY: pan.y };
              } else if (event.button === 0) {
                // Empty background deselects on release if it stays a
                // click; blocks, group headers, and controls handle
                // their own pointer down (and stop it reaching here).
                const target = event.target as HTMLElement;
                if (target.closest(".block, .visualGroupHeader, .graphControls, button")) return;
                dragRef.current = { kind: "pan", button: 0, moved: false, deselectOnClick: true, startX: event.clientX, startY: event.clientY, originX: pan.x, originY: pan.y };
              }
            }}
          >
            <div
              className="graphWorld"
              style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
            >
              {graphScope !== "block" ? (
                <>
                  <svg className="wireLayer" width="4000" height="3000">
                    {scopeGraph.wires.map((wire) => {
                      const from = scopeGraph.nodes.find((node) => node.id === wire.from);
                      const to = scopeGraph.nodes.find((node) => node.id === wire.to);
                      if (!from || !to) return null;
                      const fromSize = blockSizes[`scope::${from.id}`] ?? { width: 320, height: 160 };
                      const toSize = blockSizes[`scope::${to.id}`] ?? { width: 320, height: 160 };
                      return (
                        <path
                          key={wire.key}
                          d={rectWirePath(
                            { x: from.x, y: from.y, width: fromSize.width, height: fromSize.height },
                            { x: to.x, y: to.y, width: toSize.width, height: toSize.height },
                          )}
                          className={`wire scopeWire scopeWire-${wire.kind}`}
                        >
                          <title>{wire.label}{wire.count > 1 ? ` (${wire.count})` : ""}</title>
                        </path>
                      );
                    })}
                  </svg>
                  {scopeGraph.nodes.map((node) => {
                    const nodeError = scopeNodeHasError(node, graphErrorFiles);
                    const nodeEntries = scopeNodeEntryPoints(node, projectEntryPoints);
                    return (
                    <article
                      key={node.id}
                      ref={observeBlockSize(`scope::${node.id}`)}
                      className={["block scopeNode", node.id === selectedScopeNode ? "selected" : "", nodeEntries.length ? "entryPick" : "", nodeError ? "failed" : ""].filter(Boolean).join(" ")}
                      style={{ left: node.x, top: node.y, width: 320 }}
                      title={`${node.detail}${node.drillScope ? " — double-click to drill down" : ""}`}
                      onPointerDown={(event) => { event.stopPropagation(); setSelectedScopeNode(node.id); }}
                      onDoubleClick={() => drillScopeNode(node)}
                    >
                      <header className="blockHeader"><span>{node.label}</span><span className="blockKind">{node.kind}</span></header>
                      <p className="blockDescription">{node.detail}</p>
                      <div className="blockStatus">
                        <span>{node.files.length} files · {node.blockCount} blocks</span>
                        <span>{node.drillScope ? "double-click to drill down" : "outside the project"}</span>
                      </div>
                      {nodeEntries.length ? (
                        <div className="blockStatus scopeNodeEntry">
                          <span>▶ {nodeEntries.length} starting point{nodeEntries.length === 1 ? "" : "s"}: {nodeEntries.slice(0, 4).map((entry) => `${entry.blockName} (${entry.label})`).join(", ")}{nodeEntries.length > 4 ? ` +${nodeEntries.length - 4} more` : ""}</span>
                          <span>
                            <button type="button" className="graphScopeButton" title={`Run the graph from ${node.label}'s starting point`} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); setSelectedScopeNode(node.id); runScopeNode(node); }}>▶ Run</button>
                            {node.drillScope ? <button type="button" className="graphScopeButton" title="Delve deeper to inspect the call chain inside; Back returns here" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); setSelectedScopeNode(node.id); drillScopeNode(node); }}>Delve ›</button> : null}
                          </span>
                        </div>
                      ) : node.drillScope ? (
                        <div className="blockStatus">
                          <span><button type="button" className="graphScopeButton" title="Delve deeper to inspect the call chain inside; Back returns here" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); setSelectedScopeNode(node.id); drillScopeNode(node); }}>Delve ›</button></span>
                        </div>
                      ) : null}
                      {nodeError ? (
                        <div className="blockStatus scopeNodeError">
                          <span>✕ error{errorAnnotation && node.files.includes(errorAnnotation.file)
                            ? ` in ${errorAnnotation.file}: ${errorAnnotation.message}`
                            : " in this part — drill down to see it"}</span>
                        </div>
                      ) : null}
                    </article>
                    );
                  })}
                  {scopeGraph.nodes.length === 0 ? <p className="graphEmpty">No code files found for this scope yet.</p> : null}
                </>
              ) : (<>
              <svg className="wireLayer" width="4000" height="3000">
                {wires.map((wire) => {
                  const fromHit = liveHits[`${currentFile}::${wire.from.id}`];
                  const toHit = liveHits[`${currentFile}::${wire.to.id}`];
                  return (
                    <path
                      key={wire.key}
                      d={rectWirePath(blockRect(wire.from.id), blockRect(wire.to.id))}
                      className={[
                        "wire",
                        wire.from.id === failedBlockId || wire.to.id === failedBlockId || (blockResults[wire.from.id] && !blockResults[wire.from.id].ok) || (blockResults[wire.to.id] && !blockResults[wire.to.id].ok) ? "failedWire" : "",
                        chainWireKeys.has(`${wire.from.id}->${wire.to.id}`) ? "chainWire" : "",
                        callPathWireKeys.has(`${wire.from.id}->${wire.to.id}`) ? "callPathWire" : "",
                        shiftHeld && effectiveChainIds[effectiveChainIds.length - 1] === wire.from.id && chainCandidateIds.includes(wire.to.id) ? "chainCandidateWire" : "",
                        fromHit && !fromHit.ok || toHit && !toHit.ok ? "liveWireError" : fromHit || toHit ? "liveWire" : "",
                      ].filter(Boolean).join(" ")}
                    />
                  );
                })}
                {externalCallers.map((caller) => {
                  const from = externalCallerPosition(caller);
                  const state = externalCallerState(
                    caller, liveHits[`${currentFile}::${caller.entryBlockId}`],
                    blockResults[caller.entryBlockId]);
                  // Incoming drops from the circle into the entry
                  // top; outgoing leaves the entry bottom to the
                  // circle below. Vertical bends either way.
                  const incoming = from.direction === "incoming";
                  return (
                    <path
                      key={`wire-${currentFile}::${caller.id}`}
                      d={externalWirePath(
                        { centerX: from.x + 92, ringTop: from.y + 4, ringBottom: from.y + 58 },
                        blockRect(caller.entryBlockId),
                        incoming ? "incoming" : "outgoing",
                      )}
                      className={["wire externalWire", caller.id === selectedExternalCallerId || caller.entryBlockId === selectedBlockId ? "externalWireSelected" : "", state === "live" ? "liveWire" : state === "error" ? "liveWireError" : state === "ran" ? "externalWireRan" : ""].filter(Boolean).join(" ")}
                    >
                      <title>{caller.label} → {caller.entryBlockName}: {caller.incoming}</title>
                    </path>
                  );
                })}
              </svg>
              {metadata.groups.filter((group) => group.file === currentFile).map((group) => {
                const memberBlocks = blocks.filter((block) => group.members.includes(block.name));
                if (memberBlocks.length === 0) return null;
                const points = memberBlocks.map((block) => positions[block.id] ?? { x: 40, y: 40 });
                const minX = Math.min(...points.map((point) => point.x)) - 16;
                const minY = Math.min(...points.map((point) => point.y)) - 44;
                const maxX = Math.max(...memberBlocks.map((block) => { const rect = blockRect(block.id); return rect.x + rect.width; })) + 16;
                const maxY = Math.max(...memberBlocks.map((block) => { const rect = blockRect(block.id); return rect.y + rect.height; })) + 16;
                return (
                  <div
                    key={group.id}
                    className="visualGroup"
                    style={{ left: minX, top: minY, width: maxX - minX, height: maxY - minY, borderColor: group.color }}
                  >
                    <div
                      className="visualGroupHeader"
                      style={{ color: group.color }}
                      title="Drag to move every block in this group"
                      onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        event.stopPropagation();
                        setSelectedGroupId(group.id);
                        const origins: Record<string, { x: number; y: number }> = {};
                        for (const block of memberBlocks) origins[block.id] = positions[block.id] ?? { x: 40, y: 40 };
                        dragRef.current = { kind: "group", groupId: group.id, startX: event.clientX, startY: event.clientY, origins };
                      }}
                    >
                      <i className="fa-solid fa-object-group" aria-hidden="true" /> {group.name}
                    </div>
                  </div>
                );
              })}
              {classInside ? (() => {
                const classBlock = blocks.find((block) => block.name === classInside && block.kind === "class");
                if (!classBlock) return null;
                return (
                  <div className="classInside">
                    <div className="panelHeading">
                      <span>{classBlock.name} inside</span>
                      <span className="blockKind">API out: instance{classBlock.members.length ? `, ${classBlock.members.join(", ")}` : ""}</span>
                      <button type="button" className="iconButton" onClick={() => setClassInside("")}><i className="fa-solid fa-arrow-left" aria-hidden="true" /> File</button>
                    </div>
                    <div className="classMembers">
                      {classBlock.memberBlocks.map((member, index) => (
                        <article
                          key={member.name}
                          className="block classMember"
                          style={{ left: 40 + index * 340, top: 90 }}
                          onPointerDown={(event) => { event.stopPropagation(); selectMember(classBlock, member.name); }}
                        >
                          <header className="blockHeader"><span>{member.name}</span><span className="blockKind">{member.name === "constructor" ? "constructor" : "method"}</span></header>
                    <p className="blockDescription">{metadata.blocks[metaKey(currentFile, `${classBlock.name}.${member.name}`)]?.description || (member.name === "constructor" ? `Receives what ${classBlock.name} receives; its outputs feed the methods.` : `Part of the ${classBlock.name} API.`)}</p>
                          <div className="blockPorts"><span>in: {member.inputs.join(", ") || "—"}</span><span>out: {member.name}</span></div>
                          <div className="blockStatus"><span>inside {classBlock.name}</span><span>lines {member.startLine}–{member.endLine}</span><span>click to edit this method</span></div>
                        </article>
                      ))}
                      {classBlock.members.length === 0 ? <p className="graphEmpty">No constructor or methods found in {classBlock.name} yet.</p> : null}
                    </div>
                  </div>
                );
              })() : null}
              {blocks.map((block) => {
                const position = positions[block.id] ?? { x: 40, y: 40 };
                const saved = metadata.blocks[metaKey(currentFile, block.name)];
                const liveHit = liveHits[`${currentFile}::${block.id}`];
                // A manual run newer than the last live hit wins the
                // box; otherwise Run graph looks like it did nothing
                // while the project is running.
                const showRunResult = Boolean(blockResults[block.id])
                  && (!liveHit || blockResultsAt >= liveHit.at);
                const blockDiagnostics = lspByBlock.get(block.id) ?? [];
                const blockWorst = worstSeverity(blockDiagnostics);
                const perfRow = perfRowByKey.get(metaKey(currentFile, block.name));
                return (
                  <article
                    key={block.id}
                    ref={observeBlockSize(`${currentFile}::${block.id}`)}
                    className={[
                      "block",
                      block.id === selectedBlockId ? "selected" : "",
                      selectedExternalCaller?.entryBlockId === block.id ? "externalLinked" : "",
                      selectedBlockParents.has(block.id) ? "chainParent" : "",
                      selectedBlockNext.has(block.id) ? "chainNext" : "",
                      effectiveChainIds.includes(block.id) ? "inChain" : "",
                      entryPick.some((entry) => entry.blockId === block.id) ? "entryPick" : "",
                      chainCandidateIds.includes(block.id) ? "chainCandidate" : "",
                      block.id === highlightBlockId ? "highlighted" : "",
                      block.id === failedBlockId || (showRunResult && blockResults[block.id] && !blockResults[block.id].ok) ? "failed" : "",
                      showRunResult && blockResults[block.id]?.skipped ? "notProbed" : "",
                      blockWorst === 1 ? "hasDiagnostics" : blockWorst === 2 ? "hasWarnings" : "",
                      liveHit ? "liveHit" : "",
                      liveHit && !liveHit.ok ? "liveHitError" : "",
                      stepState?.currentId === block.id ? "stepping" : "",
                      callPathIndex.has(block.id) ? "inCallPath" : "",
                      debugPause?.block.id === block.id ? "debugPaused" : "",
                      heatView && perfRow ? "heatBlock" : "",
                    ].filter(Boolean).join(" ")}
                    style={{
                      left: position.x, top: position.y,
                      ...(heatView && perfRow ? { "--heat": perfRow.heat } as React.CSSProperties : {}),
                    }}
                    title={blockDiagnostics.length
                      ? `${block.name}: ${blockDiagnostics.map((entry) => `line ${entry.line + 1} ${entry.message}`).join(" · ").slice(0, 300)}`
                      : chainCandidateIds.includes(block.id)
                        ? `Shift-click to add ${block.name} to the chain`
                        : "Click to select and start a chain. Hold Shift to see connected next blocks."}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return;
                      event.stopPropagation();
                      if (event.shiftKey) {
                        const result = applyChainClick(
                          effectiveChainIds,
                          block.id,
                          wires.map((wire) => ({ fromId: wire.from.id, toId: wire.to.id })),
                          true,
                        );
                        if (result.action === "rejected") {
                          const last = blocks.find((entry) => entry.id === effectiveChainIds[effectiveChainIds.length - 1]);
                          setChainNote(last
                            ? `${block.name} is not connected after ${last.name}. Shift-click a highlighted block.`
                            : "Click a block first, then hold Shift to build a chain.");
                          return;
                        }
                        setChainIds(result.chain.length ? result.chain : [block.id]);
                        setChainResults([]);
                        setChainNote("");
                        const nextSelected = result.action === "truncate"
                          ? blocks.find((entry) => entry.id === result.chain[result.chain.length - 1])
                          : block;
                        if (nextSelected) selectBlock(nextSelected);
                        return;
                      }
                      setChainIds([block.id]);
                      setChainResults([]);
                      setChainNote("");
                      setEntryPickSelection("");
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
                      <span>
                        {callPathIndex.has(block.id) ? (
                          <span className="chainBadge callPathBadge" aria-label={`Call path step ${(callPathIndex.get(block.id) ?? 0) + 1}`}>
                            {(callPathIndex.get(block.id) ?? 0) + 1}
                          </span>
                        ) : effectiveChainIds.includes(block.id) ? (
                          <span className="chainBadge" aria-label={`Graph chain step ${effectiveChainIds.indexOf(block.id) + 1}`}>
                            {effectiveChainIds.indexOf(block.id) + 1}
                          </span>
                        ) : null}
                        <button
                          type="button"
                          className="blockBreakpointButton"
                          title={debuggerState.breakpoints.some((entry) => entry.file === currentFile && entry.blockName === block.name && entry.kind === "block")
                            ? `Remove breakpoint on ${block.name}`
                            : `Pause before ${block.name} runs (block breakpoint)`}
                          aria-label={`Toggle breakpoint on ${block.name}`}
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => { event.stopPropagation(); toggleBlockBreakpoint(block); }}
                        >
                          <i className={`fa-solid fa-circle${debuggerState.breakpoints.some((entry) => entry.file === currentFile && entry.blockName === block.name)
                            ? " breakpointIcon" : " breakpointIconOff"}`} aria-hidden="true" />
                          {debuggerState.breakpoints.filter((entry) => entry.file === currentFile && entry.blockName === block.name && entry.kind === "line").length
                            ? <span className="breakpointCount">{debuggerState.breakpoints.filter((entry) => entry.file === currentFile && entry.blockName === block.name && entry.kind === "line").length}</span>
                            : null}
                        </button>
                        {block.name}
                      </span>
                      <span className="blockKind">
                        {blockDiagnostics.length ? (
                          <span className={`diagnosticBadge severity${blockWorst}`} aria-label={`${blockDiagnostics.length} diagnostics (language server and ESLint)`}>
                            {blockWorst === 1 ? "✕" : "⚠"} {blockDiagnostics.length}
                          </span>
                        ) : null}
                        {block.kind}
                        {block.exported ? " · exported" : ""}
                        {block.kind === "import" && block.source ? ` · ${block.source}` : ""}
                      </span>
                    </header>
                    {heatView && perfRow ? (
                      <div
                        className="heatLine"
                        title={`Last run: ${perfRow.lastCalls} calls, ${perfRow.lastMs.toFixed(2)} ms self (${Math.round(perfRow.share * 100)}% share), avg ${perfRow.lastAverageMs.toFixed(2)} ms${perfRow.regressionReasons.length ? ` · ${perfRow.regressionReasons.join("; ")}` : ""}${perfRow.budgetBreaches.length ? ` · ${perfRow.budgetBreaches.join("; ")}` : ""}`}
                      >
                        <span className="heatBar" aria-hidden="true"><span style={{ width: `${Math.max(4, perfRow.heat * 100)}%` }} /></span>
                        <span>{perfRow.lastCalls} calls · {perfRow.lastMs.toFixed(2)} ms · {Math.round(perfRow.share * 100)}%</span>
                        {perfRow.regression === "regression" ? <span className="perfBadge perfBadgeBad">regression</span> : null}
                        {perfRow.budgetBreaches.length ? <span className="perfBadge perfBadgeBad">budget</span> : null}
                      </div>
                    ) : null}
                    <p className="blockDescription">
                      {saved?.description || "No description yet. Select the box and write one in the Project panel."}
                    </p>
                    <div className="blockPorts">
                      <span>in: {saved?.inputs ?? (block.inputs.join(", ") || "—")}</span>
                      <span>out: {saved?.outputs ?? (block.outputs.join(", ") || "—")}</span>
                    </div>
                    {selectedSnapshot?.blockId === block.id && selectedSnapshotWatchRows.length ? (
                      <div className="blockWatchPins">
                        {selectedSnapshotWatchRows.map((watch) => (
                          <span key={watch.id} className={watch.changed ? "watchPinChanged" : ""}>
                            <i className="fa-solid fa-thumbtack" aria-hidden="true" /> {watch.expression} = {watch.ok ? displayValue(watch.value, 200) : `✕ ${watch.error}`}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    <div
                      className="blockStatus"
                      key={showRunResult ? `run-${blockResultsAt}-${blockResults[block.id].ok}` : (liveHit ? `${liveHit.at}-${liveHit.ok}` : "idle")}
                    >
                      {liveHit && !showRunResult ? (
                        <>
                          <span className={liveHit.ok ? "liveStatusLine" : "liveStatusLine liveStatusLineError"}>
                            {liveHit.ok ? "● live:" : "✕ live error:"} {liveHit.label}
                          </span>
                          <span>{block.calls.length ? `calls ${block.calls.join(", ")}` : liveHit.ok ? "served this request" : "failed this request"}</span>
                          <span>lines {block.startLine}–{block.endLine}</span>
                        </>
                      ) : showRunResult ? (
                        <>
                          <span>{displayValue(blockResults[block.id].input, 500)}</span>
                          <span>
                            {blockResults[block.id].skipped
                              ? `◌ not probed: ${blockResults[block.id].skipped}`
                              : blockResults[block.id].ok
                                ? `-> ${displayValue(blockResults[block.id].output, 500)}`
                                : `✕ failed: ${blockResults[block.id].error}`}
                          </span>
                          <span>{blockResults[block.id].durationMs.toFixed(2)} ms</span>
                        </>
                      ) : entryPick.some((entry) => entry.blockId === block.id) ? (
                        <>
                          <span>▶ starting point — {entryPick.find((entry) => entry.blockId === block.id)?.label}</span>
                          <span>click this node, then Run graph again</span>
                          <span>lines {block.startLine}–{block.endLine}</span>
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
              {externalCallers.some((caller) => externalCallerDirection(caller) === "incoming") ? (
                <div className="externalBandLabel" style={{
                  left: Math.min(...blocks.map((block) => (positions[block.id] ?? { x: 40 }).x)),
                  top: Math.min(...blocks.map((block) => (positions[block.id] ?? { y: 40 }).y)) - 215,
                }}>↓ incoming callers</div>
              ) : null}
              {externalCallers.some((caller) => externalCallerDirection(caller) === "outgoing") ? (
                <div className="externalBandLabel" style={{
                  left: Math.min(...blocks.map((block) => (positions[block.id] ?? { x: 40 }).x)),
                  top: Math.max(...blocks.map((block) => (positions[block.id] ?? { y: 40 }).y)) + 300,
                }}>↓ outgoing / exports</div>
              ) : null}
              {externalCallers.map((caller) => {
                const position = externalCallerPosition(caller);
                const state = externalCallerState(
                  caller, liveHits[`${currentFile}::${caller.entryBlockId}`],
                  blockResults[caller.entryBlockId]);
                return (
                  <article
                    key={`${currentFile}::${caller.id}`}
                    className={["externalCaller", `externalCaller-${state}`, `externalCaller-${position.direction}`,
                      caller.id === selectedExternalCallerId ? "selected" : "", caller.entryBlockId === selectedBlockId ? "linked" : ""].filter(Boolean).join(" ")}
                    style={{ left: position.x, top: position.y }}
                    title={`${position.direction === "incoming" ? "Incoming caller" : "Outgoing / export"} of ${caller.entryBlockName}: ${caller.label}${caller.callerFile ? ` (${caller.callerFile}:${caller.callerLine})` : ""}. Click for incoming/outgoing data. Drag to move it out of the way. Ctrl+click to jump to the caller.`}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return;
                      event.stopPropagation();
                      setSelectedExternalCallerId(caller.id);
                      if (event.ctrlKey || event.metaKey) { jumpToExternalCaller(caller); return; }
                      dragRef.current = {
                        kind: "external", callerId: caller.id,
                        metaKey: metaKey(currentFile, externalCallerLayoutKey(caller)),
                        moved: false, startX: event.clientX, startY: event.clientY,
                        originX: position.x, originY: position.y,
                      };
                    }}
                  >
                    <span className="externalCallerRing" aria-hidden="true" />
                    <span className="externalCallerLabel">{caller.label}</span>
                    <span className="externalCallerKind">{position.direction === "incoming" ? `↓ ${caller.kind} caller → ${caller.entryBlockName}` : `${caller.entryBlockName} → export ↓`}</span>
                    <span className="externalCallerData">{state === "live" ? "● data passing" : state === "error" ? "✕ error" : state === "ran" ? "✓ ran" : caller.incoming}</span>
                  </article>
                );
              })}
              {currentFile && blocks.length === 0 ? (
                <p className="graphEmpty">No top-level code blocks found in {currentFile} yet.</p>
              ) : null}
              {!currentFile ? <p className="graphEmpty">No file open. Pick a file in the Project tree to see its blocks here.</p> : null}
              </>)}
            </div>
            <div className="graphControls">
              <button type="button" title="Zoom out" aria-label="Zoom out" onClick={() => { setFitOn(false); setZoom((value) => Math.max(0.2, value * 0.9)); }}><i className="fa-solid fa-magnifying-glass-minus" aria-hidden="true" /></button>
              <button type="button" title="Zoom in" aria-label="Zoom in" onClick={() => { setFitOn(false); setZoom((value) => Math.min(2.5, value * 1.1)); }}><i className="fa-solid fa-magnifying-glass-plus" aria-hidden="true" /></button>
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
                <i className="fa-solid fa-expand" aria-hidden="true" /> Fit view{fitOn ? <> <i className="fa-solid fa-check" aria-hidden="true" /></> : null}
              </button>
              <button
                type="button"
                title="Heat view: colour boxes by last-run performance share"
                className={heatView ? "active" : ""}
                onClick={toggleHeatView}
              >
                <i className="fa-solid fa-fire" aria-hidden="true" /> Heat
              </button>
              {popOutButton("graph", "the Graph view")}
            </div>
            <span className="graphHint">Click a block · ◯ external circles: incoming above, exports below · click for data, drag to move, Ctrl+click jumps to caller · Shift-click chains · drag pans · Shift+scroll zooms</span>
          </div>
        </section>
        ) : null}

        {viewVisible("editor") ? (
      <section
        className={`editorPane slot-${layout.slots.editor ?? layout.home.editor}${editorCollapsed ? " collapsed" : ""}`}
        aria-label="Text editor"
        style={singleView ? undefined : { gridArea: layout.slots.editor ?? undefined }}
      >
        {slotResizeHandle("editor")}
        {editorCollapsed ? collapsedViewRail("editor") : null}
        <div className="editorBar">
          {collapseButton("editor")}
          <span
            className="editorTitle"
            title="Drag left or right to slide the title"
            onPointerDown={(event) => { dragRef.current = { kind: "title", startX: event.clientX, originSlide: titleSlide }; }}
            onDoubleClick={() => setTitleSlide(0)}
          >
            <span className="editorTitleInner" style={{ transform: `translateX(${titleSlide}px)` }}>
              {showingTests
                ? testEditor.path
                : currentFile
                  ? editorMode === "member" && selectedMember
                    ? `${currentFile} · ${selectedMember.className}.${selectedMember.memberName}`
                    : editorMode === "block" && selectedBlock
                    ? `${currentFile} · ${selectedBlock.name}`
                    : currentFile
                  : "no file open"}
              {displayDirty ? " · unsaved — graph and linting update on Save file" : ""}
              {highlightBlockId && editorMode === "whole" ? ` · graph highlight: ${blocks.find((block) => block.id === highlightBlockId)?.name ?? ""}` : ""}
            </span>
          </span>
          <span className="lightbulb" title="Text editor. Whole file by default; selecting a box shows only its block. Nothing is rewritten while you type; linting and a simple type check apply on save."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
          {popOutButton("editor", "the Text editor")}
          <button
            type="button"
            className={showingTests ? "magentaButton" : ""}
            title={showingTests ? undefined : "Save, apply linting, and check simple type mismatches. On an already-saved file, Save runs the type check."}
            disabled={showingTests ? !displayDirty || Boolean(busy) : !currentFile || Boolean(busy)}
            onClick={() => void (showingTests ? saveTestEditor() : saveEditor())}
          >
            {busy === "Saving" || busy === "Saving tests" ? <span className="spinner" /> : null}
            {showingTests ? `Save tests (${formatBinding(settings.shortcuts.save)})` : editorMode === "member" ? `Save method (${formatBinding(settings.shortcuts.save)})` : editorMode === "block" ? `Save block (${formatBinding(settings.shortcuts.save)})` : `Save file (${formatBinding(settings.shortcuts.save)})`}
          </button>
        </div>
        {!editorCollapsed ? (
          <>
            <div className="editorToolbar" aria-label="Editor tools">
              <button type="button" className="iconButton" title="Undo (Ctrl+Z). Kept across save and reload." disabled={!undoAvailable} onClick={doUndo}><i className="fa-solid fa-rotate-left" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title="Redo (Ctrl+Shift+Z). Kept across save and reload." disabled={!redoAvailable} onClick={doRedo}><i className="fa-solid fa-rotate-right" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Find (${formatBinding(settings.shortcuts.find)})`} onClick={() => { setFindOpen(!findOpen); setReplaceOpen(false); }}><i className="fa-solid fa-magnifying-glass" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Find and replace (${formatBinding(settings.shortcuts.replace)})`} onClick={() => { setFindOpen(true); setReplaceOpen(!replaceOpen); }}><i className="fa-solid fa-arrow-right-arrow-left" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Duplicate line (${formatBinding(settings.shortcuts.duplicateLine)})`} onClick={() => lineOp(duplicateLine)}><i className="fa-solid fa-copy" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Move line up (${formatBinding(settings.shortcuts.moveLineUp)})`} onClick={() => lineOp((text, start, end) => moveLine(text, start, end, -1))}><i className="fa-solid fa-arrow-up" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Move line down (${formatBinding(settings.shortcuts.moveLineDown)})`} onClick={() => lineOp((text, start, end) => moveLine(text, start, end, 1))}><i className="fa-solid fa-arrow-down" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Delete line (${formatBinding(settings.shortcuts.deleteLine)})`} onClick={() => lineOp(deleteLine)}><i className="fa-solid fa-trash" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Toggle comment (${formatBinding(settings.shortcuts.comment)})`} onClick={() => lineOp(toggleComment)}><i className="fa-solid fa-comment" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Indent (${formatBinding(settings.shortcuts.indent)})`} onClick={() => lineOp((text, start, end) => indentLines(text, start, end, 1, effectiveForFile(showingTests ? testEditor.path : currentFile).lint))}><i className="fa-solid fa-indent" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Outdent (${formatBinding(settings.shortcuts.outdent)})`} onClick={() => lineOp((text, start, end) => indentLines(text, start, end, -1, effectiveForFile(showingTests ? testEditor.path : currentFile).lint))}><i className="fa-solid fa-outdent" aria-hidden="true" /></button>
              <span className="goToLine">
                <input value={goToLineText} placeholder="line" title={`Go to line (${formatBinding(settings.shortcuts.goToLine)})`} onChange={(event) => setGoToLineText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") goToLine(); }} />
                <button type="button" className="iconButton" title="Go to line" onClick={goToLine}><i className="fa-solid fa-arrow-turn-down" aria-hidden="true" /></button>
              </span>
              <button type="button" className="iconButton" title={`Code completion (${formatBinding(settings.shortcuts.completion)}). Language server in the agent container.`} onClick={() => void requestCompletion()}><i className="fa-solid fa-list-check" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Hover information (${formatBinding(settings.shortcuts.hover)})`} onClick={() => void requestHover()}><i className="fa-solid fa-circle-info" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Go to definition (${formatBinding(settings.shortcuts.definition)})`} onClick={() => void requestDefinition()}><i className="fa-solid fa-arrow-right-to-bracket" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Rename symbol (${formatBinding(settings.shortcuts.rename)})`} onClick={() => void requestRename()}><i className="fa-solid fa-pen" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Find references (${formatBinding(settings.shortcuts.references)})`} onClick={() => void requestReferences()}><i className="fa-solid fa-magnifying-glass" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Code actions (${formatBinding(settings.shortcuts.codeActions)})`} onClick={() => void requestCodeActions()}><i className="fa-solid fa-wand-magic-sparkles" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title={`Format / check tools (${formatBinding(settings.shortcuts.projectTools)}). Project Prettier, Biome, Stylelint; explicit runs only.`} onClick={() => void openProjectTools()}><i className="fa-solid fa-screwdriver-wrench" aria-hidden="true" /></button>
              <button type="button" className="iconButton" title="Editor shortcuts" onClick={() => setHelpOpen(!helpOpen)}><i className="fa-solid fa-lightbulb" aria-hidden="true" /></button>
            </div>
            {helpOpen ? (
              <div className="editorHelp">
                {(Object.keys(shortcutLabels) as ShortcutAction[]).map((action) => (
                  <span key={action}>{shortcutLabels[action]}: <strong>{formatBinding(settings.shortcuts[action])}</strong></span>
                ))}
                <span>Undo: <strong>Ctrl+Z</strong> · Redo: <strong>Ctrl+Shift+Z</strong> (kept across save and reload)</span>
                <span>Enter keeps indentation · brackets close themselves · Home goes to first text</span>
                <span>Remap shortcuts in Settings ▸ Shortcuts.</span>
              </div>
            ) : null}
            {findOpen ? (
              <div className="findBar">
                <input autoFocus value={findText} placeholder="Find" onChange={(event) => { setFindText(event.target.value); setFindIndex(0); }} onKeyDown={(event) => { if (event.key === "Enter") goToMatch(findIndex + (event.shiftKey ? -1 : 1)); }} />
                <span className="findCount">{matches.length ? `${Math.min(findIndex + 1, matches.length)}/${matches.length}` : "0/0"}</span>
                <button type="button" className="iconButton" title="Previous match" onClick={() => goToMatch(findIndex - 1)}><i className="fa-solid fa-arrow-up" aria-hidden="true" /></button>
                <button type="button" className="iconButton" title="Next match" onClick={() => goToMatch(findIndex + 1)}><i className="fa-solid fa-arrow-down" aria-hidden="true" /></button>
                <Switch className="findSwitch" title="Match case" label="Aa" checked={findOptions.caseSensitive} onChange={(checked) => setFindOptions({ ...findOptions, caseSensitive: checked })} />
                <Switch className="findSwitch" title="Whole word" label="word" checked={findOptions.wholeWord} onChange={(checked) => setFindOptions({ ...findOptions, wholeWord: checked })} />
                <Switch className="findSwitch" title="Regular expression" label=".*" checked={findOptions.regex} onChange={(checked) => setFindOptions({ ...findOptions, regex: checked })} />
                {replaceOpen ? (
                  <>
                    <input value={replaceText} placeholder="Replace with" onChange={(event) => setReplaceText(event.target.value)} />
                    <button type="button" disabled={matches.length === 0} onClick={replaceCurrent}>Replace</button>
                    <button type="button" disabled={matches.length === 0} onClick={replaceAll}>Replace all</button>
                  </>
                ) : null}
                <button type="button" className="iconButton" title="Close find" onClick={() => setFindOpen(false)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
              </div>
            ) : null}
            {currentFile && !showingTests && ((settings.languageServer && Boolean(resolvedLanguage.language)) || (settings.eslintEnabled && eslintFileSupported(currentFile))) ? (
              <div className="lspStrip" role="status">
                {settings.languageServer && Boolean(resolvedLanguage.language) ? (
                <span className="lspStripLabel" title={lspStatus?.note || "Language server in the agent container: diagnostics, completion, hover, go to definition."}>
                  <i className="fa-solid fa-language" aria-hidden="true" />{" "}
                  {lspStatus
                    ? lspStatus.available
                      ? `${lspStatus.server ?? "Language server"} · ${lspDiagnostics.length} diagnostic${lspDiagnostics.length === 1 ? "" : "s"}${lspDiagnosticsPaused ? (settings.languageDiagnosticsMode === "save" ? " · updates on save" : " · updates when typing pauses") : ""}`
                      : `Language server unavailable: ${lspStatus.note ?? "not running"}`
                    : lspDiagnosticsPaused ? "Language server · diagnostics update on save / when typing pauses" : "Language server starting…"}
                </span>
                ) : null}
                {settings.eslintEnabled && eslintFileSupported(currentFile) ? (
                  <>
                    <span className="lspStripLabel" title="The project's own ESLint, run in the agent container on the text in the editor (unsaved edits included). Updates after typing pauses, or on save in save mode.">
                      <i className="fa-solid fa-list-check" aria-hidden="true" />{" "}
                      {eslintStatusLabel(eslintResult, true, true)}
                    </span>
                    {eslintResult?.available && eslintResult.fixableCount > 0 ? (
                      <button
                        type="button"
                        className="eslintFixButton"
                        disabled={eslintBusy}
                        title="Apply ESLint's automatic fixes to the editor text. Nothing is saved until you Save."
                        onClick={() => void applyEslintFix()}
                      >
                        {eslintBusy ? <span className="spinner" /> : null} Fix with ESLint ({eslintResult.fixableCount})
                      </button>
                    ) : null}
                  </>
                ) : null}
                {settings.languageServer && Boolean(resolvedLanguage.language) ? (
                  <button
                    type="button"
                    className="lspProjectChip"
                    title={`Project diagnostics: ${projectCounts.errors} errors, ${projectCounts.warnings} warnings in ${projectCounts.files} files${lspStatus?.documentsNote ? `. ${lspStatus.documentsNote}` : ""}. Click to list.`}
                    onClick={() => setProjectDiagnosticsOpen(!projectDiagnosticsOpen)}
                  >
                    <i className="fa-solid fa-folder-open" aria-hidden="true" /> Project {projectCounts.errors}✕ {projectCounts.warnings}⚠
                  </button>
                ) : null}
                {mergedDiagnostics.slice(0, 6).map((diagnostic, index) => (
                  <button
                    key={index}
                    type="button"
                    className={`lspDiagnostic severity${diagnostic.severity}`}
                    title={`${diagnosticSeverityLabel(diagnostic.severity)}${diagnostic.source ? ` · ${diagnostic.source}` : ""}${diagnostic.code ? ` ${diagnostic.code}` : ""} — click to jump`}
                    onClick={() => jumpToFileLine(diagnostic.line + 1, diagnostic.character)}
                  >
                    {diagnostic.severity === 1 ? "✕" : diagnostic.severity === 2 ? "⚠" : "ℹ"} {diagnostic.line + 1}:{diagnostic.character + 1} {diagnostic.source === "eslint" ? `ESLint${diagnostic.code ? ` ${diagnostic.code}` : ""}: ` : ""}{diagnostic.message}
                  </button>
                ))}
                {mergedDiagnostics.length > 6 ? <span className="lspStripMore">+{mergedDiagnostics.length - 6} more</span> : null}
              </div>
            ) : null}
            {projectDiagnosticsOpen ? (
              <div className="languageList" role="list" aria-label="Project diagnostics">
                <div className="languageListHead">
                  <span>Project diagnostics</span>
                  <button type="button" className="iconButton" title="Close" onClick={() => setProjectDiagnosticsOpen(false)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
                </div>
                {flattenProjectDiagnostics(lspStatus?.projectDiagnostics).length === 0
                  ? <p className="panelText">No project diagnostics.</p>
                  : flattenProjectDiagnostics(lspStatus?.projectDiagnostics).slice(0, 200).map(({ path, diagnostic }, index) => (
                    <button
                      key={`${path}:${diagnostic.line}:${index}`}
                      type="button"
                      className={`languageListRow severity${diagnostic.severity}`}
                      title="Open file at this line"
                      onClick={() => void jumpToLocation(path, diagnostic.line, diagnostic.character)}
                    >
                      <span className="languageListPath">{path}:{diagnostic.line + 1}</span>
                      <span>{diagnostic.severity === 1 ? "✕" : diagnostic.severity === 2 ? "⚠" : "ℹ"} {diagnostic.message}</span>
                    </button>
                  ))}
              </div>
            ) : null}
            {referencesList ? (
              <div className="languageList" role="list" aria-label="References">
                <div className="languageListHead">
                  <span>References ({referencesList.length})</span>
                  <button type="button" className="iconButton" title="Close" onClick={() => setReferencesList(null)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
                </div>
                {referencesList.map((reference, index) => (
                  <button
                    key={`${reference.path}:${reference.line}:${reference.character}:${index}`}
                    type="button"
                    className="languageListRow"
                    title={reference.path ? "Open file at this line" : "Outside this project"}
                    disabled={!reference.path}
                    onClick={() => void jumpToLocation(reference.path, reference.line, reference.character)}
                  >
                    <span className="languageListPath">{reference.path || reference.name}:{reference.line + 1}</span>
                    <span className="languageListSnippet">{reference.snippet}</span>
                  </button>
                ))}
              </div>
            ) : null}
            {codeActionsList ? (
              <div className="languageList" role="list" aria-label="Code actions">
                <div className="languageListHead">
                  <span>Code actions</span>
                  <button type="button" className="iconButton" title="Close" onClick={() => setCodeActionsList(null)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
                </div>
                {codeActionsList.map((action, index) => (
                  <button
                    key={`${action.title}:${index}`}
                    type="button"
                    className="languageListRow"
                    title={action.disabledReason || action.kind || "Apply"}
                    disabled={codeActionBusy || Boolean(action.disabledReason)}
                    onClick={() => void applyCodeAction(action)}
                  >
                    {codeActionBusy ? <span className="spinner" /> : <i className="fa-solid fa-wand-magic-sparkles" aria-hidden="true" />}
                    <span>{action.title}{action.isPreferred ? " ★" : ""}</span>
                    {action.kind ? <span className="languageListKind">{action.kind}</span> : null}
                  </button>
                ))}
              </div>
            ) : null}
            {projectToolsMenu ? (
              <div className="languageList" role="list" aria-label="Project tools">
                <div className="languageListHead">
                  <span>Project tools</span>
                  <button type="button" className="iconButton" title="Close" onClick={() => setProjectToolsMenu(null)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
                </div>
                {projectToolsMenu.map((tool) => (
                  <div key={tool.id} className="projectToolRow">
                    <span className="projectToolName" title={tool.available ? `${tool.server ?? tool.label}${tool.note ? ` · ${tool.note}` : ""}` : tool.reason}>
                      {tool.label}
                    </span>
                    {tool.available ? tool.operations.map((operation) => (
                      <button
                        key={operation}
                        type="button"
                        disabled={projectToolBusy}
                        title={`${operationLabel(tool.label, operation)} (${tool.server ?? tool.label}${tool.note ? `, ${tool.note}` : ""}). Runs in the agent container; result stays unsaved.`}
                        onClick={() => void runProjectTool(tool, operation)}
                      >
                        {projectToolBusy ? <span className="spinner" /> : <i className={operationIcon(operation)} aria-hidden="true" />}{" "}
                        {operation === "format" ? "Format" : operation === "fix" ? "Fix" : "Check"}
                      </button>
                    )) : <span className="projectToolReason">{tool.reason}</span>}
                  </div>
                ))}
              </div>
            ) : null}
            {projectToolDiagnostics ? (
              <div className="languageList" role="list" aria-label={`${projectToolDiagnostics.label} diagnostics`}>
                <div className="languageListHead">
                  <span>{projectToolDiagnostics.label} ({projectToolDiagnostics.diagnostics.length})</span>
                  <button type="button" className="iconButton" title="Close" onClick={() => setProjectToolDiagnostics(null)}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
                </div>
                {projectToolDiagnostics.diagnostics.map((diagnostic, index) => (
                  <button
                    key={index}
                    type="button"
                    className={`languageListRow severity${diagnostic.severity}`}
                    title="Jump to this line"
                    onClick={() => jumpToFileLine(diagnostic.line + 1, diagnostic.character)}
                  >
                    <span className="languageListPath">{currentFile}:{diagnostic.line + 1}</span>
                    <span>{diagnostic.severity === 1 ? "✕" : diagnostic.severity === 2 ? "⚠" : "ℹ"} {diagnostic.message}{diagnostic.code ? ` (${diagnostic.code})` : ""}</span>
                  </button>
                ))}
              </div>
            ) : null}
            {renameDialog ? (
              <div className="modalOverlay" onClick={() => setRenameDialog(null)}>
                <div className="modal renameModal" role="dialog" aria-modal="true" aria-label="Rename symbol" onClick={(event) => event.stopPropagation()}>
                  <h2>Rename {renameDialog.oldName}</h2>
                  <label className="skillAddField">
                    New name
                    <input
                      autoFocus
                      value={renameDialog.name}
                      disabled={renameDialog.busy}
                      onChange={(event) => setRenameDialog({ ...renameDialog, name: event.target.value, preview: null, error: "" })}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void confirmRename();
                        if (event.key === "Escape") setRenameDialog(null);
                      }}
                    />
                  </label>
                  {fileRenameForSymbol(currentFile, renameDialog.oldName, renameDialog.name.trim() || `${renameDialog.oldName}Renamed`) ? (
                    <Switch
                      checked={renameDialog.renameFile}
                      disabled={renameDialog.busy}
                      label="Also rename the file to follow the symbol"
                      onChange={(checked) => setRenameDialog({ ...renameDialog, renameFile: checked, preview: null })}
                    />
                  ) : null}
                  {renameDialog.error ? <p className="errorText">{renameDialog.error}</p> : null}
                  {renameDialog.preview ? (
                    <div className="renamePreview">
                      <p className="panelText">
                        {renameDialog.preview.edit.editCount} edit{renameDialog.preview.edit.editCount === 1 ? "" : "s"} in{" "}
                        {renameDialog.preview.edit.files.length} file{renameDialog.preview.edit.files.length === 1 ? "" : "s"} (unsaved until you save each file):
                      </p>
                      {renameDialog.preview.fileRename ? (
                        <p className="panelText">
                          File: {renameDialog.preview.fileRename.from} → {renameDialog.preview.fileRename.to}
                        </p>
                      ) : null}
                      {renameDialog.preview.note ? (
                        <p className="errorText">{renameDialog.preview.note}</p>
                      ) : null}
                      <ul className="resultList renamePreviewList">
                        {renamePreviewRows(renameDialog.preview.edit, new Map(Object.entries(renameDialog.preview.texts))).map((row, index) => (
                          <li key={index}>
                            <span className="languageListPath">{row.path}:{row.line}</span>
                            <span className="renamePreviewBefore">{row.before}</span>
                            <span className="renamePreviewAfter">{row.after}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <div className="skillModalActions">
                    <button type="button" disabled={renameDialog.busy} onClick={() => void confirmRename()}>
                      {renameDialog.busy ? <span className="spinner" /> : null}{" "}
                      {renameDialog.preview ? "Apply rename" : "Preview rename"}
                    </button>
                    <button type="button" onClick={() => setRenameDialog(null)}>Cancel</button>
                  </div>
                </div>
              </div>
            ) : null}
            <div className="editorBody">
              <div className="lineNumbers" ref={gutterRef}>
                {displayText.split("\n").map((_, index) => {
                  const fileLine = showingTests ? 0
                    : lspSlice ? lspSlice.startLine + index : index + 1;
                  const lineBreakpoint = fileLine
                    ? debuggerState.breakpoints.find((entry) =>
                        entry.file === currentFile && entry.kind === "line" && entry.line === fileLine)
                    : undefined;
                  return (
                    <Fragment key={index}>
                      <button
                        type="button"
                        className={`gutterLine${index + 1 === caretLine ? " currentLineNumber" : ""}${lineBreakpoint ? " hasBreakpoint" : ""}`}
                        title={showingTests
                          ? undefined
                          : lineBreakpoint
                            ? `Remove line breakpoint ${currentFile}:${fileLine} (pauses before its block runs)`
                            : `Line breakpoint ${currentFile}:${fileLine} (pauses before its containing block runs, not mid-line)`}
                        aria-label={lineBreakpoint ? `Remove breakpoint on line ${fileLine}` : `Add breakpoint on line ${fileLine}`}
                        disabled={showingTests || !currentFile}
                        onClick={() => toggleLineBreakpoint(fileLine)}
                      >
                        {lineBreakpoint ? (
                          <i className={lineBreakpoint.logpoint !== undefined
                            ? "fa-solid fa-comment-dots breakpointLogpointIcon"
                            : `fa-solid fa-circle breakpointIcon${lineBreakpoint.enabled ? "" : " breakpointDisabled"}`} aria-hidden="true" />
                        ) : null}
                        {index + 1}
                      </button>
                      {editorSpacerEntries
                        .filter((entry) => entry.line === index + 1)
                        .map((entry) => (
                          <span
                            key={entry.kind}
                            className={entry.kind === "annotation"
                              ? "annotationGutterSpacer"
                              : "peekDefinitionGutterSpacer"}
                          />
                        ))}
                    </Fragment>
                  );
                })}
              </div>
              <div className="editorStack">
                <pre className="editorHighlight" ref={highlightRef} aria-hidden="true">
                  {tokensByLineWithMatches(
                    paddedDisplayText,
                    findOpen && findText ? matches.map((match) => ({
                      start: realOffsetToPadded(match.start, editorSpacers),
                      end: realOffsetToPadded(match.end, editorSpacers),
                    })) : [],
                    findIndex,
                    peekHover ? {
                      start: realOffsetToPadded(peekHover.start, editorSpacers),
                      end: realOffsetToPadded(peekHover.end, editorSpacers),
                    } : null,
                    showingTests ? "tests.test.ts" : currentFile,
                    showingTests ? "typescript" : resolvedLanguage.language?.id ?? "",
                  ).map((lineTokens, lineIndex) => {
                    const paddedCaretLine = caretLine + spacerLinesBeforeLine(caretLine);
                    return (
                      <span key={lineIndex} className={`codeLine${lineIndex + 1 === paddedCaretLine ? " currentLine" : ""}${lineIndex + 1 === annotationDisplayLine ? " errorLine" : ""}${lineIndex + 1 === peekDisplayLine ? " peekCallLine" : ""}`}>
                        {lineTokens.length ? lineTokens.map((token, tokenIndex) => token.match ? (
                          <mark key={tokenIndex} className={token.currentMatch ? "findMatch current" : "findMatch"}>
                            <span className={`${token.className}${token.peekHover ? " peekHoverName" : ""}`}>{token.text}</span>
                          </mark>
                        ) : (
                          <span key={tokenIndex} className={`${token.className}${token.peekHover ? " peekHoverName" : ""}`}>{token.text}</span>
                        )) : " "}
                      </span>
                    );
                  })}
                </pre>
                <textarea
                  ref={editorRef}
                  className={`editor${peekHover ? " peekHovering" : ""}`}
                  value={paddedDisplayText}
                  disabled={!currentFile && !showingTests}
                  spellCheck={false}
                  placeholder={currentFile ? "" : "Open a file from the Project tree."}
                  onChange={(event) => {
                    const area = event.currentTarget;
                    const nextReal = stripLineSpacers(
                      paddedDisplayText,
                      area.value,
                      editorSpacers,
                    );
                    const caret = paddedOffsetToReal(area.selectionStart, editorSpacers);
                    realSelectionRef.current = {
                      start: caret,
                      end: paddedOffsetToReal(area.selectionEnd, editorSpacers),
                    };
                    if (nextReal !== displayText) {
                      peekRequestRef.current += 1;
                      setPeekDefinition(null);
                      setPeekHover(null);
                    }
                    setDisplayText(nextReal);
                    setMouseHover(null);
                    mouseHoverKeyRef.current = "";
                    if (!showingTests && lspEnabled) {
                      // Member access in code, plus template
                      // interpolation {{ }}, event/property bindings
                      // and control flow in Angular/Vue/Svelte files.
                      const context = completionContext(nextReal, caret, currentFile);
                      if (context && !completion) {
                        scheduleCompletion({ displayText: nextReal, caret }, context.trigger);
                      } else if (context && completion) {
                        setCompletion({
                          ...completion, index: 0,
                          fragment: context.fragment,
                          anchor: completionAnchorAt(nextReal, caret),
                        });
                      } else {
                        cancelScheduledCompletion();
                        if (completion) setCompletion(null);
                      }
                    }
                    if (editorSpacers.length) {
                      // If the edit reshaped the padded value (Enter above a
                      // panel, joining lines), React resetting the value would
                      // lose the caret; restore it in the new padded coords.
                      // Editing closes the peek, so only the annotation remains.
                      const nextSpacers = spacersForDisplayText(nextReal, false);
                      if (insertLineSpacers(nextReal, nextSpacers) !== area.value) {
                        const realStart = paddedOffsetToReal(area.selectionStart, editorSpacers);
                        const realEnd = paddedOffsetToReal(area.selectionEnd, editorSpacers);
                        requestAnimationFrame(() => {
                          if (document.activeElement !== area) return;
                          area.selectionStart = realOffsetToPadded(realStart, nextSpacers);
                          area.selectionEnd = realOffsetToPadded(realEnd, nextSpacers);
                          prevCaretRef.current = area.selectionStart;
                        });
                      }
                    }
                  }}
                  onMouseMove={onEditorMouseMove}
                  onMouseLeave={() => {
                    lastEditorMouseRef.current = null;
                    setPeekHover(null);
                    window.clearTimeout(mouseHoverTimerRef.current);
                    mouseHoverKeyRef.current = "";
                    setMouseHover(null);
                  }}
                  onMouseDown={onEditorMouseDown}
                  onContextMenu={onEditorContextMenu}
                  onClick={onEditorCaret}
                  onKeyUp={onEditorCaret}
                  onScroll={(event) => {
                    const area = event.currentTarget;
                    setPeekHover(null);
                    if (annotationPanelRef.current) {
                      annotationPanelRef.current.style.top = sandwichedPanelTop(
                        "annotation",
                        annotationDisplayLine,
                        area.scrollTop,
                      );
                    }
                    if (peekPanelRef.current) {
                      peekPanelRef.current.style.top = sandwichedPanelTop(
                        "peek",
                        peekDisplayLine,
                        area.scrollTop,
                      );
                    }
                    if (gutterRef.current) gutterRef.current.scrollTop = area.scrollTop;
                    if (highlightRef.current) {
                      highlightRef.current.scrollTop = area.scrollTop;
                      highlightRef.current.scrollLeft = area.scrollLeft;
                    }
                    if (completion) {
                      const caret = paddedOffsetToReal(area.selectionStart, editorSpacers);
                      setCompletion({ ...completion, anchor: completionAnchorAt(displayText, caret) });
                    }
                  }}
                  onKeyDown={(event) => {
                    const area = event.currentTarget;
                    const start = paddedOffsetToReal(area.selectionStart, editorSpacers);
                    const end = paddedOffsetToReal(area.selectionEnd, editorSpacers);
                    const shortcuts = settings.shortcuts;
                    const run = (edit: TextEdit) => { event.preventDefault(); applyTextEdit(edit); };
                    if (completion) {
                      const visible = filterCompletionItems(completion.items, completion.fragment);
                      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                        event.preventDefault();
                        const step = event.key === "ArrowDown" ? 1 : -1;
                        setCompletion({ ...completion, navigated: true, index: (completion.index + step + visible.length) % Math.max(1, visible.length) });
                        return;
                      }
                      // Alt+Enter is code actions, not completion accept.
                      if ((event.key === "Enter" || event.key === "Tab") && !event.altKey && !event.ctrlKey && !event.metaKey && visible.length) {
                        // A popup that just appeared must not steal the
                        // Enter the user was already pressing.
                        if (!completion.navigated && Date.now() - completion.openedAt < 300) {
                          setCompletion(null);
                        } else {
                          event.preventDefault();
                          acceptCompletion(visible[Math.min(completion.index, visible.length - 1)]);
                          return;
                        }
                      }
                      if (event.key === "Escape") { event.preventDefault(); setCompletion(null); return; }
                    }
                    if (event.key === "Escape" && peekDefinition) {
                      event.preventDefault();
                      closePeekDefinition();
                      return;
                    }
                    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "z") {
                      event.preventDefault();
                      if (event.shiftKey) doRedo(); else doUndo();
                      return;
                    }
                    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "y") {
                      event.preventDefault();
                      doRedo();
                      return;
                    }
                    if (matchesBinding(event, shortcuts.completion)) { event.preventDefault(); void requestCompletion(); return; }
                    if (matchesBinding(event, shortcuts.hover)) { event.preventDefault(); void requestHover(); return; }
                    if (matchesBinding(event, shortcuts.definition)) { event.preventDefault(); void requestDefinition(); return; }
                    if (matchesBinding(event, shortcuts.rename)) { event.preventDefault(); void requestRename(); return; }
                    if (matchesBinding(event, shortcuts.references)) { event.preventDefault(); void requestReferences(); return; }
                    if (matchesBinding(event, shortcuts.codeActions)) { event.preventDefault(); void requestCodeActions(); return; }
                    if (matchesBinding(event, shortcuts.projectTools)) { event.preventDefault(); void openProjectTools(); return; }
                    if (matchesBinding(event, shortcuts.find)) { event.preventDefault(); setFindOpen(true); setReplaceOpen(false); return; }
                    if (matchesBinding(event, shortcuts.replace)) { event.preventDefault(); setFindOpen(true); setReplaceOpen(true); return; }
                    if (matchesBinding(event, shortcuts.comment)) return run(toggleComment(displayText, start, end));
                    if (matchesBinding(event, shortcuts.duplicateLine)) return run(duplicateLine(displayText, start, end));
                    if (matchesBinding(event, shortcuts.moveLineUp)) return run(moveLine(displayText, start, end, -1));
                    if (matchesBinding(event, shortcuts.moveLineDown)) return run(moveLine(displayText, start, end, 1));
                    if (matchesBinding(event, shortcuts.deleteLine)) return run(deleteLine(displayText, start, end));
                    if (matchesBinding(event, shortcuts.goToLine)) { event.preventDefault(); setGoToLineText(String(caretLine)); return; }
                    if (event.key === "Tab") {
                      if (start === end && !event.shiftKey) {
                        const displayLint = effectiveForFile(showingTests ? testEditor.path : currentFile).lint;
                        const unit = displayLint.indentStyle === "tabs" ? "\t" : " ".repeat(displayLint.indentWidth);
                        return run({ text: displayText.slice(0, start) + unit + displayText.slice(end), selectionStart: start + unit.length, selectionEnd: start + unit.length });
                      }
                      return run(indentLines(displayText, start, end, event.shiftKey ? -1 : 1, effectiveForFile(showingTests ? testEditor.path : currentFile).lint));
                    }
                    if (event.key === "Enter") {
                      const before = displayText.slice(0, start);
                      const lineStart = before.lastIndexOf("\n") + 1;
                      const indent = before.slice(lineStart).match(/^[ \t]*/)?.[0] ?? "";
                      const opens = /[{[(]\s*$/.test(before);
                      const displayLint = effectiveForFile(showingTests ? testEditor.path : currentFile).lint;
                      const unit = displayLint.indentStyle === "tabs" ? "\t" : " ".repeat(displayLint.indentWidth);
                      const insert = `\n${indent}${opens ? unit : ""}`;
                      return run({ text: displayText.slice(0, start) + insert + displayText.slice(end), selectionStart: start + insert.length, selectionEnd: start + insert.length });
                    }
                    if (event.key === "Home") {
                      event.preventDefault();
                      const lineStart = displayText.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
                      const firstText = lineStart + (displayText.slice(lineStart).match(/^[ \t]*/)?.[0].length ?? 0);
                      const target = start === firstText ? lineStart : firstText;
                      const paddedTarget = realOffsetToPadded(target, editorSpacers);
                      area.selectionStart = paddedTarget;
                      area.selectionEnd = paddedTarget;
                      prevCaretRef.current = paddedTarget;
                      return;
                    }
                    const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}", '"': '"', "'": "'", "`": "`" };
                    if (pairs[event.key] && start === end) {
                      const insert = event.key + pairs[event.key];
                      return run({ text: displayText.slice(0, start) + insert + displayText.slice(end), selectionStart: start + 1, selectionEnd: start + 1 });
                    }
                  }}
                />
                {shownAnnotation && annotationDisplayLine > 0 ? (
                  <div
                    ref={annotationPanelRef}
                    className="errorAnnotationPanel"
                    role="alert"
                    style={{ top: sandwichedPanelTop("annotation", annotationDisplayLine, editorRef.current?.scrollTop ?? 0) }}
                  >
                    <div className="errorAnnotationText">
                      ✕ <strong>Line {annotationFileLine > 0 ? annotationFileLine : annotationDisplayLine} {shownAnnotation.blockName}:</strong>{" "}
                      {shownAnnotation.message}
                    </div>
                    <button type="button" disabled={chatBusy} onClick={askAgentAboutError}>
                      {chatBusy ? <span className="spinner" /> : null} Ask your agent for help
                    </button>
                  </div>
                ) : null}
                {peekDefinition && peekDisplayLine > 0 ? (() => {
                  const target = peekDefinition.definitions[peekDefinition.index];
                  const preview = target?.path && peekDefinition.targetText
                    ? definitionPreviewLines(peekDefinition.targetText, target.line)
                    : null;
                  const previewTokens = preview
                    ? tokensByLine(preview.lines.join("\n"))
                    : [];
                  return (
                    <div
                      ref={peekPanelRef}
                      className="peekDefinitionPanel"
                      role="region"
                      aria-label={`Peek definition of ${peekDefinition.sourceName}`}
                      title="Definition preview. Jump opens it; Close or Escape hides it."
                      style={{ top: sandwichedPanelTop("peek", peekDisplayLine, editorRef.current?.scrollTop ?? 0) }}
                    >
                      <div className="peekDefinitionHeader">
                        <span className="peekDefinitionTitle">
                          <i className="fa-solid fa-eye" aria-hidden="true" />
                          Peek {peekDefinition.sourceName}
                        </span>
                        <span className="peekDefinitionPath">
                          {target
                            ? `${target.path || target.name}:${target.line + 1}`
                            : peekDefinition.sourceFile}
                        </span>
                        {peekDefinition.definitions.length > 1 ? (
                          <span className="peekDefinitionPager">
                            <button
                              type="button"
                              className="iconButton"
                              title="Previous definition"
                              aria-label="Previous definition"
                              onClick={() => selectPeekDefinition(peekDefinition.index - 1)}
                            >
                              <i className="fa-solid fa-chevron-up" aria-hidden="true" />
                            </button>
                            {peekDefinition.index + 1} / {peekDefinition.definitions.length}
                            <button
                              type="button"
                              className="iconButton"
                              title="Next definition"
                              aria-label="Next definition"
                              onClick={() => selectPeekDefinition(peekDefinition.index + 1)}
                            >
                              <i className="fa-solid fa-chevron-down" aria-hidden="true" />
                            </button>
                          </span>
                        ) : null}
                        <button
                          type="button"
                          className="peekDefinitionJump"
                          disabled={!target?.path || peekDefinition.status === "loading"}
                          title={target?.path
                            ? `Jump to ${target.path}:${target.line + 1}`
                            : "This definition is outside the project"}
                          onClick={jumpFromPeek}
                        >
                          <i className="fa-solid fa-arrow-up-right-from-square" aria-hidden="true" />
                          Jump
                        </button>
                        <button
                          type="button"
                          className="iconButton peekDefinitionClose"
                          title="Close peek (Escape)"
                          aria-label="Close peek definition"
                          onClick={() => closePeekDefinition(true)}
                        >
                          <i className="fa-solid fa-xmark" aria-hidden="true" />
                        </button>
                      </div>
                      {peekDefinition.status === "loading" ? (
                        <div className="peekDefinitionState">
                          <span className="spinner" /> Loading definition…
                        </div>
                      ) : peekDefinition.status === "error" ? (
                        <div className="peekDefinitionState peekDefinitionError">
                          {peekDefinition.error}
                        </div>
                      ) : target && !target.path ? (
                        <div className="peekDefinitionOutside">
                          <p>Definition is outside this project.</p>
                          {peekDefinition.hover ? <pre>{peekDefinition.hover}</pre> : null}
                        </div>
                      ) : preview ? (
                        <div className="peekDefinitionCode" ref={peekCodeRef} tabIndex={0}>
                          {preview.lines.map((line, index) => (
                            <div
                              key={preview.startLine + index}
                              className={`peekDefinitionLine${preview.startLine + index === preview.targetLine ? " peekDefinitionTargetLine" : ""}`}
                            >
                              <span className="peekDefinitionLineNumber">
                                {preview.startLine + index + 1}
                              </span>
                              <code>
                                {previewTokens[index]?.length
                                  ? previewTokens[index].map((token, tokenIndex) => (
                                      <span key={tokenIndex} className={token.className}>
                                        {token.text}
                                      </span>
                                    ))
                                  : line || " "}
                              </code>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="peekDefinitionState">No preview available.</div>
                      )}
                    </div>
                  );
                })() : null}
                {completion ? (() => {
                  const visible = filterCompletionItems(completion.items, completion.fragment);
                  if (!visible.length) return null;
                  const selected = Math.min(completion.index, visible.length - 1);
                  return (
                    <div
                      ref={completionPopupRef}
                      className="completionPopup"
                      role="listbox"
                      aria-label="Code completion"
                      style={{
                        left: completion.anchor.left,
                        top: completion.anchor.top,
                        transform: completion.anchor.below ? undefined : "translateY(-100%)",
                      }}
                    >
                      {visible.map((item, index) => (
                        <button
                          key={`${item.label}-${index}`}
                          type="button"
                          role="option"
                          aria-selected={index === selected}
                          className={index === selected ? "completionItem selected" : "completionItem"}
                          title={item.documentation || item.detail}
                          onMouseDown={(event) => { event.preventDefault(); acceptCompletion(item); }}
                        >
                          <span className="completionLabel">{item.label}</span>
                          <span className="completionKind">{completionKindLabel(item.kind)}</span>
                          <span className="completionDetail">{item.detail}</span>
                        </button>
                      ))}
                      <div className="completionHint">↑↓ pick · Enter or Tab inserts · Esc closes</div>
                    </div>
                  );
                })() : null}
                {hoverText ? (
                  <div className="hoverPopup" role="tooltip">
                    <pre>{hoverText}</pre>
                    <button type="button" className="iconButton" title="Close hover" onClick={() => setHoverText("")}><i className="fa-solid fa-xmark" aria-hidden="true" /></button>
                  </div>
                ) : null}
                {mouseHover && !hoverText ? (
                  <div
                    className="hoverPopup mouseHoverPopup"
                    role="tooltip"
                    style={{ left: mouseHover.left, top: mouseHover.top }}
                  >
                    <pre>{mouseHover.text}</pre>
                  </div>
                ) : null}
              </div>
            </div>
          </>
        ) : null}
      </section>
        ) : null}
      </main>

      <footer className="statusBar" aria-label="Status bar">
        {gitStatus?.isRepo ? (
          <>
            <label className="statusBranch" title={`Branch: ${gitStatus.branch}${gitStatus.detached ? " (detached)" : ""}. Switch branch; Git refuses a switch that would overwrite local changes.`}>
              <i className="fa-solid fa-code-branch" aria-hidden="true" />
              <select
                value={gitStatus.branch}
                disabled={gitBusy || !project}
                aria-label="Git branch"
                onChange={(event) => void runGitAction("branch-switch", { branch: event.target.value })}
              >
                {gitStatus.detached ? <option value={gitStatus.branch}>{gitStatus.branch} (detached)</option> : null}
                {(gitStatus.branches ?? []).map((branch) => (
                  <option key={branch} value={branch}>{branch}</option>
                ))}
              </select>
              {(gitStatus.files ?? []).length > 0 || dirtyFiles.length > 0 ? (
                <span className="statusDirty" title={`${(gitStatus.files ?? []).length} changed file(s)${dirtyFiles.length ? `, ${dirtyFiles.length} with unsaved edits` : ""}`}>*</span>
              ) : null}
            </label>
            <span
              className="statusSync"
              title={gitStatus.upstream
                ? `${gitStatus.upstream}: ${gitStatus.behind} to pull, ${gitStatus.ahead} to push`
                : "No upstream branch configured"}
            >
              <i className="fa-solid fa-rotate" aria-hidden="true" /> {gitStatus.behind}↓ {gitStatus.ahead}↑
            </span>
            <span className="statusChanged" title="Changed files in the working tree">
              <i className="fa-solid fa-file-pen" aria-hidden="true" /> {(gitStatus.files ?? []).length}
            </span>
          </>
        ) : (
          <span className="statusBranch statusBranchNone" title={project ? "This project is not in a Git repository yet. Start one in the History tab." : "Open a project to see its Git branch."}>
            <i className="fa-solid fa-code-branch" aria-hidden="true" /> {project ? "no Git repository" : "no project"}
          </span>
        )}
        <span
          className="statusDiagnostics"
          title={`Diagnostics in ${currentFile || "the open file"}: ${mergedCounts.errors} errors, ${mergedCounts.warnings} warnings (ESLint: ${mergedCounts.eslintErrors} errors, ${mergedCounts.eslintWarnings} warnings). Project: ${projectCounts.errors} errors, ${projectCounts.warnings} warnings in ${projectCounts.files} files.`}
        >
          <i className="fa-solid fa-circle-xmark statusErrorIcon" aria-hidden="true" /> {mergedCounts.errors}
          <i className="fa-solid fa-triangle-exclamation statusWarningIcon" aria-hidden="true" /> {mergedCounts.warnings}
        </span>
        <span className="statusBarSpacer" />
        <span className="statusFile" title={currentFile || undefined}>
          {project ? `${project}${currentFile ? ` · ${currentFile}` : ""}` : "no project open"}
        </span>
        <span className="statusServer">
          {serverState === "connected" ? `workspace: ${workspaceName}` : "connecting…"}
        </span>
      </footer>

      {agentFileNote ? (
        <div
          role="status"
          style={{
            display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between",
            padding: "6px 14px", fontSize: 12, color: "var(--amber)",
            borderTop: "1px solid var(--amber)", background: "rgba(224, 168, 62, 0.08)",
          }}
        >
          <span>{agentFileNote}</span>
          <button type="button" className="iconButton" onClick={() => setAgentFileNote("")}>Dismiss</button>
        </div>
      ) : null}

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
                onChange={(event) => {
                  setNewProjectName(event.target.value);
                  setNewProjectError("");
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void createProject();
                }}
              />
              <button type="button" onClick={() => void createProject()}>Create</button>
            </div>
            {newProjectError ? <p className="panelText" role="alert" style={{ color: "var(--errorRed)" }}>{newProjectError}</p> : null}
            <h3>Open project</h3>
            {projects.length === 0 ? <p className="panelText">No projects in the workspace yet.</p> : null}
            <ul className="projectList">
              {projects.map((entry) => (
                <li key={entry.name} className="projectListItem">
                  <button
                    type="button"
                    className={entry.name === project ? "active projectOpenButton" : "projectOpenButton"}
                    onClick={() => {
                      setProjectModalOpen(false);
                      void openProject(entry.name).catch((error) => log(String(error)));
                    }}
                  >
                    {entry.name} ({entry.fileCount} files)
                  </button>
                  <button
                    type="button"
                    className="projectDeleteButton"
                    title={`Delete ${entry.name}`}
                    aria-label={`Delete ${entry.name}`}
                    onClick={() => {
                      setDeleteProjectError("");
                      setDeleteProjectTarget(entry);
                    }}
                  >
                    <i className="fa-solid fa-trash" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="modalActions">
              <button type="button" onClick={() => setProjectModalOpen(false)}>Close</button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteProjectTarget ? (
        <div className="modalOverlay" onClick={() => setDeleteProjectTarget(null)}>
          <div className="modal" role="alertdialog" aria-label="Delete project" onClick={(event) => event.stopPropagation()}>
            <h2>Delete project?</h2>
            <p>Are you sure you want to delete this project? This operation is irreversible.</p>
            <p><strong>{deleteProjectTarget.name}</strong> ({deleteProjectTarget.fileCount} files)</p>
            {deleteProjectError ? <p className="panelText" role="alert" style={{ color: "var(--errorRed)" }}>{deleteProjectError}</p> : null}
            <div className="modalActions">
              <button type="button" onClick={() => setDeleteProjectTarget(null)}>Cancel</button>
              <button type="button" className="dangerButton" onClick={() => void deleteProject()}>Delete project</button>
            </div>
          </div>
        </div>
      ) : null}

      {confirmDialog ? (
        <div className="modalOverlay" style={{ zIndex: 40 }} onClick={() => answerConfirm(false)}>
          <div className="modal" role="alertdialog" aria-label={confirmDialog.title} onClick={(event) => event.stopPropagation()}>
            <h2>{confirmDialog.title}</h2>
            <p style={{ whiteSpace: "pre-wrap" }}>{confirmDialog.message}</p>
            <div className="modalActions">
              <button type="button" onClick={() => answerConfirm(false)}>No</button>
              <button type="button" onClick={() => answerConfirm(true)}>Yes</button>
            </div>
          </div>
        </div>
      ) : null}

      {settingsModalOpen ? (
        <div className="modalOverlay" onClick={() => setSettingsModalOpen(false)}>
          <div className="modal modalWide" role="dialog" aria-label="Settings" onClick={(event) => event.stopPropagation()}>
            <h2>Settings</h2>
            <nav className="settingsTabs" aria-label="Settings sections">
              {(["General", "Agent", "Providers", "Shortcuts", "Language support", "Linting", "Automation"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={settingsTab === tab}
                  className={settingsTab === tab ? "settingsTab active" : "settingsTab"}
                  onClick={() => setSettingsTab(tab)}
                >
                  {tab}
                </button>
              ))}
            </nav>
            {settingsTab === "General" ? (
              <>
            <fieldset className="layoutSettings">
              <legend>View layout</legend>
              {viewIds.map((view) => (
                <label key={view} className="layoutRow">
                  <span>{viewLabels[view]}{layout.poppedOut.includes(view) ? " (popped out)" : ""}</span>
                  <select
                    value={layout.slots[view] ?? layout.home[view]}
                    title={`Where the ${viewLabels[view]} sits. Picking an occupied slot asks where that view should go.`}
                    onChange={(event) => setLayout((previous) => moveView(previous, view, event.target.value as SlotId))}
                  >
                    {allowedSlots(view).map((slot) => {
                      const occupant = occupantOf(layout, slot);
                      return (
                        <option key={slot} value={slot}>
                          {slotLabels[slot]}{occupant && occupant !== view ? ` — ${viewLabels[occupant]}` : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ))}
              <button
                type="button"
                title="Graph centre, Text editor bottom, Tool view right, default sizes"
                onClick={() => setLayout((previous) => {
                  const next = defaultLayout();
                  next.poppedOut = previous.poppedOut;
                  for (const view of previous.poppedOut) next.slots[view] = null;
                  return next;
                })}
              >
                Reset layout
              </button>
            </fieldset>
            <h3>Automation</h3>
            {renderAutomationControl("rememberSession")}
            {renderAutomationControl("autoSnapshots")}

              </>
            ) : null}
            {settingsTab === "Agent" ? (
              <div className="agentSettings">
            <nav className="settingsTabs" aria-label="Agent card sections">
              {(["Config", "Permissions", "Usage", "Quotas", "Automation"] as const).map((tab) => (
                <button key={tab} type="button" aria-pressed={agentCardTab === tab}
                  className={agentCardTab === tab ? "settingsTab active" : "settingsTab"}
                  onClick={() => setAgentCardTab(tab)}>{tab}</button>
              ))}
            </nav>
            {agentCardTab === "Config" ? (<>
            <h3>Agent card <span className="lightbulb" title="Connected model talks to a saved provider and can chat, use tools, and make proposals. OpenCode harness runs an external agent in the agent container. Both use the same project tools and permissions. Edits take a checkpoint first."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></h3>
            <label>
              Route
              <select
                value={settings.chatMode}
                onChange={(event) => {
                  const mode = event.target.value as Settings["chatMode"];
                  setSettings((previous) => ({ ...previous, chatMode: mode }));
                  if (mode === "harness") { void checkAgentHealth(); void refreshCheckpoints(); }
                }}
              >
                <option value="direct">Connected model</option>
                <option value="harness">OpenCode harness</option>
              </select>
            </label>
            <Switch
              checked={settings.teacherMode}
              ariaLabel="Teacher mode"
              title="Same switch as in Chat. Teacher mode loads the bundled TEACHER.md skill: the agent teaches while building, you try each step first, hints before answers, docs summarised honestly, practice steps simple to complex. Saying just do it still just does it."
              label={<><i className="fa-solid fa-chalkboard-user" aria-hidden="true" /> Teacher mode <span className="lightbulb" title="Teach while building; you try first."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></>}
              onChange={(checked) => void setTeacherMode(checked)}
            />
            {settings.chatMode === "direct" ? (
              <>
                {providers.length === 0 ? (
                  <div className="chatEmpty">
                    <p className="panelText">No saved provider yet. Add and save one in Providers, then pick it here.</p>
                    <button type="button" onClick={() => setSettingsTab("Providers")}>Open Providers</button>
                  </div>
                ) : (
                  <>
                    <label>
                      Provider
                      <select value={activeProvider?.id ?? ""} onChange={(event) => selectAgentProvider(event.target.value)}>
                        {renderProviderOptions()}
                      </select>
                    </label>
                    <label>
                      Model <span className="lightbulb" title="Models listed by the provider API, filtered to coding/agentic models. This is the Standard tier model."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                      {renderModelSelect(activeProvider, settings.agentModel, selectAgentModel)}
                    </label>
                    <Switch
                      label="Show all models"
                      ariaLabel="Show all models"
                      title="Off shows coding/agentic models only. On shows every model the provider API lists."
                      checked={showAllModels}
                      onChange={setShowAllModels}
                    />
                    <h3>Model by job size</h3>
                    <p className="panelText">Small jobs spend small models. Each tier can use a different saved provider.</p>
                    {(Object.keys(tierLabels) as TaskTier[]).map((tier) => {
                      const choice = settings.agentTiers[tier];
                      const tierProvider = providers.find((provider) => provider.id === choice.providerId) ?? activeProvider;
                      return (
                        <fieldset key={tier} className="agentTier">
                          <legend>{tierLabels[tier]}</legend>
                          <p className="panelText">{tierJobLabels[tier]}</p>
                          <label>
                            Provider
                            <select value={tierProvider?.id ?? ""} onChange={(event) => selectTierProvider(tier, event.target.value)}>
                              {renderProviderOptions()}
                            </select>
                          </label>
                          <label>
                            Model
                            {renderModelSelect(tierProvider, choice.model, (model) => selectTierModel(tier, model))}
                          </label>
                        </fieldset>
                      );
                    })}
                  </>
                )}
              </>
            ) : (
              <>
                <label>
                  Harness model <span className="lightbulb" title="Model the OpenCode harness uses, as provider/model. Pick a known model or type any model your login offers. Muse Spark is billed from your OpenCode balance or needs a Go subscription. Empty uses the container AGENT_MODEL or harness default. List yours with: docker compose exec agent opencode models opencode."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  <input
                    value={settings.harnessModel}
                    list="harnessModels"
                    placeholder="opencode/muse-ember-1.1-free"
                    onChange={(event) => selectHarnessModel(event.target.value)}
                  />
                  {renderHarnessModelDatalist("harnessModels")}
                </label>
                <h3>Harness model by job size</h3>
                <p className="panelText">Leave a tier empty to use the harness model above.</p>
                {(Object.keys(tierLabels) as TaskTier[]).map((tier) => (
                  <label key={tier}>
                    {tierLabels[tier]} — {tierJobLabels[tier]}
                    <input
                      value={settings.harnessTierModels[tier]}
                      list={`harness-tier-models-${tier}`}
                      placeholder={settings.harnessModel || "opencode/muse-ember-1.1-free"}
                      onChange={(event) => selectHarnessTierModel(tier, event.target.value)}
                    />
                    {renderHarnessModelDatalist(`harness-tier-models-${tier}`)}
                  </label>
                ))}
              </>
            )}
            </>) : null}
            {agentCardTab === "Permissions" ? (<>
            <h3>Tool permissions <span className="lightbulb" title="What the agent may do with its tools, on either route. Allow runs it, Ask pauses the turn for your approval, Deny refuses it. Changes save right away."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></h3>
            {permissionsNote ? <p className="panelText">{permissionsNote}</p> : null}
            {permissionsData ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {permissionRows(permissionsData).map((row) => (
                  <div
                    key={row.id}
                    style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}
                  >
                    <span style={{ minWidth: 0 }}>
                      <strong style={{ fontSize: 13 }}>{row.label}</strong>
                      {row.description ? (
                        <span className="panelText" style={{ display: "block" }}>{row.description}</span>
                      ) : null}
                    </span>
                    <span role="group" aria-label={`${row.label} permission`} style={{ display: "flex", gap: 4 }}>
                      {(["allow", "ask", "deny"] as PermissionMode[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          aria-pressed={row.mode === mode}
                          title={mode === "allow" ? `Allow ${row.label.toLowerCase()} without asking`
                            : mode === "ask" ? `Ask before each ${row.label.toLowerCase()} action`
                              : `Refuse ${row.label.toLowerCase()} actions`}
                          style={row.mode === mode
                            ? { background: "var(--surfaceRaised)", borderColor: "var(--accent)", color: "var(--text)" }
                            : { color: "var(--muted)" }}
                          onClick={() => void savePermission(row.id, mode)}
                        >
                          {mode === "allow" ? "Allow" : mode === "ask" ? "Ask" : "Deny"}
                        </button>
                      ))}
                    </span>
                  </div>
                ))}
                <p className="panelText">
                  Outside the project is always refused; secret files (.env, keys) are always refused.
                </p>
              </div>
            ) : (
              <p className="panelText">
                {permissionsNote ? null : "Loading tool permissions… "}
                <button type="button" onClick={() => void refreshPermissions()}>Retry</button>
              </p>
            )}
            </>) : null}
            {agentCardTab === "Usage" ? (<>
            <h3>Usage per day, per agent <span className="lightbulb" title="Codecelot's own count from its usage ledger in the config folder. Measured means the provider reported token counts; estimated means counted from text length. Other tools using the same key are not counted here."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></h3>
            {usageNote ? <p className="panelText">Usage unavailable: {usageNote}</p> : null}
            {usageSummary ? (
              <div className="usageSummary">
                <p className="panelText">
                  {usageSummary.today.requests} requests · {usageSummary.today.totalTokens.toLocaleString()} tokens
                  ({usageSummary.today.inputTokens.toLocaleString()} in, {usageSummary.today.outputTokens.toLocaleString()} out) ·
                  {" "}{usageSummary.today.measuredRequests} measured, {usageSummary.today.estimatedRequests} estimated ·
                  {" "}{usageSummary.today.fallbacks} fallback answers, {usageSummary.today.failures} failed calls
                </p>
                {usageSummary.byModel.filter((row) => !activeProvider || row.provider === activeProvider.name).length === 0 ? <p className="panelText">No calls counted today for this agent yet.</p> : null}
                {usageSummary.byModel.filter((row) => !activeProvider || row.provider === activeProvider.name).map((row) => (
                  <p key={row.key} className="panelText usageRow">
                    <strong>{row.model}</strong> · {row.provider} · {row.requests} requests · {row.totalTokens.toLocaleString()} tokens
                    {row.fallbacks ? ` · ${row.fallbacks} fallback` : ""}
                    {row.failures ? ` · ${row.failures} failed` : ""}
                  </p>
                ))}
                {usageSummary.byTier.length > 0 ? (
                  <p className="panelText">By tier: {usageSummary.byTier.map((row) => `${tierLabels[row.tier as TaskTier] ?? row.tier} ${row.requests}`).join(" · ")}</p>
                ) : null}
                {usageSummary.byTask.length > 0 ? (
                  <p className="panelText">By task: {usageSummary.byTask.map((row) => `${row.task} ${row.requests}`).join(" · ")}</p>
                ) : null}
                {usageSummary.cooldowns.length > 0 ? (
                  <>
                    <h4>Cooling down</h4>
                    {usageSummary.cooldowns.map((cooldown) => (
                      <p key={`${cooldown.providerId}|${cooldown.model}`} className="providerWarning">
                        ⚠ {cooldown.model} ({cooldown.provider}) is {cooldown.reason}; retry after {new Date(cooldown.until).toLocaleTimeString()}.
                      </p>
                    ))}
                  </>
                ) : null}
                <button type="button" onClick={() => void refreshUsageSummary()}>Refresh usage</button>
              </div>
            ) : <p className="panelText">Loading usage…</p>}
            </>) : null}
            {agentCardTab === "Quotas" ? (<>
            <h3>Quotas and budgets <span className="lightbulb" title="Limits you set inside Codecelot, checked before every agent call using the usage ledger. Warning at 80%. At the limit automatic tasks pause and manual turns ask before sending anyway. Fallback skips a model that would break a quota. Daily and monthly periods use your local timezone; Google free models reset at midnight Pacific, which may differ. Cost is an estimate from the price table below, not a bill."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></h3>
            <p className="panelText">Cap requests or tokens for this agent, daily or monthly. No quota means no cap. Periods reset at local midnight / on the 1st ({Intl.DateTimeFormat().resolvedOptions().timeZone}).</p>
            {quotaNote ? <p className="panelText">{quotaNote}</p> : null}
            {quotaData ? (
              <div className="quotaSettings">
                {quotaData.quotas.length === 0 ? <p className="panelText">No quotas yet. Automatic tasks are unbounded until you add one.</p> : null}
                {!quotaData.quotas.some((quota) => quota.scope === "automatic" || quota.automaticOnly) ? (
                  <button type="button" onClick={() => void saveQuotas({ ...quotaData, quotas: [...quotaData.quotas, starterAutomaticQuota()] })}>
                    Add starter automatic budget (30 requests / 200k tokens per day)
                  </button>
                ) : null}
                {quotaData.quotas.map((quota) => {
                  const status = quotaData.statuses.find((entry) => entry.quota.id === quota.id);
                  const update = (patch: Partial<QuotaRecord>) => setQuotaData({
                    ...quotaData,
                    quotas: quotaData.quotas.map((entry) => entry.id === quota.id ? { ...entry, ...patch } : entry),
                  });
                  return (
                    <fieldset key={quota.id} className="agentTier quotaRow">
                      <legend>{status?.label ?? quota.id}</legend>
                      {status ? (
                        <>
                          <div className="quotaBar" role="progressbar" aria-valuenow={Math.min(100, Math.round(status.percent))} aria-valuemin={0} aria-valuemax={100}>
                            <span className={status.exceeded ? "quotaFill exceeded" : status.warning ? "quotaFill warning" : "quotaFill"} style={{ width: `${Math.min(100, status.percent)}%` }} />
                          </div>
                          <p className={status.exceeded || status.warning ? "providerWarning" : "panelText"}>{quotaStatusLabel(status)}</p>
                        </>
                      ) : null}
                      {status ? <p className="panelText">{Math.round(status.percent)}% used</p> : null}
                      {editingQuotaId === quota.id ? (<>
                        <Switch className="settingsSwitch" label="Enabled" checked={quota.enabled} onChange={(checked) => update({ enabled: checked })} />
                        <label>Max requests<input type="number" min={0} value={quota.maxRequests ?? ""} placeholder="no cap" onChange={(event) => update({ maxRequests: Number(event.target.value) || undefined })} /></label>
                        <label>Max tokens<input type="number" min={0} value={quota.maxTokens ?? ""} placeholder="no cap" onChange={(event) => update({ maxTokens: Number(event.target.value) || undefined })} /></label>
                        <div className="panelActions">
                          <button type="button" onClick={() => { void saveQuotas(quotaData); setEditingQuotaId(""); }}>Save</button>
                          <button type="button" onClick={() => { setEditingQuotaId(""); void refreshQuotas(); }}>Cancel</button>
                        </div>
                      </>) : (
                        <div className="panelActions">
                          <button type="button" onClick={() => setEditingQuotaId(quota.id)}>Edit</button>
                          <button type="button" className="dangerButton" onClick={() => void saveQuotas({ ...quotaData, quotas: quotaData.quotas.filter((entry) => entry.id !== quota.id) })}>Delete</button>
                        </div>
                      )}
                    </fieldset>
                  );
                })}
                {!quotaFormOpen ? (
                  <button type="button" onClick={() => setQuotaFormOpen(true)}>Add quota</button>
                ) : (
                <fieldset className="agentTier">
                  <legend>Add a quota</legend>
                  <label>Scope
                    <select value={newQuota.scope} onChange={(event) => setNewQuota({ ...newQuota, scope: event.target.value })}>
                      <option value="automatic">Automatic tasks</option>
                      <option value="provider">Provider</option>
                      <option value="model">Model</option>
                      <option value="tier">Tier</option>
                      <option value="all">All agent calls</option>
                    </select>
                  </label>
                  {newQuota.scope === "provider" || newQuota.scope === "model" ? (
                    <label>Provider
                      <select value={newQuota.providerId} onChange={(event) => setNewQuota({ ...newQuota, providerId: event.target.value })}>
                        <option value="">Any provider</option>
                        {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
                        <option value="harness">OpenCode harness</option>
                      </select>
                    </label>
                  ) : null}
                  {newQuota.scope === "model" ? (
                    <label>Model<input value={newQuota.model} placeholder="model id" onChange={(event) => setNewQuota({ ...newQuota, model: event.target.value })} /></label>
                  ) : null}
                  {newQuota.scope === "tier" ? (
                    <label>Tier
                      <select value={newQuota.tier} onChange={(event) => setNewQuota({ ...newQuota, tier: event.target.value })}>
                        {(Object.keys(tierLabels) as TaskTier[]).map((tier) => <option key={tier} value={tier}>{tierLabels[tier]}</option>)}
                      </select>
                    </label>
                  ) : null}
                  <label>Period
                    <select value={newQuota.period} onChange={(event) => setNewQuota({ ...newQuota, period: event.target.value })}>
                      <option value="day">Daily</option>
                      <option value="month">Monthly</option>
                    </select>
                  </label>
                  <label>Max requests<input type="number" min={0} value={newQuota.maxRequests} placeholder="no cap" onChange={(event) => setNewQuota({ ...newQuota, maxRequests: event.target.value })} /></label>
                  <label>Max tokens<input type="number" min={0} value={newQuota.maxTokens} placeholder="no cap" onChange={(event) => setNewQuota({ ...newQuota, maxTokens: event.target.value })} /></label>
                  <button type="button" onClick={() => {
                    const provider = providers.find((entry) => entry.id === newQuota.providerId);
                    const quota: QuotaRecord = {
                      id: `quota-${Date.now()}`,
                      scope: newQuota.scope as QuotaRecord["scope"],
                      providerId: newQuota.providerId || undefined,
                      provider: provider?.name ?? (newQuota.providerId === "harness" ? "OpenCode harness" : undefined),
                      model: newQuota.scope === "model" ? newQuota.model.trim() : undefined,
                      tier: newQuota.scope === "tier" ? newQuota.tier : undefined,
                      automaticOnly: newQuota.scope === "automatic",
                      period: newQuota.period as QuotaRecord["period"],
                      maxRequests: Number(newQuota.maxRequests) || undefined,
                      maxTokens: Number(newQuota.maxTokens) || undefined,
                      enabled: true,
                    };
                    if (!quota.maxRequests && !quota.maxTokens) {
                      setQuotaNote("Set at least one limit: requests or tokens.");
                      return;
                    }
                    void saveQuotas({ ...quotaData, quotas: [...quotaData.quotas, quota] });
                    setQuotaFormOpen(false);
                  }}>Save</button>
                  <button type="button" onClick={() => setQuotaFormOpen(false)}>Cancel</button>
                </fieldset>
                )}
                <div className="panelActions">
                  <button type="button" onClick={() => void saveQuotas(quotaData)}>Save quotas</button>
                  <button type="button" onClick={() => void refreshQuotas()}>Refresh quotas</button>
                </div>
              </div>
            ) : <p className="panelText">Loading quotas…</p>}
            </>) : null}
            {agentCardTab === "Automation" ? (<>
              <h3>Automation</h3>
              {renderAutomationControl("fallback")}
              {renderAutomationControl("fallbackCrossProvider")}
              {renderAutomationControl("autoFix")}
              {renderAutomationControl("recheckAfterApply")}
              <label>
                Maximum fix attempts per error
                <input type="number" min={1} max={20} value={agentAutomationFor().autoFixMaxAttempts}
                  onChange={(event) => updateAgentAutomation({
                    autoFixMaxAttempts: Math.min(20, Math.max(1, Number(event.target.value) || 10)),
                  })} />
              </label>
            </>) : null}
              </div>
            ) : null}
            {settingsTab === "Providers" ? (
              <>
            <h3>Agent providers <span className="lightbulb" title="Ways to reach a model. Keys are stored outside the workspace and never shown again. Local providers need no key."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></h3>
            <h4>Cloud providers</h4>
            <div className="presetRow">
              {providerPresets.filter((preset) => preset.category === "cloud").map((preset) => (
                <button key={preset.id} type="button" onClick={() => addProviderPreset(preset)}>+ {preset.name}</button>
              ))}
            </div>
            <p className="panelText">Use your own official key, one project. Routing between models on that key is fine; multiplying accounts or keys to dodge limits is not. Other people using Codecelot enter their own keys.</p>
            <h4>Local providers</h4>
            <div className="presetRow">
              {providerPresets.filter((preset) => preset.category === "local").map((preset) => (
                <button key={preset.id} type="button" onClick={() => addProviderPreset(preset)}>+ {preset.name}</button>
              ))}
            </div>
            <p className="panelText">Models running on this computer or your home network. No key needed for most; prompts stay local.</p>
            {providerForms.length === 0 ? <p className="panelText">No providers yet. Add one above.</p> : null}
            {[...providerForms]
              .sort((a, b) => Number(isLocalProvider(a)) - Number(isLocalProvider(b)))
              .map((form, formIndex, sortedForms) => {
              const fetched: FetchedModel[] = form.modelEntries ?? (form.models ?? []).map((id) => ({ id }));
              const rows = filterModelRows(overlayModels(form, fetched, modelLimits[form.id] ?? {}), form.modelSearch ?? "");
              const tiers = { ...tierDefaultsFor(form), ...(form.tierModels ?? {}) };
              const servedTiers = (Object.keys(tierLabels) as TaskTier[]).filter((tier) => tiers[tier]);
              const status = form.lastTestOk === true ? "connected ✓" : form.lastTestOk === false ? "test failed" : "not tested";
              const selectedKnown = form.model ? knownModelFor(form, form.model) : null;
              const category = providerCategoryOf(form);
              const local = category === "local";
              const showCategoryHeading = formIndex === 0 || providerCategoryOf(sortedForms[formIndex - 1]) !== category;
              return (
              <Fragment key={form.id}>
              {showCategoryHeading ? <h4>{local ? "Local providers" : "Cloud providers"}</h4> : null}
              <fieldset className="providerForm providerCard">
                <legend>{form.name || "Provider"} — {status}</legend>
                <p className="panelText">
                  {providerHost(form.baseUrl)} · key: {form.hasKey ? `set (${form.keySource})` : local ? "none needed" : "not set"}
                  {" · "}{form.modelCount ?? fetched.length} models · {fetchedAgeLabel(form.modelsFetchedAt)}
                </p>
                <p className="panelText">
                  Serves: {servedTiers.length ? servedTiers.map((tier) => `${tierLabels[tier]} (${tiers[tier]})`).join(" · ") : "no tier models set"}
                  {form.lastTestAt ? ` · last test ${new Date(form.lastTestAt).toLocaleString()}` : ""}
                </p>
                <p className="providerWarning">⚠ {dataUseLabels[form.dataUse ?? "unknown"]}{form.note ? ` ${form.note}` : ""}</p>
                {!form.hasKey && !local ? <p className="providerWarning">⚠ No key set yet.</p> : null}
                {form.model && !selectedKnown && !local ? <p className="providerWarning">⚠ Selected model {form.model}: free/paid and limits unknown.</p> : null}
                {form.testNote ?? form.lastTestMessage ? <p className="panelText">{form.testNote ?? form.lastTestMessage}</p> : null}
                <div className="panelActions">
                  <button type="button" onClick={() => void testProvider(form)}>Test</button>
                  <button type="button" onClick={() => { updateProviderForm(form.id, { showModels: !form.showModels }); if (!form.showModels) void testProvider(form); }}>Models</button>
                  <button type="button" onClick={() => duplicateProvider(form)}>Duplicate</button>
                  <button type="button" onClick={() => setProviderForms(providerForms.filter((entry) => entry.id !== form.id))}>Remove</button>
                </div>
                {form.showModels ? (
                  <div className="modelList">
                    <input placeholder="Search models…" value={form.modelSearch ?? ""} onChange={(event) => updateProviderForm(form.id, { modelSearch: event.target.value })} />
                    <p className="panelText">{fetchedAgeLabel(form.modelsFetchedAt)}. Limits are typical or your edits — check the provider page for your real numbers.</p>
                    {rows.map((row) => (
                      <div key={row.id} className={`modelRow${row.available ? "" : " unavailable"}`}>
                        <div>
                          <strong>{row.id}</strong> <span className={`modelBadge ${row.billing}`}>{row.billing}</span>
                          {row.available ? null : <span className="panelText"> not listed for this key</span>}
                          <div className="panelText">
                            context {row.contextTokens ? row.contextTokens.toLocaleString() : "unknown"} · tools {yesNoUnknown(row.tools)} · structured {yesNoUnknown(row.structuredOutput)}
                            {row.checked ? ` · checked ${row.checked}` : " · not in known-models table"}
                            {row.limitsEdited ? " · limits edited by you" : ""}
                          </div>
                          <div className="modelLimits">
                            {(["rpm", "tpm", "rpd"] as const).map((field) => (
                              <label key={field}>{field.toUpperCase()}
                                <input type="number" min="0" value={row.limits[field] ?? ""} placeholder="unknown"
                                  onChange={(event) => updateModelLimit(form.id, row.id, field, event.target.value)} />
                              </label>
                            ))}
                          </div>
                        </div>
                        <div className="panelActions">
                          <button type="button" disabled={!row.available} onClick={() => updateProviderForm(form.id, { model: row.id })}>Use</button>
                          {(Object.keys(tierLabels) as TaskTier[]).map((tier) => (
                            <button key={tier} type="button" disabled={!row.available} title={`Use for ${tierLabels[tier]} tasks`}
                              onClick={() => updateProviderForm(form.id, { tierModels: { ...(form.tierModels ?? {}), [tier]: row.id } })}>{tierLabels[tier][0]}</button>
                          ))}
                        </div>
                      </div>
                    ))}
                    {rows.length === 0 ? <p className="panelText">No models match. Test connection to refresh the list.</p> : null}
                  </div>
                ) : null}
                <details className="providerEdit">
                  <summary>Edit</summary>
                <label>Category
                  <select value={category} onChange={(event) => {
                    const next = event.target.value as ProviderCategory;
                    updateProviderForm(form.id, {
                      category: next, local: next === "local",
                      dataUse: next === "local" ? "local-private" : form.dataUse === "local-private" ? "unknown" : form.dataUse,
                    });
                  }}>
                    <option value="cloud">Cloud</option>
                    <option value="local">Local (this computer / home network)</option>
                  </select>
                </label>
                <label>Name<input value={form.name} onChange={(event) => updateProviderForm(form.id, { name: event.target.value })} /></label>
                <label>Address<input value={form.baseUrl} onChange={(event) => updateProviderForm(form.id, { baseUrl: event.target.value })} /></label>
                <label>
                  Model (pick from Models, or type your own)
                  <input value={form.model} placeholder="model name" list={`provider-models-${form.id}`}
                    onChange={(event) => updateProviderForm(form.id, { model: event.target.value })} />
                  <datalist id={`provider-models-${form.id}`}>
                    {(form.models ?? []).map((modelId) => <option key={modelId} value={modelId} />)}
                  </datalist>
                </label>
                {(Object.keys(tierLabels) as TaskTier[]).map((tier) => (
                  <label key={tier}>{tierLabels[tier]} tier model
                    <input value={tiers[tier] ?? ""} placeholder="not set" list={`provider-models-${form.id}`}
                      onChange={(event) => updateProviderForm(form.id, { tierModels: { ...(form.tierModels ?? {}), [tier]: event.target.value } })} />
                  </label>
                ))}
                <label>
                  API key
                  <input type="password" autoComplete="off" value={form.apiKey}
                    placeholder={form.hasKey ? "set — leave empty to keep" : "paste once, stored outside workspace"}
                    onChange={(event) => updateProviderForm(form.id, { apiKey: event.target.value, clearKey: false })} />
                </label>
                <label>Or key from environment variable<input value={form.apiKeyRef ?? ""} placeholder="PROVIDER_API_KEY" onChange={(event) => updateProviderForm(form.id, { apiKeyRef: event.target.value })} /></label>
                <label>Data use
                  <select value={form.dataUse ?? "unknown"} onChange={(event) => updateProviderForm(form.id, { dataUse: event.target.value as DataUse })}>
                    {(Object.keys(dataUseLabels) as DataUse[]).map((value) => <option key={value} value={value}>{dataUseLabels[value]}</option>)}
                  </select>
                </label>
                <label>
                  Segment token budget <span className="lightbulb" title="Estimated resent input tokens allowed in one tool segment before Codecelot stops Incomplete and offers Continue. Blank means no cap. Free tiers often want about 80000; paid providers can use more or no cap."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  <input type="number" min="0" step="1000" value={form.segmentTokenBudget ?? ""} placeholder="no cap"
                    onChange={(event) => updateProviderForm(form.id, { segmentTokenBudget: Number(event.target.value) || undefined })} />
                </label>
                <label>
                  Max tool rounds <span className="lightbulb" title="How many tool rounds one agent turn may use before it stops Incomplete and offers Continue. Blank uses the default of 20. Paid providers can use more."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  <input type="number" min="0" step="1" value={form.maxToolRounds ?? ""} placeholder="20"
                    onChange={(event) => updateProviderForm(form.id, { maxToolRounds: Number(event.target.value) || undefined })} />
                </label>
                <label>
                  Max tool calls <span className="lightbulb" title="How many tool calls one agent turn may use before it stops Incomplete and offers Continue. Blank uses the default of 50. Paid providers can use more."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  <input type="number" min="0" step="1" value={form.maxToolCalls ?? ""} placeholder="50"
                    onChange={(event) => updateProviderForm(form.id, { maxToolCalls: Number(event.target.value) || undefined })} />
                </label>
                <label>Note<input value={form.note ?? ""} placeholder="optional note" onChange={(event) => updateProviderForm(form.id, { note: event.target.value })} /></label>
                <details className="providerAdvanced">
                  <summary>Advanced</summary>
                <label>
                  API style <span className="lightbulb" title="How Codecelot talks to this provider. Chat completions fits most providers. Responses is the newer OpenAI style; pick it only when your provider asks for it."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  <select value={form.apiStyle ?? "chat"} onChange={(event) => updateProviderForm(form.id, { apiStyle: event.target.value as ProviderForm["apiStyle"] })}>
                    <option value="chat">Chat completions (most providers)</option>
                    <option value="responses">Responses (newer OpenAI style)</option>
                  </select>
                </label>
                <label>
                  Structured output <span className="lightbulb" title="Forces draft and fix replies into the reply + proposals format. Auto tries it and falls back once if the provider rejects it. On fails instead. Off uses prompt wording only."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span>
                  <select value={form.structuredOutput ?? "auto"} onChange={(event) => updateProviderForm(form.id, { structuredOutput: event.target.value as ProviderForm["structuredOutput"] })}>
                    <option value="auto">Auto — try, fall back if rejected</option>
                    <option value="on">On — required</option>
                    <option value="off">Off — prompt only</option>
                  </select>
                </label>
                {form.hasKey ? (
                  <Switch className="settingsSwitch" label="Remove stored key on save" checked={Boolean(form.clearKey)} onChange={(checked) => updateProviderForm(form.id, { clearKey: checked, apiKey: "" })} />
                ) : null}
                </details>
                </details>
              </fieldset>
              </Fragment>
              );
              })}
            <div className="panelActions">
              <button type="button" onClick={() => void saveProviders()}>Save providers</button>
            </div>
              </>
            ) : null}
            {settingsTab === "Shortcuts" ? (
              <>
            <h3>Shortcuts <span className="lightbulb" title="Click a binding, then press the new keys. Conflicts are refused. Saved in this browser."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></h3>
            <div className="shortcutList">
              {(Object.keys(shortcutLabels) as ShortcutAction[]).map((action) => (
                <div key={action} className="shortcutRow">
                  <span>{shortcutLabels[action]}</span>
                  <button
                    type="button"
                    className={shortcutCapture === action ? "active" : ""}
                    title="Click, then press the new shortcut"
                    onKeyDown={(event) => {
                      if (shortcutCapture !== action) return;
                      event.preventDefault();
                      if (event.key === "Escape") { setShortcutCapture(""); return; }
                      if (["Control", "Shift", "Alt", "Meta"].includes(event.key)) return;
                      const parts: string[] = [];
                      if (event.ctrlKey || event.metaKey) parts.push("ctrl");
                      if (event.altKey) parts.push("alt");
                      if (event.shiftKey) parts.push("shift");
                      parts.push(event.key.toLowerCase());
                      const binding = parts.join("+");
                      const conflict = (Object.keys(shortcutLabels) as ShortcutAction[]).find(
                        (other) => other !== action && settings.shortcuts[other] === binding,
                      );
                      if (conflict) {
                        log(`Shortcut ${formatBinding(binding)} already does: ${shortcutLabels[conflict]}. Not saved.`);
                      } else {
                        setSettings((previous) => ({ ...previous, shortcuts: { ...previous.shortcuts, [action]: binding } }));
                        log(`${shortcutLabels[action]} is now ${formatBinding(binding)}.`);
                      }
                      setShortcutCapture("");
                    }}
                    onClick={() => setShortcutCapture(action)}
                  >
                    {shortcutCapture === action ? "press keys…" : formatBinding(settings.shortcuts[action])}
                  </button>
                  <button type="button" className="iconButton" title="Unbind" onClick={() => setSettings((previous) => ({ ...previous, shortcuts: { ...previous.shortcuts, [action]: "" } }))}>×</button>
                </div>
              ))}
            </div>
            <div className="panelActions">
              <button type="button" onClick={() => setSettings((previous) => ({ ...previous, shortcuts: defaultShortcuts }))}>Reset shortcuts</button>
            </div>
            <p className="panelText">Fixed typing behaviour, not remappable: Enter keeps indentation, brackets close themselves, Home goes to first text.</p>
              </>
            ) : null}
            {settingsTab === "Language support" ? (
              <div className="settingsSection">
            <h3>Language support <span className="lightbulb" title="Codecelot reads the configs this project already has instead of inventing its own. Detection is read-only: config files are never rewritten. EditorConfig, tsconfig, and VS Code settings basics apply on save. Open LSP language servers run in the agent container (preview dropdown below; GDScript connects to Godot, external servers must be installed in the container). No VS Code extensions are run. Auto-detect uses file extension; a file pick wins, then detection, then the project pick for unknown extensions. With auto-detect off, the project pick is forced. Choices persist per project in browser settings. Project Prettier, Biome, and Stylelint run there too, only when you click Format/Check/Fix in the editor tools. tsconfig extends chains and Vite aliases (read statically, never executed) feed import wires. Agent skill files live in the Skills tab."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></h3>
            <h4>Automation</h4>
            {renderAutomationControl("honourProjectConfigs")}
            {renderAutomationControl("languageServer")}

            {renderAutomationControl("autoDetect")}
            {renderAutomationControl("autoCompletion")}
            <label className="settingsRow">
              <span>Project language{project ? ` (${project})` : ""}</span>
              <select
                value={project ? settings.languageSettings.projects[project]?.project ?? "" : ""}
                disabled={!project}
                onChange={(event) => setSettings((previous) => ({ ...previous, languageSettings: withProjectLanguage(previous.languageSettings, project, event.target.value) }))}
              >
                <option value="">{detectedProjectLanguage(projectPaths)
                  ? `Auto-detect (${detectedProjectLanguage(projectPaths)?.label} detected)`
                  : "Auto-detect (no project pick)"}</option>
                <option value={noLanguageId}>No language support</option>
                {languageGroups().map((group) => (
                  <optgroup key={group.category} label={group.category}>
                    {group.entries.map((language) => (
                      <option key={language.id} value={language.id}>
                        {language.framework && language.label !== language.framework ? `${language.framework} (${language.label})` : language.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <label className="settingsRow">
              <span>Open file language{currentFile ? ` (${currentFile})` : ""}</span>
              <select
                value={project && currentFile ? settings.languageSettings.projects[project]?.files[currentFile] ?? "" : ""}
                disabled={!project || !currentFile}
                onChange={(event) => setSettings((previous) => ({ ...previous, languageSettings: withFileLanguage(previous.languageSettings, project, currentFile, event.target.value) }))}
              >
                <option value="">Use auto / project</option>
                <option value={noLanguageId}>No language support</option>
                {languageGroups().map((group) => (
                  <optgroup key={group.category} label={group.category}>
                    {group.entries.map((language) => (
                      <option key={language.id} value={language.id}>
                        {language.framework && language.label !== language.framework ? `${language.framework} (${language.label})` : language.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <p className="panelText">
              {currentFile
                ? resolvedLanguage.language
                  ? `Applied to ${currentFile}: ${resolvedLanguage.language.label} (${resolvedLanguage.source === "file" ? "file pick" : resolvedLanguage.source === "project" ? "project pick" : "auto-detected"}) · ${resolvedLanguage.language.server}`
                  : `Applied to ${currentFile}: no language support (${resolvedLanguage.source === "file" || resolvedLanguage.source === "project" ? "manual pick" : settings.languageSettings.autoDetect ? "unknown file type; pick a language above" : "auto-detect off; pick a project/file language"})`
                : "Open a file to see which language support applies."}
            </p>

            {(() => {
              const previewGroups = languagePreviewGroups(
                projectPaths, resolvedLanguage.language?.id ?? "",
              );
              const previewOptions = previewGroups.flatMap((group) => group.options);
              const preview = previewOptions.find((option) => option.value === languagePreview)
                ?? previewOptions.find((option) =>
                  option.value === `language:${resolvedLanguage.language?.id ?? detectedProjectLanguage(projectPaths)?.id ?? "typescript"}`)
                ?? previewOptions[0];
              const code = preview.exampleKind === "framework"
                ? exampleForFramework(preview.exampleKey)
                : exampleForLanguage(preview.exampleKey);
              return (
                <div className="languagePreview">
                  <label className="settingsRow languagePreviewPicker">
                    <span>Preview example</span>
                    <select
                      aria-label="Language or framework preview example"
                      value={preview.value}
                      onChange={(event) => setLanguagePreview(event.target.value)}
                    >
                      {previewGroups.map((group) => (
                        <optgroup key={group.category} label={group.category}>
                          {group.options.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </label>
                  <p className="languagePreviewStatus" title={preview.title}>
                    {preview.detail}
                  </p>
                  <pre className="languagePreviewCode" aria-label={`${preview.label} code example`}>
                    {tokensByLine(code, "", preview.languageId).map((line, lineIndex) => (
                      <span key={lineIndex} className="codeLine">
                        {line.length ? line.map((token, tokenIndex) => (
                          <span key={tokenIndex} className={token.className}>{token.text}</span>
                        )) : " "}
                      </span>
                    ))}
                  </pre>
                </div>
              );
            })()}
            <label className="settingsRow">
              <span>Diagnostics update</span>
              <select
                value={settings.languageDiagnosticsMode}
                onChange={(event) => setSettings((previous) => ({ ...previous, languageDiagnosticsMode: event.target.value as Settings["languageDiagnosticsMode"] }))}
              >
                <option value="idle">After typing pauses</option>
                <option value="save">On save only</option>
              </select>
            </label>
            <label className="settingsRow">
              <span>Diagnostics pause (seconds)</span>
              <input
                type="number" min={0.5} max={10} step={0.5}
                value={settings.languageDiagnosticsDelayMs / 1000}
                disabled={settings.languageDiagnosticsMode === "save"}
                onChange={(event) => setSettings((previous) => ({ ...previous, languageDiagnosticsDelayMs: clampLspDelay(Number(event.target.value) * 1000, 2500, 500, 10000) }))}
              />
            </label>
            <label className="settingsRow">
              <span>Completion pause (milliseconds)</span>
              <input
                type="number" min={0} max={2000} step={50}
                value={settings.languageCompletionDelayMs}
                onChange={(event) => setSettings((previous) => ({ ...previous, languageCompletionDelayMs: clampLspDelay(Number(event.target.value), 350, 0, 2000) }))}
              />
            </label>
            <p className="panelText">
              {settings.languageServer
                ? lspStatus
                  ? lspStatus.available
                    ? `Running: ${lspStatus.server ?? "language server"}${lspStatus.note ? `. ${lspStatus.note}` : ""}`
                    : `Unavailable: ${lspStatus.note ?? "agent container not running"}`
                  : "Open a supported file; its server starts in the agent container (docker compose --profile agent up). Project servers and TypeScript win over the bundled ones."
                : "Off. The built-in save-time type check still runs."}
            </p>
            {project ? (
              languageConfigs.length > 0 ? (
                <div className="languageConfigs">
                  {(Object.keys(configKindLabels) as ConfigKind[]).filter((kind) => kind !== "agent-markdown").map((kind) => {
                    const group = languageConfigs.filter((config) => config.kind === kind);
                    if (group.length === 0) return null;
                    return (
                      <div key={kind} className="languageConfigGroup">
                        <div className="languageConfigKind">{configKindLabels[kind]}</div>
                        {group.map((config) => (
                          <div key={config.path} className="languageConfigRow" title={config.detail || config.label}>
                            <span>{config.path}</span>
                            <span className="languageConfigDetail">
                              {kind === "vite"
                                ? `${viteConfigInfo(config).aliases.length} alias${viteConfigInfo(config).aliases.length === 1 ? "" : "es"} (static)`
                                : kind === "tsconfig" && config.detail !== "extends target"
                                  ? (() => {
                                      const info = tsConfigInfo(config, languageConfigs);
                                      const parts = [
                                        info.extends.length ? `extends ${info.extends.join(", ")}` : "",
                                        info.unresolvedExtends.length ? `unresolved: ${info.unresolvedExtends.join(", ")}` : "",
                                        Object.keys(info.paths).length ? `${Object.keys(info.paths).length} path aliases` : "",
                                      ].filter(Boolean);
                                      return parts.join(" · ") || config.label;
                                    })()
                                  : config.detail || (kind === "eslint"
                                    ? (settings.eslintEnabled ? "run in the agent container" : "detected; ESLint is off in Settings ▸ Linting")
                                    : kind === "prettier" || kind === "biome" || kind === "stylelint"
                                      ? "explicit runs in the agent container"
                                      : config.label)}
                            </span>
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="panelText">No project configs detected in {project}. Codecelot's built-in lint rules in Settings ▸ Linting apply.</p>
              )
            ) : (
              <p className="panelText">Open a project to see its detected configs.</p>
            )}
            {currentFile ? (
              <div className="effectiveSettings">
                <div className="languageConfigKind">Effective for {currentFile}</div>
                {(() => {
                  const effective = effectiveForFile(currentFile);
                  const rows: [string, string, string][] = [
                    ["Indentation", effective.lint.indentStyle, effective.sources.indentStyle],
                    ["Indent width", String(effective.lint.indentWidth), effective.sources.indentWidth],
                    ["Trim trailing whitespace", effective.lint.trimTrailing ? "yes" : "no", effective.sources.trimTrailing],
                    ["End of line", effective.endOfLine ? effective.endOfLine.toUpperCase() : "as written", effective.sources.endOfLine],
                    ["Final newline", effective.insertFinalNewline === null ? "as written" : effective.insertFinalNewline ? "yes" : "no", effective.sources.insertFinalNewline],
                  ];
                  return rows.map(([name, value, source]) => (
                    <div key={name} className="languageConfigRow">
                      <span>{name}: {value}</span>
                      <span className="languageConfigDetail">from {source}</span>
                    </div>
                  ));
                })()}
              </div>
            ) : null}
              </div>
            ) : null}
            {settingsTab === "Linting" ? (
              <div className="settingsSection">
            <h3>Linting <span className="lightbulb" title="Applied when you Save file, never while you type unless you opt in. Blocks keep the position they were written in."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></h3>
            {renderAutomationControl("eslintEnabled")}
            {renderAutomationControl("eslintFixOnSave")}
            <p className="panelText">
              {eslintStatusLabel(eslintResult, settings.eslintEnabled, Boolean(currentFile) && eslintFileSupported(currentFile))}
            </p>
            <label className="settingsRow">
              <span>Indentation</span>
              <select
                value={settings.lint.indentStyle}
                onChange={(event) => setSettings((previous) => ({ ...previous, lint: { ...previous.lint, indentStyle: event.target.value as LintSettings["indentStyle"] } }))}
              >
                <option value="tabs">Tabs</option>
                <option value="spaces">Spaces</option>
              </select>
            </label>
            <label className="settingsRow">
              <span>Indent width</span>
              <input
                type="number" min={1} max={8} value={settings.lint.indentWidth}
                onChange={(event) => setSettings((previous) => ({ ...previous, lint: { ...previous.lint, indentWidth: Math.min(8, Math.max(1, Number(event.target.value) || 2)) } }))}
              />
            </label>
            {renderAutomationControl("importsFirst")}
            {renderAutomationControl("trimTrailing")}
            {renderAutomationControl("applyWhileTyping")}
              </div>
            ) : null}
            {settingsTab === "Automation" ? (
              <div className="settingsSection">
            <h3>Automation <span className="lightbulb" title="Everything that acts without an explicit click, regrouped in one place. These are the same switches and Off/Ask/On controls as in their home tabs (General, Agent, Language support, Linting); changing one here changes it there. Ask is the semi-manual middle: the feature pauses for your decision instead of running on its own."><i className="fa-solid fa-lightbulb" aria-hidden="true" /></span></h3>
            {automationGroups().filter((group) => group.home !== "Agent").map((group) => (
              <Fragment key={group.home}>
                <h4>{group.home}</h4>
                {group.definitions.map((definition) => renderAutomationControl(definition.id))}
              </Fragment>
            ))}
              </div>
            ) : null}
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
      {layout.pending ? (
        <div className="modalOverlay">
          <div className="modal" role="dialog" aria-label="Choose a slot">
            <h2>{viewLabels[layout.pending.displaced]} needs a new slot</h2>
            <p className="panelText">
              {viewLabels[layout.pending.view]} {layout.pending.applied ? "came back to" : "will take"} the {slotLabels[layout.pending.target].toLowerCase()}.
              Where should {viewLabels[layout.pending.displaced]} go?
            </p>
            <div className="modalActions layoutChoices">
              {displacedOptions(layout).map((slot) => (
                <button key={slot} type="button" onClick={() => setLayout((previous) => resolvePending(previous, slot))}>
                  {slotLabels[slot]}{layout.pending && !layout.pending.applied && layout.slots[layout.pending.view] === slot ? " (swap)" : ""}
                </button>
              ))}
              <button type="button" onClick={() => setLayout((previous) => cancelPending(previous))}>
                {layout.pending.applied ? "First free slot" : "Cancel"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {approvals.length > 0 ? (
        <div className="modalOverlay" style={{ zIndex: 30 }}>
          <div className="modal modalWide" role="alertdialog" aria-label="Agent approval needed">
            <h2>Agent approval needed{approvals.length > 1 ? ` (1 of ${approvals.length})` : ""}</h2>
            <p className="panelText">
              The agent is paused, waiting for your decision on this exact action.
            </p>
            <p>
              <strong>{approvals[0].summary}</strong>
            </p>
            <p className="proposalMeta">
              {approvals[0].tool}{approvals[0].class ? ` · ${approvals[0].class}` : ""}
              {approvals[0].createdAt ? ` · ${new Date(approvals[0].createdAt).toLocaleTimeString()}` : ""}
            </p>
            {approvals[0].detail ? (
              <pre className="stackTrace" style={{ whiteSpace: "pre-wrap" }}>{approvals[0].detail}</pre>
            ) : null}
            {approvals[0].diff ? <DiffView diff={approvals[0].diff} /> : null}
            {approvalError ? <p className="errorText">{approvalError}</p> : null}
            <div className="modalActions" style={{ justifyContent: "flex-start", flexWrap: "wrap" }}>
              <button
                type="button"
                disabled={Boolean(approvalBusy)}
                title="Allow this one action, then ask again next time"
                onClick={() => void decideApproval(approvals[0], "allow_once")}
              >
                {approvalBusy === approvals[0].id ? <span className="spinner" /> : null} Allow once
              </button>
              <button
                type="button"
                disabled={Boolean(approvalBusy)}
                title="Allow this kind of action for the rest of this session"
                onClick={() => void decideApproval(approvals[0], "allow_session")}
              >
                Allow for this session
              </button>
              <button
                type="button"
                disabled={Boolean(approvalBusy)}
                title="Refuse this action; the agent is told no"
                onClick={() => void decideApproval(approvals[0], "deny")}
              >
                Deny
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {checkpointDiff ? (
        <div className="modalOverlay" style={{ zIndex: 20 }} onClick={() => setCheckpointDiff(null)}>
          <div
            className="modal modalWide"
            role="dialog"
            aria-label="Checkpoint diff"
            onClick={(event) => event.stopPropagation()}
          >
            <h2>Checkpoint diff</h2>
            <p className="panelText">
              Changes since {new Date(checkpointDiff.checkpoint.at).toLocaleString()}
              {" · "}{checkpointDiff.checkpoint.kind} · {checkpointDiff.checkpoint.reason}
            </p>
            {checkpointDiff.loading ? (
              <p className="panelText"><span className="spinner" /> Loading diff…</p>
            ) : checkpointDiff.error ? (
              <p className="errorText">{checkpointDiff.error}</p>
            ) : checkpointDiff.files.length === 0 ? (
              <p className="panelText">No file changes since this checkpoint.</p>
            ) : (
              checkpointDiff.files.map((file, index) => (
                <details key={file.path} open={index === 0} style={{ marginBottom: 8 }}>
                  <summary>
                    {file.path} <span className="proposalMeta">{file.status}</span>
                  </summary>
                  {file.diff ? <DiffView diff={file.diff} /> : <p className="panelText">No diff text for this file.</p>}
                </details>
              ))
            )}
            {checkpointDiff.truncated ? (
              <p className="panelText">Diff truncated by the server; the largest changes are shortened.</p>
            ) : null}
            <div className="modalActions">
              <button type="button" onClick={() => setCheckpointDiff(null)}>Close</button>
            </div>
          </div>
        </div>
      ) : null}

    </div>
  );
}



// TreeWires draws the import/export/test connections as angular wires
// beside the tree rows (Space style) instead of a separate list: dot
// beside the source row's content, bend lane near the panel's right
// edge, arrowhead beside the importing row's content. It measures
// each visible file row's content edge (name, type, badges, depth
// indent included) for the dot and arrowhead, and collapsed or
// filtered-out files simply have no wire. When the panel is too slim
// the wires hide entirely and only the count badges remain.
function TreeWires({
  rows,
  currentFile,
  onOpenFile,
}: {
  rows: ConnectionRow[];
  currentFile: string;
  onOpenFile: (path: string) => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [geometry, setGeometry] = useState<{
    width: number;
    height: number;
    anchors: Map<string, { y: number; contentRight: number }>;
  }>({ width: 0, height: 0, anchors: new Map() });
  const geometryKey = useRef("");
  useEffect(() => {
    const wrap = svgRef.current?.parentElement;
    if (!wrap) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const wrapRect = wrap.getBoundingClientRect();
        const anchors = new Map<string, { y: number; contentRight: number }>();
        wrap.querySelectorAll<HTMLElement>("[data-tree-path]").forEach((row) => {
          const path = row.dataset.treePath;
          if (!path) return;
          const rect = row.getBoundingClientRect();
          // The row button stretches the full panel width; its
          // children (icon, name, type, test link, count badges) end
          // where the visible content ends. That edge, depth indent
          // included, is what the dot and arrowhead hug.
          let contentRight = rect.left - wrapRect.left;
          row.querySelectorAll<HTMLElement>(".treeMain > *").forEach((child) => {
            contentRight = Math.max(contentRight, child.getBoundingClientRect().right - wrapRect.left);
          });
          anchors.set(path, {
            y: rect.top - wrapRect.top + rect.height / 2,
            contentRight,
          });
        });
        // Height from the tree list itself: the overlay svg must not
        // feed its own old height back into the measurement.
        const treeRect = wrap.querySelector("ul.tree")?.getBoundingClientRect();
        const height = treeRect ? Math.ceil(treeRect.bottom - wrapRect.top) : wrap.clientHeight;
        const next = { width: wrap.clientWidth, height, anchors };
        const key = `${next.width}x${next.height}:${[...anchors].map(([path, anchor]) => `${path}@${Math.round(anchor.y)},${Math.round(anchor.contentRight)}`).join("|")}`;
        if (key !== geometryKey.current) {
          geometryKey.current = key;
          setGeometry(next);
        }
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    const treeList = wrap.querySelector("ul.tree");
    if (treeList) observer.observe(treeList);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [rows, currentFile]);
  const wires = treeWirePaths(rows, geometry.anchors, geometry.width, currentFile);
  // Reserve the gutter only while wires show, so a slim panel (or a
  // project with no visible connections) keeps the full row width.
  useEffect(() => {
    const wrap = svgRef.current?.parentElement;
    if (wrap) wrap.dataset.wires = wires.length > 0 ? "shown" : "hidden";
  }, [wires.length]);
  if (wires.length === 0) return <svg ref={svgRef} className="treeWires" aria-hidden="true" />;
  return (
    <svg
      ref={svgRef}
      className="treeWires"
      width={geometry.width}
      height={geometry.height}
      viewBox={`0 0 ${geometry.width} ${geometry.height}`}
      aria-label="Import and export connections in the tree"
    >
      {wires.map((wire) => (
        <g
          key={wire.key}
          className={`treeWire ${wire.kind}${wire.focused ? " focused" : ""}`}
          role="button"
          tabIndex={0}
          aria-label={`${wire.label}. Activate to open ${wire.toFile}.`}
          onClick={() => onOpenFile(wire.toFile)}
          onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpenFile(wire.toFile); } }}
        >
          <title>{`${wire.label} — click to open ${wire.toFile}`}</title>
          <path d={wire.path} fill="none" />
          <circle cx={wire.sourceRight + 4} cy={wire.sourceY} r="3" />
          <polygon
            points={`${wire.targetRight + 2},${wire.targetY} ${wire.targetRight + 11},${wire.targetY - 4.5} ${wire.targetRight + 11},${wire.targetY + 4.5}`}
          />
        </g>
      ))}
    </svg>
  );
}

// TreeRow renders folders, files, and each file's blocks nested under it,
// like the Space Project panel: type labels, magenta test badges, export
// arrows. Chevron clicks expand/collapse without opening anything; search
// auto-expands matching folders and files so matches stay visible.
function TreeRow({
  node,
  depth,
  selectedPath,
  currentFile,
  search,
  blocksByFile,
  connectionsByFile,
  testCounts,
  treeExpansion,
  onTogglePath,
  onOpenFile,
  onSelectFolder,
  onOpenBlock,
  onToggleExport,
  onImportBlock,
  dragPath,
  dropPath,
  onDragStart,
  onDragEnd,
  onDropTarget,
  onDrop,
}: {
  node: TreeNode;
  depth: number;
  selectedPath: string;
  currentFile: string;
  search: string;
  blocksByFile: { file: string; blocks: CodeBlock[] }[];
  connectionsByFile: Map<string, FileConnections>;
  testCounts: Map<string, number>;
  treeExpansion: TreeExpansion;
  onTogglePath: (path: string, fallback: boolean) => void;
  onOpenFile: (path: string, pin: boolean) => void;
  onSelectFolder: (path: string) => void;
  onOpenBlock: (file: string, block: CodeBlock) => void;
  onToggleExport: (file: string, block: CodeBlock) => void;
  onImportBlock: (file: string, block: CodeBlock) => void;
  dragPath: string;
  dropPath: string | null;
  onDragStart: (path: string) => void;
  onDragEnd: () => void;
  onDropTarget: (path: string | null) => void;
  onDrop: (source: string, targetFolder: string) => void;
}) {
  const fileBlocks = node.kind === "file" && !isTestFile(node.path)
    ? blocksByFile.find((entry) => entry.file === node.path)?.blocks ?? []
    : [];
  const visibleBlocks = search
    ? fileBlocks.filter((block) => block.name.toLowerCase().includes(search) || block.kind.includes(search) || node.path.toLowerCase().includes(search))
    : fileBlocks;
  // Defaults: folders open, only the current file's blocks open. Search
  // overrides saved choices so matching children/blocks are never hidden.
  const expanded = search
    ? node.kind === "folder" ? node.children.length > 0 : visibleBlocks.length > 0
    : isTreePathExpanded(treeExpansion, node.path, node.kind === "folder" || node.path === currentFile);
  const language = /\.(ts|tsx)$/.test(node.path) ? "TYPESCRIPT" : /\.(js|jsx|mjs|cjs)$/.test(node.path) ? "JAVASCRIPT" : "";
  const companionTest = node.path.replace(/\.(js|mjs|cjs|ts|tsx)$/, ".test.$1");
  const hasCompanionTest = blocksByFile.some((entry) => entry.file === companionTest);
  const fileConnections = node.kind === "file" ? connectionsByFile.get(node.path) : undefined;
  return (
    <li>
      <div
        className={[
          "treeRow",
          node.path === selectedPath || node.path === currentFile ? "selected" : "",
          isTestFile(node.path) ? "testFile" : "",
          dragPath === node.path ? "dragging" : "",
          node.kind === "folder" && dropPath === node.path ? "dropTarget" : "",
        ].filter(Boolean).join(" ")}
        style={{ paddingLeft: `${8 + depth * 16}px` }}
        data-tree-path={node.kind === "file" ? node.path : undefined}
        draggable
        title={`Drag to move ${node.path}`}
        onDragStart={(event) => {
          event.dataTransfer.setData("text/plain", node.path);
          event.dataTransfer.effectAllowed = "move";
          onDragStart(node.path);
        }}
        onDragEnd={onDragEnd}
        onDragOver={node.kind === "folder" ? (event) => {
          if (!dragPath || dragPath === node.path || node.path.startsWith(`${dragPath}/`)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          onDropTarget(node.path);
        } : undefined}
        onDragLeave={node.kind === "folder" ? () => onDropTarget(null) : undefined}
        onDrop={node.kind === "folder" ? (event) => {
          event.preventDefault();
          onDrop(event.dataTransfer.getData("text/plain") || dragPath, node.path);
        } : undefined}
      >
        {node.kind === "folder" ? (
          <>
            {node.children.length > 0 ? (
              <button
                type="button"
                className="treeChevron"
                aria-expanded={expanded}
                title={expanded ? `Collapse ${node.name}` : `Expand ${node.name}`}
                onClick={() => onTogglePath(node.path, true)}
              >
                <i className={`fa-solid ${expanded ? "fa-chevron-down" : "fa-chevron-right"}`} aria-hidden="true" />
              </button>
            ) : <span className="treeChevronSpacer" />}
            <button type="button" className="treeMain" title={node.path} onClick={() => onSelectFolder(node.path)}>
              <i className={`fa-solid ${expanded ? "fa-folder-open" : "fa-folder"} treeIconFolder`} aria-hidden="true" /> <span className="treeFileName">{node.name}</span>
            </button>
          </>
        ) : (
          <>
            {fileBlocks.length > 0 ? (
              <button
                type="button"
                className="treeChevron"
                aria-expanded={expanded}
                title={expanded ? "Hide blocks" : "Show blocks"}
                onClick={() => onTogglePath(node.path, node.path === currentFile)}
              >
                <i className={`fa-solid ${expanded ? "fa-chevron-down" : "fa-chevron-right"}`} aria-hidden="true" />
              </button>
            ) : <span className="treeChevronSpacer" />}
            <button type="button" className="treeMain" title={`${node.path} — click previews, double-click keeps open`} onClick={() => onOpenFile(node.path, false)} onDoubleClick={() => onOpenFile(node.path, true)}>
              <i className={`fa-solid ${isTestFile(node.path) ? "fa-flask treeIconTest" : "fa-file-code treeIconFile"}`} aria-hidden="true" />
              <span className="treeFileName">{node.name}</span>
              {language ? <span className="treeLanguage">{language}</span> : null}
              {hasCompanionTest ? <span className="treeTestLink">tests: {companionTest.split("/").pop()}</span> : null}
              {fileConnections && fileConnections.imports.length > 0 ? (
                <span className="connectionBadge importBadge" title={`Imports from: ${fileConnections.imports.map((entry) => entry.resolved).join(", ")}`}>
                  <i className="fa-solid fa-arrow-down" aria-hidden="true" /> {fileConnections.imports.length}
                </span>
              ) : null}
              {fileConnections && fileConnections.exportedNames.length > 0 ? (
                <span className="connectionBadge exportBadge" title={`Exports: ${fileConnections.exportedNames.join(", ")}${fileConnections.importedBy.length ? ` — imported by ${fileConnections.importedBy.join(", ")}` : ""}`}>
                  <i className="fa-solid fa-arrow-up" aria-hidden="true" /> {fileConnections.exportedNames.length}
                </span>
              ) : null}
              {isTestFile(node.path) ? <span className="testBadge">TEST</span> : null}
            </button>
          </>
        )}
      </div>
      {expanded && node.children.length > 0 ? (
        <ul className="tree">
          {node.children.map((child) => (
            <TreeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              currentFile={currentFile}
              search={search}
              blocksByFile={blocksByFile}
              connectionsByFile={connectionsByFile}
              testCounts={testCounts}
              treeExpansion={treeExpansion}
              onTogglePath={onTogglePath}
              onOpenFile={onOpenFile}
              onSelectFolder={onSelectFolder}
              onOpenBlock={onOpenBlock}
              onToggleExport={onToggleExport}
              onImportBlock={onImportBlock}
              dragPath={dragPath}
              dropPath={dropPath}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onDropTarget={onDropTarget}
              onDrop={onDrop}
            />
          ))}
        </ul>
      ) : null}
      {expanded && visibleBlocks.length > 0 ? (
        <ul className="tree blockTree">
          {visibleBlocks.map((block) => {
            const count = testCounts.get(block.name) ?? 0;
            return (
              <li key={block.id} className="blockTreeRow" style={{ paddingLeft: `${28 + depth * 16}px` }}>
                <button type="button" className="blockTreeMain" title={`Open ${block.name} in ${node.path}`} onClick={() => onOpenBlock(node.path, block)}>
                  <i
                    className={`fa-solid ${block.kind === "function" ? "fa-code treeIconFunction" : block.kind === "data" ? "fa-database treeIconData" : block.kind === "class" ? "fa-cubes treeIconClass" : "fa-arrow-right-to-bracket treeIconImport"}`}
                    aria-hidden="true"
                  />
                  <span className="blockTreeName">{block.name}</span>
                  <span className="blockKind">{block.kind.toUpperCase()}</span>
                  {block.kind === "import" && block.source ? (
                    <span className="blockConnection importConnection">
                      from {fileConnections?.imports.find((entry) => entry.source === block.source)?.resolved ?? block.source}
                    </span>
                  ) : null}
                  {block.exported && fileConnections && fileConnections.importedBy.length > 0 ? (
                    <span className="blockConnection exportConnection">
                      imported by {fileConnections.importedBy.length}
                    </span>
                  ) : null}
                </button>
                {count > 0 ? <span className="testCountBadge">{count} {count === 1 ? "test" : "tests"}</span> : null}
                {block.kind !== "import" ? (
                  <button
                    type="button"
                    className={block.exported ? "exportArrow exported" : "exportArrow"}
                    title={block.exported ? `Stop exporting ${block.name}` : `Export ${block.name} from ${node.path}`}
                    onClick={() => onToggleExport(node.path, block)}
                  >
                    <i className="fa-solid fa-arrow-up" aria-hidden="true" />
                  </button>
                ) : null}
                {block.exported && node.path !== currentFile ? (
                  <button
                    type="button"
                    className="exportArrow importArrow"
                    title={`Import ${block.name} into ${currentFile || "the open file"}`}
                    disabled={!currentFile}
                    onClick={() => onImportBlock(node.path, block)}
                  >
                    <i className="fa-solid fa-arrow-down" aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}
