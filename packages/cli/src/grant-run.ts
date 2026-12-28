// `churn grant-run`: the owner's changes of authority, for the `/churn` handlers of the owner console only (ADR 0078).
// It trusts its caller, like the rest of the CLI, and no tool of a model reaches it.
import { readFileSync } from "node:fs";
import type { StatePaths } from "@churn/journal";
import { authorityOf } from "./admission.ts";
import { type Db, grantById, openDb, packetById, targetOf } from "./db.ts";
import {
  adjustGrant, confirmAction, type Criterion, DelegationError, type GrantInput, issueGrant, type Limits, pauseGrant,
  resumeGrant, revokeGrant,
} from "./delegation.ts";
import { superviseDetached } from "./detach.ts";
import { resolvePacket } from "./order.ts";
import { loadFactory, mainCheckout } from "./start.ts";
import { dbDirs, pathsForNew } from "./state.ts";

const ACTIONS = ["submit", "answer", "revise", "hand_in", "retry"];
/** A `breaking` or `behavior` choice is always the owner's. */
const CHOICES = ["public_name", "placement", "internal"];

type GrantOp =
  | { op: "issue"; input: GrantInput }
  | { op: "pause" | "resume" | "revoke"; grantId: string; version: number }
  | { op: "adjust"; grantId: string; version: number; limits?: Limits; expiresAt?: string }
  | { op: "confirm"; action: string; target: string; revision: string | null; input: unknown }
  | { op: "resolve"; packetId: string; stateKey: string; choice: string };

const bad = (why: string): never => {
  throw new DelegationError("bad_input", why);
};

/** An object with these fields and no other, but for those of `optional`, which may be left out. */
function fields(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return bad("an object is expected");
  const found = Object.keys(value);
  if (required.some((name) => !found.includes(name)) || found.some((name) => ![...required, ...optional].includes(name))) {
    return bad(`the fields are ${[...required, ...optional].join(", ")}`);
  }
  return value as Record<string, unknown>;
}

const text = (value: unknown): string => (typeof value === "string" && value.trim() ? value : bad("a text is expected"));
const count = (value: unknown): number =>
  Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : bad("a whole number is expected");
const list = <T>(value: unknown, item: (value: unknown) => T): T[] =>
  Array.isArray(value) ? value.map(item) : bad("a list is expected");
const one = <T extends string>(value: unknown, allowed: T[]): T =>
  allowed.includes(value as T) ? (value as T) : bad(`one of ${allowed.join(", ")} is expected`);

function limitsOf(value: unknown): Limits {
  const { retries, concurrent, ceilingMicros } = fields(value, ["retries", "concurrent", "ceilingMicros"]);
  return {
    retries: count(retries),
    concurrent: count(concurrent),
    ceilingMicros: ceilingMicros === null ? null : count(ceilingMicros),
  };
}

function criterionOf(value: unknown): Criterion {
  const { id, text: words, check, evidence } = fields(value, ["id", "text", "check", "evidence"]);
  return {
    id: text(id),
    text: text(words),
    check: one(check, ["test", "command", "inspect"]),
    evidence: one(evidence, ["automated", "visual"]),
  };
}

/** An outcome grant only: the console makes no project or session bound. */
function inputOf(value: unknown): GrantInput {
  const input = fields(value,
    ["level", "outcome", "criteria", "scope", "actions", "choices", "limits", "expiresAt"]);
  const { paths, leave } = fields(input.scope, ["paths", "leave"]);
  return {
    level: one(input.level, ["outcome"]),
    outcome: text(input.outcome),
    criteria: list(input.criteria, criterionOf),
    scope: { paths: list(paths, text), leave: list(leave, text) },
    actions: list(input.actions, (action) => one(action, ACTIONS)),
    choices: list(input.choices, (choice) => one(choice, CHOICES)),
    limits: limitsOf(input.limits),
    expiresAt: text(input.expiresAt),
  };
}

export function parseGrantOp(json: string): GrantOp {
  const value = JSON.parse(json);
  const op = one(value?.op, ["issue", "pause", "resume", "revoke", "adjust", "confirm", "resolve"]);
  if (op === "issue") return { op, input: inputOf(fields(value, ["op", "input"]).input) };
  if (op === "confirm") {
    const { action, target, revision, input } = fields(value, ["op", "action", "target", "revision", "input"]);
    return {
      op,
      action: one(action, ACTIONS),
      target: text(target),
      revision: revision === null ? null : text(revision),
      input,
    };
  }
  if (op === "resolve") {
    const { packetId, stateKey, choice } = fields(value, ["op", "packetId", "stateKey", "choice"]);
    return { op, packetId: text(packetId), stateKey: text(stateKey), choice: text(choice) };
  }
  if (op === "adjust") {
    const found = fields(value, ["op", "grantId", "version"], ["limits", "expiresAt"]);
    return {
      op,
      grantId: text(found.grantId),
      version: count(found.version),
      ...(found.limits === undefined ? {} : { limits: limitsOf(found.limits) }),
      ...(found.expiresAt === undefined ? {} : { expiresAt: text(found.expiresAt) }),
    };
  }
  const { grantId, version } = fields(value, ["op", "grantId", "version"]);
  return { op, grantId: text(grantId), version: count(version) };
}

/** The database that holds what `has` looks for, or else where the project's new records go. */
function holding(repo: string, factory: string, has: (db: Db) => boolean): { db: Db; paths: StatePaths } {
  for (const paths of dbDirs()) {
    const db = openDb(paths.db);
    if (has(db)) return { db, paths };
    db.close();
  }
  const paths = pathsForNew(repo, factory);
  return { db: openDb(paths.db), paths };
}

export async function grantRun({ textFile, repo: dir, key }: { textFile: string; repo: string; key: string }) {
  const operation = parseGrantOp(readFileSync(textFile, "utf8"));
  const repo = mainCheckout(dir);
  // Both assert admission.
  const { definition } = await loadFactory(repo);
  const authority = await authorityOf(repo);
  const { db, paths } = holding(authority.repo, definition.id, (db) =>
    "grantId" in operation ? Boolean(grantById(db, operation.grantId))
    : operation.op === "resolve" ? Boolean(packetById(db, operation.packetId))
    : operation.op === "confirm" && Boolean(targetOf(db, operation.target)));
  try {
    const done = async (): Promise<object> => {
      if (operation.op === "confirm") {
        const { confirmationId } = confirmAction(db, authority, operation);
        return { confirmationId };
      }
      if (operation.op === "resolve") {
        const packet = packetById(db, operation.packetId);
        if (packet?.repo !== authority.repo) return bad(`no packet ${operation.packetId} of this repository`);
        // A repeat of a choice that was made prints it again.
        const result = packet.state === "resolved" && packet.resolution === operation.choice
          ? "resolved"
          : await resolvePacket({ db, paths }, operation.packetId, operation.stateKey, operation.choice);
        return { packetId: operation.packetId, result };
      }
      const now = new Date();
      const grant =
        operation.op === "issue" ? issueGrant(db, authority, key, operation.input, now)
        : operation.op === "adjust" ? adjustGrant(db, authority, key, operation.grantId,
          {
            ...(operation.limits && { limits: operation.limits }),
            ...(operation.expiresAt !== undefined && { expiresAt: operation.expiresAt }),
          }, now, operation.version)
        : { pause: pauseGrant, resume: resumeGrant, revoke: revokeGrant }[operation.op](
          db, authority, key, operation.grantId, now, operation.version);
      return { grantId: grant.grantId, state: grant.state, version: grant.version };
    };
    console.log(JSON.stringify({ done: operation.op, ...(await done()) }));
    superviseDetached(db, paths, authority.repo);
  } finally {
    db.close();
  }
}
