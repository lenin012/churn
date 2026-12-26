// node children.mjs | bun children.mjs
// What a child process does differently on the two runtimes, where the six packages' tests can meet it.
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { createHcDriver } from "../../packages/hc/src/index.ts";

const within = (ms, promise) =>
  Promise.race([promise, new Promise((done) => setTimeout(done, ms, `still pending after ${ms} ms`).unref())]);

// Which events follow a failed spawn.
const child = spawn("/nonexistent/hc", ["connect"], { stdio: ["pipe", "pipe", "inherit"] });
const events = [];
child.on("error", (error) => events.push(`child error ${error.code}`));
child.on("close", () => events.push("child close"));
child.stdin.on("error", (error) => events.push(`stdin error ${error.code}`));
child.stdout.on("end", () => events.push("stdout end"));
createInterface({ input: child.stdout }).on("close", () => events.push("readline close"));
child.stdin.write("x\n");
await new Promise((done) => setTimeout(done, 1000));
console.log(`failed spawn: ${events.join(", ")}`);

// The driver with a missing hc program.
const hc = createHcDriver({ command: ["/nonexistent/hc"] });
const settled = (promise) => within(10_000, promise.then(() => "resolved", (error) => `rejected, kind ${error.kind}`));
console.log(`hc.list: ${await settled(hc.list({}))}`);
console.log(`hc.events: ${await settled(hc.events({}, new AbortController().signal)[Symbol.asyncIterator]().next())}`);
await hc.close();

// Whether a change to process.env reaches a child that is given no env.
process.env.SPIKE_SET = "yes";
const argv = ["-c", 'echo "${SPIKE_SET:-no}"'];
const collect = (process) =>
  new Promise((done) => {
    let text = "";
    process.stdout.on("data", (data) => (text += data));
    process.on("close", () => done(text.trim()));
  });
console.log(
  `process.env reaches: execFileSync ${execFileSync("/bin/sh", argv, { encoding: "utf8" }).trim()}, ` +
    `spawnSync ${spawnSync("/bin/sh", argv, { encoding: "utf8" }).stdout.trim()}, ` +
    `spawn ${await collect(spawn("/bin/sh", argv))}, ` +
    `execFile ${(await promisify(execFile)("/bin/sh", argv)).stdout.trim()}`,
);
process.exit();
