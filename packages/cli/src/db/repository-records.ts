// Which tables hold the records of a repository's work orders and requests.
export const isMoved = (column: string) =>`${column} IN (SELECT value FROM json_each(?1))`;

const ofMovedRepos = `repo IN (SELECT repo FROM orders WHERE ${isMoved("order_id")}
  UNION SELECT repo FROM requests WHERE ${isMoved("request_id")})`;

/**
 * Every table with the records of work orders and requests, parents before children, and what picks the rows of a JSON
 * array of their ids.
 */
export const recordTables: [table: string, where: string][] = [
  ...["orders", "tasks", "attempts", "proofs", "events"].map((table): [string, string] => [table, isMoved("order_id")]),
  ["decisions", `event_id IN (SELECT event_id FROM events WHERE ${isMoved("order_id")})`],
  ...["queued_starts", "order_dependencies", "holds", "check_passes", "foreman_merges", "merges", "foreman_runs", "test_line",
    "home_patches", "adr_numbers"]
    .map((table): [string, string] => [table, isMoved("order_id")]),
  ["gate_runs", isMoved("order_id")],
  ["owner_gates", isMoved("order_id")],
  ["requests", isMoved("request_id")],
  ["pi_runs", `${isMoved("order_id")} OR ${isMoved("request_id")}`],
  ["request_entries", isMoved("request_id")],
  ["features", isMoved("request_id")],
  ["feature_slices", isMoved("order_id")],
  ["default_landings", isMoved("order_id")],
  ["restored_landings", isMoved("order_id")],
  ["restored_landing_metrics", isMoved("order_id")],
  ["one_order_features", isMoved("order_id")],
  ["request_orders", isMoved("order_id")],
  ["outbox", `${isMoved("json_extract(data, '$.id')")} OR ${isMoved("json_extract(data, '$.orderId')")}`],
  ["command_keys", `${isMoved("json_extract(result, '$.order')")} OR ${isMoved("json_extract(result, '$.request')")}`],
  // Last, so that they are deleted while the orders and requests that pick them are still there.
  ...["reservations", "grants", "delegated_work", "confirmations", "operations", "supervision", "supervised", "intents",
    "packets", "milestones", "full_check_projects", "full_check_landings", "full_check_runs", "full_check_periods",
    "pending_runtime_updates"]
    .map((table): [string, string] => [table, ofMovedRepos]),
];
