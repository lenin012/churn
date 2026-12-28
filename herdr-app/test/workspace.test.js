import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceRepo } from "../mods/churn-carbon-desk/workspace.js";

const app = { repo: "/projects/app" };
const site = { repo: "/projects/site" };
const nested = { repo: "/projects/app/example" };
const repos = [app, site, nested];

function workspace(folder, machine = null) {
  return { folder, machine };
}

test("the active workspace selects only its factory, including nested repositories", () => {
  assert.equal(workspaceRepo(workspace("/projects/app/src/"), repos), app);
  assert.equal(workspaceRepo(workspace("/projects/site"), repos), site);
  assert.equal(workspaceRepo(workspace("/projects/app/example/src"), repos), nested);
});

test("an unrelated or remote workspace never falls back to a local factory", () => {
  assert.equal(workspaceRepo(workspace("/projects"), repos), null);
  assert.equal(workspaceRepo(workspace("/projects/app.other"), repos), null);
  assert.equal(workspaceRepo(workspace("/projects/app", "remote"), repos), null);
  assert.equal(workspaceRepo(workspace(""), repos), null);
  assert.equal(workspaceRepo(undefined, repos), null);
});
