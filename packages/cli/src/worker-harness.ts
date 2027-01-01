// `churn worker-harness`: the owner switches a project's future worker starts between harnesses (ADR 0122).
import { existsSync } from "node:fs";
import { codexProblem, unknownRules } from "@churn/agents";
import type { Role } from "@churn/contracts";
import { isSwitchable, loadUserConfig } from "@churn/definition";
import { openDb, setWorkerHarness, type WorkerHarness, workerHarness } from "./db.ts";
import { wakeQueued } from "./detach.ts";
import { type Factory, loadFactory, mainCheckout } from "./start.ts";
import { pathsForNew } from "./state.ts";

/** Set for what a worker, a check, a session or a run that the factory started runs. */
const MARKS = [
  "CHURN_WORKER", "CHURN_CHECK", "CHURN_DRIVER", "CHURN_CONSOLE", "CHURN_FOREMAN", "CHURN_CURATOR", "CHURN_LEAD",
  "CHURN_AUTO_WAKE", "CHURN_ATTEMPT",
];

export function assertOwnerSwitches(command = "churn worker-harness"): void {
  const mark = MARKS.find((name) => process.env[name] !== undefined);
  if (mark) {
    throw new Error(`\`${command}\` is the owner's: run it in a terminal of your own (${mark} is set)`);
  }
}

/** Why a switchable role cannot run on Codex, or nothing. */
export function switchProblem({ harness, alternateHarness, permissions }: Role): string | undefined {
  if (harness.type === "codex") return undefined;
  if (!alternateHarness) return "it declares no alternateHarness";
  const unknown = unknownRules(permissions.allow, permissions.deny);
  return unknown.length ? `Codex cannot enforce its rules ${unknown.join(", ")}` : undefined;
}

/** The factory as a new start sees it under the owner's choice. */
export function onChosenHarness(factory: Factory, choice: WorkerHarness | undefined): Factory {
  if (choice !== "codex" || factory.config.side === "work") return factory;
  const roles = { ...factory.definition.roles };
  const unswitched: Record<string, string> = {};
  for (const role of Object.values(roles).filter(isSwitchable)) {
    const problem = switchProblem(role);
    if (problem) unswitched[role.name] = problem;
    else if (role.harness.type === "claude-code") roles[role.name] = { ...role, harness: role.alternateHarness! };
  }
  return { ...factory, definition: { ...factory.definition, roles }, unswitched };
}

function assertCanRunCodex({ definition, config }: Factory): void {
  const switchable = Object.values(definition.roles).filter(isSwitchable);
  if (!switchable.length) throw new Error("this factory has no role that can be switched to Codex");
  const problems = switchable.flatMap((role) => {
    const problem = switchProblem(role);
    return problem ? [`  ${role.name}: ${problem}`] : [];
  });
  if (problems.length) throw new Error(`these roles cannot run on Codex:\n${problems.join("\n")}`);
  const problem = codexProblem(config.side, { HOME: process.env.HOME, ...config.accounts[definition.account]!.env });
  if (problem) throw new Error(problem);
}

/** Without `chosen`, only prints the status, and creates no database. */
export async function chooseWorkerHarness(chosen?: WorkerHarness): Promise<void> {
  // Before the factory, which a work installation may refuse for a reason that hides this one.
  if (chosen && (await loadUserConfig(process.env.CHURN_CONFIG_DIR!)).side === "work") {
    throw new Error("a work installation does not switch the harness of its workers");
  }
  const repo = mainCheckout(process.cwd());
  const factory = await loadFactory(repo, undefined, { wt: false });
  if (chosen === "codex") assertCanRunCodex(factory);
  const paths = pathsForNew(repo, factory.definition.id);
  const db = chosen || existsSync(paths.db) ? openDb(paths.db) : undefined;
  try {
    if (chosen && setWorkerHarness(db!, repo, chosen)) await wakeQueued(db!, paths);
    const stored = db && workerHarness(db, repo);
    const { roles } = onChosenHarness(factory, stored?.harness).definition;
    console.log(JSON.stringify({
      repo,
      harness: stored?.harness ?? null,
      changedAt: stored?.changedAt ?? null,
      roles: Object.fromEntries(Object.values(roles).filter(isSwitchable).map((role) => [role.name, role.harness])),
    }));
  } finally {
    db?.close();
  }
}
