import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isOld, STALE_AFTER, callChurn, checkOrder, checkTarget, followed, joinProjects, lockTarget, outsideOf, readState, spaceOf, suggestProject,
} from "./project.js";

const factories = [
  { repo: "/work/app", name: "app" },
  { repo: "/play/app", name: "app" },
  { repo: "/work/app/example", name: "example" },
];
const roster = [
  { repo: "/work/app", name: "app", running: 1, orders: [{ order: "app/one" }] },
  { repo: "/old/gone", name: "gone", running: 0, orders: [{ order: "gone/one" }] },
];
const projects = () => joinProjects(factories, roster, [{ repo: "/play/app", name: "app", request: "r1" }]);
const byRepo = (list, repo) => list.find((p) => p.repo === repo);

test("a project needs no workspace", () => {
  const list = projects();
  assert.equal(list.length, 4);
  assert.equal(byRepo(list, "/work/app/example").registered, true);
  assert.equal(byRepo(list, "/old/gone").registered, false);
  assert.equal(byRepo(list, "/play/app").requests.length, 1);
  assert.equal(suggestProject(undefined, list), null);
  assert.equal(readState(list, null), "ready");
});

test("same names get their parent folder, and the nested path wins", () => {
  const list = projects();
  assert.equal(byRepo(list, "/work/app").label, "app (work)");
  assert.equal(byRepo(list, "/play/app").label, "app (play)");
  const clash = joinProjects([{ repo: "/a/x/app", name: "app" }, { repo: "/b/x/app", name: "app" }]);
  assert.deepEqual(clash.map((p) => p.label), ["app (/a/x/app)", "app (/b/x/app)"]);
  const space = { folder: "/work/app/example/src/", machine: null };
  assert.equal(suggestProject(space, list).repo, "/work/app/example");
  assert.equal(suggestProject({ folder: "/home", machine: null }, list, "/work/app/src").repo, "/work/app");
  assert.equal(suggestProject({ folder: "/work/app", name: "app", named: true, machine: null }, list).repo, "/work/app");
});

test("a missing Churn is told apart from a refusal and an unknown outcome", async () => {
  const call = (exec) => callChurn(exec, ["factories", "--json"]);
  const missing = await call(async () => ({ code: 127, stdout: "", stderr: "" })).catch((e) => e);
  assert.equal(missing.kind, "missing");
  assert.equal(readState(null, missing), "missing");
  const refused = await call(async () => ({ code: 1, stdout: "", stderr: "Error: no config\n    at x" })).catch((e) => e);
  assert.equal(refused.kind, "refused");
  assert.equal(refused.message, "Error: no config");
  assert.equal(readState(null, refused), "unavailable");
  const unknown = await call(async () => {
    throw new Error("timed out");
  }).catch((e) => e);
  assert.equal(unknown.kind, "unknown");
});

test("values reach the shell as positional arguments", async () => {
  let seen;
  const exec = async (command, args, options) => {
    seen = { command, args, options };
    return { code: 0, stdout: "out", stderr: "warn" };
  };
  assert.deepEqual(await callChurn(exec, ["say", "app/one", "--text-file"], { text: "$(no)", timeout: 5 }), {
    stdout: "out",
    stderr: "warn",
  });
  assert.equal(seen.command, "sh");
  assert.deepEqual(seen.args.slice(2), ["churn", "$(no)", "say", "app/one", "--text-file"]);
  assert.ok(!seen.args[1].includes("$(no)"));
  assert.deepEqual(seen.options, { timeout: 5 });
});

test("a failed refresh keeps old data as stale, and stale data allows no action", () => {
  const list = projects();
  assert.equal(readState(null, null), "loading");
  assert.equal(readState([], null), "empty");
  assert.equal(readState(list, new Error("failed")), "stale");
  assert.throws(() => checkTarget(lockTarget(byRepo(list, "/work/app")), list, "stale"), /not current/);
});

test("a workspace or machine change leaves a locked target alone", () => {
  const list = projects();
  const space = { folder: "/work/app", machine: null };
  const target = lockTarget(suggestProject(space, list));
  Object.assign(space, { folder: "/play/app", machine: "server" });
  assert.ok(Object.isFrozen(target));
  assert.deepEqual(target, { repo: "/work/app", label: "app (work)" });
  assert.equal(checkTarget(target, projects()).repo, "/work/app");
  assert.equal(checkOrder(target, "app/one", projects()).order, "app/one");
});

test("a removed project, a remote space and a duplicated order id are refused", () => {
  const list = projects();
  const target = lockTarget(byRepo(list, "/work/app"));
  assert.throws(() => checkTarget(target, joinProjects([], [], [])), /no longer listed/);
  assert.throws(() => checkTarget(lockTarget(byRepo(list, "/old/gone")), list), /not registered/);
  assert.equal(suggestProject({ folder: "/work/app", name: "example", named: true, machine: "server" }, list), null);
  assert.throws(() => checkOrder(target, "gone/one", list), /not an order of/);
  byRepo(list, "/play/app").orders = [{ order: "app/one" }];
  assert.throws(() => checkOrder(target, "app/one", list), /two repositories/);
});

test("records are old only when the last read failed and the good one is past the limit", () => {
  assert.equal(isOld("stale", 0, STALE_AFTER), true);
  assert.equal(isOld("stale", 0, STALE_AFTER - 1), false);
  assert.equal(isOld("ready", 0, STALE_AFTER), false);
});

test("a selected workspace shows its project, or else its folder", () => {
  const registered = { repo: "/work/app", registered: true };
  const local = { name: "notes", machine: null };
  assert.deepEqual(followed(registered, local, "/work/app/src", null), { project: "/work/app", outside: null });
  assert.deepEqual(followed(null, local, "/work/site/src", "/work/site"),
    { project: "/work/site", outside: { path: "/work/site", git: true } });
  assert.deepEqual(followed(null, local, "/tmp/notes", null),
    { project: "/tmp/notes", outside: { path: "/tmp/notes", git: false } });
});

test("a workspace on another machine shows as that, also with the path of a local project", () => {
  const view = followed(null, { name: "api", machine: "server" }, "/work/app", null);
  assert.deepEqual(view.outside, { path: "server:/work/app", git: false, machine: "server", name: "api" });
  assert.equal(outsideOf(view, [{ repo: "/work/app", registered: true }]), view.outside);
});

test("a folder with no factory shows until another project is picked or it is onboarded", () => {
  const view = followed(null, { machine: null }, "/work/site", "/work/site");
  assert.equal(outsideOf(view, []), view.outside);
  assert.equal(outsideOf(view, [{ repo: "/work/site", registered: false }]), view.outside);
  assert.equal(outsideOf(view, [{ repo: "/work/site", registered: true }]), null);
  assert.equal(outsideOf({ ...view, project: "all" }, []), null);
  assert.equal(outsideOf({ project: "/work/app" }, []), null);
});

test("a picked project finds its open workspace, the selected one first", () => {
  const list = [{ repo: "/work/app", name: "app" }, { repo: "/work/site", name: "site" }];
  const spaces = [
    { id: "a", folder: "/home", machine: null },
    { id: "b", folder: "/work/app", machine: null },
    { id: "c", folder: "/home", machine: null, active: true },
    { id: "d", folder: "/work/app", machine: "server" },
  ];
  const cwd = { c: "/work/app/src" };
  assert.equal(spaceOf("/work/app", spaces, list, (s) => cwd[s.id] ?? s.folder).id, "c");
  assert.equal(spaceOf("/work/app", spaces, list, (s) => s.folder).id, "b");
  assert.equal(spaceOf("/work/site", spaces, list, (s) => s.folder), null);
  assert.equal(spaceOf("all", spaces, list, (s) => s.folder), null);
});
