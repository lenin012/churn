// What the owner reads of a lane definition before Hand in, and the goal of the order that writes it (ADR 0086).
import { readFileSync } from "node:fs";
import type { LaneDefinitionDraft, OrderDraft } from "./draft.ts";
import { HOME_COPY } from "./home-patch.ts";

const PREVIEW = "lane_definition.";

type Affected = NonNullable<OrderDraft["affected_orders"]>;

function rows({ operation, lane, goal, stages, new_roles, checks, approvals }: LaneDefinitionDraft, affected: Affected) {
  if (operation === "remove") {
    return [
      `Remove the lane "${lane}".`,
      ...affected.map(({ order, title, state }) => `The ${state} order ${order}, "${title}", is in the lane "${lane}".`),
      `Warning: removing the lane "${lane}" blocks the landing of its orders until the lane is back.`,
    ];
  }
  return [
    `${operation === "add" ? "Add" : "Change"} the lane "${lane}".`,
    `Its goal: ${goal}`,
    ...stages.map(({ id, role, purpose, checks }) =>
      `Stage ${id}, by the role ${role}: ${purpose} Checks: ${checks.join(", ") || "none"}.`),
    ...new_roles.map(({ name, kind, instructions }) => `New role ${name}, of kind ${kind}: ${instructions}`),
    ...checks.map(({ name, run }) => `Added check ${name} runs \`${run}\`.`),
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

/** The draft with its lane definition as outcomes, which every client shows. `affected` are the orders in the lane. */
export function withPreview(order: OrderDraft, affected: Affected): OrderDraft {
  const draft = unshown(order);
  const outcome = rows(draft.lane_definition!, affected).map((text, i) => ({ id: `${PREVIEW}${i + 1}`, text }));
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
