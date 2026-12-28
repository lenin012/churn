// An owner gate (ADR 0083): what a definition declares, the evidence that an approval binds, and the owner's reply. It
// opens no database.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { FactoryDefinition } from "@churn/contracts";

export interface GateAnswer {
  answer: string;
  /** The stage that its edge leads to. */
  to: string;
  /** It leads to a merge stage. Any other answer asks for a revision. */
  affirmative: boolean;
}

export interface OwnerGate {
  stage: string;
  prompt: string;
  answers: GateAnswer[];
}

/** The gate of the review stage that opens on `approve`. It is an owner gate only in a named lane, which the caller says. */
export function ownerGate({ roles, stages }: FactoryDefinition): OwnerGate | undefined {
  const stage = Object.values(stages).find(
    ({ role, gate }) => roles[role]?.kind === "review" && gate?.openOn.includes("approve"),
  );
  if (!stage) return undefined;
  const { name, gate, to } = stage;
  const answers = gate!.answers.map((answer) => {
    const target = to.find((edge) => edge.outcomes.includes(answer))!.to;
    return { answer, to: target, affirmative: stages[target]?.action === "merge" };
  });
  return { stage: name, prompt: gate!.prompt, answers };
}

/** Whether the order waits at an owner gate under this definition, which is its lane's. */
export const hasOwnerGate = ({ lane }: { lane: string | null }, definition: FactoryDefinition): boolean =>
  lane !== null && ownerGate(definition) !== undefined;

export interface EvidenceItem {
  name: string;
  file: string; // absolute
  reference: string; // absolute
}

const outside = (root: string, path: string) => {
  const found = relative(root, path);
  return found === ".." || found.startsWith(`..${sep}`) || isAbsolute(found);
};

/** The bytes and absolute path of a listed file, which may not leave `root`, also not through a link. */
function listed(root: string, path: string): { path: string; bytes: Buffer } {
  const full = resolve(root, path);
  const refuse = (why: string) => new Error(`evidence file ${path} ${why}`);
  if (outside(resolve(root), full)) throw refuse(`leaves ${root}`);
  let bytes: Buffer;
  try {
    if (outside(realpathSync(root), realpathSync(full))) throw refuse(`leaves ${root}`);
    if (!statSync(full).isFile()) throw refuse("is not a file");
    bytes = readFileSync(full);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw refuse("is missing");
    throw error;
  }
  if (!bytes.length) throw refuse("is empty");
  return { path: full, bytes };
}

/**
 * The screenshots of `<dir>/manifest.json`, each with its mockup in the worktree, and one digest of all their bytes.
 * Without a manifest there are none.
 */
export function readEvidence(dir: string, worktree: string): { items: EvidenceItem[]; digest: string } {
  const hash = createHash("sha256");
  // Each part is told apart by its length.
  const add = (part: string | Buffer) => void hash.update(`${Buffer.byteLength(part)}:`).update(part);
  let manifest: Buffer;
  try {
    manifest = readFileSync(join(dir, "manifest.json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { items: [], digest: hash.digest("hex") };
  }
  add(manifest);
  const { items } = JSON.parse(manifest.toString("utf8")) ?? {};
  if (!Array.isArray(items)) throw new Error("the evidence manifest has no list of items");
  const found = items.map((item): EvidenceItem => {
    if (![item?.name, item?.file, item?.reference].every((value) => typeof value === "string" && value)) {
      throw new Error("each item of the evidence manifest needs a name, a file and a reference");
    }
    const file = listed(dir, item.file);
    const reference = listed(worktree, item.reference);
    add(file.bytes);
    add(reference.bytes);
    return { name: item.name, file: file.path, reference: reference.path };
  });
  return { items: found, digest: hash.digest("hex") };
}

export function gateCode(
  { order, attempt, change, digest }: { order: string; attempt: string; change: string; digest: string },
): string {
  return createHash("sha256").update(JSON.stringify([order, attempt, change, digest])).digest("hex").slice(0, 12);
}

/** The reply that is exactly one of the gate's answers with its code, or nothing. */
export function parseAnswer(
  text: string,
  { code, answers }: { code: string; answers: GateAnswer[] },
): { answer: string; directions: string; affirmative: boolean } | undefined {
  const [first, ...rest] = text.split(/\r?\n/);
  const found = answers.find(({ answer }) => first === `${answer} ${code}`);
  const directions = rest.join("\n").trim();
  if (!found || (!found.affirmative && !directions)) return undefined;
  return { answer: found.answer, directions, affirmative: found.affirmative };
}

/** The exact replies that the gate takes, and how to send one. */
export function replyLines(order: string, { code, answers }: { code: string; answers: GateAnswer[] }): string {
  return [
    "Reply with exactly one of these as the first line:",
    ...answers.map(({ answer, affirmative }) =>
      `  ${answer} ${code}${affirmative ? "" : "   (then your directions on the lines below)"}`),
    `Send it with: churn say ${order} --text-file <file>`,
  ].join("\n");
}

/** Why the order is blocked at its owner gate. */
export function gateReason(
  { prompt, answers, items, order, code }:
    { prompt: string; answers: GateAnswer[]; items: EvidenceItem[]; order: string; code: string },
): string {
  return [
    prompt.trim(),
    ...(items.length
      ? items.map(({ name, file, reference }) => `${name}\n  screenshot: ${file}\n  mockup: ${reference}`)
      : ["No evidence was recorded."]),
    replyLines(order, { code, answers }),
  ].join("\n\n");
}
