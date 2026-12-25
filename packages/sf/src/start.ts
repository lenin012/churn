import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeCodeAdapter, stubAdapter } from "@sf/agents";
import type { Limits } from "@sf/contracts";
import { checkAccount, directorySource, loadDefinition, loadUserConfig } from "@sf/definition";
import { createHcDriver } from "@sf/hc";
import { statePaths, writeBrief, writeFileAtomic } from "@sf/journal";
import { wtDriver } from "@sf/wt";

/** `attempt.json`: what `sf attempt` needs to run the agent and judge it. */
export interface AttemptRecord {
  id: string;
  role: string;
  repo: string;
  worktree: string;
  branch: string;
  base: string;
  definition: string;
  limits: Limits;
  account: string;
  secrets: string[];
  argv: string[];
  env: Record<string, string>;
  transcriptPath?: string;
  startedAt: string;
}

export interface StartOptions {
  role: string;
  brief: string;
  order: string;
  repo?: string;
}

/** git lists the main checkout first, from anywhere in the repository. */
const mainCheckout = (dir: string) =>
  execFileSync("git", ["-C", dir, "worktree", "list", "--porcelain"], { encoding: "utf8" }).split("\n")[0]!.slice("worktree ".length);

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** `<state>/bin/sf`: finds these directories whatever environment it is called with (ADR 0022). */
function writeShim(path: string) {
  const script = [
    "#!/bin/sh",
    ...["SF_STATE_DIR", "SF_CONFIG_DIR"].map((name) => `export ${name}=${quoted(process.env[name]!)}`),
    `exec ${quoted(process.execPath)} ${quoted(fileURLToPath(new URL("./main.ts", import.meta.url)))} "$@"`,
    "",
  ].join("\n");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Made executable before it takes its place, because a worker may be about to run it.
  writeFileSync(`${path}.new`, script);
  chmodSync(`${path}.new`, 0o700);
  renameSync(`${path}.new`, path);
}

function nextAttempt(attempts: string, role: string): number {
  const taken = readdirSync(attempts).flatMap((name) =>
    name.slice(0, name.lastIndexOf("-")) === role ? [Number(name.slice(role.length + 1))] : [],
  );
  return Math.max(0, ...taken) + 1;
}

/** hc takes at most 32 characters. The slug gives way, so that the roles of one order keep different names. */
export function terminalName(order: string, role: string): string {
  const safe = (text: string) => text.toLowerCase().replace(/[^a-z0-9_-]/g, "_");
  const kept = safe(role);
  const slug = safe(order).slice(0, Math.max(0, 31 - kept.length)).replace(/-+$/, "");
  // A role too long to leave room for any slug stands alone.
  return (slug ? `${slug}-${kept}` : kept).slice(0, 32);
}

export async function start(options: StartOptions): Promise<void> {
  const { order } = options;
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(order)) throw new Error("--order must be a slug: a-z, 0-9, - and _");
  const repo = mainCheckout(options.repo ?? process.cwd());

  const loaded = await loadDefinition(directorySource(repo));
  if (!loaded.ok) {
    throw new Error(loaded.problems.map((p) => `.factory/${p.file}${p.path}: ${p.message}`).join("\n"));
  }
  const { definition, hash } = loaded;
  const role = Object.hasOwn(definition.roles, options.role) ? definition.roles[options.role]! : undefined;
  if (!role) throw new Error(`unknown role "${options.role}"; the roles are: ${Object.keys(definition.roles).join(", ")}`);

  const config = await loadUserConfig(process.env.SF_CONFIG_DIR!);
  const assertAccount = (dir: string) => {
    const problem = checkAccount(config, definition.account, dir);
    if (problem) throw new Error(problem.message);
  };
  assertAccount(repo);
  const account = config.accounts[definition.account]!;
  const adapter = [createClaudeCodeAdapter(), stubAdapter].find((a) => a.harness === role.harness.type)!;
  if ((await adapter.isTrusted(repo, account)) === false) {
    const env = Object.entries(account.env).map(([name, value]) => `${name}=${quoted(value)} `).join("");
    throw new Error(`${repo} is not trusted. Run \`cd ${quoted(repo)} && ${env}claude\`, accept the trust dialog, and start again.`);
  }
  const brief = readFileSync(options.brief, "utf8");

  const paths = statePaths(process.env);
  const hc = createHcDriver();
  try {
    const [running] = await hc.list({ "sf.state": paths.root, "sf.repo": repo, "sf.order": order, "sf.role": role.name });
    if (running) {
      console.log(JSON.stringify({ terminal: running.address, runDir: paths.attempt(running.labels["sf.attempt"]!) }));
      return;
    }

    const branch = `sf/${order}`;
    const worktree = await wtDriver.ensure(repo, branch, definition.merge.target);
    assertAccount(worktree.path);

    mkdirSync(paths.attempts(order), { recursive: true, mode: 0o700 });
    const id = `${order}/${role.name}/${nextAttempt(paths.attempts(order), role.name)}`;
    const runDir = paths.attempt(id);
    mkdirSync(runDir, { mode: 0o700 });
    const briefPath = await writeBrief(runDir, { attemptId: id, brief });

    const launch = await adapter.prepare({
      runId: id,
      role,
      worktree: worktree.path,
      runDir,
      briefPath,
      sessionId: randomUUID(),
      message: "start",
      sfPath: paths.sf,
      account,
    });
    const startedAt = new Date().toISOString();
    const record: AttemptRecord = {
      id,
      role: role.name,
      repo,
      worktree: worktree.path,
      branch,
      base: worktree.head,
      definition: hash,
      limits: role.limits,
      account: definition.account,
      secrets: role.secrets,
      argv: launch.argv,
      env: launch.env,
      transcriptPath: launch.transcriptPath,
      startedAt,
    };
    await writeFileAtomic(join(runDir, "attempt.json"), `${JSON.stringify(record, null, 2)}\n`);
    writeShim(paths.sf);

    const title = brief.split("\n").find((line) => line.trim())?.replace(/^\s*#*/, "").trim() ?? "";
    const terminal = await hc.run({
      // hc refuses a second live terminal of this name, which also stops two starts at once.
      name: terminalName(order, role.name),
      cwd: worktree.path,
      command: { argv: [paths.sf, "attempt", runDir] },
      env: {},
      labels: {
        "sf.state": paths.root,
        "sf.factory": definition.id,
        "sf.repo": repo,
        "sf.order": order,
        "sf.role": role.name,
        "sf.attempt": id,
        "sf.branch": branch,
        "sf.title": title.slice(0, 80),
        "sf.started": startedAt,
        "sf.minutes": String(role.limits.minutes),
        "sf.result": "running",
      },
    });
    console.log(JSON.stringify({ terminal: terminal.address, runDir }));
  } finally {
    await hc.close();
  }
}
