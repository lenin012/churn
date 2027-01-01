// The reference files of a run folder.
import assert from "node:assert/strict";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { briefFiles } from "../../src/brief-files.ts";

test("holds the files until they are written, byte for byte, in place of an earlier folder", async () => {
  const runDir = realpathSync(mkdtempSync(join(tmpdir(), "brief-files-")));
  const folder = join(runDir, "references");
  mkdirSync(folder);
  writeFileSync(join(folder, "left-over.md"), "old\n");
  const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x0a]);
  const files = briefFiles(runDir);
  assert.equal(files.moved(), "");

  const paths = [
    files.add("patch", "change", bytes),
    files.add("report", "a b/../*`c", "same\n"),
    files.add("report", "a b/../*`c", "same\n"),
    files.add("plan", "plan", "é\n"),
    files.add("log", "check", ""),
  ];
  assert.deepEqual(paths, [
    "01-change.patch", "02-a-b------c.md", "03-a-b------c.md", "04-plan.md", "05-check.log",
  ].map((name) => join(folder, name)));
  assert.deepEqual(files.paths(), paths);
  assert.equal(files.moved(), "1 plan (3 bytes), 2 reports (10 bytes), 1 patch (4 bytes), 1 log (0 bytes)");
  assert.equal(existsSync(paths[0]!), false);

  await files.write();
  assert.deepEqual(readdirSync(folder).map((name) => join(folder, name)).sort(), paths);
  assert.deepEqual(readFileSync(paths[0]!), bytes);
  assert.equal(readFileSync(paths[3]!, "utf8"), "é\n");
  assert.equal(statSync(folder).mode & 0o777, 0o700);
  assert.equal(statSync(paths[0]!).mode & 0o777, 0o600);
});

test("gives the real path of a run folder that is reached through a link and not made yet", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "brief-files-")));
  mkdirSync(join(root, "real"));
  symlinkSync(join(root, "real"), join(root, "link"));
  const path = briefFiles(join(root, "link", "attempts", "reviewer-1")).add("plan", "plan", "");
  assert.equal(path, join(root, "real", "attempts", "reviewer-1", "references", "01-plan.md"));
  assert.deepEqual(readdirSync(join(root, "real", "attempts")), []);
});
