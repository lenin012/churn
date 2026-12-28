// The tests of each package by layer: `test/unit`, `test/rules` and `test/integration`. Run from the repository root.
import { spawnSync } from "node:child_process";
import { existsSync, globSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";

const LAYERS = ["unit", "rules", "integration"];
const TEST_NAME = /\.test\.(ts|mts|cts|tsx|js|mjs|cjs|jsx)$/;
const PLACED = new RegExp(`^packages/[^/]+/test/(${LAYERS.join("|")})/.+\\.test\\.ts$`);
const usage = `usage:
  test-layers.mjs run <${LAYERS.join("|")}>
  test-layers.mjs files <layer> <path>...
  test-layers.mjs placement`;

function refuse(message) {
  console.error(message);
  process.exit(1);
}

/** Whether the tests of the package passed. */
function test(dir, args) {
  // With it, a run that a test starts reports to that test's runner and not here.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  console.log(`> ${dir}`);
  return spawnSync(process.execPath, ["--import", "tsx", "--test", ...args], { cwd: dir, env, stdio: "inherit" }).status === 0;
}

function run(layer) {
  const pattern = `test/${layer}/**/*.test.ts`;
  const packages = readdirSync("packages").sort().map((name) => `packages/${name}`)
    .filter((dir) => existsSync(join(dir, "package.json")) && globSync(pattern, { cwd: dir }).length);
  if (!packages.length) console.log(`no ${layer} test, so the layer passes`);
  const failed = packages.filter((dir) => !test(dir, [pattern]));
  if (failed.length) refuse(`the ${layer} tests failed in ${failed.join(", ")}`);
}

function files(layer, paths) {
  const outside = paths.filter((path) =>
    posix.normalize(path) !== path || PLACED.exec(path)?.[1] !== layer);
  if (outside.length) refuse(`not ${layer} tests: ${outside.map((path) => JSON.stringify(path)).join(", ")}`);
  const packages = new Map();
  for (const path of [...paths].sort()) {
    const [top, name, ...rest] = path.split("/");
    const dir = `${top}/${name}`;
    packages.set(dir, [...(packages.get(dir) ?? []), rest.join("/")]);
  }
  for (const [dir, own] of packages) {
    if (!test(dir, ["--test-concurrency=3", "--test-reporter=dot", ...own])) refuse(`the ${layer} tests failed in ${dir}`);
  }
}

/** Every file under `dir` with the name of a test, but for dependencies. */
function testFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : testFiles(path);
    return TEST_NAME.test(entry.name) ? [path] : [];
  });
}

function placement() {
  const misplaced = testFiles("packages").filter((path) => !PLACED.test(path)).sort();
  if (misplaced.length) {
    refuse(`a test is a .test.ts file in test/${LAYERS.join(", test/")} of its package:\n${misplaced.join("\n")}`);
  }
}

const [command, layer, ...paths] = process.argv.slice(2);
if (command === "run" && LAYERS.includes(layer) && !paths.length) run(layer);
else if (command === "files" && LAYERS.includes(layer) && paths.length) files(layer, paths);
else if (command === "placement" && !layer) placement();
else refuse(usage);
