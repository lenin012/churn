import { type Authority, digest } from "./admission.ts";
import { addMerge, type Db, insertOperation, mergeRunner, operationById, orderById, orderRevision, transaction } from "./db.ts";
import { authorizeDriverGrant, driverGrant } from "./driver-grant.ts";
import { canonical } from "./project-home.ts";

export function driverMergeAttributed(db: Db, repo: string, orderId: string, pid: number): boolean {
  const runner = mergeRunner(db, orderId, pid);
  if (runner?.by !== "driver" || !runner.operationId || !runner.grantId) return false;
  const operation = operationById(db, repo, runner.operationId);
  return Boolean(operation && operation.grantId === runner.grantId && operation.actor === "driver" &&
    operation.action === "merge" && operation.target === orderId && operation.outcome === "committed");
}

/** Admit and record a driver merge under the same lock as its detached start and line ticket. */
export function dispatchDriverMerge(
  db: Db, authority: Authority, input: { id: string; key: string; revision: string },
  start: () => number | undefined, options: { review?: boolean; gate?: boolean; layered?: boolean } = {},
): unknown {
  const grant = driverGrant(db, authority.repo);
  if (!grant || grant.state !== "active") throw new Error("No live driver grant; run the action yourself");
  return transaction(db, () => {
    authorizeDriverGrant(db, grant.grantId, authority);
    const order = orderById(db, input.id);
    if (canonical(order.repo) !== canonical(authority.repo)) throw new Error(`work order ${input.id} is not of ${authority.repo}`);
    const hash = digest([]);
    const prior = operationById(db, authority.repo, input.key);
    if (prior) {
      if (prior.grantId !== grant.grantId || prior.action !== "merge" || prior.target !== input.id ||
        prior.revision !== input.revision || prior.inputHash !== hash) throw new Error("operation key already used");
      return prior.result;
    }
    if (orderRevision(db, input.id) !== input.revision) throw new Error(`work order ${input.id} has changed since it was read`);
    const refusal = addMerge(db, input.id, "driver", start, { ...options,
      attribution: { operationId: input.key, grantId: grant.grantId } });
    if (refusal) throw new Error(refusal);
    const result = { order: input.id, operation: input.key, queued: true };
    insertOperation(db, { id: input.key, repo: authority.repo, grantId: grant.grantId, confirmationId: null,
      actor: "driver", model: null, action: "merge", target: input.id, revision: input.revision,
      inputHash: hash, outcome: "committed", result });
    return result;
  });
}
