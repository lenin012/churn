// Which of the curator's defaults an opted-in request takes, and how they reach its draft (ADR 0097).
import {
  collapse, KINDS, type NameRules, newPublicNames, type OrderDraft, type Questions, type TakenDefault,
} from "./draft.ts";

/** The owner's words that changed a taken default. */
export interface Revision {
  field: string;
  question: string;
  answer: string;
}

/** Two fields may have questions with the same words. */
const keyOf = ({ field, question }: { field: string; question: string }) => JSON.stringify([field, question]);

/** One line for each default, as the curator is told of it. */
export const takenLines = (taken: TakenDefault[]) =>
  taken.map(({ field, question, default: chosen }) => `- ${field}: ${question} Default taken: "${chosen}".`).join("\n");

/** Splits a batch into the defaults that are taken and the questions that the owner is still asked. */
export function splitQuestions(questions: Questions["questions"], rules: NameRules, at: string) {
  const taken: TakenDefault[] = [];
  const asked: Questions["questions"] = [];
  for (const q of questions) {
    const { field, question, kind, default: chosen, options } = q;
    if (
      chosen !== undefined && kind !== undefined && Object.hasOwn(KINDS, kind) && !rules.mustAsk.includes(kind) &&
      !newPublicNames([question, chosen], rules).length
    ) {
      taken.push({ field, question, kind, default: chosen, options, at });
    } else {
      asked.push(q);
    }
  }
  return { taken, asked };
}

/** The list after one batch. A question is known by its field and its text. */
export function mergeTaken(before: TakenDefault[], taken: TakenDefault[], asked: Questions["questions"]) {
  const merged = new Map([...before, ...taken].map((entry) => [keyOf(entry), entry]));
  for (const question of asked) merged.delete(keyOf(question));
  return [...merged.values()];
}

/** `schema` of a draft, which may also say which of the defaults in `taken` the owner changed. */
export function withRevisions<Schema extends { properties: object }>(schema: Schema, taken: TakenDefault[]) {
  if (!taken.length) return schema;
  const fields = [...new Set(taken.map(({ field }) => field))];
  const questions = [...new Set(taken.map(({ question }) => question))];
  const revised_defaults = {
    type: "array",
    items: {
      type: "object",
      properties: {
        field: { type: "string", enum: fields, description: "The field of that question." },
        question: { type: "string", enum: questions, description: "The question whose default the owner changed." },
        answer: { type: "string", minLength: 1, description: "The words of the owner that change it, copied exactly." },
      },
      required: ["field", "question", "answer"],
    },
    description: "Only the taken defaults that an answer of the owner explicitly changes.",
  };
  return { ...schema, properties: { ...schema.properties, revised_defaults } };
}

/** The draft with every default that still holds as an assumption, and without `revised_defaults`. */
export function withDefaults<Draft extends Pick<OrderDraft, "assumptions">>(
  draft: Draft & { revised_defaults?: Revision[] },
  taken: TakenDefault[],
  replies: { at: string; text: string }[],
) {
  const { revised_defaults = [], ...rest } = draft;
  const problems: string[] = [];
  const revised = new Set<string>();
  for (const revision of revised_defaults) {
    const { field, question, answer } = revision;
    const entry = taken.find((entry) => keyOf(entry) === keyOf(revision));
    const quote = collapse(answer);
    if (!entry) {
      problems.push(`No default was taken of "${question}" for ${field}.`);
    } else if (quote && replies.some(({ at, text }) => at > entry.at && collapse(text).includes(quote))) {
      revised.add(keyOf(entry));
    } else {
      problems.push(`No answer of the owner since the default of "${question}" for ${field} was taken says "${answer}".`);
    }
  }
  const kept = taken.filter((entry) => !revised.has(keyOf(entry)));
  const added = kept.map(({ field, kind, question, default: chosen, options }) => {
    const others = options.filter((option) => option !== chosen).map((option) => `"${option}"`).join(", ");
    return { field, kind, text: `${question} Default taken: "${chosen}". Other options: ${others}.` };
  });
  return { draft: { ...rest, assumptions: [...draft.assumptions, ...added] }, kept, problems };
}

export function defaultsText(taken: TakenDefault[]) {
  return `The owner lets Churn take your defaults for this request.

- Give a question a \`default\` only if you would assume it.
- Churn takes the eligible defaults of \`ask_owner\` and asks the owner the rest.
- If no question is left to ask, go on to a draft in the same run.
- Churn adds the taken defaults to \`assumptions\`. Do not repeat them there, and do not put them in \`decided\`.
- Use \`revised_defaults\` only when an answer of the owner explicitly changes a taken default, and write that answer in \`decided\`.

${taken.length ? `Defaults taken so far:\n\n${takenLines(taken)}` : "No default has been taken so far."}`;
}
