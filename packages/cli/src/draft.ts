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
const decisions = object({
  follows: { type: "array", items: { type: "string" }, description: 'Numbers of the ADRs this work must obey, such as "0030".' },
  needs_adr: {
    anyOf: [{ type: "string" }, { type: "null" }],
    description: "A decision that no ADR covers, or one this would change, else null.",
  },
});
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

/** `schema` of a draft, which with `lanes` also asks for one of them and why. */
export function withLane<Schema extends ReturnType<typeof object>>(schema: Schema, lanes?: Record<string, string>) {
  if (!lanes) return schema;
  return object({
    ...schema.properties,
    lane: { type: "string", enum: Object.keys(lanes), description: "The lane that the work belongs to." },
    lane_reason: text("Why the work belongs to that lane."),
  });
}

export interface OrderDraft {
  /** Both only in a factory that declares lanes. The curator proposes; the owner may choose another lane. */
  lane?: string;
  lane_reason?: string;
  title: string;
  kind: "feat" | "fix" | "refactor" | "docs" | "test" | "chore" | "spike";
  need: string;
  evidence: { claim: string; file: string; quote: string }[];
  outcome: { id: string; text: string }[];
  acceptance: { outcome: string; check: "test" | "command" | "inspect"; where: string; shows: string }[];
  scope: { change: string[]; add: string[]; leave: string[] };
  decisions: { follows: string[]; needs_adr: string | null };
  assumptions: { field: string; text: string; kind: keyof typeof KINDS }[];
  decided: { field: string; text: string }[];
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
    items: object({
      id: text("s1, s2, and so on."),
      title,
      kind,
      change: text("What this slice changes."),
      outcome: text("One thing that is true after it merges and false before."),
      proof: object({ check, where, shows }, "How the factory proves the outcome."),
      touches: paths("Existing files it changes."),
      adds: paths("Files it creates."),
      after: { type: "array", items: { type: "string" }, description: "Ids of the slices that must merge first." },
    }),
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
  }[];
}

export const questions = object({
  questions: {
    type: "array",
    items: object({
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
      default: text("The option you assume if the owner does not answer."),
      blocks: { type: "boolean", description: "True if a wrong guess would change what gets built." },
    }),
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
    default: string;
    blocks: boolean;
  }[];
}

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
const collapse = (value: string) => value.replace(/\s+/g, " ").trim();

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

  const names = new Set(
    rules.publicNames.flatMap((expression) =>
      texts.flatMap((value) => Array.from(value.matchAll(new RegExp(expression, "g")), (match) => match[0])),
    ),
  );
  for (const name of names) {
    if (rules.answers.includes(name) || rules.exists(name)) continue;
    problems.push(
      `"${name}" is a new public name that neither the repository nor the owner's answers contain; ask the owner, with your proposed name as the first option.`,
    );
  }

  if (decided.length && !rules.answers) problems.push("decided must be empty until the owner has answered a question.");
  return problems;
}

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
  for (const path of order.scope.change) {
    if (inside("scope.change", path)) isFile("scope.change", path);
  }
  for (const path of order.scope.add) {
    if (inside("scope.add", path) && exists(path)) problems.push(`The path "${path}" in scope.add already exists.`);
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
    problems.push(`This work order names ${files} files, over the limit of ${MAX_FILES}; propose a feature that splits it.`);
  }
  const texts = [
    order.title,
    ...order.outcome.map((outcome) => outcome.text),
    ...order.acceptance.flatMap(({ where, shows }) => [where, shows]),
  ];
  problems.push(...unasked(order, texts, rules), ...laneProblems(order, rules));
  return problems;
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

  const texts = [
    feature.title,
    ...slices.flatMap(({ title, change, outcome, proof }) => [title, change, outcome, proof.where, proof.shows]),
  ];
  problems.push(...unasked(feature, texts, rules), ...laneProblems(feature, rules));
  return problems;
}
