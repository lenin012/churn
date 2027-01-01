// Churn trees in folders, to be run as releases or as other checkouts.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mainOf, runtimeDir, writeSelection } from "../src/release-state.ts";
import { git } from "./env.ts";

const source = fileURLToPath(new URL("../../../", import.meta.url));

/** What a tree's `main.ts` records of each run of its own code. */
export interface Ran {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
}

const ranFile = (tree: string) => join(tree, "ran.jsonl");
export const ran = (tree: string): Ran[] =>
  readFileSync(ranFile(tree), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));

/** Changes the text that `--help` shows for the tree. */
export function mark(tree: string, marker: string) {
  const main = mainOf(tree);
  const text = readFileSync(main, "utf8");
  const marked = text.replace(/const usage = `usage:.*\n/, () => `const usage = \`usage: ${marker}\n`);
  assert.notEqual(marked, text);
  writeFileSync(main, marked);
}

function copyChurn(tree: string) {
  for (const part of ["packages/cli/src", "packages/cli/assets", "packages/cli/package.json", "skills", ".nvmrc"]) {
    cpSync(join(source, part), join(tree, part), { recursive: true });
  }
}

/** Writes the files into the Git checkout `tree` and commits all that changed. Returns the commit. */
export function commit(tree: string, files: Record<string, string> = {}): string {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(tree, name)), { recursive: true });
    writeFileSync(join(tree, name), text);
  }
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "--allow-empty", "-m", "change");
  return git(tree, "rev-parse", "HEAD");
}

/**
 * What `npm ci` runs to link this repository's dependencies. With `ownLoader`, `@churn/definition` is the tree's own
 * copy, which one link to all of `node_modules` would not give.
 */
export function postinstall(ownLoader = false): string {
  const modules = join(source, "node_modules");
  if (!ownLoader) return `rm -rf node_modules && ln -s '${modules}' node_modules`;
  return [
    "rm -rf node_modules",
    "mkdir -p node_modules/@churn",
    `for entry in '${modules}'/*; do [ "\${entry##*/}" = @churn ] || ln -s "$entry" node_modules/; done`,
    `for entry in '${modules}'/@churn/*; do [ "\${entry##*/}" = definition ] || ln -s "$entry" node_modules/@churn/; done`,
    "ln -s ../../packages/definition node_modules/@churn/definition",
  ].join(" && ");
}

/**
 * A Git main checkout of Churn with the factory in `files`, as a source of releases. It has no dependencies: `npm ci`
 * links this repository's. With `ownLoader` it also holds `packages/definition`, so that it can read what this
 * repository cannot.
 */
export function sourceRepo(tree: string, files: Record<string, string>, { ownLoader = false } = {}): string {
  copyChurn(tree);
  if (ownLoader) {
    for (const part of ["src", "schemas", "package.json"]) {
      const path = join("packages/definition", part);
      cpSync(join(source, path), join(tree, path), { recursive: true });
    }
  }
  git(tree, "init", "-q", "-b", "main");
  git(tree, "config", "user.name", "test");
  git(tree, "config", "user.email", "test@example.invalid");
  git(tree, "config", "commit.gpgsign", "false");
  const scripts = { postinstall: postinstall(ownLoader) };
  const manifest = { name: "fixture", version: "1.0.0" };
  commit(tree, {
    ...files,
    "package.json": JSON.stringify({ ...manifest, private: true, scripts }),
    "package-lock.json": JSON.stringify({ ...manifest, lockfileVersion: 3, requires: true, packages: { "": manifest } }),
    // With no slash, because a slash does not match a symlink.
    ".gitignore": "node_modules\n",
  });
  return tree;
}

/**
 * A commit of a source with its own loader, whose loader accepts one key that this repository's does not, and whose
 * factory uses it.
 */
export function extend(tree: string, files: Record<string, string> = {}): string {
  const path = "packages/definition/schemas/x-churn.schema.json";
  const schema = JSON.parse(readFileSync(join(tree, path), "utf8"));
  schema.$defs.factory.properties.newKey = { type: "boolean" };
  const yaml = readFileSync(join(tree, ".factory/factory.yaml"), "utf8");
  const changed = yaml.replace("x-churn:\n", "x-churn:\n  newKey: true\n");
  assert.notEqual(changed, yaml);
  return commit(tree, { [path]: JSON.stringify(schema, null, 2), ".factory/factory.yaml": changed, ...files });
}

export function churnTree(tree: string, marker: string): string {
  copyChurn(tree);
  symlinkSync(join(source, "node_modules"), join(tree, "node_modules"));
  mark(tree, marker);

  const main = mainOf(tree);
  const text = readFileSync(main, "utf8");
  const entries = [...text.matchAll(/^[ \t]*enterDriverMcp\(\s*top\s*,\s*process\.argv\.slice\(2\)\s*\);[ \t]*\n/gm)];
  assert.equal(entries.length, 1, `${main} must enter the release guard exactly once at startup`);
  const after = entries[0]!.index + entries[0]![0].length;
  const record = `  appendFileSync(${JSON.stringify(ranFile(tree))}, JSON.stringify({
    argv: process.argv.slice(2), cwd: process.cwd(),
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(CHURN_|HC_SESSION$)/.test(name))),
  }) + "\\n");\n`;
  writeFileSync(main, `import { appendFileSync } from "node:fs";\n${text.slice(0, after)}${record}${text.slice(after)}`);
  return tree;
}

/**
 * Selects the release `id` of the state folder `top`, whether or not its tree is there. An update from it needs its
 * `schema`.
 */
export function select(top: string, id: string, from = source, schema: string[] = []) {
  const release = { id, commit: `commit-of-${id}`, takenAt: new Date().toISOString(), schema };
  return writeSelection(top, { version: 1, source: from, current: release, previous: null, backup: null });
}

/** Builds the release `id` and selects it. Returns its folder. */
export async function pin(top: string, id: string, marker: string): Promise<string> {
  const tree = churnTree(runtimeDir(top, id), marker);
  await select(top, id);
  return tree;
}
