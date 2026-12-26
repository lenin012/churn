import { SF_STATE_DIR } from "./env.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { createOrder, openDb } from "../src/db.ts";
import { pathsOfOrder, pathsOfRun, stateDirs } from "../src/state.ts";

const project = (id: string) => join(SF_STATE_DIR!, "projects", id);

function seed(dir: string, factory: string, slug: string): string {
  const db = openDb(join(dir, "sf.sqlite"));
  const { orderId } = createOrder(db, { factory, repo: "/repo", slug, title: slug, goal: "g", direct: false, definitionHash: "h" });
  db.close();
  return orderId;
}

beforeEach(() => rmSync(SF_STATE_DIR!, { recursive: true, force: true }));

test("stateDirs lists the top directory, then each project's", () => {
  assert.deepEqual(stateDirs().map((paths) => paths.root), [SF_STATE_DIR]);

  for (const id of ["t", "u"]) mkdirSync(project(id), { recursive: true });
  writeFileSync(project("stray"), "");
  const [top, ...projects] = stateDirs().map((paths) => paths.root);
  assert.equal(top, SF_STATE_DIR);
  assert.deepEqual(projects.sort(), [project("t"), project("u")]);
});

test("pathsOfOrder finds the directory that holds the order", () => {
  const shared = seed(SF_STATE_DIR!, "t", "shared");
  assert.equal(pathsOfOrder(shared).root, SF_STATE_DIR);

  const own = seed(project("t"), "t", "own");
  assert.equal(pathsOfOrder(own).root, project("t"));
  assert.equal(pathsOfOrder(shared).root, SF_STATE_DIR);
});

test("pathsOfOrder refuses an unknown order and creates no database", () => {
  mkdirSync(project("t"), { recursive: true });
  assert.throws(() => pathsOfOrder("t/none"), { message: "no work order t/none" });
  for (const dir of [SF_STATE_DIR!, project("t")]) assert.equal(existsSync(join(dir, "sf.sqlite")), false);
});

test("pathsOfRun gives the directory that the run directory is inside", () => {
  for (const id of ["t", "tt"]) mkdirSync(project(id), { recursive: true });
  const run = (dir: string) => join(dir, "orders", "a", "attempts", "implementer-1");
  assert.equal(pathsOfRun(run(project("tt"))).root, project("tt"));
  assert.equal(pathsOfRun(run(SF_STATE_DIR!)).root, SF_STATE_DIR);
});
