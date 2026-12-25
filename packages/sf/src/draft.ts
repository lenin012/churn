// The curator's work order draft, and its check against the repository (ADR 0032).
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
const kind = { type: "string", enum: ["feat", "fix", "refactor", "docs", "test", "chore"], description: "The kind of change." };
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
const assumptions = {
  type: "array",
  items: object({
    field: text('The field the guess is about, such as "outcome.o1" or "scope.leave".'),
    text: text("The guess."),
    kind: {
      type: "string",
      enum: Object.keys(KINDS),
      description: Object.entries(KINDS).map(([kind, meaning]) => `${kind}: ${meaning}`).join(" "),
    },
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
      where: text("A test file's path, which may be new, or the exact command."),
      shows: text("What the check shows when the outcome holds."),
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

export interface OrderDraft {
  title: string;
  kind: "feat" | "fix" | "refactor" | "docs" | "test" | "chore";
  need: string;
  evidence: { claim: string; file: string; quote: string }[];
  outcome: { id: string; text: string }[];
  acceptance: { outcome: string; check: "test" | "command" | "inspect"; where: string; shows: string }[];
  scope: { change: string[]; add: string[]; leave: string[] };
  decisions: { follows: string[]; needs_adr: string | null };
  assumptions: { field: string; text: string; kind: keyof typeof KINDS }[];
  decided: { field: string; text: string }[];
}

export const questions = object({
  questions: {
    type: "array",
    items: object({
      field: text("The field of the work order that the answer fills."),
      question: text("The question to the owner."),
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
  questions: { field: string; question: string; options: string[]; default: string; blocks: boolean }[];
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
  const isFile = (field: string, path: string) => {
    if (exists(path) && statSync(join(repo, path)).isFile()) return true;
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

  return { problems, inside, exists, isFile };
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
  problems.push(...unasked(order, texts, rules));
  return problems;
}
