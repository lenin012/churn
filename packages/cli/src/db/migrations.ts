// The schema of `<state>/churn.sqlite`, one entry for each migration, in order. A new one goes at the end.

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
  // The model, effort and account that were configured at the launch (ADR 0118), not what the provider resolved. NULL is
  // unset or not recorded: no backfill.
  `ALTER TABLE attempts ADD COLUMN launch_model TEXT;
   ALTER TABLE attempts ADD COLUMN launch_effort TEXT;
   ALTER TABLE attempts ADD COLUMN launch_account TEXT;`,
  // The transcript that the agent of a late-bound start announced (ADR 0119); only such a start writes it. NULL is any
  // other start, or no announcement: no backfill.
  `ALTER TABLE attempts ADD COLUMN transcript_path TEXT;`,
  // The harness that the owner chose for a project's future starts (ADR 0122), by checkout. No row is no choice.
  `CREATE TABLE worker_harness (
     repo TEXT PRIMARY KEY,
     harness TEXT NOT NULL CHECK (harness IN ('claude-code', 'codex')),
     changed_at TEXT NOT NULL
   );`,
  // Codex reasoning output is an optional subset of output tokens (ADR 0124); no backfill.
  `ALTER TABLE attempts ADD COLUMN reasoning_output_tokens INTEGER;`,
  // Claude Code driver sessions observed by the project's SessionStart hook (ADR 0129).
  `CREATE TABLE driver_sessions (
     repo TEXT NOT NULL,
     session_id TEXT NOT NULL,
     started_at TEXT NOT NULL,
     transcript_path TEXT NOT NULL,
     PRIMARY KEY (repo, session_id)
   );`,
  // Optional worker feedback, separate from summaries and artifacts (ADR 0128); no backfill.
  `ALTER TABLE attempts ADD COLUMN feedback TEXT;`,
  `ALTER TABLE requests ADD COLUMN backlog_source TEXT;`,
  // Legacy driver rows remain Claude Code; Codex observations have their own identity and optional locator.
  `CREATE TABLE codex_driver_sessions (
     repo TEXT NOT NULL,
     session_id TEXT NOT NULL,
     started_at TEXT NOT NULL,
     transcript_path TEXT,
     PRIMARY KEY (repo, session_id)
   );`,
  // A driver merge retains the exact operation and grant that admitted it across recovery.
  `CREATE TABLE merges_new (
     order_id TEXT PRIMARY KEY REFERENCES orders,
     pid INTEGER NOT NULL,
     asked_at TEXT NOT NULL,
     doing TEXT NOT NULL CHECK (doing IN ('waiting', 'checking')),
     asked_by TEXT NOT NULL CHECK (asked_by IN ('owner', 'foreman', 'driver')),
     started TEXT,
     restarted INTEGER NOT NULL DEFAULT 0,
     operation_id TEXT,
     grant_id TEXT,
     CHECK ((asked_by = 'driver' AND operation_id IS NOT NULL AND grant_id IS NOT NULL)
       OR (asked_by != 'driver' AND operation_id IS NULL AND grant_id IS NULL))
   );
   INSERT INTO merges_new (order_id, pid, asked_at, doing, asked_by, started, restarted)
     SELECT order_id, pid, asked_at, doing, asked_by, started, restarted FROM merges;
   DROP TABLE merges;
   ALTER TABLE merges_new RENAME TO merges;`,
  // Exact successful replacement requests are replayable without repeating retirement (ADR 0143).
  `CREATE TABLE task_replacements (
     order_id TEXT NOT NULL REFERENCES orders,
     event_id TEXT NOT NULL REFERENCES events,
     targets TEXT NOT NULL,
     result_task_id TEXT NOT NULL REFERENCES tasks,
     PRIMARY KEY (order_id, event_id, targets)
   );`,
  `CREATE TABLE hold_coverage (order_id TEXT PRIMARY KEY REFERENCES orders, since TEXT NOT NULL);
   CREATE TABLE hold_intervals (
     order_id TEXT NOT NULL REFERENCES orders, started_at TEXT NOT NULL, ended_at TEXT,
     end_known INTEGER NOT NULL, held_by TEXT NOT NULL, until_order TEXT
   );
   INSERT INTO hold_coverage SELECT order_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM orders;
   INSERT INTO hold_intervals
     SELECT h.order_id, h.at,
       CASE WHEN target.state = 'merged' THEN NULL ELSE h.released_at END,
       CASE WHEN target.state = 'merged' THEN 0 ELSE 1 END, h.held_by, h.until
     FROM holds h LEFT JOIN orders target ON target.order_id = h.until;
   CREATE TRIGGER hold_coverage_on_order AFTER INSERT ON orders BEGIN
     INSERT INTO hold_coverage VALUES (NEW.order_id, NEW.created_at);
   END;`,
  `CREATE TABLE isolated_runs (
     run_id TEXT PRIMARY KEY,
     factory TEXT NOT NULL,
     repo TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('reserved', 'running', 'released')),
     created_at TEXT NOT NULL,
     released_at TEXT
   );`,
  `CREATE TABLE isolated_run_lifecycle (
     run_id TEXT PRIMARY KEY REFERENCES isolated_runs,
     owner_pid INTEGER NOT NULL,
     owner_started TEXT NOT NULL,
     checkout TEXT,
     launch_state TEXT NOT NULL CHECK (launch_state IN ('never', 'pending', 'exited')),
     diagnostic TEXT
   );`,
  // What a committed driver action still has to start or end; NULL once nothing is left (ADR 0145).
  `ALTER TABLE operations ADD COLUMN follow_up TEXT;`,
  // Who passed on the owner's words of a request (ADR 0157). NULL is unmarked or not recorded; nothing is backfilled.
  `ALTER TABLE requests ADD COLUMN carried_by TEXT CHECK (carried_by IN ('driver'));`,
  // Friction noted by the roles that are no workers (ADR 0158). No foreign keys: a move deletes the target's orders by id.
  `CREATE TABLE feedback_notes (
     note_id TEXT PRIMARY KEY,
     repo TEXT NOT NULL,
     role TEXT NOT NULL CHECK (role IN ('driver', 'curator', 'foreman', 'lead')),
     run_id TEXT NOT NULL,
     order_id TEXT,
     request_id TEXT,
     recorded_at TEXT NOT NULL,
     note TEXT NOT NULL,
     CHECK (order_id IS NULL OR request_id IS NULL)
   );
   CREATE UNIQUE INDEX feedback_notes_run ON feedback_notes (repo, role, run_id) WHERE role != 'driver';`,
];
