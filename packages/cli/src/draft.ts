// The curator's work order and feature drafts, and their checks against the repository (ADR 0032).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";

export const KINDS = {
  public_name:
    "A name that users or other code will see or type: an error code, an option, an export, a command, a flag, a field.",
  breaking: "Whether, or how far, to change or remove behavior that existing users may rely on.",
  behavior: "What the software does in a case the request leaves open.",
  placement: "Where code or tests go.",
  internal: "How it is built inside; no user can tell.",
};

const object = (properties: Record<string, object>, description?: string) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  ...(description && { description }),
});
const text = (description: string) => ({ type: "string", minLength: 1, description });
const paths = (description: string) => ({ type: "array", items: { type: "string", minLength: 1 }, description });

const title = { type: "string", minLength: 1, maxLength: 70, description: "A plain sentence that names the change." };
const kind = {
  type: "string",
  enum: ["feat", "fix", "refactor", "docs", "test", "chore", "spike"],
  description: "The kind of change. A spike's result is evidence for a decision, not a change to the product.",
};
const need = text("What is wrong or missing today, in the owner's terms, with no solution in it.");
const evidence = {
  type: "array",
  items: object({
    claim: text("One thing the repository shows."),
    file: text("The file's path from the repository root."),
    quote: text("One line copied from that file, word for word."),
  }),
  minItems: 1,
  description: "What the repository shows that bears on the need.",
};
const needsAdr = (description: string) => ({
  anyOf: [{ type: "string" }, { type: "null" }, { type: "array", items: { type: "string", minLength: 1 }, minItems: 1 }],
  description,
});
const decisions = object({
  follows: { type: "array", items: { type: "string" }, description: 'Numbers of the ADRs this work must obey, such as "0030".' },
  needs_adr: needsAdr(
    "A decision that no ADR covers, or one this would change. null means none, a string means one ADR, and a list means one ADR per entry.",
  ),
});

/** One description for each ADR that `needs` asks for. */
export function adrsOf(needs: string | string[] | null | undefined): string[] {
  return needs === null || needs === undefined ? [] : typeof needs === "string" ? [needs] : needs;
}
const decisionKind = {
  type: "string",
  enum: Object.keys(KINDS),
  description: Object.entries(KINDS).map(([kind, meaning]) => `${kind}: ${meaning}`).join(" "),
};
const assumptions = {
  type: "array",
  items: object({
    field: text('The field the guess is about, such as "outcome.o1" or "scope.leave".'),
    text: text("The guess."),
    kind: decisionKind,
  }),
  description: "Guesses made instead of asking.",
};
const decided = {
  type: "array",
  items: object({
    field: text("The field of the work order that the answer fills."),
    text: text("The owner's answer."),
  }),
  description: "The owner's answers that this order relies on. Empty until the owner has answered.",
};
const check = { type: "string", enum: ["test", "command", "inspect"], description: "How the outcome is checked." };
const where = text("A test file's path, which may be new, or the exact command.");
const shows = text("What the check shows when the outcome holds.");

export const orderDraft = object({
  title,
  kind,
  need,
  evidence,
  outcome: {
    type: "array",
    items: object({
      id: text("o1, o2, and so on."),
      text: text("Something a test, a command, or a reader can observe."),
    }),
    minItems: 1,
    description: "What is true when the work is done.",
  },
  acceptance: {
    type: "array",
    items: object({
      outcome: text("The id of the outcome this proves."),
      check,
      where,
      shows,
    }),
    description: "How the factory proves each outcome.",
  },
  scope: object({
    change: paths("Existing files expected to change."),
    add: paths("New files."),
    leave: paths("Paths or globs that must not change."),
  }),
  decisions,
  assumptions,
  decided,
});

const sliceProperties = {
  id: text("s1, s2, and so on."),
  title,
  kind,
  change: text("What this slice changes."),
  outcome: text("One thing that is true after it merges and false before."),
  proof: object({ check, where, shows }, "How the factory proves the outcome."),
  touches: paths("Existing files it changes."),
  adds: paths("Files it creates."),
  after: { type: "array", items: { type: "string" }, description: "Ids of the slices that must merge first." },
};
const slice = object({
  ...sliceProperties,
  needs_adr: needsAdr("The descriptions from decisions.needs_adr that this slice writes, copied from there."),
});

const list = (properties: Record<string, object>, description: string) => ({
  type: "array",
  items: object(properties),
  description,
});

/** The kinds that a lane's new role may have: a factory has one foreman. */
const NEW_ROLE_KINDS = ["triage", "spec", "implement", "review", "verify", "custom"];
/** Marked by their folder's name, and used by no stage. */
const STAGELESS = ["curator", "lead", "driver"];

export const laneDefinitionDraft = object(
  {
    operation: { type: "string", enum: ["add", "change", "remove"], description: "What happens to the lane." },
    lane: text("The lane's id: lower-case letters, digits and hyphens."),
    goal: { type: "string", description: 'What the lane is for; "" to remove it.' },
    stages: list(
      {
        id: text("The stage's id."),
        role: text("The role that works at this stage."),
        purpose: text("What the stage does."),
        checks: paths("Names of the checks the stage runs."),
      },
      "The stages in order, as the lane will be.",
    ),
    new_roles: list(
      {
        name: text("The role's name."),
        kind: { type: "string", enum: NEW_ROLE_KINDS, description: "The role's kind." },
        why: text("Why no declared role will do."),
        instructions: text("A summary of the role's instructions."),
      },
      "Roles that the factory does not declare yet.",
    ),
    checks: list(
      { name: text("The check's name."), run: text("The command."), why: text("Why the lane needs it.") },
      "The checks to add.",
    ),
    approvals: list(
      { stage: text("The id of the stage."), asks: text("What the owner is asked.") },
      "Owner gates; may be empty.",
    ),
  },
  "A change to one lane of the factory's definition.",
);

/** `schema` of a draft, which with `lanes` also asks for one of them and why. */
export function withLane<Schema extends ReturnType<typeof object>>(schema: Schema, lanes?: Record<string, string>) {
  if (!lanes) return schema;
  return object({
    ...schema.properties,
    lane: { type: "string", enum: Object.keys(lanes), description: "The lane that the work belongs to." },
    lane_reason: text("Why the work belongs to that lane."),
  });
}

/** `schema` of a work order, which may also propose a lane definition. Such a draft has no `lane`. */
export function withLaneDefinition<Schema extends ReturnType<typeof object>>(schema: Schema) {
  return {
    ...schema,
    properties: { ...schema.properties, lane_definition: laneDefinitionDraft },
    required: schema.required.filter((key) => key !== "lane" && key !== "lane_reason"),
  };
}

export interface OrderDraft {
  /** Both only in a factory that declares lanes. The curator proposes; the owner may choose another lane. */
  lane?: string;
  lane_reason?: string;
  /** A change to a lane itself; such an order is in no lane. */
  lane_definition?: LaneDefinitionDraft;
  /** The orders in a lane to be removed, as the owner was shown them. Only Churn writes it. */
  affected_orders?: { order: string; title: string; state: string }[];
  title: string;
  kind: "feat" | "fix" | "refactor" | "docs" | "test" | "chore" | "spike";
  need: string;
  evidence: { claim: string; file: string; quote: string }[];
  outcome: { id: string; text: string }[];
  acceptance: { outcome: string; check: "test" | "command" | "inspect"; where: string; shows: string }[];
  scope: { change: string[]; add: string[]; leave: string[] };
  decisions: { follows: string[]; needs_adr: string | string[] | null };
  assumptions: { field: string; text: string; kind: keyof typeof KINDS }[];
  decided: { field: string; text: string }[];
}

export interface LaneDefinitionDraft {
  operation: "add" | "change" | "remove";
  lane: string;
  goal: string;
  /** In order, as the lane will be. */
  stages: { id: string; role: string; purpose: string; checks: string[] }[];
  /** `instructions` is a summary. */
  new_roles: { name: string; kind: string; why: string; instructions: string }[];
  /** Additions only. */
  checks: { name: string; run: string; why: string }[];
  /** Owner gates; may be empty. */
  approvals: { stage: string; asks: string }[];
}

export const featureDraft = object({
  title,
  need,
  evidence,
  decisions,
  assumptions,
  decided,
  slices: {
    type: "array",
    items: { ...slice, required: slice.required.filter((key) => key !== "needs_adr") },
    minItems: 2,
    description: "The slices, in the order they merge.",
  },
});

export interface FeatureDraft
  extends Pick<OrderDraft,
    "lane" | "lane_reason" | "title" | "need" | "evidence" | "decisions" | "assumptions" | "decided"> {
  slices: {
    id: string;
    title: string;
    kind: OrderDraft["kind"];
    change: string;
    outcome: string;
    proof: { check: "test" | "command" | "inspect"; where: string; shows: string };
    touches: string[];
    adds: string[];
    after: string[];
    needs_adr?: string | string[] | null;
  }[];
}

const question = object({
  field: text("The field of the work order that the answer fills."),
  question: text("The question to the owner."),
  kind: decisionKind,
  options: {
    type: "array",
    items: { type: "string", minLength: 1 },
    minItems: 2,
    maxItems: 4,
    description: "Possible answers, your recommendation first.",
  },
  default: text("The option you assume if the owner does not answer. Leave it out if you would assume none."),
  blocks: { type: "boolean", description: "True if a wrong guess would change what gets built." },
});

export const questions = object({
  questions: {
    type: "array",
    items: { ...question, required: question.required.filter((key) => key !== "default") },
    minItems: 1,
    maxItems: 4,
    description: "What only the owner can tell.",
  },
});

export interface Questions {
  questions: {
    field: string;
    question: string;
    /** Absent in questions that were stored before they had one. */
    kind?: keyof typeof KINDS;
    options: string[];
    default?: string;
    blocks: boolean;
  }[];
}

/** A question's default that the curator assumed without asking the owner (ADR 0097). */
export interface TakenDefault {
  field: string;
  question: string;
  kind: keyof typeof KINDS;
  default: string;
  options: string[];
  /** When the default was taken, in ISO time. */
  at: string;
}

/** What tells whether a question or a guess is the owner's to decide. */
export type NameRules = Pick<Rules, "mustAsk" | "publicNames" | "answers" | "exists">;

export interface Rules {
  /** Kinds the owner decides. */
  mustAsk: string[];
  /** Regular expressions; a match is a public name. */
  publicNames: string[];
  /** The text of the owner's answers so far, or "". */
  answers: string;
  /** Whether the name occurs anywhere in the repository. */
  exists(name: string): boolean;
  /** The goal of each declared lane, by id; absent in a factory without lanes. */
  lanes?: Record<string, string>;
  /** What the factory declares now; without it no draft may carry `lane_definition`. */
  definition?: DefinitionFacts;
  /** The owner's own request text, or "" for an external request. */
  request?: string;
}

export interface DefinitionFacts {
  lanes: Record<string, { goal: string; stages: { id: string; role: string; checks: string[] }[]; checks: string[] }>;
  roles: Record<string, { kind: string; description: string }>;
  /** Factory-wide. */
  checks: string[];
  /** Paths such as .factory/factory.yaml. */
  files: string[];
}

export function operationProblem(
  operation: LaneDefinitionDraft["operation"],
  lane: string,
  declared: string[],
): string | undefined {
  if (operation === "add") {
    return declared.includes(lane) ? `The lane "${lane}" is already declared, so it cannot be added.` : undefined;
  }
  return declared.includes(lane) ? undefined : `The lane "${lane}" is not declared, so there is nothing to ${operation}.`;
}

const LANE_ID = /^[a-z][a-z0-9-]*$/;

const repeated = (values: string[]) => new Set(values.filter((value, index) => values.indexOf(value) !== index));

function stageProblems(draft: LaneDefinitionDraft, definition: DefinitionFacts): string[] {
  const { operation, lane, goal, stages, new_roles, checks, approvals } = draft;
  const problems: string[] = [];
  if (!goal.trim()) problems.push("lane_definition needs a goal.");
  if (!stages.length) problems.push("lane_definition needs at least one stage.");
  for (const id of repeated(stages.map((stage) => stage.id))) problems.push(`Stage id ${id} is used twice.`);

  const newRoles = new Set(new_roles.map((role) => role.name));
  for (const name of repeated(new_roles.map((role) => role.name))) problems.push(`The new role ${name} appears twice.`);
  for (const name of newRoles) {
    if (Object.hasOwn(definition.roles, name)) problems.push(`The new role ${name} is declared already.`);
    if (!stages.some((stage) => stage.role === name)) problems.push(`No stage uses the new role ${name}.`);
  }
  for (const { name, kind } of new_roles) {
    if (!NEW_ROLE_KINDS.includes(kind)) {
      problems.push(`The new role ${name} has kind ${kind}; it must be one of: ${NEW_ROLE_KINDS.join(", ")}.`);
    }
  }

  const added = checks.map((check) => check.name);
  for (const name of repeated(added)) problems.push(`The added check ${name} appears twice.`);
  for (const name of new Set(added)) {
    if (name.includes(":")) problems.push(`The added check ${name} must not have ":" in its name.`);
    if (definition.checks.includes(name)) problems.push(`The added check ${name} is factory-wide already.`);
  }

  const known = new Set([...definition.checks, ...added]);
  if (operation === "change" && Object.hasOwn(definition.lanes, lane)) {
    for (const name of definition.lanes[lane]!.checks) known.add(name);
  }
  for (const stage of stages) {
    if (STAGELESS.includes(stage.role)) {
      problems.push(`Stage ${stage.id} may not use the ${stage.role}.`);
    } else if (!Object.hasOwn(definition.roles, stage.role) && !newRoles.has(stage.role)) {
      problems.push(`Stage ${stage.id} has role ${stage.role}, which is neither declared nor in new_roles.`);
    }
    for (const name of stage.checks) {
      if (!known.has(name)) problems.push(`Stage ${stage.id} runs the check ${name}, which is not a check of this lane.`);
    }
  }
  for (const { stage } of approvals) {
    if (!stages.some(({ id }) => id === stage)) problems.push(`An approval names ${stage}, which is not a stage.`);
  }
  return problems;
}

function definitionProblems(order: OrderDraft, draft: LaneDefinitionDraft, rules: Rules): string[] {
  const { definition } = rules;
  if (!definition) return ["This run cannot propose a lane definition."];
  const { operation, lane, goal, stages, new_roles, checks, approvals } = draft;
  const problems: string[] = [];
  if (order.lane !== undefined || order.lane_reason !== undefined) {
    problems.push("A lane definition runs on the top-level blueprint; leave out lane and lane_reason.");
  }
  if (order.kind === "spike") problems.push("A lane definition cannot be a spike.");
  const valid = LANE_ID.test(lane);
  if (!valid) problems.push(`The lane id "${lane}" must match ${LANE_ID.source}.`);
  const wrong = operationProblem(operation, lane, Object.keys(definition.lanes));
  if (wrong) problems.push(wrong);

  if (operation !== "remove") {
    problems.push(...stageProblems(draft, definition));
  } else if (goal || stages.length || new_roles.length || checks.length || approvals.length) {
    problems.push("To remove a lane, leave goal empty and stages, new_roles, checks and approvals without entries.");
  }

  const change = order.scope.change.map((path) => normalize(path));
  const add = order.scope.add.map((path) => normalize(path));
  for (const path of [...order.scope.change, ...order.scope.add]) {
    if (!leaves(path) && !normalize(path).startsWith(".factory/")) {
      problems.push(`The path "${path}" is not under .factory/, where a lane definition makes its changes.`);
    }
  }
  if (!change.includes(".factory/factory.yaml")) problems.push("scope.change must name .factory/factory.yaml.");
  for (const name of new Set(new_roles.map((role) => role.name))) {
    const file = `.factory/workers/${name}/worker.md`;
    if (!add.includes(file)) problems.push(`scope.add must name ${file} for the new role ${name}.`);
  }

  // The id passed LANE_ID, so it is safe inside an expression.
  if (operation === "add" && valid) {
    const word = new RegExp(`(?<![\\w-])${lane}(?![\\w-])`, "i");
    if (!word.test(rules.request ?? "") && !word.test(rules.answers)) {
      problems.push(
        `The owner has not named the lane "${lane}"; ask the owner, with your proposed name as the first option.`,
      );
    }
  }
  return problems;
}

function laneProblems({ lane, lane_reason }: Pick<OrderDraft, "lane" | "lane_reason">, { lanes }: Rules): string[] {
  if (!lanes) {
    return lane === undefined && lane_reason === undefined
      ? []
      : ["This factory declares no lanes; leave out lane and lane_reason."];
  }
  return [
    ...(lane !== undefined && Object.hasOwn(lanes, lane) ? [] : [`lane must be one of: ${Object.keys(lanes).join(", ")}.`]),
    ...(lane_reason?.trim() ? [] : ["lane_reason must say why the work belongs to its lane."]),
  ];
}

const MAX_FILES = 10;

const leaves = (path: string) => isAbsolute(path) || path.split("/").includes("..");
export const collapse = (value: string) => value.replace(/\s+/g, " ").trim();

/** The public names in `texts` that neither the repository nor the owner's answers contain. */
export function newPublicNames(texts: string[], { publicNames, answers, exists }: Omit<NameRules, "mustAsk">): string[] {
  const names = new Set(
    publicNames.flatMap((expression) =>
      texts.flatMap((value) => Array.from(value.matchAll(new RegExp(expression, "g")), (match) => match[0])),
    ),
  );
  return [...names].filter((name) => !answers.includes(name) && !exists(name));
}

/** One sentence per guess or new public name that was the owner's to decide. */
function unasked(
  { assumptions, decided }: Pick<OrderDraft, "assumptions" | "decided">,
  texts: string[],
  rules: Rules,
): string[] {
  const problems: string[] = [];
  for (const { field, kind } of assumptions) {
    if (!rules.mustAsk.includes(kind)) continue;
    problems.push(
      `The assumption on ${field} is a ${kind} decision, which the owner makes in this repository; ask the owner about it.`,
    );
  }

  for (const name of newPublicNames(texts, rules)) {
    problems.push(
      `"${name}" is a new public name that neither the repository nor the owner's answers contain; ask the owner, with your proposed name as the first option.`,
    );
  }

  if (decided.length && !rules.answers) problems.push("decided must be empty until the owner has answered a question.");
  return problems;
}

/** An empty list, or a blank description: neither names an ADR. */
const namesNoAdr = (needs: string | string[] | null | undefined) =>
  (Array.isArray(needs) && !needs.length) || adrsOf(needs).some((description) => !collapse(description));

/** Checks what a work order draft and a feature share, and returns what their other checks need. */
function grounding({ evidence, decisions }: Pick<OrderDraft, "evidence" | "decisions">, repo: string) {
  const problems: string[] = [];
  const inside = (field: string, path: string) => {
    if (!leaves(path)) return true;
    problems.push(`The path "${path}" in ${field} leaves the repository.`);
    return false;
  };
  const exists = (path: string) => existsSync(join(repo, path));
  const fileAt = (path: string) => exists(path) && statSync(join(repo, path)).isFile();
  const isFile = (field: string, path: string) => {
    if (fileAt(path)) return true;
    problems.push(`The path "${path}" in ${field} is not a file in the repository.`);
    return false;
  };
  const adrDir = join(repo, "docs/adr");
  const adrs = existsSync(adrDir) ? readdirSync(adrDir).filter((name) => name.endsWith(".md")) : [];
  const refuseSuperseded = (name: string) => {
    const status = readFileSync(join(adrDir, name), "utf8").match(/^- Status: superseded.*$/m)?.[0];
    if (!status) return;
    const by = status.match(/by \[?(\d+)/)?.[1];
    problems.push(`ADR ${name.split("-")[0]} is superseded${by ? ` by ${by}` : ""}; do not rely on it.`);
  };

  const needed = adrsOf(decisions.needs_adr).map(collapse);
  if (namesNoAdr(decisions.needs_adr)) {
    problems.push("decisions.needs_adr has an empty list or a blank description; describe each ADR, or use null.");
  }
  for (const description of repeated(needed.filter(Boolean))) {
    problems.push(`decisions.needs_adr has "${description}" twice.`);
  }

  for (const { file, quote } of evidence) {
    if (!inside("evidence.file", file) || !isFile("evidence.file", file)) continue;
    const adr = adrs.find((name) => normalize(file) === `docs/adr/${name}`);
    if (adr) refuseSuperseded(adr);
    if (!collapse(quote) || !collapse(readFileSync(join(repo, file), "utf8")).includes(collapse(quote))) {
      problems.push(`The quote "${quote}" does not occur in ${file}.`);
    }
  }
  for (const number of decisions.follows) {
    const adr = adrs.find((name) => name.startsWith(`${number}-`));
    if (adr) refuseSuperseded(adr);
    else problems.push(`decisions.follows "${number}" has no file docs/adr/${number}-*.md.`);
  }

  return { problems, inside, exists, fileAt, isFile };
}

/** One sentence per problem of the draft against the files under `repo`, and against `rules`. */
export function groundOrder(order: OrderDraft, repo: string, rules: Rules): string[] {
  const { problems, inside, exists, isFile } = grounding(order, repo);
  const draft = order.lane_definition;
  // A project home's definition is not in the code repository, so the paths of a lane definition, and the `.factory/`
  // paths of any draft, are looked up in the facts.
  const facts = rules.definition && new Set(rules.definition.files.map((path) => normalize(path)));
  const declared = (path: string) => (draft || normalize(path).startsWith(".factory/") ? facts : undefined);
  for (const path of order.scope.change) {
    if (!inside("scope.change", path)) continue;
    const files = declared(path);
    if (!files) isFile("scope.change", path);
    else if (!files.has(normalize(path))) {
      problems.push(`The path "${path}" in scope.change is not a file in the repository.`);
    }
  }
  for (const path of order.scope.add) {
    if (inside("scope.add", path) && (declared(path)?.has(normalize(path)) ?? exists(path))) {
      problems.push(`The path "${path}" in scope.add already exists.`);
    }
  }
  for (const path of order.scope.leave) inside("scope.leave", path);

  const ids = new Set(order.outcome.map((outcome) => outcome.id));
  for (const { outcome, check, where } of order.acceptance) {
    if (!ids.has(outcome)) problems.push(`acceptance.outcome "${outcome}" is not the id of an outcome.`);
    if (check === "test") inside("acceptance.where", where);
  }
  for (const id of ids) {
    if (!order.acceptance.some((entry) => entry.outcome === id)) problems.push(`Outcome "${id}" has no acceptance.`);
  }

  const files = new Set([...order.scope.change, ...order.scope.add].map((path) => normalize(path))).size;
  if (files > MAX_FILES) {
    const remedy = draft ? "reuse existing roles and prompts, and do not propose a feature" : "propose a feature that splits it";
    problems.push(`This work order names ${files} files, over the limit of ${MAX_FILES}; ${remedy}.`);
  }
  const texts = [
    order.title,
    ...order.outcome.map((outcome) => outcome.text),
    ...order.acceptance.flatMap(({ where, shows }) => [where, shows]),
  ];
  if (!draft) return [...problems, ...unasked(order, texts, rules), ...laneProblems(order, rules)];
  const mustAsk = [...rules.mustAsk, "public_name", "breaking"];
  return [...problems, ...unasked(order, texts, { ...rules, mustAsk }), ...definitionProblems(order, draft, rules)];
}

/** For each slice, the slices it waits for, directly or through other slices. */
function waited(slices: FeatureDraft["slices"]) {
  const all = new Map<string, Set<string>>();
  for (const { id, after } of slices) {
    all.set(id, new Set(after.flatMap((other) => [other, ...(all.get(other) ?? [])])));
  }
  return all;
}

/** One sentence per problem of the feature against the files under `repo`, and against `rules`. */
export function groundFeature(feature: FeatureDraft, repo: string, rules: Rules): string[] {
  const { problems, inside, exists, fileAt } = grounding(feature, repo);
  const { slices } = feature;
  const waits = waited(slices);
  const waitsFor = (a: string, b: string) => waits.get(a)!.has(b);
  const named = slices.map(({ touches, adds }) => new Set([...touches, ...adds].map((path) => normalize(path))));
  const added = new Map<string, string[]>();
  for (const { id, adds } of slices) {
    for (const path of new Set(adds.map((path) => normalize(path)))) added.set(path, [...(added.get(path) ?? []), id]);
  }

  const earlier = new Set<string>();
  slices.forEach(({ id, touches, adds, after, proof }, index) => {
    const files = named[index]!;
    if (earlier.has(id)) problems.push(`Slice id ${id} is used twice.`);
    for (const other of after) {
      if (!earlier.has(other)) problems.push(`Slice ${id} is after ${other}, which is not an earlier slice.`);
    }
    earlier.add(id);
    for (const path of adds) {
      if (inside(`slice ${id}'s adds`, path) && exists(path)) {
        problems.push(`Slice ${id} adds ${path}, which already exists.`);
      }
    }
    for (const path of touches) {
      if (!inside(`slice ${id}'s touches`, path) || fileAt(path)) continue;
      if (added.get(normalize(path))?.some((other) => waitsFor(id, other))) continue;
      problems.push(
        `Slice ${id} touches ${path}, which is not a file in the repository and which no slice it waits for adds.`,
      );
    }
    if (files.size > MAX_FILES) {
      problems.push(`Slice ${id} names ${files.size} files, over the limit of ${MAX_FILES}; split it.`);
    }
    if (proof.check === "test" && inside(`slice ${id}'s proof.where`, proof.where) && !files.has(normalize(proof.where))) {
      problems.push(`Slice ${id} proves itself with ${proof.where}, which it neither touches nor adds.`);
    }
    slices.slice(0, index).forEach((other, before) => {
      if (waitsFor(id, other.id)) return;
      for (const path of files) {
        if (!named[before]!.has(path)) continue;
        problems.push(
          `Slices ${other.id} and ${id} both change ${path} and neither waits for the other; add one to the other's after, or move the change.`,
        );
      }
    });
  });
  for (const [path, ids] of added) {
    if (ids.length > 1) problems.push(`Slices ${ids.join(" and ")} both add ${path}.`);
  }

  const descriptions = (needs: string | string[] | null | undefined) => adrsOf(needs).map(collapse).filter(Boolean);
  const needed = new Set(descriptions(feature.decisions.needs_adr));
  const writers = new Map<string, string[]>();
  for (const { id, needs_adr } of slices) {
    if (namesNoAdr(needs_adr)) {
      problems.push(
        `Slice ${id}'s needs_adr has an empty list or a blank description; name each ADR that it writes, or leave it out.`,
      );
    }
    for (const description of descriptions(needs_adr)) {
      writers.set(description, [...(writers.get(description) ?? []), id]);
    }
  }
  for (const description of needed) {
    if (writers.has(description)) continue;
    problems.push(`No slice has "${description}" in its needs_adr; add it to the slice that writes that ADR.`);
  }
  for (const [description, ids] of writers) {
    if (!needed.has(description)) {
      problems.push(`Slice ${ids[0]} has "${description}" in its needs_adr, which decisions.needs_adr does not have.`);
    } else if (ids.length > 1) {
      problems.push(`The needs_adr of slices ${ids.join(" and ")} has "${description}"; give each ADR to one slice, once.`);
    }
  }

  const texts = [
    feature.title,
    ...slices.flatMap(({ title, change, outcome, proof }) => [title, change, outcome, proof.where, proof.shows]),
  ];
  if ("lane_definition" in feature) {
    problems.push("A feature cannot carry lane_definition; propose one work order.");
  }
  problems.push(...unasked(feature, texts, rules), ...laneProblems(feature, rules));
  return problems;
}
