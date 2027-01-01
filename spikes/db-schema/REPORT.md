# Spike: one typed schema for the database

Backlog item 25 (the plan calls it 26; the entry was renumbered). 2027-01-01. API credit spent: 0. This report makes no binding choice.

## Answer

- **Drizzle 1.0.0-rc.6 can do the job**: one schema file, generated SQL diffs and typed queries on our own `DatabaseSync`, run by Node 24 type stripping with no build step.
- **The catch is that it is a release candidate.** Stable `drizzle-orm` 0.45.4 has no `node:sqlite` driver.
- **Use Kit only to write SQL.** Keep our `migrations` array, `openDb` and `transaction()`.
- **Prisma is excluded**: its transaction API is async.
- **An in-repo generator is not enough**: a small one types rows but not queries.

Recommendation: take Drizzle if the owner accepts a pinned release candidate as a runtime dependency (ADR 0003 pins them, so this needs an ADR). Otherwise wait for 1.0.

## Rerun

```sh
node spikes/db-schema/run.mjs            # re-executes itself with ~/.nvm Node 24.20.0, or set NODE24
UPDATE=1 node spikes/db-schema/run.mjs   # also rewrites the two migration.sql files
```

It needs the npm registry, makes a fresh directory under `$TMPDIR` on each run and leaves it there. It prints that path as `scratch:`, and the typecheck can be repeated there:

```sh
cd <scratch> && node node_modules/typescript/bin/tsc --noEmit --project tsconfig.json
```

The script runs that command itself; the `cd` form above was not typed separately. Outputs below are from its last run, which ended `All assertions passed.` with exit 0, except the `packages/cli` compile times, which were measured by hand. "Local" means that command showed it; "documented" means a page says it and no command here checked it.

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

| | Prisma 8 (`orm-sqlite` 8.0.1-ea.0) | Drizzle 1.0.0-rc.6 | In-repo generator |
|---|---|---|---|
| Writes the SQL diff | `prisma migration plan` (documented) | `drizzle-kit generate`, from snapshots (local) | `diff()` in `secondary/schema.ts` (local) |
| Applies it | `prisma db migrate` (documented) | our `openDb` (local); its migrator is not used | our `openDb` |
| Owns the connection | Prisma, from a path (local, source) | us (local) | us |
| Owns the transaction | Prisma: async, plain `BEGIN` (local, source) | us; its own `transaction()` must not be used (local) | us |
| Generation | `prisma contract emit` (documented) | `generate --dialect sqlite --schema ... --out ...` (local) | none |
| Artifacts | `contract.json`, `contract.d.ts`, migration folders (documented) | `<time>_<name>/{migration.sql,snapshot.json}` (local) | SQL text |
| Runtime dependencies | several `@prisma/orm-*` packages | `drizzle-orm`, no dependencies, 10 MB (local) | none |
| Development dependencies | `prisma` CLI | `drizzle-kit`, no dependencies, 7.5 MB (local) | none |
| Build step | emit before commit, none at start (documented) | none (local) | none |
| Verdict | excluded | primary prototype | second prototype, not enough |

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

So Prisma 8 for SQLite is early access, is async, takes a path and not our handle, and begins deferred transactions. Prisma 7.10.1 generates a client (9 `.ts` files for a one-model schema), its `$transaction` returns a promise, and its local SQLite adapter depends on `better-sqlite3`, a native module. Neither Prisma version was run against a database. That Prisma 8 needs no generation at release start is documented, not tested; the exclusion does not rest on it.

Commands that failed while looking, each exit 1: `npm view @prisma/orm-sqlite@8.0.1 version` (`E404 No match found for version 8.0.1`), the same for 8.0.0, and `npm view @prisma/adapter-node-sqlite versions` (`E404 Not Found`).

### Documentation and what differed

| Source | Says | Local |
|---|---|---|
| [Node 24 SQLite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html) | release candidate (1.2); synchronous; `timeout`, `enableForeignKeyConstraints` | agrees |
| [Node 24 TypeScript](https://nodejs.org/docs/latest-v24.x/api/typescript.html) | type stripping stable; no enums or parameter properties; no `.ts` under `node_modules`; extensions required | prototype ran with empty `execArgv` |
| [Prisma SQLite](https://www.prisma.io/docs/orm/overview/databases/sqlite), [Migrate](https://www.prisma.io/docs/orm/prisma-migrate) | the fetched pages describe Prisma **7** | Prisma 8 claims here come from Context7 (`/websites/prisma_io`) and the package |
| [Drizzle node:sqlite](https://orm.drizzle.team/docs/connect-node-sqlite) | install `@rc`; existing client; sync and async APIs | agrees |
| [Drizzle generate](https://orm.drizzle.team/docs/drizzle-kit-generate) | snapshot diff, rename prompts | agrees; without a terminal a rename exits 2 and wants `--hints` |
| [Drizzle transactions](https://github.com/drizzle-team/drizzle-orm-docs/blob/main/src/content/docs/sqlite/transactions.mdx) (Context7) | `await db.transaction(async ...)` | **unsafe here**, see below |

A second prototype was justified by one question: can a generator with no dependency meet the goal, so that no release candidate is needed? The answer is no (see below).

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

The read, write and keyed operations have no cast on a row field. `once` has one cast, `saved as T`, on the decoded JSON, as the product does. All are synchronous: `first.then` is undefined.

`tsc --noEmit` with the repository's options (`erasableSyntaxOnly`) exits 0. With the `@ts-expect-error` lines removed, it rejects all six: an unknown column, a number in a text column, a missing required column, an unknown result field, a nullable read into `string`, and a result used as a promise.

### What to watch

1. **Drizzle's `transaction()` with an async callback commits at once.** `async callback: its write stayed although it threw: true`. It also fails inside ours (`cannot start a transaction within a transaction`). Use only `transaction()` of `connection.ts`. Ours accepts an async callback too: `still open on return: false`.
2. **Query errors are wrapped.** `{"class":"DrizzleQueryError","errcode":null,"causeErrcode":1555}`. Code that catches `errcode` around a Drizzle query must read `cause.errcode`. The five `errcode` checks in `src/` must be rechecked when their statements move.
3. **A generated table rebuild fails in `openDb`.** Making `orders.repo` nullable gives `PRAGMA foreign_keys=OFF; ... DROP TABLE orders ...`. That pragma does nothing inside a transaction, so with a referencing row: `openDb with a referenced row: FOREIGN KEY constraint failed`, and the version stays 2. Such a change needs a hand-written migration or a change to `openDb`. A test that applies each migration to a database with rows would catch it.
4. **JSON stays untyped.** A stored `{"other":true}` is returned as `T` unless `once` gets a check: `the saved result of say odd has another shape`. The product's cast has the same hole.
5. **Drizzle's migrator is incompatible with ours.** It records in `__drizzle_migrations`; `openDb` then says `is not a factory database`.
6. **Library types** need `skipLibCheck` (already on): with it off, 3 errors in `drizzle-orm` declarations.

### The in-repo generator

`secondary/schema.ts` makes the same revision 1 and diff, applies them, and refuses a changed column (`write this migration by hand`). It gives a row type, but `SELECT no_such_column ...` still compiles. It has no composite key, CHECK, default or index. Typed queries would mean writing a query builder, so it does not meet the goal.

## Migrations

### Start from the real schema

`drizzle-kit pull` on a database made by replaying all 69 migrations, then `generate` from the pulled schema (local):

```
tables: replayed 46, regenerated 46
columns: replayed 400, regenerated 400, not reproduced 2
  regenerated instead: operations:operation_id|TEXT|1|null|1  operations:repo|TEXT|1|null|2
foreignKeys: replayed 38, regenerated 38, not reproduced 0
checkTexts: replayed 34, regenerated 34, not reproduced 0
indexTexts: replayed 3, regenerated 3, not reproduced 0
autoincrement: replayed 2, regenerated 2
```

The one loss: the primary key of `operations` comes back as `(operation_id, repo)` and must be `(repo, operation_id)`. Fix it by hand. Run by hand, `pull` logs `0 check constraints fetched`, but all 34 are in the result. Not compared: column order within a table, collations and conflict clauses. Enum lists in `text({ enum })` are types only and make no CHECK.

### Two routes

| Route | Evidence (local) | Cost |
|---|---|---|
| Keep the 69 migrations and append Kit's diffs, with the pulled snapshot as its start | unchanged schema: `No schema changes`; one added column: `ALTER TABLE orders ADD spike_column text;`, which applies to the replayed database | none for existing databases |
| Restate one baseline | prefixes below | every existing database must be moved away first |

The owner has decided that every floor starts fresh at the first update, so restating is open and matches backlog item 25. The release switch enforces "fresh": a database that the baseline cannot open is refused, not replaced (`release-switch opens()`, the functions copied from `release-state.ts` and `release-switch.ts`):

```
floor+1 opens a floor database: true
rollback to floor, database still at 1: true
rollback to floor, database at 2: false
a changed baseline on a floor database: false
floor opens a legacy database at 69: false
floor opens a legacy database at 1: false
floor opens a database with no migration (version 0): true
```

With `openDb` itself: a failing migration leaves version and DDL unchanged, an appended one opens an equal prefix at version 2, and an older list refuses the newer database. `release-info` needs no change: protocol 1 stays one digest for each migration string. A checkout that runs without a selected release would refuse its old database as soon as the restated baseline is checked out.

A migration is appended by copying Kit's SQL into `migrations.ts` as a new string. A test should check that the array and the schema agree. Never edit or regenerate an earlier string.

Not run: `churn update`, a real release clone, a rollback with restore, or integration tests. The existing case "a database of a newer schema version is refused" was read only.

## Moving the product

### Order of work

`Db` stays `DatabaseSync`, and `orm(db)` wraps the handle. So each exported function keeps its signature, and raw and typed statements share one transaction. Modules can move one at a time, including the 12 on the runtime import cycle (`attempt-claims attempts features home-patches lead merges orders owner-gates owner-stops requests supervision tasks`). The five groups of the plan hold by import edges, but the cycle group has about 280 statements and should be four orders:

| Order | Modules | `prepare`/`exec` calls |
|---|---|---|
| 1. Schema, baseline, `orm`, ADR | `migrations`, `connection`, `locks` | 15 |
| 2. Shared operations | `outbox events metrics proofs test-line full-runs repository-records runtime-waits` | 92 |
| 3a. | `attempts attempt-claims` | 68 |
| 3b. | `orders features tasks home-patches lead` | 82 |
| 3c. | `owner-stops owner-gates` | 55 |
| 3d. | `merges requests supervision` | 78 |
| 4. | `delegation queue` | 48 |
| 5. | `reporting` | 18 |

**Estimate, low confidence:** eight orders and about 2,000 to 3,500 changed lines. It rests on two small samples (2 statements each from modules of 9 and 8) at about 5 to 8 changed lines for each statement. Backlog item 25 says 1 to 2 days.

`run.mjs` prints the inventory of all 26 modules: lines, statements, `JOIN`, `json_`, `${` and conflict clauses, value and type-only imports, and the callers of each in `src/`. It matches by text, so treat the counts as a guide. Where the cost is likely:

- Built-up SQL (`${`): `owner-stops` 48, `repository-records` 27, `lead` 24, `queue` 18, `attempt-claims` 18.
- `JOIN` and JSON: `reporting` (10 and 10), `attempts` (12 joins), `queue` (9 joins), `metrics` (6 JSON).
- `repository-records` copies rows between databases by table name; expect it to stay raw in part.

### Callers

| Function | Callers | Change needed |
|---|---|---|
| `homePatchOf` | `wake`, `start`, `merge`, `db/merges`, `db/reporting` | none if the shape `row && {...}` stays |
| `readyHomePatches` | `home` | none |
| `savedResult` | `admission`, `curate` | none; it stays `unknown` |
| `once` | `curate`, `order` | none |

The index `db.ts` and the `migrations: string[]` export stay. Tests keep working while the SQL schema is the same: `rg -c '\.prepare\(|\.exec\(' packages/cli/test` counts 782 matching lines in 142 files. The prototype keeps WAL, foreign keys, the busy timeout, read snapshots, nested transaction reuse and the separate lock database, because it keeps the code that does them.

## Cost

Same compiler and options, 7 runs each, total seconds as min / median / max (local, last run):

| Sample | Total | Files | Types | Instantiations | Memory |
|---|---|---|---|---|---|
| raw, three operations | 0.019 / 0.021 / 0.030 | 187 | 486 | 39 | 36 MB |
| Drizzle, three operations | 0.034 / 0.039 / 0.044 | 601 | 3,916 | 8,619 | 63 MB |
| Drizzle, all 46 tables, one select over them | 0.044 / 0.048 / 0.077 | 601 | 7,990 | 23,177 | 65 MB |

Across three runs of the script on 2027-01-01 (the first before the assertions were added) the medians were 0.021 to 0.032 (raw), 0.037 to 0.041 (three operations) and 0.039 to 0.049 (all tables). The counts of files, types and instantiations did not change.

`packages/cli` today, three runs of `node_modules/.bin/tsc -p packages/cli/tsconfig.json --extendedDiagnostics` after `npm ci`: 0.227 to 0.237 s, 203,635 instantiations, 224 MB.

**Estimate, unverified:** at about 2,800 instantiations for each converted query, a few hundred queries could add around a million, several times today's count. Elapsed time should stay near a second, but measure it after order 2.

Start-up (15 runs, median): a process that imports `node:sqlite` takes 23 to 25 ms, and one that imports `drizzle-orm/node-sqlite` and `sqlite-core` takes 48 to 55 ms, over the same three runs. Every `churn` command would pay about 25 to 30 ms more. Query speed was not measured.

## Not verified

- Behavior of 1.0 final, or of later release candidates.
- Concurrent writers in separate processes; contention was two handles in one process.
- Any module beyond the four sampled functions.
- A generated migration that renames or drops a column.

## Factory check

Bare `churn check`, with no integration file selected, exit 0. It does not run this spike; `run.mjs` above does.

```
typecheck passed
unit passed: no files to run
rules passed: no files to run
```

This is the run of the second spiker attempt, after its changes to `run.mjs`. `git status --short` then showed only `run.mjs` and this report, both under `spikes/db-schema/`.

## Scratch and failed attempts

Manual installs and probes are in `/tmp/dbspike.VbmKOU`; each run of `run.mjs` adds a `db-schema-*` directory under `$TMPDIR`. Nothing was installed into the repository beyond `npm ci`. One run of `run.mjs` stopped with `npm error code ERESOLVE` because it pinned `temporal-polyfill` 1.0.1 below the peer range `^1.0.8`; it now pins 1.0.9.
