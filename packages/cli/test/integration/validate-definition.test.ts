import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderStarter } from "../../src/onboard-starter.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-validate-")));
for (const name of Object.keys(process.env)) if (/^(GIT_|HC_|SF_|XDG_|CHURN_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  HOME: join(root, "h"),
  HC_SESSION: `sfs${randomBytes(3).toString("hex")}`,
  CHURN_STATE_DIR: join(root, "state"),
  CHURN_CONFIG_DIR: join(root, "config"),
});
mkdirSync(process.env.HOME!);
after(() => rmSync(root, { recursive: true, force: true }));

const cli = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const files = await renderStarter({ id: "t", account: "personal", owner: "o", name: "n", target: "main" });

/** The starter in a folder that is no Git repository, with `change` applied. */
function factory(name: string, change: Record<string, string | undefined> = {}) {
  const dir = join(root, name);
  for (const [path, text] of Object.entries({ ...files, ...change })) {
    if (text === undefined) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Every entry under `dir`, with the text of each file. */
const snapshot = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [path, entry.isFile() ? readFileSync(path, "utf8") : ""];
    })
    .sort();

/** Runs the command in `dir`, and asserts that it left `dir`, the home, the state and the config alone. */
function validate(dir: string, ...args: string[]) {
  const before = snapshot(dir);
  const result = spawnSync(process.execPath, [cli, "validate-definition", ...args], { cwd: dir, encoding: "utf8" });
  assert.deepEqual(snapshot(dir), before);
  assert.deepEqual(readdirSync(process.env.HOME!), []);
  assert.ok(!existsSync(process.env.CHURN_STATE_DIR!) && !existsSync(process.env.CHURN_CONFIG_DIR!));
  return result;
}

test("a valid definition outside a Git repository passes", () => {
  const result = validate(factory("valid"));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "The factory definition is valid.\n");
});

test("a missing prompt and an unknown role fail with the file and path", () => {
  const prompt = validate(factory("prompt", { ".factory/stages/plan.md": undefined }));
  assert.equal(prompt.status, 1, prompt.stderr);
  assert.ok(
    prompt.stdout.includes(".factory/factory.yaml/blueprint/stages/plan/prompt/file: stages/plan.md does not exist\n"),
    prompt.stdout,
  );
  assert.doesNotMatch(prompt.stdout, /is valid/);

  const yaml = files[".factory/factory.yaml"]!.replaceAll("worker: planner", "worker: nobody");
  const role = validate(factory("role", { ".factory/factory.yaml": yaml }));
  assert.equal(role.status, 1, role.stderr);
  assert.ok(
    role.stdout.includes(".factory/factory.yaml/blueprint/stages/plan/worker: workers/nobody/worker.md does not exist\n"),
    role.stdout,
  );
});

test("a folder with no .factory is an error", () => {
  const dir = factory("empty", Object.fromEntries(Object.keys(files).map((path) => [path, undefined])));
  const result = validate(dir);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, ".factory/factory.yaml: factory.yaml does not exist\n");
});

test("arguments and flags are refused", () => {
  const dir = factory("arguments");
  for (const args of [["other"], ["--json"]]) {
    const result = validate(dir, ...args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /^usage:$/m);
  }
});
