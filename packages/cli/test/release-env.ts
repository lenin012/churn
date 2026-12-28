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
 * A Git main checkout of Churn with the factory in `files`, as a source of releases. It has no dependencies: `npm ci`
 * links this repository's.
 */
export function sourceRepo(tree: string, files: Record<string, string>): string {
  copyChurn(tree);
  git(tree, "init", "-q", "-b", "main");
  git(tree, "config", "user.name", "test");
  git(tree, "config", "user.email", "test@example.invalid");
  git(tree, "config", "commit.gpgsign", "false");
  const modules = join(source, "node_modules");
  const scripts = { postinstall: `rm -rf node_modules && ln -s '${modules}' node_modules` };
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

export function churnTree(tree: string, marker: string): string {
  copyChurn(tree);
  symlinkSync(join(source, "node_modules"), join(tree, "node_modules"));
  mark(tree, marker);

  const main = mainOf(tree);
  const dispatched = "  enter(resolve(statePaths(process.env).top));\n";
  const text = readFileSync(main, "utf8");
  assert.ok(text.includes(dispatched));
  const record = `  appendFileSync(${JSON.stringify(ranFile(tree))}, JSON.stringify({
    argv: process.argv.slice(2), cwd: process.cwd(),
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(CHURN_|HC_SESSION$)/.test(name))),
  }) + "\\n");\n`;
  writeFileSync(main, `import { appendFileSync } from "node:fs";\n${text.replace(dispatched, () => dispatched + record)}`);
  return tree;
}

/** Selects the release `id` of the state folder `top`, whether or not its tree is there. */
export function select(top: string, id: string) {
  const release = { id, commit: `commit-of-${id}`, takenAt: new Date().toISOString(), schema: [] };
  return writeSelection(top, { version: 1, source, current: release, previous: null, backup: null });
}

/** Builds the release `id` and selects it. Returns its folder. */
export async function pin(top: string, id: string, marker: string): Promise<string> {
  const tree = churnTree(runtimeDir(top, id), marker);
  await select(top, id);
  return tree;
}
