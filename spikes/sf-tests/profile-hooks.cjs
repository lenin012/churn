// Preloaded into every Node process of a hooked run through NODE_OPTIONS (see profile-file.mjs). It appends one
// JSON line per event to a file of its own in PROF_TRACE, at once, so that a killed process keeps what it had.
// It writes nothing to stdout or stderr: tests read both.
"use strict";
const { isMainThread } = require("node:worker_threads");
const dir = process.env.PROF_TRACE;
if (dir && isMainThread) trace();

function trace() {
  const { appendFileSync } = require("node:fs");
  const { basename, join } = require("node:path");
  const { performance } = require("node:perf_hooks");
  const { promisify } = require("node:util");
  const nodeModule = require("node:module");
  const cp = require("node:child_process");

  const now = () => performance.timeOrigin + performance.now();
  const file = join(dir, `${process.pid}-${Math.floor(performance.timeOrigin)}.jsonl`);
  const write = (event) => appendFileSync(file, `${JSON.stringify(event)}\n`);

  // Module loading ends at the last load before the first thing the program does.
  let lastLoad;
  let loading = true;
  const loaded = () => {
    if (!loading) return;
    loading = false;
    if (lastLoad) write({ ev: "loaded", t: lastLoad });
  };
  const emit = (ev, data = {}, t = now()) => {
    loaded();
    write({ ev, t, ...data });
  };

  const argv = process.argv.slice(1);
  const testFile = /\.test\.ts$/.test(argv[0] ?? "") ? basename(argv[0]) : undefined;
  write({ ev: "start", t: performance.timeOrigin, ready: now(), pid: process.pid, ppid: process.ppid, testFile, argv });
  nodeModule.registerHooks?.({
    load(url, context, next) {
      if (loading) lastLoad = now();
      return next(url, context);
    },
  });
  process.on("exit", (code) => emit("exit", { code }));

  let ids = 0;
  const describe = (program, args) => {
    const name = basename(String(program));
    const list = Array.isArray(args) ? args.map(String) : [];
    const isNode = program === process.execPath || name === "node" || name === "npm" || name === "npx";
    let i = 0;
    while (list[i]?.startsWith("-")) i += list[i] === "-C" || list[i] === "-c" ? 2 : 1;
    if (name === "git" || name === "wt") return { name: `${name} ${list[i] ?? ""}${list[i] === "worktree" ? ` ${list[i + 1]}` : ""}`, isNode };
    const main = list.findIndex((a) => a.endsWith("/src/main.ts"));
    if (main >= 0) return { name: `sf ${list[main + 1] ?? ""}`, isNode };
    if (name === "hc") return { name: `hc-cli ${list.join(" ")}`, isNode };
    return { name, isNode };
  };

  // Blocking calls. One may call another inside Node, so only the outer one is recorded.
  let depth = 0;
  for (const method of ["spawnSync", "execFileSync", "execSync"]) {
    const original = cp[method];
    cp[method] = function (program, args, ...rest) {
      if (depth) return original.call(this, program, args, ...rest);
      const what = method === "execSync" ? { name: String(program).split(" ")[0], isNode: false } : describe(program, args);
      const id = ++ids;
      const t = now();
      emit("spawn", { id, sync: true, ...what }, t);
      depth++;
      try {
        return original.call(this, program, args, ...rest);
      } finally {
        depth--;
        emit("done", { id });
      }
    };
  }

  const watch = (child, what) => {
    const id = ++ids;
    emit("spawn", { id, child: child.pid, ...what });
    child.once("exit", (code, signal) => emit("done", { id, code, signal }));
    child.once("error", () => emit("done", { id }));
    // `hc connect` lives as long as its driver, so time each request on it.
    if (what.name === "hc-cli connect" && child.stdin && child.stdout) {
      const stdinWrite = child.stdin.write;
      child.stdin.write = function (chunk, ...rest) {
        for (const line of String(chunk).split("\n").filter(Boolean)) {
          try {
            const { id: request, method } = JSON.parse(line);
            emit("hc-send", { key: `${id}:${request}`, name: `hc ${method}` });
          } catch {}
        }
        return stdinWrite.call(this, chunk, ...rest);
      };
      let buffer = "";
      const push = child.stdout.emit;
      child.stdout.emit = function (event, chunk) {
        if (event === "data") {
          const lines = (buffer + chunk).split("\n");
          buffer = lines.pop();
          for (const line of lines) {
            const reply = /^\{.{0,40}?"id":(\d+)/.exec(line);
            if (reply) emit("hc-reply", { key: `${id}:${reply[1]}` });
          }
        }
        return push.apply(this, arguments);
      };
    }
    return child;
  };
  for (const method of ["spawn", "execFile"]) {
    const original = cp[method];
    const wrapped = function (program, args, ...rest) {
      return watch(original.call(this, program, args, ...rest), describe(program, args));
    };
    if (original[promisify.custom]) {
      wrapped[promisify.custom] = (program, args, ...rest) => {
        const promise = original[promisify.custom](program, args, ...rest);
        watch(promise.child, describe(program, args));
        return promise;
      };
    }
    cp[method] = wrapped;
  }

  // Timers. Only a timer that fires is a wait; `site` says whose it is.
  const site = () =>
    new Error().stack
      .split("\n")
      .slice(2)
      .filter((line) => !line.includes("profile-hooks.cjs") && !line.includes("node_modules"))
      .map((line) => /((?:packages|spikes)\/[\w./-]+:\d+)/.exec(line)?.[1])
      .find(Boolean);
  const timed = (ms) => {
    const id = ++ids;
    emit("timer", { id, ms, site: site() });
    return id;
  };
  const globalTimeout = globalThis.setTimeout;
  globalThis.setTimeout = Object.assign(
    function (callback, ms, ...args) {
      const from = typeof callback === "function" ? site() : undefined;
      if (!from) return globalTimeout(callback, ms, ...args);
      const id = timed(ms);
      return globalTimeout((...a) => {
        emit("fired", { id });
        callback(...a);
      }, ms, ...args);
    },
    { [promisify.custom]: globalTimeout[promisify.custom] },
  );
  const timers = require("node:timers/promises");
  const sleep = timers.setTimeout;
  timers.setTimeout = (ms, ...args) => {
    const id = timed(ms);
    return sleep(ms, ...args).finally(() => emit("fired", { id }));
  };

  const span = (name, run) => {
    const t = now();
    try {
      return run();
    } finally {
      emit("span", { name, ms: now() - t }, t);
    }
  };
  const wait = Atomics.wait;
  Atomics.wait = (...args) => span("atomics-wait", () => wait(...args));

  const sqlite = require("node:sqlite");
  const exec = sqlite.DatabaseSync.prototype.exec;
  sqlite.DatabaseSync.prototype.exec = function (sql) {
    return span("sqlite exec", () => exec.call(this, sql));
  };
  const prepare = sqlite.DatabaseSync.prototype.prepare;
  sqlite.DatabaseSync.prototype.prepare = function (...args) {
    const statement = span("sqlite prepare", () => prepare.apply(this, args));
    // `iterate` is not timed: its work happens as the caller reads.
    for (const method of ["run", "get", "all"]) {
      const original = statement[method];
      statement[method] = (...a) => span(`sqlite ${method}`, () => original.apply(statement, a));
    }
    return statement;
  };

  nodeModule.syncBuiltinESMExports();

  if (testFile) {
    const { beforeEach, afterEach, after } = require("node:test");
    beforeEach((context) => emit("test-begin", { name: context.name }));
    afterEach((context) => emit("test-end", { name: context.name }));
    // Registered before the file's own `after`, so it runs first: the start of the teardown.
    after(() => emit("teardown"));
  }
}
