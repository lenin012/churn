// <node|bun> lock.mjs <directory>: what `sf`'s lock handling sees while another process holds a database.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { lock, locked, openDb } from "../../packages/sf/src/db.ts";

if (process.argv[2] === "--hold") {
  const release = lock(process.argv[3]);
  console.log("held");
  await sleep(Number(process.argv[4]));
  release();
} else {
  const dir = process.argv[2];
  mkdirSync(dir, { recursive: true });

  async function whileHeld(name, ms, run) {
    const file = join(dir, `${name}.db`);
    const holder = spawn(process.execPath, [fileURLToPath(import.meta.url), "--hold", file, String(ms)]);
    const ended = once(holder, "exit");
    await once(holder.stdout, "data");
    const t0 = Date.now();
    let result;
    try {
      result = run(file) ?? "no error";
    } catch (error) {
      result = `throws errcode=${error.errcode} (${typeof error.errcode}) code=${error.code} "${error.message}"`;
    }
    console.log(`${name}: ${result}, after ${Date.now() - t0} ms`);
    await ended;
    return file;
  }

  await whileHeld("BEGIN IMMEDIATE, timeout 0", 500, (file) => {
    new DatabaseSync(file, { timeout: 0 }).exec("BEGIN IMMEDIATE");
  });
  await whileHeld("PRAGMA journal_mode=WAL, timeout 5000, held 1000 ms", 1000, (file) => {
    new DatabaseSync(file, { timeout: 5000 }).exec("PRAGMA journal_mode = WAL");
  });
  const file = await whileHeld("db.ts locked() while held", 500, (file) => `returns ${locked(file)}`);
  console.log(`db.ts locked() after release: returns ${locked(file)}`);
  await whileHeld("db.ts openDb() of a new file, held 1000 ms", 1000, (file) => {
    openDb(file).close();
  });
  await whileHeld("db.ts openDb() of a new file, held 7000 ms", 7000, (file) => {
    openDb(file).close();
  });
}
