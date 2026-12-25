import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { HcError, type Effects, type Engine, type HcTerminal, type WorkItem } from "@sf/contracts";
import { checkAccount } from "@sf/definition";
import { readDefinition, readResult, writeBrief, writeFileAtomic } from "@sf/journal";
import { adapterFor, changeId, commitsSince, promptOf, SCREEN_LINES, startTerminal, terminalName, type Context } from "./context.ts";

const LOG_LINES = 10_000;
const KEYS_POLL_MS = 50;
/** Refusals of `sendWhileWorking` that mean nothing was typed. */
const NOT_TYPED = ["status_mismatch", "blocked", "finished", "not_found"];

export async function saveCheckLog(context: Context, terminal: HcTerminal): Promise<void> {
  const path = context.paths.checkLog(terminal.labels["sf.check"]!);
  await writeFileAtomic(path, await context.hc.read(terminal.address, LOG_LINES));
}

/** gitignore-style, without negation and character classes. */
export function pathPattern(pattern: string): RegExp {
  const directory = pattern.endsWith("/");
  const body = pattern.replace(/\/$/, "");
  const anchored = body.includes("/");
  const source = body
    .replace(/^\//, "")
    .split(/(\*\*\/|\/\*\*|\*\*|\*|\?)/)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "/**") return "/.*";
      if (part === "**") return ".*";
      if (part === "*") return "[^/]*";
      if (part === "?") return "[^/]";
      return part.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${anchored ? "" : "(?:.*/)?"}${source}${directory ? "/" : "(?:/|$)"}`);
}

export function createEffects(context: Context, engine: () => Engine): Effects {
  const { paths, hc, wt, lock } = context;
  const definitionOf = (item: WorkItem) => readDefinition(paths, item.definition);

  async function worktreeOf(item: WorkItem) {
    const repo = await context.repo(item.factory);
    const worktree = await wt.find(repo, item.branch);
    if (!worktree) throw new Error(`the worktree of ${item.branch} is gone`);
    return { repo, worktree };
  }

  const liveTerminals = (item: WorkItem, kind: "worker" | "check") => hc.list({ "sf.item": item.id, "sf.kind": kind });

  /** The terminal of the run's latest launch, live or finished. */
  async function latestLaunch(runId: string): Promise<HcTerminal | undefined> {
    const terminals = await hc.list({ "sf.run": runId }, { all: true });
    return terminals.sort((a, b) => Number(b.labels["sf.launch"]) - Number(a.labels["sf.launch"]))[0];
  }

  const effects: Effects = {
    loadDefinition: (hash) => readDefinition(paths, hash),

    async targetHead(factory) {
      const hash = (await engine().factories()).find((found) => found.id === factory)?.applied;
      if (!hash) throw new Error(`factory ${factory} has no applied definition`);
      const { target } = (await readDefinition(paths, hash)).merge;
      const head = await wt.resolve(await context.repo(factory), `refs/heads/${target}`);
      if (!head) throw new Error(`the target branch ${target} does not exist`);
      return head;
    },

    async ensureWorktree(item) {
      const repo = await context.repo(item.factory);
      const { branchKept } = await wt.remove(repo, item.branch);
      if (branchKept) throw new Error(`branch ${item.branch} has commits from an earlier try and was kept`);
      return wt.ensure(repo, item.branch, item.base);
    },

    ensureRun: ({ item, runId, stage, launch, message, sessionId, feedback }) =>
      lock(`${runId}#${launch}`, async () => {
        const labels = { "sf.run": runId, "sf.launch": String(launch) };
        const recordFile = join(paths.run(runId), `launch-${launch}.json`);
        const [existing] = await hc.list(labels, { all: true });
        if (existing) {
          const { transcriptPath } = JSON.parse(await readFile(recordFile, "utf8"));
          return {
            terminal: { name: existing.name!, address: existing.address },
            ...(transcriptPath ? { transcriptPath } : {}),
          };
        }

        const definition = await definitionOf(item);
        const stageSpec = definition.stages[stage]!;
        const role = definition.roles[stageSpec.role]!;
        const user = await context.config();
        const problem = checkAccount(user, definition.account, item.worktree!);
        if (problem) throw new Error(problem.message);

        const briefPath = await writeBrief(paths, { item, runId, stage: stageSpec, ...(feedback ? { feedback } : {}) });
        const prepared = await adapterFor(context, definition, stageSpec.role).prepare({
          runId,
          role,
          worktree: item.worktree!,
          runDir: paths.run(runId),
          briefPath,
          sessionId,
          message,
          sfPath: paths.sf,
          account: user.accounts[definition.account]!,
        });
        const secrets = role.secrets.flatMap((name) => ["--secret", name]);
        // Written first, so that a terminal that exists always has its record.
        await writeFileAtomic(recordFile, JSON.stringify({ transcriptPath: prepared.transcriptPath }));
        const run = item.runs.findIndex((record) => record.id === runId) + 1;
        const terminal = await startTerminal(
          hc,
          labels,
          {
            name: terminalName(item.id, `r${run}`, `l${launch}`, stage),
            cwd: item.worktree!,
            command: {
              argv: [paths.sf, "launch", "--account", definition.account, ...secrets, "--", ...prepared.argv],
            },
            env: {
              ...prepared.env,
              ...(context.env.SF_CONFIG_DIR ? { SF_CONFIG_DIR: context.env.SF_CONFIG_DIR } : {}),
            },
          },
          { "sf.factory": item.factory, "sf.item": item.id, "sf.stage": stage, "sf.kind": "worker" },
        );
        return {
          terminal: { name: terminal.name!, address: terminal.address },
          ...(prepared.transcriptPath ? { transcriptPath: prepared.transcriptPath } : {}),
        };
      }),

    async steer(item, text) {
      const run = item.runs.at(-1);
      if (!run || (await readResult(paths, run.id))) return false;
      const terminal = await latestLaunch(run.id);
      if (terminal?.state !== "live" || terminal.status?.state !== "working") return false;
      try {
        await hc.sendWhileWorking(terminal.address, text);
        return true;
      } catch (error) {
        if (error instanceof HcError && NOT_TYPED.includes(error.kind)) return false;
        throw error;
      }
    },

    sendKeys: (item, runId, key, keys) =>
      lock(`keys:${runId}`, async () => {
        const terminal = await latestLaunch(runId);
        if (!terminal || promptOf(terminal)?.key !== key) return false;
        await hc.keys(terminal.address, keys);

        // Until the status moves, a second answer would be taken for the next prompt.
        const deadline = Date.now() + context.timing.keysWaitMs;
        while (Date.now() < deadline) {
          await sleep(KEYS_POLL_MS);
          const now = await hc.get(terminal.address);
          if (!now || promptOf(now)?.key !== key) return true;
        }
        const screen = await hc.read(terminal.address, SCREEN_LINES);
        await engine().noteWorker(item.id, runId, { key, kind: promptOf(terminal)!.kind, screen });
        return true;
      }),

    async stopWorker(item) {
      for (const terminal of await liveTerminals(item, "worker")) {
        context.stopped.add(terminal.address);
        // The interrupt lets the agent close its turn; the kill is what ends it.
        if (terminal.status?.state === "working") await hc.interrupt(terminal.address).catch(() => {});
        await hc.kill(terminal.address).catch((error) => {
          // hc may have ended it all the same, and then its loss must be reported.
          context.stopped.delete(terminal.address);
          throw error;
        });
      }
    },

    async stopChecks(item) {
      for (const terminal of await liveTerminals(item, "check")) {
        await hc.kill(terminal.address);
        await saveCheckLog(context, terminal);
      }
    },

    readResult: (_item, runId) => readResult(paths, runId),

    ensureCheck: ({ item, id, line, timeoutMinutes }) =>
      lock(id, async () => {
        const logPath = paths.checkLog(id);
        const labels = { "sf.check": id };
        if ((await hc.list(labels, { all: true })).length > 0) return { logPath };
        const [, , round, check] = id.split("/");
        const index = item.checks.findIndex((record) => record.id === id);
        await startTerminal(
          hc,
          labels,
          {
            name: terminalName(item.id, `c${round}`, index, check!),
            cwd: item.worktree!,
            command: { line },
            env: { SF_WORKER: "1" },
          },
          {
            "sf.factory": item.factory,
            "sf.item": item.id,
            "sf.stage": item.stage ?? "setup",
            "sf.kind": "check",
            "sf.timeout": String(timeoutMinutes),
          },
        );
        return { logPath };
      }),

    async checkTail(_item, id, lines) {
      const text = await readFile(paths.checkLog(id), "utf8");
      return text.trimEnd().split("\n").slice(-lines).join("\n");
    },

    async isDirty(item) {
      return (await worktreeOf(item)).worktree.dirty;
    },

    commit: (item, message) => wt.commit(item.worktree!, message),

    async protectedChanges(item) {
      const patterns = (await definitionOf(item)).protectedPaths.map(pathPattern);
      const changed = await wt.changedPaths(item.worktree!, (await definitionOf(item)).merge.target);
      return changed.filter((path) => patterns.some((pattern) => pattern.test(path)));
    },

    async rebase(item) {
      const { target } = (await definitionOf(item)).merge;
      const { repo, worktree } = await worktreeOf(item);
      const { head } = worktree;
      const approved = item.head!;
      if (await wt.isAncestor(repo, head, target)) {
        // A merge that a crash interrupted after it landed: the squash moved the branch.
        if ((await context.treeOf(repo, head)) === (await context.treeOf(repo, approved))) {
          return { status: "unchanged", head: approved };
        }
      } else if (head !== approved && (await changeId(repo, target, head)) !== (await changeId(repo, target, approved))) {
        const extra = await commitsSince(repo, target, approved, head);
        throw new Error(
          `the change on ${item.branch} is not the one approved at ${approved}, so nothing was merged.` +
            (extra ? ` Commits added since:\n${extra}\nRemove them or cancel the item.` : ` It is now at ${head}.`),
        );
      }
      return wt.rebase(item.worktree!, target);
    },

    async merge(item, message) {
      const definition = await definitionOf(item);
      const { target } = definition.merge;
      const { repo, worktree } = await worktreeOf(item);
      if (worktree.dirty) {
        return { status: "failed", message: `the worktree ${worktree.path} is not clean, so nothing was merged` };
      }
      // A merge that a crash interrupted after it landed.
      if (await wt.isAncestor(repo, worktree.head, target)) {
        return { status: "merged", targetHead: (await wt.resolve(repo, `refs/heads/${target}`))! };
      }
      const unchecked = Object.entries(definition.checks).some(
        ([name, spec]) =>
          spec.required &&
          !item.checks.some((r) => r.check === name && r.commit === worktree.head && r.status === "passed"),
      );
      // The head moved since the rebase. The engine rebases and checks again.
      if (unchecked) return { status: "target_moved" };
      const checked = await context.treeOf(repo, worktree.head);
      const result = await wt.merge(repo, item.branch, target, message);
      if (result.status === "merged" && (await context.treeOf(repo, result.targetHead)) !== checked) {
        return { status: "failed", message: `${target} is at ${result.targetHead}, whose files differ from the checked ones` };
      }
      return result;
    },

    async cleanup(item) {
      context.cleaning.add(item.id);
      try {
        await effects.stopWorker(item);
        await effects.stopChecks(item);
        for (const terminal of await hc.list({ "sf.item": item.id }, { all: true })) await hc.rm(terminal.address);
        if (item.mergedAs) await wt.remove(await context.repo(item.factory), item.branch);
      } catch (error) {
        // After a success the id stays: the item looks open until the engine's last commit.
        context.cleaning.delete(item.id);
        throw error;
      }
    },

    record: (item, event) => context.journal.append(item, event),
  };
  return effects;
}
