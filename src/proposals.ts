// Pure proposal-apply logic: text in, new text out. Append proposals
// never replace an existing block; replace proposals swap one named
// block; file proposals replace (or create) the whole file.
import { parseBlocks } from "./blocks.ts";
import { appendCodeToFile } from "./editor.ts";

export type ProposalMode = "append" | "replace" | "file";

export interface ProposalChange {
  file: string;
  blockName?: string;
  mode?: ProposalMode;
  // Draft proposals carry newCode; propose_change carries code. Either
  // one is the proposed text, code winning when both are present.
  newCode?: string;
  code?: string;
  diff?: string;
}

export interface NormalizedProposal extends ProposalChange {
  title: string;
  description?: string;
  newCode: string;
}

// proposalCode is the proposed text, whichever field carried it.
export function proposalCode(proposal: ProposalChange): string {
  return proposal.code ?? proposal.newCode ?? "";
}

const proposalModes: ProposalMode[] = ["append", "replace", "file"];

// normalizeProposal validates one raw proposal from the server (draft
// format or propose_change format) into the card shape. Null means the
// proposal cannot be shown or applied safely.
export function normalizeProposal(raw: unknown): NormalizedProposal | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  const file = typeof entry.file === "string" ? entry.file.trim() : "";
  const code = typeof entry.code === "string" ? entry.code
    : typeof entry.newCode === "string" ? entry.newCode : null;
  if (!file || code === null) return null;
  const mode = proposalModes.includes(entry.mode as ProposalMode)
    ? entry.mode as ProposalMode
    : undefined;
  const blockName = typeof entry.blockName === "string" && entry.blockName
    ? entry.blockName : undefined;
  return {
    title: typeof entry.title === "string" && entry.title.trim()
      ? entry.title
      : mode === "file" ? `Write ${file}` : `Change ${file}`,
    file,
    blockName,
    mode,
    newCode: code,
    code,
    description: typeof entry.description === "string" && entry.description
      ? entry.description : undefined,
    diff: typeof entry.diff === "string" && entry.diff ? entry.diff : undefined,
  };
}

// declaredNames lists top-level names new code declares (class, function,
// variable, or imported binding). Test calls declare none.
export function declaredNames(code: string): string[] {
  const names: string[] = [];
  for (const block of parseBlocks(code)) {
    const blockNames = block.kind === "import" ? block.members : [block.name];
    for (const name of blockNames) {
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

// isAppendProposal decides append vs replace. Append mode, test files,
// and proposals with no target block always append.
export function isAppendProposal(proposal: ProposalChange): boolean {
  if (proposal.mode === "append") return true;
  if (proposal.mode === "replace" || proposal.mode === "file") return false;
  return !proposal.blockName || /\.test\.(js|mjs|cjs)$/.test(proposal.file);
}

// proposalActionLabel says plainly what Accept will do.
export function proposalActionLabel(proposal: ProposalChange): string {
  if (proposal.file === ".codecelot/rules") {
    return proposal.blockName ? `Add rule for ${proposal.blockName}` : "Add project-wide rule";
  }
  if (proposal.mode === "file") {
    return `Write ${proposal.file} (whole file)`;
  }
  if (!isAppendProposal(proposal)) {
    return `Replace ${proposal.blockName} in ${proposal.file}`;
  }
  const declared = declaredNames(proposalCode(proposal));
  if (declared.length > 0) return `Append to ${proposal.file} · new ${declared.join(", ")}`;
  if (proposal.blockName) return `Append to ${proposal.file} · for ${proposal.blockName}`;
  return `Append to ${proposal.file}`;
}

// appendCode adds code at the end, refusing names the file already has.
function appendCode(baseText: string, proposal: ProposalChange): string {
  const existingNames = new Set(declaredNames(baseText));
  const duplicate = declaredNames(proposalCode(proposal)).find((name) => existingNames.has(name));
  if (duplicate) {
    throw new Error(
      `Cannot append to ${proposal.file}: ${duplicate} already exists in that file. ` +
      `Rename the new block, or ask for a replacement proposal instead. Nothing was changed.`,
    );
  }
  return appendCodeToFile(baseText, proposalCode(proposal));
}

// applyProposalToText returns the file text after accepting one proposal.
// Append mode never replaces, even when blockName matches an existing
// block (a drafted test's blockName names the block under test). File
// mode is the whole file, exactly as proposed, new or existing.
export function applyProposalToText(baseText: string, proposal: ProposalChange): string {
  if (proposal.mode === "file") return proposalCode(proposal);
  if (!isAppendProposal(proposal) && proposal.blockName) {
    const target = parseBlocks(baseText).find((block) => block.name === proposal.blockName);
    if (target) {
      return baseText.slice(0, target.startOffset) + proposalCode(proposal).trimEnd() + baseText.slice(target.endOffset);
    }
  }
  return appendCode(baseText, proposal);
}
