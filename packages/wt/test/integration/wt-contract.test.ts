import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { wtDriver } from "../../src/index.ts";
import { wtDriverCases } from "../support/driver-contract.ts";

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();

for (const contract of wtDriverCases) {
  test(`real wt: ${contract.name}`, async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-wt-contract-")));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const env: Record<string, string | undefined> = {
      WORKTRUNK_CONFIG_PATH: join(root, "user.toml"),
      WORKTRUNK_APPROVALS_PATH: join(root, "approvals.toml"),
      WORKTRUNK_SYSTEM_CONFIG_PATH: join(root, "system.toml"),
      GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_COUNT: undefined,
      GNUPGHOME: root,
    };
    for (const [key, value] of Object.entries(env)) {
      const previous = process.env[key];
      t.after(() => {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      });
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }

    const repo = join(root, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.name", "test");
    git(repo, "config", "user.email", "test@example.invalid");
    git(repo, "config", "commit.gpgsign", "false");
    git(repo, "commit", "--allow-empty", "-qm", "initial");

    function edit(path: string, file: string, value: string | undefined) {
      const target = join(path, file);
      if (value === undefined) rmSync(target, { force: true });
      else {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, value);
      }
    }

    await contract.run({
      driver: wtDriver,
      repo,
      seedBranch(branch, from = "main") { git(repo, "branch", branch, from); },
      advance(branch, edits, subject = "advance") {
        if (branch !== "main") throw new Error(`Cannot advance ${branch} in the main worktree`);
        for (const [file, value] of Object.entries(edits)) edit(repo, file, value);
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", subject);
        return git(repo, "rev-parse", "HEAD");
      },
      edit,
      async missing(branch) {
        const worktree = await wtDriver.find(repo, branch);
        if (!worktree) throw new Error(`Missing worktree for ${branch}`);
        rmSync(worktree.path, { recursive: true, force: true });
      },
    });
  });
}
