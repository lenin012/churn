// What the curator is told of a factory's definition, what the owner reads of a lane definition before Hand in, and the
// goal of the order that writes it (ADR 0087).
import { readFileSync } from "node:fs";
import type { FactoryDefinition, Lane } from "@churn/contracts";
import { parseFile } from "@churn/definition";
import type { DefinitionFacts, LaneDefinitionDraft, OrderDraft } from "./draft.ts";
import { HOME_COPY } from "./home-patch.ts";

/**
 * `files` are the texts of `.factory/` by their path from the repository root. Only names, kinds, descriptions, goals,
 * stages and check names are passed on, and nothing of a file that `hidden` hides from the curator.
 */
export function definitionFacts(
  definition: FactoryDefinition,
  files: Record<string, string>,
  hidden: (path: string) => string | undefined,
): DefinitionFacts {
  const shown = Object.keys(files).filter((path) => !hidden(path));
  const description = (role: string): string => {
    const path = `.factory/workers/${role}/worker.md`;
    return shown.includes(path) ? String(parseFile(path, files[path]!).data.description ?? "") : "";
  };
  return {
    lanes: Object.fromEntries(Object.entries(definition.lanes ?? {}).map(([id, { goal, stages, checks }]) => [id, {
      goal,
      stages: Object.values(stages).map(({ name, role, checks }) => ({ id: name, role, checks })),
      checks: Object.keys(checks),
    }])),
    roles: Object.fromEntries(
      Object.values(definition.roles).map(({ name, kind }) => [name, { kind, description: description(name) }]),
    ),
    checks: Object.keys(definition.checks),
    files: shown,
  };
}

const PREVIEW = "lane_definition.";

type Affected = NonNullable<OrderDraft["affected_orders"]>;

function rows(
  { operation, lane, goal, stages, new_roles, checks, approvals }: LaneDefinitionDraft,
  affected: Affected,
  before?: Lane,
) {
  if (operation === "remove") {
    return [
      `Remove the lane "${lane}".`,
      ...affected.map(({ order, title, state }) => `The ${state} order ${order}, "${title}", is in the lane "${lane}".`),
      `Warning: removing the lane "${lane}" blocks the landing of its orders until the lane is back.`,
    ];
  }
  const dropped = Object.keys(before?.stages ?? {}).filter((name) => !stages.some(({ id }) => id === name));
  return [
    `${operation === "add" ? "Add" : "Change"} the lane "${lane}".`,
    `Its goal: ${goal}`,
    ...stages.map(({ id, role, purpose, checks }) =>
      `Stage ${id}, by the role ${role}: ${purpose} Checks: ${checks.join(", ") || "none"}.`),
    ...dropped.map((name) => `Stage ${name} is dropped.`),
    ...new_roles.map(({ name, kind, instructions }) => `New role ${name}, of kind ${kind}: ${instructions}`),
    ...checks.map(({ name, run }) =>
      `${before && Object.hasOwn(before.checks, name) ? "Changed" : "Added"} check ${name} runs \`${run}\`.`),
    ...approvals.map(({ stage, asks }) => `The owner approves at the stage ${stage}: ${asks}`),
  ];
}

/** The draft without the rows of an earlier preview. */
function unshown(order: OrderDraft): OrderDraft {
  const { affected_orders, ...rest } = order;
  return {
    ...rest,
    outcome: order.outcome.filter(({ id }) => !id.startsWith(PREVIEW)),
    acceptance: order.acceptance.filter(({ outcome }) => !outcome.startsWith(PREVIEW)),
  };
}

/**
 * The draft with its lane definition as outcomes, which every client shows. `affected` are the orders in the lane, and
 * `before` is the lane as it is declared now.
 */
export function withPreview(order: OrderDraft, affected: Affected, before?: Lane): OrderDraft {
  const draft = unshown(order);
  const outcome = rows(draft.lane_definition!, affected, before).map((text, i) => ({ id: `${PREVIEW}${i + 1}`, text }));
  return {
    ...draft,
    outcome: [...draft.outcome, ...outcome],
    acceptance: [
      ...draft.acceptance,
      ...outcome.map(({ id }) => (
        { outcome: id, check: "inspect" as const, where: ".factory/factory.yaml", shows: "what the outcome says" }
      )),
    ],
    affected_orders: affected,
  };
}

/** The goal of the order that writes the lane. `homeCommit` is that of the project home, if the factory has one. */
export function laneOrderGoal(order: OrderDraft, decisions: string[], homeCommit: string | null, guide: string): string {
  const destination = homeCommit === null
    ? "Change only the `.factory/` files that the scope names. The owner merges the change."
    : `This factory is in a project home. Edit its copy, \`${HOME_COPY}/.factory/\`, and commit nothing. The owner ` +
      "applies the patch with `churn home approve`.";
  return [
    `## Destination\n\n${destination}`,
    `## Work order\n\n${JSON.stringify(unshown(order), null, 2)}`,
    ...decisions,
    guide,
  ].join("\n\n");
}

export const laneGuide = () => readFileSync(new URL("../assets/write-lane.md", import.meta.url), "utf8");
