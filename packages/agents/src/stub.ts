import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentAdapter } from "@churn/contracts";

const script = fileURLToPath(new URL("./stub-agent.ts", import.meta.url));

/** An agent without a model, for tests. */
export const stubAdapter: AgentAdapter = {
  harness: "stub",
  async prepare({ briefPath, runDir, sessionId, churnPath }) {
    // As Claude Code does, a session that has a transcript is resumed, so it goes on in that file.
    const session = join(dirname(dirname(churnPath)), "stub-sessions", sessionId);
    const earlier = existsSync(session) ? readFileSync(session, "utf8") : undefined;
    const transcriptPath = earlier && existsSync(earlier) ? earlier : join(runDir, "transcript.jsonl");
    mkdirSync(dirname(session), { recursive: true });
    writeFileSync(session, transcriptPath);
    return { argv: [process.execPath, script, briefPath, transcriptPath], env: {}, transcriptPath };
  },
  async direction() {
    return undefined;
  },
  async isTrusted() {
    return undefined;
  },
};
