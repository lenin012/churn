// Every statement that reads or writes `<state>/churn.sqlite` is here.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type { AdrNumbering, AllowanceRejection, ModelPart, SettlementReading } from "@churn/contracts";
import type { CuratorResult } from "./curator.ts";
import type { Reservation } from "./delegated-spend.ts";
import type { Confirmation, Grant, Scope } from "./delegation.ts";
import type { FeatureDraft, LaneDefinitionDraft, OrderDraft, TakenDefault } from "./draft.ts";
import type { FirstPassEvidence } from "./landing-first-pass.ts";
import { type GateAnswer, parseAnswer, replyLines } from "./owner-gate.ts";
import { canonical } from "./project-home.ts";
import { type Finding, findingLines, reviewText } from "./review-findings.ts";
import { TOO_LARGE } from "./review.ts";
import { waitMessage } from "./wait-message.ts";

export const migrations = [
  `CREATE TABLE orders (
     order_id TEXT PRIMARY KEY,
     factory TEXT NOT NULL,
     repo TEXT NOT NULL,
     slug TEXT NOT NULL,
     title TEXT NOT NULL,
     goal TEXT NOT NULL,
     done_when TEXT,
     state TEXT NOT NULL CHECK (state IN ('open', 'blocked', 'merged', 'cancelled')),
     reason TEXT,
     branch TEXT NOT NULL,
     definition_hash TEXT NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (repo, slug)
   );
   CREATE TABLE tasks (
     task_id TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders,
     n INTEGER NOT NULL,
     role TEXT NOT NULL,
     brief TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('waiting', 'running', 'passed', 'failed')),
     checks TEXT NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (order_id, n)
   );
   CREATE TABLE attempts (
     attempt_id TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders,
     task_id TEXT NOT NULL REFERENCES tasks,
     event_id TEXT UNIQUE,
     starter_pid INTEGER NOT NULL,
     terminal TEXT,
     run_dir TEXT NOT NULL,
     base_commit TEXT,
     head_commit TEXT,
     result TEXT NOT NULL CHECK (result IN ('running', 'reported', 'no_report', 'over_minutes', 'over_diff', 'lost', 'not_started')),
     outcome TEXT,
     summary TEXT,
     changed_lines INTEGER,
     minutes REAL NOT NULL,
     started_at TEXT NOT NULL,
     ended_at TEXT
   );
   CREATE TABLE proofs (
     order_id TEXT NOT NULL REFERENCES orders,
     name TEXT NOT NULL,
     commit_sha TEXT NOT NULL,
     task_id TEXT NOT NULL REFERENCES tasks,
     attempt_id TEXT NOT NULL REFERENCES attempts,
     command TEXT NOT NULL,
     exit_code INTEGER,
     passed INTEGER NOT NULL,
     timed_out INTEGER NOT NULL,
     log_path TEXT NOT NULL,
     output_sha256 TEXT NOT NULL,
     ran_at TEXT NOT NULL,
     UNIQUE (order_id, name, commit_sha)
   );
   CREATE TABLE events (
     event_id TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders,
     kind TEXT NOT NULL CHECK (kind IN ('input', 'attempt_ended')),
     payload TEXT NOT NULL,
     created_at TEXT NOT NULL,
     settled_at TEXT
   );`,
  `CREATE TABLE decisions (
     event_id TEXT NOT NULL REFERENCES events,
     model TEXT,
     tool TEXT NOT NULL,
     args TEXT NOT NULL,
     result TEXT NOT NULL,
     is_error INTEGER NOT NULL,
     at TEXT NOT NULL,
     voided INTEGER NOT NULL DEFAULT 0
   );
   ALTER TABLE attempts ADD COLUMN note TEXT;`,
  `ALTER TABLE orders ADD COLUMN merged_commit TEXT;`,
  // SQLite cannot change a CHECK, and replacing events alone fails the foreign key of decisions. The rowids are copied
  // because nextEvent orders by them.
  `CREATE TABLE events_new (
     event_id TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders,
     kind TEXT NOT NULL CHECK (kind IN ('input', 'attempt_ended', 'merge_failed')),
     payload TEXT NOT NULL,
     created_at TEXT NOT NULL,
     settled_at TEXT
   );
   INSERT INTO events_new (rowid, event_id, order_id, kind, payload, created_at, settled_at)
     SELECT rowid, event_id, order_id, kind, payload, created_at, settled_at FROM events;
   CREATE TABLE decisions_new (
     event_id TEXT NOT NULL REFERENCES events_new,
     model TEXT,
     tool TEXT NOT NULL,
     args TEXT NOT NULL,
     result TEXT NOT NULL,
     is_error INTEGER NOT NULL,
     at TEXT NOT NULL,
     voided INTEGER NOT NULL DEFAULT 0
   );
   INSERT INTO decisions_new (rowid, event_id, model, tool, args, result, is_error, at, voided)
     SELECT rowid, event_id, model, tool, args, result, is_error, at, voided FROM decisions;
   DROP TABLE decisions;
   DROP TABLE events;
   ALTER TABLE events_new RENAME TO events;
   ALTER TABLE decisions_new RENAME TO decisions;`,
  // event_id has no foreign key, like attempts.event_id, so that a later rebuild of events stays simple.
  `CREATE TABLE queued_starts (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     n INTEGER NOT NULL,
     note TEXT,
     event_id TEXT NOT NULL,
     queued_at TEXT NOT NULL
   );`,
  // handed_in and answer are listed before anything writes them, because SQLite cannot change a CHECK.
  `CREATE TABLE requests (
     request_id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     text TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('running', 'asked', 'drafted', 'failed', 'handed_in')),
     reason TEXT,
     runner_pid INTEGER NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE request_entries (
     request_id TEXT NOT NULL REFERENCES requests,
     kind TEXT NOT NULL CHECK (kind IN ('questions', 'answer', 'order', 'feature')),
     body TEXT NOT NULL,
     at TEXT NOT NULL
   );`,
  `CREATE TABLE order_dependencies (
     order_id TEXT NOT NULL REFERENCES orders,
     depends_on TEXT NOT NULL REFERENCES orders,
     PRIMARY KEY (order_id, depends_on)
   );`,
  // It has no commit, because a run may be recorded before the commit exists.
  `CREATE TABLE check_passes (
     order_id TEXT NOT NULL REFERENCES orders,
     name TEXT NOT NULL,
     tree_sha TEXT NOT NULL,
     command TEXT NOT NULL,
     exit_code INTEGER NOT NULL,
     log_path TEXT NOT NULL,
     output_sha256 TEXT NOT NULL,
     ran_at TEXT NOT NULL,
     PRIMARY KEY (order_id, name, tree_sha, command)
   );`,
  `CREATE TABLE foreman_merges (
     pid INTEGER PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders,
     asked_at TEXT NOT NULL,
     doing TEXT NOT NULL CHECK (doing IN ('waiting', 'checking'))
   );`,
  // A wait with a reason is one the lead gave. owner_released marks an order that the owner released from the lead.
  // files is a JSON array of paths.
  `ALTER TABLE order_dependencies ADD COLUMN reason TEXT;
   ALTER TABLE orders ADD COLUMN owner_released INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE orders ADD COLUMN kind TEXT;
   ALTER TABLE orders ADD COLUMN need TEXT;
   ALTER TABLE orders ADD COLUMN files TEXT;`,
  // The process that is to run the lead on a new order before the order starts; NULL when nothing holds the order.
  `ALTER TABLE orders ADD COLUMN lead_pid INTEGER;`,
  // Outward events, for other programs to read. AUTOINCREMENT never gives a deleted seq out again, so a reader's cursor
  // keeps its meaning. An attempt starts once and ends once, whichever path ends it and however often.
  `CREATE TABLE outbox (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     name TEXT NOT NULL,
     data TEXT NOT NULL,
     at TEXT NOT NULL
   );
   CREATE UNIQUE INDEX outbox_attempt ON outbox (name, json_extract(data, '$.id'))
     WHERE name IN ('attempt.started', 'attempt.ended');`,
  // result is what the first call printed.
  `CREATE TABLE command_keys (
     command TEXT NOT NULL,
     key TEXT NOT NULL,
     result TEXT NOT NULL,
     at TEXT NOT NULL,
     PRIMARY KEY (command, key)
   );`,
  // The newest merge process of each order, for either asker. foreman_merges stays: a merge that the previous code
  // started may still wait in line, and it writes to that table.
  `CREATE TABLE merges (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     pid INTEGER NOT NULL,
     asked_at TEXT NOT NULL,
     doing TEXT NOT NULL CHECK (doing IN ('waiting', 'checking')),
     asked_by TEXT NOT NULL CHECK (asked_by IN ('owner', 'foreman'))
   );
   INSERT OR REPLACE INTO merges (order_id, pid, asked_at, doing, asked_by)
     SELECT order_id, pid, asked_at, doing, 'foreman' FROM foreman_merges ORDER BY asked_at;`,
  `CREATE TABLE foreman_runs (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     pid INTEGER NOT NULL,
     asked_at TEXT NOT NULL
   );`,
  // started tells the merge process from another that got its pid later.
  `ALTER TABLE merges ADD COLUMN started TEXT;
   ALTER TABLE merges ADD COLUMN restarted INTEGER NOT NULL DEFAULT 0;`,
  // The identity of the change that a completed review read (ADR 0049); NULL for every other attempt.
  `ALTER TABLE attempts ADD COLUMN reviewed_change TEXT;`,
  // The test line (ADR 0050). AUTOINCREMENT never gives a removed seq out again, so a runner cannot remove another's
  // ticket by it. The start times tell a process from another that got its pid later.
  `CREATE TABLE test_line (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     repo TEXT NOT NULL,
     order_id TEXT NOT NULL REFERENCES orders,
     pid INTEGER NOT NULL,
     started TEXT,
     group_pid INTEGER,
     group_started TEXT
   );`,
  // A feature's slices land on its branch. base_commit and landing_commit stay NULL until they are known.
  `CREATE TABLE features (
     request_id TEXT PRIMARY KEY REFERENCES requests,
     repo TEXT NOT NULL,
     title TEXT NOT NULL,
     target TEXT NOT NULL,
     base_commit TEXT,
     brief TEXT NOT NULL,
     created_at TEXT NOT NULL,
     UNIQUE (repo, target)
   );
   CREATE TABLE feature_slices (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     feature_id TEXT NOT NULL REFERENCES features,
     slice_id TEXT NOT NULL,
     landing_commit TEXT
   );`,
  // The work order that lands the whole feature. A feature enrolled before there was one has none.
  `ALTER TABLE features ADD COLUMN landing_order_id TEXT REFERENCES orders;`,
  // JSON of an OwnerStep while the order is blocked; NULL otherwise, and in a block of the earlier code.
  `ALTER TABLE orders ADD COLUMN owner_action TEXT;`,
  // An owner's stop of an attempt. SQLite cannot change a CHECK, so attempts is rebuilt, and proofs with it for its
  // foreign key. The rowids are copied because attempts are read in their order.
  `CREATE TABLE attempts_new (
     attempt_id TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders,
     task_id TEXT NOT NULL REFERENCES tasks,
     event_id TEXT UNIQUE,
     starter_pid INTEGER NOT NULL,
     terminal TEXT,
     run_dir TEXT NOT NULL,
     base_commit TEXT,
     head_commit TEXT,
     result TEXT NOT NULL
       CHECK (result IN ('running', 'reported', 'no_report', 'over_minutes', 'over_diff', 'lost', 'not_started', 'stopped')),
     outcome TEXT,
     summary TEXT,
     changed_lines INTEGER,
     minutes REAL NOT NULL,
     started_at TEXT NOT NULL,
     ended_at TEXT,
     note TEXT,
     reviewed_change TEXT,
     stopped_by TEXT CHECK (stopped_by IN ('hold', 'cancel')),
     group_pid INTEGER,
     group_started TEXT,
     CHECK ((result = 'stopped') = (stopped_by IS NOT NULL))
   );
   INSERT INTO attempts_new (rowid, attempt_id, order_id, task_id, event_id, starter_pid, terminal, run_dir, base_commit,
       head_commit, result, outcome, summary, changed_lines, minutes, started_at, ended_at, note, reviewed_change)
     SELECT rowid, attempt_id, order_id, task_id, event_id, starter_pid, terminal, run_dir, base_commit,
       head_commit, result, outcome, summary, changed_lines, minutes, started_at, ended_at, note, reviewed_change
     FROM attempts;
   CREATE TABLE proofs_new (
     order_id TEXT NOT NULL REFERENCES orders,
     name TEXT NOT NULL,
     commit_sha TEXT NOT NULL,
     task_id TEXT NOT NULL REFERENCES tasks,
     attempt_id TEXT NOT NULL REFERENCES attempts_new,
     command TEXT NOT NULL,
     exit_code INTEGER,
     passed INTEGER NOT NULL,
     timed_out INTEGER NOT NULL,
     log_path TEXT NOT NULL,
     output_sha256 TEXT NOT NULL,
     ran_at TEXT NOT NULL,
     UNIQUE (order_id, name, commit_sha)
   );
   INSERT INTO proofs_new (rowid, order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed, timed_out,
       log_path, output_sha256, ran_at)
     SELECT rowid, order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed, timed_out,
       log_path, output_sha256, ran_at
     FROM proofs;
   DROP TABLE proofs;
   DROP TABLE attempts;
   ALTER TABLE attempts_new RENAME TO attempts;
   ALTER TABLE proofs_new RENAME TO proofs;`,
  // The owner's hold of an order. A released or expired one stays, for the work it still has to resume: resume is a
  // JSON array of the Resume of each attempt that the hold stopped and that is not queued again yet.
  `CREATE TABLE holds (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     held_by TEXT NOT NULL,
     at TEXT NOT NULL,
     until TEXT REFERENCES orders,
     released_at TEXT,
     resume TEXT NOT NULL DEFAULT '[]'
   );`,
  // A cancel drops the lead's waits for the cancelled order, so this is what releasedOrders still sees of them.
  `ALTER TABLE orders ADD COLUMN lead_wait_cancelled INTEGER NOT NULL DEFAULT 0;`,
  // The owner's retirement of a failed task that a later one superseded. The task stays failed.
  `ALTER TABLE tasks ADD COLUMN retired_by TEXT;
   ALTER TABLE tasks ADD COLUMN retired_at TEXT;
   ALTER TABLE tasks ADD COLUMN retired_reason TEXT;`,
  // allowance_key is NULL until a claim has resolved the role's allowance, and 'none' for an ungated role. queued_at
  // keeps the place in the queue of a start that an attempt took, so that putBack can give it back.
  `ALTER TABLE queued_starts ADD COLUMN allowance_key TEXT;
   ALTER TABLE attempts ADD COLUMN queued_at TEXT;`,
  // JSON of the AllowanceRejection that ended the attempt (ADR 0060); NULL for every other attempt, which is charged.
  `ALTER TABLE attempts ADD COLUMN allowance TEXT;`,
  // 1 for an attempt that `churn start` launched: an allowance ending of it queues no retry (ADR 0060).
  `ALTER TABLE attempts ADD COLUMN direct INTEGER;`,
  // Where a request came from, set once when it is made. An external one is to wait for the owner's Hand in (ADR 0046).
  `ALTER TABLE requests ADD COLUMN origin TEXT NOT NULL DEFAULT 'owner' CHECK (origin IN ('owner', 'external'));`,
  // Each check that a merge ran, for `churn timing`. The merge's row is removed when it ends.
  `CREATE TABLE gate_runs (
     order_id TEXT NOT NULL REFERENCES orders,
     name TEXT NOT NULL,
     commit_sha TEXT NOT NULL,
     started_at TEXT NOT NULL,
     ended_at TEXT NOT NULL
   );`,
  // The Claude session that the attempt ran in, which the next step of its order may resume (ADR 0063).
  `ALTER TABLE attempts ADD COLUMN session_id TEXT;`,
  // A feature that is one work order (ADR 0063), with the roles that end it as they were at hand-in.
  `CREATE TABLE one_order_features (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     request_id TEXT NOT NULL UNIQUE REFERENCES requests,
     reviewer TEXT NOT NULL,
     verifier TEXT NOT NULL
   );`,
  // What an attempt used, for `churn timing` (ADR 0064). NULL is unknown; earlier attempts are not backfilled.
  `ALTER TABLE attempts ADD COLUMN resumed INTEGER;
   ALTER TABLE attempts ADD COLUMN input_tokens INTEGER;
   ALTER TABLE attempts ADD COLUMN cache_read_tokens INTEGER;
   ALTER TABLE attempts ADD COLUMN cache_creation_tokens INTEGER;
   ALTER TABLE attempts ADD COLUMN output_tokens INTEGER;
   ALTER TABLE attempts ADD COLUMN refused_calls INTEGER;`,
  // The commit of the project home that an order and an attempt read their factory at. NULL is from before a home.
  `ALTER TABLE orders ADD COLUMN home_commit TEXT;
   ALTER TABLE attempts ADD COLUMN home_commit TEXT;`,
  // The commit of the project home that a proof was run under, and the approved one that an order landed under.
  `ALTER TABLE proofs ADD COLUMN home_commit TEXT;
   ALTER TABLE orders ADD COLUMN landed_home_commit TEXT;`,
  // A work order whose result is a patch of its project home. The row marks it from its creation.
  `CREATE TABLE home_patches (order_id TEXT PRIMARY KEY REFERENCES orders, base_commit TEXT NOT NULL, attempt_id TEXT,
     patch_path TEXT, ready_at TEXT);`,
  // Which request each work order was handed in from. Earlier orders are not backfilled.
  `CREATE TABLE request_orders (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     request_id TEXT NOT NULL REFERENCES requests
   );`,
  // Delegated authority (ADR 0078). criteria, scope, actions, choices and limits are JSON. An operation's id is the key
  // that its caller chose.
  `CREATE TABLE grants (
     grant_id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     level TEXT NOT NULL CHECK (level IN ('outcome', 'project', 'session')),
     session TEXT,
     request_id TEXT,
     side TEXT NOT NULL,
     account TEXT NOT NULL,
     route TEXT NOT NULL,
     outcome TEXT,
     criteria TEXT NOT NULL,
     scope TEXT NOT NULL,
     actions TEXT NOT NULL,
     choices TEXT NOT NULL,
     limits TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'revoked', 'expired')),
     version INTEGER NOT NULL,
     expires_at TEXT NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE delegated_work (
     subject_id TEXT NOT NULL,
     repo TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('request', 'order')),
     grant_id TEXT NOT NULL REFERENCES grants,
     scope TEXT NOT NULL,
     released_at TEXT,
     PRIMARY KEY (subject_id, grant_id)
   );
   CREATE TABLE confirmations (
     confirmation_id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     action TEXT NOT NULL,
     target TEXT NOT NULL,
     revision TEXT NOT NULL,
     input_hash TEXT NOT NULL,
     side TEXT NOT NULL,
     account TEXT NOT NULL,
     route TEXT NOT NULL,
     expires_at TEXT NOT NULL,
     used_at TEXT
   );
   CREATE TABLE operations (
     operation_id TEXT NOT NULL,
     repo TEXT NOT NULL,
     grant_id TEXT,
     confirmation_id TEXT,
     actor TEXT NOT NULL,
     model TEXT,
     action TEXT NOT NULL,
     target TEXT NOT NULL,
     revision TEXT,
     input_hash TEXT NOT NULL,
     outcome TEXT NOT NULL CHECK (outcome IN ('committed', 'refused')),
     result TEXT NOT NULL,
     at TEXT NOT NULL,
     PRIMARY KEY (repo, operation_id)
   );`,
  // The spending ledger (ADR 0080), in millionths of a dollar. spent is NULL while held. grant_id has no foreign key:
  // recordTables lists this table before grants.
  `CREATE TABLE reservations (
     launch_id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     grant_id TEXT NOT NULL,
     subject_id TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('curator', 'lead', 'foreman', 'worker')),
     worst INTEGER NOT NULL,
     spent INTEGER,
     state TEXT NOT NULL CHECK (state IN ('held', 'settled')),
     created_at TEXT NOT NULL,
     settled_at TEXT
   );`,
  // When the wrapper of a delegated attempt took its one launch of the agent.
  `ALTER TABLE attempts ADD COLUMN launched_at TEXT;`,
  // What supervision last saw of delegated work, and what it has yet to do about it (ADR 0079).
  `CREATE TABLE supervision (repo TEXT PRIMARY KEY, cursor INTEGER NOT NULL);
   CREATE TABLE supervised (
     subject_id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     grant_id TEXT NOT NULL,
     state TEXT NOT NULL,
     state_key TEXT NOT NULL,
     since TEXT NOT NULL,
     due TEXT
   );
   CREATE TABLE intents (
     id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     subject_id TEXT NOT NULL,
     state_key TEXT NOT NULL,
     kind TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'stale', 'refused')),
     at TEXT NOT NULL,
     UNIQUE (subject_id, state_key, kind)
   );`,
  // Why an order is blocked, where the factory knows it, and what delegated work asks the owner (ADR 0079).
  `ALTER TABLE orders ADD COLUMN block_cause TEXT;
   CREATE TABLE packets (
     id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     grant_id TEXT NOT NULL,
     subject_id TEXT NOT NULL,
     state_key TEXT NOT NULL,
     body TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('open', 'resolved', 'stale')),
     resolution TEXT,
     created_at TEXT NOT NULL,
     resolved_at TEXT,
     UNIQUE (subject_id, state_key)
   );`,
  // What delegated work has reached, each once (ADR 0079).
  `CREATE TABLE milestones (
     repo TEXT NOT NULL,
     subject_id TEXT NOT NULL,
     name TEXT NOT NULL,
     at TEXT NOT NULL,
     UNIQUE (subject_id, name)
   );`,
  // The lane of an order and of a handed-in request (ADR 0081). NULL is the implicit route; an order's never changes.
  `ALTER TABLE orders ADD COLUMN lane TEXT;
   ALTER TABLE requests ADD COLUMN lane TEXT;`,
  // The lane's stage that a task works at. NULL without a lane, and for a direct start.
  `ALTER TABLE tasks ADD COLUMN stage TEXT;`,
  // Each time an order waited at its owner gate, and the owner's answer (ADR 0083).
  `CREATE TABLE owner_gates (
     attempt_id TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders,
     change TEXT NOT NULL,
     digest TEXT NOT NULL,
     code TEXT NOT NULL,
     answers TEXT NOT NULL,
     answer TEXT,
     directions TEXT,
     opened_at TEXT NOT NULL,
     answered_at TEXT
   );`,
  // Full runs after landings (ADR 0085). A landing is pending while landed_at is NULL, and spent once it has a run_id.
  `CREATE TABLE full_check_projects (
     repo TEXT PRIMARY KEY,
     opted_in_commit TEXT NOT NULL,
     opted_in_at TEXT NOT NULL,
     every_merges INTEGER NOT NULL,
     status_commit TEXT,
     last_pass_commit TEXT,
     last_pass_at TEXT
   );
   CREATE TABLE full_check_landings (
     order_id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     commit_sha TEXT NOT NULL,
     landed_at TEXT,
     run_id TEXT
   );
   CREATE TABLE full_check_runs (
     run_id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     source TEXT NOT NULL CHECK (source IN ('periodic', 'manual')),
     commit_sha TEXT,
     state TEXT NOT NULL CHECK (state IN ('running', 'passed', 'failed', 'interrupted')),
     reason TEXT,
     pid INTEGER NOT NULL,
     started TEXT,
     group_pid INTEGER,
     group_started TEXT,
     restarted INTEGER NOT NULL DEFAULT 0,
     failures TEXT,
     asked_at TEXT NOT NULL,
     ended_at TEXT
   );
   CREATE UNIQUE INDEX full_check_running ON full_check_runs (repo) WHERE state = 'running';
   CREATE TABLE full_check_periods (
     period_id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     since_commit TEXT NOT NULL,
     since_at TEXT NOT NULL,
     from_commit TEXT NOT NULL,
     run_id TEXT NOT NULL,
     request_id TEXT,
     closed_at TEXT
   );
   CREATE UNIQUE INDEX full_check_open_period ON full_check_periods (repo) WHERE closed_at IS NULL;`,
  // What a merge was about to fast-forward the default branch to, so that a killed one is finished (ADR 0089).
  `CREATE TABLE default_landings (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     attempt_id TEXT NOT NULL,
     target TEXT NOT NULL,
     commit_sha TEXT NOT NULL,
     home_commit TEXT
   );`,
  // 'transcript_quiet' for a reported agent that was ended without an hc status (ADR 0090); NULL for every other attempt.
  `ALTER TABLE attempts ADD COLUMN end_reason TEXT;`,
  // The owner's discard of a request, and the start time that tells its runner from another process that got its pid
  // later. SQLite cannot change a CHECK, so requests is rebuilt, and every table whose foreign keys reach it.
  `CREATE TABLE requests_new (
     request_id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     text TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('running', 'asked', 'drafted', 'failed', 'handed_in', 'discarded')),
     reason TEXT,
     runner_pid INTEGER NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     origin TEXT NOT NULL DEFAULT 'owner' CHECK (origin IN ('owner', 'external')),
     lane TEXT,
     runner_started TEXT
   );
   INSERT INTO requests_new (rowid, request_id, repo, text, state, reason, runner_pid, created_at, updated_at, origin, lane)
     SELECT rowid, request_id, repo, text, state, reason, runner_pid, created_at, updated_at, origin, lane FROM requests;
   CREATE TABLE request_entries_new (
     request_id TEXT NOT NULL REFERENCES requests_new,
     kind TEXT NOT NULL CHECK (kind IN ('questions', 'answer', 'order', 'feature')),
     body TEXT NOT NULL,
     at TEXT NOT NULL
   );
   INSERT INTO request_entries_new (rowid, request_id, kind, body, at)
     SELECT rowid, request_id, kind, body, at FROM request_entries;
   CREATE TABLE features_new (
     request_id TEXT PRIMARY KEY REFERENCES requests_new,
     repo TEXT NOT NULL,
     title TEXT NOT NULL,
     target TEXT NOT NULL,
     base_commit TEXT,
     brief TEXT NOT NULL,
     created_at TEXT NOT NULL,
     landing_order_id TEXT REFERENCES orders,
     UNIQUE (repo, target)
   );
   INSERT INTO features_new (rowid, request_id, repo, title, target, base_commit, brief, created_at, landing_order_id)
     SELECT rowid, request_id, repo, title, target, base_commit, brief, created_at, landing_order_id FROM features;
   CREATE TABLE feature_slices_new (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     feature_id TEXT NOT NULL REFERENCES features_new,
     slice_id TEXT NOT NULL,
     landing_commit TEXT
   );
   INSERT INTO feature_slices_new (rowid, order_id, feature_id, slice_id, landing_commit)
     SELECT rowid, order_id, feature_id, slice_id, landing_commit FROM feature_slices;
   CREATE TABLE one_order_features_new (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     request_id TEXT NOT NULL UNIQUE REFERENCES requests_new,
     reviewer TEXT NOT NULL,
     verifier TEXT NOT NULL
   );
   INSERT INTO one_order_features_new (rowid, order_id, request_id, reviewer, verifier)
     SELECT rowid, order_id, request_id, reviewer, verifier FROM one_order_features;
   CREATE TABLE request_orders_new (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     request_id TEXT NOT NULL REFERENCES requests_new
   );
   INSERT INTO request_orders_new (rowid, order_id, request_id)
     SELECT rowid, order_id, request_id FROM request_orders;
   DROP TABLE request_entries;
   DROP TABLE feature_slices;
   DROP TABLE features;
   DROP TABLE one_order_features;
   DROP TABLE request_orders;
   DROP TABLE requests;
   ALTER TABLE requests_new RENAME TO requests;
   ALTER TABLE request_entries_new RENAME TO request_entries;
   ALTER TABLE features_new RENAME TO features;
   ALTER TABLE feature_slices_new RENAME TO feature_slices;
   ALTER TABLE one_order_features_new RENAME TO one_order_features;
   ALTER TABLE request_orders_new RENAME TO request_orders;`,
  // A request's opt-in to curator defaults, and the defaults taken for it (ADR 0097).
  `ALTER TABLE requests ADD COLUMN assume_defaults INTEGER NOT NULL DEFAULT 0 CHECK (assume_defaults IN (0, 1));
   ALTER TABLE requests ADD COLUMN taken_defaults TEXT NOT NULL DEFAULT '[]';`,
  // The ADR numbers that Hand in gave each work order. A row is never deleted when its order ends, so that its number
  // is not given again (ADR 0098).
  `CREATE TABLE adr_numbers (
     order_id TEXT NOT NULL REFERENCES orders,
     number INTEGER NOT NULL,
     decision TEXT NOT NULL,
     directory TEXT NOT NULL,
     filename_pattern TEXT NOT NULL,
     reserved_at TEXT NOT NULL,
     PRIMARY KEY (order_id, number)
   );`,
  // The class of a ticket of the test line (NULL is a diagnostic), whether it got the turn, and how many merges went
  // ahead of a waiting diagnostic. The merges already in line keep their order.
  `ALTER TABLE test_line ADD COLUMN "merge" TEXT CHECK ("merge" IN ('fifo', 'priority'));
   ALTER TABLE test_line ADD COLUMN granted INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE test_line ADD COLUMN merges_ahead INTEGER NOT NULL DEFAULT 0;
   UPDATE test_line SET "merge" = 'fifo' WHERE EXISTS (SELECT 1 FROM merges
     WHERE merges.order_id = test_line.order_id AND merges.pid = test_line.pid);`,
  // What a price needs of an attempt's usage (ADR 0100). NULL is unknown.
  `ALTER TABLE attempts ADD COLUMN model TEXT;
   ALTER TABLE attempts ADD COLUMN model_calls INTEGER;
   ALTER TABLE attempts ADD COLUMN cache_creation_5m_tokens INTEGER;
   ALTER TABLE attempts ADD COLUMN cache_creation_1h_tokens INTEGER;`,
  // The curator and foreman runs that ended, each of a request or of a work order (ADR 0100).
  `CREATE TABLE pi_runs (
     run_id TEXT PRIMARY KEY,
     kind TEXT NOT NULL CHECK (kind IN ('curator', 'foreman')),
     order_id TEXT REFERENCES orders,
     request_id TEXT REFERENCES requests,
     started_at TEXT NOT NULL,
     ended_at TEXT NOT NULL,
     model TEXT,
     model_calls INTEGER,
     input_tokens INTEGER,
     cache_read_tokens INTEGER,
     cache_creation_tokens INTEGER,
     output_tokens INTEGER,
     cache_creation_5m_tokens INTEGER,
     cache_creation_1h_tokens INTEGER,
     CHECK ((order_id IS NULL) != (request_id IS NULL))
   );`,
  // The added plus deleted lines of a landing (ADR 0100). NULL is unknown.
  `ALTER TABLE default_landings ADD COLUMN changed_lines INTEGER;`,
  // Whether an attempt's tokens are only a lower bound, and what each model used of them, as JSON (ADR 0103).
  // NULL is unknown.
  `ALTER TABLE attempts ADD COLUMN tokens_lower_bound INTEGER;
   ALTER TABLE attempts ADD COLUMN model_parts TEXT;`,
  // A landing that the selected release cannot read pauses its project (ADR 0106). NULL landed_at is not confirmed.
  `CREATE TABLE pending_runtime_updates (
     repo TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders,
     target TEXT NOT NULL,
     commit_sha TEXT NOT NULL,
     reason TEXT NOT NULL,
     recorded_at TEXT NOT NULL,
     landed_at TEXT
   );`,
  // An attempt's harness, and how a model that was not read at settlement was found (ADR 0104). No backfill: only
  // `churn restore-usage` fills earlier attempts.
  `ALTER TABLE attempts ADD COLUMN harness TEXT;
   ALTER TABLE attempts ADD COLUMN model_source TEXT CHECK (model_source IN ('restored', 'inferred'));`,
  // The prompt cache lifetime requested at an attempt's launch (ADR 0108). NULL is unset or not recorded: no backfill.
  `ALTER TABLE attempts ADD COLUMN prompt_cache_ttl TEXT CHECK (prompt_cache_ttl IN ('5m', '1h'));`,
  // When Git says that a landing with no observed time was committed (ADR 0110). Apart from default_landings, whose rows
  // can finish a killed merge. No backfill: only `churn restore-landings` writes it.
  `CREATE TABLE restored_landings (
     order_id TEXT NOT NULL REFERENCES orders,
     commit_sha TEXT NOT NULL,
     target TEXT NOT NULL,
     committed_at TEXT NOT NULL,
     restored_at TEXT NOT NULL,
     PRIMARY KEY (order_id, commit_sha)
   );`,
  // Whether a landing's group went through at the first try (ADR 0112). NULL is unknown: no backfill.
  `ALTER TABLE default_landings ADD COLUMN first_pass INTEGER CHECK (first_pass IN (0, 1));`,
  // What `churn restore-landings` found of a landing that observed none (ADR 0112), and from what. Apart from
  // default_landings, as restored_landings is.
  `CREATE TABLE restored_landing_metrics (
     order_id TEXT NOT NULL REFERENCES orders,
     commit_sha TEXT NOT NULL,
     metric TEXT NOT NULL CHECK (metric IN ('changed_lines', 'first_pass')),
     value INTEGER NOT NULL CHECK (metric != 'first_pass' OR value IN (0, 1)),
     source TEXT NOT NULL CHECK (source IN ('attempt_ranges', 'trailers', 'group_records')),
     base_commit TEXT,
     target TEXT,
     restored_at TEXT NOT NULL,
     PRIMARY KEY (order_id, commit_sha, metric)
   );`,
  // A patch of a project home that a review approves before the owner may apply it. `patch_path` stays NULL until then,
  // and `proposed_path` and `tree` are what the review reads.
  `ALTER TABLE home_patches ADD COLUMN reviewed INTEGER NOT NULL DEFAULT 0 CHECK (reviewed IN (0, 1));
   ALTER TABLE home_patches ADD COLUMN proposed_path TEXT;
   ALTER TABLE home_patches ADD COLUMN tree TEXT;`,
  // The finding records of a review, as JSON (ADR 0114). NULL is a report without records: no backfill.
  `ALTER TABLE attempts ADD COLUMN findings TEXT;`,
];

export type Db = DatabaseSync;

/** What a reading of an attempt's session says it used. */
export type Usage = Pick<
  SettlementReading,
  "tokens" | "refusedCalls" | "model" | "modelCalls" | "cacheLifetimes" | "modelParts" | "lowerBound"
>;

const now = () => new Date().toISOString();

/**
 * Takes the write lock at once: a transaction that reads first and then writes fails without waiting. Inside an open
 * transaction it only runs, and the outer one commits or rolls back everything.
 */
export function transaction<T>(db: Db, run: () => T): T {
  if (db.isTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = run();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function openDb(path: string): Db {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: 5_000, enableForeignKeyConstraints: true });
  const newer = (version: number) => new Error(`${path} has schema version ${version}, newer than this churn`);
  // Both refusals come before useWal, which writes to the file.
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
  if (tables.length && !tables.some((table) => table.name === "schema_version")) {
    db.close();
    throw new Error(`${path} is not a factory database`);
  }
  const found = tables.length ? schemaVersion(db) : 0;
  if (found > migrations.length) {
    db.close();
    throw newer(found);
  }
  useWal(db);
  transaction(db, () => {
    db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
    const row = db.prepare("SELECT version FROM schema_version").get();
    if (!row) db.exec("INSERT INTO schema_version VALUES (0)");
    const version = Number(row?.version ?? 0);
    if (version > migrations.length) throw newer(version);
    for (const migration of migrations.slice(version)) db.exec(migration);
    db.prepare("UPDATE schema_version SET version = ?").run(migrations.length);
  });
  return db;
}

/** SQLite does not wait out the busy timeout when processes switch a new file to WAL at once. */
function useWal(db: Db) {
  for (const deadline = Date.now() + 5_000; ; ) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5 || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

export type KeyedCommand = "say" | "curate new" | "curate answer" | "curate hand-in" | "curate discard";

/** What the first call of a command with this key printed. */
export function savedResult(db: Db, command: KeyedCommand, key: string): unknown {
  const row = db.prepare("SELECT result FROM command_keys WHERE command = ? AND key = ?").get(command, key);
  return row && JSON.parse(row.result as string);
}

/**
 * Runs `work` once for a command and key, and returns the first result to a repeat (ADR 0044). The key is stored in the
 * transaction of the work, so a call that is killed or refused leaves neither.
 */
export function once<T>(
  db: Db,
  command: KeyedCommand,
  key: string | undefined,
  work: () => T,
): { result: T; repeated: boolean } {
  return transaction(db, () => {
    if (key !== undefined) {
      const saved = savedResult(db, command, key);
      if (saved !== undefined) return { result: saved as T, repeated: true };
    }
    const result = work();
    if (key !== undefined) {
      db.prepare("INSERT INTO command_keys (command, key, result, at) VALUES (?, ?, ?, ?)").run(
        command, key, JSON.stringify(result), now());
    }
    return { result, repeated: false };
  });
}

type OutboxName =
  | "attempt.started" | "attempt.ended"
  | "order.blocked" | "order.reopened" | "order.merged"
  | "request.asked" | "request.drafted" | "request.failed";

/** Ids and states only: never a title, reason, brief, report or reply. Call inside the transaction of the change. */
function addOutbox(
  db: Db,
  name: OutboxName,
  data: { repo: string; id: string; state: string; orderId?: string; lane?: string },
) {
  const lane = name.startsWith("order.")
    ? (db.prepare("SELECT lane FROM orders WHERE order_id = ?").get(data.id)?.lane as string | null | undefined)
    : undefined;
  db.prepare("INSERT INTO outbox (name, data, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
    .run(name, JSON.stringify(lane ? { ...data, lane } : data), now());
}

/** The attempt's result is the event's state. Call inside the transaction of the change. */
function addAttemptOutbox(db: Db, attemptId: string, name: "attempt.started" | "attempt.ended") {
  const { repo, order_id, result, lane } = db
    .prepare("SELECT repo, order_id, result, lane FROM attempts JOIN orders USING (order_id) WHERE attempt_id = ?")
    .get(attemptId)!;
  addOutbox(db, name, {
    repo: repo as string, id: attemptId, state: result as string, orderId: order_id as string,
    ...(lane !== null && { lane: lane as string }),
  });
}

/**
 * The outward events after `after`, in order, of one repository if `repo` is given: repositories with the same factory id
 * share a database. `cursor` is the `after` of the next call.
 */
export function outboxAfter(db: Db, after: number, repo?: string) {
  const events = db
    .prepare(`SELECT seq, name, at, data FROM outbox
      WHERE seq > ?1 AND (?2 IS NULL OR json_extract(data, '$.repo') = ?2) ORDER BY seq`)
    .all(after, repo ?? null)
    .map((row) => ({
      seq: row.seq as number,
      name: row.name as OutboxName,
      at: row.at as string,
      data: JSON.parse(row.data as string),
    }));
  return { events, cursor: events.at(-1)?.seq ?? after };
}

/**
 * At most `limit` of the outward events after `after` of the repositories in `repos`, and no events without `after`.
 * `more` says that others follow `cursor`. `reset` says that `after` is beyond every number that was ever given, so the
 * cursor is of another database. It only reads.
 */
export function outboxPage(db: Db, after: number | undefined, repos: string[], limit = 200) {
  const highest = Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'outbox'").get()?.seq ?? 0);
  const reset = after !== undefined && after > highest;
  if (after === undefined || reset) return { cursor: highest, events: [], more: false, reset };
  const rows = db
    .prepare(`SELECT seq, name, at, data FROM outbox
      WHERE seq > ? AND json_extract(data, '$.repo') IN (SELECT value FROM json_each(?)) ORDER BY seq LIMIT ?`)
    .all(after, JSON.stringify(repos), limit + 1);
  const events = rows.slice(0, limit).map((row) => ({
    seq: row.seq as number,
    name: row.name as OutboxName,
    at: row.at as string,
    data: JSON.parse(row.data as string),
  }));
  const more = rows.length > limit;
  return { cursor: more ? events.at(-1)!.seq : highest, events, more, reset };
}

export interface Claim {
  factory: string;
  repo: string;
  slug: string;
  title: string;
  goal: string;
  definitionHash: string;
  role: string;
  checks: string[];
  eventId?: string;
  minutes: number;
  /** The commit of the project home that a new order is pinned to. */
  homeCommit?: string | null;
  /** The lane of a new order. An existing order with another one is refused. */
  lane?: string;
  /** The highest attempt number of this slug and role that has a run directory. */
  lastRunDir: number;
  runDir: (attemptId: string) => string;
}

export interface Claimed {
  attemptId: string;
  runDir: string;
  checks: string[];
  startedAt: string;
}

export function attemptByEvent(db: Db, eventId: string): { terminal: string | null; runDir: string } | undefined {
  const row = db.prepare("SELECT terminal, run_dir FROM attempts WHERE event_id = ?").get(eventId);
  return row && { terminal: row.terminal as string | null, runDir: row.run_dir as string };
}

/** A cancelled order takes no more work. Call inside a transaction. */
function refuseCancelled(db: Db, orderId: string) {
  const state = db.prepare("SELECT state FROM orders WHERE order_id = ?").get(orderId)?.state;
  if (state === "cancelled") throw new Error(`work order ${orderId} is cancelled`);
}

/** A ready verdict on the allowance of a role: `key` is 'none' for an ungated role. */
export interface StartAllowance {
  key: string;
  level: "open" | "slow" | "hold";
  reason: string;
}

/**
 * Why the allowance refuses a start of the order now, or nothing. Slow lets one task of the factory run at a time;
 * `except` is a task that does not count. Call inside a transaction.
 */
function allowanceRefusal(db: Db, orderId: string, allowance: StartAllowance | undefined, except?: string): string | undefined {
  if (allowance?.level === "hold") return allowance.reason;
  if (allowance?.level !== "slow") return;
  const busy = db
    .prepare(
      `SELECT 1 FROM tasks JOIN orders USING (order_id)
       WHERE tasks.state = 'running' AND task_id IS NOT ?
         AND factory = (SELECT factory FROM orders WHERE order_id = ?)`,
    )
    .get(except ?? null, orderId);
  return busy ? allowance.reason : undefined;
}

/** Inserts the attempt, and its order and task if they are new. */
export function claimAttempt(
  db: Db,
  claim: Claim & { allowance?: StartAllowance },
): Claimed | { existing: { terminal: string | null; runDir: string } } {
  return transaction(db, () => {
    const existing = claim.eventId === undefined ? undefined : attemptByEvent(db, claim.eventId);
    if (existing) return { existing };
    const wait = runtimeWait(db, claim.repo);
    if (wait) throw new Error(`${waitMessage(wait)}. No attempt was started.`);
    const at = now();

    db.prepare(
      `INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at,
         home_commit, lane)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?) ON CONFLICT (repo, slug) DO NOTHING`,
    ).run(`${claim.factory}/${claim.slug}`, claim.factory, claim.repo, claim.slug, claim.title, claim.goal,
      `churn/${claim.slug}`, claim.definitionHash, at, at, claim.homeCommit ?? null, claim.lane ?? null);
    const order = db.prepare("SELECT order_id, lane FROM orders WHERE repo = ? AND slug = ?").get(claim.repo, claim.slug)!;
    const orderId = order.order_id as string;
    refuseCancelled(db, orderId);
    if (claim.lane !== undefined && order.lane !== claim.lane) {
      const stored = order.lane === null ? "no lane" : `lane "${order.lane}"`;
      throw new Error(`work order ${orderId} is in ${stored}, not in lane "${claim.lane}"`);
    }
    if (ownerHold(db, orderId)) throw new Error(heldRefusal(orderId));
    const stopping = db.prepare(`SELECT attempt_id FROM attempts WHERE order_id = ? AND ${isPendingStop}`).get(orderId);
    if (stopping) throw new Error(`attempt ${stopping.attempt_id} of ${orderId} is still being stopped`);
    // The throw also takes back a new order.
    const refusal = allowanceRefusal(db, orderId, claim.allowance);
    if (refusal) throw new Error(refusal);

    let task = db
      .prepare("SELECT task_id, checks FROM tasks WHERE order_id = ? AND role = ? AND state IN ('waiting', 'running')")
      .get(orderId, claim.role) as { task_id: string; checks: string } | undefined;
    if (!task) {
      const n = Number(db.prepare("SELECT COALESCE(MAX(n), 0) + 1 AS n FROM tasks WHERE order_id = ?").get(orderId)!.n);
      task = { task_id: `${orderId}#${n}`, checks: JSON.stringify(claim.checks) };
      db.prepare(
        `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`,
      ).run(task.task_id, orderId, n, claim.role, claim.goal, task.checks, at, at);
    }

    const { attemptId, runDir } = insertAttempt(db, {
      ...claim,
      orderId,
      taskId: task.task_id,
      starterPid: process.pid,
      at,
      direct: true,
    });
    return { attemptId, runDir, checks: JSON.parse(task.checks), startedAt: at };
  });
}

/** Inserts the next attempt of the slug and role, and marks its task running. Call inside a transaction. */
function insertAttempt(
  db: Db,
  attempt: {
    orderId: string;
    taskId: string;
    slug: string;
    role: string;
    eventId?: string;
    note?: string;
    minutes: number;
    lastRunDir: number;
    runDir: (attemptId: string) => string;
    starterPid: number;
    at: string;
    queuedAt?: string;
    direct?: boolean;
  },
) {
  const prefix = `${attempt.slug}/${attempt.role}/`;
  const taken = db
    .prepare("SELECT attempt_id FROM attempts WHERE substr(attempt_id, 1, length(?1)) = ?1")
    .all(prefix)
    .map((row) => Number((row.attempt_id as string).slice(prefix.length)));
  const attemptId = `${prefix}${Math.max(attempt.lastRunDir, ...taken) + 1}`;
  const runDir = attempt.runDir(attemptId);

  db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, event_id, note, starter_pid, run_dir, result, minutes, started_at,
       queued_at, direct, home_commit)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, (SELECT home_commit FROM orders WHERE order_id = ?))`,
  ).run(attemptId, attempt.orderId, attempt.taskId, attempt.eventId ?? null, attempt.note ?? null, attempt.starterPid,
    runDir, attempt.minutes, attempt.at, attempt.queuedAt ?? null, attempt.direct ? 1 : null, attempt.orderId);
  addAttemptOutbox(db, attemptId, "attempt.started");
  setTaskState(db, attempt.taskId, "running");
  dropResume(db, attempt.taskId);
  return { attemptId, runDir };
}

function setTaskState(db: Db, taskId: string, state: "waiting" | "running" | "passed" | "failed") {
  const at = now();
  db.prepare("UPDATE tasks SET state = ?, updated_at = ? WHERE task_id = ?").run(state, at, taskId);
  db.prepare("UPDATE orders SET updated_at = ? WHERE order_id = (SELECT order_id FROM tasks WHERE task_id = ?)").run(at, taskId);
}

export function setBaseCommit(db: Db, attemptId: string, commit: string) {
  db.prepare("UPDATE attempts SET base_commit = ? WHERE attempt_id = ?").run(commit, attemptId);
}

export function setTerminal(db: Db, attemptId: string, terminal: string) {
  db.prepare("UPDATE attempts SET terminal = ? WHERE attempt_id = ?").run(terminal, attemptId);
}

export function setHeadCommit(db: Db, attemptId: string, commit: string) {
  db.prepare("UPDATE attempts SET head_commit = ? WHERE attempt_id = ? AND result != 'stopped'").run(commit, attemptId);
}

/** Says whether it did: a stopped attempt stays stopped. */
export function setNotStarted(db: Db, attemptId: string, error: string): boolean {
  return transaction(db, () => {
    if (isStopped(db, attemptId)) return false;
    const at = now();
    db.prepare("UPDATE attempts SET result = 'not_started', summary = ?, ended_at = ? WHERE attempt_id = ?").run(error, at, attemptId);
    addAttemptOutbox(db, attemptId, "attempt.ended");
    const { task_id } = db.prepare("SELECT task_id FROM attempts WHERE attempt_id = ?").get(attemptId)!;
    const other = db.prepare("SELECT 1 FROM attempts WHERE task_id = ? AND result = 'running'").get(task_id!);
    if (!other) setTaskState(db, task_id as string, "waiting");
    return true;
  });
}

export type StopCause = "hold" | "cancel";

/** An attempt that uses up one of its task's attempts. */
const isCharged = `result NOT IN ('not_started', 'stopped') AND allowance IS NULL`;

/** A stopped attempt whose processes may still run, until `settleStopped`. */
const isPendingStop = `result = 'stopped' AND ended_at IS NULL`;

/**
 * Stops an attempt that has not ended, also one that reported and whose proofs still run. Its task stays running until
 * `settleStopped`. The first cause stays. Says whether it stopped it.
 */
export function markStopped(db: Db, attemptId: string, by: StopCause): boolean {
  const { changes } = db
    .prepare(`UPDATE attempts SET result = 'stopped', stopped_by = ?, ended_at = NULL WHERE attempt_id = ? AND ${unfinished}`)
    .run(by, attemptId);
  return changes > 0;
}

export function isStopped(db: Db, attemptId: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM attempts WHERE attempt_id = ? AND result = 'stopped'").get(attemptId));
}

/** The stopped attempts that are not settled, with what is left to end. */
export function pendingStops(
  db: Db,
): ({ attemptId: string; terminal: string | null; starterPid: number } & Pick<Ticket, "group" | "groupStarted">)[] {
  return db
    .prepare(
      `SELECT attempt_id AS attemptId, terminal, starter_pid AS starterPid, group_pid AS "group",
         group_started AS groupStarted
       FROM attempts WHERE ${isPendingStop} ORDER BY rowid`,
    )
    .all()
    .map((row) => ({ ...row }) as unknown as ReturnType<typeof pendingStops>[number]);
}

/**
 * Ends a stopped attempt whose processes are gone. It gives the foreman no event, because the owner stopped it. Says
 * whether it ended it.
 */
export function settleStopped(db: Db, attemptId: string): boolean {
  return transaction(db, () => {
    const { changes } = db
      .prepare(`UPDATE attempts SET ended_at = ? WHERE attempt_id = ? AND ${isPendingStop}`)
      .run(now(), attemptId);
    if (!changes) return false;
    addAttemptOutbox(db, attemptId, "attempt.ended");
    const { task_id, order_id } = db.prepare("SELECT task_id, order_id FROM attempts WHERE attempt_id = ?").get(attemptId)!;
    const other = db
      .prepare(`SELECT 1 FROM attempts WHERE task_id = ? AND (result = 'running' OR ${isPendingStop})`)
      .get(task_id!);
    if (!other) setTaskState(db, task_id as string, "waiting");
    queueResume(db, order_id as string);
    return true;
  });
}

/**
 * Keeps the process group that runs for the attempt, and when its leader started, so that a stop can end it. A late
 * wrapper of an attempt that was settled without it changes nothing.
 */
export function setAttemptGroup(db: Db, attemptId: string, group: number) {
  db.prepare(
    "UPDATE attempts SET group_pid = ?, group_started = ? WHERE attempt_id = ? AND result NOT IN ('lost', 'not_started')",
  ).run(group, startTime(group) ?? null, attemptId);
}

/**
 * Keeps in the summary of a running attempt why its agent, as far as is known, has not begun a turn, so that a lost
 * wrapper leaves that behind. `null` takes it back.
 */
export function setPreTurn(db: Db, attemptId: string, reason: string | null) {
  db.prepare("UPDATE attempts SET summary = ? WHERE attempt_id = ? AND result = 'running'").run(reason, attemptId);
}

/**
 * Ends a running attempt whose agent never began a turn: it does not count, and its order waits for the owner. Returns
 * undefined if the attempt was not running, and names the repository whose order this newly blocked.
 */
export function settleNotStarted(
  db: Db,
  attemptId: string,
  reason: string,
  cause: BlockCause = "not_started",
): { newlyBlocked?: string } | undefined {
  return transaction(db, () => {
    const row = db
      .prepare("SELECT order_id, repo FROM attempts JOIN orders USING (order_id) WHERE attempt_id = ? AND result = 'running'")
      .get(attemptId);
    if (!row) return;
    const orderId = row.order_id as string;
    setNotStarted(db, attemptId, reason);
    const step = repairStep(orderId, "what stopped the worker, such as its program, sign-in or folder trust");
    return { newlyBlocked: block(db, orderId, reason, step, cause) ? (row.repo as string) : undefined };
  });
}

/** `settleNotStarted` for an attempt whose wrapper left word that no turn had begun. */
export function settleUnbegun(db: Db, attemptId: string): { newlyBlocked?: string } | undefined {
  return transaction(db, () => {
    const row = db
      .prepare("SELECT summary FROM attempts WHERE attempt_id = ? AND result = 'running' AND summary IS NOT NULL")
      .get(attemptId);
    return row && settleNotStarted(db, attemptId, row.summary as string);
  });
}

/** An attempt that was settled without its wrapper, or that the owner stopped, stays so. */
const isDropped = (db: Db, attemptId: string) =>
  Boolean(
    db.prepare("SELECT 1 FROM attempts WHERE attempt_id = ? AND result IN ('lost', 'not_started', 'stopped')").get(attemptId),
  );

/** Without a reading the columns stay NULL. Call inside the transaction that settles the attempt. */
function setUsage(db: Db, attemptId: string, usage?: Usage) {
  if (!usage) return;
  const { tokens, refusedCalls, model, modelCalls, cacheLifetimes, modelParts, lowerBound } = usage;
  db.prepare(
    `UPDATE attempts SET input_tokens = ?, cache_read_tokens = ?, cache_creation_tokens = ?, output_tokens = ?,
       refused_calls = ?, model = ?, model_calls = ?, cache_creation_5m_tokens = ?, cache_creation_1h_tokens = ?,
       tokens_lower_bound = ?, model_parts = ?
     WHERE attempt_id = ?`,
  ).run(tokens?.input ?? null, tokens?.cacheRead ?? null, tokens?.cacheCreation ?? null, tokens?.output ?? null,
    refusedCalls, model ?? null, modelCalls ?? null, cacheLifetimes?.fiveMinutes ?? null,
    cacheLifetimes?.oneHour ?? null, lowerBound === undefined ? null : Number(lowerBound),
    modelParts ? JSON.stringify(modelParts) : null, attemptId);
}

/** A curator run of a request, or a foreman run of a work order, that ended. */
export type PiRun = Omit<Usage, "refusedCalls" | "modelParts" | "lowerBound"> & {
  runId: string;
  startedAt: string;
  endedAt: string;
} & ({ kind: "curator"; requestId: string } | { kind: "foreman"; orderId: string });

export function addPiRun(db: Db, run: PiRun) {
  const { tokens, cacheLifetimes } = run;
  db.prepare(
    `INSERT INTO pi_runs (run_id, kind, order_id, request_id, started_at, ended_at, model, model_calls, input_tokens,
       cache_read_tokens, cache_creation_tokens, output_tokens, cache_creation_5m_tokens, cache_creation_1h_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(run.runId, run.kind, "orderId" in run ? run.orderId : null, "requestId" in run ? run.requestId : null,
    run.startedAt, run.endedAt, run.model ?? null, run.modelCalls ?? null, tokens?.input ?? null,
    tokens?.cacheRead ?? null, tokens?.cacheCreation ?? null, tokens?.output ?? null,
    cacheLifetimes?.fiveMinutes ?? null, cacheLifetimes?.oneHour ?? null);
}

/** Says whether it recorded the result. */
export function recordResult(
  db: Db,
  attemptId: string,
  result: {
    result: string;
    outcome?: string;
    summary?: string;
    findings?: Finding[];
    changedLines: number;
    endedAt: string;
    usage?: Usage;
    endReason?: "transcript_quiet";
  },
): boolean {
  return transaction(db, () => {
    if (isDropped(db, attemptId)) return false;
    db.prepare(
      `UPDATE attempts SET result = ?, outcome = ?, summary = ?, findings = ?, changed_lines = ?, ended_at = ?,
         end_reason = ?
       WHERE attempt_id = ?`,
    ).run(result.result, result.outcome ?? null, result.summary ?? null,
      result.findings ? JSON.stringify(result.findings) : null, result.changedLines, result.endedAt,
      result.endReason ?? null, attemptId);
    setUsage(db, attemptId, result.usage);
    return true;
  });
}

export function orderTitle(db: Db, attemptId: string): string {
  return db.prepare("SELECT title FROM orders JOIN attempts USING (order_id) WHERE attempt_id = ?").get(attemptId)!.title as string;
}

export interface Proof {
  name: string;
  commit: string;
  command: string;
  exitCode: number | null;
  passed: boolean;
  timedOut: boolean;
  logPath: string;
  outputSha256: string;
  /** When the check ran, if not now. */
  ranAt?: string;
}

/**
 * The name under which `check_passes` and `proofs` keep a pass of one file. It is never the name of the whole check, so
 * a run of named files is no proof of the check, and no merge run is taken for one of named files.
 */
export const fileProof = (check: string, file: string) => `${check} -- ${file}`;

/** `homeCommit` is that of the factory which declared the command; without one, the attempt's pin. */
export function recordProof(db: Db, attemptId: string, proof: Proof & { homeCommit?: string | null }) {
  db.prepare(
    `INSERT INTO proofs (order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed, timed_out, log_path,
       output_sha256, ran_at, home_commit)
     SELECT order_id, ?, ?, task_id, attempt_id, ?, ?, ?, ?, ?, ?, ?, iif(?, home_commit, ?) FROM attempts
     WHERE attempt_id = ? AND result != 'stopped'
     ON CONFLICT (order_id, name, commit_sha) DO UPDATE SET
       task_id = excluded.task_id, attempt_id = excluded.attempt_id, command = excluded.command,
       exit_code = excluded.exit_code, passed = excluded.passed, timed_out = excluded.timed_out,
       log_path = excluded.log_path, output_sha256 = excluded.output_sha256, ran_at = excluded.ran_at,
       home_commit = excluded.home_commit`,
  ).run(proof.name, proof.commit, proof.command, proof.exitCode, Number(proof.passed), Number(proof.timedOut),
    proof.logPath, proof.outputSha256, proof.ranAt ?? now(), Number(proof.homeCommit === undefined),
    proof.homeCommit ?? null, attemptId);
}

/** Keeps a pass for the files of `tree`. The first one of a command stays, and so does its log. */
export function recordPass(db: Db, attemptId: string, tree: string, pass: Omit<Proof, "commit"> & { ranAt: string }) {
  db.prepare(
    `INSERT INTO check_passes (order_id, name, tree_sha, command, exit_code, log_path, output_sha256, ran_at)
     SELECT order_id, ?, ?, ?, ?, ?, ?, ? FROM attempts WHERE attempt_id = ? AND result != 'stopped'
     ON CONFLICT DO NOTHING`,
  ).run(pass.name, tree, pass.command, pass.exitCode, pass.logPath, pass.outputSha256, pass.ranAt, attemptId);
}

/** The pass that the attempt's work order has for this command on the files of `tree`. */
export function findPass(db: Db, attemptId: string, name: string, tree: string, command: string) {
  const row = db
    .prepare(
      `SELECT exit_code, log_path, output_sha256, ran_at FROM check_passes JOIN attempts USING (order_id)
       WHERE attempt_id = ? AND name = ? AND tree_sha = ? AND command = ?`,
    )
    .get(attemptId, name, tree, command);
  return row && {
    command,
    exitCode: row.exit_code as number,
    passed: true,
    timedOut: false,
    logPath: row.log_path as string,
    outputSha256: row.output_sha256 as string,
    ranAt: row.ran_at as string,
  };
}

/** Inserts the `attempt_ended` event, once. Call inside a transaction. */
function addEndedEvent(db: Db, attemptId: string, { error, settledAt }: { error?: string; settledAt?: string }) {
  const attempt = db
    .prepare("SELECT order_id, result, outcome, head_commit FROM attempts WHERE attempt_id = ?")
    .get(attemptId)!;
  const proofs = db
    .prepare("SELECT name, passed FROM proofs WHERE attempt_id = ? ORDER BY rowid")
    .all(attemptId)
    .map((proof) => ({ name: proof.name, passed: Boolean(proof.passed) }));
  const payload = { result: attempt.result, outcome: attempt.outcome, headCommit: attempt.head_commit, proofs, error };
  db.prepare(
    `INSERT INTO events (event_id, order_id, kind, payload, created_at, settled_at) VALUES (?, ?, 'attempt_ended', ?, ?, ?)
     ON CONFLICT (event_id) DO NOTHING`,
  ).run(`ended:${attemptId}`, attempt.order_id!, JSON.stringify(payload), now(), settledAt ?? null);
}

/** Sets the task's state and inserts the `attempt_ended` event. Call inside a transaction. */
function end(db: Db, attemptId: string, passed: boolean, error?: string) {
  const attempt = db.prepare("SELECT order_id, task_id FROM attempts WHERE attempt_id = ?").get(attemptId)!;
  addAttemptOutbox(db, attemptId, "attempt.ended");
  setTaskState(db, attempt.task_id as string, passed ? "passed" : "failed");
  addEndedEvent(db, attemptId, { error });
  // Only one task of an order is queued at a time, so the end of one makes room for the next that a hold stopped.
  queueResume(db, attempt.order_id as string);
}

/** The confirmed ending of one task, counted since the owner's last input, that blocks its order (ADR 0060). */
const ALLOWANCE_ENDINGS = 3;

/**
 * Ends a running attempt that the allowance ended (ADR 0060): it is not charged and starts no foreman. An order that was
 * handed to the foreman gets its task queued again, or is blocked at the third such ending; neither happens for an
 * attempt that `churn start` launched. Returns undefined if the attempt was not running, and names the repository whose
 * order this newly blocked.
 */
export function settleRejected(
  db: Db,
  attemptId: string,
  ending: {
    result: "no_report" | "over_minutes" | "lost";
    summary?: string;
    changedLines?: number;
    endedAt: string;
    rejection: AllowanceRejection;
    usage?: Usage;
  },
): { newlyBlocked?: string } | undefined {
  return transaction(db, () => {
    const row = db
      .prepare(
        `SELECT attempts.order_id, task_id, note, direct, n, retired_at, repo, orders.state
         FROM attempts JOIN tasks USING (task_id) JOIN orders ON orders.order_id = attempts.order_id
         WHERE attempt_id = ? AND result = 'running'`,
      )
      .get(attemptId);
    if (!row) return;
    const orderId = row.order_id as string;
    const taskId = row.task_id as string;
    const { window, resetsAt } = ending.rejection;
    db.prepare(
      "UPDATE attempts SET result = ?, summary = ?, changed_lines = ?, ended_at = ?, allowance = ? WHERE attempt_id = ?",
    ).run(ending.result, ending.summary ?? null, ending.changedLines ?? null, ending.endedAt,
      JSON.stringify({ window, resetsAt }), attemptId);
    setUsage(db, attemptId, ending.usage);
    addAttemptOutbox(db, attemptId, "attempt.ended");
    const other = db
      .prepare(`SELECT 1 FROM attempts WHERE task_id = ? AND (result = 'running' OR ${isPendingStop})`)
      .get(taskId);
    if (!other) setTaskState(db, taskId, "waiting");
    addEndedEvent(db, attemptId, { settledAt: now() });

    let newlyBlocked: string | undefined;
    const handed = db.prepare("SELECT 1 FROM events WHERE order_id = ? AND kind = 'input'").get(orderId);
    if (handed && !row.direct && row.state === "open" && row.retired_at === null) {
      const { endings } = db
        .prepare(
          `SELECT COUNT(*) AS endings FROM attempts JOIN events ON events.event_id = 'ended:' || attempts.attempt_id
           WHERE task_id = ?1 AND allowance IS NOT NULL
           AND events.rowid > (SELECT MAX(rowid) FROM events WHERE order_id = ?2 AND ${isOwnerInput})`,
        )
        .get(taskId, orderId)!;
      if (Number(endings) >= ALLOWANCE_ENDINGS) {
        const reason = `the allowance ended task ${row.n} ${endings} times`;
        const step = repairStep(orderId, "what keeps ending its workers, such as the account's allowance or the role's model");
        if (block(db, orderId, reason, step)) newlyBlocked = row.repo as string;
      } else {
        db.prepare(
          `INSERT INTO queued_starts (order_id, n, note, event_id, queued_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (order_id) DO NOTHING`,
        ).run(orderId, row.n!, row.note!, `ended:${attemptId}`, now());
      }
    }
    queueResume(db, orderId);
    return { newlyBlocked };
  });
}

/**
 * The attempt whose unfinished work a new one finds in the worktree: the order's newest earlier one that ran, if the
 * allowance ended it (ADR 0060).
 */
export function allowanceEndedBefore(db: Db, attemptId: string): string | undefined {
  const row = db
    .prepare(
      `SELECT earlier.attempt_id, earlier.allowance FROM attempts earlier
       JOIN attempts this ON this.order_id = earlier.order_id AND earlier.rowid < this.rowid
       WHERE this.attempt_id = ? AND earlier.result NOT IN ('not_started', 'stopped')
       ORDER BY earlier.rowid DESC LIMIT 1`,
    )
    .get(attemptId);
  return row?.allowance ? (row.attempt_id as string) : undefined;
}

/**
 * The event that a retry goes back to: the ends of attempts that the allowance ended are followed to the event that
 * started them, which says what the worker is to do.
 */
export function originEvent(db: Db, event: Event): Event {
  const earlier = db.prepare(
    `SELECT events.event_id, kind, payload FROM attempts JOIN events ON events.event_id = attempts.event_id
     WHERE 'ended:' || attempt_id = ? AND allowance IS NOT NULL`,
  );
  let found = event;
  for (let row; (row = earlier.get(found.eventId)); ) {
    found = { eventId: row.event_id as string, kind: row.kind as Event["kind"], payload: JSON.parse(row.payload as string) };
  }
  return found;
}

/** `reviewedChange` is given for a completed review, and is stored with its end. */
export function finishAttempt(db: Db, attemptId: string, passed: boolean, error?: string, reviewedChange?: string) {
  transaction(db, () => {
    if (isDropped(db, attemptId)) return;
    if (reviewedChange !== undefined) {
      db.prepare("UPDATE attempts SET reviewed_change = ? WHERE attempt_id = ?").run(reviewedChange, attemptId);
    }
    end(db, attemptId, passed, error);
  });
}

const findingsOf = (stored: unknown): Finding[] | null => (stored === null ? null : JSON.parse(stored as string));

/** A stored summary as it is shown: with the lines of its finding records, if it has any (ADR 0114). */
function shownSummary({ summary, findings }: Record<string, unknown>): string | null {
  const found = findingsOf(findings);
  return found ? reviewText((summary ?? "") as string, found) : (summary as string | null);
}

/** The newest completed review of the order. */
export function latestReview(db: Db, orderId: string): { attemptId: string; outcome: string; change: string } | undefined {
  const row = db
    .prepare(
      `SELECT attempt_id AS attemptId, outcome, reviewed_change AS change FROM attempts
       WHERE order_id = ? AND reviewed_change IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
    )
    .get(orderId);
  return row && { attemptId: row.attemptId as string, outcome: row.outcome as string, change: row.change as string };
}

/** The report of the order's newest passed attempt by one of these roles. */
export function newestPassedReport(db: Db, orderId: string, roles: string[]): string | undefined {
  return newestPassedRun(db, orderId, roles)?.summary;
}

/** The newest run of a passed task of one of these roles, with what it reported. */
export function newestPassedRun(db: Db, orderId: string, roles: string[]) {
  const row = db
    .prepare(
      `SELECT summary, run_dir FROM attempts JOIN tasks USING (task_id, order_id)
       WHERE order_id = ? AND role IN (SELECT value FROM json_each(?)) AND tasks.state = 'passed'
       AND result = 'reported' AND outcome = 'done' ORDER BY attempts.rowid DESC LIMIT 1`,
    )
    .get(orderId, JSON.stringify(roles));
  return row && { summary: (row.summary as string | null) ?? undefined, runDir: row.run_dir as string };
}

/** By stage, the newest report of a passed task, and the run that wrote it. */
export function stageReports(db: Db, orderId: string): Map<string, { summary: string; runDir: string }> {
  const rows = db
    .prepare(
      `SELECT stage, summary, findings, run_dir FROM attempts JOIN tasks USING (task_id, order_id)
       WHERE order_id = ? AND stage IS NOT NULL AND tasks.state = 'passed' AND result = 'reported'
       ORDER BY attempts.rowid`,
    )
    .all(orderId);
  return new Map(rows.map((row) => [
    row.stage as string,
    { summary: shownSummary(row) ?? "", runDir: row.run_dir as string },
  ]));
}

export function orderOfAttempt(db: Db, attemptId: string): Order {
  const row = db.prepare("SELECT order_id FROM attempts WHERE attempt_id = ?").get(attemptId)!;
  return orderById(db, row.order_id as string);
}

const unfinished = `result NOT IN ('not_started', 'stopped')
  AND NOT EXISTS (SELECT 1 FROM events WHERE event_id = 'ended:' || attempts.attempt_id)`;

/**
 * Attempts whose wrapper has not written their end. One that an unsettled event claimed, and that has no terminal,
 * is left out: the next wake of its order starts it.
 */
export function unfinishedAttempts(
  db: Db,
): ({ attemptId: string; terminal: string | null; starterPid: number; runDir: string } &
  Pick<Ticket, "group" | "groupStarted">)[] {
  return db
    .prepare(
      `SELECT attempt_id AS attemptId, terminal, starter_pid AS starterPid, run_dir AS runDir, group_pid AS "group",
         group_started AS groupStarted
       FROM attempts WHERE ${unfinished}
       AND NOT (terminal IS NULL AND EXISTS
         (SELECT 1 FROM events WHERE events.event_id = attempts.event_id AND settled_at IS NULL))`,
    )
    .all()
    .map((row) => ({ ...row }) as unknown as ReturnType<typeof unfinishedAttempts>[number]);
}

/** Ends an attempt whose wrapper is gone, unless it wrote the end first. A result it already wrote stays. Says whether it ended it. */
export function settleLost(db: Db, attemptId: string, usage?: Usage): boolean {
  return transaction(db, () => {
    if (!db.prepare(`SELECT 1 FROM attempts WHERE attempt_id = ? AND ${unfinished}`).get(attemptId)) return false;
    const { changes } = db
      .prepare("UPDATE attempts SET result = 'lost', ended_at = ? WHERE attempt_id = ? AND result = 'running'")
      .run(now(), attemptId);
    // A result that the wrapper wrote keeps its own numbers.
    if (changes) setUsage(db, attemptId, usage);
    end(db, attemptId, false);
    return true;
  });
}

/**
 * An ended attempt with tokens of which nothing about the model was read (ADR 0104). One with calls but no model used
 * several models, so it is not one.
 */
const isLegacy = `ended_at IS NOT NULL AND input_tokens IS NOT NULL AND model IS NULL AND model_source IS NULL
  AND model_calls IS NULL AND model_parts IS NULL AND tokens_lower_bound IS NULL
  AND cache_creation_5m_tokens IS NULL AND cache_creation_1h_tokens IS NULL`;

/**
 * The repository's ended attempts with tokens that lack a model or a harness. `laterRunDirs` are those of the later
 * attempts of the order in the same session, whose launches wrote on in the same transcript.
 */
export function usageToRestore(db: Db, repo: string) {
  const later = db.prepare(
    `SELECT later.run_dir AS runDir FROM attempts this JOIN attempts later ON later.order_id = this.order_id
       AND later.session_id = this.session_id AND later.rowid > this.rowid
     WHERE this.attempt_id = ? ORDER BY later.rowid`,
  );
  return transaction(db, () =>
    db
      .prepare(
        `SELECT attempt_id AS attemptId, run_dir AS runDir, harness, attempts.home_commit AS homeCommit,
           input_tokens AS inputTokens, cache_read_tokens AS cacheReadTokens,
           cache_creation_tokens AS cacheCreationTokens, output_tokens AS outputTokens, (${isLegacy}) AS legacy
         FROM attempts JOIN orders USING (order_id)
         WHERE repo = ? AND ended_at IS NOT NULL AND input_tokens IS NOT NULL AND (harness IS NULL OR (${isLegacy}))
         ORDER BY attempts.rowid`,
      )
      .all(repo)
      .map((row) => ({
        ...(row as unknown as {
          attemptId: string; runDir: string; harness: string | null; homeCommit: string | null; inputTokens: number;
          cacheReadTokens: number; cacheCreationTokens: number; outputTokens: number;
        }),
        legacy: Boolean(row.legacy),
        laterRunDirs: later.all(row.attemptId!).map((next) => next.runDir as string),
      })),
  );
}

/**
 * Fills what an earlier attempt lacks, and never a token total. The harness is written only where there is none, and the
 * model only while the attempt is still legacy. Says which of the two it wrote.
 */
export function setRestoredUsage(
  db: Db,
  attemptId: string,
  { harness, model }: {
    harness?: string;
    model?: {
      id: string;
      source: "restored" | "inferred";
      calls?: number;
      cacheLifetimes?: { fiveMinutes: number; oneHour: number };
    };
  },
) {
  return transaction(db, () => ({
    harness: harness !== undefined &&
      db.prepare("UPDATE attempts SET harness = ? WHERE attempt_id = ? AND harness IS NULL").run(harness, attemptId)
        .changes > 0,
    model: model !== undefined &&
      db
        .prepare(
          `UPDATE attempts SET model = ?, model_source = ?, model_calls = ?, cache_creation_5m_tokens = ?,
             cache_creation_1h_tokens = ? WHERE attempt_id = ? AND ${isLegacy}`,
        )
        .run(model.id, model.source, model.calls ?? null, model.cacheLifetimes?.fiveMinutes ?? null,
          model.cacheLifetimes?.oneHour ?? null, attemptId).changes > 0,
  }));
}

/**
 * Records when the merged commit of an order was committed, if the order is merged at it, has no observed merge and is
 * no home patch. A time already restored stays. Says whether it wrote.
 */
export function setRestoredLanding(
  db: Db,
  orderId: string,
  { commit, target, committedAt }: { commit: string; target: string; committedAt: string },
): boolean {
  return db.prepare(
    `INSERT INTO restored_landings (order_id, commit_sha, target, committed_at, restored_at)
     SELECT order_id, merged_commit, ?, ?, ? FROM orders
     WHERE order_id = ? AND state = 'merged' AND merged_commit = ?
       AND NOT EXISTS (SELECT 1 FROM outbox WHERE name = 'order.merged' AND json_extract(data, '$.id') = orders.order_id)
       AND NOT EXISTS (SELECT 1 FROM home_patches WHERE home_patches.order_id = orders.order_id)
     ON CONFLICT DO NOTHING`,
  ).run(target, committedAt, now(), orderId, commit).changes > 0;
}

/** A metric of a landing as `churn restore-landings` found it. `base` and `target` are what Git was asked about. */
export type RestoredMetric = {
  commit: string;
  metric: "changed_lines" | "first_pass";
  value: number;
  source: "attempt_ranges" | "trailers" | "group_records";
  base: string | null;
  target: string | null;
};

/** Writes nothing over an observed or an earlier restored value; says whether it wrote. */
export function setRestoredMetric(db: Db, orderId: string, restored: RestoredMetric): boolean {
  const { commit, metric, value, source, base, target } = restored;
  return db.prepare(
    `INSERT INTO restored_landing_metrics
       (order_id, commit_sha, metric, value, source, base_commit, target, restored_at)
     SELECT order_id, merged_commit, ?, ?, ?, ?, ?, ? FROM orders
     WHERE order_id = ? AND state = 'merged' AND merged_commit = ?
       AND NOT EXISTS (SELECT 1 FROM home_patches WHERE home_patches.order_id = orders.order_id)
       AND NOT EXISTS (SELECT 1 FROM default_landings observed WHERE observed.order_id = orders.order_id
         AND observed.commit_sha = orders.merged_commit
         AND CASE ? WHEN 'changed_lines' THEN observed.changed_lines ELSE observed.first_pass END IS NOT NULL)
     ON CONFLICT DO NOTHING`,
  ).run(metric, value, source, base, target, now(), orderId, commit, metric).changes > 0;
}

/** Everything the roster shows, newest work order first. */
export function rosterRows(db: Db) {
  const orders = db.prepare(
    `SELECT order_id, repo, slug, title, state, reason, owner_action, branch, merged_commit, created_at, updated_at,
       home_commit, lane
     FROM orders
     ORDER BY created_at DESC, rowid DESC`,
  );
  const tasks = db.prepare("SELECT task_id, n, role, brief, state, checks FROM tasks WHERE order_id = ? ORDER BY n");
  const attempts = db.prepare(
    `SELECT attempt_id, terminal, result, stopped_by, outcome, summary, findings, changed_lines, minutes, started_at,
       ended_at, head_commit
     FROM attempts WHERE task_id = ? ORDER BY rowid`,
  );
  const proofs = db.prepare(
    "SELECT name, passed, timed_out, commit_sha, ran_at, log_path FROM proofs WHERE order_id = ? AND commit_sha = ?",
  );
  const queued = db.prepare("SELECT 1 FROM queued_starts WHERE order_id = ?");
  const startableRole = db.prepare(`SELECT role FROM ${queuedTasks} WHERE order_id = ? AND ${startable}`);
  const failed = db.prepare(
    `SELECT json_extract(payload, '$.cause') AS cause, created_at AS at FROM events
     WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid DESC LIMIT 1`,
  );
  // A merge holds wake.lock until it ends, so a reply settled after it landed was never put to the model.
  const lateReplies = db.prepare(
    `SELECT event_id FROM events WHERE order_id = ? AND ${isOwnerInput} AND (settled_at IS NULL OR settled_at > ?)`,
  );
  const lines = new Map<string, Ticket[]>();
  /** The order's lowest place in its repository's line, from 1. A ticket that a sweep would remove holds none. */
  const linePlace = (repo: string, orderId: string) => {
    let line = lines.get(repo);
    if (!line) lines.set(repo, (line = projectedLine(db, repo)));
    const at = line.findIndex((ticket) => ticket.orderId === orderId);
    return at < 0 ? null : at + 1;
  };
  // One transaction, so that the parts agree with each other.
  return transaction(db, () =>
    orders.all().map((order) => {
      const hold = ownerHold(db, order.order_id as string) ?? null;
      // Only here: what the stored step says still decides what a reply may do.
      const step: OwnerStep | undefined = hold
        ? { action: { kind: "release" }, next: order.reason === null ? undefined : `\`churn release ${order.order_id}\`` }
        : ownerStep(order);
      return {
        ...order,
        home_patch: homePatchOf(db, order.order_id as string) ?? null,
        hold,
        reason: step?.next ? withStep(order.reason as string, step.next) : order.reason,
        // The two parts of `reason`, apart, for `driver-floor --details`.
        recordedReason: order.reason,
        next: step?.next ?? null,
        ownerAction: step?.action ?? null,
        linePlace: linePlace(order.repo as string, order.order_id as string),
        mergeable: !mergeRefusal(db, order.order_id as string, "owner"),
        queued: Boolean(queued.get(order.order_id!)),
        queuedRole: (startableRole.get(order.order_id!)?.role as string | undefined) ?? null,
        waitsFor: waitsFor(db, order.order_id as string),
        merge: mergeUnderWay(db, order.order_id as string) ?? null,
        mergeFailure: (order.state === "open" && failed.get(order.order_id!)) || null,
        unreadReply:
          order.state === "merged" &&
          lateReplies.all(order.order_id!, order.updated_at!).some((reply) => !wasDecided(db, reply.event_id as string)),
        foreman: foremanRun(db, order.order_id as string) ?? null,
        feature: landingOf(db, order.order_id as string) ?? null,
        tasks: tasks.all(order.order_id!).map((task) => {
          const own: Record<string, SQLOutputValue>[] = attempts.all(task.task_id!).map(({ findings, ...attempt }) => (
            { ...attempt, summary: shownSummary({ summary: attempt.summary, findings }) }
          ));
          const head = own.findLast((attempt) => attempt.head_commit)?.head_commit;
          const names: string[] = JSON.parse(task.checks as string);
          const current = head ? proofs.all(order.order_id!, head) : [];
          return {
            ...task,
            attempts: own,
            proofs: names.flatMap((name) =>
              current.filter((proof) =>
                proof.name === name || (String(proof.name).startsWith(fileProof(name, "")) && !names.includes(String(proof.name))),
              ),
            ),
          };
        }),
      };
    }),
  );
}

/** What the owner can do about a blocked or held order. No block gives `release`: the roster does, for a hold. */
export type OwnerAction = { kind: "merge"; protectedPaths: string[] } | { kind: "reply" | "release" | "fix" };

/** `next` is the instruction that the roster shows after the reason. */
export interface OwnerStep {
  action: OwnerAction;
  next?: string;
}

/** Why the factory blocked an order, where it is one of these. No text decides it. */
export type BlockCause = "foreman_run" | "not_started" | "grant";

/** An input event that the owner wrote. One that the factory added under a grant is not their word (ADR 0079). */
const isOwnerInput = "kind = 'input' AND json_extract(payload, '$.delegated') IS NULL";

/** The step of a merge that stopped for a reason to be fixed, for whoever asked for it. */
export function fixStep(orderId: string, by: Merger): OwnerStep {
  const next =
    by === "owner"
      ? `Fix what stopped the merge, then run \`churn merge ${orderId}\``
      : `Fix what stopped the merge, or describe how in a file, then run \`churn say ${orderId} --text-file <file>\``;
  return { action: { kind: "fix" }, next };
}

/** The step of a block that waits for the owner's answer or direction. */
export function replyStep(orderId: string): OwnerStep {
  return {
    action: { kind: "reply" },
    next: `Put your answer or direction in a file, then run \`churn say ${orderId} --text-file <file>\``,
  };
}

/** The step of a block for a fault that the owner must repair. `what` names what to repair. */
export function repairStep(orderId: string, what: string): OwnerStep {
  return {
    action: { kind: "fix" },
    next: `Repair ${what}. To resume, say what you did in a file, then run \`churn say ${orderId} --text-file <file>\``,
  };
}

/** A diagnostic may end its own sentence, and a multiline one keeps the step apart. */
function withStep(reason: string, next: string): string {
  const text = reason.trimEnd();
  if (text.includes("\n")) return `${text}\n\n${next}`;
  return `${text}${/[.!?]$/.test(text) ? "" : "."} ${next}`;
}

/** The reasons that the earlier code, which stored no step, gave when only the owner could merge. */
const OWNER_ONLY =
  /^merge: (?:changes protected paths (.+)|no check proved it: its tasks name none and the factory declares none); only the owner merges it$/;

/** The step of a row of `orders`: none unless it is blocked, and the reason is read only when no step is stored. */
function ownerStep(row: Record<string, SQLOutputValue>): OwnerStep | undefined {
  if (row.state !== "blocked") return undefined;
  if (row.owner_action) return JSON.parse(row.owner_action as string);
  const legacy = OWNER_ONLY.exec((row.reason as string | null) ?? "");
  if (!legacy) return { action: { kind: "reply" } };
  return {
    action: { kind: "merge", protectedPaths: legacy[1]?.split(", ") ?? [] },
    next: `\`churn merge ${row.order_id}\``,
  };
}

export interface Order {
  orderId: string;
  repo: string;
  slug: string;
  title: string;
  goal: string;
  branch: string;
  state: "open" | "blocked" | "merged" | "cancelled";
  reason: string | null;
  /** The commit of the project home that its work reads the factory at; null without a home. */
  homeCommit: string | null;
  /** Null for the implicit route. */
  lane: string | null;
}

export function orderById(db: Db, orderId: string): Order {
  const row = db
    .prepare(
      `SELECT order_id AS orderId, repo, slug, title, goal, branch, state, reason, home_commit AS homeCommit, lane
       FROM orders WHERE order_id = ?`,
    )
    .get(orderId);
  if (!row) throw new Error(`no work order ${orderId}`);
  return { ...row } as unknown as Order;
}

/** The pin and lane of the repository's work order of this slug; undefined if there is none. */
export function orderPin(db: Db, repo: string, slug: string): { homeCommit: string | null; lane: string | null } | undefined {
  // `*`, because a database that is read as it is may not have the columns yet, and then holds no pin and no lane.
  const row = db.prepare("SELECT * FROM orders WHERE repo = ? AND slug = ?").get(repo, slug);
  return row && { homeCommit: (row.home_commit ?? null) as string | null, lane: (row.lane ?? null) as string | null };
}

export function hasOrder(db: Db, orderId: string): boolean {
  return db.prepare("SELECT 1 FROM orders WHERE order_id = ?").get(orderId) !== undefined;
}

/** Whether any work order or request is of this repository. */
export function hasRecords(db: Db, repo: string): boolean {
  const sql = "SELECT 1 FROM orders WHERE repo = ? UNION ALL SELECT 1 FROM requests WHERE repo = ?";
  return db.prepare(sql).get(repo, repo) !== undefined;
}

/** How an order came to be, kept in its first input. A missing value means unknown, and is never inferred. */
export type Provenance = "owner_hand_in" | "automatic_hand_in" | "grant_hand_in" | "owner_order";

function insertInput(
  db: Db,
  orderId: string,
  payload: { text: string; direct?: boolean; provenance?: Provenance; delegated?: string; revisesAfter?: number } &
    Partial<GateInput>,
): string {
  const eventId = `input:${randomUUID()}`;
  db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, 'input', ?, ?)").run(
    eventId, orderId, JSON.stringify(payload), now());
  return eventId;
}

interface NewOrder {
  factory: string;
  repo: string;
  slug: string;
  title: string;
  goal: string;
  direct: boolean;
  definitionHash: string;
  homeCommit?: string | null;
  lane?: string | null;
  /** The order's result is a patch of its project home, pinned at `homeCommit`. Nothing of it lands. */
  homePatch?: boolean;
  /** A review reads that patch before it is offered. Only with `homePatch`. */
  reviewedPatch?: boolean;
  /** Ids of the work orders that must merge before this one starts. */
  dependsOn?: string[];
  kind?: string;
  need?: string;
  /** The paths the order is expected to change or add. */
  files?: string[];
  /** The process that is to run the lead before the order starts. */
  leadPid?: number;
  provenance?: Provenance;
}

/**
 * Inserts an open work order and its first event. A taken slug gets a number. It is unique across repositories,
 * because an order's state directory is named by the slug alone. Call inside a transaction.
 */
function insertOrder(db: Db, order: NewOrder) {
  const taken = db.prepare("SELECT 1 FROM orders WHERE slug = ?");
  let slug = order.slug;
  for (let n = 2; taken.get(slug); n++) slug = `${order.slug}-${n}`;
  const orderId = `${order.factory}/${slug}`;
  const at = now();
  db.prepare(
    `INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at,
       kind, need, files, lead_pid, home_commit, lane)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(orderId, order.factory, order.repo, slug, order.title, order.goal, `churn/${slug}`, order.definitionHash, at, at,
    order.kind ?? null, order.need ?? null, order.files ? JSON.stringify(order.files) : null, order.leadPid ?? null,
    order.homeCommit ?? null, order.lane ?? null);
  if (order.reviewedPatch && !order.homePatch) throw new Error("only a patch of a project home is reviewed as one");
  if (order.homePatch) {
    db.prepare("INSERT INTO home_patches (order_id, base_commit, reviewed) VALUES (?, ?, ?)")
      .run(orderId, order.homeCommit!, order.reviewedPatch ? 1 : 0);
  }
  const depend = db.prepare("INSERT INTO order_dependencies (order_id, depends_on) VALUES (?, ?)");
  for (const dependency of order.dependsOn ?? []) depend.run(orderId, dependency);
  const input = { text: order.goal, direct: order.direct, provenance: order.provenance };
  return { orderId, slug, eventId: insertInput(db, orderId, input) };
}

export function createOrder(db: Db, order: NewOrder) {
  return transaction(db, () => insertOrder(db, { ...order, provenance: "owner_order" }));
}

/** The files that a work order's draft named. */
export function orderFiles(db: Db, orderId: string): string[] {
  const row = db.prepare("SELECT files FROM orders WHERE order_id = ?").get(orderId);
  return JSON.parse((row?.files as string | null) ?? "[]");
}

/** A work order to make from a draft. `after` holds the ids, within the draft, of those it waits for. */
export interface DraftOrder {
  id: string;
  title: string;
  slug: string;
  goal: string;
  after: string[];
  kind: string;
  need: string;
  files: string[];
  /** A description of each ADR that the order is to write. */
  adrs?: string[];
}

/** An ADR number that Hand in gave a work order, and where the project wanted its file then. */
export type ReservedAdr = { number: number; decision: string } & AdrNumbering;

export function adrNumbersOf(db: Db, orderId: string): ReservedAdr[] {
  return db
    .prepare(
      `SELECT number, decision, directory, filename_pattern AS filenamePattern FROM adr_numbers
       WHERE order_id = ? ORDER BY number`,
    )
    .all(orderId)
    .map((row) => ({ ...row }) as unknown as ReservedAdr);
}

/** What the completion of a feature needs from its draft. */
export type FeatureBrief = Pick<FeatureDraft, "need" | "decisions" | "assumptions"> & {
  slices: Pick<FeatureDraft["slices"][number], "id" | "title" | "change" | "outcome" | "proof" | "after">[];
  /** The owner's decisions, as the slices' goals give them. */
  settled: string[];
};

/** A feature to make from a draft, whose work orders are its slices. */
export interface DraftFeature {
  title: string;
  target: string;
  brief: FeatureBrief;
  /** The work order that lands the feature, and the role, brief and checks of its first task. */
  landing: { title: string; slug: string; goal: string; brief: string; role: string; checks: string[]; files: string[] };
}

/** The feature that the order lands, if any. */
export function landingOf(db: Db, orderId: string) {
  return transaction(db, () => {
    const row = db
      .prepare("SELECT request_id, title, target, base_commit, brief FROM features WHERE landing_order_id = ?")
      .get(orderId);
    return row && {
      featureId: row.request_id as string,
      title: row.title as string,
      target: row.target as string,
      base: row.base_commit as string | null,
      brief: JSON.parse(row.brief as string) as FeatureBrief,
      slices: db
        .prepare(
          `SELECT order_id, slice_id, state, landing_commit FROM feature_slices JOIN orders USING (order_id)
           WHERE feature_id = ? ORDER BY feature_slices.rowid`,
        )
        .all(row.request_id!)
        .map((slice) => ({
          orderId: slice.order_id as string,
          sliceId: slice.slice_id as string,
          state: slice.state as Order["state"],
          landingCommit: slice.landing_commit as string | null,
        })),
    };
  });
}

/** Whether the order lands a feature. Its slices were reviewed, so it needs no review of its own. */
export function isLanding(db: Db, orderId: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM features WHERE landing_order_id = ?").get(orderId));
}

/** The feature that the order is a slice of, if any. */
export function featureOf(db: Db, orderId: string) {
  const row = db
    .prepare(
      `SELECT feature_id, target, base_commit, landing_commit,
         EXISTS (SELECT 1 FROM feature_slices other JOIN orders USING (order_id)
           WHERE other.feature_id = feature_slices.feature_id AND orders.state = 'merged') AS merged
       FROM feature_slices JOIN features ON features.request_id = feature_id WHERE order_id = ?`,
    )
    .get(orderId);
  return row && {
    featureId: row.feature_id as string,
    target: row.target as string,
    base: row.base_commit as string | null,
    landingCommit: row.landing_commit as string | null,
    merged: Boolean(row.merged),
  };
}

/** Sets the base commit of a feature that has none, and returns the one it then has. */
export function setFeatureBase(db: Db, featureId: string, commit: string): string {
  return transaction(db, () => {
    db.prepare("UPDATE features SET base_commit = ? WHERE request_id = ? AND base_commit IS NULL").run(commit, featureId);
    const row = db.prepare("SELECT base_commit FROM features WHERE request_id = ?").get(featureId);
    if (!row) throw new Error(`no feature ${featureId}`);
    return row.base_commit as string;
  });
}

export function setLanding(db: Db, orderId: string, commit: string) {
  const { changes } = db.prepare("UPDATE feature_slices SET landing_commit = ? WHERE order_id = ?").run(commit, orderId);
  if (!changes) throw new Error(`work order ${orderId} is not a slice of a feature`);
}

/** A proved and authorized commit that a merge is about to put on the default branch. */
export type DefaultLanding = {
  attemptId: string;
  target: string;
  commit: string;
  homeCommit: string | null;
  changedLines: number | null;
  firstPass: boolean | null;
};

export function setDefaultLanding(db: Db, orderId: string, landing: DefaultLanding) {
  const { attemptId, target, commit, homeCommit, changedLines, firstPass } = landing;
  db.prepare(
    `INSERT OR REPLACE INTO default_landings
       (order_id, attempt_id, target, commit_sha, home_commit, changed_lines, first_pass)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(orderId, attemptId, target, commit, homeCommit, changedLines, firstPass === null ? null : Number(firstPass));
}

/** What `firstPassOf` reads of the order and, if it lands a feature, of that feature's slices. */
export function firstPassEvidence(db: Db, orderId: string): FirstPassEvidence {
  const slices = db.prepare(
    `SELECT order_id FROM feature_slices
     WHERE feature_id = (SELECT request_id FROM features WHERE landing_order_id = ?)`,
  ).all(orderId);
  const ids = JSON.stringify([orderId, ...slices.map((row) => row.order_id as string)]);
  const all = <T>(sql: string) => db.prepare(sql).all(ids).map((row) => ({ ...row }) as unknown as T);
  const ofGroup = "(SELECT value FROM json_each(?))";
  return {
    attempts: all<FirstPassEvidence["attempts"][number]>(
      `SELECT attempt_id AS attemptId, task_id AS taskId, result, outcome, started_at AS startedAt,
         ended_at AS endedAt
       FROM attempts WHERE order_id IN ${ofGroup} ORDER BY rowid`,
    ),
    started: new Set(all<{ id: string }>(
      `SELECT json_extract(data, '$.id') AS id FROM outbox
       WHERE name = 'attempt.started' AND json_extract(data, '$.orderId') IN ${ofGroup}`,
    ).map(({ id }) => id)),
    changes: all<FirstPassEvidence["changes"][number]>(
      `SELECT name, json_extract(data, '$.id') AS orderId, at FROM outbox
       WHERE name = 'order.blocked' AND json_extract(data, '$.id') IN ${ofGroup}`,
    ),
    events: all<FirstPassEvidence["events"][number]>(
      `SELECT kind FROM events WHERE kind = 'merge_failed' AND order_id IN ${ofGroup}`,
    ),
    ownerGates: all<FirstPassEvidence["ownerGates"][number]>(
      `SELECT order_id AS orderId, opened_at AS openedAt FROM owner_gates WHERE order_id IN ${ofGroup}`,
    ),
  };
}

export function defaultLanding(db: Db, orderId: string): DefaultLanding | undefined {
  const row = db.prepare("SELECT * FROM default_landings WHERE order_id = ?").get(orderId);
  return row && {
    attemptId: row.attempt_id as string,
    target: row.target as string,
    commit: row.commit_sha as string,
    homeCommit: row.home_commit as string | null,
    changedLines: row.changed_lines as number | null,
    firstPass: row.first_pass === null ? null : Boolean(row.first_pass),
  };
}

/**
 * Creates the work orders of a waiting draft, and marks the request handed in. One that already is gives none.
 * `ordersOf` must list an order after those it waits for. With `featureOfDraft`, the orders are slices of the feature
 * that it gives, and the last order returned lands the feature once every slice has merged.
 */
export function handIn(
  db: Db,
  requestId: string,
  factory: {
    id: string;
    hash: string;
    leadPid?: number;
    homeCommit?: string | null;
    lane?: string | null;
    homePatch?: boolean;
    reviewedPatch?: boolean;
    provenance?: Provenance;
    /** `highest` is the highest ADR number on the default branch. It is read only for an order that writes an ADR. */
    adrNumbering?: AdrNumbering & { highest: () => number };
  },
  ordersOf: (entries: RequestRow["entries"]) => DraftOrder[],
  featureOfDraft?: (entries: RequestRow["entries"]) => DraftFeature | undefined,
): { orderId: string; slug: string; waits: boolean }[] {
  return transaction(db, () => {
    const { repo, state } = requestById(db, requestId);
    if (state === "handed_in") return [];
    if (state !== "drafted") throw new Error(`request ${requestId} is ${state}`);
    const made = new Map<string, string>();
    const entries = requestEntries(db, requestId);
    const feature = featureOfDraft?.(entries);
    if (feature) {
      db.prepare("INSERT INTO features (request_id, repo, title, target, brief, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
        requestId, repo, feature.title, feature.target, JSON.stringify(feature.brief), now());
    }
    let highest: number | undefined;
    const reserveAdrs = (orderId: string, adrs: string[]) => {
      // A draft that was stored before blank descriptions were refused takes no number for one.
      const decisions = adrs.filter((decision) => decision.trim());
      if (!factory.adrNumbering || !decisions.length) return;
      const { directory, filenamePattern } = factory.adrNumbering;
      highest ??= factory.adrNumbering.highest();
      // By the factory and not the repository's path, which a moved checkout changes.
      const { reserved } = db
        .prepare("SELECT MAX(number) AS reserved FROM adr_numbers JOIN orders USING (order_id) WHERE factory = ?")
        .get(factory.id)!;
      const first = Math.max(highest, Number(reserved ?? 0)) + 1;
      const insert = db.prepare(
        `INSERT INTO adr_numbers (order_id, number, decision, directory, filename_pattern, reserved_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      decisions.forEach((decision, index) => {
        insert.run(orderId, first + index, decision, directory, filenamePattern, now());
      });
    };
    const orders = ordersOf(entries).map(({ id, after, adrs = [], ...order }) => {
      const dependsOn = [...new Set(after)].map((other) => made.get(other)!);
      const { orderId, slug } = insertOrder(db, {
        ...order, factory: factory.id, repo, direct: false, definitionHash: factory.hash, dependsOn, leadPid: factory.leadPid,
        homeCommit: factory.homeCommit, lane: factory.lane, homePatch: factory.homePatch, reviewedPatch: factory.reviewedPatch,
        provenance: factory.provenance,
      });
      made.set(id, orderId);
      reserveAdrs(orderId, adrs);
      if (feature) {
        db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, ?)").run(orderId, requestId, id);
      }
      return { orderId, slug, waits: dependsOn.length > 0 };
    });
    if (feature) {
      const { role, brief, checks, ...order } = feature.landing;
      const { orderId, slug, eventId } = insertOrder(db, {
        ...order, factory: factory.id, repo, direct: false, definitionHash: factory.hash, dependsOn: [...made.values()],
        kind: "feat", need: feature.brief.need, leadPid: factory.leadPid, homeCommit: factory.homeCommit, lane: factory.lane,
        provenance: factory.provenance,
      });
      const n = addTask(db, orderId, { role, brief, checks });
      // Its first task starts once the slices have merged, without asking the foreman.
      db.prepare("INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES (?, ?, ?, ?)").run(
        orderId, n, eventId, now());
      db.prepare("UPDATE features SET landing_order_id = ? WHERE request_id = ?").run(orderId, requestId);
      orders.push({ orderId, slug, waits: true });
    }
    const link = db.prepare("INSERT INTO request_orders (order_id, request_id) VALUES (?, ?)");
    for (const { orderId } of orders) link.run(orderId, requestId);
    db.prepare("UPDATE requests SET state = 'handed_in', lane = ?, updated_at = ? WHERE request_id = ?")
      .run(factory.lane ?? null, now(), requestId);
    return orders;
  });
}

/** The open and blocked orders of a repository's lane. */
export function ordersInLane(db: Db, repo: string, lane: string): { order: string; title: string; state: string }[] {
  return db
    .prepare(
      `SELECT order_id AS "order", title, state FROM orders
       WHERE repo = ? AND lane = ? AND state IN ('open', 'blocked') ORDER BY rowid`,
    )
    .all(repo, lane)
    .map((row) => ({ ...row }) as { order: string; title: string; state: string });
}

/** Stores a newer draft of a request that still waits, which changes its revision. */
export function refreshDraft(db: Db, requestId: string, order: OrderDraft) {
  transaction(db, () => {
    const at = now();
    const { changes } = db
      .prepare("UPDATE requests SET updated_at = ? WHERE request_id = ? AND state = 'drafted'")
      .run(at, requestId);
    if (!changes) return;
    db.prepare("INSERT INTO request_entries (request_id, kind, body, at) VALUES (?, 'order', ?, ?)").run(
      requestId, JSON.stringify({ order }), at);
  });
}

/** The work orders that this one still waits for: those it depends on that have not merged. */
export function waitsFor(
  db: Db,
  orderId: string,
): { order: string; slug: string; title: string; state: Order["state"]; reason: string | null }[] {
  return db
    .prepare(
      `SELECT orders.order_id AS "order", slug, title, state, order_dependencies.reason FROM order_dependencies
       JOIN orders ON orders.order_id = order_dependencies.depends_on
       WHERE order_dependencies.order_id = ? AND state != 'merged' ORDER BY order_dependencies.rowid`,
    )
    .all(orderId)
    .map((row) => ({ ...row }) as { order: string; slug: string; title: string; state: Order["state"]; reason: string | null });
}

/** Whether the order in the row of `orders` has a dependency that has not merged. */
const isWaiting = `EXISTS (SELECT 1 FROM order_dependencies JOIN orders dependency ON dependency.order_id = depends_on
  WHERE order_dependencies.order_id = orders.order_id AND dependency.state != 'merged')`;
const isUnfinished = `state IN ('open', 'blocked')`;
/** Whether the row `h` of `holds` holds its order: the owner has not released it, and its `until` has not merged. */
const isEffective = `h.released_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM orders target WHERE target.order_id = h.until AND target.state = 'merged')`;
/** Whether the owner holds the order in the row of `orders`. */
const isHeld = `EXISTS (SELECT 1 FROM holds h WHERE h.order_id = orders.order_id AND ${isEffective})`;
/** Starts the refusal of what the owner's hold of an order does not allow. */
export const HELD = "the owner holds the work order";
const heldRefusal = (orderId: string) => `${HELD}: run \`churn release ${orderId}\` to lift the hold`;
/** Whether the order in the row of `orders` has started. */
const hasStarted = `EXISTS (SELECT 1 FROM attempts WHERE attempts.order_id = orders.order_id AND result != 'not_started')`;

/** What the lead is told about a repository's unfinished work orders, oldest first. */
export function queueDigest(db: Db, repo: string) {
  return transaction(db, () =>
    db
      .prepare(
        `SELECT order_id, title, state, goal, kind, need, files, ${hasStarted} AS started, owner_released FROM orders
         WHERE repo = ? AND ${isUnfinished} ORDER BY created_at, rowid`,
      )
      .all(repo)
      .map((row) => ({
        id: row.order_id as string,
        title: row.title as string,
        state: row.state as Order["state"],
        kind: row.kind as string | null,
        need: (row.need as string | null) ?? (row.goal as string).trim().slice(0, 300),
        files: JSON.parse((row.files as string | null) ?? "[]") as string[],
        started: Boolean(row.started),
        released: Boolean(row.owner_released),
        waits: digestWaits(db, row.order_id as string),
      })),
  );
}

/** The order's waits, with the order that the owner holds it until. */
function digestWaits(db: Db, orderId: string): { order: string; reason: string | null }[] {
  const waits: { order: string; reason: string | null }[] = waitsFor(db, orderId).map(({ order, reason }) => ({ order, reason }));
  const until = ownerHold(db, orderId)?.until;
  if (until && !waits.some(({ order }) => order === until)) {
    waits.push({ order: until, reason: "the owner holds it until that order merges" });
  }
  return waits;
}

/** Removes the lead's waits of a repository's unstarted work orders. Call inside a transaction. */
function dropLeadWaits(db: Db, repo: string) {
  // A wait whose dependency has merged holds nothing, and releasedOrders needs its row to recover a lost wake.
  db.prepare(
    `DELETE FROM order_dependencies WHERE reason IS NOT NULL
     AND order_id IN (SELECT order_id FROM orders WHERE repo = ? AND ${isUnfinished} AND NOT ${hasStarted})
     AND depends_on IN (SELECT order_id FROM orders WHERE state != 'merged')`,
  ).run(repo);
}

/**
 * Replaces the lead's waits of a repository's unstarted work orders. An empty `waitsFor` lets the order start now. An
 * order that the owner released is left alone, and so are the waits between slices. A wait of an order outside a
 * feature on one of its slices is a wait on the order that lands the feature. A refusal changes nothing.
 */
export function setLeadWaits(db: Db, repo: string, waits: { order: string; waitsFor: string[]; reason: string }[]) {
  transaction(db, () => {
    dropLeadWaits(db, repo);
    const find = db.prepare(
      `SELECT owner_released, ${hasStarted} AS started FROM orders WHERE order_id = ? AND repo = ? AND ${isUnfinished}`,
    );
    const insert = db.prepare(
      "INSERT INTO order_dependencies (order_id, depends_on, reason) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
    );
    // A slice merges into its feature's branch, so only the landing gives an outside order what it waits for.
    const landing = db.prepare(
      `SELECT landing_order_id AS id FROM feature_slices JOIN features ON request_id = feature_id
       WHERE order_id = ?1 AND landing_order_id != ?2
       AND NOT EXISTS (SELECT 1 FROM feature_slices own WHERE own.order_id = ?2 AND own.feature_id = features.request_id)`,
    );
    for (const wait of waits) {
      const order = find.get(wait.order, repo);
      if (!order) throw new Error(`${wait.order} is not an unfinished work order of ${repo}`);
      if (order.owner_released) continue;
      if (order.started && wait.waitsFor.length) throw new Error(`${wait.order} has started and cannot be made to wait`);
      for (const dependency of wait.waitsFor) {
        if (!find.get(dependency, repo)) {
          throw new Error(`${wait.order} cannot wait for ${dependency}, which is not an unfinished work order of ${repo}`);
        }
        insert.run(wait.order, (landing.get(dependency, wait.order)?.id as string | undefined) ?? dependency, wait.reason);
      }
    }
    assertNoCycle(db, repo);
  });
}

/** Throws if the unmerged waits of the repository, and those of its holds until a merge, make a cycle. */
function assertNoCycle(db: Db, repo: string) {
  // UNION drops a pair it has already seen, so this ends on a cycle too.
  const cycle = db
    .prepare(
      `WITH RECURSIVE
         edges (waiter, dependency) AS (
           SELECT order_dependencies.order_id, depends_on FROM order_dependencies
           JOIN orders ON orders.order_id = depends_on WHERE repo = ?1 AND state != 'merged'
           UNION
           SELECT holds.order_id, until FROM holds
           JOIN orders ON orders.order_id = until WHERE repo = ?1 AND state != 'merged' AND released_at IS NULL
         ),
         reaches (waiter, dependency) AS (
           SELECT waiter, dependency FROM edges
           UNION
           SELECT reaches.waiter, edges.dependency FROM reaches JOIN edges ON edges.waiter = reaches.dependency
         )
       SELECT waiter FROM reaches WHERE waiter = dependency LIMIT 1`,
    )
    .get(repo);
  if (cycle) throw new Error(`the waits make a cycle through ${cycle.waiter}`);
}

/**
 * The open orders that waited for a merge or were held, that no longer are, and that have an event to handle. Without the
 * first part, a reconcile would also wake the orders that are already under way. A hold alone does not hand an order to
 * the foreman: its events count only with an input. Queued starts are woken from `queuedCandidates`.
 */
export function releasedOrders(db: Db): { orderId: string; slug: string }[] {
  const waited = `(orders.lead_wait_cancelled OR EXISTS (SELECT 1 FROM order_dependencies WHERE order_id = orders.order_id))`;
  const wasHeld = `EXISTS (SELECT 1 FROM holds WHERE order_id = orders.order_id)`;
  return db
    .prepare(
      `SELECT order_id AS orderId, slug FROM orders WHERE state = 'open'
       AND NOT ${isWaiting} AND NOT ${isHeld} AND lead_pid IS NULL
       AND EXISTS (SELECT 1 FROM events WHERE order_id = orders.order_id AND settled_at IS NULL)
       AND (${waited}
         OR ${wasHeld} AND EXISTS (SELECT 1 FROM events WHERE order_id = orders.order_id AND kind = 'input'))`,
    )
    .all()
    .map((row) => ({ orderId: row.orderId as string, slug: row.slug as string }));
}

/** The open orders handed to the foreman that have an event to handle and wait for nothing. */
export function unhandledOrders(db: Db): { orderId: string; slug: string }[] {
  return db
    .prepare(
      // An order held for the lead is woken when the lead's run ends.
      `SELECT order_id AS orderId, slug FROM orders WHERE state = 'open' AND lead_pid IS NULL AND NOT ${isWaiting}
       AND NOT ${isHeld}
       AND EXISTS (SELECT 1 FROM events WHERE order_id = orders.order_id AND kind = 'input')
       AND EXISTS (SELECT 1 FROM events WHERE order_id = orders.order_id AND settled_at IS NULL)`,
    )
    .all()
    .map((row) => ({ orderId: row.orderId as string, slug: row.slug as string }));
}

/** Whether the order waits for a run of the lead. */
export function heldForLead(db: Db, orderId: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM orders WHERE order_id = ? AND lead_pid IS NOT NULL").get(orderId));
}

/** Hands the orders that `from` holds to `to`. One that another run has taken or released meanwhile is left alone. */
export function passLeadRun(db: Db, repo: string, from: number, to: number) {
  db.prepare("UPDATE orders SET lead_pid = ? WHERE repo = ? AND lead_pid = ?").run(to, repo, from);
}

/** Whether the order in the row of `orders` has a wait that the lead gave and whose order has not merged. */
const isWaitingForLead = `EXISTS (SELECT 1 FROM order_dependencies JOIN orders dependency ON dependency.order_id = depends_on
  WHERE order_dependencies.order_id = orders.order_id AND order_dependencies.reason IS NOT NULL
  AND dependency.state != 'merged')`;

/**
 * Gives every held order of the repository to `pid`. Says whether there were any. With `again`, it also takes the
 * unstarted orders that the lead made wait: such an order cannot start now anyway, and the hold gets it woken if the
 * run frees it or is killed.
 */
export function claimLeadRun(db: Db, repo: string, pid: number, { again = false } = {}): boolean {
  const { changes } = db
    .prepare(
      `UPDATE orders SET lead_pid = ? WHERE repo = ?
       AND (lead_pid IS NOT NULL OR ? AND ${isUnfinished} AND NOT ${hasStarted} AND ${isWaitingForLead})`,
    )
    .run(pid, repo, Number(again));
  return Number(changes) > 0;
}

export function leadRuns(db: Db): { repo: string; pid: number }[] {
  return db
    .prepare("SELECT DISTINCT repo, lead_pid AS pid FROM orders WHERE lead_pid IS NOT NULL")
    .all()
    .map((row) => ({ repo: row.repo as string, pid: row.pid as number }));
}

/**
 * Releases the orders that `pid` holds, and returns those to wake for an event: none when it held none, so that of two
 * callers only one wakes them. Older orders are among them, because a run can drop an earlier wait and nothing else would wake that
 * order. With `failed`, the lead's earlier waits are dropped, so that the orders start as they would without a lead.
 */
export function endLeadRun(
  db: Db,
  repo: string,
  pid: number,
  { failed = false } = {},
): { orderId: string; slug: string }[] {
  return transaction(db, () => {
    // The roster counts how long the foreman has been deciding from updated_at, which must not include the hold.
    const { changes } = db
      .prepare("UPDATE orders SET lead_pid = NULL, updated_at = ? WHERE repo = ? AND lead_pid = ?")
      .run(now(), repo, pid);
    if (!changes) return [];
    if (failed) dropLeadWaits(db, repo);
    return db
      .prepare(
        `SELECT order_id AS orderId, slug FROM orders WHERE repo = ? AND state = 'open' AND lead_pid IS NULL
         AND NOT ${isWaiting} AND NOT ${isHeld}
         AND EXISTS (SELECT 1 FROM events WHERE order_id = orders.order_id AND settled_at IS NULL)`,
      )
      .all(repo)
      .map((row) => ({ orderId: row.orderId as string, slug: row.slug as string }));
  });
}

/**
 * What the owner adds to a work order. It reopens a blocked one. To one that waits for the owner's merge it is a
 * revision: a direction to change the work, which approves nothing. Its event keeps the number of the order's newest
 * task, and only a later one carries it out (ADR 0091).
 */
export function addInput(db: Db, orderId: string, text: string): string {
  return transaction(db, () => {
    const { state } = orderById(db, orderId);
    if (state === "merged" || state === "cancelled") throw new Error(`work order ${orderId} is ${state}`);
    const answered = answerOwnerGate(db, orderId, text);
    if (answered) return reopenWithInput(db, orderId, text, answered);
    const row = db.prepare("SELECT order_id, state, reason, owner_action FROM orders WHERE order_id = ?").get(orderId)!;
    if (ownerStep(row)?.action.kind !== "merge") return reopenWithInput(db, orderId, text);
    if (!text.trim()) {
      throw new Error(`work order ${orderId} waits for your merge: to send it back, say what to change. Nothing was recorded`);
    }
    // A dead one too, because a reconcile starts it again, and it would land the change that was sent back.
    if (db.prepare("SELECT 1 FROM merges WHERE order_id = ? AND asked_by = 'owner'").get(orderId)) {
      throw new Error(`work order ${orderId} has a merge of yours that has not ended, and nothing was recorded`);
    }
    const { n } = db.prepare("SELECT COALESCE(MAX(n), 0) AS n FROM tasks WHERE order_id = ?").get(orderId)!;
    return reopenWithInput(db, orderId, text, { revisesAfter: Number(n) });
  });
}

/** What the owner sent back, oldest first. `after` is the number of the newest task at that moment. */
export function ownerRevisions(db: Db, orderId: string): { text: string; after: number }[] {
  return db
    .prepare(
      `SELECT json_extract(payload, '$.text') AS text, json_extract(payload, '$.revisesAfter') AS after FROM events
       WHERE order_id = ? AND kind = 'input' AND json_extract(payload, '$.revisesAfter') IS NOT NULL ORDER BY rowid`,
    )
    .all(orderId)
    .map((row) => ({ text: row.text as string, after: row.after as number }));
}

export function isRevision(db: Db, eventId: string): boolean {
  const sql = "SELECT 1 FROM events WHERE event_id = ? AND json_extract(payload, '$.revisesAfter') IS NOT NULL";
  return db.prepare(sql).get(eventId) !== undefined;
}

/** The newest revision and what it still misses, or nothing once a task has carried it out and a review has read it. */
export function openRevision(db: Db, orderId: string): { text: string; missing: "work" | "review" } | undefined {
  const revision = ownerRevisions(db, orderId).at(-1);
  if (!revision) return undefined;
  const whole = oneOrderFeature(db, orderId);
  const work = db
    .prepare(
      `SELECT n FROM tasks WHERE order_id = ?1 AND n > ?2 AND state = 'passed' AND (?3 IS NULL OR role = ?3)
       AND NOT EXISTS (SELECT 1 FROM attempts WHERE attempts.task_id = tasks.task_id AND reviewed_change IS NOT NULL)
       ORDER BY n LIMIT 1`,
    )
    .get(orderId, revision.after, whole?.verifier ?? null);
  if (!work) return { text: revision.text, missing: "work" };
  if (whole || isLanding(db, orderId)) return undefined;
  const { reviews } = reviewState(db, orderId);
  if (!reviews.length || reviews.some((review) => review.task > (work.n as number))) return undefined;
  return { text: revision.text, missing: "review" };
}

/** Why an open revision does not allow a merge. `review` is as in `mergeRefusal`. */
function revisionRefusal(db: Db, orderId: string, review: boolean): string | undefined {
  const missing = openRevision(db, orderId)?.missing;
  if (missing === "work") return "the owner sent the change back, and no task has revised it since";
  return missing && review ? "the owner sent the change back, and the revision has no review" : undefined;
}

/** The order's newest owner gate, if it has no answer yet. */
export function pendingOwnerGate(db: Db, orderId: string):
  { attemptId: string; code: string; answers: GateAnswer[] } | undefined {
  const row = db
    .prepare("SELECT attempt_id, code, answers, answered_at FROM owner_gates WHERE order_id = ? ORDER BY rowid DESC LIMIT 1")
    .get(orderId);
  if (!row || row.answered_at !== null) return undefined;
  return { attemptId: row.attempt_id as string, code: row.code as string, answers: JSON.parse(row.answers as string) };
}

/**
 * Stores the reply as the answer of the pending owner gate, and returns what the input's event carries. While a gate is
 * pending, anything but a valid answer is refused, as is an older code of the order at any time. Call inside a
 * transaction.
 */
function answerOwnerGate(db: Db, orderId: string, text: string): GateInput | undefined {
  const pending = pendingOwnerGate(db, orderId);
  const words = text.split("\n", 1)[0]!.trim().split(/\s+/);
  const older = db.prepare("SELECT code FROM owner_gates WHERE order_id = ?").all(orderId)
    .some(({ code }) => code !== pending?.code && words.includes(code as string));
  const given = pending && !older ? parseAnswer(text, pending) : undefined;
  if (!given) {
    if (pending) {
      throw new Error(`work order ${orderId} waits at its owner gate, and nothing was recorded. ${replyLines(orderId, pending)}`);
    }
    if (older) throw new Error(`that code of work order ${orderId} is no longer current, and nothing was recorded`);
    return undefined;
  }
  const { answer, directions } = given;
  db.prepare("UPDATE owner_gates SET answer = ?, directions = ?, answered_at = ? WHERE attempt_id = ?")
    .run(answer, directions, now(), pending!.attemptId);
  const { to, affirmative } = pending!.answers.find((found) => found.answer === answer)!;
  return { answer, directions, to, affirmative };
}

/** What the input event of an owner gate's answer carries beside its text. */
export type GateInput = { answer: string; directions: string; to: string; affirmative: boolean };

/** The owner gate that the latest review opened, once it has an answer. */
function answeredGate(db: Db, orderId: string):
  { change: string; digest: string; directions: string; affirmative: boolean } | undefined {
  const review = latestReview(db, orderId);
  const row = review && db
    .prepare("SELECT change, digest, answer, answers, directions FROM owner_gates WHERE attempt_id = ? AND answer IS NOT NULL")
    .get(review.attemptId);
  if (!row) return undefined;
  const affirmative = (JSON.parse(row.answers as string) as GateAnswer[])
    .some(({ answer, affirmative }) => affirmative && answer === row.answer);
  return { change: row.change as string, digest: row.digest as string, directions: row.directions as string, affirmative };
}

/** What the owner approved at the latest review's gate. */
export function approvedOwnerGate(db: Db, orderId: string): { change: string; digest: string } | undefined {
  const gate = answeredGate(db, orderId);
  return gate?.affirmative ? gate : undefined;
}

/** The directions of the owner's open revision, else those given at the owner gate, until the next review. */
export function ownerDirections(db: Db, orderId: string): string | undefined {
  const revision = openRevision(db, orderId);
  if (revision) return revision.text.trim();
  const gate = answeredGate(db, orderId);
  return gate && !gate.affirmative ? gate.directions : undefined;
}

export function hasOwnerGateRecord(db: Db, orderId: string): boolean {
  return db.prepare("SELECT 1 FROM owner_gates WHERE order_id = ?").get(orderId) !== undefined;
}

/** The review attempt that this event ended. */
export function endedReview(db: Db, orderId: string, eventId: string):
  { attemptId: string; outcome: string } | undefined {
  const row = db
    .prepare(
      `SELECT attempt_id, outcome FROM attempts WHERE order_id = ? AND 'ended:' || attempt_id = ?
       AND reviewed_change IS NOT NULL`,
    )
    .get(orderId, eventId);
  return row && { attemptId: row.attempt_id as string, outcome: row.outcome as string };
}

/** Records that the order waits at its owner gate, blocks it with the reason, and settles the event that led there. */
export function openOwnerGate(
  db: Db,
  { attemptId, orderId, change, digest, code, answers, reason, eventId }: {
    attemptId: string; orderId: string; change: string; digest: string; code: string; answers: GateAnswer[];
    reason: string; eventId: string;
  },
) {
  transaction(db, () => {
    db.prepare(
      `INSERT INTO owner_gates (attempt_id, order_id, change, digest, code, answers, opened_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(attemptId, orderId, change, digest, code, JSON.stringify(answers), now());
    block(db, orderId, reason, replyStep(orderId));
    settleEvent(db, eventId);
  });
}

/**
 * Why the order's owner gate does not let it merge. An order that never waited at one is refused only when the caller
 * says that it needs one.
 */
function ownerGateRefusal(db: Db, orderId: string, needed: boolean): string | undefined {
  if (!needed && !hasOwnerGateRecord(db, orderId)) return undefined;
  if (!approvedOwnerGate(db, orderId)) return "the owner gate has no approval of the latest review";
  const review = latestReview(db, orderId);
  // The one that opened the gate is the review, so whatever came after it was not what the owner saw.
  const later = db
    .prepare(
      `SELECT 1 FROM attempts WHERE order_id = ? AND result != 'not_started'
       AND rowid > (SELECT rowid FROM attempts WHERE attempt_id = ?)`,
    )
    .get(orderId, review!.attemptId);
  return later && "a task ran after the owner gate opened";
}

/** Reopens the order if it is blocked, and gives it the owner's input. Call inside a transaction. */
function reopenWithInput(db: Db, orderId: string, text: string, extra?: GateInput | { revisesAfter: number }): string {
  const { repo, state } = orderById(db, orderId);
  db.prepare("UPDATE orders SET state = 'open', reason = NULL, owner_action = NULL, updated_at = ? WHERE order_id = ?")
    .run(now(), orderId);
  if (state === "blocked") addOutbox(db, "order.reopened", { repo, id: orderId, state: "open" });
  return insertInput(db, orderId, { text, ...extra });
}

/**
 * Reopens a blocked order under a grant. With no event left to handle, it adds one that names the grant. Returns that
 * event, if it added one.
 */
export function reopenDelegated(db: Db, orderId: string, text: string, grantId: string): string | null {
  return transaction(db, () => {
    const row = db.prepare("SELECT order_id, repo, state, reason, owner_action FROM orders WHERE order_id = ?").get(orderId);
    if (row?.state !== "blocked" || ownerStep(row)?.action.kind === "merge") {
      throw new Error(`work order ${orderId} is not one that a grant reopens`);
    }
    if (pendingOwnerGate(db, orderId)) {
      throw new Error(`work order ${orderId} waits at its owner gate, which only your reply answers`);
    }
    db.prepare("UPDATE orders SET state = 'open', reason = NULL, owner_action = NULL, updated_at = ? WHERE order_id = ?")
      .run(now(), orderId);
    addOutbox(db, "order.reopened", { repo: row.repo as string, id: orderId, state: "open" });
    return nextEvent(db, orderId) ? null : insertInput(db, orderId, { text, delegated: grantId });
  });
}

/** Whether the row of `tasks` asks for no more work: it passed, or the owner retired it. */
const isSettled = `(state = 'passed' OR retired_at IS NOT NULL)`;

/**
 * Retires a failed task that a later task of its order superseded: it stays failed, counts as settled, and never runs
 * again. An order that was handed to the foreman gets an input that says so. A refusal changes nothing.
 */
export function retireTask(
  db: Db,
  orderId: string,
  n: number,
  { by, reason, reviewRoles }: { by: string; reason: string; reviewRoles: string[] },
): { slug: string; retired: { by: string; at: string; reason: string }; event: string | null } {
  return transaction(db, () => {
    const why = reason.trim();
    if (!why) throw new Error("a retirement needs a reason");
    const { slug, state } = orderById(db, orderId);
    if (state === "merged" || state === "cancelled") throw new Error(`work order ${orderId} is ${state}`);
    // A dead merge too, because a reconcile starts it again.
    if (db.prepare("SELECT 1 FROM merges WHERE order_id = ?").get(orderId)) {
      throw new Error(`work order ${orderId} has a merge that has not ended`);
    }
    const task = db
      .prepare("SELECT task_id, role, state, retired_at FROM tasks WHERE order_id = ? AND n = ?")
      .get(orderId, n);
    if (!task) throw new Error(`work order ${orderId} has no task ${n}`);
    if (task.retired_at !== null) throw new Error(`task ${n} is already retired`);
    if (task.state !== "failed") throw new Error(`task ${n} is ${task.state}, and only a failed task is retired`);
    if (reviewRoles.includes(task.role as string)) throw new Error(`task ${n} is a review, which is not retired`);
    // The first task of a landing order is its tester-fixer's.
    const first = db.prepare("SELECT role FROM tasks WHERE order_id = ? ORDER BY n LIMIT 1").get(orderId)!;
    if (isLanding(db, orderId) && task.role === first.role) {
      throw new Error(`task ${n} is a ${task.role} task of an order that lands a feature, which is not retired`);
    }
    if (!db.prepare("SELECT 1 FROM tasks WHERE order_id = ? AND n > ? AND state = 'passed'").get(orderId, n)) {
      throw new Error(`task ${n} has no later task that passed`);
    }

    const at = now();
    // updated_at of the task stays the time of its failure.
    db.prepare("UPDATE tasks SET retired_by = ?, retired_at = ?, retired_reason = ? WHERE task_id = ?")
      .run(by, at, why, task.task_id!);
    db.prepare("UPDATE orders SET updated_at = ? WHERE order_id = ?").run(at, orderId);
    const { changes } = db.prepare("DELETE FROM queued_starts WHERE order_id = ? AND n = ?").run(orderId, n);
    dropResume(db, task.task_id as string);

    const foreman = db.prepare("SELECT 1 FROM events WHERE order_id = ? AND kind = 'input'").get(orderId);
    const event = foreman
      ? reopenWithInput(db, orderId,
          `Task ${n} is retired: ${why}\nIt remains failed, counts as settled, and must not run again.`)
      : null;
    // The place of the dropped start may go to a task that a hold stopped.
    if (changes) queueResume(db, orderId);
    return { slug, retired: { by, at, reason: why }, event };
  });
}

/** The owner's hold that is in effect on the order. */
export function ownerHold(db: Db, orderId: string): { by: string; at: string; until: string | null } | undefined {
  const row = db
    .prepare(`SELECT held_by AS "by", at, until FROM holds h WHERE order_id = ? AND ${isEffective}`)
    .get(orderId);
  return row && { by: row.by as string, at: row.at as string, until: row.until as string | null };
}

/** What it takes to queue a stopped attempt's task again. */
interface Resume {
  attemptId: string;
  n: number;
  note: string | null;
  /** The attempt's own event, or a settled one made for it if it has none. */
  eventId: string;
}

/**
 * Holds an unfinished order, until `until` merges if it is given, and stops its attempts; the caller ends what runs for
 * them. A new hold replaces the old one. An `until` that has merged already changes nothing.
 */
export function holdOrder(
  db: Db,
  orderId: string,
  by: string,
  until?: string,
): { held: false } | { held: true; stopped: string[] } {
  return transaction(db, () => {
    const { repo, state } = orderById(db, orderId);
    if (state === "merged" || state === "cancelled") throw new Error(`work order ${orderId} is ${state}`);
    // A dead merge too, because a reconcile starts it again.
    if (db.prepare("SELECT 1 FROM merges WHERE order_id = ?").get(orderId)) {
      throw new Error(`work order ${orderId} has a merge that has not ended`);
    }
    if (until !== undefined) {
      if (until === orderId) throw new Error(`work order ${orderId} cannot be held until itself`);
      const target = orderById(db, until);
      if (target.repo !== repo) throw new Error(`work order ${until} is of another project`);
      if (target.state === "cancelled") throw new Error(`work order ${until} is cancelled`);
      if (target.state === "merged") return { held: false };
    }

    const at = now();
    const old = db.prepare("SELECT resume FROM holds WHERE order_id = ?").get(orderId);
    // By task, so that the newest attempt of one is what resumes it.
    const resume = new Map((JSON.parse((old?.resume as string | undefined) ?? "[]") as Resume[]).map((r) => [r.n, r]));
    const running = db
      .prepare(
        `SELECT attempt_id, n, note, event_id FROM attempts JOIN tasks USING (task_id, order_id)
         WHERE order_id = ? AND ${unfinished} ORDER BY attempts.rowid`,
      )
      .all(orderId);
    const stopped = running.map((attempt) => {
      const attemptId = attempt.attempt_id as string;
      markStopped(db, attemptId, "hold");
      let eventId = attempt.event_id as string | null;
      if (eventId === null || !db.prepare("SELECT 1 FROM events WHERE event_id = ? AND order_id = ?").get(eventId, orderId)) {
        // Not an input, which would hand a manual order to the foreman.
        eventId = `resume:${randomUUID()}`;
        db.prepare(
          "INSERT INTO events (event_id, order_id, kind, payload, created_at, settled_at) VALUES (?, ?, 'attempt_ended', ?, ?, ?)",
        ).run(eventId, orderId, JSON.stringify({ result: "stopped", proofs: [] }), at, at);
      }
      const n = attempt.n as number;
      resume.set(n, { attemptId, n, note: attempt.note as string | null, eventId });
      return attemptId;
    });

    db.prepare(
      `INSERT OR REPLACE INTO holds (order_id, held_by, at, until, released_at, resume) VALUES (?, ?, ?, ?, NULL, ?)`,
    ).run(orderId, by, at, until ?? null, JSON.stringify([...resume.values()]));
    assertNoCycle(db, repo);
    db.prepare("UPDATE orders SET updated_at = ? WHERE order_id = ?").run(at, orderId);
    return { held: true, stopped };
  });
}

/**
 * Queues the start of one task that a hold stopped, if the order is open, no longer held, and has no task running or
 * queued. A task whose stop is not settled still runs. Each is queued once. Call inside a transaction.
 */
function queueResume(db: Db, orderId: string) {
  const row = db
    .prepare(
      `SELECT resume FROM holds JOIN orders USING (order_id) WHERE order_id = ? AND orders.state = 'open' AND NOT ${isHeld}
       AND NOT EXISTS (SELECT 1 FROM tasks WHERE order_id = orders.order_id AND tasks.state = 'running')
       AND NOT EXISTS (SELECT 1 FROM queued_starts WHERE order_id = orders.order_id)`,
    )
    .get(orderId);
  if (!row) return;
  const resume = JSON.parse(row.resume as string) as Resume[];
  for (let next; (next = resume.shift()); ) {
    const task = db.prepare("SELECT state, retired_at FROM tasks WHERE order_id = ? AND n = ?").get(orderId, next.n);
    if (task?.state !== "waiting" && task?.state !== "failed" || task.retired_at !== null) continue;
    // An event starts one attempt, so the stopped one gives it up.
    db.prepare("UPDATE attempts SET event_id = NULL WHERE attempt_id = ? AND event_id = ?").run(next.attemptId, next.eventId);
    db.prepare("INSERT INTO queued_starts (order_id, n, note, event_id, queued_at) VALUES (?, ?, ?, ?, ?)").run(
      orderId, next.n, next.note, next.eventId, now());
    break;
  }
  db.prepare("UPDATE holds SET resume = ? WHERE order_id = ?").run(JSON.stringify(resume), orderId);
}

/** A task that is started or queued some other way is not resumed again. Call inside a transaction. */
function dropResume(db: Db, taskId: string) {
  const row = db
    .prepare("SELECT order_id, n, resume FROM tasks JOIN holds USING (order_id) WHERE task_id = ?")
    .get(taskId);
  if (!row) return;
  const resume = (JSON.parse(row.resume as string) as Resume[]).filter((next) => next.n !== row.n);
  db.prepare("UPDATE holds SET resume = ? WHERE order_id = ?").run(JSON.stringify(resume), row.order_id!);
}

/**
 * Ends the owner's hold of a work order, drops the lead's waits, and keeps the lead from making it wait again. A block
 * and the required waits stay. `wake` says whether it can start now. An order held for the lead stays so until the
 * lead's run ends, which wakes it.
 */
export function releaseOrder(db: Db, orderId: string): { slug: string; wake: boolean } {
  return transaction(db, () => {
    const { slug, state } = orderById(db, orderId);
    if (state === "merged" || state === "cancelled") throw new Error(`work order ${orderId} is ${state}`);
    db.prepare("DELETE FROM order_dependencies WHERE order_id = ? AND reason IS NOT NULL").run(orderId);
    // The roster counts how long the foreman has been deciding from updated_at, which must not include the wait.
    db.prepare("UPDATE orders SET owner_released = 1, updated_at = ? WHERE order_id = ?").run(now(), orderId);
    db.prepare("UPDATE holds SET released_at = ? WHERE order_id = ? AND released_at IS NULL").run(now(), orderId);
    queueResume(db, orderId);
    return { slug, wake: state === "open" && !waitsFor(db, orderId).length && !heldForLead(db, orderId) };
  });
}

/**
 * What a cancel of the order cancels: the unfinished work orders, and the feature that they are, if any. Throws for an
 * order that cannot be cancelled.
 */
export function cancelTargets(db: Db, orderId: string): {
  feature: { title: string } | null;
  orders: { orderId: string; slug: string; state: Order["state"] }[];
} {
  return transaction(db, () => {
    const { state, title } = orderById(db, orderId);
    const found = db
      .prepare(
        `SELECT request_id, title, landing_order_id FROM features WHERE landing_order_id = ?1
         OR request_id = (SELECT feature_id FROM feature_slices WHERE order_id = ?1)`,
      )
      .get(orderId);
    const ids = found
      ? db
        .prepare(
          `SELECT order_id FROM orders WHERE order_id = ?2
           OR order_id IN (SELECT order_id FROM feature_slices WHERE feature_id = ?1) ORDER BY rowid`,
        )
        .all(found.request_id!, found.landing_order_id!)
        .map((row) => row.order_id as string)
      : [orderId];
    const members = ids.map((id) => {
      const { slug, state } = orderById(db, id);
      return { orderId: id, slug, state };
    });
    const orders = members.filter((member) => member.state === "open" || member.state === "blocked");

    if (state === "merged" && featureOf(db, orderId)) {
      const next = orders.find((member) => member.orderId === found!.landing_order_id) ?? orders[0];
      if (next) {
        throw new Error(
          `work order ${orderId} is merged; cancel the rest of its feature with \`churn cancel ${next.orderId}\``,
        );
      }
    }
    if (state === "merged" || state === "cancelled") throw new Error(`work order ${orderId} is ${state}`);
    // A dead merge too, because a reconcile starts it again.
    const merging = ids.find((id) => db.prepare("SELECT 1 FROM merges WHERE order_id = ?").get(id));
    if (merging) throw new Error(`work order ${merging} has a merge that has not ended`);

    const feature = found ? { title: found.title as string } : oneOrderFeature(db, orderId) ? { title } : null;
    return { feature, orders };
  });
}

/**
 * Cancels a standalone order, or with `confirmed` every unfinished order of a feature, and stops their attempts; the
 * caller ends what runs for them, and wakes `woken`. A refusal changes nothing. `waiting` holds every cause that still
 * keeps an order waiting that waited for one of them. `cancelled` is given for a feature.
 */
export function cancelOrder(
  db: Db,
  orderId: string,
  { confirmed = false } = {},
): {
  slug: string;
  stopped: string[];
  woken: { orderId: string; slug: string }[];
  waiting: { order: string; why: string; next: string | null }[];
  cancelled?: string[];
} {
  return transaction(db, () => {
    // Under the write lock, so that what is cancelled is what was checked.
    const { feature, orders } = cancelTargets(db, orderId);
    if (feature && !confirmed) {
      throw new Error(
        `work order ${orderId} is part of a feature, whose cancel must be confirmed: run \`churn cancel ${orderId} --yes\``,
      );
    }
    const { slug } = orderById(db, orderId);
    const targets = orders.map((order) => order.orderId);
    const list = JSON.stringify(targets);

    const affected = db
      .prepare(
        `SELECT order_id AS orderId, slug, state FROM orders WHERE ${isUnfinished}
         AND order_id NOT IN (SELECT value FROM json_each(?1))
         AND (order_id IN (SELECT order_id FROM order_dependencies WHERE depends_on IN (SELECT value FROM json_each(?1)))
           OR order_id IN
             (SELECT order_id FROM holds WHERE until IN (SELECT value FROM json_each(?1)) AND released_at IS NULL))
         ORDER BY rowid`,
      )
      .all(list)
      .map((row) => ({ orderId: row.orderId as string, slug: row.slug as string, state: row.state as Order["state"] }));

    const at = now();
    const stopped: string[] = [];
    for (const target of targets) {
      const running = db.prepare(`SELECT attempt_id FROM attempts WHERE order_id = ? AND ${unfinished}`).all(target);
      for (const { attempt_id } of running) markStopped(db, attempt_id as string, "cancel");
      stopped.push(...db
        .prepare(`SELECT attempt_id FROM attempts WHERE order_id = ? AND ${isPendingStop} ORDER BY rowid`)
        .all(target)
        .map((row) => row.attempt_id as string));
      db.prepare("DELETE FROM queued_starts WHERE order_id = ?").run(target);
      db.prepare("DELETE FROM holds WHERE order_id = ?").run(target);
      db.prepare("DELETE FROM order_dependencies WHERE order_id = ?").run(target);
      db.prepare("UPDATE orders SET state = 'cancelled', reason = NULL, owner_action = NULL, updated_at = ? WHERE order_id = ?")
        .run(at, target);
    }
    // After all of them have lost their own waits, so that none of them is marked.
    for (const target of targets) {
      // Marked in the same transaction, so that a reconcile finds a waiter whose wake is lost.
      db.prepare(
        `UPDATE orders SET lead_wait_cancelled = 1
         WHERE order_id IN (SELECT order_id FROM order_dependencies WHERE depends_on = ? AND reason IS NOT NULL)`,
      ).run(target);
      db.prepare("DELETE FROM order_dependencies WHERE depends_on = ? AND reason IS NOT NULL").run(target);
    }

    const woken: { orderId: string; slug: string }[] = [];
    const waiting: { order: string; why: string; next: string | null }[] = [];
    for (const order of affected) {
      const waits = waitsFor(db, order.orderId);
      const hold = ownerHold(db, order.orderId);
      const leadRun = heldForLead(db, order.orderId);
      if (!waits.length && !hold && !leadRun) {
        if (order.state !== "open") continue;
        // The roster counts how long the foreman has been deciding from this, which must not include the wait.
        db.prepare("UPDATE orders SET updated_at = ? WHERE order_id = ?").run(at, order.orderId);
        woken.push({ orderId: order.orderId, slug: order.slug });
        continue;
      }
      const wait = (why: string, next: string | null = null) => waiting.push({ order: order.orderId, why, next });
      for (const dependency of waits) {
        if (dependency.state !== "cancelled") {
          wait(`it waits for ${dependency.order}, which is ${dependency.state}`);
          continue;
        }
        const inFeature = featureOf(db, order.orderId) || isLanding(db, order.orderId);
        const confirm = oneOrderFeature(db, order.orderId) ? " --yes" : "";
        wait(
          `it requires ${dependency.order}, which is cancelled: \`churn release\` does not lift this, and the work needs ` +
            "a replacement or replanning",
          inFeature
            ? "replace or replan the dependent work of the feature"
            : `replan the dependent work: run \`churn cancel ${order.orderId}${confirm}\` and hand in the replacement`,
        );
      }
      if (hold) {
        const until = hold.until === null ? "" : ` until ${hold.until} merges`;
        const never = hold.until !== null && targets.includes(hold.until)
          ? ", which is cancelled and will never merge"
          : "";
        wait(`the owner holds it${until}${never}`, `churn release ${order.orderId}`);
      }
      if (leadRun && !waits.length && !hold) wait("it waits for a run of the lead");
    }
    return { slug, stopped, woken, waiting, ...(feature ? { cancelled: targets } : {}) };
  });
}

/** The work order of an attempt, if the owner has ever handed it to the foreman. */
export function foremanOrder(db: Db, attemptId: string): { orderId: string; slug: string } | undefined {
  const row = db
    .prepare(
      `SELECT order_id AS orderId, slug FROM orders JOIN attempts USING (order_id) WHERE attempt_id = ?
       AND EXISTS (SELECT 1 FROM events WHERE events.order_id = orders.order_id AND kind = 'input')`,
    )
    .get(attemptId);
  return row && { orderId: row.orderId as string, slug: row.slug as string };
}

/**
 * Holds the lock of a file until the returned function is called, or the process ends. It waits as long as it takes: a
 * merge holds its locks while its checks run.
 */
export function lock(path: string, timeout = 2 ** 31 - 1): () => void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const held = new DatabaseSync(path, { timeout });
  try {
    held.exec("BEGIN IMMEDIATE");
  } catch (error) {
    held.close();
    throw error;
  }
  return () => held.close();
}

/** Whether another connection holds the lock of a file. It does not wait. */
export function locked(path: string): boolean {
  try {
    lock(path, 0)();
    return false;
  } catch (error) {
    if ((error as { errcode?: number }).errcode !== 5) throw error;
    return true;
  }
}

export interface Event {
  eventId: string;
  kind: "input" | "attempt_ended" | "merge_failed";
  payload: any;
}

export function nextEvent(db: Db, orderId: string): Event | undefined {
  const row = db
    .prepare("SELECT event_id, kind, payload FROM events WHERE order_id = ? AND settled_at IS NULL ORDER BY rowid LIMIT 1")
    .get(orderId);
  return row && { eventId: row.event_id as string, kind: row.kind as Event["kind"], payload: JSON.parse(row.payload as string) };
}

export function settleEvent(db: Db, eventId: string) {
  db.prepare("UPDATE events SET settled_at = ? WHERE event_id = ?").run(now(), eventId);
}

/**
 * Whether a tool has already acted on this event. A call that failed acted on nothing: such is every call of a pi
 * that outlived its wake.
 */
export function wasDecided(db: Db, eventId: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM decisions WHERE event_id = ?1 AND NOT voided AND NOT is_error
         UNION ALL SELECT 1 FROM attempts WHERE event_id = ?1
         UNION ALL SELECT 1 FROM queued_starts WHERE event_id = ?1`,
      )
      .get(eventId),
  );
}

export function recordDecision(
  db: Db,
  decision: { eventId: string; model: string | null; tool: string; args: string; result: string; isError: boolean },
) {
  db.prepare("INSERT INTO decisions (event_id, model, tool, args, result, is_error, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    decision.eventId, decision.model, decision.tool, decision.args, decision.result, Number(decision.isError), now());
}

/** A merged or cancelled order stays as it is. Says whether the order was open before. */
export function blockOrder(db: Db, orderId: string, reason: string, step?: OwnerStep, cause?: BlockCause): boolean {
  return transaction(db, () => block(db, orderId, reason, step, cause));
}

/** What `blockOrder` does. Call inside a transaction. */
function block(
  db: Db,
  orderId: string,
  reason: string,
  step: OwnerStep = { action: { kind: "reply" } },
  cause: BlockCause | null = null,
): boolean {
  const order = db.prepare("SELECT repo, state FROM orders WHERE order_id = ?").get(orderId);
  db.prepare("DELETE FROM queued_starts WHERE order_id = ?").run(orderId);
  db.prepare(
    `UPDATE orders SET state = 'blocked', reason = ?, owner_action = ?, block_cause = ?, updated_at = ?
     WHERE order_id = ? AND state NOT IN ('merged', 'cancelled')`,
  ).run(reason, JSON.stringify(step), cause, now(), orderId);
  if (order?.state === "open") {
    addOutbox(db, "order.blocked", { repo: order.repo as string, id: orderId, state: "blocked" });
  }
  return order?.state === "open";
}

/** Who gives the command to merge. */
export type Merger = "owner" | "foreman";

/** Why a merge that a worker can fix did not land. */
export type MergeFailure =
  | { cause: "conflict"; files: string[] }
  | { cause: "check"; commit: string; checks: { name: string; logPath: string }[] }
  // The change is not the one that the latest review approved, or `why` says what differs from the owner's approval.
  | { cause: "review"; why?: string };

/** The order's newest merge that failed a check, however many events came after it. */
export function newestCheckFailure(db: Db, orderId: string): MergeFailure | undefined {
  const row = db
    .prepare(
      `SELECT payload FROM events WHERE order_id = ? AND kind = 'merge_failed'
       AND json_extract(payload, '$.cause') = 'check' ORDER BY rowid DESC LIMIT 1`,
    )
    .get(orderId);
  return row && JSON.parse(row.payload as string);
}

const newestKind = (db: Db, orderId: string) =>
  db.prepare("SELECT kind FROM events WHERE order_id = ? ORDER BY rowid DESC LIMIT 1").get(orderId)?.kind;

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** When the process started, to the second, or nothing if there is no such process. */
export function startTime(pid: number): string | undefined {
  try {
    // The text depends on the time zone and the locale, and two callers may not share them.
    return execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { TZ: "UTC", LC_ALL: "C" },
    }).trim();
  } catch (error) {
    if ((error as { status?: number }).status === 1) return undefined;
    throw error;
  }
}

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
const occupies = (ticket: Ticket) => runnerLives(ticket) || groupState(ticket) !== "ended";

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

/** A row without a start time was written by the earlier code. */
const mergeLives = (pid: number, started: string | null) => (started === null ? alive(pid) : startTime(pid) === started);

/** The live merge process of the order. This process is left out, so that a merge does not refuse itself. */
export function mergeUnderWay(
  db: Db,
  orderId: string,
): { askedAt: string; doing: "waiting" | "checking"; by: Merger } | undefined {
  const row = db.prepare("SELECT pid, started, asked_at, doing, asked_by FROM merges WHERE order_id = ?").get(orderId);
  if (!row || row.pid === process.pid || !mergeLives(row.pid as number, row.started as string | null)) return undefined;
  return { askedAt: row.asked_at as string, doing: row.doing as "waiting" | "checking", by: row.asked_by as Merger };
}

/**
 * Why the reviews do not allow a merge. Whether the change is still the approved one is for the merge to see. A later
 * attempt that committed nothing new leaves the approval in place.
 */
function reviewRefusal(db: Db, orderId: string): string | undefined {
  if (isLanding(db, orderId)) return undefined;
  const whole = oneOrderFeature(db, orderId);
  if (whole) return unverified(db, orderId, whole.verifier);
  const review = latestReview(db, orderId);
  if (!review) return "the change has no review";
  if (review.outcome !== "approve") return "the latest review asked for changes";
  const later = db
    .prepare(
      `SELECT 1 FROM attempts WHERE order_id = ? AND result != 'not_started'
       AND (base_commit IS NULL OR head_commit IS NULL OR head_commit != base_commit)
       AND rowid > (SELECT rowid FROM attempts WHERE attempt_id = ?)`,
    )
    .get(orderId, review.attemptId);
  return later && "a task ran after the latest review";
}

/**
 * Why the order may not be merged, or nothing if it may. `review` says that the factory has a review stage; a caller
 * without the definition leaves it out, and the merge itself refuses. `gate` says that the order's lane has an owner
 * gate; an order that waited at one needs its approval either way.
 */
export function mergeRefusal(
  db: Db,
  orderId: string,
  by: Merger,
  review = false,
  { gate = false } = {},
): string | undefined {
  const { state } = orderById(db, orderId);
  if (homePatchOf(db, orderId)) return "the work order returns a patch of the project home, which only you apply";
  // The foreman's role tells it to block the order when a tool refuses, so this one tells it to stop.
  if (mergeUnderWay(db, orderId)) return `a merge is already under way${by === "foreman" ? ". Stop now." : ""}`;
  if (state !== "open" && !(by === "owner" && state === "blocked")) return `the work order is ${state}`;
  if (by === "foreman" && newestKind(db, orderId) === "merge_failed") {
    return "the merge failed, and only a later event allows another";
  }
  if (!db.prepare("SELECT 1 FROM tasks WHERE order_id = ?").get(orderId)) return "the work order has no task";
  const task = db.prepare(`SELECT n, state FROM tasks WHERE order_id = ? AND NOT ${isSettled} ORDER BY n`).get(orderId);
  if (task) return `task ${task.n} is ${task.state}`;
  const unrevised = revisionRefusal(db, orderId, review);
  if (unrevised) return unrevised;
  const unapproved = review ? reviewRefusal(db, orderId) : undefined;
  if (unapproved) return unapproved;
  const ungated = ownerGateRefusal(db, orderId, gate);
  if (ungated) return ungated;
  // Last, so that it defers only a merge that would otherwise happen.
  if (ownerHold(db, orderId)) return `${heldRefusal(orderId)}${by === "foreman" ? ". Stop now." : ""}`;
  return undefined;
}

/** Whether the foreman asked for a merge on this event and was not refused. */
export function mergeDecided(db: Db, eventId: string): boolean {
  return Boolean(
    db
      .prepare(
        // A refusal for the owner's hold only defers the decision.
        `SELECT 1 FROM decisions WHERE event_id = ? AND tool = 'merge' AND NOT voided AND NOT is_error
         AND (result NOT LIKE 'refused:%' OR result LIKE 'refused: ${HELD}%')`,
      )
      .get(eventId),
  );
}

/**
 * Makes a failed merge an event of the order, and reopens it. Returns false, and writes nothing, when the order has had
 * `cap` of them since the owner's last input.
 */
export function recordMergeFailure(db: Db, orderId: string, failure: MergeFailure, cap: number): boolean {
  return transaction(db, () => {
    const { n } = db
      .prepare(
        `SELECT COUNT(*) AS n FROM events WHERE order_id = ?1 AND kind = 'merge_failed'
         AND rowid > COALESCE((SELECT MAX(rowid) FROM events WHERE order_id = ?1 AND ${isOwnerInput}), 0)`,
      )
      .get(orderId)!;
    if (Number(n) >= cap) return false;
    db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, 'merge_failed', ?, ?)").run(
      `merge_failed:${randomUUID()}`, orderId, JSON.stringify(failure), now());
    const { repo, state } = orderById(db, orderId);
    db.prepare("UPDATE orders SET state = 'open', reason = NULL, owner_action = NULL, updated_at = ? WHERE order_id = ?")
      .run(now(), orderId);
    if (state === "blocked") addOutbox(db, "order.reopened", { repo, id: orderId, state: "open" });
    return true;
  });
}

/** The class of a merge's ticket, fixed when the merge is asked: only layered checks give it priority. */
const mergeClass = (layered: boolean) => (layered ? "priority" : "fifo");

/**
 * Starts a merge process and records it, or returns why not. With `leftover`, a merged order is not refused. A killed
 * merge leaves its row, which the next one replaces.
 */
export function addMerge(
  db: Db,
  orderId: string,
  by: Merger,
  start: () => number | undefined,
  { leftover = false, review = false, gate = false, layered = false } = {},
): string | undefined {
  // The new process opens the database, which takes the write lock, so it waits there until its row is committed. Two
  // callers at once wait for each other in the same way.
  return transaction(db, () => {
    const refusal = mergeRefusal(db, orderId, by, review, { gate });
    if (refusal && (!leftover || mergeUnderWay(db, orderId))) return refusal;
    const pid = start();
    if (pid === undefined) throw new Error("the merge process did not start");
    db.prepare(
      "INSERT OR REPLACE INTO merges (order_id, pid, started, asked_at, doing, asked_by) VALUES (?, ?, ?, ?, 'waiting', ?)",
    ).run(orderId, pid, startTime(pid) ?? null, now(), by);
    // The place in line is the order of asking, not of when the process gets to run. A slice lands without the line.
    if (!featureOf(db, orderId)) {
      joinLine(db, { orderId, repo: orderById(db, orderId).repo, pid, merge: mergeClass(layered) });
    }
    return undefined;
  });
}

/** The orders whose merge was killed: its process is dead, and it did not remove its row. */
export function deadMerges(db: Db): { orderId: string; slug: string; repo: string }[] {
  return db
    .prepare("SELECT order_id AS orderId, slug, repo, pid, started FROM merges JOIN orders USING (order_id)")
    .all()
    .filter((row) => !mergeLives(row.pid as number, row.started as string | null))
    .map((row) => ({ orderId: row.orderId as string, slug: row.slug as string, repo: row.repo as string }));
}

/**
 * Starts a dead merge once more, for the same asker, and blocks the order when that one has died too. A merge that died
 * before its checks does not count. Says whether it blocked an open order.
 */
export function restartMerge(
  db: Db,
  orderId: string,
  start: (by: Merger) => number | undefined,
  { layered = false } = {},
): boolean {
  // Read again under the write lock, so that of two callers only one starts a process.
  return transaction(db, () => {
    const row = db.prepare("SELECT pid, started, doing, asked_by, restarted FROM merges WHERE order_id = ?").get(orderId);
    if (!row || mergeLives(row.pid as number, row.started as string | null)) return false;
    if (row.restarted) {
      db.prepare("DELETE FROM merges WHERE order_id = ?").run(orderId);
      const reason = "merge: the merge process died, and so did the one started in its place";
      return block(db, orderId, reason, fixStep(orderId, row.asked_by as Merger));
    }
    const pid = start(row.asked_by as Merger);
    if (pid === undefined) throw new Error("the merge process did not start");
    db.prepare("UPDATE merges SET pid = ?, started = ?, doing = 'waiting', restarted = ? WHERE order_id = ?")
      .run(pid, startTime(pid) ?? null, Number(row.doing === "checking"), orderId);
    // At the back of the line. The dead runner's ticket stays until nothing of its check runs.
    if (!featureOf(db, orderId)) {
      joinLine(db, { orderId, repo: orderById(db, orderId).repo, pid, merge: mergeClass(layered) });
    }
    return false;
  });
}

export function hasMerge(db: Db, orderId: string, pid: number): boolean {
  return Boolean(db.prepare("SELECT 1 FROM merges WHERE order_id = ? AND pid = ?").get(orderId, pid));
}

export function setMergeChecking(db: Db, orderId: string, pid: number) {
  db.prepare("UPDATE merges SET doing = 'checking' WHERE order_id = ? AND pid = ?").run(orderId, pid);
}

export function removeMerge(db: Db, orderId: string, pid: number) {
  db.prepare("DELETE FROM merges WHERE order_id = ? AND pid = ?").run(orderId, pid);
}

/** A killed wake leaves its row, which the next one replaces. */
export function addForemanRun(db: Db, orderId: string) {
  db.prepare("INSERT OR REPLACE INTO foreman_runs (order_id, pid, asked_at) VALUES (?, ?, ?)").run(orderId, process.pid, now());
}

export function removeForemanRun(db: Db, orderId: string) {
  db.prepare("DELETE FROM foreman_runs WHERE order_id = ? AND pid = ?").run(orderId, process.pid);
}

/** The live foreman run of the order. */
export function foremanRun(db: Db, orderId: string): { askedAt: string } | undefined {
  const row = db.prepare("SELECT pid, asked_at FROM foreman_runs WHERE order_id = ?").get(orderId);
  if (!row || !alive(row.pid as number)) return undefined;
  return { askedAt: row.asked_at as string };
}

export function taskRows(db: Db, orderId: string): { role: string; state: string }[] {
  return db.prepare("SELECT role, state FROM tasks WHERE order_id = ? ORDER BY n").all(orderId)
    .map((row) => ({ ...row }) as { role: string; state: string });
}

/** Every check named by a task of the order. */
export function requiredChecks(db: Db, orderId: string): string[] {
  const tasks = db.prepare("SELECT checks FROM tasks WHERE order_id = ? ORDER BY n").all(orderId);
  return [...new Set(tasks.flatMap((task) => JSON.parse(task.checks as string) as string[]))];
}

/** Every check that has failed for the order. A failure of named files does not count. */
export function failedChecks(db: Db, orderId: string): string[] {
  // Both sources: past the cap a failed merge writes no event, and a later pass on the commit overwrites the proof.
  return db
    .prepare(
      `SELECT json_extract(value, '$.name') AS name FROM events, json_each(payload, '$.checks')
       WHERE order_id = ?1 AND kind = 'merge_failed'
       UNION SELECT name FROM proofs WHERE order_id = ?1 AND NOT passed
         -- The log tells a proof of one file from a check whose own name holds the separator.
         AND NOT (name LIKE '% -- %' AND log_path LIKE '%.files.%.log')`,
    )
    .all(orderId)
    .map((row) => row.name as string);
}

/**
 * With `scope` "merge", a proof whose log is in a run directory of one of the order's attempts does not count. The log
 * tells it apart, because a proof of a merge names an attempt too. With `home`, only a proof of this command under this
 * commit of the project home counts.
 */
export function hasPassingProof(
  db: Db,
  orderId: string,
  name: string,
  commit: string,
  scope?: "merge",
  home?: { commit: string; command: string },
): boolean {
  const notOfAttempt = `AND NOT EXISTS (SELECT 1 FROM attempts WHERE attempts.order_id = proofs.order_id
    AND substr(proofs.log_path, 1, length(run_dir) + 1) = run_dir || '/')`;
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM proofs WHERE order_id = ? AND name = ? AND commit_sha = ? AND passed ${scope ? notOfAttempt : ""}
         ${home ? "AND home_commit = ? AND command = ?" : ""}`,
      )
      .get(orderId, name, commit, ...(home ? [home.commit, home.command] : [])),
  );
}

export function newestAttempt(db: Db, orderId: string): string {
  return db.prepare("SELECT attempt_id FROM attempts WHERE order_id = ? ORDER BY rowid DESC LIMIT 1").get(orderId)!
    .attempt_id as string;
}

/** The commit that the merged order landed, or null if it landed none. */
export function mergedCommit(db: Db, orderId: string): string | null {
  return db.prepare("SELECT merged_commit FROM orders WHERE order_id = ?").get(orderId)!.merged_commit as string | null;
}

/** Opts the repository in at `tip` if it is not, and keeps its interval. */
export function optInFullChecks(db: Db, repo: string, tip: string, every: number) {
  db.prepare(
    `INSERT INTO full_check_projects (repo, opted_in_commit, opted_in_at, every_merges) VALUES (?, ?, ?, ?)
     ON CONFLICT (repo) DO UPDATE SET every_merges = excluded.every_merges`,
  ).run(repo, tip, now(), every);
}

/** Forgets the opt-in tip, the count and the failing period. */
export function optOutFullChecks(db: Db, repo: string) {
  transaction(db, () => {
    db.prepare("DELETE FROM full_check_projects WHERE repo = ?").run(repo);
    db.prepare("DELETE FROM full_check_landings WHERE repo = ? AND run_id IS NULL").run(repo);
    db.prepare("UPDATE full_check_periods SET closed_at = ? WHERE repo = ? AND closed_at IS NULL").run(now(), repo);
  });
}

/** Records, before the fast-forward, that the order is about to land `commit` on the default branch. */
export function addPendingLanding(
  db: Db,
  { repo, orderId, commit, tip, every }: { repo: string; orderId: string; commit: string; tip: string; every: number },
) {
  transaction(db, () => {
    optInFullChecks(db, repo, tip, every);
    db.prepare("INSERT OR REPLACE INTO full_check_landings (order_id, repo, commit_sha) VALUES (?, ?, ?)")
      .run(orderId, repo, commit);
  });
}

export function pendingLandings(db: Db, repo: string): { orderId: string; commit: string }[] {
  return db
    .prepare("SELECT order_id, commit_sha FROM full_check_landings WHERE repo = ? AND landed_at IS NULL")
    .all(repo)
    .map((row) => ({ orderId: row.order_id as string, commit: row.commit_sha as string }));
}

export function setLandingLanded(db: Db, orderId: string, commit: string) {
  db.prepare("UPDATE full_check_landings SET landed_at = ? WHERE order_id = ? AND commit_sha = ? AND landed_at IS NULL")
    .run(now(), orderId, commit);
}

export function dropPendingLanding(db: Db, orderId: string, commit: string) {
  db.prepare("DELETE FROM full_check_landings WHERE order_id = ? AND commit_sha = ? AND landed_at IS NULL")
    .run(orderId, commit);
}

/** A project's wait for a release that can read the commit that its order lands on `target` (ADR 0106). */
export interface RuntimeWait {
  repo: string;
  orderId: string;
  target: string;
  commit: string;
  reason: string;
  recordedAt: string;
  /** NULL until the target is known to hold the commit. */
  landedAt: string | null;
}

const selectRuntimeWaits = `SELECT repo, order_id AS orderId, target, commit_sha AS "commit", reason,
  recorded_at AS recordedAt, landed_at AS landedAt FROM pending_runtime_updates`;

/** Records, before the fast-forward, that the order is about to land a commit that this release cannot read. */
export function addRuntimeWait(db: Db, wait: Omit<RuntimeWait, "recordedAt" | "landedAt">) {
  db.prepare(
    `INSERT OR REPLACE INTO pending_runtime_updates (repo, order_id, target, commit_sha, reason, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(wait.repo, wait.orderId, wait.target, wait.commit, wait.reason, now());
}

/** The repository's wait, landed or not. */
export function runtimeWait(db: Db, repo: string): RuntimeWait | undefined {
  const row = db.prepare(`${selectRuntimeWaits} WHERE repo = ?`).get(repo);
  return row && ({ ...row } as unknown as RuntimeWait);
}

/** The repositories with a wait that no merge has confirmed. */
export function pendingRuntimeWaits(db: Db): string[] {
  return db.prepare("SELECT repo FROM pending_runtime_updates WHERE landed_at IS NULL").all().map((row) => row.repo as string);
}

/** Every wait of a database at any schema version: one that predates the table has none. */
export function runtimeWaitsAsIs(db: Db): RuntimeWait[] {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'pending_runtime_updates'").get()) return [];
  return db.prepare(`${selectRuntimeWaits} ORDER BY rowid`).all().map((row) => ({ ...row }) as unknown as RuntimeWait);
}

/** The waits whose commit has landed. */
export function runtimeWaits(db: Db): RuntimeWait[] {
  return db
    .prepare(`${selectRuntimeWaits} WHERE landed_at IS NOT NULL ORDER BY rowid`)
    .all()
    .map((row) => ({ ...row }) as unknown as RuntimeWait);
}

export function setRuntimeWaitLanded(db: Db, repo: string, commit: string) {
  db.prepare("UPDATE pending_runtime_updates SET landed_at = ? WHERE repo = ? AND commit_sha = ? AND landed_at IS NULL")
    .run(now(), repo, commit);
}

export function dropRuntimeWait(db: Db, repo: string, commit: string): boolean {
  return db.prepare("DELETE FROM pending_runtime_updates WHERE repo = ? AND commit_sha = ?").run(repo, commit).changes > 0;
}

export function setRuntimeWaitReason(db: Db, repo: string, commit: string, reason: string) {
  db.prepare("UPDATE pending_runtime_updates SET reason = ? WHERE repo = ? AND commit_sha = ?").run(reason, repo, commit);
}

export function fullCheckProject(db: Db, repo: string) {
  const row = db
    .prepare("SELECT opted_in_commit, status_commit, last_pass_commit FROM full_check_projects WHERE repo = ?")
    .get(repo);
  return row && {
    optedInCommit: row.opted_in_commit as string,
    statusCommit: row.status_commit as string | null,
    lastPassCommit: row.last_pass_commit as string | null,
  };
}

export function runningFullRun(db: Db, repo: string) {
  const row = db
    .prepare(
      `SELECT run_id, source, commit_sha, pid, started, group_pid, group_started, restarted, asked_at FROM full_check_runs
       WHERE repo = ? AND state = 'running'`,
    )
    .get(repo);
  return row && {
    runId: row.run_id as string,
    source: row.source as "periodic" | "manual",
    commit: row.commit_sha as string | null,
    lives: row.started !== null && startTime(row.pid as number) === row.started,
    group: row.group_pid as number | null,
    groupStarted: row.group_started as string | null,
    restarted: Boolean(row.restarted),
    askedAt: row.asked_at as string,
  };
}

export function fullRun(db: Db, runId: string) {
  const row = db.prepare("SELECT repo, commit_sha, pid, state FROM full_check_runs WHERE run_id = ?").get(runId);
  return row && {
    repo: row.repo as string,
    commit: row.commit_sha as string | null,
    pid: row.pid as number,
    state: row.state as string,
  };
}

/** The repositories that have something a reconcile may have to do for their full runs. */
export function fullCheckRepos(db: Db): string[] {
  return db
    .prepare("SELECT repo FROM full_check_projects UNION SELECT repo FROM full_check_runs WHERE state = 'running'")
    .all()
    .map((row) => row.repo as string);
}

/** Whether `every` landings, or those of the stored interval, have no run yet, and no run is under way. Only reads. */
export function isFullRunDue(db: Db, repo: string, every?: number): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM full_check_projects p WHERE repo = ?
         AND (SELECT COUNT(*) FROM full_check_landings l
              WHERE l.repo = p.repo AND landed_at IS NOT NULL AND run_id IS NULL) >= COALESCE(?, every_merges)
         AND NOT EXISTS (SELECT 1 FROM full_check_runs r WHERE r.repo = p.repo AND state = 'running')`,
      )
      .get(repo, every ?? null),
  );
}

/** The landings that no run has spent. */
export function unspentLandings(db: Db, repo: string): { orderId: string; commit: string }[] {
  return db
    .prepare(
      "SELECT order_id, commit_sha FROM full_check_landings WHERE repo = ? AND landed_at IS NOT NULL AND run_id IS NULL",
    )
    .all(repo)
    .map((row) => ({ orderId: row.order_id as string, commit: row.commit_sha as string }));
}

export function spendLanding(db: Db, orderId: string, runId: string) {
  db.prepare("UPDATE full_check_landings SET run_id = ? WHERE order_id = ? AND run_id IS NULL").run(runId, orderId);
}

export function setRunCommit(db: Db, runId: string, commit: string) {
  db.prepare("UPDATE full_check_runs SET commit_sha = ? WHERE run_id = ?").run(commit, runId);
}

/**
 * Starts a dead periodic run once more, and ends any other dead run: a manual one, one that has died twice, or one of a
 * repository that has opted out.
 */
export function recoverRun(db: Db, repo: string, runId: string, start: () => number | undefined) {
  // Read again under the write lock, so that of two callers only one starts a process.
  transaction(db, () => {
    const run = runningFullRun(db, repo);
    if (run?.runId !== runId || run.lives) return;
    if (run.source === "manual" || run.restarted || !fullCheckProject(db, repo)) {
      endRun(db, runId, { state: "interrupted", reason: "its process died", failures: [] });
      return;
    }
    const pid = start();
    if (pid === undefined) throw new Error("the full run did not start");
    db.prepare(
      `UPDATE full_check_runs SET pid = ?, started = ?, group_pid = NULL, group_started = NULL, restarted = 1
       WHERE run_id = ?`,
    ).run(pid, startTime(pid) ?? null, runId);
  });
}

/** Starts a full run and records it, unless the repository has one. */
export function claimRun(
  db: Db,
  { repo, source, commit, start }:
    { repo: string; source: "periodic" | "manual"; commit: string | null; start: (runId: string) => number | undefined },
): string {
  return transaction(db, () => {
    const running = runningFullRun(db, repo);
    if (running) {
      // A manual run whose process and check are gone is over. A periodic one is for a reconcile to restart.
      if (running.lives || running.source !== "manual" || groupState(running) !== "ended") {
        throw new Error(`a full run of ${repo} is under way, of ${running.commit ?? "a commit not yet resolved"} \
since ${running.askedAt}`);
      }
      endRun(db, running.runId, { state: "interrupted", reason: "its process died", failures: [] });
    }
    const runId = randomUUID();
    const pid = start(runId);
    if (pid === undefined) throw new Error("the full run did not start");
    db.prepare(
      `INSERT INTO full_check_runs (run_id, repo, source, commit_sha, state, pid, started, asked_at)
       VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`,
    ).run(runId, repo, source, commit, pid, startTime(pid) ?? null, now());
    return runId;
  });
}

export function setRunGroup(db: Db, runId: string, group: number) {
  db.prepare("UPDATE full_check_runs SET group_pid = ?, group_started = ? WHERE run_id = ?")
    .run(group, startTime(group) ?? null, runId);
}

export interface RunResult {
  state: "passed" | "failed" | "interrupted";
  reason: string | null;
  failures: { name: string; timedOut: boolean; excerpt: string }[];
}

/** Stores the result of a run that is still running, and returns its repository and commit. */
export function endRun(db: Db, runId: string, { state, reason, failures }: RunResult) {
  const row = db
    .prepare(
      `UPDATE full_check_runs SET state = ?, reason = ?, failures = ?, ended_at = ?
       WHERE run_id = ? AND state = 'running' RETURNING repo, commit_sha`,
    )
    .get(state, reason, JSON.stringify(failures), now(), runId);
  return row && { repo: row.repo as string, commit: row.commit_sha as string | null };
}

/** The newest judged commit passed: it is Last pass, and the failing period is over. */
export function applyFullPass(db: Db, repo: string, commit: string) {
  const at = now();
  db.prepare("UPDATE full_check_projects SET status_commit = ?, last_pass_commit = ?, last_pass_at = ? WHERE repo = ?")
    .run(commit, commit, at, repo);
  db.prepare("UPDATE full_check_periods SET closed_at = ? WHERE repo = ? AND closed_at IS NULL").run(at, repo);
}

/**
 * The newest judged commit failed. It opens a failing period if none is open, and returns the one that it opened, with
 * the commit that the failing range starts from.
 */
export function applyFullFailure(db: Db, repo: string, commit: string, runId: string) {
  db.prepare("UPDATE full_check_projects SET status_commit = ? WHERE repo = ?").run(commit, repo);
  const row = db
    .prepare(
      `INSERT INTO full_check_periods (period_id, repo, since_commit, since_at, from_commit, run_id)
       SELECT ?, repo, ?, ?, COALESCE(last_pass_commit, opted_in_commit), ? FROM full_check_projects WHERE repo = ?
       ON CONFLICT (repo) WHERE closed_at IS NULL DO NOTHING
       RETURNING period_id, from_commit`,
    )
    .get(randomUUID(), commit, now(), runId, repo);
  return row && { periodId: row.period_id as string, from: row.from_commit as string };
}

export function setPeriodRequest(db: Db, periodId: string, requestId: string) {
  db.prepare("UPDATE full_check_periods SET request_id = ? WHERE period_id = ?").run(requestId, periodId);
}

/** Whether the request is the repair draft of a failing period, open or closed. */
export function isRepairRequest(db: Db, requestId: string): boolean {
  return db.prepare("SELECT 1 FROM full_check_periods WHERE request_id = ?").get(requestId) !== undefined;
}

/** `homeCommit` is the approved commit of the project home that the merge landed under. */
export function setMerged(db: Db, orderId: string, commit: string | null, homeCommit: string | null = null) {
  transaction(db, () => {
    const at = now();
    const { repo, state } = orderById(db, orderId);
    db.prepare(
      `UPDATE orders SET state = 'merged', reason = NULL, owner_action = NULL, merged_commit = ?, landed_home_commit = ?,
         updated_at = ?
       WHERE order_id = ?`,
    ).run(commit, homeCommit, at, orderId);
    // With no commit nothing landed, so nothing is announced as merged.
    if (commit !== null && state !== "merged") addOutbox(db, "order.merged", { repo, id: orderId, state: "merged" });
    db.prepare("UPDATE full_check_landings SET landed_at = ? WHERE order_id = ? AND commit_sha = ? AND landed_at IS NULL")
      .run(at, orderId, commit);
    db.prepare(
      "UPDATE pending_runtime_updates SET landed_at = ? WHERE order_id = ? AND commit_sha = ? AND landed_at IS NULL",
    ).run(at, orderId, commit);
    // A merge that dies during the clean-up is started once more too.
    db.prepare("UPDATE merges SET restarted = 0 WHERE order_id = ?").run(orderId);
    // The roster counts how long the foreman has been deciding from this, which must not include the wait.
    db.prepare("UPDATE orders SET updated_at = ? WHERE order_id IN (SELECT order_id FROM order_dependencies WHERE depends_on = ?)")
      .run(at, orderId);
    // The merge ends the holds until this order, which are not marked released.
    const held = db
      .prepare(
        `SELECT order_id FROM holds JOIN orders USING (order_id)
         WHERE until = ? AND released_at IS NULL AND ${isUnfinished}`,
      )
      .all(orderId);
    for (const { order_id } of held) {
      db.prepare("UPDATE orders SET updated_at = ? WHERE order_id = ?").run(at, order_id!);
      queueResume(db, order_id as string);
    }
  });
}

/**
 * The patch of a project home that the order returns, if it is such an order. `patch` is what the owner is offered.
 * `proposed` and `tree` are the newest patch of a `reviewed` order and the tree that it gives.
 */
export function homePatchOf(db: Db, orderId: string) {
  const row = db
    .prepare("SELECT base_commit, patch_path, reviewed, proposed_path, tree FROM home_patches WHERE order_id = ?")
    .get(orderId);
  return row && {
    base: row.base_commit as string,
    patch: row.patch_path as string | null,
    reviewed: row.reviewed === 1,
    proposed: row.proposed_path as string | null,
    tree: row.tree as string | null,
  };
}

/** The finished patches of project homes, the oldest first. */
export function readyHomePatches(db: Db) {
  return db
    .prepare(
      `SELECT order_id AS orderId, repo, title, base_commit AS base, patch_path AS patch, ready_at AS readyAt, reviewed, tree
       FROM home_patches JOIN orders USING (order_id)
       WHERE state = 'merged' AND patch_path IS NOT NULL ORDER BY ready_at, order_id`,
    )
    .all()
    .map((row) => ({ ...row, reviewed: row.reviewed === 1 })) as unknown as {
      orderId: string; repo: string; title: string; base: string; patch: string; readyAt: string; reviewed: boolean;
      tree: string | null;
    }[];
}

/**
 * Whether every other task of the attempt's order asks for no more work. In an order whose patch is reviewed, a task of
 * `reviewRole` asks for none, because it reads what this attempt makes.
 */
export function isLastTask(db: Db, attemptId: string, reviewRole?: string): boolean {
  return !db
    .prepare(
      `SELECT 1 FROM tasks JOIN attempts this ON this.order_id = tasks.order_id AND this.task_id != tasks.task_id
       WHERE this.attempt_id = ? AND NOT ${isSettled}
       AND NOT (tasks.role IS ? AND EXISTS
         (SELECT 1 FROM home_patches WHERE home_patches.order_id = tasks.order_id AND reviewed = 1))`,
    )
    .get(attemptId, reviewRole ?? null);
}

/**
 * Passes the attempt that made the patch and ends its order as merged, in one step and with no commit. A task added
 * since the patch was made leaves the order open, for that task's attempt to make another.
 */
export function completeHomePatch(db: Db, attemptId: string, patchPath: string) {
  transaction(db, () => {
    if (isDropped(db, attemptId)) return;
    if (isLastTask(db, attemptId)) {
      const orderId = db.prepare("SELECT order_id FROM attempts WHERE attempt_id = ?").get(attemptId)!.order_id as string;
      db.prepare("UPDATE home_patches SET attempt_id = ?, patch_path = ?, ready_at = ? WHERE order_id = ?")
        .run(attemptId, patchPath, now(), orderId);
      setMerged(db, orderId, null);
    }
    end(db, attemptId, true);
  });
}

/**
 * Passes the attempt that made a patch for review, and leaves its order open. The patch replaces any earlier one, and
 * nothing is offered until a review approves it.
 */
export function proposeHomePatch(db: Db, attemptId: string, path: string, tree: string) {
  transaction(db, () => {
    if (isDropped(db, attemptId)) return;
    db.prepare(
      `UPDATE home_patches SET attempt_id = ?1, proposed_path = ?2, tree = ?3, patch_path = NULL, ready_at = NULL
       WHERE order_id = (SELECT order_id FROM attempts WHERE attempt_id = ?1)`,
    ).run(attemptId, path, tree);
    end(db, attemptId, true);
  });
}

/**
 * Passes the review that approved `change`, offers the proposed patch, and ends its order as merged, with no commit. It
 * refuses a change that is not the proposal. As in `completeHomePatch`, a task added meanwhile leaves the order open.
 */
export function approveHomePatch(db: Db, attemptId: string, change: string) {
  transaction(db, () => {
    if (isDropped(db, attemptId)) return;
    const { order_id: orderId, base_commit: base, tree } = db
      // `attempts` has a `base_commit` of its own.
      .prepare(
        `SELECT order_id, home_patches.base_commit, tree FROM home_patches JOIN attempts USING (order_id)
         WHERE attempts.attempt_id = ?`,
      )
      .get(attemptId)!;
    if (tree === null || change !== `home:${base}:${tree}`) {
      throw new Error(`the reviewed change ${change} is not the proposed patch of ${orderId}`);
    }
    db.prepare("UPDATE attempts SET reviewed_change = ? WHERE attempt_id = ?").run(change, attemptId);
    if (isLastTask(db, attemptId)) {
      db.prepare("UPDATE home_patches SET patch_path = proposed_path, ready_at = ? WHERE order_id = ?")
        .run(now(), orderId!);
      setMerged(db, orderId as string, null);
    }
    end(db, attemptId, true);
  });
}

/** What the memory page of a merged work order needs beyond `orderHistory`. */
export function mergeRecord(db: Db, orderId: string) {
  return transaction(db, () => {
    const order = db.prepare("SELECT merged_commit, updated_at FROM orders WHERE order_id = ?").get(orderId)!;
    return {
      commit: order.merged_commit as string,
      // Not the time of the page, so that a second run of the same merge gives the same page.
      mergedAt: order.updated_at as string,
      events: db
        .prepare("SELECT event_id, kind, payload FROM events WHERE order_id = ? ORDER BY rowid")
        .all(orderId)
        .map((row): Event => ({
          eventId: row.event_id as string,
          kind: row.kind as Event["kind"],
          payload: JSON.parse(row.payload as string),
        })),
    };
  });
}

/** A failed run: what it claimed is given back, so that the event can be asked again. */
export function failRun(db: Db, orderId: string, eventId: string, reason: string, step?: OwnerStep) {
  transaction(db, () => {
    const claimed = db.prepare("SELECT attempt_id, task_id FROM attempts WHERE event_id = ? AND result = 'running'").get(eventId);
    if (claimed) {
      db.prepare("UPDATE attempts SET result = 'not_started', event_id = NULL, summary = ?, ended_at = ? WHERE attempt_id = ?")
        .run(reason, now(), claimed.attempt_id!);
      addAttemptOutbox(db, claimed.attempt_id as string, "attempt.ended");
      setTaskState(db, claimed.task_id as string, "waiting");
    }
    db.prepare("UPDATE decisions SET voided = 1 WHERE event_id = ?").run(eventId);
    // Only a grant or spend refusal comes with a step of its own.
    block(db, orderId, reason,
      step ?? repairStep(orderId, "what stopped the foreman, such as the factory or the foreman's sign-in or allowance"),
      step ? "grant" : "foreman_run");
  });
}

/**
 * An open order with nothing running, no event waiting, and work or a failed merge left would stand still for ever. With
 * `review`, of a factory with a review stage, so would one that may not merge for want of an approval (ADR 0049), and
 * with `gate`, of a lane with an owner gate, one for want of the owner's (ADR 0083).
 */
export function blockIfIdle(db: Db, orderId: string, reason: string, review = false, gate = false): boolean {
  return transaction(db, () => {
    if (ownerHold(db, orderId)) return false;
    const unapproved = revisionRefusal(db, orderId, review) !== undefined ||
      (review && reviewRefusal(db, orderId) !== undefined) ||
      ownerGateRefusal(db, orderId, gate) !== undefined;
    const idle = db
      .prepare(
        `SELECT 1 FROM orders o WHERE order_id = ?1 AND state = 'open'
         AND NOT EXISTS (SELECT 1 FROM events WHERE order_id = ?1 AND settled_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM tasks WHERE order_id = ?1 AND state = 'running')
         AND NOT EXISTS (SELECT 1 FROM queued_starts WHERE order_id = ?1)
         AND (?2 OR NOT EXISTS (SELECT 1 FROM tasks WHERE order_id = ?1)
           OR EXISTS (SELECT 1 FROM tasks WHERE order_id = ?1 AND NOT ${isSettled})
           OR (SELECT kind FROM events WHERE order_id = ?1 ORDER BY rowid DESC LIMIT 1) = 'merge_failed')`,
      )
      .get(orderId, Number(unapproved));
    if (idle) block(db, orderId, reason, replyStep(orderId));
    return Boolean(idle);
  });
}

/**
 * Settles a handled event and blocks the order if that leaves it idle, in one step. A held order keeps the event, for
 * the wake after its release.
 */
export function settleUnlessHeld(
  db: Db,
  orderId: string,
  eventId: string,
  reason: string,
  { review, gate }: { review: boolean; gate: boolean },
): { held: true } | { held: false; blocked: boolean } {
  return transaction(db, () => {
    if (ownerHold(db, orderId)) return { held: true };
    settleEvent(db, eventId);
    return { held: false, blocked: blockIfIdle(db, orderId, reason, review, gate) };
  });
}

/** Adds a waiting task and returns its number. */
export function addTask(
  db: Db,
  orderId: string,
  task: { role: string; brief: string; checks: string[]; stage?: string },
): number {
  return transaction(db, () => {
    refuseCancelled(db, orderId);
    const n = Number(db.prepare("SELECT COALESCE(MAX(n), 0) + 1 AS n FROM tasks WHERE order_id = ?").get(orderId)!.n);
    const at = now();
    db.prepare(
      `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, stage, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?)`,
    ).run(`${orderId}#${n}`, orderId, n, task.role, task.brief, JSON.stringify(task.checks), task.stage ?? null, at, at);
    return n;
  });
}

/**
 * `addTask` for the foreman of a factory with a review stage (ADR 0049), where one event may be asked again. A request
 * that was already met gives the task that met it. `verifyRole` is the tester-fixer's: it works on the order that lands
 * a feature, and elsewhere only fixes a check that a merge failed.
 */
export function addReviewedTask(
  db: Db,
  orderId: string,
  task: { role: string; brief: string; checks: string[]; stage?: string },
  { reviewRole, verifyRole, eventId }: { reviewRole: string; verifyRole?: string; eventId: string },
): { n: number; role: string; added: boolean } | { refused: string } {
  return transaction(db, () => {
    const found = (row: Record<string, SQLOutputValue>) => ({ n: row.n as number, role: row.role as string, added: false });
    const add = () => ({ n: addTask(db, orderId, task), role: task.role, added: true });
    const landing = isLanding(db, orderId);
    const whole = oneOrderFeature(db, orderId);
    if (whole) {
      const refused = endingRefusal(db, orderId, task.role, whole, eventId);
      if (refused) return { refused };
      const unfinished = db
        .prepare(`SELECT n, role FROM tasks WHERE order_id = ? AND role = ? AND state != 'passed' AND NOT ${isSettled}`)
        .get(orderId, task.role);
      return unfinished && [whole.reviewer, whole.verifier].includes(task.role) ? found(unfinished) : add();
    }

    if (task.role === verifyRole) {
      const unfinished = db
        .prepare(`SELECT n, role FROM tasks WHERE order_id = ? AND role = ? AND NOT ${isSettled} ORDER BY n`)
        .get(orderId, task.role);
      if (unfinished) return found(unfinished);
      const kind = eventKind(db, eventId);
      if (landing) {
        if (kind === "merge_failed" || kind === "input" || kind === "revision") return add();
        return { refused: `another ${task.role} task needs a failed merge or the owner's word` };
      }
      const failure = db
        .prepare(
          `SELECT event_id, json_extract(payload, '$.cause') AS cause FROM events
           WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid DESC LIMIT 1`,
        )
        .get(orderId);
      if (failure?.cause === "check" && (kind === "input" || failure.event_id === eventId)) return add();
      return { refused: `the ${task.role} only fixes a check that the newest merge failed` };
    }
    if (landing) return { refused: `only the ${verifyRole ?? "verifier"} works on the order that lands a feature` };

    if (task.role !== reviewRole) {
      // Only a revision's event has `revisesAfter`, so for any other this finds nothing.
      const revised = db
        .prepare(
          `SELECT n, role FROM tasks WHERE order_id = ? AND role != ?
           AND n > (SELECT json_extract(payload, '$.revisesAfter') FROM events WHERE event_id = ?) ORDER BY n LIMIT 1`,
        )
        .get(orderId, reviewRole, eventId);
      if (revised) return found(revised);
      const fix = db
        .prepare(
          `SELECT later.n, later.role FROM attempts JOIN tasks reviewed USING (task_id, order_id)
           JOIN tasks later ON later.order_id = reviewed.order_id AND later.n > reviewed.n
           WHERE attempts.order_id = ? AND 'ended:' || attempt_id = ? AND reviewed_change IS NOT NULL
           AND outcome = 'changes_requested' AND later.role != ? ORDER BY later.n LIMIT 1`,
        )
        .get(orderId, eventId, reviewRole);
      return fix ? found(fix) : add();
    }

    if (openRevision(db, orderId)?.missing === "work") {
      return { refused: "the owner sent the change back, and a review needs a task that revised it" };
    }
    const tasks = db
      .prepare(`SELECT n, role, state, ${isSettled} AS settled FROM tasks WHERE order_id = ? ORDER BY n`)
      .all(orderId);
    const unfinishedReview = tasks.find((t) => t.role === reviewRole && t.state !== "passed");
    if (unfinishedReview) return found(unfinishedReview);
    if (!tasks.length) return { refused: "the work order has no task to review" };
    const unpassed = tasks.find((t) => !t.settled);
    if (unpassed) return { refused: `task ${unpassed.n} is ${unpassed.state}, and a review needs every task to have passed` };

    const covered = db
      .prepare(
        `SELECT 1 FROM attempts JOIN tasks USING (task_id, order_id)
         WHERE order_id = ? AND reviewed_change IS NOT NULL AND n = ?`,
      )
      .get(orderId, tasks.at(-1)!.n!);
    // The owner may want another reading, and a failed merge may have found the approval stale.
    const asksAgain = db
      .prepare(
        `SELECT 1 FROM events WHERE event_id = ?
         AND (${isOwnerInput} AND json_extract(payload, '$.answer') IS NULL
           OR kind = 'merge_failed' AND json_extract(payload, '$.cause') = 'review')`,
      )
      .get(eventId);
    if (covered && !asksAgain) {
      return { refused: "the latest review already read the newest task; add another review after another task" };
    }
    return add();
  });
}

/** The kind of an event, where a revision, and an input that is not the owner's word, are each a kind of their own. */
function eventKind(db: Db, eventId: string): string | undefined {
  const row = db.prepare("SELECT kind, json_extract(payload, '$.delegated') AS delegated FROM events WHERE event_id = ?")
    .get(eventId);
  if (!row) return undefined;
  if (row.delegated !== null) return "delegated";
  return isRevision(db, eventId) ? "revision" : (row.kind as string);
}

/** The order's completed reviews, oldest first, and how many asked for changes since the owner's last input. */
function reviewState(db: Db, orderId: string) {
  const reviews = db
    .prepare(
      `SELECT attempt_id AS attemptId, outcome, n FROM attempts JOIN tasks USING (task_id, order_id)
       WHERE order_id = ? AND reviewed_change IS NOT NULL ORDER BY attempts.rowid`,
    )
    .all(orderId)
    .map((row) => ({ attemptId: row.attemptId as string, outcome: row.outcome as string, task: row.n as number }));
  const { n } = db
    .prepare(
      `SELECT COUNT(*) AS n FROM events JOIN attempts ON events.event_id = 'ended:' || attempts.attempt_id
       WHERE events.order_id = ?1 AND reviewed_change IS NOT NULL AND attempts.outcome = 'changes_requested'
       AND events.rowid > COALESCE((SELECT MAX(rowid) FROM events WHERE order_id = ?1 AND ${isOwnerInput}), 0)`,
    )
    .get(orderId)!;
  return { reviews, rejections: Number(n) };
}

/** The rejection of an order, counted since the owner's last input, that blocks it (ADR 0049). */
export const REJECTIONS = 3;

/**
 * If the event ended a review that asked for changes once too often, blocks the order with its findings and settles the
 * event, and returns the reason. It is one step, so that a killed wake never asks the model about that event.
 */
export function blockRejected(db: Db, orderId: string, eventId: string): string | undefined {
  return transaction(db, () => {
    const review = db
      .prepare(
        `SELECT summary, findings, outcome FROM attempts WHERE order_id = ? AND 'ended:' || attempt_id = ?
         AND reviewed_change IS NOT NULL AND outcome != 'approve'`,
      )
      .get(orderId, eventId);
    const tooLarge = review?.outcome === TOO_LARGE;
    if (!review || (!tooLarge && reviewState(db, orderId).rejections < REJECTIONS)) return undefined;
    const why = tooLarge
      ? "the review says that its findings do not fit one task. Its findings"
      : `the review asked for changes ${REJECTIONS} times. Its latest findings`;
    const reason = `${why}:\n\n${shownSummary(review)}`;
    block(db, orderId, reason, replyStep(orderId));
    settleEvent(db, eventId);
    return reason;
  });
}

/**
 * Ends an attempt that was claimed but not launched, without spending a retry, and queues its start again for its event
 * in its old place, if the order is open and has no start queued. Says whether it ended it.
 */
export function putBack(db: Db, attemptId: string, reason: string, key: string | null): boolean {
  return transaction(db, () => {
    const row = db
      .prepare(
        `SELECT attempts.order_id, n, note, attempts.event_id, COALESCE(queued_at, started_at) AS queued_at, orders.state
         FROM attempts JOIN tasks USING (task_id) JOIN orders ON orders.order_id = attempts.order_id
         JOIN events ON events.event_id = attempts.event_id
         WHERE attempt_id = ? AND result = 'running' AND terminal IS NULL AND group_pid IS NULL`,
      )
      .get(attemptId);
    if (!row) return false;
    setNotStarted(db, attemptId, reason);
    // An event starts one attempt, so this one gives it up.
    db.prepare("UPDATE attempts SET event_id = NULL WHERE attempt_id = ?").run(attemptId);
    if (row.state === "open") {
      db.prepare(
        `INSERT INTO queued_starts (order_id, n, note, event_id, queued_at, allowance_key) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (order_id) DO NOTHING`,
      ).run(row.order_id!, row.n!, row.note!, row.event_id!, row.queued_at!, key);
    }
    return true;
  });
}

/**
 * Checks the allowance again before a claimed attempt is launched, and puts it back if it refuses. The attempt itself
 * does not count against slow. Returns why it refuses, also for an attempt that cannot be put back.
 */
export function recheckClaim(db: Db, attemptId: string, allowance: StartAllowance): string | undefined {
  return transaction(db, () => {
    const { order_id, task_id } = db.prepare("SELECT order_id, task_id FROM attempts WHERE attempt_id = ?").get(attemptId)!;
    const reason = allowanceRefusal(db, order_id as string, allowance, task_id as string);
    if (reason) putBack(db, attemptId, reason, allowance.key);
    return reason;
  });
}

/**
 * Claims an attempt of a task for an event, queues the start while every worker is busy, the order waits or is held, the
 * project waits for a release or the allowance refuses it, or says why not.
 */
export function claimTask(
  db: Db,
  claim: {
    orderId: string;
    n: number;
    note?: string;
    eventId: string;
    starterPid: number;
    attempts: number;
    workers: number;
    /** By role. */
    minutes: Record<string, number>;
    lastRunDir: (role: string) => number;
    runDir: (attemptId: string) => string;
    /** The claim is for the order's queued start, which therefore does not refuse it. */
    fromQueue?: boolean;
    /** By role. A role that is left out is unresolved. */
    allowance?: Record<string, StartAllowance>;
  },
): { attemptId: string } | { refused: string } | { queued: true; why?: string } {
  return transaction(db, () => {
    const order = orderById(db, claim.orderId);
    const refused = (reason: string) => ({ refused: reason });
    if (order.state !== "open") return refused(`the work order is ${order.state}`);
    if (db.prepare("SELECT 1 FROM attempts WHERE event_id = ?").get(claim.eventId))
      return refused("this event has already started an attempt");
    const running = db.prepare("SELECT n FROM tasks WHERE order_id = ? AND state = 'running'").get(claim.orderId);
    if (running) return refused(`task ${running.n} is running, and only one task of a work order runs at a time`);
    const task = db
      .prepare("SELECT task_id, role, state, retired_at FROM tasks WHERE order_id = ? AND n = ?")
      .get(claim.orderId, claim.n);
    if (!task) return refused(`there is no task ${claim.n}`);
    if (task.state !== "waiting" && task.state !== "failed") return refused(`task ${claim.n} is ${task.state}`);
    if (task.retired_at !== null) return refused(`task ${claim.n} is retired`);
    const role = task.role as string;
    if (!Object.hasOwn(claim.minutes, role)) return refused(`the factory has no role "${role}" any more`);
    const used = db
      .prepare(`SELECT COUNT(*) AS n FROM attempts WHERE task_id = ? AND ${isCharged}`)
      .get(task.task_id!)!;
    if (Number(used.n) >= claim.attempts) return refused(`task ${claim.n} has no attempts left`);
    const queued = db.prepare("SELECT n, queued_at FROM queued_starts WHERE order_id = ?").get(claim.orderId);
    // The foreman does what a refusal allows, so this one tells it to stop rather than block the order.
    if (queued && !claim.fromQueue) return refused(`task ${queued.n} already waits for a free worker and starts by itself. Stop now.`);
    const busy = db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE state = 'running'").get()!;
    const allowance = claim.allowance?.[role];
    const wait = runtimeWait(db, order.repo);
    const why = wait ? waitMessage(wait) : allowanceRefusal(db, claim.orderId, allowance);
    if (why || Number(busy.n) >= claim.workers || waitsFor(db, claim.orderId).length || ownerHold(db, claim.orderId)) {
      db.prepare(
        `INSERT INTO queued_starts (order_id, n, note, event_id, queued_at, allowance_key) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (order_id) DO UPDATE SET allowance_key = excluded.allowance_key`,
      ).run(claim.orderId, claim.n, claim.note ?? null, claim.eventId, now(), allowance?.key ?? null);
      dropResume(db, task.task_id as string);
      return why ? { queued: true, why } : { queued: true };
    }

    const { attemptId } = insertAttempt(db, {
      orderId: claim.orderId,
      taskId: task.task_id as string,
      slug: order.slug,
      role,
      eventId: claim.eventId,
      note: claim.note,
      minutes: claim.minutes[role]!,
      lastRunDir: claim.lastRunDir(role),
      runDir: claim.runDir,
      starterPid: claim.starterPid,
      at: now(),
      queuedAt: queued?.queued_at as string | undefined,
    });
    db.prepare("DELETE FROM queued_starts WHERE order_id = ?").run(claim.orderId);
    return { attemptId };
  });
}

const queuedTasks = `queued_starts JOIN orders USING (order_id) JOIN tasks USING (order_id, n)`;
const startable = `orders.state = 'open' AND tasks.state IN ('waiting', 'failed') AND tasks.retired_at IS NULL`;

/** The order's queued start, with the event that asked. One that can no longer start is dropped. */
export function queuedStart(db: Db, orderId: string): { n: number; note: string | undefined; event: Event } | undefined {
  return transaction(db, () => {
    const row = db
      .prepare(
        `SELECT n, note, event_id, events.kind, events.payload FROM ${queuedTasks} JOIN events USING (order_id, event_id)
         WHERE order_id = ? AND ${startable}`,
      )
      .get(orderId);
    if (!row) {
      // Its task runs until the stop is settled, and can start after that.
      if (db.prepare(`SELECT 1 FROM attempts WHERE order_id = ? AND ${isPendingStop}`).get(orderId)) return undefined;
      db.prepare("DELETE FROM queued_starts WHERE order_id = ?").run(orderId);
      return undefined;
    }
    return {
      n: row.n as number,
      note: (row.note as string | null) ?? undefined,
      event: { eventId: row.event_id as string, kind: row.kind as Event["kind"], payload: JSON.parse(row.payload as string) },
    };
  });
}

export interface QueuedCandidate {
  orderId: string;
  slug: string;
  repo: string;
  factory: string;
  taskId: string;
  role: string;
  /** As the last claim resolved it, so it may be NULL or stale. */
  key: string | null;
  homeCommit: string | null;
}

/**
 * Every queued start that nothing but the allowance and the free workers may keep from starting, the one that has waited
 * longest first.
 */
export function queuedCandidates(db: Db): QueuedCandidate[] {
  return db
    .prepare(
      `SELECT orders.order_id AS orderId, slug, repo, factory, task_id AS taskId, role, allowance_key AS key,
         home_commit AS homeCommit
       FROM ${queuedTasks} WHERE ${startable} AND NOT ${isWaiting} AND NOT ${isHeld} AND lead_pid IS NULL
       AND NOT EXISTS (SELECT 1 FROM tasks other WHERE other.order_id = orders.order_id AND other.state = 'running')
       ORDER BY queued_at, queued_starts.rowid`,
    )
    .all()
    .map((row) => ({ ...row }) as unknown as QueuedCandidate);
}

/** The factory of each running task. */
export function runningFactories(db: Db): string[] {
  return db
    .prepare("SELECT factory FROM tasks JOIN orders USING (order_id) WHERE tasks.state = 'running'")
    .all()
    .map((row) => row.factory as string);
}

/** The attempt that this event claimed, if no wrapper has been heard from. */
export function unstartedAttempt(db: Db, eventId: string) {
  const row = db
    .prepare(
      `SELECT attempt_id, attempts.order_id, n, role, stage, brief, checks, note, run_dir, started_at, attempts.task_id
       FROM attempts JOIN tasks USING (task_id)
       WHERE event_id = ? AND terminal IS NULL AND result = 'running'`,
    )
    .get(eventId);
  if (!row) return undefined;
  const previous = db
    .prepare(
      `SELECT attempt_id FROM attempts WHERE task_id = ? AND attempt_id != ? AND ${isCharged}
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(row.task_id!, row.attempt_id!);
  // The files of one run share its log, which the brief shows once.
  const failedChecks = db
    .prepare(
      `SELECT group_concat(name, ', ' ORDER BY rowid) AS name, log_path FROM proofs WHERE attempt_id = ? AND NOT passed
       GROUP BY log_path ORDER BY MIN(rowid)`,
    )
    .all(previous?.attempt_id ?? "")
    .map((proof) => ({ name: proof.name as string, logPath: proof.log_path as string }));
  // The last review before this task, so that a retry after a later review still gets what the task is to fix.
  const review = db
    .prepare(
      `SELECT outcome, summary, findings, run_dir FROM attempts JOIN tasks USING (task_id, order_id)
       WHERE order_id = ? AND reviewed_change IS NOT NULL AND n < ? ORDER BY attempts.rowid DESC LIMIT 1`,
    )
    .get(row.order_id!, row.n!);
  const asked = review?.outcome === "changes_requested" ? review : undefined;
  return {
    findings: (asked && shownSummary(asked)) as string | undefined,
    findingsRunDir: asked?.run_dir as string | undefined,
    attemptId: row.attempt_id as string,
    role: row.role as string,
    stage: row.stage as string | null,
    brief: row.brief as string,
    checks: JSON.parse(row.checks as string) as string[],
    note: row.note as string | null,
    runDir: row.run_dir as string,
    startedAt: row.started_at as string,
    failedChecks,
  };
}

export function setStarter(db: Db, attemptId: string) {
  db.prepare("UPDATE attempts SET starter_pid = ? WHERE attempt_id = ?").run(process.pid, attemptId);
}

/** What the foreman is told about a work order. */
export function orderHistory(db: Db, orderId: string, { gate = false } = {}) {
  return transaction(db, () => {
    const first = db
      .prepare("SELECT event_id, payload, created_at FROM events WHERE order_id = ? AND kind = 'input' ORDER BY rowid LIMIT 1")
      .get(orderId);
    const input = first
      ? (JSON.parse(first.payload as string) as { direct?: boolean; provenance?: Provenance })
      : undefined;
    // A handed-in request is never updated again, so this is when it was handed in.
    const request = db
      .prepare(
        `SELECT origin, updated_at AS at, requests.lane FROM request_orders JOIN requests USING (request_id)
         WHERE order_id = ?`,
      )
      .get(orderId);
    const attempts = db
      .prepare(
        `SELECT attempt_id, task_id, result, outcome, summary, findings, head_commit, ${isCharged} AS charged
         FROM attempts WHERE order_id = ? ORDER BY rowid`,
      )
      .all(orderId);
    const commit = attempts.findLast((attempt) => attempt.head_commit)?.head_commit as string | undefined;
    return {
      order: orderById(db, orderId),
      firstInput: first?.event_id as string | undefined,
      direct: Boolean(input?.direct),
      provenance: input?.provenance,
      createdAt: first?.created_at as string | undefined,
      request: request && ({ ...request } as { origin: Request["origin"]; at: string; lane: string | null }),
      tasks: db
        .prepare(
          `SELECT task_id, n, role, stage, state, brief, retired_by, retired_at, retired_reason FROM tasks
           WHERE order_id = ? ORDER BY n`,
        )
        .all(orderId)
        .map((task) => ({
          n: task.n as number,
          role: task.role as string,
          stage: task.stage as string | null,
          state: task.state as string,
          retired: task.retired_at === null
            ? null
            : { by: task.retired_by as string, at: task.retired_at as string, reason: task.retired_reason as string },
          brief: task.brief as string,
          used: attempts.filter((a) => a.task_id === task.task_id && a.charged).length,
          attempts: attempts
            .filter((a) => a.task_id === task.task_id)
            .map((a) => ({
              attemptId: a.attempt_id as string,
              result: a.result as string,
              outcome: a.outcome as string | null,
              summary: shownSummary(a),
            })),
        })),
      newestAttempt: attempts.at(-1)?.attempt_id as string | undefined,
      ...reviewState(db, orderId),
      revision: openRevision(db, orderId),
      approvalCounts: !openRevision(db, orderId) && !reviewRefusal(db, orderId),
      ungated: ownerGateRefusal(db, orderId, gate) ?? revisionRefusal(db, orderId, true),
      landing: isLanding(db, orderId),
      verifier: oneOrderFeature(db, orderId)?.verifier,
      commit,
      proofs: db
        .prepare("SELECT name, passed FROM proofs WHERE order_id = ? AND commit_sha = ? ORDER BY rowid")
        .all(orderId, commit ?? "")
        .map((proof) => ({ name: proof.name as string, passed: Boolean(proof.passed) })),
    };
  });
}

export interface Request {
  requestId: string;
  repo: string;
  text: string;
  state: "running" | "asked" | "drafted" | "failed" | "handed_in" | "discarded";
  origin: "owner" | "external";
  /** The curator takes the eligible defaults of its questions (ADR 0097). */
  assumeDefaults: boolean;
}

export interface RequestRow extends Request {
  reason: string | null;
  /** Set at hand-in; null before it, and for the implicit route. */
  lane: string | null;
  runnerPid: number;
  createdAt: string;
  updatedAt: string;
  entries: { kind: "questions" | "answer" | "order" | "feature"; at: string; [field: string]: unknown }[];
}

/** Inserts a running request and returns its id. */
export function createRequest(
  db: Db,
  request: { repo: string; text: string; origin?: Request["origin"]; assumeDefaults?: boolean; requestId?: string },
): string {
  const requestId = request.requestId ?? randomUUID();
  const at = now();
  db.prepare(
    `INSERT INTO requests (request_id, repo, text, origin, assume_defaults, state, runner_pid, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)`,
  ).run(
    requestId, request.repo, request.text, request.origin ?? "owner", request.assumeDefaults ? 1 : 0, process.pid, at, at,
  );
  return requestId;
}

export function hasRequest(db: Db, requestId: string): boolean {
  return db.prepare("SELECT 1 FROM requests WHERE request_id = ?").get(requestId) !== undefined;
}

export function requestById(db: Db, requestId: string): Request {
  const row = db
    .prepare(
      `SELECT request_id AS requestId, repo, text, state, origin, assume_defaults AS assumeDefaults
       FROM requests WHERE request_id = ?`,
    )
    .get(requestId);
  if (!row) throw new Error(`no request ${requestId}`);
  return { ...row, assumeDefaults: Boolean(row.assumeDefaults) } as unknown as Request;
}

/** The defaults that the curator has taken for a request. They are no part of its row or its revision. */
export function takenDefaults(db: Db, requestId: string): TakenDefault[] {
  const row = db.prepare("SELECT taken_defaults FROM requests WHERE request_id = ?").get(requestId);
  if (!row) throw new Error(`no request ${requestId}`);
  return JSON.parse(row.taken_defaults as string);
}

export function storeTakenDefaults(db: Db, requestId: string, taken: TakenDefault[]): void {
  db.prepare("UPDATE requests SET taken_defaults = ? WHERE request_id = ?").run(JSON.stringify(taken), requestId);
}

/** An answer that the owner did not write: under a grant, or confirmed by them. Exactly one of the two ids is set. */
export interface DelegatedAnswer {
  grantId?: string;
  confirmationId?: string;
  operationId: string;
  questions?: { question: string; options: string[]; chosen: string }[];
  justification?: string;
  /** A note that only starts a failed run again, which answers and decides nothing. */
  retry?: true;
}

/**
 * Stores an answer, the owner's unless `delegated` says whose, and makes the request running again with this process as
 * its runner.
 */
export function addAnswer(db: Db, requestId: string, text: string, delegated?: DelegatedAnswer) {
  transaction(db, () => {
    const { state } = requestById(db, requestId);
    if (state !== "asked" && state !== "drafted" && state !== "failed") throw new Error(`request ${requestId} is ${state}`);
    const at = now();
    db.prepare(
      `UPDATE requests SET state = 'running', reason = NULL, runner_pid = ?, runner_started = NULL, updated_at = ?
       WHERE request_id = ?`,
    ).run(process.pid, at, requestId);
    db.prepare("INSERT INTO request_entries (request_id, kind, body, at) VALUES (?, 'answer', ?, ?)").run(
      requestId, JSON.stringify({ text, delegated }), at);
  });
}

/** Stores what a run ended with. A request that is no longer running is left as it is. */
export function finishRequest(db: Db, requestId: string, result: CuratorResult) {
  const { kind, ...body } = result;
  transaction(db, () => {
    const at = now();
    const state = kind === "questions" ? "asked" : "drafted";
    const { changes } = db
      .prepare("UPDATE requests SET state = ?, updated_at = ? WHERE request_id = ? AND state = 'running'")
      .run(state, at, requestId);
    if (!changes) return;
    addOutbox(db, `request.${state}`, { repo: requestById(db, requestId).repo, id: requestId, state });
    db.prepare("INSERT INTO request_entries (request_id, kind, body, at) VALUES (?, ?, ?, ?)").run(
      requestId, kind, JSON.stringify(body), at);
  });
}

/** `started` is the start time of `pid`, where it is known. */
export function setRunner(db: Db, requestId: string, pid: number, started?: string) {
  db.prepare("UPDATE requests SET runner_pid = ?, runner_started = ? WHERE request_id = ?")
    .run(pid, started ?? null, requestId);
}

/** With `runnerPid`, only while that process is still the runner: one found dead may have handed the request on. */
export function failRequest(db: Db, requestId: string, reason: string, runnerPid?: number) {
  transaction(db, () => {
    const { changes } = db
      .prepare(
        `UPDATE requests SET state = 'failed', reason = ?1, updated_at = ?2
         WHERE request_id = ?3 AND state = 'running' AND (?4 IS NULL OR runner_pid = ?4)`,
      )
      .run(reason, now(), requestId, runnerPid ?? null);
    if (changes) addOutbox(db, "request.failed", { repo: requestById(db, requestId).repo, id: requestId, state: "failed" });
  });
}

/**
 * Ends a request that was not handed in. Its record stays. Returns the process group of its runner, unless that is this
 * process. One without a start time is never signalled, so it is returned only for a request that was running, whose
 * curator may still run.
 */
export function discardRequest(db: Db, requestId: string): Pick<Ticket, "group" | "groupStarted"> | undefined {
  return transaction(db, () => {
    const { state } = requestById(db, requestId);
    if (state === "handed_in") {
      const orders = db.prepare(
        `SELECT order_id FROM request_orders WHERE request_id = ?1
         UNION SELECT order_id FROM one_order_features WHERE request_id = ?1
         UNION SELECT landing_order_id FROM features WHERE request_id = ?1 AND landing_order_id IS NOT NULL
         UNION SELECT order_id FROM feature_slices WHERE feature_id = ?1`,
      ).all(requestId).map((row) => row.order_id as string);
      throw new Error(orders.length
        ? `request ${requestId} is handed_in. Cancel its work orders with \`churn cancel <order id>\`: ${orders.join(", ")}`
        : `request ${requestId} is handed_in, and no record links it to its work orders. Find them with \`churn roster\``);
    }
    if (state === "discarded") throw new Error(`request ${requestId} is discarded`);
    const { pid, started } = db
      .prepare("SELECT runner_pid AS pid, runner_started AS started FROM requests WHERE request_id = ?")
      .get(requestId) as { pid: number; started: string | null };
    db.prepare("UPDATE requests SET state = 'discarded', updated_at = ? WHERE request_id = ?").run(now(), requestId);
    dropSupervised(db, requestId);
    staleIntents(db, requestId, null);
    stalePackets(db, requestId, null);
    if (pid === process.pid || (started === null && state !== "running")) return;
    return { group: pid, groupStarted: started };
  });
}

/** A request's entries, in the order they were stored. */
export function requestEntries(db: Db, requestId: string): RequestRow["entries"] {
  return db
    .prepare("SELECT kind, body, at FROM request_entries WHERE request_id = ? ORDER BY rowid")
    .all(requestId)
    .map(({ kind, body, at }) => (
      { kind: kind as RequestRow["entries"][number]["kind"], ...JSON.parse(body as string), at: at as string }
    ));
}

/**
 * The lane edit that the order was handed in to make, from the newest work order draft of its request. Nothing that a
 * worker can write, such as its branch or its report, says that an order makes one.
 */
export function laneDefinitionOf(db: Db, orderId: string): LaneDefinitionDraft | undefined {
  const row = db
    .prepare(
      `SELECT body FROM request_orders JOIN request_entries USING (request_id)
       WHERE order_id = ? AND kind = 'order' ORDER BY request_entries.rowid DESC LIMIT 1`,
    )
    .get(orderId);
  return row && (JSON.parse(row.body as string) as { order: OrderDraft }).order.lane_definition;
}

/**
 * Names what the owner sees of a request that waits for them, for `--if-current`. A request that is running or handed
 * in has none.
 */
export function requestRevision({ repo, requestId, state, reason, updatedAt, entries }: RequestRow): string | undefined {
  if (state !== "asked" && state !== "drafted" && state !== "failed") return;
  const seen = JSON.stringify([canonical(repo), requestId, state, reason, updatedAt, entries]);
  return createHash("sha256").update(seen).digest("hex");
}

const isMoved = (column: string) =>`${column} IN (SELECT value FROM json_each(?1))`;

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

export function reservationById(db: Db, launchId: string): Reservation | undefined {
  const row = db.prepare("SELECT * FROM reservations WHERE launch_id = ?").get(launchId);
  return row && {
    launchId,
    repo: row.repo as string,
    grantId: row.grant_id as string,
    subjectId: row.subject_id as string,
    kind: row.kind as Reservation["kind"],
    worst: row.worst as number,
    spent: row.spent as number | null,
    state: row.state as Reservation["state"],
  };
}

export function insertReservation(db: Db, reservation: Reservation): void {
  const { launchId, repo, grantId, subjectId, kind, worst, spent, state } = reservation;
  db.prepare(
    `INSERT INTO reservations (launch_id, repo, grant_id, subject_id, kind, worst, spent, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(launchId, repo, grantId, subjectId, kind, worst, spent, state, now());
}

/** Only a held reservation is settled, so a cost is recorded once. */
export function settleReservation(db: Db, launchId: string, spent: number): void {
  db.prepare("UPDATE reservations SET state = 'settled', spent = ?, settled_at = ? WHERE launch_id = ? AND state = 'held'")
    .run(spent, now(), launchId);
}

/** What the settled launches of a grant cost, and what is held for the others. */
export function reservedBy(db: Db, grantId: string): { spent: number; held: number } {
  const row = db
    .prepare(
      `SELECT coalesce(sum(spent) FILTER (WHERE state = 'settled'), 0) AS spent,
         coalesce(sum(worst) FILTER (WHERE state = 'held'), 0) AS held
       FROM reservations WHERE grant_id = ?`,
    )
    .get(grantId)!;
  return { spent: row.spent as number, held: row.held as number };
}

const grantOf = (row: Record<string, SQLOutputValue>): Grant => ({
  grantId: row.grant_id as string,
  repo: row.repo as string,
  level: row.level as Grant["level"],
  session: row.session as string | null,
  requestId: row.request_id as string | null,
  side: row.side as Grant["side"],
  account: row.account as string,
  route: row.route as string,
  outcome: row.outcome as string | null,
  criteria: JSON.parse(row.criteria as string),
  scope: JSON.parse(row.scope as string),
  actions: JSON.parse(row.actions as string),
  choices: JSON.parse(row.choices as string),
  limits: JSON.parse(row.limits as string),
  state: row.state as Grant["state"],
  version: row.version as number,
  expiresAt: row.expires_at as string,
  createdAt: row.created_at as string,
  updatedAt: row.updated_at as string,
});

export function insertGrant(db: Db, grant: Grant): void {
  db.prepare(
    `INSERT INTO grants (grant_id, repo, level, session, request_id, side, account, route, outcome, criteria, scope, actions,
       choices, limits, state, version, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    grant.grantId, grant.repo, grant.level, grant.session, grant.requestId, grant.side, grant.account, grant.route,
    grant.outcome, JSON.stringify(grant.criteria), JSON.stringify(grant.scope), JSON.stringify(grant.actions),
    JSON.stringify(grant.choices), JSON.stringify(grant.limits), grant.state, grant.version, grant.expiresAt,
    grant.createdAt, grant.updatedAt);
}

export function grantById(db: Db, grantId: string): Grant | undefined {
  const row = db.prepare("SELECT * FROM grants WHERE grant_id = ?").get(grantId);
  return row && grantOf(row);
}

/** The newest bound of each level that is not revoked: the project's, and the session's when one is named. */
export function boundGrants(db: Db, repo: string, session: string | undefined): Grant[] {
  const newest = (level: string, of: string | null) => db
    .prepare(
      `SELECT * FROM grants WHERE repo = ? AND level = ? AND session IS ? AND state != 'revoked'
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(repo, level, of);
  const rows = [newest("project", null), ...(session === undefined ? [] : [newest("session", session)])];
  return rows.filter((row) => row !== undefined).map(grantOf);
}

/** Writes what of a grant can change. */
export function updateGrant(db: Db, grant: Grant): void {
  db.prepare("UPDATE grants SET state = ?, version = ?, limits = ?, expires_at = ?, updated_at = ? WHERE grant_id = ?")
    .run(grant.state, grant.version, JSON.stringify(grant.limits), grant.expiresAt, grant.updatedAt, grant.grantId);
}

/** A row of the audit of operations: ids, codes and hashes, and what the effect returned. */
export interface StoredOperation {
  id: string;
  repo: string;
  grantId: string | null;
  confirmationId: string | null;
  actor: string;
  model: string | null;
  action: string;
  target: string;
  revision: string | null;
  inputHash: string;
  outcome: "committed" | "refused";
  result: unknown;
}

export function operationById(db: Db, repo: string, id: string): StoredOperation | undefined {
  const row = db.prepare("SELECT * FROM operations WHERE repo = ? AND operation_id = ?").get(repo, id);
  return row && {
    id,
    repo,
    grantId: row.grant_id as string | null,
    confirmationId: row.confirmation_id as string | null,
    actor: row.actor as string,
    model: row.model as string | null,
    action: row.action as string,
    target: row.target as string,
    revision: row.revision as string | null,
    inputHash: row.input_hash as string,
    outcome: row.outcome as StoredOperation["outcome"],
    result: JSON.parse(row.result as string),
  };
}

export function insertOperation(db: Db, operation: StoredOperation): void {
  const { id, repo, grantId, confirmationId, actor, model, action, target, revision, inputHash, outcome, result } = operation;
  db.prepare(
    `INSERT INTO operations (operation_id, repo, grant_id, confirmation_id, actor, model, action, target, revision,
       input_hash, outcome, result, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, repo, grantId, confirmationId, actor, model, action, target, revision, inputHash, outcome,
    JSON.stringify(result ?? null), now());
}

export function insertConfirmation(db: Db, confirmation: Confirmation): void {
  const { confirmationId, repo, action, target, revision, inputHash, side, account, route, expiresAt } = confirmation;
  db.prepare(
    `INSERT INTO confirmations (confirmation_id, repo, action, target, revision, input_hash, side, account, route, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(confirmationId, repo, action, target, revision ?? "", inputHash, side, account, route, expiresAt);
}

export function confirmationById(db: Db, confirmationId: string): (Confirmation & { used: boolean }) | undefined {
  const row = db.prepare("SELECT * FROM confirmations WHERE confirmation_id = ?").get(confirmationId);
  return row && {
    confirmationId,
    repo: row.repo as string,
    action: row.action as string,
    target: row.target as string,
    // The column takes no NULL, and no revision is empty.
    revision: (row.revision as string) || null,
    inputHash: row.input_hash as string,
    side: row.side as Confirmation["side"],
    account: row.account as string,
    route: row.route as string,
    expiresAt: row.expires_at as string,
    used: row.used_at !== null,
  };
}

export function useConfirmation(db: Db, confirmationId: string, at: Date): void {
  db.prepare("UPDATE confirmations SET used_at = ? WHERE confirmation_id = ?").run(at.toISOString(), confirmationId);
}

export function orderRevision(db: Db, orderId: string): string | undefined {
  const row = db.prepare("SELECT state, reason, updated_at FROM orders WHERE order_id = ?").get(orderId);
  if (!row) return;
  const event = db.prepare("SELECT event_id FROM events WHERE order_id = ? ORDER BY rowid DESC LIMIT 1").get(orderId);
  const seen = JSON.stringify([orderId, row.state, row.reason, row.updated_at, event?.event_id ?? null]);
  return createHash("sha256").update(seen).digest("hex");
}

/** The work order or request that an operation names, or nothing for one that does not exist yet. */
export function targetOf(db: Db, id: string): { repo: string; revision?: string; requestId?: string } | undefined {
  const order = db.prepare("SELECT repo FROM orders WHERE order_id = ?").get(id);
  if (order) {
    const made = db.prepare("SELECT request_id FROM request_orders WHERE order_id = ?").get(id);
    return { repo: order.repo as string, revision: orderRevision(db, id), requestId: made?.request_id as string | undefined };
  }
  const request = requestRows(db).find((row) => row.requestId === id);
  return request && { repo: request.repo, revision: requestRevision(request), requestId: id };
}

/** A request or work order that was delegated under a grant. */
export interface DelegatedWork {
  subjectId: string;
  repo: string;
  kind: "request" | "order";
  grantId: string;
  scope: Scope;
}

export function workOf(db: Db, subjectId: string): DelegatedWork | undefined {
  const row = db.prepare("SELECT * FROM delegated_work WHERE subject_id = ? AND released_at IS NULL").get(subjectId);
  return row && {
    subjectId,
    repo: row.repo as string,
    kind: row.kind as DelegatedWork["kind"],
    grantId: row.grant_id as string,
    scope: JSON.parse(row.scope as string),
  };
}

/** A subject has one unreleased link, so one under another grant is refused. */
export function linkWork(db: Db, { subjectId, repo, kind, grantId, scope }: DelegatedWork): void {
  transaction(db, () => {
    const linked = workOf(db, subjectId);
    if (linked && linked.grantId !== grantId) throw new Error(`${subjectId} is already delegated under another grant`);
    db.prepare(
      `INSERT INTO delegated_work (subject_id, repo, kind, grant_id, scope) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (subject_id, grant_id) DO UPDATE SET scope = excluded.scope, released_at = NULL`,
    ).run(subjectId, repo, kind, grantId, JSON.stringify(scope));
  });
}

export function supervisionCursor(db: Db, repo: string): number {
  return (db.prepare("SELECT cursor FROM supervision WHERE repo = ?").get(repo)?.cursor as number | undefined) ?? 0;
}

export function setSupervisionCursor(db: Db, repo: string, cursor: number): void {
  db.prepare("INSERT INTO supervision (repo, cursor) VALUES (?, ?) ON CONFLICT (repo) DO UPDATE SET cursor = excluded.cursor")
    .run(repo, cursor);
}

/** The delegated work of a repository that the owner has not taken back. */
export function delegatedSubjects(db: Db, repo: string): DelegatedWork[] {
  return db
    .prepare("SELECT subject_id FROM delegated_work WHERE repo = ? AND released_at IS NULL ORDER BY rowid")
    .all(repo)
    .map(({ subject_id }) => workOf(db, subject_id as string)!);
}

export interface Supervised {
  subjectId: string;
  repo: string;
  grantId: string;
  state: string;
  stateKey: string;
  since: string;
  due: string | null;
}

export function supervisedRows(db: Db, repo: string): Supervised[] {
  return db
    .prepare(
      `SELECT subject_id AS subjectId, repo, grant_id AS grantId, state, state_key AS stateKey, since, due
       FROM supervised WHERE repo = ? ORDER BY rowid`,
    )
    .all(repo)
    .map((row) => ({ ...row }) as unknown as Supervised);
}

export function storeSupervised(db: Db, { subjectId, repo, grantId, state, stateKey, since, due }: Supervised): void {
  db.prepare(
    `INSERT INTO supervised (subject_id, repo, grant_id, state, state_key, since, due) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (subject_id) DO UPDATE SET repo = excluded.repo, grant_id = excluded.grant_id, state = excluded.state,
       state_key = excluded.state_key, since = excluded.since, due = excluded.due`,
  ).run(subjectId, repo, grantId, state, stateKey, since, due);
}

export function dropSupervised(db: Db, subjectId: string): void {
  db.prepare("DELETE FROM supervised WHERE subject_id = ?").run(subjectId);
}

/**
 * What is pending of a subject and is not about `stateKey` is of a state that has passed. One whose operation is
 * committed changed the state itself, and stays until its start is made.
 */
export function staleIntents(db: Db, subjectId: string, stateKey: string | null): void {
  db.prepare(
    `UPDATE intents SET state = 'stale' WHERE subject_id = ? AND state = 'pending' AND state_key IS NOT ?
     AND NOT EXISTS (SELECT 1 FROM operations WHERE operation_id = intents.id AND outcome = 'committed')`,
  ).run(subjectId, stateKey);
}

/** One intent for a subject's state and kind. A stale one is pending again when its state is back. */
export function addIntent(
  db: Db,
  intent: { repo: string; subjectId: string; stateKey: string; kind: string; at: string },
): void {
  db.prepare(
    `INSERT INTO intents (id, repo, subject_id, state_key, kind, state, at) VALUES (?, ?, ?, ?, ?, 'pending', ?)
     ON CONFLICT (subject_id, state_key, kind) DO UPDATE SET state = 'pending', at = excluded.at WHERE intents.state = 'stale'`,
  ).run(randomUUID(), intent.repo, intent.subjectId, intent.stateKey, intent.kind, intent.at);
}

/** The recorded facts of a delegated work order, none of them read from its text. */
export function orderFacts(db: Db, orderId: string) {
  const row = db
    .prepare("SELECT order_id, state, reason, owner_action, merged_commit, updated_at FROM orders WHERE order_id = ?")
    .get(orderId);
  if (!row) return;
  const lastAt = db
    .prepare(
      `SELECT max(at) AS at FROM (
         SELECT created_at AS at FROM events WHERE order_id = ?1
         UNION ALL SELECT coalesce(ended_at, started_at) FROM attempts WHERE order_id = ?1)`,
    )
    .get(orderId)!.at as string | null;
  const running = db
    .prepare("SELECT role FROM tasks WHERE order_id = ? AND state = 'running' AND retired_at IS NULL ORDER BY n")
    .get(orderId);
  return {
    state: row.state as Order["state"],
    commit: row.merged_commit as string | null,
    action: ownerStep(row)?.action.kind ?? null,
    held: Boolean(ownerHold(db, orderId)),
    merging: Boolean(mergeUnderWay(db, orderId)),
    runningRole: (running?.role as string | undefined) ?? null,
    foreman: Boolean(foremanRun(db, orderId)),
    queued: Boolean(db.prepare("SELECT 1 FROM queued_starts WHERE order_id = ?").get(orderId)),
    waiting: waitsFor(db, orderId).length > 0,
    unhandled: Boolean(nextEvent(db, orderId)),
    lastAt: lastAt !== null && lastAt > (row.updated_at as string) ? lastAt : (row.updated_at as string),
  };
}

export interface Intent {
  id: string;
  repo: string;
  subjectId: string;
  stateKey: string;
  kind: string;
  state: "pending" | "done" | "stale" | "refused";
}

export function intentById(db: Db, id: string): Intent | undefined {
  const row = db
    .prepare("SELECT id, repo, subject_id AS subjectId, state_key AS stateKey, kind, state FROM intents WHERE id = ?")
    .get(id);
  return row && ({ ...row } as unknown as Intent);
}

export function setIntent(db: Db, id: string, state: Intent["state"]): void {
  db.prepare("UPDATE intents SET state = ? WHERE id = ?").run(state, id);
}

export interface StoredPacket {
  id: string;
  repo: string;
  grantId: string;
  subjectId: string;
  stateKey: string;
  body: unknown;
  state: "open" | "resolved" | "stale";
  resolution: string | null;
}

/**
 * What was refused for one of these reasons is pending again, and its open packets are out of date. A project or session
 * bound narrows every grant of the repository, so it revives the work of all.
 */
export function reviveIntents(db: Db, { repo, level, grantId }: Grant, codes: string[]): void {
  const stopped = `state = 'open' AND repo = ?1 AND (?2 IS NULL OR grant_id = ?2)
    AND json_extract(body, '$.why.code') IN (SELECT value FROM json_each(?3))`;
  const of = [repo, level === "outcome" ? grantId : null, JSON.stringify(codes)];
  db.prepare(
    `UPDATE intents SET state = 'pending' WHERE state = 'refused'
     AND (subject_id, state_key) IN (SELECT subject_id, state_key FROM packets WHERE ${stopped})`,
  ).run(...of);
  db.prepare(`UPDATE packets SET state = 'stale', resolved_at = ?4 WHERE ${stopped}`).run(...of, now());
}

/**
 * One packet for a subject's state: a second one of the same is not stored, unless the first is out of date. It then has
 * a new id, so that the owner is told of it again.
 */
export function addPacket(
  db: Db,
  packet: { repo: string; grantId: string; subjectId: string; stateKey: string; body: unknown },
): void {
  db.prepare(
    `INSERT INTO packets (id, repo, grant_id, subject_id, state_key, body, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?) ON CONFLICT (subject_id, state_key) DO UPDATE SET id = excluded.id,
       grant_id = excluded.grant_id, body = excluded.body, state = 'open', resolution = NULL,
       created_at = excluded.created_at, resolved_at = NULL WHERE packets.state = 'stale'`,
  ).run(randomUUID(), packet.repo, packet.grantId, packet.subjectId, packet.stateKey, JSON.stringify(packet.body), now());
}

export function packetRows(db: Db, repo: string): StoredPacket[] {
  return db
    .prepare(
      `SELECT id, repo, grant_id AS grantId, subject_id AS subjectId, state_key AS stateKey, body, state, resolution
       FROM packets WHERE repo = ? ORDER BY rowid`,
    )
    .all(repo)
    .map((row) => ({ ...row, body: JSON.parse(row.body as string) }) as unknown as StoredPacket);
}

export function packetById(db: Db, id: string): StoredPacket | undefined {
  const repo = db.prepare("SELECT repo FROM packets WHERE id = ?").get(id)?.repo as string | undefined;
  return repo === undefined ? undefined : packetRows(db, repo).find((packet) => packet.id === id);
}

export function closePacket(db: Db, id: string, state: "resolved" | "stale", resolution: string | null): void {
  db.prepare("UPDATE packets SET state = ?, resolution = ?, resolved_at = ? WHERE id = ? AND state = 'open'")
    .run(state, resolution, now(), id);
}

/** What is open of a subject and is not about `stateKey` is of a state that has passed. */
export function stalePackets(db: Db, subjectId: string, stateKey: string | null): void {
  db.prepare("UPDATE packets SET state = 'stale', resolved_at = ? WHERE subject_id = ? AND state = 'open' AND state_key IS NOT ?")
    .run(now(), subjectId, stateKey);
}

/**
 * How often the work of a subject has been retried under a grant. Each answer and correction of supervision starts the
 * curator again too, so it counts as one.
 */
export function countRetries(db: Db, subjectId: string, grantId: string): number {
  return db
    .prepare(
      `SELECT count(*) AS n FROM operations WHERE target = ? AND grant_id = ? AND outcome = 'committed'
       AND (action = 'retry' AND json_extract(result, '$.counted')
         OR actor = 'supervision' AND action IN ('answer', 'revise'))`,
    )
    .get(subjectId, grantId)!.n as number;
}

/** What a packet tells of a blocked order: recorded fields, and texts that are only data. */
export function blockFacts(db: Db, orderId: string) {
  const row = db.prepare("SELECT reason, block_cause FROM orders WHERE order_id = ?").get(orderId);
  return {
    cause: (row?.block_cause ?? null) as BlockCause | null,
    reason: (row?.reason ?? null) as string | null,
    attempts: db
      .prepare(
        `SELECT attempt_id AS attempt, result, outcome, summary, findings FROM attempts WHERE order_id = ?
         ORDER BY rowid DESC LIMIT 5`,
      )
      .all(orderId)
      .map(({ findings, ...attempt }) =>
        ({ ...attempt, summary: shownSummary({ summary: attempt.summary, findings }) }) as
          { attempt: string; result: string; outcome: string | null; summary: string | null }),
    failedChecks: db
      .prepare(
        `SELECT name, log_path AS log FROM proofs WHERE order_id = ? AND NOT passed
         AND commit_sha = (SELECT commit_sha FROM proofs WHERE order_id = ?1 ORDER BY rowid DESC LIMIT 1)`,
      )
      .all(orderId)
      .map((proof) => ({ ...proof }) as { name: string; log: string }),
  };
}

/** The repositories with work that is delegated and not taken back. */
export function delegatedRepos(db: Db): string[] {
  return db.prepare("SELECT DISTINCT repo FROM delegated_work WHERE released_at IS NULL").all().map(({ repo }) => repo as string);
}

/**
 * Whether a run of supervision has something to do: a new outward event of delegated work, a pending intent, a due time
 * that has passed, or a delegated request whose run was killed.
 */
export function supervisionDue(db: Db, repo: string, now = new Date()): boolean {
  const found = db
    .prepare(
      `WITH work AS (SELECT subject_id, kind FROM delegated_work WHERE repo = ?1 AND released_at IS NULL)
       SELECT EXISTS (SELECT 1 FROM work) AS delegated,
         EXISTS (SELECT 1 FROM intents WHERE repo = ?1 AND state = 'pending')
         OR EXISTS (SELECT 1 FROM supervised WHERE repo = ?1 AND due <= ?2)
         OR EXISTS (SELECT 1 FROM outbox WHERE seq > coalesce((SELECT cursor FROM supervision WHERE repo = ?1), 0)
           AND (json_extract(data, '$.id') IN (SELECT subject_id FROM work)
             OR json_extract(data, '$.orderId') IN (SELECT subject_id FROM work))) AS changed,
         (SELECT json_group_array(runner_pid) FROM requests
          WHERE state = 'running' AND request_id IN (SELECT subject_id FROM work WHERE kind = 'request')) AS runners`,
    )
    .get(repo, now.toISOString())!;
  return Boolean(found.delegated) &&
    (Boolean(found.changed) || (JSON.parse(found.runners as string) as number[]).some((pid) => !alive(pid)));
}

export function pendingIntents(db: Db, repo: string): string[] {
  return db.prepare("SELECT id FROM intents WHERE repo = ? AND state = 'pending' ORDER BY rowid").all(repo)
    .map(({ id }) => id as string);
}

export function setDue(db: Db, subjectId: string, due: string): void {
  db.prepare("UPDATE supervised SET due = ? WHERE subject_id = ?").run(due, subjectId);
}

export function addMilestone(db: Db, repo: string, subjectId: string, name: string, at: string): void {
  db.prepare("INSERT INTO milestones (repo, subject_id, name, at) VALUES (?, ?, ?, ?) ON CONFLICT (subject_id, name) DO NOTHING")
    .run(repo, subjectId, name, at);
}

/** The milestones of all work ever delegated under a grant. */
export function milestoneRows(db: Db, grantId: string): { subject: string; name: string; at: string }[] {
  return db
    .prepare(
      `SELECT subject_id AS subject, name, at FROM milestones
       WHERE subject_id IN (SELECT subject_id FROM delegated_work WHERE grant_id = ?) ORDER BY rowid`,
    )
    .all(grantId)
    .map((row) => ({ ...row }) as { subject: string; name: string; at: string });
}

export function grantRows(db: Db): Grant[] {
  return db.prepare("SELECT * FROM grants ORDER BY rowid").all().map(grantOf);
}

/** All work ever delegated under a grant, also what the owner has taken back, with what supervision last stored. */
export function grantWork(db: Db, grantId: string) {
  return db
    .prepare(
      `SELECT work.subject_id AS subject, work.kind, work.released_at AS releasedAt, supervised.state, supervised.since,
         supervised.due, coalesce(orders.state, requests.state) AS status
       FROM delegated_work work
       LEFT JOIN supervised ON supervised.subject_id = work.subject_id AND supervised.grant_id = work.grant_id
       LEFT JOIN orders ON work.kind = 'order' AND orders.order_id = work.subject_id
       LEFT JOIN requests ON work.kind = 'request' AND requests.request_id = work.subject_id
       WHERE work.grant_id = ? ORDER BY work.rowid`,
    )
    .all(grantId)
    .map((row) => ({ ...row }) as unknown as {
      subject: string; kind: DelegatedWork["kind"]; releasedAt: string | null; state: string | null;
      since: string | null; due: string | null; status: string | null;
    });
}

export function grantOperations(db: Db, grantId: string) {
  return db
    .prepare(
      `SELECT operation_id AS id, actor, model, action, target, revision, outcome, result, at FROM operations
       WHERE grant_id = ? ORDER BY rowid`,
    )
    .all(grantId)
    .map((row) => ({ ...row, result: JSON.parse(row.result as string) }) as unknown as {
      id: string; actor: string; model: string | null; action: string; target: string; revision: string | null;
      outcome: "committed" | "refused"; result: any; at: string;
    });
}

/** What a landed work order landed, under which commit of a project home, and from which request. */
export function landedFacts(db: Db, orderId: string) {
  const row = db
    .prepare(
      `SELECT orders.state, merged_commit AS "commit", landed_home_commit AS home, lane,
         request_orders.request_id AS requestId
       FROM orders LEFT JOIN request_orders USING (order_id) WHERE orders.order_id = ?`,
    )
    .get(orderId);
  return row && ({ ...row } as unknown as {
    state: Order["state"]; commit: string | null; home: string | null; lane: string | null; requestId: string | null;
  });
}

/** The landed commits of delegated work orders. */
export function delegatedLandings(db: Db): { repo: string; commit: string; home: string | null }[] {
  return db
    .prepare(
      `SELECT DISTINCT work.repo, merged_commit AS "commit", landed_home_commit AS home FROM delegated_work work
       JOIN orders ON orders.order_id = work.subject_id WHERE orders.state = 'merged' AND merged_commit IS NOT NULL`,
    )
    .all()
    .map((row) => ({ ...row }) as { repo: string; commit: string; home: string | null });
}

/** The work goes on as the owner's own. */
export function releaseWork(db: Db, subjectId: string): void {
  db.prepare("UPDATE delegated_work SET released_at = ? WHERE subject_id = ? AND released_at IS NULL").run(now(), subjectId);
}

export function attemptOrder(db: Db, attemptId: string): string | undefined {
  return db.prepare("SELECT order_id FROM attempts WHERE attempt_id = ?").get(attemptId)?.order_id as string | undefined;
}

export function isLaunched(db: Db, attemptId: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM attempts WHERE attempt_id = ? AND launched_at IS NOT NULL").get(attemptId));
}

export function setLaunched(db: Db, attemptId: string): void {
  db.prepare("UPDATE attempts SET launched_at = ? WHERE attempt_id = ?").run(now(), attemptId);
}

/** How much of a grant's work is neither released nor finished, not counting `except`. */
export function unfinishedWork(db: Db, grantId: string, except: string): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM delegated_work work
       LEFT JOIN orders ON work.kind = 'order' AND orders.order_id = work.subject_id
       LEFT JOIN requests ON work.kind = 'request' AND requests.request_id = work.subject_id
       WHERE work.grant_id = ? AND work.released_at IS NULL AND work.subject_id != ?
         AND coalesce(orders.state, '') NOT IN ('merged', 'cancelled') AND coalesce(requests.state, '') NOT IN ('handed_in', 'discarded')`,
    )
    .get(grantId, except);
  return row!.n as number;
}

/** The work orders and request ids of a repository. `sharedSlug` says that another repository's order has the slug too. */
export function recordsOf(db: Db, repo: string) {
  return transaction(db, () => ({
    orders: db
      .prepare(
        `SELECT order_id, slug, factory, created_at,
           EXISTS (SELECT 1 FROM orders other WHERE other.slug = orders.slug AND other.repo != orders.repo) AS shared_slug
         FROM orders WHERE repo = ? ORDER BY rowid`,
      )
      .all(repo)
      .map((row) => ({
        orderId: row.order_id as string,
        slug: row.slug as string,
        factory: row.factory as string,
        createdAt: row.created_at as string,
        sharedSlug: Boolean(row.shared_slug),
      })),
    requests: db
      .prepare("SELECT request_id FROM requests WHERE repo = ? ORDER BY rowid")
      .all(repo)
      .map((row) => row.request_id as string),
  }));
}

/** Why the records of a repository cannot move now, or nothing if they can. */
export function moveRefusal(db: Db, repo: string): string | undefined {
  return transaction(db, () => {
    // A blocked order moves, and can be answered in its new place.
    const open = db.prepare("SELECT order_id FROM orders WHERE repo = ? AND state = 'open'").get(repo);
    if (open) return `work order ${open.order_id} is open`;
    return runningRefusal(db, repo);
  });
}

/** What runs for the repository now, or nothing: a task, a merge, a ticket of the test line, a full run, or the curator. */
export function runningRefusal(db: Db, repo: string): string | undefined {
  return transaction(db, () => {
    // A blocked order can still have a live worker.
    const task = db
      .prepare("SELECT task_id FROM tasks JOIN orders USING (order_id) WHERE repo = ? AND tasks.state = 'running'")
      .get(repo);
    if (task) return `task ${task.task_id} is running`;
    // A dead merge too, because a reconcile starts it again.
    const merge = db.prepare("SELECT order_id FROM merges JOIN orders USING (order_id) WHERE repo = ?").get(repo);
    if (merge) return `work order ${merge.order_id} has a merge that has not ended`;
    const ticket = lineTickets(db, repo).find(occupies);
    if (ticket) return `work order ${ticket.orderId} is in the test line`;
    const run = runningFullRun(db, repo);
    if (run?.lives) return `a full run of ${run.commit ?? repo} is under way`;
    const request = db
      .prepare("SELECT request_id, runner_pid FROM requests WHERE repo = ? AND state = 'running'")
      .all(repo)
      .find((row) => alive(row.runner_pid as number));
    return request && `the curator is running on request ${request.request_id}`;
  });
}

/** The repository's open and blocked orders, each with its pin of a project home. */
export function unfinishedOrders(db: Db, repo: string): { orderId: string; pin: string | null }[] {
  return db
    .prepare("SELECT order_id, home_commit FROM orders WHERE repo = ? AND state IN ('open', 'blocked') ORDER BY rowid")
    .all(repo)
    .map((row) => ({ orderId: row.order_id as string, pin: row.home_commit as string | null }));
}

/** `moveRefusal`, and also a blocked order: one from before a project home could not continue with one. */
export function quietRefusal(db: Db, repo: string): string | undefined {
  return transaction(db, () => {
    const blocked = db.prepare("SELECT order_id FROM orders WHERE repo = ? AND state = 'blocked'").get(repo);
    return moveRefusal(db, repo) ?? (blocked && `work order ${blocked.order_id} is blocked`);
  });
}

/** Deletes children first. Call inside a transaction. */
function deleteRecords(db: Db, ids: string) {
  for (const [table, where] of recordTables.toReversed()) db.prepare(`DELETE FROM ${table} WHERE ${where}`).run(ids);
}

/** A copy of a row whose file paths are those of its new place. */
function movedRow(table: string, row: Record<string, SQLOutputValue>, newPath: (path: string) => string) {
  const moved = { ...row };
  if (table === "attempts") moved.run_dir = newPath(row.run_dir as string);
  if (table === "proofs" || table === "check_passes") moved.log_path = newPath(row.log_path as string);
  if (table === "home_patches") {
    for (const column of ["patch_path", "proposed_path"]) {
      if (row[column] !== null) moved[column] = newPath(row[column] as string);
    }
  }
  // A wake reads these logs when it starts a worker.
  if (table === "events" && row.kind === "merge_failed") {
    const payload = JSON.parse(row.payload as string) as MergeFailure;
    if (payload.cause === "check") {
      for (const check of payload.checks) check.logPath = newPath(check.logPath);
      moved.payload = JSON.stringify(payload);
    }
  }
  // The new database gives its own numbers.
  if (table === "outbox" || table === "test_line") delete moved.seq;
  // So a cursor of the old numbers starts again.
  if (table === "supervision") moved.cursor = 0;
  return moved;
}

/**
 * Copies the records of these order and request ids, replacing what `to` already has of them, such as after a killed
 * run. Refuses when `to` has another work order under one of the ids.
 */
export function copyRecords(from: Db, to: Db, ids: string[], newPath: (path: string) => string) {
  const moved = JSON.stringify(ids);
  transaction(to, () => {
    const other = to.prepare("SELECT 1 FROM orders WHERE order_id = ? AND (repo != ? OR created_at != ?)");
    const orders = from.prepare(`SELECT order_id, repo, created_at FROM orders WHERE ${isMoved("order_id")}`).all(moved);
    for (const { order_id, repo, created_at } of orders) {
      if (other.get(order_id!, repo!, created_at!)) throw new Error(`another work order ${order_id} is there already`);
    }
    deleteRecords(to, moved);
    for (const [table, where] of recordTables) {
      // Another repository may already use the keys of these two.
      const insert = table === "command_keys" || table === "foreman_merges" ? "INSERT OR IGNORE" : "INSERT";
      // In rowid order, by which events, attempts, and entries are read.
      for (const found of from.prepare(`SELECT * FROM ${table} WHERE ${where} ORDER BY rowid`).all(moved)) {
        const row = movedRow(table, found, newPath);
        const columns = Object.keys(row);
        to.prepare(`${insert} INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
          .run(...Object.values(row));
      }
    }
  });
}

export function dropRecords(db: Db, ids: string[]) {
  transaction(db, () => deleteRecords(db, JSON.stringify(ids)));
}

/** Every request with its entries, newest first. */
export function requestRows(db: Db): RequestRow[] {
  const requests = db.prepare(
    `SELECT request_id AS requestId, repo, text, state, origin, assume_defaults AS assumeDefaults, reason, lane,
     runner_pid AS runnerPid, created_at AS createdAt, updated_at AS updatedAt
     FROM requests ORDER BY created_at DESC, rowid DESC`,
  );
  // One transaction, so that a state and its entries agree.
  return transaction(db, () =>
    requests.all().map((request) => ({
      ...(request as unknown as Omit<RequestRow, "entries">),
      assumeDefaults: Boolean(request.assumeDefaults),
      entries: requestEntries(db, request.requestId as string),
    })),
  );
}

/** What `driver-floor --details` traces of each work order beyond its roster row. Only reads. */
export function traceRows(db: Db) {
  const orders = db.prepare("SELECT order_id AS orderId, need FROM orders");
  const handedIn = db.prepare("SELECT request_id FROM request_orders WHERE order_id = ?");
  const feature = db.prepare("SELECT request_id FROM one_order_features WHERE order_id = ?");
  const hold = db.prepare(
    "SELECT held_by AS heldBy, at, until, released_at AS releasedAt FROM holds WHERE order_id = ?",
  );
  const waits = db.prepare(
    `SELECT depends_on AS "order", order_dependencies.reason, orders.state FROM order_dependencies
     LEFT JOIN orders ON orders.order_id = depends_on WHERE order_dependencies.order_id = ?`,
  );
  const failed = db.prepare(
    `SELECT json_extract(payload, '$.cause') AS cause, created_at AS at FROM events
     WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid DESC`,
  );
  return orders.all().map(({ orderId, need }) => ({
    orderId: orderId as string,
    need: need as string | null,
    // Both links, so that records that disagree are both seen.
    requests: [...new Set([handedIn.get(orderId!), feature.get(orderId!)].flatMap((row) => (row ? [row.request_id as string] : [])))],
    hold: hold.get(orderId!) ?? null,
    waits: waits.all(orderId!),
    failedMerges: failed.all(orderId!),
  }));
}

/** A check that a merge began at `startedAt` and has now finished. */
export function recordGateRun(db: Db, orderId: string, name: string, commit: string, startedAt: string) {
  db.prepare("INSERT INTO gate_runs (order_id, name, commit_sha, started_at, ended_at) VALUES (?, ?, ?, ?, ?)").run(
    orderId, name, commit, startedAt, now());
}

/** A database of another schema version than this churn reads. */
export class SchemaMismatch extends Error {
  version: number;

  constructor(path: string, version: number) {
    super(`${path} has schema version ${version}, not ${migrations.length}; run \`churn reconcile\` with this churn first`);
    this.version = version;
  }
}

/** For a report, which must write nothing, so also no upgrade of the schema. */
export function openDbForReading(path: string): Db {
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5_000 });
  try {
    const version = Number(db.prepare("SELECT version FROM schema_version").get()?.version ?? 0);
    if (version !== migrations.length) throw new SchemaMismatch(path, version);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * To find what holds an id, before the repository is admitted: an older database is read as it is, and not upgraded.
 * Any other that cannot be read goes to `openDb`, for its error.
 */
export function openDbToResolve(path: string): Db {
  try {
    return openDbForReading(path);
  } catch (error) {
    if (error instanceof SchemaMismatch && error.version < migrations.length) {
      return new DatabaseSync(path, { readOnly: true, timeout: 5_000 });
    }
    return openDb(path);
  }
}

/** Read-only, at whatever schema version the database has. */
export function openAsIs(path: string): Db {
  return new DatabaseSync(path, { readOnly: true, timeout: 5_000 });
}

export function schemaVersion(db: Db): number {
  return Number(db.prepare("SELECT version FROM schema_version").get()?.version ?? 0);
}

/** Work that a row says may be going on. `factory` is null where the row names none. */
export interface Active {
  operation: string;
  id: string;
  factory: string | null;
  /** Its process is gone. */
  dead?: true;
}

/**
 * Of any schema version: a table or column that an older one lacks holds no work. Only reads. A full run is left out,
 * because an update must not wait for it.
 */
export function activeRows(db: Db): Active[] {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((row) => row.name));
  // `*`, because an older schema may lack some of the columns.
  const all = (table: string, sql: string) => (tables.has(table) ? db.prepare(sql).all() : []);
  const active = (operation: string, id: SQLOutputValue, factory: SQLOutputValue, dead = false): Active => ({
    operation, id: String(id), factory: factory as string | null, ...(dead && { dead: true as const }),
  });
  const ticketOf = (row: Record<string, SQLOutputValue>) => ({
    group: (row.group_pid ?? null) as number | null,
    groupStarted: (row.group_started ?? null) as string | null,
  });

  const attempts = all("attempts",
    `SELECT attempts.*, factory FROM attempts JOIN orders USING (order_id) WHERE attempt_id IN (
       SELECT attempt_id FROM attempts WHERE (${unfinished}) OR (${isPendingStop})
       UNION SELECT (SELECT attempt_id FROM attempts WHERE task_id = tasks.task_id ORDER BY rowid DESC LIMIT 1)
       FROM tasks WHERE state = 'running')`,
  ).map((row) => active("attempt", row.attempt_id!, row.factory!,
    !alive(row.starter_pid as number) && groupState(ticketOf(row)) === "ended"));
  const merges = all("merges", "SELECT merges.*, factory FROM merges JOIN orders USING (order_id)").map((row) =>
    active(row.doing === "waiting" ? "waiting merge" : "merge", row.order_id!, row.factory!,
      !mergeLives(row.pid as number, (row.started ?? null) as string | null)));
  const tickets = all("test_line", "SELECT test_line.*, factory FROM test_line JOIN orders USING (order_id)")
    .filter((row) =>
      occupies({ pid: row.pid as number, started: row.started as string | null, ...ticketOf(row) } as Ticket))
    .map((row) => active("test line", row.order_id!, row.factory!));
  const requests = all("requests", "SELECT * FROM requests WHERE state = 'running'")
    .filter((row) => alive(row.runner_pid as number))
    .map((row) => active("curator", row.request_id!, null));
  const leads = all("orders", "SELECT * FROM orders")
    .filter((row) => row.lead_pid != null && alive(row.lead_pid as number))
    .map((row) => active("lead", row.order_id!, row.factory!));
  return [...attempts, ...merges, ...tickets, ...requests, ...leads];
}

/**
 * Runs `run` against one state of the database, without the write lock. `transaction` only runs its body inside an open
 * transaction, so the functions that use it see that state too.
 */
export function readSnapshot<T>(db: Db, run: () => T): T {
  db.exec("BEGIN");
  try {
    return run();
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
  }
}

/** The repositories with work that goes on: an open or blocked order, or a running request. */
export function openRepos(db: Db): string[] {
  const sql = "SELECT repo FROM orders WHERE state IN ('open', 'blocked') UNION SELECT repo FROM requests WHERE state = 'running'";
  return db.prepare(sql).all().map((row) => row.repo as string);
}

/** The repositories that have a work order or a request. */
export function recordRepos(db: Db): string[] {
  return db.prepare("SELECT repo FROM orders UNION SELECT repo FROM requests UNION SELECT repo FROM full_check_projects")
    .all()
    .map((row) => row.repo as string);
}

/** For each opted-in repository, its last full pass and its open failing period. */
export function fullCheckRecords(db: Db) {
  return db
    .prepare(
      `SELECT p.repo, last_pass_commit, last_pass_at, since_commit, since_at, from_commit FROM full_check_projects p
       LEFT JOIN full_check_periods f ON f.repo = p.repo AND f.closed_at IS NULL`,
    )
    .all()
    .map((row) => ({ ...row }) as {
      repo: string; last_pass_commit: string | null; last_pass_at: string | null;
      since_commit: string | null; since_at: string | null; from_commit: string | null;
    });
}

/**
 * What `churn timing` reads: every work order with the feature it belongs to, its attempts, its merges' checks, and the
 * curator and foreman runs.
 */
export function timingRecords(db: Db) {
  const all = <T>(sql: string) => db.prepare(sql).all().map((row) => ({ ...row }) as unknown as T);
  type AttemptRow = {
    attemptId: string; orderId: string; role: string; result: string; startedAt: string; endedAt: string | null;
    baseCommit: string | null; headCommit: string | null; sessionId: string | null; resumed: number | null;
    inputTokens: number | null; cacheReadTokens: number | null; cacheCreationTokens: number | null;
    outputTokens: number | null; refusedCalls: number | null; taskId: string; outcome: string | null;
    stoppedBy: StopCause | null; model: string | null; modelCalls: number | null;
    cacheCreation5mTokens: number | null; cacheCreation1hTokens: number | null; tokensLowerBound: number | null;
    modelParts: string | null; harness: string | null; modelSource: "restored" | "inferred" | null;
    promptCacheTtl: "5m" | "1h" | null;
  };
  return transaction(db, () => ({
    orders: all<{
      orderId: string; repo: string; slug: string; title: string; state: Order["state"]; createdAt: string;
      updatedAt: string; mergedCommit: string | null; mergedAt: string | null; featureId: string | null;
      featureTitle: string | null; landing: number; lane: string | null; blockCause: BlockCause | null;
      ownerActionKind: OwnerAction["kind"] | null; homePatch: number; requestId: string | null; handedInAt: string | null;
      landedLines: number | null; restoredLandedAt: string | null;
      restoredLines: number | null; firstPass: 0 | 1 | null; restoredFirstPass: 0 | 1 | null;
    }>(
      `SELECT orders.order_id AS orderId, orders.repo, slug, orders.title, state, orders.created_at AS createdAt,
         updated_at AS updatedAt, merged_commit AS mergedCommit,
         (SELECT at FROM outbox WHERE name = 'order.merged' AND json_extract(data, '$.id') = orders.order_id) AS mergedAt,
         COALESCE(features.request_id, one.request_id) AS featureId,
         CASE WHEN one.order_id IS NULL THEN features.title ELSE orders.title END AS featureTitle,
         features.landing_order_id IS orders.order_id OR one.order_id IS NOT NULL AS landing,
         orders.lane, block_cause AS blockCause, json_extract(owner_action, '$.action.kind') AS ownerActionKind,
         EXISTS (SELECT 1 FROM home_patches WHERE home_patches.order_id = orders.order_id) AS homePatch,
         COALESCE(features.request_id, one.request_id, link.request_id) AS requestId,
         (SELECT updated_at FROM requests WHERE state = 'handed_in'
            AND requests.request_id = COALESCE(features.request_id, one.request_id, link.request_id)) AS handedInAt,
         (SELECT changed_lines FROM default_landings WHERE default_landings.order_id = orders.order_id
            AND orders.state = 'merged' AND commit_sha = orders.merged_commit) AS landedLines,
         (SELECT committed_at FROM restored_landings restored WHERE restored.order_id = orders.order_id
            AND restored.commit_sha = orders.merged_commit) AS restoredLandedAt,
         (SELECT value FROM restored_landing_metrics restored WHERE restored.order_id = orders.order_id
            AND restored.commit_sha = orders.merged_commit AND metric = 'changed_lines') AS restoredLines,
         (SELECT first_pass FROM default_landings WHERE default_landings.order_id = orders.order_id
            AND orders.state = 'merged' AND commit_sha = orders.merged_commit) AS firstPass,
         (SELECT value FROM restored_landing_metrics restored WHERE restored.order_id = orders.order_id
            AND restored.commit_sha = orders.merged_commit AND metric = 'first_pass') AS restoredFirstPass
       FROM orders
       LEFT JOIN features ON features.landing_order_id = orders.order_id
         OR features.request_id = (SELECT feature_id FROM feature_slices WHERE feature_slices.order_id = orders.order_id)
       LEFT JOIN one_order_features one ON one.order_id = orders.order_id
       LEFT JOIN request_orders link ON link.order_id = orders.order_id
       ORDER BY orders.rowid`,
    ),
    attempts: all<AttemptRow>(
      `SELECT attempt_id AS attemptId, order_id AS orderId, task_id AS taskId, outcome, stopped_by AS stoppedBy, role,
         result, started_at AS startedAt, ended_at AS endedAt,
         base_commit AS baseCommit, head_commit AS headCommit, session_id AS sessionId, resumed,
         input_tokens AS inputTokens, cache_read_tokens AS cacheReadTokens,
         cache_creation_tokens AS cacheCreationTokens, output_tokens AS outputTokens, refused_calls AS refusedCalls,
         model, model_calls AS modelCalls, cache_creation_5m_tokens AS cacheCreation5mTokens,
         cache_creation_1h_tokens AS cacheCreation1hTokens, tokens_lower_bound AS tokensLowerBound,
         model_parts AS modelParts, harness, model_source AS modelSource, prompt_cache_ttl AS promptCacheTtl
       FROM attempts JOIN tasks USING (task_id, order_id) ORDER BY attempts.rowid`,
    ).map(({ modelParts, ...attempt }) => ({
      ...attempt,
      modelParts: modelParts === null ? null : (JSON.parse(modelParts) as ModelPart[]),
    })),
    gates: all<{ orderId: string; startedAt: string; endedAt: string }>(
      "SELECT order_id AS orderId, started_at AS startedAt, ended_at AS endedAt FROM gate_runs ORDER BY rowid",
    ),
    piRuns: all<{
      runId: string; kind: "curator" | "foreman"; orderId: string | null; requestId: string | null; repo: string;
      startedAt: string; endedAt: string; model: string | null; modelCalls: number | null; inputTokens: number | null;
      cacheReadTokens: number | null; cacheCreationTokens: number | null; outputTokens: number | null;
      cacheCreation5mTokens: number | null; cacheCreation1hTokens: number | null; harness: "pi";
    }>(
      // Curator and foreman runs always run on pi.
      `SELECT 'pi' AS harness, run_id AS runId, pi_runs.kind, pi_runs.order_id AS orderId, pi_runs.request_id AS requestId,
         COALESCE(orders.repo, requests.repo) AS repo, started_at AS startedAt, ended_at AS endedAt, model,
         model_calls AS modelCalls, input_tokens AS inputTokens, cache_read_tokens AS cacheReadTokens,
         cache_creation_tokens AS cacheCreationTokens, output_tokens AS outputTokens,
         cache_creation_5m_tokens AS cacheCreation5mTokens, cache_creation_1h_tokens AS cacheCreation1hTokens
       FROM pi_runs
       LEFT JOIN orders ON orders.order_id = pi_runs.order_id
       LEFT JOIN requests ON requests.request_id = pi_runs.request_id
       ORDER BY pi_runs.rowid`,
    ),
  }));
}

/**
 * What `churn report` reads of one repository: `timingRecords`, and the recorded history of its orders. Repositories with
 * the same factory id share a database. Only structured columns and fields are read, never a reason or other text,
 * except the summaries and finding records of the reviews that did not approve, from which the report counts finding
 * kinds (ADR 0096).
 */
export function reportRecords(db: Db, repo: string) {
  const all = <T>(sql: string) => db.prepare(sql).all(repo).map((row) => ({ ...row }) as unknown as T);
  const ofRepo = "(SELECT order_id FROM orders WHERE repo = ?)";
  return transaction(db, () => {
    const records = timingRecords(db);
    const orders = records.orders.filter((order) => order.repo === repo);
    const ids = new Set(orders.map((order) => order.orderId));
    return {
      orders,
      attempts: records.attempts.filter((attempt) => ids.has(attempt.orderId)),
      gates: records.gates.filter((gate) => ids.has(gate.orderId)),
      piRuns: records.piRuns.filter((run) => run.repo === repo),
      // With records, only their lines: a kind that the prose repeats is not counted twice.
      reviewReports: all<{ orderId: string; endedAt: string; summary: string | null; findings: string | null }>(
        `SELECT order_id AS orderId, ended_at AS endedAt, summary, findings FROM attempts
         WHERE result = 'reported' AND outcome IN ('changes_requested', '${TOO_LARGE}') AND order_id IN ${ofRepo}
         ORDER BY rowid`,
      ).map(({ findings, ...report }) => {
        const found = findingsOf(findings);
        return found ? { ...report, summary: findingLines(found).join("\n") } : report;
      }),
      changes: all<{ name: "order.blocked" | "order.reopened" | "order.merged"; orderId: string; at: string }>(
        `SELECT name, json_extract(data, '$.id') AS orderId, at FROM outbox
         WHERE name IN ('order.blocked', 'order.reopened', 'order.merged') AND json_extract(data, '$.id') IN ${ofRepo}
         ORDER BY seq`,
      ),
      startedAttempts: all<{ id: string }>(
        `SELECT json_extract(data, '$.id') AS id FROM outbox
         WHERE name = 'attempt.started' AND json_extract(data, '$.orderId') IN ${ofRepo} ORDER BY seq`,
      ).map(({ id }) => id),
      // `delegated` is the grant of an input that the factory added, and `cause` is that of a failed merge.
      events: all<{
        orderId: string; kind: "input" | "merge_failed"; delegated: string | null; cause: MergeFailure["cause"] | null;
        at: string;
      }>(
        `SELECT order_id AS orderId, kind, json_extract(payload, '$.delegated') AS delegated,
           json_extract(payload, '$.cause') AS cause, created_at AS at
         FROM events WHERE kind IN ('input', 'merge_failed') AND order_id IN ${ofRepo} ORDER BY rowid`,
      ),
      ownerGates: all<{ orderId: string; openedAt: string; answeredAt: string | null }>(
        `SELECT order_id AS orderId, opened_at AS openedAt, answered_at AS answeredAt FROM owner_gates
         WHERE order_id IN ${ofRepo} ORDER BY rowid`,
      ),
      fullRuns: all<{
        runId: string; commit: string | null; askedAt: string; endedAt: string | null;
        result: "running" | RunResult["state"];
      }>(
        `SELECT run_id AS runId, commit_sha AS "commit", asked_at AS askedAt, ended_at AS endedAt, state AS result
         FROM full_check_runs WHERE repo = ? AND source = 'periodic' ORDER BY rowid`,
      ),
    };
  });
}

export function setSession(
  db: Db, attemptId: string, sessionId: string, resumed: boolean, harness: string, promptCacheTtl?: "5m" | "1h",
) {
  db.prepare("UPDATE attempts SET session_id = ?, resumed = ?, harness = ?, prompt_cache_ttl = ? WHERE attempt_id = ?")
    .run(sessionId, Number(resumed), harness, promptCacheTtl ?? null, attemptId);
}

/** The attempt of the order that ran before this one, leaving out those that did not start. */
export function previousAttempt(db: Db, attemptId: string) {
  const row = db
    .prepare(
      `SELECT before.attempt_id AS attemptId, role, tasks.state AS taskState, before.result, before.outcome,
         before.session_id AS sessionId, before.run_dir AS runDir, before.minutes, before.started_at AS startedAt,
         before.ended_at AS endedAt
       FROM attempts this JOIN attempts before ON before.order_id = this.order_id AND before.rowid < this.rowid
       JOIN tasks ON tasks.task_id = before.task_id
       WHERE this.attempt_id = ? AND before.result != 'not_started'
       ORDER BY before.rowid DESC LIMIT 1`,
    )
    .get(attemptId);
  return row && ({ ...row } as unknown as {
    attemptId: string; role: string; taskState: string; result: string; outcome: string | null;
    sessionId: string | null; runDir: string; minutes: number; startedAt: string; endedAt: string | null;
  });
}

export function setOneOrderFeature(db: Db, orderId: string, requestId: string, roles: { reviewer: string; verifier: string }) {
  db.prepare("INSERT INTO one_order_features (order_id, request_id, reviewer, verifier) VALUES (?, ?, ?, ?)").run(
    orderId, requestId, roles.reviewer, roles.verifier);
}

/** The feature that the order is the whole of, if it is one. */
export function oneOrderFeature(db: Db, orderId: string): { reviewer: string; verifier: string } | undefined {
  const row = db.prepare("SELECT reviewer, verifier FROM one_order_features WHERE order_id = ?").get(orderId);
  return row && { reviewer: row.reviewer as string, verifier: row.verifier as string };
}

/** Why a one-order feature may not merge: its one review, and then the tester-fixer's pass, must have happened. */
export function unverified(db: Db, orderId: string, verifier: string): string | undefined {
  const review = latestReview(db, orderId);
  if (!review) return "the change has no review";
  const last = db
    .prepare(
      `SELECT role, tasks.state FROM attempts JOIN tasks USING (task_id, order_id)
       WHERE order_id = ? AND result != 'not_started'
       AND attempts.rowid > (SELECT rowid FROM attempts WHERE attempt_id = ?) ORDER BY attempts.rowid DESC LIMIT 1`,
    )
    .get(orderId, review.attemptId);
  return last?.role === verifier && last.state === "passed" ? undefined : `the ${verifier} has not passed since the review`;
}

/** Why the foreman may not add this task to a one-order feature now, or nothing if it may. */
function endingRefusal(
  db: Db,
  orderId: string,
  role: string,
  { reviewer, verifier }: { reviewer: string; verifier: string },
  eventId: string,
): string | undefined {
  const reviewed = Boolean(latestReview(db, orderId));
  const kind = eventKind(db, eventId);
  const asked = kind === "input";
  const unpassed = () => db.prepare(`SELECT n, state FROM tasks WHERE order_id = ? AND role NOT IN (?, ?) AND NOT ${isSettled}`)
    .get(orderId, reviewer, verifier);
  if (role === reviewer) {
    if (reviewed && !asked) return `a feature gets one review, and its report goes to one ${verifier} task`;
    const task = unpassed();
    return task && `task ${task.n} is ${task.state}, and a review needs every task to have passed`;
  }
  if (role === verifier) {
    if (!reviewed) return `the ${verifier} works after the review of the whole change`;
    const newest = db.prepare("SELECT role, state FROM tasks WHERE order_id = ? ORDER BY n DESC LIMIT 1").get(orderId)!;
    if (newest.role === verifier && newest.state === "passed" && !asked && kind !== "revision" && kind !== "merge_failed") {
      return `another ${verifier} task needs a failed merge or the owner's word`;
    }
    return undefined;
  }
  if (reviewed && !asked) return `after the review, only the ${verifier} works on this order: its findings go there`;
  return undefined;
}

/** What the newest completed review of the order said, and the commit that it read. */
export function reviewReport(db: Db, orderId: string):
  | { outcome: string; summary: string; findings: Finding[] | null; commit: string | null; runDir: string }
  | undefined {
  const review = latestReview(db, orderId);
  if (!review) return undefined;
  const row = db
    .prepare("SELECT summary, findings, base_commit AS commitId, run_dir FROM attempts WHERE attempt_id = ?")
    .get(review.attemptId)!;
  return {
    outcome: review.outcome,
    summary: (row.summary as string | null) ?? "",
    findings: findingsOf(row.findings),
    commit: row.commitId as string | null,
    runDir: row.run_dir as string,
  };
}

/**
 * The findings that the next review of the order must answer to: none where its newest review has no records, else the
 * last record of each id of all its reviews, so that an id is not used again after it was fixed.
 */
export function earlierFindings(db: Db, orderId: string): Finding[] {
  if (!reviewReport(db, orderId)?.findings) return [];
  // Every record, also those that are fixed: their ids stay taken.
  const rows = db
    .prepare(
      `SELECT findings FROM attempts WHERE order_id = ? AND reviewed_change IS NOT NULL AND findings IS NOT NULL
       ORDER BY rowid`,
    )
    .all(orderId);
  return [...new Map(rows.flatMap((row) => findingsOf(row.findings)!).map((finding) => [finding.id, finding])).values()];
}
