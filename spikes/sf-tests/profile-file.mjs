// Runs one @sf/sf test file and says where its time goes. See REPORT.md, step 2.
//   node spikes/sf-tests/profile-file.mjs baseline|hooked packages/sf/test/<name>.test.ts
// `baseline` only times the run. `hooked` also preloads profile-hooks.cjs and turns on Git Trace2.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  createWriteStream, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { analyse, printFile } from "./analysis.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = realpathSync(resolve(here, "../../packages/sf"));
const LOCK = "/tmp/sf-profile-file.lock";

const refuse = (why) => {
  console.error(`refused: ${why}\nusage: profile-file.mjs baseline|hooked packages/sf/test/<name>.test.ts`);
  process.exit(2);
};

function testFile(args) {
  if (args.length !== 2) refuse("give one mode and one test file");
  const [mode, path] = args;
  if (mode !== "baseline" && mode !== "hooked") refuse(`unknown mode ${mode}`);
  if (/[*?[\]{}]/.test(path)) refuse(`${path} is a glob`);
  let real;
  try {
    real = realpathSync(path);
  } catch {
    refuse(`${path} does not exist`);
  }
  if (!statSync(real).isFile()) refuse(`${path} is not a file`);
  if (!real.startsWith(join(pkg, "test") + sep) || !real.endsWith(".test.ts")) refuse(`${path} is not a test file of this worktree's packages/sf/test`);
  return { mode, file: real.slice(pkg.length + 1) };
}

function lock() {
  try {
    mkdirSync(LOCK);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    let owner = "unknown";
    try {
      owner = readFileSync(join(LOCK, "pid"), "utf8");
    } catch {}
    refuse(`another profile holds ${LOCK} (pid ${owner}); if that process is gone, remove the directory`);
  }
  writeFileSync(join(LOCK, "pid"), String(process.pid));
  process.on("exit", () => rmSync(LOCK, { recursive: true, force: true }));
}

const { mode, file } = testFile(process.argv.slice(2));
if (!process.versions.node.startsWith("24.")) refuse(`Node ${process.versions.node}; run this with Node 24`);
lock();

const out = mkdtempSync(join(os.tmpdir(), `sf-profile-${basename(file, ".test.ts")}-${mode}-`));
// Short, because hc's socket path has a length limit. Only this run's: it is removed at the end.
const root = realpathSync(mkdtempSync("/tmp/sfp-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (/^(HC_|SF_|XDG_|GIT_TRACE|PROF_)/.test(name) || name === "NODE_OPTIONS" || name === "NODE_TEST_CONTEXT") delete env[name];
}
delete env.SF_WORKER;
mkdirSync(join(root, "h"));
Object.assign(env, {
  HOME: join(root, "h"),
  SF_STATE_DIR: join(root, "state"),
  SF_CONFIG_DIR: join(root, "config"),
  HC_SESSION: `sfp${randomBytes(3).toString("hex")}`,
  // Never the installed sf.
  PATH: [dirname(process.execPath), ...env.PATH.split(delimiter).filter((p) => !p.includes("software-factories/bin"))].join(delimiter),
});
const traceDir = join(out, "trace");
const gitDir = join(out, "git-trace2");
if (mode === "hooked") {
  mkdirSync(traceDir);
  mkdirSync(gitDir);
  // Not HC_, SF_ or XDG_: test/env.ts deletes those.
  Object.assign(env, { PROF_TRACE: traceDir, GIT_TRACE2_EVENT: gitDir, NODE_OPTIONS: `--require "${join(here, "profile-hooks.cjs")}"` });
}

const load = () => os.loadavg().map((n) => n.toFixed(2)).join("/");
const loadBefore = load();
const log = createWriteStream(join(out, "test.log"));
const clock = () => performance.timeOrigin + performance.now();
const t0 = clock();
const child = spawn(process.execPath, ["--import", "tsx", "--test", file], { cwd: pkg, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.pipe(log, { end: false });
child.stderr.pipe(log, { end: false });
// The child has its own process group, so a signal to this one is passed on to all of it.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    try {
      process.kill(-child.pid, signal);
    } catch {}
  });
}
const [status, signal] = await once(child, "close");
const t1 = clock();
log.end();
await finished(log);
const loadAfter = load();

const output = readFileSync(join(out, "test.log"), "utf8");
const count = (name) => new RegExp(`^(?:ℹ|#) ${name} (\\d+)`, "m").exec(output)?.[1] ?? "?";
console.log(`file ${file}  mode ${mode}  node ${process.versions.node}`);
console.log(`elapsed ${seconds(t1 - t0)} s  exit ${status ?? signal}  load before ${loadBefore} after ${loadAfter} (${os.availableParallelism()} CPUs)`);
console.log(`tests ${count("tests")} pass ${count("pass")} fail ${count("fail")} cancelled ${count("cancelled")} skipped ${count("skipped")}`);
writeFileSync(join(out, "run.json"), JSON.stringify({
  mode, file, t0, t1, status, signal, loadBefore, loadAfter, childPid: child.pid,
  tests: Object.fromEntries(["tests", "pass", "fail", "cancelled", "skipped"].map((n) => [n, count(n)])),
}));
if (mode === "hooked") printFile(analyse(out));
console.log(`output kept in ${out}`);
process.exitCode = status ?? 1;

function seconds(ms) {
  return (ms / 1000).toFixed(3);
}
