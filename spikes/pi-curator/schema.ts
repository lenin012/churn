// The curator's two answers, and the check of a work order against the repository.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import { Type, type Static } from "typebox";

const text = (description: string) => Type.String({ minLength: 1, description });
const paths = (description: string) => Type.Array(Type.String({ minLength: 1 }), { description });

export const KINDS = {
  public_name:
    "A name that users or other code will see or type: an error code, an option, an export, a command, a flag, a field.",
  breaking: "Whether, or how far, to change or remove behavior that existing users may rely on.",
  behavior: "What the software does in a case the request leaves open.",
  placement: "Where code or tests go.",
  internal: "How it is built inside; no user can tell.",
};

export const workOrder = Type.Object({
  title: Type.String({ minLength: 1, maxLength: 70, description: "A plain sentence that names the change." }),
  kind: Type.Enum(["feat", "fix", "refactor", "docs", "test", "chore"], { description: "The kind of change." }),
  need: text("What is wrong or missing today, in the owner's terms, with no solution in it."),
  evidence: Type.Array(
    Type.Object({
      claim: text("One thing the repository shows."),
      file: text("The file's path from the repository root."),
      quote: text("One line copied from that file, word for word."),
    }),
    { minItems: 1, description: "What the repository shows that bears on the need." },
  ),
  outcome: Type.Array(
    Type.Object({
      id: text("o1, o2, and so on."),
      text: text("Something a test, a command, or a reader can observe."),
    }),
    { minItems: 1, description: "What is true when the work is done." },
  ),
  acceptance: Type.Array(
    Type.Object({
      outcome: text("The id of the outcome this proves."),
      check: Type.Enum(["test", "command", "inspect"], { description: "How the outcome is checked." }),
      where: text("A test file's path, which may be new, or the exact command."),
      shows: text("What the check shows when the outcome holds."),
    }),
    { description: "How the factory proves each outcome." },
  ),
  scope: Type.Object({
    change: paths("Existing files expected to change."),
    add: paths("New files."),
    leave: paths("Paths or globs that must not change."),
  }),
  decisions: Type.Object({
    follows: Type.Array(Type.String(), { description: 'Numbers of the ADRs this work must obey, such as "0030".' }),
    needs_adr: Type.Union([Type.String(), Type.Null()], {
      description: "A decision that no ADR covers, or one this would change, else null.",
    }),
  }),
  assumptions: Type.Array(
    Type.Object({
      field: text('The field the guess is about, such as "outcome.o1" or "scope.leave".'),
      text: text("The guess."),
      kind: Type.Enum(Object.keys(KINDS) as (keyof typeof KINDS)[], {
        description: Object.entries(KINDS).map(([kind, meaning]) => `${kind}: ${meaning}`).join(" "),
      }),
    }),
    { description: "Guesses made instead of asking." },
  ),
  decided: Type.Array(
    Type.Object({
      field: text("The field of the work order that the answer fills."),
      text: text("The owner's answer."),
    }),
    { description: "The owner's answers that this order relies on. Empty until the owner has answered." },
  ),
  route: Type.Enum(["direct", "plan", "split"], {
    description: "direct if one session can do it, plan if it needs steps, split if it is too big for one order.",
  }),
  split: Type.Optional(
    Type.Array(
      Type.Object({ title: text("The smaller order's title."), need: text("The smaller order's need.") }),
      { description: "Only with route split: the smaller orders, in order." },
    ),
  ),
});

export const questions = Type.Object({
  questions: Type.Array(
    Type.Object({
      field: text("The field of the work order that the answer fills."),
      question: text("The question to the owner."),
      options: Type.Array(Type.String({ minLength: 1 }), {
        minItems: 2,
        maxItems: 4,
        description: "Possible answers, your recommendation first.",
      }),
      default: text("The option you assume if the owner does not answer."),
      blocks: Type.Boolean({ description: "True if a wrong guess would change what gets built." }),
    }),
    { minItems: 1, maxItems: 4, description: "What only the owner can tell." },
  ),
});

export type WorkOrder = Static<typeof workOrder>;
export type Questions = Static<typeof questions>;

const leaves = (path: string) => isAbsolute(path) || path.split("/").includes("..");
const collapse = (value: string) => value.replace(/\s+/g, " ").trim();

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

function unasked(order: WorkOrder, rules: Rules): string[] {
  const problems: string[] = [];
  for (const { field, kind } of order.assumptions) {
    if (!rules.mustAsk.includes(kind)) continue;
    problems.push(
      `The assumption on ${field} is a ${kind} decision. In this repository the owner decides those: call ask_owner about it.`,
    );
  }

  const texts = [
    order.title,
    ...order.outcome.map((outcome) => outcome.text),
    ...order.acceptance.flatMap(({ where, shows }) => [where, shows]),
  ];
  const names = new Set(
    rules.publicNames.flatMap((expression) =>
      texts.flatMap((value) => Array.from(value.matchAll(new RegExp(expression, "g")), (match) => match[0])),
    ),
  );
  for (const name of names) {
    if (rules.answers.includes(name) || rules.exists(name)) continue;
    problems.push(
      `"${name}" is a new public name that the repository does not have. The owner decides public names: call ask_owner, with your proposed name as the first option.`,
    );
  }

  if (order.decided.length && !rules.answers) {
    problems.push("decided must be empty until the owner has answered a question.");
  }
  return problems;
}

/** One sentence per problem of the order against the files under `repo`, and against `rules`. */
export function ground(order: WorkOrder, repo: string, rules?: Rules): string[] {
  const problems: string[] = [];
  const inside = (field: string, path: string) => {
    if (!leaves(path)) return true;
    problems.push(`${field} "${path}" leaves the repository.`);
    return false;
  };
  const exists = (path: string) => existsSync(join(repo, path));
  const adrDir = join(repo, "docs/adr");
  const adrs = existsSync(adrDir) ? readdirSync(adrDir).filter((name) => name.endsWith(".md")) : [];
  const refuseSuperseded = (name: string) => {
    const status = readFileSync(join(adrDir, name), "utf8").match(/^- Status: superseded.*$/m)?.[0];
    if (!status) return;
    const by = status.match(/by \[?(\d+)/)?.[1];
    problems.push(`ADR ${name.split("-")[0]} is superseded${by ? ` by ${by}` : ""}; do not rely on it.`);
  };

  for (const { file, quote } of order.evidence) {
    if (!inside("evidence.file", file)) continue;
    if (!exists(file) || !statSync(join(repo, file)).isFile()) {
      problems.push(`evidence.file "${file}" is not a file in the repository.`);
      continue;
    }
    const adr = adrs.find((name) => normalize(file) === `docs/adr/${name}`);
    if (adr) refuseSuperseded(adr);
    if (!collapse(quote) || !collapse(readFileSync(join(repo, file), "utf8")).includes(collapse(quote))) {
      problems.push(`The quote "${quote}" does not occur in ${file}.`);
    }
  }
  for (const path of order.scope.change) {
    if (inside("scope.change", path) && !exists(path)) problems.push(`scope.change "${path}" does not exist.`);
  }
  for (const path of order.scope.add) {
    if (inside("scope.add", path) && exists(path)) problems.push(`scope.add "${path}" already exists.`);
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

  for (const number of order.decisions.follows) {
    const adr = adrs.find((name) => name.startsWith(`${number}-`));
    if (adr) refuseSuperseded(adr);
    else problems.push(`decisions.follows "${number}" has no file docs/adr/${number}-*.md.`);
  }

  const split = order.split?.length ?? 0;
  if (order.route === "split" && !split) problems.push("route is split, but split is empty.");
  if (order.route !== "split" && split) problems.push(`split is filled, but route is ${order.route}.`);
  if (rules) problems.push(...unasked(order, rules));
  return problems;
}
