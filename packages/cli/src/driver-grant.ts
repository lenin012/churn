// The owner's project-wide grant for the driver route.
import { randomUUID } from "node:crypto";
import { type Authority, authorityFrom, digest } from "./admission.ts";
import { type Db, grantById, grantRows, insertGrant, insertOperation, openDb, transaction, updateGrant } from "./db.ts";
import { assertAuthority, DelegationError, expiry, type Grant } from "./delegation.ts";
import { driverProject } from "./driver-project.ts";
import { pathsForNew } from "./state.ts";

export const DRIVER_ACTIONS = ["answer", "hand_in", "reply", "hold", "release", "retire_task"] as const;
export type DriverAction = typeof DRIVER_ACTIONS[number];

export function driverAuthority(authority: Authority): Authority {
  return { ...authority, route: `driver:${authority.route}` };
}

export async function resolveDriverProject(dir: string) {
  const project = await driverProject(dir);
  return { ...project, authority: driverAuthority(authorityFrom(project.repo, project.config, project)) };
}

export function driverGrantState(grant: Grant, now = new Date()): Grant["state"] {
  return grant.state !== "revoked" && grant.state !== "expired" && grant.expiresAt <= now.toISOString()
    ? "expired" : grant.state;
}

export function driverGrant(db: Db, repo: string, now = new Date()): Grant | undefined {
  const found = grantRows(db).filter((grant) => grant.repo === repo && grant.route.startsWith("driver:"));
  const grant = found.at(-1);
  return grant && { ...grant, state: driverGrantState(grant, now) };
}

export function authorizeDriverGrant(
  db: Db, grantId: string, authority: Authority, action: DriverAction, now = new Date(),
): Grant {
  const grant = grantById(db, grantId);
  if (!grant) throw new DelegationError("unknown_grant", `no grant ${grantId}`);
  if (!grant.route.startsWith("driver:") || !authority.route.startsWith("driver:") || grant.level !== "project") {
    throw new DelegationError("route", "a driver grant is required");
  }
  assertAuthority(grant, authority, ["repo", "side", "account", "route"]);
  const state = driverGrantState(grant, now);
  if (state !== "active") throw new DelegationError(state, `grant ${grantId} is ${state}`);
  if (!grant.actions.includes(action)) throw new DelegationError("action", `grant ${grantId} does not allow ${action}`);
  return grant;
}

function audit(db: Db, grant: Grant, action: string): void {
  insertOperation(db, { id: randomUUID(), repo: grant.repo, grantId: grant.grantId, confirmationId: null,
    actor: "owner", model: null, action, target: grant.grantId, revision: String(grant.version),
    inputHash: digest([action, grant.grantId]), outcome: "committed", result: grant });
}

export function issueDriverGrant(db: Db, authority: Authority, until: string, now = new Date()): Grant {
  if (!authority.route.startsWith("driver:")) throw new DelegationError("route", "a driver route is required");
  const expiresAt = expiry(until, now);
  return transaction(db, () => {
    const grants = grantRows(db).filter((grant) => grant.repo === authority.repo && grant.route.startsWith("driver:"));
    if (grants.some((grant) => driverGrantState(grant, now) === "active")) {
      throw new DelegationError("bad_input", "this project already has a live driver grant");
    }
    for (const grant of grants) {
      if (grant.state !== "expired" && grant.state !== "revoked" && driverGrantState(grant, now) === "expired") {
        updateGrant(db, { ...grant, state: "expired", version: grant.version + 1, updatedAt: now.toISOString() });
      }
    }
    const at = now.toISOString();
    const grant: Grant = { ...authority, grantId: randomUUID(), level: "project", session: null, requestId: null,
      outcome: null, criteria: [], scope: { paths: [], leave: [] }, actions: [...DRIVER_ACTIONS], choices: ["behavior"],
      limits: { retries: 0, concurrent: 0, ceilingMicros: null }, state: "active", version: 1,
      expiresAt, createdAt: at, updatedAt: at };
    insertGrant(db, grant);
    audit(db, grant, "driver_grant.issue");
    return grant;
  });
}

export function revokeDriverGrant(db: Db, repo: string, now = new Date()): Grant {
  return transaction(db, () => {
    const grant = driverGrant(db, repo, now);
    if (!grant || grant.state !== "active") throw new DelegationError("unknown_grant", "no live driver grant for this project");
    const revoked: Grant = { ...grant, state: "revoked", version: grant.version + 1, updatedAt: now.toISOString() };
    updateGrant(db, revoked);
    audit(db, revoked, "driver_grant.revoke");
    return revoked;
  });
}

export async function driverGrantCommand(action: "issue" | "revoke", dir: string, until?: string): Promise<void> {
  const project = await resolveDriverProject(dir);
  const db = openDb(pathsForNew(project.repo, project.id).db);
  try {
    const grant = action === "issue" ? issueDriverGrant(db, project.authority, until!) : revokeDriverGrant(db, project.repo);
    console.log(JSON.stringify({ done: action, grantId: grant.grantId, state: grant.state, expiresAt: grant.expiresAt }));
  } finally {
    db.close();
  }
}
