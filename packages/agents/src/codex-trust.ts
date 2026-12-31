// A wrong trust hash makes Codex skip the hook without a word, so each launch asks the binary itself.
import { type ChildProcessByStdio, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { codexHome, settingsOff } from "./codex.ts";
import { hookIdentity } from "./codex-hook.ts";

const LIMIT_MS = 20_000;
const CACHED = 20;
const hookScript = fileURLToPath(new URL("./codex-hook.ts", import.meta.url));
const trustWords = ["untrusted", "modified"];

type Place = { env: NodeJS.ProcessEnv; cwd: string };
type Child = ChildProcessByStdio<Writable, Readable, null>;

const refusal = (why: string) => new Error(`Codex's trust in the factory's hook is not confirmed: ${why}`);

/** Runs a child in a process group of its own, which is killed once `talk` is done, or at the limit. */
function converse<T>(
  file: string,
  args: string[],
  { env, cwd }: Place,
  talk: (child: Child, done: (result: T | Error) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { env, cwd, detached: true, stdio: ["pipe", "pipe", "ignore"] });
    let settled = false;
    const done = (result: T | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group has ended already.
      }
      child.stdout.destroy();
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const timer = setTimeout(() => done(refusal("Codex did not answer within 20 seconds")), LIMIT_MS);
    child.on("error", () => done(refusal("Codex could not be run")));
    // A child that has exited takes no more input, and its end says so.
    child.stdin.on("error", () => {});
    talk(child, done);
  });
}

function version(codex: string, place: Place): Promise<string> {
  return converse(codex, ["--version"], place, (child, done) => {
    let said = "";
    child.stdin.end();
    child.stdout.on("data", (chunk) => (said += chunk));
    child.on("close", (code) => done(code === 0 && said.trim() ? said.trim() : refusal("Codex names no version")));
  });
}

/** The answer of `hooks/list`. No thread and no turn is started. */
function listHooks(codex: string, args: string[], place: Place): Promise<any> {
  return converse(codex, args, place, (child, done) => {
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        return done(refusal("Codex's answer is not JSON"));
      }
      // Notifications and requests of its own are not answers.
      if (message?.method !== undefined || (message?.id !== 0 && message?.id !== 1)) return;
      if (message.error) return done(refusal("Codex answered with an error"));
      if (message.id === 1) return done(message.result);
      send({ method: "initialized" });
      send({ id: 1, method: "hooks/list", params: { cwds: [place.cwd] } });
    });
    child.on("close", () => done(refusal("Codex exited before it answered")));
    send({ id: 0, method: "initialize", params: { clientInfo: { name: "churn", title: null, version: "0" } } });
  });
}

function confirmed(cachePath: string): string[] {
  try {
    const list = JSON.parse(readFileSync(cachePath, "utf8"));
    return Array.isArray(list) ? list.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function keep(cachePath: string, key: string): void {
  try {
    const list = [key, ...confirmed(cachePath).filter((other) => other !== key)].slice(0, CACHED);
    const temporary = `${cachePath}.${process.pid}`;
    writeFileSync(temporary, `${JSON.stringify(list)}\n`, { mode: 0o600 });
    renameSync(temporary, cachePath);
  } catch {
    // The hook is confirmed all the same, and the next launch only asks again.
  }
}

/**
 * Returns once this Codex binary is known to hash and trust the launch's hook as we compute it, and throws why not. A
 * confirmation is reused for every run folder, which is the only part of the hook's command that each attempt changes.
 */
export async function confirmCodexHook({
  codex, argv, env, worktree, rulesPath, cachePath, script = hookScript,
}: {
  codex: string;
  argv: string[];
  env: NodeJS.ProcessEnv;
  worktree: string;
  rulesPath: string;
  cachePath: string;
  script?: string;
}): Promise<void> {
  const place = { env, cwd: worktree };
  const named = await version(codex, place);
  const binary = realpathSync(codex);
  const { size, mtimeMs } = statSync(binary);
  const cacheKey = createHash("sha256")
    .update(JSON.stringify([
      binary, size, mtimeMs, named, realpathSync(codexHome(env)),
      argv.filter((_, i) => argv[i - 1] === "--disable"), settingsOff,
      hookIdentity(join("<run>", basename(rulesPath)), script).command,
      readFileSync(script, "utf8"),
    ]))
    .digest("hex");
  if (confirmed(cachePath).includes(cacheKey)) return;

  const settings = argv.flatMap((arg, i) => (arg === "--disable" || arg === "-c" ? [arg, argv[i + 1]!] : []));
  const args = ["app-server", "-c", 'cli_auth_credentials_store="ephemeral"', ...settings];
  const answer = await listHooks(codex, args, place);

  const listed = Array.isArray(answer?.data) ? answer.data.flatMap((each: any) => each?.hooks ?? []) : [];
  const ours = listed.filter((hook: any) => hook?.source === "sessionFlags");
  const expected = hookIdentity(rulesPath, script);
  const [hook] = ours;
  if (ours.length !== 1 || hook.key !== expected.key) throw refusal("Codex does not list it as the one hook of the launch");
  if (trustWords.includes(hook.trustStatus)) throw refusal(`Codex calls it ${hook.trustStatus}`);
  if (hook.currentHash !== expected.hash) throw refusal("Codex hashes it otherwise");
  if (hook.trustStatus !== "trusted" || hook.enabled === false) throw refusal("Codex would not run it");
  keep(cachePath, cacheKey);
}
