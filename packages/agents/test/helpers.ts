import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LaunchRequest, Role } from "@churn/contracts";
import { createClaudeCodeAdapter } from "../src/index.ts";

export const sessionId = "11111111-2222-4333-8444-555555555555";

/** A home, state directory, worktree, and brief of its own for one test. */
export function sandbox(role: Role) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-agents-")));
  const worktree = join(root, "wt.feat");
  const runDir = join(root, "state/items/churn-1/runs/implement-1");
  const briefPath = join(runDir, "brief.md");
  mkdirSync(worktree);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(briefPath, "# Run churn-1/implement/1\n");
  const env = {
    HOME: join(root, "home"),
    CHURN_STATE_DIR: join(root, "state"),
    CHURN_CONFIG_DIR: join(root, "home/.config/churn"),
    HC_SESSION: "churn-test",
  };
  const request: LaunchRequest = {
    runId: "churn-1/implement/1",
    role,
    worktree,
    repo: join(root, "repo"),
    runDir,
    briefPath,
    sessionId,
    message: "start",
    churnPath: join(root, "state/bin/churn"),
    account: { env: {}, secretEnv: {} },
  };
  return { root, env, request, adapter: createClaudeCodeAdapter(env) };
}
