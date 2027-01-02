// The driver's own feedback note, from the `feedback` tool and from `churn feedback` (ADR 0158).
import { randomUUID } from "node:crypto";
import { addDriverNote, openDb, openDbForReading, orderById, requestRows } from "./db.ts";
import type { driverProject } from "./driver-project.ts";
import { canonical } from "./project-home.ts";
import { pathsForNew, pathsOfOrder, pathsOfRequest } from "./state.ts";

export const newLaunchId = () => `churn-launch-${randomUUID()}`;

/** The value of `CHURN_LAUNCH`, by which a note names the launch that it comes from. */
export const launchMark = (id: string, repo: string) => JSON.stringify({ id, repo });

function launchId(launch: string | undefined, repo: string): string {
  let mark: unknown;
  try { mark = JSON.parse(launch ?? ""); } catch { /* Refused below. */ }
  const { id, repo: of } = (mark ?? {}) as { id?: unknown; repo?: unknown };
  if (typeof id !== "string" || !id.trim() || of !== repo) {
    throw new Error("this session has no launch identity for this project; start a new driver session");
  }
  return id;
}

export function submitFeedback(
  project: Pick<Awaited<ReturnType<typeof driverProject>>, "repo" | "id">,
  { text, order, request }: { text: string; order?: string; request?: string },
  launch: string | undefined,
) {
  const runId = launchId(launch, project.repo);
  if (order !== undefined && request !== undefined) throw new Error("give an order or a request, not both");
  if (order !== undefined || request !== undefined) {
    const db = openDbForReading((order !== undefined ? pathsOfOrder(order) : pathsOfRequest(request!)).db);
    try {
      const row = order !== undefined ? orderById(db, order) : requestRows(db).find((item) => item.requestId === request);
      if (!row || canonical(row.repo) !== project.repo) throw new Error("target is outside the bound project");
    } finally { db.close(); }
  }
  const db = openDb(pathsForNew(project.repo, project.id).db);
  try {
    addDriverNote(db, { repo: project.repo, runId, orderId: order, requestId: request, text });
  } finally { db.close(); }
  // Never the note: the caller has it, and a reply would read as a record of the factory.
  return { recorded: true };
}
