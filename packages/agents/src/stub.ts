import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentAdapter } from "@sf/contracts";

const script = fileURLToPath(new URL("./stub-agent.ts", import.meta.url));

/** An agent without a model, for tests. */
export const stubAdapter: AgentAdapter = {
  harness: "stub",
  async prepare({ briefPath, sfPath, runDir }) {
    const transcriptPath = join(runDir, "transcript.jsonl");
    return { argv: [process.execPath, script, briefPath, sfPath, transcriptPath], env: {}, transcriptPath };
  },
  async direction() {
    return undefined;
  },
  async isTrusted() {
    return undefined;
  },
};
