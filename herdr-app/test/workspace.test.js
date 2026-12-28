import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceRepo } from "../mods/churn-carbon-desk/workspace.js";

const app = { repo: "/projects/app", name: "app" };
const site = { repo: "/projects/site", name: "site" };
const nested = { repo: "/projects/app/example", name: "example" };
const repos = [app, site, nested];

function workspace(folder, machine = null) {
  return { folder, machine };
}

test("the active workspace selects only its factory, including nested repositories", () => {
  assert.equal(workspaceRepo(workspace("/projects/app/src/"), repos), app);
  assert.equal(workspaceRepo(workspace("/projects/site"), repos), site);
  assert.equal(workspaceRepo(workspace("/projects/app/example/src"), repos), nested);
});

test("an explicitly named workspace uses its factory instead of an inherited folder", () => {
  assert.equal(workspaceRepo({ ...workspace("/home"), named: true, name: "app" }, repos), app);
  assert.equal(workspaceRepo({ ...workspace(app.repo), named: true, name: "site" }, repos), site);
});

test("the first terminal's checkout wins over an inherited startup folder", () => {
  assert.equal(workspaceRepo(workspace("/home"), repos, `${app.repo}/src`), app);
  assert.equal(workspaceRepo(workspace(app.repo), repos, site.repo), site);
  assert.equal(workspaceRepo(workspace(app.repo), repos, "/tmp"), app);
});

test("an inferred or ambiguous name does not override the folder", () => {
  const space = { ...workspace(app.repo), name: "site" };
  assert.equal(workspaceRepo({ ...space, named: false }, repos), app);
  assert.equal(workspaceRepo({ ...space, named: true }, [...repos, { repo: "/other/site", name: "site" }]), app);
});

test("an unrelated or remote workspace never falls back to a local factory", () => {
  assert.equal(workspaceRepo(workspace("/projects"), repos), null);
  assert.equal(workspaceRepo(workspace("/projects/app.other"), repos), null);
  assert.equal(workspaceRepo({ ...workspace(app.repo, "remote"), named: true, name: "app" }, repos), null);
  assert.equal(workspaceRepo(workspace(""), repos), null);
  assert.equal(workspaceRepo(undefined, repos), null);
});
