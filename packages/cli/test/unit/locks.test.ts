import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { alive, locked, tryLock } from "../../src/db.ts";

test("tryLock gives nothing while another connection holds the lock", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "locks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "x.lock");
  const unlock = tryLock(path)!;
  assert.equal(tryLock(path), undefined);
  assert.equal(locked(path), true);
  unlock();
  assert.equal(locked(path), false);
});

test("pid 0 records that nothing runs, and is never signalled", () => {
  assert.equal(alive(0), false);
  assert.equal(alive(process.pid), true);
});
