// Named blueprints beside the implicit one (ADR 0081).
import type { CheckSpec, FactoryDefinition, Lane, Role } from "@churn/contracts";
import { toChecks } from "./benchmarks.ts";
import { buildBlueprint } from "./blueprint.ts";
import type { Report } from "./roles.ts";
import { pointer } from "./schemas.ts";

/** A lane was asked for that the definition does not declare, or none was where one must be. */
export class LaneError extends Error {
  override name = "LaneError";
}

/** `undefined` when the factory declares no lanes, so that such a definition keeps its hash. */
export function buildLanes(
  files: Record<string, string>,
  factory: Record<string, any>,
  roles: Record<string, Role>,
  foreman: string,
  report: Report,
): Record<string, Lane> | undefined {
  const raw: Record<string, any> | undefined = factory["x-churn"].lanes;
  if (raw === undefined) return undefined;
  const shared: Record<string, any> = factory["x-churn"].checks ?? {};
  // A lane's addition is also known as `<lane>:<check>`, so no check may be named like that.
  const reserved = new Set(
    Object.entries(raw).flatMap(([id, lane]) => Object.keys(lane.checks ?? {}).map((name) => `${id}:${name}`)),
  );
  const refuseReserved = (checks: Record<string, any>, at: string) => {
    for (const name of Object.keys(checks)) {
      if (reserved.has(name))
        report("factory.yaml", at + pointer(name), `the name "${name}" is kept for a lane's check`);
    }
  };
  refuseReserved(shared, "/x-churn/checks");

  return Object.fromEntries(
    Object.entries(raw).map(([id, lane]): [string, Lane] => {
      const own: Record<string, any> = lane.checks ?? {};
      const checksAt = pointer("x-churn", "lanes", id, "checks");
      refuseReserved(own, checksAt);
      for (const name of Object.keys(own)) {
        if (Object.hasOwn(shared, name))
          report("factory.yaml", checksAt + pointer(name), `check "${name}" is already declared for the whole factory`);
      }
      const checks = { ...shared, ...own };
      const { start, stages } = buildBlueprint(files, factory, roles, foreman, report, {
        blueprint: lane.blueprint,
        at: pointer("x-churn", "lanes", id, "blueprint"),
        checks,
        own,
        checksAt,
      });
      return [id, { goal: lane.goal, start, stages, checks: toChecks(checks) }];
    }),
  );
}

const listed = (lanes: Record<string, Lane>): string =>
  Object.entries(lanes)
    .map(([id, lane]) => `  ${id}: ${lane.goal}`)
    .join("\n");

/** The id of the lane for new work, or `null` for a factory that declares none. */
export function resolveLane(definition: FactoryDefinition, requested?: string): string | null {
  const { lanes } = definition;
  if (lanes === undefined) {
    if (requested === undefined) return null;
    throw new LaneError(`lane "${requested}" was asked for, but this factory declares no lanes`);
  }
  if (requested !== undefined && Object.hasOwn(lanes, requested)) return requested;
  const problem = requested === undefined ? "a lane is required" : `there is no lane "${requested}"`;
  throw new LaneError(`${problem}; this factory's lanes are:\n${listed(lanes)}`);
}

// These work beside the blueprint, so no stage names them.
const always: Role["kind"][] = ["foreman", "curator", "lead", "driver"];

/** Every check of the definition: the factory-wide ones, then each lane's additions as `<lane>:<name>`. */
export function declaredChecks({ checks, lanes = {} }: FactoryDefinition): Record<string, CheckSpec> {
  const additions = Object.entries(lanes).flatMap(([id, lane]) =>
    Object.entries(lane.checks)
      .filter(([name]) => !Object.hasOwn(checks, name))
      .map(([name, spec]) => [`${id}:${name}`, spec] as const),
  );
  return { ...checks, ...Object.fromEntries(additions) };
}

/** The definition as work in `lane` sees it; `null` is the implicit blueprint. */
export function laneDefinition(definition: FactoryDefinition, lane: string | null): FactoryDefinition {
  if (lane === null) return definition;
  const lanes = definition.lanes ?? {};
  if (!Object.hasOwn(lanes, lane)) {
    const current = Object.keys(lanes).length === 0 ? "it declares none" : `its lanes are:\n${listed(lanes)}`;
    throw new LaneError(`this factory no longer has the lane "${lane}"; ${current}`);
  }
  const { start, stages, checks } = lanes[lane]!;
  const used = new Set(Object.values(stages).map((stage) => stage.role));
  const roles = Object.fromEntries(
    Object.entries(definition.roles).filter(([name, role]) => always.includes(role.kind) || used.has(name)),
  );
  return { ...definition, start, stages, checks, roles };
}
