import { createHash } from "node:crypto";
import type { DefinitionHash, FactoryDefinition, LoadResult, Problem } from "@churn/contracts";
import { buildSuites, checkInactive, toChecks } from "./benchmarks.ts";
import { buildBlueprint } from "./blueprint.ts";
import { readDocuments } from "./documents.ts";
import { guidanceWarnings, readGuidance } from "./guidance.ts";
import { readHooks } from "./hooks.ts";
import { buildLanes } from "./lanes.ts";
import { buildRoles, type Report } from "./roles.ts";
import { pointer } from "./schemas.ts";
import type { Source } from "./sources.ts";
import { unsupportedProblems } from "./unsupported.ts";

/** sha256 of the JSON with every object's keys sorted. */
export function hashDefinition(definition: FactoryDefinition): DefinitionHash {
  const canonical = JSON.stringify(definition, (_key, value) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
  return createHash("sha256").update(canonical).digest("hex");
}

/** Reads `.factory/` and the guidance files it names. */
export async function loadDefinition(source: Source): Promise<LoadResult> {
  const files: Record<string, string> = Object.fromEntries(
    await Promise.all(
      (await source.list(".factory")).map(async (path) => [path.slice(".factory/".length), (await source.read(path))!]),
    ),
  );
  const { documents, problems } = readDocuments(files);
  problems.push(...unsupportedProblems(documents));
  const report: Report = (file, path, message) => problems.push({ level: "error", file, path, message });
  const warn: Report = (file, path, message) => problems.push({ level: "warning", file, path, message });
  const failed = () => problems.some((p: Problem) => p.level === "error");

  if (!Object.hasOwn(files, "factory.yaml")) report("factory.yaml", "", "factory.yaml does not exist");
  // The rules below read documents that the schemas have accepted.
  if (failed()) return { ok: false, problems };

  const factory = documents.find((d) => d.kind === "factory")!.data;
  const xchurn = factory["x-churn"];
  if (xchurn.commandCheckInMinutes !== undefined && !Number.isFinite(xchurn.commandCheckInMinutes))
    report("factory.yaml", "/x-churn/commandCheckInMinutes", "must be finite");
  const repository = { owner: factory.repositories[0].owner, name: factory.repositories[0].name };
  if (factory.codeForges?.length > 1 && factory.repositories[0].codeForge === undefined)
    report("factory.yaml", "/repositories/0", "codeForge is required when there is more than one code forge");

  const guidance = await readGuidance(source, documents, report);
  const hooks = await readHooks(source, documents, report);
  const roles = buildRoles(files, factory, documents, guidance, hooks, report, warn);
  await guidanceWarnings(source, Object.values(roles), warn);
  const foremen = Object.values(roles).filter((r) => r.kind === "foreman");
  if (foremen.length !== 1) report("factory.yaml", "", `there must be exactly one foreman, found ${foremen.length}`);
  const foreman = foremen[0]?.name ?? "";
  const shared = xchurn.checks ?? {};
  const { start, stages } = buildBlueprint(files, factory, roles, foreman, report, {
    blueprint: factory.blueprint,
    at: "/blueprint",
    checks: shared,
    own: shared,
    checksAt: "/x-churn/checks",
  });
  const lanes = buildLanes(files, factory, roles, foreman, report);
  const suites = buildSuites(documents, repository, roles, stages, report, warn);
  checkInactive(documents, roles, stages, report);
  if (xchurn.layeredChecks?.enabled) {
    const requireLevels = (checks: Record<string, any>, ...at: string[]) => {
      for (const [name, check] of Object.entries(checks)) {
        if (check.level === undefined)
          report("factory.yaml", pointer(...at, name), `check "${name}" needs a level while layeredChecks is enabled`);
      }
    };
    requireLevels(shared, "x-churn", "checks");
    for (const [id, lane] of Object.entries<any>(xchurn.lanes ?? {}))
      requireLevels(lane.checks ?? {}, "x-churn", "lanes", id, "checks");

    // A failed full run drafts a repair in this lane (ADR 0085).
    const remedy =
      "add the lane `integration`, whose build stage uses the role `integration`, " +
      "or set x-churn.layeredChecks.enabled to false";
    const lane = lanes?.integration;
    const builders = Object.values(lane?.stages ?? {}).filter((s) => roles[s.role]?.kind === "implement");
    if (!lane) report("factory.yaml", "/x-churn/lanes", `there is no lane \`integration\`; ${remedy}`);
    else if (!builders.length || builders.some((s) => s.role !== "integration")) {
      const at = "/x-churn/lanes/integration/blueprint";
      report("factory.yaml", at, `the lane \`integration\` is not built by the role \`integration\`; ${remedy}`);
    }
  }
  const target: string = xchurn.merge?.target ?? "main";
  const defaultBranch = await source.defaultBranch?.();
  if (defaultBranch !== undefined && target !== defaultBranch) {
    const message = `v0.1 supports only the default branch as the merge target; it is "${defaultBranch}", not "${target}"`;
    report("factory.yaml", "/x-churn/merge/target", message);
  }
  const publicNames: string[] = xchurn.curator?.publicNames ?? [];
  publicNames.forEach((expression, index) => {
    try {
      new RegExp(expression);
    } catch (error) {
      report("factory.yaml", `/x-churn/curator/publicNames/${index}`, (error as Error).message);
    }
  });
  const adrNumbering = xchurn.adrNumbering;
  if (adrNumbering) {
    const at = "/x-churn/adrNumbering";
    // No empty part refuses an absolute path and a trailing slash.
    if (adrNumbering.directory.split("/").some((part: string) => ["", ".", ".."].includes(part)))
      report("factory.yaml", `${at}/directory`, "must be a directory path from the repository root, such as docs/adr");
    try {
      new RegExp(adrNumbering.filenamePattern);
      // The empty alternative always matches, so the match has one entry per group.
      const groups = new RegExp(`${adrNumbering.filenamePattern}|`).exec("")!.length - 1;
      if (groups !== 1)
        report("factory.yaml", `${at}/filenamePattern`, `needs one capture group, the number; it has ${groups}`);
    } catch (error) {
      report("factory.yaml", `${at}/filenamePattern`, (error as Error).message);
    }
  }

  if (failed()) return { ok: false, problems };
  const definition: FactoryDefinition = {
    id: xchurn.id,
    name: factory.name,
    account: xchurn.account,
    repository,
    merge: { policy: xchurn.merge?.policy ?? "manual", target },
    limits: { workers: xchurn.limits?.workers ?? 3, attempts: xchurn.limits?.attempts ?? 3 },
    protectedPaths: xchurn.protectedPaths ?? [],
    // No default, so that the hash of a definition without it does not change.
    ...(xchurn.generatedPaths && { generatedPaths: xchurn.generatedPaths }),
    curator: { mustAsk: xchurn.curator?.mustAsk ?? ["public_name", "breaking"], publicNames },
    checks: toChecks(xchurn.checks),
    ...(xchurn.commandCheckInMinutes !== undefined && { commandCheckInMinutes: xchurn.commandCheckInMinutes }),
    // Only when declared, so that the hash of a definition without it does not change.
    ...(xchurn.layeredChecks && {
      layeredChecks: xchurn.layeredChecks.enabled
        ? { enabled: true, fullEveryMerges: xchurn.layeredChecks.fullEveryMerges ?? 10 }
        : { enabled: false },
    }),
    roles,
    foreman,
    start,
    stages,
    suites,
    ...(lanes && { lanes }),
    ...(adrNumbering && { adrNumbering }),
  };
  return { ok: true, definition, hash: hashDefinition(definition), problems };
}
