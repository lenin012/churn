# 0117: Every worker brief has one schema, and a first review lists generated and deleted files

- Status: proposed
- Date: 2026-12-29
- Supersedes in part [0115](0115-scope-review-brief-diffs.md): that a first review of a work order's code keeps the whole diff.
- Superseded in part by [0151](0151-bound-review-and-tester-fixer-briefs.md) (proposed): that 0086's sections keep their content, and what stays inline above the limit.

## Context

A brief was composed in two places, in the order that the code happened to add its parts. Task text and reports hold their own `## ` headings, so a reader could not tell where a section was. A first review also read the patches of lock files and of deleted files in full.

## Decision

**The schema.** `briefSections` in `packages/journal/src/brief.ts` lists every section, and every worker brief is rendered in its order:

| Part | `id`: heading |
|---|---|
| Current work | `assignment`: Assignment; `note`: Note; `stage`: Stage; `directions`: The owner's directions; `conflict`: Resolve the conflict first; `unfinished`: Continue the unfinished work; `homeEdit`: Where to edit; `adrNumbers`: ADR numbers; `findings`: Findings to fix; `wholeReview`: The review of the whole change |
| Reporting | `findingsFormat`: Findings format 1; `outcomes`: Outcomes; `report`: Report |
| Reference | `goal`: Goal; `plan`: Plan; `need`: The feature's need; `settled`: Settled decisions; `decisions`: Draft decisions; `assumptions`: Draft assumptions; `workSoFar`: The work so far; `previousReview`: The previous review; `reference`: Factory definition reference; `slices`: Slices; `earlierReports`: Reports of earlier stages; `failedChecks`: Failed checks |
| Long reference, last | `changedFiles`: Changed files; `omittedFiles`: Files not pasted; `fixDiff`: The fix diff; `homePatch`: Home patch; `diff`: Diff |

A blank section is left out.

**The contents.** A brief starts with its title and a list of its sections, each with its rendered line range and its size in UTF-8 bytes. A range runs from the heading line to the last line of the body, and the size is that of exactly those lines, without the last newline. Only what the list names is a section: a heading inside one is part of its text, and no payload is escaped.

**The first review.** A first review of a work order's code leaves out of its diff the patches of deleted files and of generated files, and lists them in `Files not pasted` with their line counts. A generated file is one that `x-churn.generatedPaths` of the attempt's definition matches, or a lock file at any depth: `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `bun.lockb`, `poetry.lock`, `uv.lock`, `Pipfile.lock`, `Cargo.lock`, `go.sum`, `composer.lock` and `Gemfile.lock`. A rename is left out only if both of its paths are generated. Repeat reviews, reviews of a home patch and tester-fixers keep their routes, and the identity of the reviewed change does not change.

**The setting.** `x-churn.generatedPaths` is optional and takes gitignore-style patterns from the repository root, like `protectedPaths`.

**The command.** The list gives, and the launch allows, one exact command for each listed file, over the commits of the pasted diff, as in 0115:

`git --no-pager --literal-pathspecs -c core.fsmonitor=false diff --no-ext-diff --no-textconv --no-color --find-renames <from> <to> -- <path>`

**What stays inline.** A patch stays in the diff, and its file is not listed, when:

- no command can name its path
- it is a rename of which only one path is generated, or one of which a path cannot be named
- its `diff --git a/<old> b/<new>` header is not found, such as under `diff.noprefix`

**No declaration.** Neither factory declares `generatedPaths`. Lock files and deleted files need no pattern, and an older release refuses the key (0106).

The sections that [0086](0086-follow-up-reviews-check-findings-and-fixes.md) gives a review keep their content. The schema now sets where they stand.

## Consequences

- A worker can read the part of a brief that it needs by its line range.
- A first review may approve without opening a file that was left out.
- A generated file that no pattern matches is still pasted.

## Alternatives considered

- **Find sections by parsing Markdown.** Task text and reports hold their own `## ` lines.
- **Run the diff again with exclude pathspecs.** Fewer candidates can change Git's rename pairs, and so the ordinary patch.
- **A default of an empty list.** It would change the hash of every definition.
