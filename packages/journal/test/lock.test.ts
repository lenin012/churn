import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { acquireLock, writeFileAtomic } from "../src/index.ts";
import { temporaryState } from "./state.ts";

/** Another process that holds the lock until it is killed. */
async function holder(t: TestContext) {
  const source = `
    import { acquireLock, statePaths } from ${JSON.stringify(import.meta.resolve("../src/index.ts"))};
    await acquireLock(statePaths(process.env));
    console.log("held");
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "-e", source], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill("SIGKILL"));
  await once(child.stdout, "data");
  return child;
}

test("a lock held by a live process is refused with its pid", async (t) => {
  const paths = await temporaryState(t);
  const child = await holder(t);
  await assert.rejects(acquireLock(paths), new RegExp(`held by pid ${child.pid}$`));
});

test("a lock held by a dead process is taken over", async (t) => {
  const paths = await temporaryState(t);
  const child = await holder(t);
  child.kill("SIGKILL");
  await once(child, "exit");
  assert.equal(await readFile(paths.lock, "utf8"), `${child.pid}\n`);
  const release = await acquireLock(paths);
  assert.equal(await readFile(paths.lock, "utf8"), `${process.pid}\n`);
  await release();
});

test("a stale pid that now belongs to a live process does not block", async (t) => {
  const paths = await temporaryState(t);
  await writeFileAtomic(paths.lock, `${process.ppid}\n`);
  await (await acquireLock(paths))();
});

test("the lock can be taken again after release", async (t) => {
  const paths = await temporaryState(t);
  const release = await acquireLock(paths);
  await assert.rejects(acquireLock(paths), new RegExp(`held by pid ${process.pid}$`));
  await release();
  await assert.rejects(readFile(paths.lock), { code: "ENOENT" });
  await (await acquireLock(paths))();
});
