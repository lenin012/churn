// For the rules retries-13 to retries-23: the station of `retries-01-12-fixtures.ts`, whose worktree may also be dirty,
// in conflict or behind, and a shell of a check whose process group a test controls.
import { newPid, printed } from "./project.ts";
import { fixer, reviewer, station as stationOf, worktree } from "./retries-01-12-fixtures.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import type { TestContext } from "node:test";
import type { RebaseResult, Unresolved } from "@churn/contracts";
import { createHcStandIn } from "@churn/hc/test-support";
import { wtDriver } from "@churn/wt";
import { createRequest, finishAttempt, recordResult } from "../../src/db.ts";
import { chooseSession } from "../../src/session.ts";
import { type AttemptRecord, launchAttempt, loadFactory } from "../../src/start.ts";

/** What the stand-ins say of the worktree, and what was asked of them. `station` starts it anew. */
export const world = {
  dirty: false,
  unresolved: undefined as Unresolved | undefined,
  /** The files on which a rebase stops. */
  conflicts: [] as string[],
  /** The commits that are no longer in the repository. */
  gone: [] as string[],
  /** What Git prints for the diff of two commits. */
  fixDiff: "",
  /** Each rebase and conflict that was left, with its target. */
  moves: [] as string[],
  /** The two commits of each such diff. */
  compared: [] as string[][],
  /** The directory of each worker that hc was asked to run. */
  launched: [] as string[],
};

/** What the next check's shell does once it has started. */
export const shell: { starts: (child: ReturnType<typeof shellChild>) => void } = {
  starts: () => assert.fail("a rules test would have run a check"),
};

function shellChild() {
  const [stdout, stderr] = [new PassThrough(), new PassThrough()];
  const child = Object.assign(new EventEmitter(), {
    pid: newPid(), exitCode: null as number | null, signalCode: null as string | null, stdout, stderr, stdio: [null, stdout, stderr],
  });
  return Object.assign(child, {
    /** The shell itself ends. Its pipes stay open while its group runs. */
    exits(code: number | null, signal: string | null = null) {
      Object.assign(child, { exitCode: code, signalCode: signal });
      child.emit("exit", code, signal);
    },
    closes: () => void child.emit("close", child.exitCode, child.signalCode),
  });
}

// Over the stand-ins of `retries-01-12-fixtures.ts`, which refuse or answer everything else.
const others = { ...childProcess } as Record<"spawn" | "execFileSync", (...args: any[]) => unknown>;
Object.assign(childProcess, {
  spawn(file: string, args: string[], options: { detached?: boolean }) {
    if (file !== "sh") return others.spawn(file, args, options);
    assert.equal(options.detached, true, "a check has a process group of its own");
    const child = shellChild();
    setImmediate(() => shell.starts(child));
    return child;
  },
  execFileSync(file: string, args: string[], options?: object) {
    const [command, ...rest] = args.slice(args.indexOf("-C") + 2);
    // The changed files of a brief are no fix diff.
    const listed = rest.includes("--numstat") || rest.includes("--name-status");
    if (file !== "git" || command !== "diff" || listed || rest.some((arg) => arg.includes("..."))) {
      return others.execFileSync(file, args, options);
    }
    world.compared.push(rest.slice(-3, -1));
    return Buffer.from(world.fixDiff);
  },
});
syncBuiltinESMExports();

Object.assign(wtDriver, {
  ensure: async (_, branch) => ({ branch, path: worktree.path, head: worktree.head, dirty: world.dirty }),
  unresolved: async () => world.unresolved,
  isAncestor: async () => true,
  resolve: async (_, ref) => (ref === "HEAD" ? worktree.head : world.gone.includes(ref) ? undefined : ref),
  rebase: async (_, target): Promise<RebaseResult> => {
    world.moves.push(`rebase onto ${target}`);
    if (world.conflicts.length) return { status: "conflict", files: world.conflicts };
    return { status: "unchanged", head: worktree.head };
  },
  leaveConflict: async (_, target) => {
    world.moves.push(`leave the conflict with ${target}`);
    return (world.unresolved = { files: world.conflicts, notes: ["CONFLICT (content): both"], subjects: ["feat: mine"] });
  },
} satisfies Partial<typeof wtDriver>);

type Kind = "standalone" | "slice" | "whole" | "landing";
const provers = ["implementer", fixer];

/** The work order `t/a`, whose workers are really launched, up to the call of hc. */
export async function station(t: TestContext, kind: Kind = "standalone", harness: "stub" | "claude-code" = "stub") {
  const made = stationOf(t, kind === "slice" ? "standalone" : kind);
  const terminalFixture = createHcStandIn({ firstAddress: "t1" });
  const hc = terminalFixture.driver;
  const terminals = new Map<string, string>();
  let lastTerminal = "";
  const run = hc.run.bind(hc);
  hc.run = async (request) => { world.launched.push(request.cwd); const terminal = await run(request); lastTerminal = terminal.address; return terminal; };
  const { db, dir, repo, paths, orderId, direct, all } = made;
  Object.assign(world, {
    dirty: false, unresolved: undefined, conflicts: [], gone: [], fixDiff: "", moves: [], compared: [], launched: [],
  });
  const brief = JSON.stringify({ need: "n", settled: [], decisions: [], assumptions: [], slices: [] });
  if (kind === "landing") db.prepare("UPDATE features SET brief = ?").run(brief);
  if (kind === "slice") {
    const requestId = createRequest(db, { repo, text: "A feature." });
    db.prepare("INSERT INTO features (request_id, repo, title, target, brief, created_at) VALUES (?, ?, 'F', 'feature/f', ?, 'now')")
      .run(requestId, repo, brief);
    db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, 's1')").run(orderId, requestId);
  }
  if (harness === "claude-code") {
    const file = join(repo, ".factory/factory.yaml");
    writeFileSync(file, readFileSync(file, "utf8")
      .replace('"type":"stub","model":"none"', '"type":"claude-code","model":"sonnet"'));
  }
  const factory = await loadFactory(repo);

  /** Launches the role in its waiting task or a new one. */
  const launch = async (role: string, checks = provers.includes(role) ? ["typecheck"] : []) => {
    const id = direct("a", role);
    const runDir = join(dir, id);
    await launchAttempt({ db, hc, paths, factory }, {
      id, order: "a", role, repo, title: "a", brief: "b", checks, runDir, startedAt: new Date().toISOString(),
    });
    terminals.set(id, lastTerminal);
    const record = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8")) as AttemptRecord;
    return { id, runDir, record, brief: readFileSync(join(runDir, "brief.md"), "utf8") };
  };
  const end = (id: string, { outcome = "done", passed = true, summary = "", change }:
    { outcome?: string; passed?: boolean; summary?: string; change?: string } = {}) => {
    recordResult(db, id, { result: "reported", outcome, summary, changedLines: 1, endedAt: new Date().toISOString() });
    finishAttempt(db, id, passed, undefined, change);
    const address = terminals.get(id); if (address) terminalFixture.finish(address);
  };
  return {
    ...made, launch, end,
    /** Launches a role that succeeds, and whose session then holds this many tokens. */
    async step(role: string, usage: object = { input_tokens: 1000, output_tokens: 1 }, model = "claude-haiku-stub",
      earlier?: object) {
      const launched = await launch(role);
      const line = (id: string, used: object) => `${JSON.stringify({
        type: "assistant", message: { id, model, usage: used, content: [{ type: "text", text: "Done." }] },
      })}\n`;
      mkdirSync(dirname(launched.record.transcriptPath!), { recursive: true });
      appendFileSync(launched.record.transcriptPath!,
        (earlier ? line(`${launched.id}-earlier`, earlier) : "") + line(launched.id, usage));
      end(launched.id, role === reviewer ? { outcome: "approve", change: "c" } : {});
      return launched;
    },
    /** Launches a review, which completes with this report. */
    async reviewed(outcome: string, summary = "f") {
      const launched = await launch(reviewer);
      end(launched.id, { outcome, summary, change: "c" });
      return launched;
    },
    /** The session that a new attempt of the role would get. */
    choose(role: string) {
      const id = direct("a", role);
      const { definition, hash } = factory;
      return chooseSession(db, { id, orderId, role: definition.roles[role]!, definition, hash, worktree: worktree.path });
    },
    sessionOf: (id: string) => all("SELECT session_id FROM attempts WHERE attempt_id = ?", id)[0]!.session_id,
    /** The launch of the role is refused for this reason, and hc is asked for nothing. */
    async refuses(role: string, why: RegExp) {
      const before = world.launched.length;
      await assert.rejects(launch(role), why, printed.join("\n"));
      assert.equal(world.launched.length, before);
      assert.equal(all("SELECT result FROM attempts ORDER BY rowid DESC LIMIT 1")[0]!.result, "not_started");
    },
  };
}
