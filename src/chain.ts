// Pure chain-selection and value-mapping logic for Debugger graph chain runs.
// A wire points from the block that produces a value to the block that
// calls it, so chain candidates are the outgoing wires of the last block.

export interface ChainWire {
  fromId: string;
  toId: string;
}

export type ChainClickAction = "start" | "append" | "truncate" | "rejected";

export interface ChainClickResult {
  chain: string[];
  action: ChainClickAction;
}

// chainCandidates lists blocks connected after the last chain block.
// Blocks already in the chain are excluded, so a chain cannot loop.
export function chainCandidates(chain: string[], wires: ChainWire[]): string[] {
  const last = chain[chain.length - 1];
  if (!last) return [];
  const inChain = new Set(chain);
  return [...new Set(
    wires
      .filter((wire) => wire.fromId === last && !inChain.has(wire.toId))
      .map((wire) => wire.toId),
  )];
}

// applyChainClick applies one graph click to the ordered chain.
// Plain click starts a new chain. Shift-click appends a connected
// candidate, removes the tail from an already chained block, and
// leaves the chain unchanged for a block that is not connected next.
export function applyChainClick(
  chain: string[],
  clickedId: string,
  wires: ChainWire[],
  shiftKey: boolean,
): ChainClickResult {
  if (!shiftKey || chain.length === 0) return { chain: [clickedId], action: "start" };
  const existingIndex = chain.indexOf(clickedId);
  if (existingIndex >= 0) {
    return { chain: chain.slice(0, existingIndex), action: "truncate" };
  }
  if (chainCandidates(chain, wires).includes(clickedId)) {
    return { chain: [...chain, clickedId], action: "append" };
  }
  return { chain, action: "rejected" };
}

const genericParameters = ["input", "data", "options", "props"];

function plainFields(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

// chainInputValues maps the previous block's output onto the next
// block's parameters. Matching object fields win by name; a single
// value goes to the first parameter. Sample input fills parameters
// the previous output does not cover.
export function chainInputValues(
  parameters: string[],
  previousOutput: unknown,
  sampleInput?: unknown,
): Record<string, unknown> {
  const sample = plainFields(sampleInput);
  const values: Record<string, unknown> = {};
  for (const name of parameters) values[name] = sample?.[name];
  if (parameters.length === 0) return values;

  if (parameters.length === 1 && genericParameters.includes(parameters[0])) {
    values[parameters[0]] = previousOutput;
    return values;
  }

  const outputFields = plainFields(previousOutput);
  if (outputFields) {
    const matching = parameters.filter((name) => name in outputFields);
    if (matching.length > 0) {
      for (const name of matching) values[name] = outputFields[name];
      return values;
    }
  }

  if (Array.isArray(previousOutput) && parameters.length > 1) {
    parameters.forEach((name, index) => {
      if (index < previousOutput.length) values[name] = previousOutput[index];
    });
    return values;
  }

  values[parameters[0]] = previousOutput;
  return values;
}
