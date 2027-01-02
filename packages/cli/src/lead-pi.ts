// One run of the lead: pi with the lead's extension, on a digest of the queue (ADR 0037).
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Role } from "@churn/contracts";
import type { StatePaths } from "@churn/journal";
import { queueDigest, type Db } from "./db.ts";
import type { leadSpend } from "./delegated-spend.ts";
import type { LeadContext, LeadWait } from "./lead.ts";
import { isolation, type PiAccess, spawnPi, withAgentDir } from "./pi.ts";

const LIMIT_MS = 3 * 60_000;
const NEED_CHARS = 300;

const extension = fileURLToPath(new URL("./lead.ts", import.meta.url));

/** Whether the queue has something for the lead to order. */
export function hasWork(digest: ReturnType<typeof queueDigest>): boolean {
  // Blocked orders count toward the two, else an order held for a blocked one would never be looked at again.
  return digest.length >= 2 && digest.some(({ state, started, released }) => state === "open" && !started && !released);
}

/** Runs the lead once on a repository's queue. Returns the waits it set, or undefined when it called no model. */
export async function runLead(
  db: Db,
  role: Role,
  run: { paths: StatePaths; repo: string } & PiAccess,
  { command, limitMs = LIMIT_MS, delegated }:
    { command?: string; limitMs?: number; delegated?: ReturnType<typeof leadSpend> } = {},
): Promise<LeadWait[] | undefined> {
  if (role.harness.type !== "pi") throw new Error(`the lead's harness must be pi, not ${role.harness.type}`);
  let digest = queueDigest(db, run.repo);
  if (!hasWork(digest)) return;
  const unstarted = () => digest.filter(({ started, released }) => !started && !released);
  // A blocked order is not worked for, so nothing is charged for it.
  const open = () => unstarted().filter(({ state }) => state === "open").map(({ id }) => id);
  if (await delegated?.screen(open())) {
    digest = queueDigest(db, run.repo);
    if (!hasWork(digest)) return;
  }
  const orders = unstarted().map(({ id }) => id);

  // Plain words first: pi reads a leading @ or - as a file or a flag.
  const prompt = [
    "Order the work of this repository.",
    "The unfinished work orders follow, oldest first, one JSON object per line. " +
      "A wait whose reason is null is between slices and stays.",
    ...digest.map((order) =>
      JSON.stringify(
        order.need.length > NEED_CHARS ? { ...order, need: `${order.need.slice(0, NEED_CHARS)}…` } : order,
      ),
    ),
    `Answer for these orders: ${orders.join(", ")}`,
  ].join("\n");

  const runs = join(run.paths.root, "lead", "runs");
  const context: LeadContext = {
    state: run.paths.root,
    repo: run.repo,
    runPid: process.pid,
    run: randomUUID(),
    orders,
    result: join(runs, `${randomUUID()}.result.json`),
  };
  const appended = role.guidance.map(({ path, text }) => `# ${path}\n\n${text}`);
  const args = (agentDir: string) => [
    ...isolation(extension, ["set_waits", "feedback"]),
    "--system-prompt", role.instructions,
    // Given even when empty, so that pi does not look for a file to append.
    ...(appended.length ? appended : [""]).flatMap((text) => ["--append-system-prompt", text]),
    "--model", role.harness.model,
    ...(role.harness.effort ? ["--thinking", role.harness.effort] : []),
    "--agent-dir", agentDir,
    "--no-session",
    prompt,
  ];

  const last = await withAgentDir(run.paths.top, run, (dir) =>
    spawnPi(args(dir), {
      // Empty, and never the repository.
      cwd: join(run.paths.top, "pi-cwd"),
      runs,
      env: { CHURN_LEAD: JSON.stringify(context), ...(run.gateway && { ANTHROPIC_AUTH_TOKEN: run.gateway.token }) },
      limitMs,
      command,
      spend: delegated?.spend(open()),
    }),
  );
  const set = existsSync(context.result);
  // toolUse is the normal end after the tool ends the run.
  if (last.stopReason !== "stop" && !(last.stopReason === "toolUse" && set)) {
    throw new Error(`the model stopped with reason ${last.stopReason}`);
  }
  if (!set) throw new Error("the lead ended without setting the waits");
  return JSON.parse(readFileSync(context.result, "utf8"));
}
