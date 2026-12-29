// The tickets of each project's test line, and the order of their turns.
import { type Db, transaction } from "./connection.ts";
import { alive, startTime } from "./locks.ts";

export interface Ticket {
  seq: number;
  orderId: string;
  pid: number;
  started: string | null;
  /** The process group of the runner's newest check, and when its leader started. */
  group: number | null;
  groupStarted: string | null;
  /** NULL for a diagnostic. A final merge has the class of the layered checks switch when it was asked. */
  merge: "fifo" | "priority" | null;
  granted: number;
  /** How many merges were granted the turn while this diagnostic was the oldest one waiting. */
  mergesAhead: number;
}

export const runnerLives = ({ pid, started }: Ticket) => started !== null && startTime(pid) === started;

/**
 * What is left of the ticket's group: `led` if its recorded leader is there, `unled` if it may run without that proof,
 * and `ended` if nothing of it runs. No process gets the id of a group that exists, so a process of that id with
 * another start time proves that the recorded group has ended.
 */
export function groupState({ group, groupStarted }: Pick<Ticket, "group" | "groupStarted">):"led" | "unled" | "ended" {
  if (group === null || !alive(-group)) return "ended";
  const started = groupStarted === null ? undefined : startTime(group);
  if (started === undefined) return "unled";
  return started === groupStarted ? "led" : "ended";
}

/** Whether the ticket is still in the line: its runner lives, or something of its check may still run. */
export const occupies = (ticket: Ticket) => runnerLives(ticket) || groupState(ticket) !== "ended";

/** The tickets of the repository, in the order they joined. */
export function lineTickets(db: Db, repo: string): Ticket[] {
  const columns = `seq, order_id AS orderId, pid, started, group_pid AS "group", group_started AS groupStarted,
    "merge", granted, merges_ahead AS mergesAhead`;
  return db.prepare(`SELECT ${columns} FROM test_line WHERE repo = ? ORDER BY seq`).all(repo) as unknown as Ticket[];
}

/** How many merges may go ahead of the oldest waiting diagnostic. */
const MERGES_AHEAD = 2;

/** A group proves a turn too, for a ticket of the code before `granted`. */
const hasTurn = (ticket: Ticket) => Boolean(ticket.granted) || ticket.group !== null;

/**
 * The order in which these tickets, given in the order they joined, get the turn if no other joins: the holder, then
 * merges and diagnostics, each in the order they joined. A priority merge goes first until `MERGES_AHEAD` went ahead
 * of the diagnostic; any other merge goes first if it joined first.
 */
export function grantOrder(tickets: Ticket[]): Ticket[] {
  const line = tickets.filter(hasTurn);
  const merges = tickets.filter((ticket) => !hasTurn(ticket) && ticket.merge);
  const diagnostics = tickets.filter((ticket) => !hasTurn(ticket) && !ticket.merge);
  let ahead = diagnostics[0]?.mergesAhead ?? 0;
  while (merges.length && diagnostics.length) {
    const mergeFirst =
      merges[0]!.merge === "priority" ? ahead < MERGES_AHEAD : merges[0]!.seq < diagnostics[0]!.seq;
    line.push(mergeFirst ? merges.shift()! : diagnostics.shift()!);
    ahead = mergeFirst ? ahead + 1 : (diagnostics[0]?.mergesAhead ?? 0);
  }
  return [...line, ...merges, ...diagnostics];
}

/** The tickets that hold a place in the repository's line, in the order of their turns. */
export const projectedLine = (db: Db, repo: string) => grantOrder(lineTickets(db, repo).filter(occupies));

/** Gives the ticket the turn, if it is the next to have it. Says whether it has it. */
export function grantTurn(db: Db, repo: string, seq: number): boolean {
  return transaction(db, () => {
    const [next, ...rest] = projectedLine(db, repo);
    if (next?.seq !== seq) return false;
    if (next.granted) return true;
    db.prepare("UPDATE test_line SET granted = 1 WHERE seq = ?").run(seq);
    const waiting = next.merge && rest.find((ticket) => !ticket.merge && !hasTurn(ticket));
    if (waiting) db.prepare("UPDATE test_line SET merges_ahead = merges_ahead + 1 WHERE seq = ?").run(waiting.seq);
    return true;
  });
}

export function lineRepos(db: Db): string[] {
  return db.prepare("SELECT DISTINCT repo FROM test_line").all().map((row) => row.repo as string);
}

/** The ticket of this runner for the order, which it gets at the back of the line if it has none. */
export function joinLine(
  db: Db,
  { orderId, repo, pid, merge }: { orderId: string; repo: string; pid: number; merge?: Ticket["merge"] },
): number {
  const started = startTime(pid) ?? null;
  return transaction(db, () => {
    const found = db
      .prepare("SELECT seq FROM test_line WHERE repo = ? AND order_id = ? AND pid = ? AND started IS ?")
      .get(repo, orderId, pid, started);
    if (found) return found.seq as number;
    const added = db.prepare(`INSERT INTO test_line (repo, order_id, pid, started, "merge") VALUES (?, ?, ?, ?, ?)`)
      .run(repo, orderId, pid, started, merge ?? null);
    return Number(added.lastInsertRowid);
  });
}

/** Throws if the ticket is gone, so that no check runs outside the line. */
export function setTicketGroup(db: Db, seq: number, group: number) {
  const { changes } = db
    .prepare("UPDATE test_line SET group_pid = ?, group_started = ? WHERE seq = ?")
    .run(group, startTime(group) ?? null, seq);
  if (!changes) throw new Error(`no ticket ${seq} in the test line`);
}

export function removeTicket(db: Db, seq: number) {
  db.prepare("DELETE FROM test_line WHERE seq = ?").run(seq);
}
