// One-off proof that splitting db.ts into db/ moved declarations and changed nothing else. See README.md.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const INDEX = "packages/cli/src/db.ts";
const FOLDER = "packages/cli/src/db/";
const DOCS = "docs/refactors/db-split/";
const FIXTURE = "packages/cli/test/integration/release-update.test.ts";
const LIMIT = 40_000;

const isModule = (path) => path.startsWith(FOLDER) && path.endsWith(".ts") && !path.slice(FOLDER.length).includes("/");
const shortName = (path) => path.slice(FOLDER.length);

/** Splits a file into blocks at column 0. A comment belongs to the declaration below it. */
function blocksOf(path, text, problems) {
  const lines = text.split("\n");
  let at = 0;
  while (lines[at]?.startsWith("//")) at++;
  // Leading comments are the file's header only when a blank line or an import ends them.
  if (at > 0 && !(lines[at] === undefined || lines[at] === "" || lines[at].startsWith("import "))) at = 0;
  const blocks = [];
  let open;
  for (const line of lines.slice(at)) {
    const comment = /^(\/\/|\/\*)/.test(line);
    const start = /^(import|export|const|function|async function|class|interface|type)\b/.test(line);
    if (comment && !open?.commentOnly) blocks.push((open = { lines: [line], commentOnly: true }));
    else if (start && !open?.commentOnly) blocks.push((open = { lines: [line], commentOnly: false }));
    else if (open) {
      open.lines.push(line);
      if (start) open.commentOnly = false;
    } else if (line !== "") problems.push(`${path}: text in no block: ${line}`);
  }
  return blocks.map((block) => {
    if (block.commentOnly) problems.push(`${path}: text in no block: ${block.lines[0]}`);
    while (block.lines.at(-1) === "") block.lines.pop();
    return block.lines;
  });
}

const namesIn = (list) =>
  list.split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
    const [, type, name, alias] = /^(type\s+)?(\w+)(?:\s+as\s+(\w+))?$/.exec(part) ?? [undefined, undefined, part];
    return { name, type: Boolean(type), alias };
  });

/** The declarations, imports and re-exports of one file. */
function parse(path, text, problems) {
  const file = { path, text, declarations: [], imports: [], exports: [], others: [] };
  for (const lines of blocksOf(path, text, problems)) {
    const first = lines.findIndex((line) => /^(import|export|const|function|async function|class|interface|type)\b/.test(line));
    if (first < 0) continue;
    const code = lines.slice(first).join("\n");
    const declared = /^(export )?(?:async )?(const|function|class|interface|type) (\w+)/.exec(code);
    const imported = /^import (type )?([^"]*?) from "([^"]+)";$/.exec(code);
    const exported = /^export (type )?\{([^}]*)\} from "([^"]+)";$/.exec(code);
    if (declared) {
      const [, exportedToo, kind, name] = declared;
      const same = [...lines.slice(0, first), code.replace(/^export /, "")].join("\n");
      file.declarations.push({ name, type: kind === "interface" || kind === "type", exported: Boolean(exportedToo), same });
    } else if (imported) {
      const [, type, clause, from] = imported;
      const braces = /^\{([^}]*)\}$/.exec(clause.trim());
      if (!braces) file.others.push(`default or namespace import: ${code}`);
      else for (const entry of namesIn(braces[1])) file.imports.push({ ...entry, type: entry.type || Boolean(type), from });
    } else if (exported) {
      const [, type, list, from] = exported;
      for (const entry of namesIn(list)) file.exports.push({ ...entry, type: entry.type || Boolean(type), from });
    } else file.others.push(`extra statement: ${lines[first]}`);
  }
  return file;
}

/** The code without comments and quoted strings, to find the names that it uses. */
const codeOf = (file) =>
  file.text
    .replace(/^import [^"]*"[^"]*";$/gm, "")
    .replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\/\/.*|\/\*[\s\S]*?\*\//g, (_, string) => (string ? '""' : ""));
const uses = (code, name) => new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.)${name}(?![\\w$])`).test(code);

/** Compares two maps of path to text and returns every problem. */
function compare(base, candidate, partial) {
  const problems = [];
  const before = parse(INDEX, base.get(INDEX) ?? "", problems);
  const index = parse(INDEX, candidate.get(INDEX) ?? "", problems);
  const modules = new Map(
    [...candidate.keys()].filter(isModule).sort().map((path) => [shortName(path), parse(path, candidate.get(path), problems)]),
  );
  const files = [index, ...modules.values()];
  const key = (declaration) => `${declaration.type ? "type " : ""}${declaration.name}`;

  // 1 and 2: each declaration is there once, unchanged.
  const found = Map.groupBy(files.flatMap((file) => file.declarations.map((d) => ({ ...d, path: file.path }))), key);
  for (const old of before.declarations) {
    let copies = found.get(key(old)) ?? [];
    found.delete(key(old));
    for (const copy of copies) {
      if (copy.same !== old.same) {
        const what = old.name === "migrations" ? "the migrations are altered" : `declaration ${old.name} is altered`;
        problems.push(`${copy.path}: ${what}`);
      }
    }
    if (old.name === "migrations") {
      const home = `${FOLDER}migrations.ts`;
      if (partial && copies.some((c) => c.path === home)) copies = copies.filter((c) => c.path !== INDEX);
      if (copies.some((c) => c.path !== home) && !(partial && copies.every((c) => c.path === INDEX))) {
        problems.push(`migrations must be only in ${home}`);
      }
    }
    if (copies.length === 0) problems.push(`missing declaration: ${old.name}`);
    if (copies.length > 1) problems.push(`duplicate declaration: ${old.name} in ${copies.map((c) => c.path).join(", ")}`);
  }
  for (const [name, copies] of found) problems.push(`${copies[0].path}: extra declaration: ${name}`);
  for (const file of files) problems.push(...file.others.map((other) => `${file.path}: ${other}`));

  // 3: the index exports what it exported before.
  const exported = [
    ...index.declarations.filter((d) => d.exported),
    ...index.exports.map((entry) => {
      const module = modules.get(entry.from.replace("./db/", ""));
      if (entry.alias) problems.push(`${INDEX}: alias: ${entry.name} as ${entry.alias}`);
      if (!entry.from.startsWith("./db/") || !module?.declarations.some((d) => d.name === entry.name && d.exported)) {
        problems.push(`${INDEX}: ${entry.from} does not declare and export ${entry.name}`);
      }
      return { ...entry, name: entry.alias ?? entry.name };
    }),
  ];
  const wanted = before.declarations.filter((d) => d.exported);
  for (const old of wanted) {
    const now = exported.filter((e) => e.name === old.name);
    if (now.length !== 1) problems.push(`index export ${now.length ? "repeated" : "lost"}: ${old.name}`);
    else if (now[0].type !== old.type) problems.push(`index export changed between type and value: ${old.name}`);
  }
  for (const e of exported) {
    if (!wanted.some((old) => old.name === e.name)) problems.push(`index export added: ${e.name}`);
  }

  // 4 and 5: what each subject module imports.
  const external = before.imports.map((i) => ({ ...i, from: i.from.replace(/^\.\//, "../") }));
  for (const file of modules.values()) {
    const at = file.path;
    const code = codeOf(file);
    for (const entry of file.exports) problems.push(`${at}: re-export of ${entry.name}`);
    for (const entry of file.imports) {
      const { name, from, type, alias } = entry;
      if (alias) problems.push(`${at}: alias: ${name} as ${alias}`);
      if (from === "../db.ts") problems.push(`${at}: imports the index for ${name}`);
      else if (from.startsWith("./")) {
        if (!modules.get(from.slice(2))?.declarations.some((d) => d.name === name && d.exported)) {
          problems.push(`${at}: wrong module: ${from} does not declare and export ${name}`);
        }
      } else if (!external.some((e) => e.name === name && e.from === from && e.type === type)) {
        problems.push(`${at}: the baseline did not import ${type ? "type " : ""}${name} from ${from}`);
      }
      if (!uses(code, alias ?? name)) problems.push(`${at}: unused import: ${name}`);
    }
    for (const name of ["Event", "Request"]) {
      const bound = [...file.declarations, ...file.imports].some((d) => (d.alias ?? d.name) === name);
      if (uses(code, name) && !bound) problems.push(`${at}: uses ${name} without declaring or importing it`);
    }
  }

  // 6: the finished shape.
  if (!partial) {
    if (index.declarations.length || index.imports.length) problems.push(`${INDEX}: still declares or imports`);
    const used = new Set([
      ...index.exports.map((e) => `${e.from.replace("./db/", "")} ${e.name}`),
      ...[...modules.values()].flatMap((file) => file.imports.map((i) => `${i.from.replace("./", "")} ${i.name}`)),
    ]);
    const map = new Map(
      [...(candidate.get(`${DOCS}README.md`) ?? "").matchAll(/^- `([\w-]+\.ts)`: (.*)$/gm)]
        .map(([, file, list]) => [file, new Set([...list.matchAll(/`(\w+)`/g)].map((match) => match[1]))]),
    );
    for (const [short, file] of modules) {
      if (Buffer.byteLength(file.text) >= LIMIT) problems.push(`${file.path}: not under ${LIMIT} bytes`);
      for (const { name, exported } of file.declarations) {
        if (exported && !used.has(`${short} ${name}`)) problems.push(`${file.path}: needless export: ${name}`);
        if (!map.get(short)?.has(name)) problems.push(`README map lacks ${name} under ${short}`);
      }
    }
  }

  // 7: nothing else changed.
  for (const path of new Set([...base.keys(), ...candidate.keys()])) {
    if (base.get(path) === candidate.get(path) && !(path === FIXTURE && !partial)) continue;
    if (path === INDEX || isModule(path) || path.startsWith(DOCS)) continue;
    if (path === "AGENTS.md" || path === "docs/rules-catalogue.md") continue;
    if (path !== FIXTURE) problems.push(`changed path outside the split: ${path}`);
    else if (candidate.get(path) !== base.get(path)?.replaceAll(INDEX, `${FOLDER}migrations.ts`)) {
      problems.push(`${FIXTURE}: differs by more than the migration path`);
    }
  }

  return { problems, declarations: before.declarations.length, modules };
}

function selfTest() {
  const header = "// Test.\n";
  const migrations = 'export const migrations = [\n  "CREATE TABLE a (x TEXT)",\n];\n';
  const db = "export type Db = object;\n";
  const now = "const now = () => new Date().toISOString();\n";
  const read = '/** Reads. */\nexport function read(db: Db) {\n  return [db, "SELECT 1", now(), randomUUID()];\n}\n';
  const fixture = `readFileSync("${INDEX}");\nassert.equal(1, 1);\n`;
  const base = new Map([
    [INDEX, `${header}import { randomUUID } from "node:crypto";\n\n${migrations}\n${db}\n${now}\n${read}`],
    [FIXTURE, fixture],
  ]);
  const indexText =
    `${header}export { type Db } from "./db/connection.ts";\nexport { migrations } from "./db/migrations.ts";\n` +
    'export { read } from "./db/reads.ts";\n';
  const imports =
    'import { randomUUID } from "node:crypto";\nimport { type Db, now } from "./connection.ts";\n';
  const good = new Map([
    [INDEX, indexText],
    [`${FOLDER}connection.ts`, `${header}\n${db}\nexport ${now}`],
    [`${FOLDER}migrations.ts`, `${header}\n${migrations}`],
    [`${FOLDER}reads.ts`, `${header}${imports}\n${read}`],
    [`${DOCS}README.md`, "- `connection.ts`: `Db`, `now`\n- `migrations.ts`: `migrations`\n- `reads.ts`: `read`\n"],
    [FIXTURE, fixture.replace(INDEX, `${FOLDER}migrations.ts`)],
  ]);
  assert.deepEqual(compare(base, good, false).problems, []);

  const edit = (path, from, to) => (files) => {
    assert.ok(files.get(path).includes(from), `self-test: ${from} is not in ${path}`);
    files.set(path, files.get(path).replace(from, to));
  };
  const reads = `${FOLDER}reads.ts`;
  const cases = [
    ["altered query", edit(reads, "SELECT 1", "SELECT 2"), "declaration read is altered"],
    ["missing declaration", edit(`${FOLDER}connection.ts`, `export ${now}`, ""), "missing declaration: now"],
    ["duplicate declaration", edit(reads, read, `${read}\n${now}`), "duplicate declaration: now"],
    ["import from the wrong module", edit(reads, "./connection.ts", "./migrations.ts"), "wrong module"],
    ["alias", edit(reads, "now }", "now as clock }"), "alias: now as clock"],
    ["subject imports the index", edit(reads, "./connection.ts", "../db.ts"), "imports the index"],
    ["lost index export", edit(INDEX, 'export { read } from "./db/reads.ts";\n', ""), "index export lost: read"],
    ["altered migration", edit(`${FOLDER}migrations.ts`, "x TEXT", "y TEXT"), "the migrations are altered"],
    ["extra statement", edit(reads, read, `${read}\nconst extra = 1;\n`), "extra declaration: extra"],
    ["changed caller", (files) => files.set("packages/cli/src/start.ts", "changed\n"), "changed path outside the split"],
    ["changed assertion", edit(FIXTURE, "1, 1", "1, 2"), "differs by more than the migration path"],
  ];
  for (const [name, change, message] of cases) {
    const files = new Map(good);
    change(files);
    const { problems } = compare(base, files, false);
    assert.ok(problems.some((p) => p.includes(message)), `self-test: ${name} passed or said something else: ${problems}`);
    console.log(`rejects ${name}: ${message}`);
  }
  console.log("self-test passed");
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const lines = (text) => text.split("\n").filter(Boolean);

function run(args) {
  const partial = args.includes("--partial");
  const commits = args.filter((arg) => !arg.startsWith("--"));
  if (commits.length !== 2) throw new Error("usage: sameness.mjs [--partial] <baseline> <candidate> | --self-test");
  const [base, candidate] = commits.map((commit) => git("rev-parse", "--verify", `${commit}^{commit}`).trim());
  // A status and a path on each line.
  const changed = lines(git("diff", "--name-status", "--no-renames", base, candidate)).map((line) => line.split("\t")[1]);
  const read = (commit) => {
    const there = new Set(lines(git("ls-tree", "-r", "--name-only", commit)));
    const paths = [...changed, INDEX, FIXTURE, `${DOCS}README.md`, ...[...there].filter(isModule)];
    return new Map(paths.filter((path) => there.has(path)).map((path) => [path, git("show", `${commit}:${path}`)]));
  };
  const result = compare(read(base), read(candidate), partial);
  if (result.problems.length) {
    console.error(result.problems.join("\n"));
    process.exitCode = 1;
    return;
  }
  console.log(`baseline ${base}\ncandidate ${candidate}\n${result.declarations} declarations`);
  for (const [name, file] of result.modules) console.log(`${name}: ${Buffer.byteLength(file.text)} bytes`);
}

if (process.argv[2] === "--self-test") selfTest();
else run(process.argv.slice(2));
