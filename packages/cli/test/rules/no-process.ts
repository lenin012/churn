// Stand-ins for every process that the runtime starts, asks about or signals, and directories of the test's own. Import
// it before anything of `src`, which keeps some of these functions when it loads. It imports nothing of `src` itself.
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after } from "node:test";

export const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-rules-")));
after(() => rmSync(root, { recursive: true, force: true }));

for (const name of Object.keys(process.env)) if (/^(HC_|SF_|XDG_|CHURN_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  HOME: join(root, "home"),
  HC_SESSION: "churn-rules-test",
  CHURN_STATE_DIR: join(root, "state"),
  CHURN_CONFIG_DIR: join(root, "config"),
});

/** The processes and process groups that run, as far as the runtime can tell. */
export const live = new Set<number>([process.pid]);
let lastPid = 2 ** 30;
export function newPid(): number {
  live.add(++lastPid);
  return lastPid;
}

/** The `churn` commands that were started, such as `wake-run t/a`. */
export const commands: string[] = [];
/** The environment of each run of pi, which is each time that a model was asked. */
export const piRuns: Record<string, string>[] = [];
/** What was printed. */
export const printed: string[] = [];

/** What a test changes: how a run of pi ends, as its exit code, and what a signal to a process group does. */
export const doubles: { pi: () => number | Promise<number>; signalled: (group: number) => void } = {
  pi: () => 1,
  signalled: () => {},
};

const refuse = (file: string, args: unknown) => {
  throw new Error(`a rules test would have started ${file} ${JSON.stringify(args)}`);
};

function spawn(file: string, args: string[], options: { env: Record<string, string> }) {
  if (file === process.execPath) {
    commands.push(args.slice(1).join(" "));
    return { pid: newPid(), unref() {} };
  }
  if (file !== "pi") return refuse(file, args);
  piRuns.push(options.env);
  const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), kill() {} });
  void Promise.resolve().then(doubles.pi).then((code) => child.emit("close", code, null));
  return child;
}

function execFileSync(file: string, args: string[]) {
  if (file === "git" && args[0] === "-C" && args[2] === "worktree") return `worktree ${args[1]}\n`;
  if (file !== "/bin/ps") return refuse(file, args);
  const pid = Number(args.at(-1));
  if (!live.has(pid)) throw Object.assign(new Error("no such process"), { status: 1 });
  return `start of ${pid}\n`;
}

/** Only `wt`, asked for the default branch. */
function execFile(file: string, args: string[], done: (error: null, result: { stdout: string }) => void) {
  if (file !== "wt" || !args.includes("default-branch")) return refuse(file, args);
  done(null, { stdout: "main\n" });
}

Object.assign(childProcess, {
  spawn, execFile, execFileSync, spawnSync: refuse, exec: refuse, execSync: refuse, fork: refuse,
});
syncBuiltinESMExports();

/** No signal leaves this process. */
function kill(pid: number, signal: string | number = "SIGTERM") {
  if (!live.has(Math.abs(pid))) throw Object.assign(new Error("no such process"), { code: "ESRCH" });
  if (signal !== 0) doubles.signalled(Math.abs(pid));
  return true;
}
Object.assign(process, { kill });

const print = (...text: unknown[]) => void printed.push(text.join(" "));
Object.assign(console, { log: print, error: print });
