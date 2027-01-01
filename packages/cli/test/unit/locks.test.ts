import assert from "node:assert/strict";
import { test } from "node:test";
import { alive } from "../../src/db.ts";

test("pid 0 records that nothing runs, and is never signalled", () => {
  assert.equal(alive(0), false);
  assert.equal(alive(process.pid), true);
});
