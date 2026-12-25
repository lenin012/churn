import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

export const cli = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const example = fileURLToPath(new URL("../../definition/test/fixtures/example", import.meta.url));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

export const git = (repo: string, ...args: string[]) =>
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
    stdio: "pipe",
  });

/** A program on the PATH of the commands under test. */
export function program(bin: string, name: string, script: string) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, name), 0o700);
}

/** Temp home, state, config, and a committed, registered checkout of the example factory. */
export async function world(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-cli-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [home, state, config, repo, bin] = ["home", "state", "config", "repo", "bin"].map((name) => join(root, name)) as [
    string,
    string,
    string,
    string,
    string,
  ];
  for (const dir of [home, state, config, bin]) mkdirSync(dir);
  cpSync(example, repo, { recursive: true });
  git(repo, "init", "-b", "main");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "factory");

  // Built from nothing, so that SF_WORKER and the owner's directories cannot come along.
  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    HOME: home,
    SF_STATE_DIR: state,
    SF_CONFIG_DIR: config,
    HC_SESSION: `sf-test-${randomUUID()}`,
  };
  const port = await freePort();
  const configure = (extra = `factories:\n  - path: ${repo}\n`) =>
    writeFileSync(join(config, "config.yaml"), `port: ${port}\naccounts:\n  personal: {}\n  work: {}\n${extra}`);
  configure();

  const trust = () =>
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));

  return { root, home, state, config, repo, bin, env, port, configure, trust, sf: runner(env, repo) };
}

export type World = Awaited<ReturnType<typeof world>>;

function runner(env: NodeJS.ProcessEnv, cwd: string) {
  return (args: string[], options: { env?: NodeJS.ProcessEnv; input?: string; cwd?: string; command?: string[] } = {}) => {
    const [file, ...first] = options.command ?? [process.execPath, cli];
    const child = spawn(file!, [...first, ...args], { env: options.env ?? env, cwd: options.cwd ?? cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.stdin.end(options.input ?? "");
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((done) =>
      child.on("close", (code) => done({ code, stdout, stderr })),
    );
  };
}

export const read = (path: string) => readFileSync(path, "utf8");
