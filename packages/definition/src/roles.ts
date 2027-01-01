import type { HookSource, McpServer, Permissions, Role, SkillRef } from "@churn/contracts";
import type { Document } from "./documents.ts";
import { normalizeText, parseFile } from "./parse.ts";
import { pointer } from "./schemas.ts";

export type Report = (file: string, path: string, message: string) => void;

const adapters = ["claude-code", "stub"];
// `pi --thinking`.
const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
// ADR 0118: the one model that a Codex role of each kind runs; no other kind runs on Codex.
const codexModels: Partial<Record<Role["kind"], string>> = {
  spec: "gpt-6.2-sol",
  review: "gpt-6.2-sol",
  implement: "gpt-6.1-terra",
  verify: "gpt-6.1-terra",
};
// The efforts that both Codex models listed (spikes/codex-workers/evidence.md); Codex itself accepts any word.
const codexEfforts = ["low", "medium", "high", "xhigh", "max", "ultra"];

/** The roles that can declare an alternate harness (ADR 0122), by name and kind. */
export const switchableRoles: readonly Pick<Role, "name" | "kind">[] = [
  { name: "planner", kind: "spec" },
  { name: "reviewer", kind: "review" },
  { name: "implementer", kind: "implement" },
  { name: "integration", kind: "implement" },
  { name: "tester-fixer", kind: "verify" },
];

export const isSwitchable = ({ name, kind }: Pick<Role, "name" | "kind">): boolean =>
  switchableRoles.some((role) => role.name === name && role.kind === kind);

/** Applies one level's `model` or `harness` over the inherited harness. */
function inherit(base: any, layer: any): any {
  if (layer?.model != null) return { type: "claude-code", model: layer.model };
  if (layer?.harness === undefined) return base;
  const { type, model, ...rest } = layer.harness;
  const kept = type != null && base !== undefined && type !== base.type ? undefined : base;
  return { type: "claude-code", ...kept, ...rest, ...(type != null && { type }), ...(model != null && { model }) };
}

/** The contract's harness, after checking that this version can run it. */
export function toHarness(
  raw: any,
  report: (key: string, message: string) => void,
  piRole?: "foreman" | "curator" | "lead" | "driver",
  codexModel?: string,
): Role["harness"] {
  if (!raw?.model) {
    report("model", piRole === "driver" ? "the driver's own worker.md must name the model" : "no model is named, here or in workerDefaults");
  } else if (raw.model.startsWith("router:")) report("model", "shared model routers are not supported");
  if (raw?.type === "pi") {
    if (!piRole) report("type", 'harness type "pi" is only for the foreman, the curator, the lead and the driver');
    else if (raw.reasoningLevel && !thinkingLevels.includes(raw.reasoningLevel))
      report("reasoningLevel", `pi's thinking levels are: ${thinkingLevels.join(", ")}`);
  } else if (piRole && piRole !== "foreman") report("type", `the ${piRole}'s harness type must be "pi"`);
  else if (raw?.type === "codex" && codexModel) {
    if (raw.model && raw.model !== codexModel) report("model", `a Codex role of this kind runs ${codexModel}`);
  } else if (raw && !adapters.includes(raw.type)) report("type", `harness type "${raw.type}" is not supported`);
  if (raw?.auth?.source === "secret") report("auth", "harness.auth with a secret is not supported; use x-churn.account");
  return {
    type: raw?.type ?? "claude-code",
    model: raw?.model ?? "",
    ...(raw?.reasoningLevel && { effort: raw.reasoningLevel }),
  };
}

function toMcpServers(raw: Record<string, any>): Record<string, McpServer> {
  return Object.fromEntries(
    Object.entries(raw).map(([name, server]) => [
      name,
      Object.fromEntries(Object.entries(server).filter(([key]) => !key.startsWith("x-"))) as McpServer,
    ]),
  );
}

/** The skills directly under `prefix`, one per folder. */
function skillsUnder(files: Record<string, string>, prefix: string, report: Report): SkillRef[] {
  const folders = new Map<string, [string, string][]>();
  for (const path of Object.keys(files).sort()) {
    if (!path.startsWith(prefix)) continue;
    const [name, ...inside] = path.slice(prefix.length).split("/");
    if (inside.length === 0) continue;
    if (!folders.has(name!)) folders.set(name!, []);
    folders.get(name!)!.push([inside.join("/"), normalizeText(files[path]!)]);
  }
  return [...folders].map(([name, entries]) => {
    const skill = Object.fromEntries(entries);
    const file = `${prefix}${name}/SKILL.md`;
    if (!Object.hasOwn(skill, "SKILL.md")) report(file, "", "a skill folder must hold SKILL.md");
    else {
      try {
        parseFile(file, skill["SKILL.md"]!);
      } catch (cause) {
        report(file, "", (cause as Error).message);
      }
    }
    return { name, files: skill };
  });
}

export function buildRoles(
  files: Record<string, string>,
  factory: Record<string, any>,
  documents: Document[],
  guidance: Map<string, Role["guidance"][number]>,
  hooks: Map<string, HookSource>,
  report: Report,
  warn: Report,
): Record<string, Role> {
  const defaults = factory.workerDefaults ?? {};
  if (defaults["x-churn"]?.alternateHarness !== undefined)
    report("factory.yaml", "/workerDefaults/x-churn/alternateHarness", "each role declares its own alternateHarness");
  if (defaults["x-churn"]?.subagentModel != null)
    report("factory.yaml", "/workerDefaults/x-churn/subagentModel", "each role declares its own subagentModel");
  const runners = new Map(documents.filter((d) => d.kind === "runner").map((d) => [d.name, d.data]));
  const sharedSkills = skillsUnder(files, "skills/", report);
  const roles = documents
    .filter((d) => d.kind === "worker")
    .map(({ name, file, data, body }): [string, Role] => {
      const marked = name === "curator" || name === "lead" || name === "driver" ? name : undefined;
      if (marked && data.workerRole !== undefined)
        report(file, "/workerRole", `the ${marked} is marked by its folder and has no workerRole`);
      const kind: Role["kind"] = marked ?? data.workerRole ?? "custom";
      let inherited = inherit(undefined, defaults);
      // The driver's model is never inherited.
      if (kind === "driver" && inherited) inherited = { ...inherited, model: undefined };
      const harness = toHarness(
        inherit(inherited, data),
        (key, message) => report(file, data.model != null ? "/model" : pointer("harness", key), message),
        kind === "foreman" || kind === "curator" || kind === "lead" || kind === "driver" ? kind : undefined,
        codexModels[kind],
      );
      const xchurn = { ...defaults["x-churn"], ...data["x-churn"] };
      const permissions: Permissions = {
        access: "read",
        unlisted: "deny",
        allow: [],
        deny: [],
        ...defaults["x-churn"]?.permissions,
        ...data["x-churn"]?.permissions,
      };
      const runner: string | undefined = data.runner ?? defaults.runner ?? undefined;
      if (runner !== undefined && !runners.has(runner)) {
        if (data.runner != null) report(file, "/runner", `runners/${runner}.yaml does not exist`);
        else report("factory.yaml", "/workerDefaults/runner", `runners/${runner}.yaml does not exist`);
      }
      if (data.spawnableBy !== undefined && factory.blueprint !== undefined)
        report(file, "/spawnableBy", "spawnableBy is not allowed with a blueprint");

      // A worker's list replaces the default one, also when empty; the factory's own list is always added.
      const hookSources: { path: string }[] = [...(data.hooks ?? defaults.hooks ?? []), ...(factory.hooks ?? [])];
      if (harness.type !== "claude-code" && hookSources.length > 0)
        report(file, "/hooks", `harness type "${harness.type}" cannot run claude-code hooks`);

      const ownCacheTtl: Role["promptCacheTtl"] = data["x-churn"]?.promptCacheTtl;
      if (ownCacheTtl && harness.type !== "claude-code")
        warn(file, "/x-churn/promptCacheTtl", `harness type "${harness.type}" ignores promptCacheTtl`);
      // Another harness does not inherit the default (ADR 0102).
      const promptCacheTtl = harness.type === "claude-code" ? xchurn.promptCacheTtl : ownCacheTtl;

      const mcpServers = toMcpServers({ ...factory.mcpServers, ...(data.mcpServers ?? defaults.mcpServers) });
      // What the Codex adapter cannot hold a worker to.
      if (harness.type === "codex" && codexModels[kind]) {
        if (permissions.unlisted !== "deny")
          report(file, "/x-churn/permissions/unlisted", 'harness type "codex" can only deny unlisted actions');
        if (Object.keys(mcpServers).length) report(file, "/mcpServers", 'harness type "codex" takes no MCP servers');
      }

      const alternate: Role["alternateHarness"] = data["x-churn"]?.alternateHarness;
      if (alternate) {
        const at = "/x-churn/alternateHarness";
        if (!isSwitchable({ name, kind }) || harness.type !== "claude-code")
          report(file, at, `only ${switchableRoles.map((r) => r.name).join(", ")} on claude-code take an alternateHarness`);
        if (alternate.type !== "codex") report(file, `${at}/type`, 'the alternate harness type must be "codex"');
        if (codexModels[kind] && alternate.model !== codexModels[kind])
          report(file, `${at}/model`, `a Codex role of this kind runs ${codexModels[kind]}`);
        if (alternate.effort !== undefined && !codexEfforts.includes(alternate.effort))
          report(file, `${at}/effort`, `Codex's efforts are: ${codexEfforts.join(", ")}`);
        if (hookSources.length > 0 || Object.keys(mcpServers).length > 0 || permissions.unlisted !== "deny")
          report(file, at, "a role with an alternateHarness has no hooks or MCP servers and denies unlisted actions");
      }

      const subagentModel: string | null | undefined = data["x-churn"]?.subagentModel;
      if (subagentModel != null) {
        const at = "/x-churn/subagentModel";
        if (subagentModel.startsWith("router:")) report(file, at, "shared model routers are not supported");
        if (harness.type === "codex")
          warn(file, at, "Codex ignores subagentModel because sub-agents are disabled");
        else if (harness.type === "claude-code" && alternate?.type === "codex")
          warn(file, at, "Codex launches ignore subagentModel because sub-agents are disabled");
      }

      const own = skillsUnder(files, `workers/${name}/skills/`, report);
      const role: Role = {
        name,
        kind,
        instructions: body,
        harness,
        ...(subagentModel != null && { subagentModel }),
        // Only when set, so that the hash of a definition without it does not change.
        ...(promptCacheTtl && { promptCacheTtl }),
        ...(alternate && { alternateHarness: alternate }),
        // A name that could not be read has already been reported.
        guidance: (xchurn.guidance ?? []).flatMap((g: string) => guidance.get(g) ?? []),
        secrets: data.secrets ?? defaults.secrets ?? [],
        permissions,
        limits: { minutes: 60, ...defaults["x-churn"]?.limits, ...data["x-churn"]?.limits },
        mcpServers,
        skills: [...own, ...sharedSkills.filter((s) => !own.some((o) => o.name === s.name))],
        // A source that could not be read has already been reported.
        hooks: hookSources.flatMap((h) => hooks.get(h.path) ?? []),
        setupCommands: (runners.get(runner ?? "")?.setupCommands ?? []).filter((c: unknown) => c !== null),
      };
      return [name, role];
    });
  return Object.fromEntries(roles);
}
