// Interrupts a merge at its fast-forward with a stand-in `wt`, because Git hooks are off in order worktrees (ADR 0095).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { alive } from "../src/db.ts";
import { churn, git, PROJECT_STATE_DIR, repo, root, until } from "./env.ts";
import { exited, mergeRow, merging, orderState } from "./wait-state.ts";

/** Ignores a process that is gone. */
function kill(pid: number) {
  if (alive(pid)) process.kill(pid, "SIGKILL");
}

/** `churn merge`, which returns once the merge is asked. */
function askMerge(id: string, env: Record<string, string>) {
  const result = churn(["merge", id], env);
  assert.equal(result.status, 0, result.stderr);
}

/**
 * Runs `churn merge` on the order of the repository `of`, holds its `wt step push` before or after the real one, and
 * kills the merge and the held push, or with `victim: "wt"` only the push. Returns once what it killed has exited.
 * `ask` is for a `churn merge` that stays until the merge ends: it returns once the merge's row is there.
 */
export async function interruptPush(
  slug: string,
  { target = "main", moment, victim = "merge", of = repo, ask = askMerge }: {
    target?: string;
    moment: "before" | "after";
    victim?: "merge" | "wt";
    of?: string;
    ask?: (id: string, env: Record<string, string>) => void | Promise<void>;
  },
) {
  const id = `t/${slug}`;
  const real = execFileSync("sh", ["-c", "command -v wt"], { encoding: "utf8" }).trim();
  const dir = mkdtempSync(join(root, "wt-"));
  const reached = join(dir, "reached");
  const push = moment === "after" ? `'${real}' "$@" > '${dir}/push.log' 2>&1 || exit 1` : "";
  // `mkdir` makes it act once, and `exec sleep` keeps the pid and leaves no child that holds the pipes.
  writeFileSync(
    join(dir, "wt"),
    `#!/bin/sh
if [ "$1 $2 $3 $4 $5" = "-C ${of}.churn-${slug} step push ${target}" ] && mkdir '${dir}/taken' 2>/dev/null; then
  ${push}
  echo "$$ $PPID" > '${dir}/reached.tmp' && mv '${dir}/reached.tmp' '${reached}'
  exec sleep 120
fi
exec '${real}' "$@"
`,
    { mode: 0o700 },
  );

  const recorded = git(of, "rev-parse", target);
  let held: number | undefined;
  let merger: number | undefined;
  let interrupted = false;
  try {
    await ask(id, { PATH: `${dir}${delimiter}${process.env.PATH}` });
    merger = mergeRow(id)?.pid;
    await until(() => existsSync(reached) || !merging(id), `the push of ${slug} to be held`);
    assert.ok(existsSync(reached), readFileSync(join(PROJECT_STATE_DIR, "orders", slug, "merge.log"), "utf8"));

    const [pid, parent] = readFileSync(reached, "utf8").trim().split(" ").map(Number) as [number, number];
    held = pid;
    assert.equal(parent, mergeRow(id)!.pid);
    assert.equal(orderState(id), "open");
    const expected = moment === "after" ? git(of, "rev-parse", `churn/${slug}`) : recorded;
    assert.equal(git(of, "rev-parse", target), expected);

    const victims = victim === "merge" ? [parent, pid] : [pid];
    victims.forEach(kill);
    await exited(victims);
    interrupted = true;
  } finally {
    // After a failure, the merge is stopped first, so that it does not go on once its push is gone.
    if (!interrupted && merger !== undefined) kill(merger);
    if (held !== undefined) kill(held);
    else if (existsSync(reached)) kill(Number(readFileSync(reached, "utf8").split(" ")[0]));
    rmSync(dir, { recursive: true, force: true });
  }
}
