import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { statePaths, writeFileAtomic } from "../src/index.ts";
import { temporaryState } from "./state.ts";

const mode = async (path: string) => (await stat(path)).mode & 0o777;

test("paths follow the state directory layout", () => {
  const paths = statePaths({ SF_STATE_DIR: "/s" });
  assert.equal(paths.attempt("health/implementer/2"), "/s/orders/health/attempts/implementer-2");
  assert.equal(paths.sf, "/s/bin/sf");
  assert.equal(statePaths({ HOME: "/h" }).root, "/h/.local/state/software-factories");
});

test("a project's paths are under projects/, with the shim at the top", () => {
  const paths = statePaths({ SF_STATE_DIR: "/s" }, "sf");
  assert.equal(paths.top, "/s");
  assert.equal(paths.root, "/s/projects/sf");
  assert.equal(paths.db, "/s/projects/sf/sf.sqlite");
  assert.equal(paths.sf, "/s/bin/sf");
  assert.equal(paths.order("health"), "/s/projects/sf/orders/health");
  assert.equal(paths.request("r1"), "/s/projects/sf/requests/r1");
  assert.equal(
    paths.attempt("health/implementer/2"),
    "/s/projects/sf/orders/health/attempts/implementer-2",
  );
  const shared = statePaths({ SF_STATE_DIR: "/s" });
  assert.equal(shared.top, "/s");
  assert.equal(shared.root, "/s");
  assert.equal(shared.db, "/s/sf.sqlite");
});

test("a write replaces the file by rename, in 0700 directories", async (t) => {
  const paths = await temporaryState(t);
  const path = join(paths.root, "a", "file");
  await writeFileAtomic(path, "one");
  const before = (await stat(path)).ino;
  await writeFileAtomic(path, "two");
  assert.equal(await readFile(path, "utf8"), "two");
  assert.notEqual((await stat(path)).ino, before);
  assert.deepEqual(await readdir(dirname(path)), ["file"]);
  for (const directory of [paths.root, dirname(path)]) assert.equal(await mode(directory), 0o700);
});
