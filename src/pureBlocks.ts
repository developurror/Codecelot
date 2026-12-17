// Client for the agent container's pure TS/Vue block adapter.
// The editor sends one block's file text plus a batch of JSON inputs;
// the sidecar purity-checks, transpiles, and runs them there, so
// contract rules can check TypeScript and Vue functions without
// executing the whole project or its imports. Unavailable (impure
// block, imports, agent container down) comes back as a plain reason
// the rule checker reports as not checked, never as a pass.

import type {
  ProjectFile, PureBlockBatchResult, PureBlockExecutor,
} from "./runner.ts";

export type PureBlockPost = (
  path: string,
  body: unknown,
) => Promise<PureBlockBatchResult>;

const chunkSize = 2000;

// createPureBlockExecutor binds the executor to one project snapshot:
// source text per file, so unsaved editor text is what gets checked.
export function createPureBlockExecutor(options: {
  project: string;
  sourceFiles: ProjectFile[];
  post: PureBlockPost;
}): PureBlockExecutor {
  const textByFile = new Map(options.sourceFiles.map((file) => [file.path, file.text]));
  const unavailableByBlock = new Map<string, string>();
  return async (file, block, inputs) => {
    const key = `${file}::${block.name}`;
    const knownReason = unavailableByBlock.get(key);
    if (knownReason) return { available: false, reason: knownReason, results: [] };
    const text = textByFile.get(file);
    if (text === undefined) {
      const reason = `no source text for ${file} was sent to the pure block adapter`;
      unavailableByBlock.set(key, reason);
      return { available: false, reason, results: [] };
    }
    const results: PureBlockBatchResult["results"] = [];
    for (let start = 0; start < Math.max(1, inputs.length); start += chunkSize) {
      const chunk = inputs.slice(start, start + chunkSize);
      let reply: PureBlockBatchResult;
      try {
        reply = await options.post("/api/agent/pure-blocks", {
          project: options.project,
          block: {
            file,
            text,
            blockName: block.name,
            inputs: block.inputs,
            kind: block.kind,
            code: block.code,
          },
          inputs: chunk,
        });
      } catch (error) {
        const reason = error instanceof Error
          ? error.message
          : "pure block adapter unreachable";
        unavailableByBlock.set(key, reason);
        return { available: false, reason, results: [] };
      }
      if (!reply?.available) {
        const reason = reply?.reason || "pure block adapter is unavailable";
        unavailableByBlock.set(key, reason);
        return { available: false, reason, results: [] };
      }
      if (!Array.isArray(reply.results) || reply.results.length !== chunk.length) {
        const reason = "pure block adapter returned the wrong number of results";
        unavailableByBlock.set(key, reason);
        return { available: false, reason, results: [] };
      }
      results.push(...reply.results);
      if (inputs.length === 0) break;
    }
    return { available: true, results };
  };
}

// pureBlockFile reports whether a file goes through the pure adapter
// instead of the editor's JavaScript registry.
export function pureBlockFile(file: string): boolean {
  return /\.(?:vue|tsx?|jsx?|mts|cts)$/i.test(file);
}

