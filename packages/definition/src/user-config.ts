import { accessSync, constants, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isMap, isSeq, parseDocument } from "yaml";
import type { FactoryId, Problem, Side, UserConfig } from "@churn/contracts";
import { commitSource, directorySource, type Source } from "./sources.ts";
import { parseFile } from "./parse.ts";
import { pointer, schemaProblems } from "./schemas.ts";

/** `base` is what a relative path starts from; without it, the working directory. */
const expand = (path: string, base = "") => resolve(base, path.replace(/^~(?=$|\/)/, homedir()));

const protectedNames = ["HC_SESSION", "PATH", "HOME"];

/** Whether `entry`, a name or a prefix that ends in `*`, would drop a variable that a session cannot do without. */
function dropsProtected(entry: string): boolean {
  if (!entry.endsWith("*")) return protectedNames.includes(entry) || entry.startsWith("CHURN_");
  const prefix = entry.slice(0, -1);
  return protectedNames.some((name) => name.startsWith(prefix)) || "CHURN_".startsWith(prefix) || prefix.startsWith("CHURN_");
}

/** Variables of the login, the route and the factory, which `driver.env` must not set. `CHURN_DRIVER_*` are settings. */
const reservedEnv = new RegExp(
  "^(ANTHROPIC_.*|HC_SESSION|PATH|HOME|CHURN_(?!DRIVER_).*|CLAUDE_CONFIG_DIR" +
    "|CLAUDE_CODE_(OAUTH_|USE_|SKIP_|API_KEY_|PROVIDER_).*" +
    "|CLAUDE_CODE_(SIMPLE|SIMPLE_SYSTEM_PROMPT|SAFE_MODE|PROCESS_WRAPPER))$",
);

// Setting keys are compared in lower case with letters only, so that another spelling is no way around.
const reservedTopSetting = /model|fastmode|^agent$|outputstyle|systemprompt|^claudemd$|^env$|helper|auth|login|signin|idp|provider|gateway|wrapper|credentialexport|disableallhooks|managedhooksonly/;
// Deeper down only whole keys: the pattern above would refuse the hook event `PostModelSwitch` and plugin names.
const reservedSettings = ["model", "env", "outputstyle", "systemprompt", "appendsystemprompt", "apikeyhelper", "disableallhooks"];

/** The path of the first key of `value` that Churn keeps for itself, without any value. */
function reservedSetting(value: unknown, at: string[] = []): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  for (const [key, inner] of Object.entries(value)) {
    const word = key.toLowerCase().replace(/[^a-z]/g, "");
    const path = [...at, key];
    if (!Array.isArray(value) && (reservedSettings.includes(word) || (at.length === 0 && reservedTopSetting.test(word)))) {
      return pointer(...path);
    }
    const found = reservedSetting(inner, path);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** What the schema cannot say. A message names a key or a pattern, never a value. */
function checkReserved(raw: any, path: string): void {
  for (const [name, account] of Object.entries<any>(raw.accounts ?? {})) {
    const entry = account.dropEnv?.find(dropsProtected);
    if (entry !== undefined) {
      throw new Error(`${path}: ${pointer("accounts", name, "dropEnv")} "${entry}" would drop a variable that a session needs`);
    }
  }
  const variable = Object.keys(raw.driver?.env ?? {}).find((name) => reservedEnv.test(name));
  if (variable !== undefined) throw new Error(`${path}: /driver/env ${variable} is not the owner's to set`);
  const setting = reservedSetting(raw.driver?.settings);
  if (setting !== undefined) throw new Error(`${path}: /driver/settings${setting} is not the owner's to set`);
}

const serverName = /^[A-Za-z0-9-]+(_[A-Za-z0-9-]+)*$/;
const serverFields = ["command", "args", "env", "url", "headers", "tools"];

/** A problem of a project's driver resources, by project, entry and field. */
function driverError(raw: any, path: string, at: string, message: string): Error {
  const project = raw.factories[Number(at.split("/")[2])]?.path;
  const named = typeof project === "string" ? ` (project ${JSON.stringify(expand(project))})` : "";
  return new Error(`${path}: ${at}${named} ${message}`);
}

/**
 * `at`, a pointer below `/factories/<n>/driver`, cut at the first part that is not known. A misplaced token can become
 * a key, so no `env` or `headers` key and no unknown key is shown.
 */
function knownPointer(at: string): string {
  const parts = at.split("/").slice(1);
  const [, , , section, name, field, index] = parts;
  let length = 3;
  if (section === "skills") length = /^\d+$/.test(name ?? "") ? 5 : 4;
  if (section === "mcpServers") {
    length = 4;
    if (serverName.test(name ?? "")) {
      length = 5;
      if (serverFields.includes(field!)) {
        length = (field === "args" || field === "tools") && /^\d+$/.test(index ?? "") ? 7 : 6;
      }
    }
  }
  return pointer(...parts.slice(0, length));
}

/** What the schema cannot say about a project's driver resources. `base` is the folder of `config.yaml`. */
function checkDriverResources(raw: any, path: string): void {
  for (const [n, { driver }] of (raw.factories ?? []).entries()) {
    const refuse = (message: string, ...at: (string | number)[]) =>
      driverError(raw, path, pointer("factories", n, "driver", ...at), message);
    if (driver?.mcpServers?.churn !== undefined) throw refuse("is a reserved server name", "mcpServers", "churn");
    const names = new Set<string>();
    for (const [i, skill] of (driver?.skills ?? []).entries()) {
      const folder = expand(skill, dirname(path));
      let readable = false;
      try {
        const file = join(folder, "SKILL.md");
        accessSync(file, constants.R_OK);
        readable = statSync(file).isFile();
      } catch {
        // The filesystem error names the path.
      }
      if (!readable) throw refuse("has no readable SKILL.md", "skills", i);
      const name = basename(folder).toLowerCase();
      if (names.has(name)) throw refuse("has the same folder name as another skill of this project", "skills", i);
      names.add(name);
    }
  }
}

/** Not `parseYaml`, whose message and warnings quote the text, which can hold a credential. */
function parseConfig(text: string, path: string): Record<string, any> {
  const document = parseDocument(text, { logLevel: "error" });
  const [error] = document.errors;
  if (error !== undefined) {
    const { line, col } = error.linePos![0];
    throw new Error(`${path}: not valid YAML at line ${line}, column ${col} (${error.code})`);
  }
  let data: unknown;
  try {
    data = document.toJS() ?? {};
  } catch {
    throw new Error(`${path}: not valid YAML: an alias cannot be resolved`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error("the document must be a mapping");
  return data as Record<string, any>;
}

async function readText(path: string): Promise<string> {
  return readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
}

function toUserConfig(text: string, path: string): UserConfig {
  const raw = parseConfig(text, path);
  const [problem] = schemaProblems("user-config.schema.json", raw, path);
  if (problem !== undefined) {
    if (/^\/factories\/\d+\/driver(\/|$)/.test(problem.path)) {
      throw driverError(raw, path, knownPointer(problem.path), problem.message);
    }
    throw new Error(`${path}: ${problem.path || "/"} ${problem.message}`);
  }
  checkReserved(raw, path);
  checkDriverResources(raw, path);
  const slowPercent = raw.allowance?.claude?.slowPercent ?? 80;
  const holdPercent = raw.allowance?.claude?.holdPercent ?? 95;
  if (slowPercent >= holdPercent) {
    throw new Error(`${path}: /allowance/claude slowPercent ${slowPercent} must be below holdPercent ${holdPercent}`);
  }
  return {
    ...(raw.side === undefined ? {} : { side: raw.side }),
    maxWorkers:raw.maxWorkers ?? 3,
    allowance: { claude: { slowPercent, holdPercent } },
    factories: (raw.factories ?? []).map((f: any) => ({
      path: expand(f.path),
      ...(f.home === undefined ? {} : { home: { path: expand(f.home.path), commit: f.home.commit } }),
      ...(f.driver === undefined ? {} : { driver: driverResources(f.driver, dirname(path)) }),
    })),
    trees: (raw.trees ?? []).map((t: any) => ({ path: expand(t.path), accounts: t.accounts })),
    accounts: Object.fromEntries(
      Object.entries<any>(raw.accounts ?? {}).map(([name, a]) => [
        name,
        {
          env: a.env ?? {},
          secretEnv: a.secretEnv ?? {},
          ...(a.piSignInDir === undefined ? {} : { piSignInDir: expand(a.piSignInDir) }),
          ...(a.piModels === undefined ? {} : { piModels: a.piModels }),
          ...(a.dropEnv === undefined ? {} : { dropEnv: a.dropEnv }),
          ...(a.mcpServers === undefined ? {} : { mcpServers: a.mcpServers }),
        },
      ]),
    ),
    secrets: raw.secrets ?? {},
    ...(raw.driver === undefined ? {} : { driver: raw.driver }),
    ...(raw.console === undefined ? {} : { console: raw.console }),
    ...(raw.reporting === undefined ? {} : { reporting: { priceCardPath: expand(raw.reporting.priceCardPath) } }),
  };
}

const driverResources = (driver: any, base: string) => ({
  ...driver,
  ...(driver.skills === undefined ? {} : { skills: driver.skills.map((skill: string) => expand(skill, base)) }),
});

/** `dir` holds `config.yaml`; a missing file gives the defaults. Paths come back absolute. */
export async function loadUserConfig(dir: string): Promise<UserConfig> {
  const path = join(dir, "config.yaml");
  return toUserConfig(await readText(path), path);
}

/** A string is a checkout, read as it is now. */
const sourceOf = (from: string | Source) => (typeof from === "string" ? directorySource(from) : from);

/** The factory id that `from` declares, if it has a factory.yaml with one. */
export async function factoryId(from: string | Source): Promise<FactoryId | undefined> {
  const text = await sourceOf(from).read(".factory/factory.yaml");
  return text === undefined ? undefined : parseFile("factory.yaml", text).data["x-churn"]?.id;
}

/** The account that `from` names, read without loading its definition. */
export async function factoryAccount(from: string | Source): Promise<string | undefined> {
  const text = await sourceOf(from).read(".factory/factory.yaml");
  const account = text === undefined ? undefined : parseFile("factory.yaml", text).data["x-churn"]?.account;
  return typeof account === "string" ? account : undefined;
}

/** A problem when another registered factory already uses the id of the factory at `repo`. */
export async function factoryIdProblem(config: UserConfig, repo: string, id: FactoryId): Promise<Problem | undefined> {
  for (const other of config.factories) {
    if (other.path === expand(repo)) continue;
    const from = other.home ? commitSource(other.home.path, other.home.commit) : other.path;
    // A registered checkout that cannot be read now must not block registering another.
    if ((await factoryId(from).catch(() => undefined)) === id) {
      return { level: "error", file: "factory.yaml", path: "/x-churn/id", message: `"${id}" is already used by ${other.path}` };
    }
  }
  return undefined;
}

/** Adds the checkout at `repo` to `config.yaml`, keeping its comments. Registering it again changes nothing. */
export async function registerFactory(dir: string, repo: string): Promise<void> {
  const path = join(dir, "config.yaml");
  const text = await readText(path);
  const config = toUserConfig(text, path);
  const absolute = expand(repo);
  if (config.factories.some((f) => f.path === absolute)) return;

  const id = await factoryId(absolute);
  if (id === undefined) throw new Error(`${absolute} has no .factory/factory.yaml with x-churn.id`);
  const problem = await factoryIdProblem(config, absolute, id);
  if (problem !== undefined) throw new Error(problem.message);

  const document = editable(text);
  addEntry(document, { path: absolute });
  await save(dir, document);
}

/**
 * Gives the checkout at `repo`, a path as `loadUserConfig` gives it, its first project home, on its entry or on a new
 * one, keeping comments. The caller keeps other writers out.
 */
export async function registerHome(dir: string, repo: string, home: { path: string; commit: string }): Promise<void> {
  const path = join(dir, "config.yaml");
  const text = await readText(path);
  const { factories } = toUserConfig(text, path);
  const index = factories.findIndex((f) => f.path === repo);
  if (factories[index]?.home) throw new Error(`${path}: ${repo} has a project home already`);

  const document = editable(text);
  if (index < 0) addEntry(document, { path: repo, home });
  else document.setIn(["factories", index, "home"], document.createNode(home));
  await save(dir, document);
}

/**
 * Changes where the factory entry at `repo`, a path as `loadUserConfig` gives it, says that its checkout or its home
 * is, keeping comments and the approved commit. The caller keeps other writers out.
 */
export async function relinkFactory(dir: string, repo: string, to: { path?: string; home?: string }): Promise<void> {
  const path = join(dir, "config.yaml");
  const text = await readText(path);
  const index = toUserConfig(text, path).factories.findIndex((f) => f.path === repo);
  if (index < 0) throw new Error(`${path}: no entry of factories: names ${repo}. Nothing was changed`);

  const document = editable(text);
  if (to.path !== undefined) document.setIn(["factories", index, "path"], to.path);
  if (to.home !== undefined) document.setIn(["factories", index, "home", "path"], to.home);
  await save(dir, document);
}

function addEntry(document: ReturnType<typeof editable>, value: object) {
  const entry = document.createNode(value);
  const factories = document.get("factories");
  if (isSeq(factories)) {
    factories.flow = false;
    factories.add(entry);
  } else document.set("factories", document.createNode([entry]));
}

/** Sets the side of an installation that declares none, keeping its comments. Declaring its own again changes nothing. */
export async function declareSide(dir: string, side: Side): Promise<void> {
  const path = join(dir, "config.yaml");
  const text = await readText(path);
  const { side: declared } = toUserConfig(text, path);
  if (declared === side) return;
  if (declared !== undefined) throw new Error(`${path}: the side is ${declared}, not ${side}`);

  const document = editable(text);
  document.set("side", side);
  await save(dir, document);
}

/**
 * Moves the home of the factory entry at `repo`, a path as `loadUserConfig` gives it, from `expected` to `commit`,
 * keeping comments. A home that is no longer at `expected` is left alone. The caller keeps other writers out.
 */
export async function approveHomeCommit(dir: string, repo: string, expected: string, commit: string): Promise<void> {
  const path = join(dir, "config.yaml");
  const text = await readText(path);
  const index = toUserConfig(text, path).factories.findIndex((f) => f.path === repo && f.home?.commit === expected);
  if (index < 0) throw new Error(`${path}: the home of ${repo} is no longer approved at ${expected}. Nothing was changed`);

  const document = editable(text);
  document.setIn(["factories", index, "home", "commit"], commit);
  await save(dir, document);
}

/** The document of `text`, with a map to set keys in, so that comments stay. */
function editable(text: string) {
  const document = parseDocument(text);
  if (!isMap(document.contents)) document.contents = document.createNode({}) as never;
  return document;
}

/** Writes `config.yaml` by a temporary file, so that a reader sees the old file or the new one. */
async function save(dir: string, document: ReturnType<typeof editable>): Promise<void> {
  const path = join(dir, "config.yaml");
  await mkdir(dir, { recursive: true });
  await writeFile(`${path}.tmp`, document.toString({ lineWidth: 0 }));
  await rename(`${path}.tmp`, path);
}
