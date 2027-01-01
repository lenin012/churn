import { createHash, randomBytes } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import type { CheckSpec, FactoryDefinition, Role, SkillRef } from "@churn/contracts";
import { declaredChecks, directorySource } from "@churn/definition";
import { isSlug } from "./order.ts";
import { resolveCommit } from "./release-prepare.ts";
import { sourceFor } from "./project-home.ts";
import { mainCheckout, loadFactory, type Factory } from "./start.ts";
import { readDbs } from "./state.ts";
import { workerHarness } from "./db.ts";
import { onChosenHarness } from "./worker-harness.ts";

export interface SkillPlacement {
  candidate: SkillRef;
  placement: "shared" | "local" | "outside";
  recipients: string[];
  role: Role;
  baselineSkill?: SkillRef;
}

export interface SkillDeliveryPreview {
  recipient: string;
  harness: string;
  delivery: "plugin" | "file-path listing" | "none";
  paths: string[];
  estimate: { approximation: string; alwaysCarried: number; onRead: number };
  withoutEstimate: { alwaysCarried: number; onRead: number };
}

/** Estimate UTF-8 bytes divided by four, rounded up; these are not provider token counts. */
export function previewSkillDelivery(factory: Factory, placement: SkillPlacement, runDir: string): SkillDeliveryPreview[] {
  const tokens = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / 4);
  return placement.recipients.map((recipient) => {
    const role = placement.placement === "outside" ? placement.role : factory.definition.roles[recipient]!;
    const harness = role.harness.type;
    const delivery = harness === "claude-code" ? "plugin" : harness === "codex" ? "file-path listing" : "none";
    // A definition's copy of the candidate still holds its scenario files, which are not delivered.
    const skills = role.skills.map((skill) => skill.name === placement.candidate.name ? placement.candidate : skill);
    const paths = delivery === "none" ? [] : skills.flatMap((skill) =>
      Object.keys(skill.files).map((file) => join(runDir, delivery === "plugin" ? "plugin/skills" : "skills", skill.name, file)));
    // Claude discovers skill metadata from SKILL.md frontmatter; it does not disclose its exact prompt representation.
    const metadata = skills.map((skill) => {
      const text = skill.files["SKILL.md"] ?? "";
      return /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text)?.[0] ?? "";
    }).join("\n");
    const listing = paths.length ? `# Skills\n\nRead a skill's files when its task fits:\n\n${paths.map((path) => `- \`${path}\``).join("\n")}` : "";
    const contents = delivery === "none" ? "" : skills.flatMap((skill) => Object.values(skill.files)).join("\n");
    const withoutSkills = skills.flatMap((skill) => skill.name !== placement.candidate.name ? [skill] :
      placement.placement === "outside" && recipient === placement.role.name && placement.baselineSkill ? [placement.baselineSkill] : []);
    const withoutPaths = delivery === "none" ? [] : withoutSkills.flatMap((skill) =>
      Object.keys(skill.files).map((file) => join(runDir, delivery === "plugin" ? "plugin/skills" : "skills", skill.name, file)));
    const withoutMetadata = withoutSkills.map((skill) =>
      /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(skill.files["SKILL.md"] ?? "")?.[0] ?? "").join("\n");
    const withoutListing = withoutPaths.length ? `# Skills\n\nRead a skill's files when its task fits:\n\n${withoutPaths.map((path) => `- \`${path}\``).join("\n")}` : "";
    return {
      recipient, harness, delivery, paths,
      estimate: {
        approximation: "UTF-8 bytes divided by 4, rounded up; Claude metadata uses SKILL.md frontmatter as a proxy, and on-read assumes each delivered file is read once; not provider token counts",
        alwaysCarried: tokens(delivery === "plugin" ? metadata : delivery === "file-path listing" ? listing : ""),
        onRead: tokens(contents),
      },
      withoutEstimate: {
        alwaysCarried: tokens(delivery === "plugin" ? withoutMetadata : delivery === "file-path listing" ? withoutListing : ""),
        onRead: tokens(delivery === "none" ? "" : withoutSkills.flatMap((skill) => Object.values(skill.files)).join("\n")),
      },
    };
  });
}

/** Resolve placement against the same source and precedence used to build the definition. */
export async function resolveSkillPlacement(factory: Factory, repo: string, folder: string, roleName: string): Promise<SkillPlacement> {
  const selected = factory.definition.roles[roleName];
  if (!selected) throw new Error(`unknown role "${roleName}"`);
  const skill = realpathSync(folder);
  const root = realpathSync(factory.home ?? repo);
  const path = relative(join(root, ".factory"), skill).split(sep).join("/");
  const shared = /^skills\/([^/]+)$/.exec(path);
  const local = /^workers\/([^/]+)\/skills\/([^/]+)$/.exec(path);
  const inside = path !== ".." && !path.startsWith("../") && !path.startsWith("/");
  if (inside && !shared && !local) throw new Error(`not a factory skill folder: ${skill}`);
  const name = shared?.[1] ?? local?.[2] ?? basename(skill);
  if (!isSlug.test(name)) throw new Error(`invalid skill name ${name}`);
  const source = inside ? sourceFor(factory.config, repo).source : directorySource(skill);
  const prefix = inside ? `.factory/${path}` : ".";
  // The skill's own scenarios would tell the evaluated worker what is being measured.
  const files = (await source.list(prefix)).filter((file) => !file.slice(prefix.length + 1).startsWith("evals/"));
  const entries = await Promise.all(files.map(async (file) => [file.slice(prefix.length + 1), await source.read(file)] as const));
  const content = Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => entry[1] !== undefined));
  if (!Object.hasOwn(content, "SKILL.md")) throw new Error(`skill has no SKILL.md in the effective definition: ${skill}`);
  const candidate = { name, files: content };
  const placement = shared ? "shared" : local ? "local" : "outside";
  const roles = Object.values(factory.definition.roles);
  const recipients = placement === "outside" ? [roleName] : (await Promise.all(roles.map(async (role) => {
    if (!role.skills.some((s) => s.name === name)) return undefined;
    if (local) return role.name === local[1] ? role.name : undefined;
    const own = await source.list(`.factory/workers/${role.name}/skills/${name}`);
    return own.length ? undefined : role.name;
  }))).filter((name): name is string => name !== undefined);
  const role = placement === "outside" ? { ...selected, skills: [candidate, ...selected.skills.filter((s) => s.name !== name)] } : selected;
  const baselineSkill = placement === "outside" ? selected.skills.find((s) => s.name === name) : undefined;
  return { candidate, placement, recipients, role, baselineSkill };
}

/** Load the admitted checkout and the owner's harness choice without creating or updating state. */
export async function resolveSkillEvalInput(repoPath: string, folder: string, roleName = "implementer") {
  const repo = realpathSync(mainCheckout(repoPath));
  const loaded = await loadFactory(repo, undefined, { wt: false });
  const choices = readDbs((db) => workerHarness(db, repo));
  if (choices.unread.length) throw new Error(`cannot read worker harness choice: ${choices.unread[0]!.message}`);
  const factory = onChosenHarness(loaded, choices.found.find((choice) => choice !== undefined)?.harness);
  return { repo, factory, ...await resolveSkillPlacement(factory, repo, folder, roleName) };
}

export interface Scenario {
  id: string;
  title: string;
  brief: string;
  kind: "fits" | "control";
  commit: string;
  checks: Record<string, CheckSpec>;
}

/** Read a shipped set, or return undefined when the skill has no evals directory. */
export async function loadShippedScenarios(skill: string, repo: string, definition: FactoryDefinition): Promise<Scenario[] | undefined> {
  const root = realpathSync(skill);
  const dir = join(root, "evals");
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(dir) !== dir)
    throw new Error(`invalid evals directory ${dir}`);
  const input: Record<string, unknown> = Object.create(null);
  for (const name of readdirSync(dir).sort()) {
    const match = /^(.*)\.json$/.exec(name);
    const path = join(dir, name);
    const entry = lstatSync(path);
    if (!match || !isSlug.test(match[1]!) || !entry.isFile() || entry.isSymbolicLink() || realpathSync(path) !== path)
      throw new Error(`invalid scenario file ${path}`);
    input[match[1]!] = JSON.parse(readFileSync(path, "utf8"));
  }
  return resolveScenarios(input, repo, definition);
}

async function resolveScenarios(input: Record<string, unknown>, repo: string, definition: FactoryDefinition): Promise<Scenario[]> {
  const checks = declaredChecks(definition);
  // Validate before asking Git, then resolve each distinct commit against the target repository.
  const validated = parseScenarios(input, checks, () => "", (id) => id);
  const ids = new Map<string, string>();
  for (const scenario of validated) {
    if (scenario.commit && !ids.has(scenario.commit)) ids.set(scenario.commit, await resolveCommit(repo, scenario.commit));
  }
  const base = validated.some((scenario) => !scenario.commit) ? await resolveCommit(repo) : "";
  return parseScenarios(input, checks, () => base, (id) => ids.get(id)!);
}

/** A source folder's identity includes its canonical project and its own canonical path. */
export function savedScenariosPath(state: string, repo: string, skill: string): string {
  const key = createHash("sha256").update(JSON.stringify([realpathSync(repo), realpathSync(skill)])).digest("hex");
  return join(state, "skill-eval", "scenarios", `${key}.json`);
}

function checkSavedParents(state: string): void {
  const root = realpathSync(state);
  for (const path of [join(root, "skill-eval"), join(root, "skill-eval", "scenarios")]) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path))
      throw new Error(`invalid saved scenario directory ${path}`);
  }
}

/** Prefer shipped data; a present but invalid set is always an error. */
export async function loadScenarios(state: string, skill: string, repo: string, definition: FactoryDefinition): Promise<Scenario[] | undefined> {
  const shipped = await loadShippedScenarios(skill, repo, definition);
  if (shipped !== undefined) return shipped;
  const path = savedScenariosPath(state, repo, skill);
  if (lstatSync(state, { throwIfNoEntry: false })) checkSavedParents(state);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.isSymbolicLink() || realpathSync(path) !== join(realpathSync(dirname(path)), basename(path)))
    throw new Error(`invalid saved scenario set ${path}`);
  const input: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error(`invalid saved scenario set ${path}`);
  return resolveScenarios(input as Record<string, unknown>, repo, definition);
}

/** Validate the complete set before publishing a single immutable file. */
export async function saveScenarios(state: string, skill: string, repo: string, definition: FactoryDefinition, input: Record<string, unknown>): Promise<string> {
  if (await loadScenarios(state, skill, repo, definition) !== undefined) throw new Error("a scenario set already exists");
  const scenarios = await resolveScenarios(input, repo, definition);
  const saved = Object.fromEntries(scenarios.map(({ id, title, brief, kind, commit, checks }) =>
    [id, { title, brief, kind, startCommit: commit, checks: Object.keys(checks) }]));
  const path = savedScenariosPath(state, repo, skill);
  if (lstatSync(state, { throwIfNoEntry: false })) checkSavedParents(state);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  checkSavedParents(state);
  const temporary = `${path}.${randomBytes(16).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(saved, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    linkSync(temporary, path);
  } finally {
    try { unlinkSync(temporary); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return path;
}

/** Validate data before it can become a launch plan. The default commit is captured once per set. */
export function parseScenarios(
  input: Record<string, unknown>,
  checks: Record<string, CheckSpec>,
  defaultCommit: () => string,
  resolveCommit: (id: string) => string,
): Scenario[] {
  const entries = Object.entries(input);
  if (!entries.length) throw new Error("a scenario set must not be empty");
  let base: string | undefined;
  const result = entries.map(([id, value]): Scenario => {
    if (!isSlug.test(id)) throw new Error(`invalid scenario ID ${id}`);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`invalid scenario ${id}`);
    const row = value as Record<string, unknown>;
    if (Object.keys(row).some((key) => !["title", "brief", "kind", "startCommit", "checks"].includes(key)))
      throw new Error(`unknown field in scenario ${id}`);
    if (typeof row.title !== "string" || !row.title.trim() || /[\r\n]/.test(row.title)) throw new Error(`invalid title in scenario ${id}`);
    if (typeof row.brief !== "string") throw new Error(`invalid brief in scenario ${id}`);
    if (row.kind !== "fits" && row.kind !== "control") throw new Error(`invalid kind in scenario ${id}`);
    if (!Array.isArray(row.checks) || row.checks.some((name) => typeof name !== "string" || !Object.hasOwn(checks, name)))
      throw new Error(`invalid checks in scenario ${id}`);
    let commit: string;
    const requested = row.startCommit;
    if (requested === undefined) commit = base ??= defaultCommit();
    else {
      if (typeof requested !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(requested))
        throw new Error(`invalid commit in scenario ${id}`);
      commit = resolveCommit(requested);
      if (commit !== requested) throw new Error(`invalid commit in scenario ${id}`);
    }
    const selected = Object.fromEntries(row.checks.map((name: string) => [name, structuredClone(checks[name]!)]));
    return { id, title: row.title, brief: row.brief, kind: row.kind, commit, checks: selected };
  });
  if (!result.some((scenario) => scenario.kind === "fits")) throw new Error("a scenario set needs a fits scenario");
  return result;
}
