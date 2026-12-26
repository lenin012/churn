# Spike: Open Factory Spec

Step 1 of the comparison: has the spec moved since our copy? Static inspection of the public repository https://github.com/warpdotdev/open-factory-spec only. `sf` and the definition loader were not run for evidence, and no tests were run for it. API credit spent: none.

Rerun:

```sh
bash spikes/open-factory-spec/inspect-upstream.sh                                            # tip of the default branch
bash spikes/open-factory-spec/inspect-upstream.sh 131a6e04ef01c287967a0470a55a9cf48b05b907   # this inspection
```

Below, **B** is commit `131a6e04ef01c287967a0470a55a9cf48b05b907`, both the baseline and the inspected tip.

## Findings

1. **Upstream has not moved, and neither has the spec text or any schema.** The default branch `main` is at B. `B..B` has 0 commits, no changed files and an empty spec and schema diff.
2. **No tagged release.** `releases/latest` redirects to `/releases`, and a full clone has no tags. So there is no release to tell apart from the tip.
3. **The declared version is 0.2.0** (`SPEC.md:1` and `:11`, `schemas/factory.schema.json:41`, `schemas/component-exports.schema.json:16`, all at B). It is both the baseline's and the tip's version.
4. **Our copies are unchanged.** `LICENSE` and all 12 files of `schemas/` at B are byte-identical to the files in `packages/definition/schemas/`. No upstream schema is left uncopied.
5. **`SOURCE` is incomplete.** It excepts only `x-sf.schema.json` and `hooks-json.schema.json` from "copied unchanged", but `user-config.schema.json` is local too:
   - it is not among the 12 paths of `schemas/` at B (full list in the output), and no fetched ref's history has a path with that name;
   - its exact content is not an object in the clone;
   - its title is `~/.config/software-factories/config.yaml`, and local commit `a10a0ea` added it.

   `hooks-json` and `x-sf` are confirmed local by the same tests (`hooks-json` has no title; local commit `d9877a4` added it). The spike did not edit `SOURCE`.
6. Upstream mentions a `hooks.json` once, at `SPEC.md:170` at B: the file of the `cursor` hook profile. It gives no schema for it (full `schemas/` list at B below). The search for `user config`, `hooks.json` and `x-sf` matched nothing else at B.

"Spec text and schemas" means `SPEC.md`, which `README.md:168` at B calls normative, and `schemas/`. `docs/` counts as other files.

## Not verified

- Branches other than `main`, and pull request refs: their changes are unmerged and were not compared.
- Releases and tags are read live; a pinned run does not fix them.
- The helper's paths for a tip other than B (commit list, changed files, diff, `YES` results, a tagged release) have not run, because upstream has nothing newer.
- How this runtime reads or departs from the spec. That is not part of this step.
- That nothing outside this repository ever published the local schemas.

## Checks

The default and the pinned run gave the same output apart from the date line:

```sh
diff <(grep -v '^date' default.txt) <(grep -v '^date' pinned.txt)   # no output, exit 0
```

`sf check`, the standing factory check, is separate from the evidence above. Its first run failed because the new worktree had no `node_modules`; after `npm ci`:

```
typecheck passed
test passed: no files to run
```

## Output of the pinned run

```
date (UTC): 2026-12-26T21:25:04Z
source: https://github.com/warpdotdev/open-factory-spec
default branch: main (head 131a6e04ef01c287967a0470a55a9cf48b05b907)
baseline: 131a6e04ef01c287967a0470a55a9cf48b05b907
inspected tip: 131a6e04ef01c287967a0470a55a9cf48b05b907
baseline is an ancestor of tip: yes

== releases and tags (live, not pinned by tip-sha)
latest release: none (https://github.com/warpdotdev/open-factory-spec/releases/latest redirects to /releases)
tags: none in a full clone

== declared versions (commit:file:line)
131a6e04ef01c287967a0470a55a9cf48b05b907:SPEC.md:1:# Open Factory Spec (v0.2.0)
131a6e04ef01c287967a0470a55a9cf48b05b907:SPEC.md:11:- Public revisions use [Semantic Versioning](https://semver.org/) starting with `0.2.0`. Every Factory tree that uses this revision MUST declare `sc
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/component-exports.schema.json:16:      "const": "0.2.0",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/factory.schema.json:41:      "const": "0.2.0",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/automation.schema.json:3:  "title": "automations/<name>/automation.md frontmatter (0.2.0)",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/benchmark-suite.schema.json:3:  "title": "benchmarks/<suite-slug>/suite.yaml (0.2.0)",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/benchmark-task.schema.json:3:  "title": "benchmarks/<suite-slug>/tasks/<task-slug>.yaml (0.2.0)",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/common.schema.json:3:  "title": "Shared Open Factory Spec Definitions (0.2.0)",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/component-exports.schema.json:3:  "title": "warp-factory-component-exports.yaml (0.2.0)",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/factory.schema.json:3:  "title": "factory.yaml (0.2.0)",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/import.schema.json:3:  "title": "imports/<alias>.yaml (0.2.0)",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/runner.schema.json:3:  "title": "runners/<name>.yaml (0.2.0)",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/scorer.schema.json:3:  "title": "scorers/<slug>/scorer.md frontmatter (0.2.0)",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/settings.schema.json:3:  "title": "settings/<name>.yaml (0.2.0)",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/webhook.schema.json:3:  "title": "webhooks/<name>.yaml (0.2.0)",
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/worker.schema.json:3:  "title": "workers/<name>/worker.md frontmatter (0.2.0)",
SPEC.md as the normative text:
131a6e04ef01c287967a0470a55a9cf48b05b907:README.md:168:- **[Normative Specification (`SPEC.md`)](./SPEC.md):** Complete `v0.2.0` rules for directory layout, file formats, inheritance, hook enforcement

== commits 131a6e04ef01c287967a0470a55a9cf48b05b907..131a6e04ef01c287967a0470a55a9cf48b05b907
count: 0

== changed files: spec text and schemas (SPEC.md schemas)
== changed files: other
== spec and schema diff
== end of diff

== vendored files in packages/definition/schemas, byte for byte
identical: LICENSE = 131a6e04ef01c287967a0470a55a9cf48b05b907:LICENSE
not upstream at baseline: SOURCE (content not in the clone)
identical: automation.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/automation.schema.json
identical: benchmark-suite.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/benchmark-suite.schema.json
identical: benchmark-task.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/benchmark-task.schema.json
identical: common.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/common.schema.json
identical: component-exports.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/component-exports.schema.json
identical: factory.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/factory.schema.json
not upstream at baseline: hooks-json.schema.json (content not in the clone)
identical: import.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/import.schema.json
identical: runner.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/runner.schema.json
identical: scorer.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/scorer.schema.json
identical: settings.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/settings.schema.json
not upstream at baseline: user-config.schema.json (content not in the clone)
identical: webhook.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/webhook.schema.json
identical: worker.schema.json = 131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/worker.schema.json
not upstream at baseline: x-sf.schema.json (content not in the clone)

== upstream schemas not copied
schemas/ at 131a6e04ef01c287967a0470a55a9cf48b05b907:
  schemas/automation.schema.json
  schemas/benchmark-suite.schema.json
  schemas/benchmark-task.schema.json
  schemas/common.schema.json
  schemas/component-exports.schema.json
  schemas/factory.schema.json
  schemas/import.schema.json
  schemas/runner.schema.json
  schemas/scorer.schema.json
  schemas/settings.schema.json
  schemas/webhook.schema.json
  schemas/worker.schema.json
  not copied: 0

== local files that upstream might seem to own
packages/definition/schemas/SOURCE:
  The *.schema.json files (except x-sf.schema.json and hooks-json.schema.json) and LICENSE are copied unchanged from
  the Open Factory Spec 0.2.0, https://github.com/warpdotdev/open-factory-spec
  commit 131a6e04ef01c287967a0470a55a9cf48b05b907
paths named *user-config*, *hooks-json* or *x-sf* in any fetched ref's history:
(end)
mentions of user config, hooks.json or x-sf at 131a6e04ef01c287967a0470a55a9cf48b05b907:
131a6e04ef01c287967a0470a55a9cf48b05b907:SPEC.md:170:- **Runtime profiles.** `format` names the profile that defines the files in the hook directory. A runtime that supports hooks MUST document the formats and events it supports. For example, `cursor` names a profile in which the directory contains a Cursor-format `hooks.json`. The core spec does not define event types, payloads, command execution, or the approval interface, and does not require runtimes to implement `cursor`.
local origin:
  packages/definition/schemas/user-config.schema.json added by a10a0eaf4e823dcc75d3a56f3318f7444bea0f4e feat(definition): load, validate, hash, and diff factory definitions
  "title": "~/.config/software-factories/config.yaml",
  packages/definition/schemas/hooks-json.schema.json added by d9877a4342f10aca5c18ef47ba9e5c8b2d316e3e feat(definition): support the spec's hooks field for Claude Code
    (no title)
  packages/definition/schemas/x-sf.schema.json added by a10a0eaf4e823dcc75d3a56f3318f7444bea0f4e feat(definition): load, validate, hash, and diff factory definitions
  "title": "x-sf: the local runtime's settings, one definition per object that carries them",

== result
upstream moved since baseline: NO
spec or schemas changed: NO
Neither upstream nor the spec and schemas changed.
no tagged release found to distinguish from the tip
```
