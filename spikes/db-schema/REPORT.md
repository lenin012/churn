# Spike: one typed schema for the database

Backlog item 25 (the plan calls it 26; the entry was renumbered). 2027-01-01. API credit spent: 0. This report makes no binding choice.

## Answer

- **Drizzle 1.0.0-rc.6 can do the job**: one schema file, generated SQL diffs and typed queries on our own `DatabaseSync`, run by Node 24 type stripping with no build step.
- **The catch is that it is a release candidate.** Stable `drizzle-orm` 0.45.4 has no `node:sqlite` driver.
- **Use Kit only to write SQL.** Keep our `migrations` array, `openDb` and `transaction()`.
- **Prisma is excluded**: its transaction API is async.
- **An in-repo generator was not prototyped**: typed reads and writes need a query builder of our own. Drizzle is the only prototype.
- **`drizzle-kit pull` is not a faithful start**: it drops seven inline `UNIQUE` constraints and reorders one primary key. The schema file needs those eight corrections.
- **The move is eight work orders**, and signatures can stay. It is not free for callers: a wrapped error breaks a check in `admission.ts`.

The [recommendation](#recommendation) is below. Whether to adopt is a separate product decision, which this report does not make.

## Rerun

```sh
npm ci                                   # at the repository root; the release cases load the workspace packages
node spikes/db-schema/run.mjs            # re-executes itself with ~/.nvm Node 24.20.0, or set NODE24
UPDATE=1 node spikes/db-schema/run.mjs   # also rewrites primary/migration.sql
```

It needs the npm registry, makes a fresh directory under `$TMPDIR` on each run and leaves it there. It prints that path as `scratch:`, and the typecheck can be repeated there:

```sh
cd <scratch> && node node_modules/typescript/bin/tsc --noEmit --project tsconfig.json
```

The script runs that command itself. Typed separately in the last verification run's scratch directory, it exits 0 under Node 24.20.0 and under 26.14.0, with no output. Each run of the script quoted below ended `All assertions passed.` with exit 0. The `packages/cli` compile times, the count of test lines, the `rowid` count and the `errcode` search were measured by hand. "Local" means a command showed it; "documented" means a page says it and no command here checked it. The Prisma 8 pages were fetched on 2027-01-01 by the fifth attempt, through a subagent that reads web pages; two long pages were cut off after about 40,000 characters, and the claims above are from the part quoted verbatim or from the other pages. The Node and Drizzle rows were read by the second attempt and not fetched again.

## Versions

Node v24.20.0, npm 11.19.0 (the shell's default `node` is v26.14.0, which was not used for measurements).

| `npm view ... version` | latest | Used |
|---|---|---|
| `prisma` | 8.0.2 | none; `@prisma/orm-sqlite` 8.0.1-ea.0 and `prisma` 7.10.1 inspected |
| `drizzle-orm` | 0.45.4 | 1.0.0-rc.6 |
| `drizzle-kit` | 0.31.11 | 1.0.0-rc.6 |

Also `typescript` 7.1.2 and `@types/node` 24.19.5, as in the repository.

## Selection criteria

1. The generated SQL is reviewable text that our `migrations` array can hold.
2. Queries and results are typed.
3. The caller's `DatabaseSync` and its `BEGIN IMMEDIATE` transaction stay, synchronous.
4. A release runs from `npm ci` alone, under type stripping.
5. Few runtime dependencies, none native.

## Comparison

| | Prisma 8 (`orm-sqlite` 8.0.1-ea.0) | Drizzle 1.0.0-rc.6 | In-repo generator (not prototyped) |
|---|---|---|---|
| Writes the SQL diff | `prisma migration plan` (documented) | `drizzle-kit generate`, from snapshots (local) | our own code (not built) |
| Applies it | `prisma db migrate` (documented) | our `openDb` (local); its migrator is not used | our `openDb` |
| Owns the connection | Prisma, from a path (local, source) | us (local) | us |
| Owns the transaction | Prisma: async, plain `BEGIN` (local, source) | us; its own `transaction()` must not be used (local) | us |
| Generation | `prisma contract emit` (documented) | `generate --dialect sqlite --schema ... --out ...` (local) | none |
| Artifacts | `contract.json`, `contract.d.ts`, migration folders (documented) | `<time>_<name>/{migration.sql,snapshot.json}` (local) | SQL text |
| Runtime dependencies | `@prisma/orm-sqlite` and `orm-target-sqlite` 8.0.1-ea.0; `orm-family-sql`, `orm-framework` and `orm-toolchain` 8.0.1; `temporal-polyfill` 1.0.9; each package has its own dependencies | `drizzle-orm`, no dependencies, 10 MB (local) | none |
| Development dependencies | `prisma` CLI 8.0.x | `drizzle-kit`, no dependencies, 7.5 MB (local) | none |
| Build step | `contract emit` before commit (documented); direct Node 24 execution of the emitted artifacts **unverified** | none (local) | none |
| Verdict | excluded | the prototype | blocked, see [below](#the-in-repo-generator) |

### Evidence for excluding Prisma

From `run.mjs`, section "the excluded paths":

```
npm view @prisma/orm-sqlite dist-tags: {"latest":"8.0.1-ea.0","next":"8.0.1-ea.0","dev":"8.1.0-dev.51"}
  transaction<R>(fn: SqliteTransactionCallback<TContract, TCollections, R>, options?: SqliteTransactionOptions): Promise<R>;
  readonly path?: string;
  const db = new DatabaseSync(path);
  async beginTransaction(start) {
  this.db.exec("BEGIN");
```

So Prisma 8 for SQLite is early access, is async, takes a path and not our handle, and begins deferred transactions. Prisma 7.10.1 generates a client (9 `.ts` files for a one-model schema), its `$transaction` returns a promise, and its local SQLite adapter depends on `better-sqlite3`, a native module. Neither Prisma version was run against a database. No Prisma 8 contract was emitted, so that Node 24 loads the emitted `contract.json` and `contract.d.ts` setup without a build step is unverified. The exclusion does not rest on it.

Commands that failed while looking, each exit 1: `npm view @prisma/orm-sqlite@8.0.1 version` (`E404 No match found for version 8.0.1`), the same for 8.0.0, and `npm view @prisma/adapter-node-sqlite versions` (`E404 Not Found`).

### Documentation and what differed

| Source | Says | Local |
|---|---|---|
| [Node 24 SQLite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html) | release candidate (1.2); synchronous; `timeout`, `enableForeignKeyConstraints` | agrees |
| [Node 24 TypeScript](https://nodejs.org/docs/latest-v24.x/api/typescript.html) | type stripping stable; no enums or parameter properties; no `.ts` under `node_modules`; extensions required | prototype ran with empty `execArgv` |
| Prisma 8: [supported databases](https://www.prisma.io/docs/orm/supported-databases), [maturity](https://www.prisma.io/docs/versioning-and-support) | SQLite is Early Access, on `node:sqlite`; the `@prisma/orm-*` packages above; any release may break it | package versions agree |
| Prisma 8: [data contract](https://www.prisma.io/docs/orm/contract-authoring/the-data-contract), [coming from 7](https://www.prisma.io/docs/orm/coming-from-prisma-orm-7) | `prisma contract emit` writes `contract.json` and `contract.d.ts`; `migration plan` writes a migration; `db migrate` applies it | not run |
| Prisma 8: [migration files](https://www.prisma.io/docs/orm/reference/migration-api) | a folder has `migration.ts`, `ops.json`, `migration.json`; Node 24.11 or newer runs `migration.ts` with no build step. The page says nothing of the emitted contract under type stripping | not run |
| [Drizzle node:sqlite](https://orm.drizzle.team/docs/connect-node-sqlite) | install `@rc`; existing client; sync and async APIs | agrees |
| [Drizzle generate](https://orm.drizzle.team/docs/drizzle-kit-generate) | snapshot diff, rename prompts | agrees; without a terminal a rename exits 2 and wants `--hints` |
| [Drizzle transactions](https://github.com/drizzle-team/drizzle-orm-docs/blob/main/src/content/docs/sqlite/transactions.mdx) (Context7) | `await db.transaction(async ...)` | **unsafe here**, see below |

Only Drizzle is prototyped. The one question for a second prototype, whether a generator with no dependency could meet the goal so that no release candidate is needed, is answered by argument and not by a measurement (see [below](#the-in-repo-generator)).

## The prototype

`primary/schema.ts`, `home-patches.ts` and `outbox.ts` cover `homePatchOf`, the write of `completeHomePatch`, `savedResult` and `once`. `run.mjs` copies them to scratch beside the product's unchanged `connection.ts`, `migrations.ts` and `locks.ts`. `orders` holds only three columns there.

`primary/schema.ts` holds revision 2. The script removes its `patch_path` line in scratch, generates, restores the line and generates again, both times with

```sh
node node_modules/drizzle-kit/bin.js generate --dialect sqlite --schema primary/schema.ts --out primary/out
```

Both SQL files are in `primary/migration.sql`, compared on each run. The whole diff from revision 1 to 2:

```sql
ALTER TABLE `home_patches` ADD `patch_path` text;
```

It is applied with `DatabaseSync.exec`: revision 1, then a seeded `orders` and `home_patches` row, then the diff. The same two strings also go through the product's `openDb` in the sections on rebuilds and baselines.

Results (local):

```
columns before the diff: ["order_id","base_commit","attempt_id","ready_at","reviewed","proposed_path","tree"]
row after the diff: {"order_id":"t/o","base_commit":"base",...,"reviewed":0,...,"patch_path":null}
missing row: undefined
read: {"base":"base","patch":null,"reviewed":false,"proposed":null,"tree":null}
first call: {"result":{"n":1},"repeated":false}
repeat: {"result":{"n":1},"repeated":true}
a throw in the callback: neither the key nor the write stayed
an outer rollback after a successful inner call: neither stayed
a typed write for a missing row: changes nothing and does not throw
no key, twice: [{"result":1,"repeated":false},{"result":2,"repeated":false}]
a null result, twice: [{"result":null,"repeated":false},{"result":null,"repeated":true}]
a keyed callback that returns undefined throws, and neither stays: NOT NULL constraint failed: command_keys.result
every nullable column set, reviewed = 1: {"base":"base","patch":"patch.diff","reviewed":true,"proposed":"p","tree":"t"}
savedResult of no key: undefined
second handle, transaction(): {"errcode":5,"message":"database is locked"}
readSnapshot: typed reads stayed on one state
locked() while held: true after 0.1 ms
after release: false
```

Each rollback probe now requires the very error it throws to come out, so an earlier failure fails the run. This found a wrong result of earlier attempts: the inner call of the outer-rollback probe returned `undefined`, its key insert failed on `NOT NULL`, and the probe took that error for its own. The inner call now returns a value and is asserted to succeed before the outer throw. The outcome in the output above is from that corrected probe.

The read, write and keyed operations have no cast on a row field. `once` has one cast, `saved as T`, on the decoded JSON, as the product does. All are synchronous: `first.then` is undefined.

`tsc --noEmit` with the repository's options (`erasableSyntaxOnly`) exits 0. With the `@ts-expect-error` lines removed, it rejects all six: an unknown column, a number in a text column, a missing required column, an unknown result field, a nullable read into `string`, and a result used as a promise.

### What to watch

1. **Drizzle's `transaction()` with an async callback commits at once.** `async callback: its write stayed although it threw: true`. It also fails inside ours (`cannot start a transaction within a transaction`). Use only `transaction()` of `connection.ts`. Ours accepts an async callback too: `still open on return: false`.
2. **Query errors are wrapped.** `{"class":"DrizzleQueryError","errcode":null,"causeErrcode":1555}`. Code that catches `errcode` around a Drizzle query must read `cause.errcode`. The five `errcode` checks in `src/` must be rechecked when their statements move. Error **messages** are wrapped too, which breaks `admission.ts` (see [Callers](#callers)).
3. **A generated table rebuild fails in `openDb`.** Making `orders.repo` nullable gives `PRAGMA foreign_keys=OFF; ... DROP TABLE orders ...`. That pragma does nothing inside a transaction, so with a referencing row: `openDb with a referenced row: FOREIGN KEY constraint failed`, and the version stays 2. Such a change needs a change to `openDb`: the same SQL applies with `PRAGMA foreign_keys = OFF` before `BEGIN` and a `foreign_key_check` before `COMMIT` (`the same SQL with foreign keys off outside the transaction: applies, rows stay, foreign_key_check is empty`). A hand-written migration cannot turn the pragma off from inside the transaction either.
4. **JSON stays untyped.** A stored `{"other":true}` is returned as `T` unless `once` gets a check: `the saved result of say odd has another shape`. The product's cast has the same hole.
5. **Drizzle's migrator is incompatible with ours.** It records in `__drizzle_migrations`; `openDb` then says `is not a factory database`.
6. **Library types** need `skipLibCheck` (already on): with it off, 3 errors in `drizzle-orm` declarations.

### The in-repo generator

Not prototyped. **Blocker:** `node:sqlite` returns rows of unknown columns, and a statement is a string that `tsc` does not check. To type reads and writes from one schema, the generator would also need a query builder that ties selected columns, conditions and written values to that schema, for the query shapes of the [inventory](#inventory) (joins, `json_*`, upserts, recursion). That is a library of our own, not something to show in one session, and a diff with row types alone would not meet the goal. This is a judgement from the API's shape, not a measured result. Hand-written SQL diffs and a builder's cost were not estimated. Its earlier partial artifacts and runner section are removed.

## Migrations

### Start from the real schema

`drizzle-kit pull` on a database made by replaying all 71 migrations, then `generate` from the pulled schema (local):

```
tables: replayed 47, regenerated 47
columns: replayed 405, regenerated 405, not reproduced 2
  regenerated instead: operations:operation_id|TEXT|1|null|1  operations:repo|TEXT|1|null|2
foreignKeys: replayed 38, regenerated 38, not reproduced 0
checkTexts: replayed 34, regenerated 34, not reproduced 0
indexTexts: replayed 3, regenerated 3, not reproduced 0
autoincrement: replayed 2, regenerated 2
```

`pull` is **not** equivalent. Two of the properties differ:

- The primary key of `operations` comes back as `(operation_id, repo)` and must be `(repo, operation_id)`.
- 8 of 51 keys are missing. One is that primary key. The other seven are inline `UNIQUE` constraints, which `pull` leaves out of the schema file: `orders(repo, slug)`, `tasks(order_id, n)`, `proofs(order_id, name, commit_sha)`, `intents(subject_id, state_key, kind)`, `packets(subject_id, state_key)`, `milestones(subject_id, name)` and `features(repo, target)`. Without them, for example, two orders could get one slug. Earlier attempts compared only indexes that have SQL text and missed all seven.

The correction goes in the **schema file**, not in the SQL: the runner swaps the key columns and adds the seven `unique().on(...)`. Kit's baseline from the corrected schema then equals the replayed database in every property compared: tables; each column's name, type, `NOT NULL`, default and primary key position; column order; foreign keys and their actions; CHECK texts; index texts; every unique or indexed key with its collation and direction; `AUTOINCREMENT`; `STRICT` and `WITHOUT ROWID`; `ON CONFLICT`, `COLLATE`, `DEFERRABLE` and generated-column clauses (none on either side); triggers and views (none). The claim is bounded to those. SQL text outside them, and behavior, were not compared. Enum lists in `text({ enum })` are types only and make no CHECK. Run by hand, `pull` logs `0 check constraints fetched`, but all 34 are in the result.

### Two routes

| Route | Evidence (local) | Cost |
|---|---|---|
| Keep the 71 migrations and append Kit's diffs, starting from a snapshot of the corrected schema | measured with the uncorrected pulled snapshot: unchanged schema: `No schema changes`; one added column: `ALTER TABLE orders ADD spike_column text;`, which applies to the replayed database | none for existing databases |
| Restate one baseline | prefixes below | existing databases must be moved away first; the release guard does not refuse all of them |

The owner has decided that every floor starts fresh at the first update, so restating is open and matches backlog item 25. **The fresh-floor assumption covers that first update only.** After it, every migration is appended and existing databases are upgraded.

The baseline would be Kit's SQL from the corrected schema, as one string. Version and DDL commit together because `openDb` runs the migrations and the `UPDATE schema_version` in one `BEGIN IMMEDIATE` transaction. Protocol 1 is unchanged: one digest of the exact bytes of each string, so any edit of an earlier string, even whitespace, is a changed prefix. A schema file does not change a digest; only the stored SQL does.

```
a failing migration: version stays 1 and the column it added is gone
appended migration on an equal prefix: opens at version 2
older list on the newer database: <scratch>/floor.sqlite has schema version 2, newer than this churn
```

### The release switch with its own functions

`run.mjs` runs the product's `take` and `rollBack` from `release-switch.ts` in two setups: in a copy of `packages/cli/src` whose only change is `db/migrations.ts` (Kit's restated baseline), and, for the last three lines below, in the worktree's own source with the legacy list. Both use throwaway `CHURN_STATE_DIR`, `CHURN_CONFIG_DIR` and `HC_SESSION`. The release folders are empty stand-ins. `release-info` is run from this worktree's `main.ts`. `churn update` was not run.

```
release-info of the worktree: {"protocol":1,"digests":71,"first":"a7952bbf780d"}
first update over a legacy database: commit floor cannot open <state>/churn.sqlite, which has schema version 71. ...
first update after the legacy database was moved away: selected floor
rollback after the first update: there is no previous release to roll back to
changed baseline: commit edited cannot open <state>/churn.sqlite, which has schema version 1. ...
appended migration, database still at 1: rollback selects floor
rollback with the database at 2: commit floor cannot open churn.sqlite. `churn update --rollback --restore-backup` puts them back ...
with restore: selects floor, database at 1, rows written after the switch kept: 0
first update over the new baseline less one index, at version 1: selected floor, not refused
first update over an existing empty SQLite file: cannot read <state>/blank/churn.sqlite: no such table: schema_version
legacy checkout, candidate with the restated baseline, database at 1: commit floor cannot open <state>/legacy-one/churn.sqlite, which has schema version 1. ...
legacy checkout, database at 0: selected floor
legacy checkout, no database: selected floor
```

Two parts of the switch bear on compatibility, and they must be kept apart:

1. **It reads each database's version.** `dbDirs` lists every database file that exists, and `versionOf` queries `schema_version`. An existing empty SQLite file has no such table, so the update is refused here, before any comparison (local, the empty-file line above).
2. **The prefix predicate `opens(target, by, version)`** needs `version <= target.length` and `target.slice(0, version)` equal to `by.slice(0, version)`.

**What `by` is at the first update.** `release-update.ts` takes the source from `sourceOf(undefined)`, which is the checkout that runs. It resolves the requested commit (by default the tip of the default branch), prepares a candidate from it, and passes the candidate's schema to the running code's `take`. With no selection, `take` uses `by = schemaOf(migrations)` of **the running checkout**, not of the candidate. `release-update.ts` was read, not run.

So the prefixes agree only on a precondition: **the running checkout's first `version` migrations equal the candidate's**, for each database.

| Running checkout, with a one-string candidate | Database version | Result |
|---|---|---|
| already has the restated baseline (the copied source) | 1 | accepted, even with one index removed (run) |
| still has the legacy list | 1 | refused by the prefix comparison (run) |
| still has the legacy list | 0 | accepted: both prefixes are empty (run) |
| either | 2 or more | refused by the count (run at 71, copied source) |
| either | no database file | nothing to compare, so accepted (run with the legacy list) |

The acceptance of a version-1 database is therefore limited to the tested setup, where the running checkout already has the restated baseline. There it shows that the predicate compares migration digests and not a database's actual schema. It does not show that a database of any schema gets through: other checks or statements may fail on it. By reading the code, that setup also passes a database at version 0 that has `schema_version`; that was not run.

The fresh-floor premise, that no existing state is kept, is the owner's decision and not something the release guard enforces. The guard refuses or accepts by what is on disk, as above. With a legacy checkout, a database at version 1 or more must be moved away before the first update, and one at version 0 is not refused. A refusal at 2 or more covers an installation at the current schema (71).

`openDb` compares counts too. Once the new list is 71 strings long, a legacy database at 71 that is copied back would be taken as current. (Read from the code; not run.) Numbering the new list above the legacy count, or a new database file name, would close this.

The existing case "a database of a newer schema version is refused" in `curate.test.ts` was read only. By reading `openDb`, a checkout that runs without a selected release would refuse an old database at version 2 or more as soon as the one-string baseline is checked out; one at version 1 would be taken as current.

### Appending a migration

**The product retains Kit's snapshot.** `generate` diffs the schema file against the `snapshot.json` of an earlier folder, not against `migrations.ts` or a database. On a clean checkout (the runner copies only the schema file and the chosen folders into an empty directory):

```
files of the folder: ["migration.sql 22000 bytes","snapshot.json 123268 bytes"]
unchanged schema, baseline folder kept: No schema changes, nothing to migrate
one added column, baseline folder kept: ALTER TABLE `orders` ADD `spike_column` text;
the same change, no folder kept: 47 CREATE TABLE statements, not a diff
second added column, 2 folder(s) kept: ALTER TABLE `orders` ADD `spike_second` text;
second added column, 1 folder(s) kept: ALTER TABLE `orders` ADD `spike_second` text;
```

Recommended procedure:

1. Once, commit the schema file with its eight corrections, and the folder that `generate` writes from it. Its `migration.sql` is the baseline string, so SQL and snapshot agree. Never fix the SQL by hand alone: the snapshot would keep the old shape, and a later diff or rebuild would start from it.
2. To change the schema, edit the schema file, run `generate` against the committed folder, copy the new `migration.sql` into `migrations.ts` as a new string, and commit the new folder in place of the old. The latest folder was enough here, and keeps one 123 KB snapshot rather than one for each migration.
3. On the keep-the-migrations route, commit the folder of the corrected schema but append none of its SQL.
4. If a migration's SQL must be written or edited by hand, change the schema file and snapshot to match (`generate` still writes the snapshot; replace only the SQL).

Regenerating the predecessor in scratch from the previous commit's schema file would also give Kit a snapshot, but makes each migration depend on Git history and on the same Kit version, so it is not recommended. It was not tried.

A check should fail when `generate` on the committed schema and folder does not say `No schema changes`, when the array lags the folder, and should apply each new migration to a database with rows (see the rebuild failure above). The first of these starts a process, which the repository's rules count as an integration test, and new integration work is paused: where it runs is for order 1 to settle. Never edit or regenerate an earlier string. Not tried: two branches that each add a migration, and hand-edited SQL beside a generated snapshot.

Not run: `churn update`, a real release clone or its checks, or integration tests.

## Recommendation

| Question | Recommendation | Basis |
|---|---|---|
| Which tool | Drizzle ORM, with Drizzle Kit only to write SQL | local: typed operations on our handle, no build step |
| When | Adopt now only if the owner accepts a pinned release candidate as a dependency of every release. Otherwise wait for 1.0 and change nothing | `drizzle-orm` 0.45.4 has no `node:sqlite` driver; the generator of our own does not type queries |
| Transactions | Only `transaction()`, `readSnapshot()` and `openDb` of `connection.ts` | local: Drizzle's async `transaction()` committed a write although its callback threw |
| Table rebuilds | Order 1 adds the test on a filled database. Change `openDb` with the first migration that rebuilds a table, or in order 1 if the owner wants it ready | local: the generated rebuild fails in `openDb` |
| Baseline | Correct the pulled schema and commit Kit's folder in order 1. Restate the baseline there if that lands before the first update. Afterwards, keep the chain and append | the first update is the only fresh floor |
| Raw SQL | Keep it where the table is not known or the database may be old | see [Callers](#callers) |

An ADR is needed for the dependency (ADR 0003 pins versions). It is not written here. If the release candidate is refused, nothing in the repository has to change.

## Moving the product

### What the order of work depends on

- `ls packages/cli/src/db` lists 26 modules, as `db.ts` and `run.mjs` do. 12 of them form one runtime import cycle: `attempt-claims attempts features home-patches lead merges orders owner-gates owner-stops requests supervision tasks`.
- Type-only edges: `attempts->test-line events->orders orders->requests queue->events reporting->full-runs repository-records->merges requests->test-line`.
- **The cycle does not constrain the order.** `Db` stays `DatabaseSync` and `orm(db)` wraps the handle, so exports, signatures and imports between modules stay. A converted module only adds imports of the schema and `orm`, which import nothing from the cycle. Raw and typed statements share one transaction. So any module can move alone.
- The one hard edge is the schema: order 1 comes first. Orders 2 to 8 are independent of each other; their numbering is a suggested order, simple modules first.
- The coupling that does exist is SQL text that one module exports and others splice into their queries:

| Fragment | Defined in | Imported by |
|---|---|---|
| `isCharged` | `attempts` | `orders queue` |
| `isPendingStop` | `attempts` | `attempt-claims owner-stops queue reporting` |
| `unfinished` | `attempts` | `owner-stops reporting` |
| `isOwnerInput` | `orders` | `attempts merges reporting tasks` |
| `isWaiting` | `orders` | `lead queue` |
| `isUnfinished` | `orders` | `lead merges owner-stops` |
| `hasStarted` | `orders` | `lead` |
| `isHeld` | `owner-stops` | `lead queue` |
| `isSettled` | `owner-stops` | `home-patches merges tasks` |
| `queuedTasks`, `startable` | `queue` | `reporting` |

These stay string exports, and a typed query takes one as `sql.raw(isSettled)` (local: `select "task_id" from "tasks" where (state = 'passed' OR retired_at IS NOT NULL)`). Their column names are then unchecked. Typing them is optional work that is not in the count.

### Work orders

| Order | Content | Modules | `prepare`/`exec` calls |
|---|---|---|---|
| 1 | ADR, pinned dependencies, schema file with the eight corrections, Kit's folder, `orm`, baseline decision, schema-agrees and filled-database tests | `migrations connection locks` | 15 (they stay raw) |
| 2 | Shared operations | `outbox events metrics proofs test-line full-runs repository-records runtime-waits` | 92 |
| 3 | Attempts | `attempts attempt-claims` | 70 |
| 4 | Orders and features | `orders features tasks home-patches lead` | 82 |
| 5 | Owner actions | `owner-stops owner-gates` | 55 |
| 6 | Landing and requests | `merges requests supervision` | 78 |
| 7 | Delegation and scheduling | `delegation queue` | 48 |
| 8 | Reporting | `reporting` | 18 |

**Count: 8**, not the provisional 5: the 12 cycle modules have 285 statements, and four orders of 55 to 82 are reviewable one by one. The 458 calls are all text matches of `.prepare(` and `.exec(`.

**Size estimate, low confidence:** 2,000 to 3,500 changed lines, and `attempts` alone may pass 400. It rests on the two sampled modules (2 statements each from modules of 9 and 8 calls) at about 5 to 8 changed lines for each statement. The samples have no join of more than two tables, no built-up SQL and no recursion, so the estimate for orders 3 to 8 is the weaker one. A feature step stops above 1,200 changed lines, so one order should not grow much past the sizes above. Backlog item 25 says 1 to 2 days, which this spike did not check.

### Inventory

In the order of the work orders. Imports are the modules of `db/` (`c` is `connection`); *italics* are type-only. Query shapes come from reading the statements. Callers are the files of `src/` that import from `db.ts`, without `.ts`.

| # | Module | Imports | Query shapes and cost drivers | Callers in `src/` |
|---|---|---|---|---|
| 1 | `migrations` | none | 71 SQL strings; stays SQL | `main onboard periodic-full-checks release-switch state` |
| 1 | `connection` | `migrations` | pragmas, `BEGIN`, `sqlite_schema`; stays raw | 34 files; also `driver.ts` imports `now` directly |
| 1 | `locks` | none | `BEGIN IMMEDIATE` on its own file; no change | `allowance attempt check checks codex-meter curate delegated-blockers detach home lead-run merge onboard order reconcile release-check-turn release-guard state supervision-state supervision-wake test-line wake worker-allowance` |
| 2 | `outbox` | c | inserts, cursor page; `json_extract`, `json_each`, `sqlite_sequence`, `DO NOTHING` | `admission curate driver-floor main order supervision-state` |
| 2 | `events` | c, *orders* | reads by `rowid`, `UNION ALL` existence tests | `foreman order wake` |
| 2 | `metrics` | c | restore and backfill `INSERT ... SELECT`; 6 JSON, `INSERT OR REPLACE`, `SELECT *` | `merge restore-landings restore-usage` |
| 2 | `proofs` | c | `INSERT ... SELECT` with `iif`, upsert; `json_each` over event payloads | `attempt checks delegated-report merge` |
| 2 | `test-line` | c `locks` | queue rows by `seq`; column list built as text | `release-check-turn test-line` |
| 2 | `full-runs` | c `locks test-line` | state updates; upsert on a partial index, `RETURNING`, `UNION` | `curate dashboard-data full-check main periodic-full-checks reconcile` |
| 2 | `repository-records` | c `full-runs locks test-line`, *merges* | copy and delete by table name, `SELECT *`, `INSERT OR IGNORE`, 27 `${`; **stays raw in part** | `dashboard-data driver-floor full-check home main move start state wake worker-allowance worker-harness` |
| 2 | `runtime-waits` | c `full-runs` | simple rows; `INSERT OR REPLACE`, `sqlite_schema` probe | `dashboard-data detach lead-run main merge pending-runtime-update periodic-full-checks reconcile start wake worker-allowance` |
| 3 | `attempts` | c `locks orders outbox owner-stops`, *test-line* | 59 calls: state updates, 12 joins, upserts, `rowid`, `substr` | `attempt check checks curate delegated-report delegated-spend driver merge order reconcile rejection report session start supervision-state wake` |
| 3 | `attempt-claims` | c `attempts outbox owner-stops runtime-waits` | claim inserts; composed `${` conditions, `DO NOTHING` | `start` |
| 4 | `orders` | c `attempts events features merges outbox owner-gates`, *requests* | `SELECT *`, history reads by `rowid`; 16 `${` | `attempt check curate delegated-blockers delegated-hand-in delegated-spend detach foreman full-check home memory merge order prompt reconcile report restore-landings restore-usage start state supervision-state wake` |
| 4 | `features` | c `orders requests tasks` | hand-in inserts across several tables, 4 joins, `MAX` | `check curate delegated-report merge session start wake` |
| 4 | `tasks` | c `attempt-claims attempts events features orders owner-gates owner-stops` | next `n`, settled tests; 5 `json_extract`, 21 `${` | `foreman prompt supervision-state wake` |
| 4 | `home-patches` | c `attempts merges owner-stops` | sampled; 3 joins, numbered parameters | `attempt home merge start wake` |
| 4 | `lead` | c `orders owner-stops` | **`WITH RECURSIVE`** cycle test, 24 `${` | `delegated-blockers detach lead-pi lead-run lead reconcile wake` |
| 5 | `owner-stops` | c `attempts features lead owner-gates orders` | 39 calls, 48 `${`, `INSERT OR REPLACE`, `json_each` | `delegated-blockers order wake` |
| 5 | `owner-gates` | c `attempts events features orders outbox` | 4 `json_extract`, `rowid` subqueries | `delegated-blockers merge order start wake` |
| 6 | `merges` | c `attempts events features home-patches locks orders outbox owner-gates owner-stops test-line` | 31 calls: existence tests, numbered parameters, `rowid`, `INSERT OR REPLACE` | `delegated-report foreman memory merge pending-runtime-update periodic-full-checks reconcile wake` |
| 6 | `requests` | c `outbox supervision`, *test-line* | request and entry rows; `UNION`, numbered parameters | `attempt curate dashboard-data delegated-blockers delegated-hand-in delegated-intake delegated-report driver-floor merge order periodic-full-checks state supervision-state` |
| 6 | `supervision` | c `attempts events locks merges orders owner-stops` | 5 upserts, one with a `WHERE`; CTE, `json_group_array` | `delegated-blockers delegated-report delegation detach grant-run order supervision-state supervision-wake wake` |
| 7 | `delegation` | c `orders requests` | `SELECT *` rows mapped by hand, 7 joins | `attempt curate delegated-blockers delegated-hand-in delegated-intake delegated-report delegated-spend delegation detach driver-floor grant-run merge order start supervision-state supervision-wake` |
| 7 | `queue` | c `attempt-claims attempts orders owner-stops runtime-waits`, *events* | 9 joins, `GROUP BY`, exported fragments | `foreman order reconcile start wake worker-allowance` |
| 8 | `reporting` | c `attempts events features home-patches locks merges orders owner-stops proofs queue repository-records test-line`, *full-runs* | 10 joins, 10 JSON, `rowid`, `UNION`, `sqlite_schema` | `dashboard-data driver-floor main release-guard report restore-landings timing` |

What the typed builder does with the hard shapes, on the 47-table schema (local, section "query shapes"):

- A self join through `alias()`, `json_extract` and `json_each` as `sql` fragments, ordering by `rowid` as `sql`, and `ON CONFLICT ... WHERE ... DO NOTHING` on a partial index all build.
- The type of `sql<string | null>` is an assertion that nothing checks. The word `rowid` appears 112 times in `db/` (`rg -o '\browid\b' packages/cli/src/db`).
- The insert builder has no `OR REPLACE` or `OR IGNORE`. The 6 `OR REPLACE` statements become `onConflictDoUpdate` (not the same: `OR REPLACE` deletes the old row) or stay raw; the `OR IGNORE` of `repository-records` is built by table name and stays raw.
- Not tried: `WITH RECURSIVE`, `json_group_array`, `INSERT ... SELECT`.

SQL outside `db/` on the factory database: 2 statements in `admission.ts` and 4 in `onboard.ts`. Both read databases that may be old, so they should stay raw. The other matches are pragmas and probes.

### Callers

| Function | Callers | Change needed |
|---|---|---|
| `homePatchOf` | `wake` (3), `start`, `merge`, `db/merges`, `db/reporting` | none if the shape `row && {...}` stays |
| `readyHomePatches` | `home` | none |
| `savedResult` | `admission`, `curate`, `once` | **`admission.ts` must change**, or `savedResult` stays raw |
| `once` | `curate` (new, answer, hand-in, discard), `order` (`say`) | none |

`admission.ts` calls `savedResult` on a database from before command keys and passes over the error only if its message matches `/no such table/`. The typed query throws another message:

```
savedResult on a database without command_keys: message matches /no such table/: false
its message: Failed query: select "result" from "command_keys" where (("command_keys"."comman
its cause: no such table: command_keys
```

The same holds for `errcode`. More generally, a typed `select()` with no field list names every column of the latest schema, so **code that reads an older database** (`openDbToResolve`, `openAsIs`: `admission`, `runtimeWaitsAsIs`, `activeRows` under the release guard) must name only columns that every supported version has, or stay raw. A fresh floor does not remove this: after the first appended migration, the new release reads databases one version behind before it upgrades them.

Other impact: the index `db.ts` and the `migrations: string[]` export stay. Tests keep working while the SQL schema is the same: `rg -c '\.prepare\(|\.exec\(' packages/cli/test` counts 788 matching lines in 143 files. The prototype keeps WAL, foreign keys, the busy timeout, synchronous commit and rollback, `BEGIN IMMEDIATE`, read snapshots, nested transaction reuse and the separate lock database, because it keeps the code that does them.

## Cost

Same compiler and options, 7 runs in each run of the script. Median total seconds of four runs of the script; counts did not change.

| Sample | Median total s, range over 4 runs | Files | Types | Instantiations | Memory |
|---|---|---|---|---|---|
| raw, three operations | 0.022 to 0.032 | 187 | 486 | 39 | 36 MB |
| Drizzle, three operations | 0.037 to 0.043 | 601 | 3,916 | 8,619 | 63 MB |
| Drizzle, 47 tables, one select over them | 0.045 to 0.059 | 601 | 8,081 | 23,507 | 65 MB |
| Drizzle, six hard query shapes | 0.046 to 0.051 | 601 | 7,807 | 17,792 | 65 MB |

The minimum and maximum of single compiles over those runs were 0.020 and 0.132 s.

The fifth attempt's last run gave medians of 0.025 (raw), 0.051 (Drizzle, three operations), 0.047 (47 tables) and 0.042 s (hard shapes), with the counts of the next paragraph, and start-up medians of 27 and 53 ms. The sixth attempt's run gave 0.020, 0.037, 0.048 and 0.041 s in the table's order, and start-up medians of 23 and 51 ms.

The fourth attempt's run gave medians of 0.030 (raw), 0.068 (Drizzle, three operations: above the range in the table), 0.056 (47 tables) and 0.063 s (hard shapes). Its counts were those of the table except for 8,083 and 23,521 (47 tables) and 7,808 and 17,794 (hard shapes), after a column was added to the product's schema. Elapsed times this small vary with the machine's load, so read them as tens of milliseconds, not as a ratio. Raw and Drizzle with three operations are the like-for-like pair.

`packages/cli` today, three runs of `node_modules/.bin/tsc -p packages/cli/tsconfig.json --extendedDiagnostics`: 0.219 to 0.244 s, 202,272 instantiations, 224 MB. Three runs with `--noEmit` on the final tree: 0.234 to 0.282 s, 203,480 instantiations, 225 MB.

**Full-repository estimate, unverified:** at roughly 1,000 to 3,000 instantiations for each converted query, 458 calls could add 0.5 to 1.4 million, several times today's count. Elapsed time should stay near a second or so; measure it after order 2.

Start-up (15 runs, median, same four runs): a process that imports `node:sqlite` takes 26 to 30 ms, and one that imports `drizzle-orm/node-sqlite` and `sqlite-core` takes 56 to 62 ms (29 and 62 in the last run). Every `churn` command would pay about 30 ms more. Query speed was not measured.

## Not verified

- Behavior of 1.0 final, or of later release candidates.
- Any Prisma 8 command, and Node 24 loading of its emitted contract.
- Concurrent writers in separate processes; contention was two handles in one process.
- Conversion of any module beyond the four sampled functions.
- A generated migration that renames or drops a column.
- Equivalence of the corrected baseline beyond the properties listed under [Start from the real schema](#start-from-the-real-schema).
- A first update or rollback with real release folders, `npm ci` and checks. `update()` of `release-update.ts` was not run.
- A legacy database copied back once the new list is as long as the old one.

## Factory check

Bare `churn check`, with no integration file selected, exit 0. It does not run this spike; `run.mjs` above does.

```
typecheck passed
unit passed: no files to run
rules passed: no files to run
```

The fifth attempt fixed review findings F1 to F6. It changed `run.mjs` and this report, removed the two `secondary/` files, and ran bare `churn check` with no integration file selected on the final artifacts: the same three lines. `run.mjs` ended `All assertions passed.`, and `tsc --noEmit --project tsconfig.json` in its scratch project exited 0. No integration test was run, added or repaired.

The sixth attempt fixed review finding F7: it added the legacy-checkout cases to `run.mjs` and corrected [the release section](#the-release-switch-with-its-own-functions). `node spikes/db-schema/run.mjs` exited 0 and ended `All assertions passed.` Bare `churn check`, with no integration file selected, printed the same three lines. No integration test was run, added or repaired.

## Scratch and failed attempts

Manual installs and probes are in `/tmp/dbspike.VbmKOU`; each run of `run.mjs` adds a `db-schema-*` directory under `$TMPDIR`. Nothing was installed into the repository beyond `npm ci`. One run of `run.mjs` stopped with `npm error code ERESOLVE` because it pinned `temporal-polyfill` 1.0.1 below the peer range `^1.0.8`; it now pins 1.0.9. The third attempt added `db-schema-*` directories under `$TMPDIR` and nothing else outside the repository but redirected run logs there. The fourth attempt's run used `$TMPDIR/db-schema-lTVFcy` (`$TMPDIR` was `/var/folders/q5/jwy1zxvn3r7gyh7wsgtrbm3r0000gp/T`). The fifth attempt's runs added `db-schema-*` directories there (the last: `db-schema-SA3CG6`) and put its run log and edit scripts under `/tmp/db-*`. The sixth attempt's run used `db-schema-pZhaKX` there, with its log at `/tmp/db-run-spiker6.log` and its edit script at `/tmp/db-edit-spiker6.py`. API credit: 0.
