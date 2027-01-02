// One run of the curator: pi with the curator's extension, in the repository (ADR 0032).
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CuratorRules, Role } from "@churn/contracts";
import type { StatePaths } from "@churn/journal";
import { defaultsText } from "./curator-defaults.ts";
import type { CuratorContext, CuratorResult } from "./curator.ts";
import { type DefinitionFacts, KINDS } from "./draft.ts";
import { isolation, type PiAccess, type PiUse, type Spend, spawnPi, withAgentDir } from "./pi.ts";
import { reader } from "./reader.ts";

const LIMIT_MS = 5 * 60_000;
const TOOLS = ["read", "grep", "find", "ls", "propose_order", "propose_feature", "ask_owner", "feedback"];

const extension = fileURLToPath(new URL("./curator.ts", import.meta.url));

const mustAskText = (kinds: CuratorRules["mustAsk"]) => `In this repository the owner decides the following. Do not guess them.

${kinds.map((kind) => `- ${kind}: ${KINDS[kind]}`).join("\n")}

If the work order depends on one of these, call ask_owner about it, with your recommendation as the first option and \`blocks\` set to true. When the owner has answered, write each answer you rely on in \`decided\`, and do not repeat it in \`assumptions\`.`;

const lanesText = (lanes: Record<string, string>) => `This factory has lanes. Each takes one kind of work on its own route.

${Object.entries(lanes).map(([id, goal]) => `- ${id}: ${goal.trim()}`).join("\n")}

A work order or a feature goes through exactly one of them. Propose it in \`lane\`, and say in \`lane_reason\` why the work belongs there. The owner may choose another.`;

const definitionText = (definition: DefinitionFacts) => `The factory declares this now:

${JSON.stringify(definition, null, 2)}

- Use \`lane_definition\` in \`propose_order\` only when the owner asks to add, change or remove a lane, and leave out \`lane\` and \`lane_reason\` then.
- Reuse a suitable role before adding one, and give the whole lane as it will be.
- Ask with \`ask_owner\` about a missing name, goal, route, approval point or breaking choice. Say in a question about a new lane's name that the answer must write the name out: a reply such as "the first one" does not count.
- Churn adds the preview and the affected orders itself.`;

/** Runs the curator once on a request. Returns its checked draft or questions, or throws why there is none. */
export async function runCurator(
  role: Role,
  rules: CuratorRules,
  run: {
    paths: StatePaths;
    id: string;
    repo: string;
    prompt: string;
    answers: string[];
    /** The goal of each declared lane, by id. */
    lanes?: Record<string, string>;
    definition?: DefinitionFacts;
    request?: string;
    /** Only for a request that takes defaults. */
    defaults?: CuratorContext["defaults"];
  } & PiAccess,
  { command, limitMs = LIMIT_MS, spend, record, runId = randomUUID() }: {
    runId?: string;
    command?: string;
    limitMs?: number;
    spend?: Spend;
    record?: (use: PiUse) => void;
  } = {},
): Promise<CuratorResult> {
  if (role.harness.type !== "pi") throw new Error(`the curator's harness must be pi, not ${role.harness.type}`);
  const repo = realpathSync.native(run.repo);
  // A rule that cannot be applied, or a folder without git, fails here and not inside pi.
  reader(repo, role.permissions.deny).files();

  const sessionDir = run.paths.request(run.id);
  const runs = join(sessionDir, "runs");
  const context: CuratorContext = {
    state: run.paths.root,
    project: run.repo,
    requestId: run.id,
    run: runId,
    runPid: process.pid,
    repo,
    result: join(runs, `${randomUUID()}.result.json`),
    deny: role.permissions.deny,
    mustAsk: rules.mustAsk,
    publicNames: rules.publicNames,
    answers: run.answers.join("\n"),
    lanes: run.lanes,
    definition: run.definition,
    request: run.request,
    defaults: run.defaults,
  };
  const appended = [
    ...role.guidance.map(({ path, text }) => `# ${path}\n\n${text}`),
    ...(rules.mustAsk.length ? [mustAskText(rules.mustAsk)] : []),
    ...(run.lanes ? [lanesText(run.lanes)] : []),
    ...(run.definition ? [definitionText(run.definition)] : []),
    ...(run.defaults ? [defaultsText(run.defaults.taken)] : []),
  ];
  const args = (agentDir: string) => [
    ...isolation(extension, TOOLS),
    "--system-prompt", role.instructions,
    // Given even when empty, so that pi does not look for a file to append.
    ...(appended.length ? appended : [""]).flatMap((text) => ["--append-system-prompt", text]),
    "--model", role.harness.model,
    ...(role.harness.effort ? ["--thinking", role.harness.effort] : []),
    "--agent-dir", agentDir,
    "--session-dir", sessionDir,
    "--session-id", run.id,
    run.prompt,
  ];

  const { XDG_CONFIG_HOME } = process.env;
  const last = await withAgentDir(run.paths.top, run, (dir) =>
    spawnPi(args(dir), {
      cwd: repo,
      runs,
      env: {
        CHURN_CURATOR: JSON.stringify(context),
        // git's own ignore file may be under XDG_CONFIG_HOME.
        ...(XDG_CONFIG_HOME && { XDG_CONFIG_HOME }),
        ...(run.gateway && { ANTHROPIC_AUTH_TOKEN: run.gateway.token }),
      },
      limitMs,
      command,
      spend,
      record,
    }),
  );
  if (existsSync(context.result)) return JSON.parse(readFileSync(context.result, "utf8"));
  if (last.stopReason !== "stop") throw new Error(`the model stopped with reason ${last.stopReason}`);
  throw new Error("the curator ended without a draft or a question");
}
