// The curator's three answers, and the check of a work order or feature against the repository.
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

const title = Type.String({ minLength: 1, maxLength: 70, description: "A plain sentence that names the change." });
const kind = Type.Enum(["feat", "fix", "refactor", "docs", "test", "chore"], { description: "The kind of change." });
const need = text("What is wrong or missing today, in the owner's terms, with no solution in it.");
const evidence = Type.Array(
  Type.Object({
    claim: text("One thing the repository shows."),
    file: text("The file's path from the repository root."),
    quote: text("One line copied from that file, word for word."),
  }),
  { minItems: 1, description: "What the repository shows that bears on the need." },
);
const decisions = Type.Object({
  follows: Type.Array(Type.String(), { description: 'Numbers of the ADRs this work must obey, such as "0030".' }),
  needs_adr: Type.Union([Type.String(), Type.Null()], {
    description: "A decision that no ADR covers, or one this would change, else null.",
  }),
});
const assumptions = Type.Array(
  Type.Object({
    field: text('The field the guess is about, such as "outcome.o1" or "scope.leave".'),
    text: text("The guess."),
    kind: Type.Enum(Object.keys(KINDS) as (keyof typeof KINDS)[], {
      description: Object.entries(KINDS).map(([kind, meaning]) => `${kind}: ${meaning}`).join(" "),
    }),
  }),
  { description: "Guesses made instead of asking." },
);
const decided = Type.Array(
  Type.Object({
    field: text("The field of the work order that the answer fills."),
    text: text("The owner's answer."),
  }),
  { description: "The owner's answers that this order relies on. Empty until the owner has answered." },
);
const check = Type.Enum(["test", "command", "inspect"], { description: "How the outcome is checked." });

export const workOrder = Type.Object({
  title,
  kind,
  need,
  evidence,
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
      check,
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
  decisions,
  assumptions,
  decided,
});

export const feature = Type.Object({
  title,
  need,
  evidence,
  decisions,
  assumptions,
  decided,
  slices: Type.Array(
    Type.Object({
      id: text("s1, s2, and so on."),
      title,
      kind,
      change: text("What this slice changes."),
      outcome: text("One thing that is true after it merges and false before."),
      proof: Type.Object(
        {
          check,
          where: text("A test file's path, which may be new, or the exact command."),
          shows: text("What the check shows when the outcome holds."),
        },
        { description: "How the factory proves the outcome." },
      ),
      touches: paths("Existing files it changes."),
      adds: paths("Files it creates."),
      after: Type.Array(Type.String(), { description: "Ids of the slices that must merge first." }),
    }),
    { minItems: 2, description: "The slices, in the order they merge." },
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
export type Feature = Static<typeof feature>;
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
  /** Most files of one work order or slice. */
  size?: { files: number };
}

const SIZE = { files: 10 };

function unasked(
  { assumptions, decided }: Pick<WorkOrder, "assumptions" | "decided">,
  texts: string[],
  rules: Rules,
): string[] {
  const problems: string[] = [];
  for (const { field, kind } of assumptions) {
    if (!rules.mustAsk.includes(kind)) continue;
    problems.push(
      `The assumption on ${field} is a ${kind} decision. In this repository the owner decides those: call ask_owner about it.`,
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
      `"${name}" is a new public name that the repository does not have. The owner decides public names: call ask_owner, with your proposed name as the first option.`,
    );
  }

  if (decided.length && !rules.answers) {
    problems.push("decided must be empty until the owner has answered a question.");
  }
  return problems;
}

/** Checks what an order and a feature share, and returns what their other checks need. */
function grounding({ evidence, decisions }: Pick<WorkOrder, "evidence" | "decisions">, repo: string) {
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

  for (const { file, quote } of evidence) {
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
  for (const number of decisions.follows) {
    const adr = adrs.find((name) => name.startsWith(`${number}-`));
    if (adr) refuseSuperseded(adr);
    else problems.push(`decisions.follows "${number}" has no file docs/adr/${number}-*.md.`);
  }

  return { problems, inside, exists };
}

/** One sentence per problem of the order against the files under `repo`, and against `rules`. */
export function ground(order: WorkOrder, repo: string, rules?: Rules): string[] {
  const { problems, inside, exists } = grounding(order, repo);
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

  const files = new Set([...order.scope.change, ...order.scope.add].map((path) => normalize(path))).size;
  const limit = (rules?.size ?? SIZE).files;
  if (files > limit) {
    problems.push(`This work order names ${files} files; the limit is ${limit}. Call propose_feature and split it.`);
  }
  if (rules) {
    const texts = [
      order.title,
      ...order.outcome.map((outcome) => outcome.text),
      ...order.acceptance.flatMap(({ where, shows }) => [where, shows]),
    ];
    problems.push(...unasked(order, texts, rules));
  }
  return problems;
}

/** For each slice, the slices it waits for, directly or through other slices. */
function waited(slices: Feature["slices"]) {
  const all = new Map<string, Set<string>>();
  for (const { id, after } of slices) {
    all.set(id, new Set(after.flatMap((other) => [other, ...(all.get(other) ?? [])])));
  }
  return all;
}

/** One sentence per problem of the feature against the files under `repo`, and against `rules`. */
export function groundFeature(feature: Feature, repo: string, rules?: Rules): string[] {
  const { problems, inside, exists } = grounding(feature, repo);
  const { slices } = feature;
  const limit = (rules?.size ?? SIZE).files;
  const waits = waited(slices);
  const waitsFor = (a: string, b: string) => waits.get(a)!.has(b);
  const named = slices.map(({ touches, adds }) => new Set([...touches, ...adds].map((path) => normalize(path))));
  const earlier = new Set<string>();
  const added = new Map<string, string[]>();
  for (const { id, adds } of slices) {
    for (const path of adds.map((path) => normalize(path))) added.set(path, [...(added.get(path) ?? []), id]);
  }

  slices.forEach((slice, index) => {
    const { id, touches, adds, after, proof } = slice;
    if (earlier.has(id)) problems.push(`Slice id ${id} is used twice.`);
    for (const other of after) {
      if (!earlier.has(other)) problems.push(`Slice ${id} is after ${other}, which is not an earlier slice.`);
    }
    earlier.add(id);
    for (const path of adds) {
      if (inside(`Slice ${id} adds`, path) && exists(path)) {
        problems.push(`Slice ${id} adds ${path}, which already exists.`);
      }
    }
    for (const path of touches) {
      if (!inside(`Slice ${id} touches`, path) || exists(path)) continue;
      if (added.get(normalize(path))?.some((other) => waitsFor(id, other))) continue;
      problems.push(`Slice ${id} touches ${path}, which does not exist and no slice it waits for adds.`);
    }
    if (named[index]!.size > limit) {
      problems.push(`Slice ${id} names ${named[index]!.size} files; the limit is ${limit}. Split it.`);
    }
    if (proof.check === "test" && inside(`Slice ${id} proof.where`, proof.where) && !named[index]!.has(normalize(proof.where))) {
      problems.push(`Slice ${id} proves itself with ${proof.where}, which it neither touches nor adds.`);
    }
    slices.slice(0, index).forEach((other, before) => {
      if (waitsFor(id, other.id)) return;
      for (const path of [...named[index]!].filter((path) => named[before]!.has(path))) {
        problems.push(
          `Slices ${other.id} and ${id} both change ${path} and neither waits for the other; they would collide at merge. Add one to the other's after, or move the change.`,
        );
      }
    });
  });
  for (const [path, ids] of added) {
    if (ids.length > 1) problems.push(`Slices ${ids.join(" and ")} both add ${path}.`);
  }

  if (rules) {
    const texts = [
      feature.title,
      ...slices.flatMap(({ title, change, outcome, proof }) => [title, change, outcome, proof.where, proof.shows]),
    ];
    problems.push(...unasked(feature, texts, rules));
  }
  return problems;
}

/** The slices that can be built at the same time, wave by wave. Each `after` names an earlier slice. */
export function waves({ slices }: Feature): string[][] {
  const depth = new Map<string, number>();
  const out: string[][] = [];
  for (const { id, after } of slices) {
    const wave = Math.max(0, ...after.map((other) => depth.get(other)! + 1));
    depth.set(id, wave);
    (out[wave] ??= []).push(id);
  }
  return out;
}
