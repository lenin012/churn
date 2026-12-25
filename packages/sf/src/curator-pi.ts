// One run of the curator: pi with the curator's extension, in the repository (ADR 0032).
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CuratorRules, Role } from "@sf/contracts";
import { statePaths } from "@sf/journal";
import type { CuratorContext, CuratorResult } from "./curator.ts";
import { KINDS } from "./draft.ts";
import { agentDir, isolation, spawnPi } from "./pi.ts";
import { reader } from "./reader.ts";

const LIMIT_MS = 5 * 60_000;
const TOOLS = ["read", "grep", "find", "ls", "propose_order", "propose_feature", "ask_owner"];

const extension = fileURLToPath(new URL("./curator.ts", import.meta.url));

const mustAskText = (kinds: CuratorRules["mustAsk"]) => `In this repository the owner decides the following. Do not guess them.

${kinds.map((kind) => `- ${kind}: ${KINDS[kind]}`).join("\n")}

If the work order depends on one of these, call ask_owner about it, with your recommendation as the first option and \`blocks\` set to true. When the owner has answered, write each answer you rely on in \`decided\`, and do not repeat it in \`assumptions\`.`;

/** Runs the curator once on a request. Returns its checked draft or questions, or throws why there is none. */
export async function runCurator(
  role: Role,
  rules: CuratorRules,
  run: { state: string; id: string; repo: string; request: string; answers: string[] },
  { command, limitMs = LIMIT_MS }: { command?: string; limitMs?: number } = {},
): Promise<CuratorResult> {
  if (role.harness.type !== "pi") throw new Error(`the curator's harness must be pi, not ${role.harness.type}`);
  const repo = realpathSync.native(run.repo);
  // A rule that cannot be applied, or a folder without git, fails here and not inside pi.
  reader(repo, role.permissions.deny).files();

  const sessionDir = statePaths({ SF_STATE_DIR: run.state }).request(run.id);
  const runs = join(sessionDir, "runs");
  const context: CuratorContext = {
    repo,
    result: join(runs, `${randomUUID()}.result.json`),
    deny: role.permissions.deny,
    mustAsk: rules.mustAsk,
    publicNames: rules.publicNames,
    answers: run.answers.join("\n"),
  };
  const appended = [
    ...role.guidance.map(({ path, text }) => `# ${path}\n\n${text}`),
    ...(rules.mustAsk.length ? [mustAskText(rules.mustAsk)] : []),
  ];
  const answer = run.answers.at(-1);
  const args = [
    ...isolation(extension, TOOLS),
    "--system-prompt", role.instructions,
    // Given even when empty, so that pi does not look for a file to append.
    ...(appended.length ? appended : [""]).flatMap((text) => ["--append-system-prompt", text]),
    "--model", role.harness.model,
    ...(role.harness.effort ? ["--thinking", role.harness.effort] : []),
    "--agent-dir", agentDir(run.state),
    "--session-dir", sessionDir,
    "--session-id", run.id,
    // The prefix keeps pi from reading a leading @ or - as a file or a flag.
    answer === undefined ? `Request from the owner:\n\n${run.request}` : `The owner answered:\n\n${answer}`,
  ];

  const { XDG_CONFIG_HOME } = process.env;
  const last = await spawnPi(args, {
    cwd: repo,
    runs,
    // git's own ignore file may be under XDG_CONFIG_HOME.
    env: { SF_CURATOR: JSON.stringify(context), ...(XDG_CONFIG_HOME && { XDG_CONFIG_HOME }) },
    limitMs,
    command,
  });
  if (existsSync(context.result)) return JSON.parse(readFileSync(context.result, "utf8"));
  if (last.stopReason !== "stop") throw new Error(`the model stopped with reason ${last.stopReason}`);
  throw new Error("the curator ended without a draft or a question");
}
