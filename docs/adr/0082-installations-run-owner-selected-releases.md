# 0082: An installation runs the Churn release that its owner selects

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing
- Related: [0068](0068-admit-repositories-by-installation-side.md), [0069](0069-project-homes-pin-declarations.md)

## Context

An installation runs whatever its checkout of Churn holds. A landing or a pull there changes the program under running work, can migrate every database, and changes all installations that share the checkout.

## Decision

**A runtime release is a copy of one commit.** `churn update` clones it into `<state>/releases/<commit>-<random>/runtime`, with no remote and no shared objects, installs it, and runs the full command of every check that its `.factory/` declares. Only an unchanged copy that passes them all can be selected.

**The source is bound at the first update.** That is the Git main checkout whose code runs it. Later updates read the same path, resolve one commit there, and fetch nothing from elsewhere.

**`releases/current.json` selects.** It names the source, the current and previous releases and the last backup set. Without it, `churn` runs the checkout as before. With it, every `churn` replaces itself with the selected release before it reads its arguments.

**A guard keeps switches and work apart.** Every command holds `releases/guard.lock` shared, except the dashboard and `update`. A switch holds it alone, and refuses while anything is at work.

**Every switch backs up every database first,** through SQLite, and checks each copy. A release is refused if it cannot open an existing database: its migrations must begin with those that wrote it. A rollback restores only the databases that the previous release cannot open, only with `--restore-backup`, and deletes none. While a restore is unfinished, only `update` runs.

**A release must answer protocol 1:** `release-info` prints `{ protocol: 1, schema }`, a digest for each migration.

**Bootstrap.** The first update is run by the source checkout's own code, with clients of older code stopped. There is then no previous release to roll back to.

**Only the owner updates.** `update` refuses under the mark of a worker, a check, a driver session or the owner console. A release's checks are not landing proofs, and a landing never changes a pinned runtime.

## Costs

- An update takes a full install and test suite.
- Old release folders and backups accumulate. Nothing deletes them, because a client that started earlier may still use files in one.
- Code older than this decision, or started from another checkout with its own state, is not fenced by the guard.
- The non-owner marks are environment variables. They guard against mistakes only.
- A broken active release cannot update itself. It must be repaired in its folder.
