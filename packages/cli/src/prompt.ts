import type { FactoryDefinition } from "@churn/contracts";
import { type Event, type MergeFailure, orderHistory, type Provenance, REJECTIONS, type ReferencedOrderLanding } from "./db.ts";
import { ownerGate } from "./owner-gate.ts";

const OLD_SUMMARY_LINES = 3;

/** Whether and how the order was handed in, from what is recorded and nothing else. */
function handInLine({ order, provenance, createdAt, request }: ReturnType<typeof orderHistory>): string {
  const lane = `lane: ${(request ? request.lane : order.lane) ?? "default route"}`;
  if (!request) {
    return provenance === "owner_order"
      ? `Hand in: none needed, the owner created this order directly at ${createdAt}; ${lane}`
      : `Hand in: not recorded for this order; ${lane}`;
  }
  const actors: Partial<Record<Provenance, string>> = {
    owner_hand_in: "explicit, by the owner,",
    automatic_hand_in: "automatic, as a clean draft of the owner's own request,",
    grant_hand_in: "by the factory under the owner's grant, not by the owner,",
  };
  const actor = provenance && actors[provenance];
  const how = actor ? `${actor} at ${request.at}` : `done at ${request.at}, actor unknown (not recorded)`;
  return `Hand in: ${how}; request origin: ${request.origin}; ${lane}`;
}

/** What the foreman is told about an event. The tables are the truth, not the model's memory. */
export function eventPrompt(
  history: ReturnType<typeof orderHistory>,
  event: Event,
  { roles, attempts, review, lane, referencedOrders }: {
    roles: string[]; attempts: number; review?: boolean; lane?: NamedLane; referencedOrders?: ReferencedOrderLanding[];
  },
): string {
  const { order, tasks, commit, proofs } = history;
  const indented = (text: string) => text.trim().replace(/^/gm, "    ");
  const summary = (attemptId: string, text: string) => {
    const lines = text.trim().split("\n");
    if (attemptId === history.newestAttempt || lines.length <= OLD_SUMMARY_LINES) return text;
    return [...lines.slice(0, OLD_SUMMARY_LINES), "[cut]"].join("\n");
  };
  const shownTasks = tasks.map((task) =>
    [
      task.retired
        ? `Task ${task.n}: ${task.role}, ${task.state}, retired by ${task.retired.by} at ${task.retired.at}: ` +
          `${task.retired.reason}\n  It counts as settled: this is no reason to run it again or to block the order.`
        : `Task ${task.n}: ${task.role}, ${task.state}, attempts left: ${Math.max(0, attempts - task.used)}`,
      ...(task.stage ? [`  Stage: ${task.stage}`] : []),
      "  Brief:",
      indented(task.brief),
      ...task.attempts.flatMap((a) => [
        `  Attempt ${a.attemptId}: ${a.result}${a.outcome ? `, outcome ${a.outcome}` : ""}`,
        ...(a.summary ? [indented(summary(a.attemptId, a.summary))] : []),
      ]),
    ].join("\n"),
  );
  const checks = (list: { name: string; passed: boolean }[]) =>
    list.map((p) => `${p.name} ${p.passed ? "passed" : "failed"}`).join(", ") || "none";

  return [
    `Work order ${order.orderId}: ${order.title}`,
    `State: ${order.state}${order.reason ? ` (${order.reason})` : ""}`,
    handInLine(history),
    `Direct: ${history.direct ? "yes" : "no"}`,
    `Goal:\n${indented(order.goal)}`,
    `Roles that may have a task: ${roles.join(", ")}`,
    ...(lane ? [laneSection(lane)] : []),
    shownTasks.length ? shownTasks.join("\n") : "Tasks: none yet",
    ...(referencedOrders?.length ? [[
      "Referenced work orders:",
      ...referencedOrders.map(({ orderId, state, commit }) => `  ${orderId}: ${state ?? "not found here"}${commit ? `, landing commit ${commit}` : ""}`),
      "Use a merged record with a landing commit to satisfy the plan dependency without asking the owner for proof. " +
        "Missing, unmerged, and merged records without a landing commit leave the existing wait or block behavior in effect.",
    ].join("\n")] : []),
    ...(history.revision
      ? [
          "Revision: the owner sent the change back, and " +
            `${history.revision.missing === "work" ? "no task has revised it since" : "the revision has no review"}. ` +
            `No earlier approval counts. The owner's words:\n${indented(history.revision.text)}`,
        ]
      : []),
    `Proofs of the newest commit${commit ? ` ${commit.slice(0, 7)}` : ""}: ${checks(proofs)}`,
    ...(review ? [`Review: ${reviewLine(history)}`] : []),
    ...(event.kind === "input" && event.payload.answer === undefined &&
      (event.payload.say || event.payload.revisesAfter !== undefined || event.payload.delegated)
      ? ["On this reply, add_task may name waiting or failed earlier tasks in replaces. They are retired atomically with the new task; reviews and landing-order tester-fixers cannot be retired. The new task must pass to satisfy review, send-back and landing requirements."]
      : []),
    `Event: ${describe(history, event, checks, Boolean(review))}`,
  ].join("\n\n");
}

/** `definition` is the one that work in the lane sees. */
interface NamedLane {
  id: string;
  goal: string;
  definition: FactoryDefinition;
}

/** The foreman's instructions speak of the top-level blueprint, so a named lane's route is told with each event. */
function laneSection({ id, goal, definition }: NamedLane): string {
  const { start, stages, checks, roles } = definition;
  const list = (names: string[]) => names.join(", ") || "none";
  return [
    `Lane: ${id}`,
    `  Goal: ${goal.trim().replace(/\n/g, "\n    ")}`,
    `  Entry stage: ${start}`,
    "  Stages:",
    ...Object.values(stages).flatMap(({ name, role, checks, gate, to }) => [
      `    ${name}: worker ${role} (${roles[role]!.kind}); checks: ${list(checks)}; gate: ` +
        (gate ? `${gate.name}, opened by ${list(gate.openOn)}, answered with ${list(gate.answers)}` : "none"),
      ...to.map((edge) => `      to ${edge.to} on ${list(edge.outcomes)}${edge.when ? `: ${edge.when}` : ""}`),
    ]),
    `  Landing needs these checks: ${list(Object.keys(checks))}`,
    "Work starts at the entry stage. Where your instructions name a planner, implementer, reviewer or tester-fixer, use " +
      "this lane's worker of that kind, and skip a kind that the lane lacks.",
    "Where the lane's route and the ordinary route of the roles differ, the lane's route wins. Where stages share a role, " +
      "give add_task the `stage`.",
    ...(ownerGate(definition)
      ? ["The factory opens the owner gate itself when the review approves, and lands the order after the owner's " +
        "approval. Never ask for that merge yourself."]
      : []),
  ].join("\n");
}

// It says what the numbers count, because a bare "0 of 3" reads as none left.
const counted = (rejections: number) =>
  `rejections since the owner's last input: ${rejections}; the order blocks at ${REJECTIONS}`;

const oneReview = (verifier: string) =>
  `this feature is one work order: it gets one review of the whole change, then a ${verifier} task, and no second review. A failed ${verifier} may be replaced on a qualifying reply; its replacement must pass`;

function reviewLine(
  { reviews, rejections, tasks, approvalCounts, ungated, landing, verifier, revision }: ReturnType<typeof orderHistory>,
): string {
  // The first task of a landing order is its tester-fixer's.
  if (landing) return `none needed: the slices were reviewed, and only the ${tasks[0]!.role} works on this landing order`;
  const latest = reviews.at(-1);
  if (verifier) {
    if (!latest) return `none yet; ${oneReview(verifier)}`;
    if (revision) return `done; the owner sent the change back to the ${verifier}, and there is no second review`;
    const then = approvalCounts ? `the ${verifier} has passed since, so it can merge` : `its report goes to the ${verifier}`;
    return `done; ${then}`;
  }
  if (!latest) return "none yet";
  const verdict =
    latest.outcome === "approve" ? "approved" : `asked for changes (${counted(rejections)})`;
  const later = tasks.filter((task) => task.n > latest.task);
  if (latest.outcome === "approve" && ungated) {
    return `the latest one ${verdict}, but it does not count, because ${ungated}: ` +
      "the change needs a new review once every task has passed";
  }
  if (!later.length) return `the latest one ${verdict}`;
  const counts = approvalCounts && later.every((task) => task.state === "passed" || task.retired);
  return `the latest one ${verdict}; tasks were added after it${counts ? ", and it still counts" : ""}`;
}

function describe(
  history: ReturnType<typeof orderHistory>,
  { eventId, kind, payload }: Event,
  checks: (list: { name: string; passed: boolean }[]) => string,
  review: boolean,
): string {
  // Before the first input: an order made with `churn start` may have the revision as its first.
  if (kind === "input" && payload.revisesAfter !== undefined) {
    // The first task of a landing order is its tester-fixer's.
    const verifier = history.landing ? history.tasks[0]!.role : history.verifier;
    const fixer = review
      ? "the role that fixes a review's findings (the spiker for a spike; in a lane, the role of the stage that " +
        "changes_requested leads to)"
      : "the role that did the work";
    const task = verifier
      ? `Add one task for the ${verifier} and start it; there is no second review.`
      : `Add one task and start it, in ${fixer}.`;
    return `the owner sent the change back, and this approves nothing. ${task} The factory adds the owner's words to ` +
      "that task's brief. Add no reviewer before the task passes, and do not merge.";
  }
  if (kind === "input" && payload.answer !== undefined) {
    return `the owner answered "${payload.answer}" at the owner gate, which leads to stage "${payload.to}". ` +
      `The owner's directions:\n${payload.directions}`;
  }
  if (kind === "input") {
    return eventId === history.firstInput
      ? "a new work order. Its goal is above."
      : `${payload.delegated ? "the factory, under the owner's grant and not the owner, says" : "the owner says"}:\n${payload.text.trim()}`;
  }
  if (kind === "merge_failed") {
    const failure: MergeFailure = payload;
    const why =
      failure.cause === "conflict"
        ? `the branch conflicts with the target in ${failure.files.join(", ")}`
        : failure.cause === "review"
          ? `the change needs a new review${failure.why ? `, because ${failure.why}` : ""}`
          : `the checks ${failure.checks.map((check) => check.name).join(", ")} failed on the commit rebased onto the target`;
    return `the merge failed: ${why}. Nothing was merged. No task is left to run, so fixing it needs a new task.`;
  }
  const attemptId = eventId.slice("ended:".length);
  const task = history.tasks.find((t) => t.attempts.some((a) => a.attemptId === attemptId))!;
  const verdict = history.reviews.find((r) => r.attemptId === attemptId)?.outcome;
  return [
    `attempt ${attemptId} of task ${task.n} (${task.role}) ended.`,
    ...(verdict && history.verifier ? [`The one review of the whole change is done; the ${history.verifier} is next.`] : []),
    ...(verdict === "approve" && !history.verifier ? ["The review approved the change."] : []),
    ...(verdict === "changes_requested" && !history.verifier
      ? [`The review asked for changes (${counted(history.rejections)}).`]
      : []),
    `Result: ${payload.result}. Outcome: ${payload.outcome ?? "none"}. Checks: ${checks(payload.proofs)}.`,
    ...(payload.error ? [`Error: ${payload.error}`] : []),
    `Task ${task.n} is now ${task.state}${task.retired ? " and retired" : ""}.`,
  ].join(" ");
}
