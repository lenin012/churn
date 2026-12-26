// node readonly.mjs <dir> | bun readonly.mjs <dir>
// Opens a WAL database read-only, as the tests of sf do, while its writer is open and after it closed.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [dir] = process.argv.slice(2);
mkdirSync(dir, { recursive: true });
const path = join(dir, "wal.sqlite");
const writer = new DatabaseSync(path);
writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS t (x); INSERT INTO t VALUES (1)");
const read = (when) => {
  const files = ["-wal", "-shm"].filter((end) => existsSync(path + end)).join(" ") || "none";
  try {
    const db = new DatabaseSync(path, { readOnly: true, timeout: 5_000 });
    try {
      console.log(`${when}: files ${files}; read ${db.prepare("SELECT count(*) AS n FROM t").get().n} row`);
    } finally {
      db.close();
    }
  } catch (error) {
    console.log(`${when}: files ${files}; errcode=${error.errcode} ${error.message}`);
  }
};
read("writer open");
writer.close();
read("writer closed");
