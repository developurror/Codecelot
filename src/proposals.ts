// Pure proposal-apply logic: text in, new text out. Append proposals
// never replace an existing block; replace proposals swap one named block.
import { parseBlocks } from "./blocks.ts";

export type ProposalMode = "append" | "replace";

export interface ProposalChange {
  file: string;
  blockName?: string;
  mode?: ProposalMode;
  newCode: string;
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
  if (proposal.mode === "replace") return false;
  return !proposal.blockName || /\.test\.(js|mjs|cjs)$/.test(proposal.file);
}

// proposalActionLabel says plainly what Accept will do.
export function proposalActionLabel(proposal: ProposalChange): string {
  if (proposal.file === ".codecelot/rules") {
    return proposal.blockName ? `Add rule for ${proposal.blockName}` : "Add project-wide rule";
  }
  if (!isAppendProposal(proposal)) {
    return `Replace ${proposal.blockName} in ${proposal.file}`;
  }
  const declared = declaredNames(proposal.newCode);
  if (declared.length > 0) return `Append to ${proposal.file} · new ${declared.join(", ")}`;
  if (proposal.blockName) return `Append to ${proposal.file} · for ${proposal.blockName}`;
  return `Append to ${proposal.file}`;
}

// appendCode adds code at the end, refusing names the file already has.
function appendCode(baseText: string, proposal: ProposalChange): string {
  const existingNames = new Set(declaredNames(baseText));
  const duplicate = declaredNames(proposal.newCode).find((name) => existingNames.has(name));
  if (duplicate) {
    throw new Error(
      `Cannot append to ${proposal.file}: ${duplicate} already exists in that file. ` +
      `Rename the new block, or ask for a replacement proposal instead. Nothing was changed.`,
    );
  }
  const separator = !baseText ? "" : baseText.endsWith("\n\n") ? "" : baseText.endsWith("\n") ? "\n" : "\n\n";
  return baseText + separator + proposal.newCode.trimEnd() + "\n";
}

// applyProposalToText returns the file text after accepting one proposal.
// Append mode never replaces, even when blockName matches an existing
// block (a drafted test's blockName names the block under test).
export function applyProposalToText(baseText: string, proposal: ProposalChange): string {
  if (!isAppendProposal(proposal) && proposal.blockName) {
    const target = parseBlocks(baseText).find((block) => block.name === proposal.blockName);
    if (target) {
      return baseText.slice(0, target.startOffset) + proposal.newCode.trimEnd() + baseText.slice(target.endOffset);
    }
  }
  return appendCode(baseText, proposal);
}
