# Spike: Open Factory Spec

## Summary

- **The spec has not moved.** Upstream `main` is still the commit our schemas were copied from, and the copies are byte-identical (step 1). Only `SOURCE` is incomplete.
- **Our blueprint is declared, not executed.** Gates, `setupCommands` and most graph fields have no run-time reader, and loader warnings are never shown (step 2).
- **Orchestration verdicts** (step 3):

| Item | Shipped? | Verdict |
|---|---|---|
| Review | yes | native with `x-sf` for the graph; change-bound approval and the rework limit are outside the spec |
| Feature-branch landing | no; slices are separate orders that land on `main` in turn | outside spec |
| Tester-fixer | no | failure-triggered, one order: native with `x-sf`; always-for-feature: outside spec |
| Per-project test line | yes, for final merges only | outside spec |

- **Nothing in the spec forces a change.** The five recommendations at the end are about this runtime.

## Step 1: has the spec moved since our copy?

Steps 2 and 3 follow below. Static inspection of the public repository https://github.com/warpdotdev/open-factory-spec only. `sf` and the definition loader were not run for evidence, and no tests were run for it. API credit spent: none.

Rerun the upstream measurements of all steps (the local searches of steps 2 and 3 are in their own Rerun parts):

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
- Step 1 did not look at how this runtime reads the spec. Step 2 does, by static inspection only.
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
date (UTC): 2026-12-26T21:31:42Z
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

== step 3: orchestration terms in the spec and schemas at 131a6e04ef01c287967a0470a55a9cf48b05b907
131a6e04ef01c287967a0470a55a9cf48b05b907:SPEC.md:88:- **Lists & maps (`secrets`, `mcpServers`):** Declaring the field at a lower level **replaces** the inherited list or map completely (it does not me
131a6e04ef01c287967a0470a55a9cf48b05b907:SPEC.md:139:- **Ref pinning:** `ref` (or `@<ref>`) pins the import to a 40-character lowercase hexadecimal commit SHA, a tag, or a branch (a branch wins over a
131a6e04ef01c287967a0470a55a9cf48b05b907:SPEC.md:170:- **Runtime profiles.** `format` names the profile that defines the files in the hook directory. A runtime that supports hooks MUST document the fo
131a6e04ef01c287967a0470a55a9cf48b05b907:SPEC.md:175:- **Unanswered requests.** If a hook asks for approval but nobody can answer, both `onAsk` values MUST deny the action. `deny` lets the run continu
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/common.schema.json:649:          "description": "When no person can answer a request for approval, deny the action and either continue or fail the run.
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/factory.schema.json:515:      "description": "A human-in-the-loop pause point. The stage does not advance until a person's response satisfies outputs."
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/factory.schema.json:610:          "description": "Ordered human-approval gates evaluated for this stage."
131a6e04ef01c287967a0470a55a9cf48b05b907:schemas/import.schema.json:120:      "description": "40-character lowercase hexadecimal commit SHA, branch name, or tag name; a branch wins over a tag with the

== result
upstream moved since baseline: NO
spec or schemas changed: NO
Neither upstream nor the spec and schemas changed.
no tagged release found to distinguish from the tip
```

## Step 2: inventories of the spec and of `x-sf`

Static inspection. No loader, `sf` command or test was run for this evidence. API credit spent: none. Upstream was cloned read-only into a temporary directory, with no local data sent.

**Citations.** Upstream citations are `file:line` at commit B, `131a6e04ef01c287967a0470a55a9cf48b05b907`. `F`, `C`, `W`, `R` are `schemas/factory`, `common`, `worker` and `runner.schema.json`. Local paths are from the repository root; a bare `*.ts` is in `packages/definition/src/` unless it starts with `sf/` or `agents/` (short for `packages/sf/src/` and `packages/agents/src/`).

### Main results

1. **The blueprint graph is not executed.** No code outside the loader reads `start`, stage `prompt`, `inputs`, `outputs`, `gate`, `action`, edge `when` or stage `attempts`. Stages are read only for the checks of each role (`sf/start.ts:317`, `sf/wake.ts:38`) and to find the review role from edge outcomes (`sf/review.ts:16-23`). The foreman's instructions do the routing.
2. **Gates do nothing at run time.** They are validated and stored (`blueprint.ts:58-111`); no reader exists.
3. **`setupCommands` are never run.** They are copied to each role (`roles.ts:141`) and have no other reader. ADR 0004 says they run once in each new worktree. The root factory gets its `npm ci` from a check and from worker instructions instead.
4. **Benchmarks are built and then unused, silently.** A suite with a `stage` gets no warning (`benchmarks.ts:85-87`) and `definition.suites` has no reader.
5. **Loader warnings are never shown.** The only caller that prints problems does so when loading fails (`sf/start.ts:110-113`), and `sf` has no `validate` command (`sf/main.ts:22-40`). So each "warning" status below is silent in a factory that otherwise loads.
6. **Some valid fields are silently ignored**, among them factory-level `secrets`, `scorerDefaults` and `harness.auth.source: environment`.
7. **`hooks.path` has another meaning here.** The spec requires an absolute path when `repository` is absent (`SPEC.md:171`); the loader refuses an absolute path and reads it from the repository root (`hooks.ts:19-23`), while it rejects `repository` (`unsupported.ts:22`).
8. **`sf start` applies neither `limits.workers` nor `limits.attempts`** (`sf/start.ts:319-332`, `sf/db.ts:373-409`). The foreman's and queued claims apply both (`sf/db.ts:1667-1672`).

### Status words

- **supported**: validated and used at run time.
- **partial**: only some of the native meaning is used.
- **warning**: accepted, inactive, with a loader warning (see result 5).
- **error**: the loader refuses it.
- **ignored**: valid, or an unrecognised file, and dropped with no message.
- **inert**: loaded into the definition, with no reader afterwards.

"Vendored" is yes for every upstream schema (finding 4 above). "Invoked" says whether the loader validates against it (`documents.ts:14-23,62`). `settings`, `import` and `component-exports` are only registered with the validator (`schemas.ts:7-9`) and never invoked. `common` is used through `$ref`.

### Table A: every upstream part

"Root" is this repository's `.factory/`; `fy` is `.factory/factory.yaml`.

| # | Part | Native meaning, or absence (at B) | Schema invoked | Loader rules beyond the schema | Status | Run-time use | Root use |
|---|---|---|---|---|---|---|---|
| A1 | tree layout, file formats, identity | `SPEC.md:18-72` | n/a | UTF-8 read, BOM and CRLF normalised (`parse.ts:8-10`); symlinks skipped (`sources.ts:28-42,69`); names from paths (`documents.ts:14-23`) | partial: a file that matches no pattern (`*.yml` resources, `routers/<name>.yaml`, `settings/`, the export manifest) is ignored | whole definition | yes |
| A2 | `schemaVersion`, `x-` extensions | `SPEC.md:11-12` | factory, `F:39-43` | only `x-sf` is read, and only in the places of Table B (`documents.ts:66-76`); other `x-` keys are ignored | supported for 0.2.0 only | none after load | `fy:1` |
| A3 | factory `name` | `F:44-47` | factory | none | inert | no reader of `definition.name` | `fy:2` |
| A4 | `description` (factory, worker, stage, runner, suite, scorer), stage and automation `displayName` | labels, `F:48-51,542-549` | yes | none | ignored | none | factory, all workers, runner |
| A5 | `repositories`, `codeForge`, `deferred` | `SPEC.md:182-185`, `F:60-94` | factory | exactly one (`unsupported.ts:43-44`); `codeForge` needed with several forges (`load.ts:42-43`) | partial: `deferred` ignored | only compared with benchmark refs (`benchmarks.ts:69`); not matched to the checkout's remote | `fy:6-8` |
| A6 | `codeForges` | `F:52-59` | factory | A5 rule only | ignored otherwise | none | `fy:5` |
| A7 | `workerDefaults` | `F:190-223`, `SPEC.md:79-95` | factory | cascade in `roles.ts:13-19,86-141` | supported, per field below | roles | `fy:10-24` |
| A8 | `agentDefaults` | deprecated alias, `F:158-162` | factory | rejected (`unsupported.ts:32`) | error | none | no |
| A9 | `model`, `harness.type`, `harness.model` | `C:443-572` | factory, worker | `model` means `claude-code` (`roles.ts:14`); types `claude-code` and `stub`, `pi` only for foreman, curator, lead, driver (`roles.ts:8,30-35`); a model is required (`roles.ts:27-29`), so an empty string fails | partial: other types error | `agents/claude-code.ts:171`, `sf/pi.ts:39`, `sf/lead-pi.ts:62`, `sf/curator-pi.ts:55`, adapter choice `sf/start.ts:135` | yes |
| A10 | `harness.reasoningLevel` | `C:465-468` | yes | pi levels checked (`roles.ts:10,32-33`) | supported | `agents/claude-code.ts:172`, `sf/pi.ts:40` | planner |
| A11 | `harness.auth` | `C:372-442` | yes | `secret` rejected (`roles.ts:36`) | `secret`: error; `environment`: ignored | none | no |
| A12 | routers (`router:<alias>/<name>`, `routers/@…`) | `SPEC.md:41,94`; no router schema in `schemas/` at B (list above) | none | `router:` model rejected (`roles.ts:29`); `routers/@…` rejected (`documents.ts:46-48`) | error; local `routers/<name>.yaml` ignored | none | no |
| A13 | `runner` reference | `C:573-576`, `SPEC.md:198` | yes | must name a local runner (`roles.ts:113-117`) | partial | only picks `setupCommands` | `fy:14` |
| A14 | runner `platform` | `R:65-124`, `SPEC.md:252-256` | runner | macOS only, arch must match (`unsupported.ts:52-56`) | partial: other OS error; `mac.version` ignored | load check only | `mac.yaml:2-4` |
| A15 | runner `setupCommands` | `R:18-27` | runner | nulls dropped (`roles.ts:141`) | inert | none | `mac.yaml:5-6` |
| A16 | runner `instanceShape` | `R:28-49` | runner | none | ignored | none | no |
| A17 | runner `capabilities.computerUse` | `R:50-64` | runner | `true` rejected (`unsupported.ts:57`) | error when true | none | no |
| A18 | `secrets` on workerDefaults and worker | `C:225-231`, `SPEC.md:88,187` | yes | worker list replaces default (`roles.ts:134`) | supported for claude-code; ignored for pi roles | `sf/start.ts:251`, `agents/launch.ts:55` | no |
| A19 | factory-level `secrets` | "available at the Factory level", `C:232-239` | factory | none | ignored | none | no |
| A20 | `mcpServers` | `C:240-344`, `SPEC.md:88` | yes | `x-` keys stripped (`roles.ts:44-51`); factory-level map is always merged in, so a worker's `{}` does not clear it (`roles.ts:137`); the spec does not say how the two levels compose | supported for claude-code; ignored for pi roles (`sf/pi.ts:22`) | `agents/claude-code.ts:112-114` | `fy:19-22`; `{}` in 3 pi workers |
| A21 | skills | `SPEC.md:25-26,97-99` | none (convention) | `SKILL.md` required, frontmatter parsed; worker skill wins (`roles.ts:53-76,138`) | supported for claude-code; ignored for pi roles | `agents/claude-code.ts:128-138` | `durable-tasks` |
| A22 | `hooks` sources | `C:604-672`, `SPEC.md:165-175` | factory, worker; local `hooks-json` for the file (`hooks.ts:39`) | format `claude-code` only; `repository`, `allowDeferred`, `strict: true`, `onAsk: fail_run` rejected (`unsupported.ts:19-28`); claude-code harness only (`roles.ts:123-124`); factory list appended (`roles.ts:122`); a missing file fails even when not strict (`hooks.ts:25-28`) | partial (ADR 0029 replaces the "unsupported" of ADR 0004); path meaning differs (result 7) | `agents/claude-code.ts:80-86,110` | `fy:16-18`; `[]` in 3 pi workers |
| A23 | `networkPolicy` | `C:345-371`, `SPEC.md:188` | yes | rejected on factory and worker (`unsupported.ts:32,48`), `null` too | error | none | no |
| A24 | `cloudProviders` | `F:224-275` | factory | rejected (`unsupported.ts:32`) | error | none | no |
| A25 | `integrations` | `F:111-137` | factory | warning (`unsupported.ts:45`) | warning | none | no |
| A26 | `scorerDefaults` | `F:163-184`, `SPEC.md:80` | factory | none | ignored, no warning | none | no |
| A27 | `requiredRepos` | `C:577-603`, `SPEC.md:89,186` | yes | rejected on worker and automation (`unsupported.ts:48,51`) | error | none | no |
| A28 | worker files, body | `SPEC.md:68,190-198` | worker | exactly one foreman (`load.ts:49-50`); `curator`, `lead`, `driver` folders are local roles (`roles.ts:92-95`) | supported | body: `agents/claude-code.ts:119`, `sf/pi.ts:37`, `sf/lead-pi.ts:59`, `sf/curator-pi.ts:52` | 7 workers |
| A29 | `workerRole` | `C:204-220` | worker | `spec`, `implement`, `review`, `foreman` change behavior; others do not | partial | `sf/start.ts:185,190,222`, `sf/review.ts:20` | `foreman`, `implement`, `spec`, `review`, `custom` |
| A30 | `spawnableBy` | `SPEC.md:193-197` | worker | refused with a blueprint (`roles.ts:118-119`), and a blueprint is required | error | none | no |
| A31 | worker `params`, `extends` | `W:11-23`, `SPEC.md:200-206` | worker | `extends` rejected (`unsupported.ts:30`); `params` requires it (`W:64-68`) | error | none | no |
| A32 | blueprint, root `worker` | `SPEC.md:208-224`, `F:289-348` | factory | blueprint required (`blueprint.ts:23-26`), though the spec makes it optional; worker is the foreman (`:27`) | partial | see result 1 | `fy:78-79` |
| A33 | `start` | `F:454-470`, `SPEC.md:222-224` | factory | one entry, exists, reaches `end` (`blueprint.ts:138-150`) | inert | none | `fy:80-81` |
| A34 | stages, `worker`, names | `F:276-288,443-453,531-566`, `SPEC.md:215` | factory | worker exists; no curator, lead, driver; foreman only on a merge stage (`blueprint.ts:40-45`) | partial | role/check map and review role (result 1) | 5 stages, `fy:82-131` |
| A35 | stage `prompt` (text or file), `stages/*.md` | `F:577-600`, `SPEC.md:212` | factory | file must be inside the tree (`blueprint.ts:47-52`) | inert | none | `fy:86-87,95,105,115,128` |
| A36 | stage `inputs`, `outputs` | `F:569-576`, `SPEC.md:219` | factory | copied (`blueprint.ts:120-121`) | inert | none | `fy:85,92-93,103-104,112-113` |
| A37 | edges `to`, `stage`, `when` | `F:471-504`, `SPEC.md:223` | factory | target exists; one edge per outcome; `x-sf.outcomes` required on list edges (`blueprint.ts:74-96`) | partial: order and `when` unused | outcomes: `sf/review.ts:21` only | `fy:116-124` |
| A38 | gates: `when`, `prompt`, `outputs` | `F:505-530,601-611`, `SPEC.md:225` | factory | one per stage (`blueprint.ts:59`); `x-sf.openOn` and `answers` required; with `merge.policy: manual` every edge into a merge stage accepts only this stage's gate answers (`:83-84`) | inert; `when` and `outputs` ignored | none | no |
| A39 | nested scopes (`start`, `stages` in a stage) | `SPEC.md:213,221` | factory | rejected (`unsupported.ts:39-41`) | error | none | no |
| A40 | blueprint and stage `extends`, `params`, `staffing`, `workers`, `gateOverrides` | `F:297-311,554-568`, `SPEC.md:227-243` | factory | `extends` rejected (`unsupported.ts:35,38`); the others need it (`F:323-347,622-643`) | error | none | no |
| A41 | factory and runner `extends` | `F:138-153`, `R:11-14` | factory, runner | rejected on every document (`unsupported.ts:30`) | error | none | no |
| A42 | `imports/<alias>.yaml`, `@<alias>/<name>` overrides | `SPEC.md:118-163` | `import` never invoked | any `imports/` file or `@` resource rejected (`documents.ts:46-48`) | error | none | no |
| A43 | component exports, shared `settings/<name>.yaml` | `SPEC.md:122-130`; `component-exports` and `settings` schemas | never invoked | not in the layout | ignored | none | no |
| A44 | automations, triggers, schedules, `enabled`, `filter` | `SPEC.md:245-250` | automation | warning; worker and stage must exist (`benchmarks.ts:100-115`); unique schedule names not checked; `extends` and `requiredRepos` rejected | warning | none | no |
| A45 | webhooks | `SPEC.md:258-262` | webhook | warning; the credential-header rule of `SPEC.md:262` is not checked | warning | none | no |
| A46 | scorers, labels, `samplingRate`, `output` | `SPEC.md:264-269` | scorer | warning; targets, unique name, rubric and labels checked (`benchmarks.ts:99-125`) | warning | none | no |
| A47 | benchmark suites and configurations | `SPEC.md:271-274`, `benchmark-suite.schema.json` | suite | tasks listed and present, unique names, workers exist, harness checked (`benchmarks.ts:36-63`) | stage suites inert with no warning; `worker` and `scopeMode` suites warning and dropped (`:85`); `correctnessScorer` ignored | none | no |
| A48 | benchmark tasks | `SPEC.md:275`, `benchmark-task.schema.json` | task | exactly one `startingRepoRefs` entry, of this repository (`benchmarks.ts:68-72`), which is stricter than the spec | inert; `tags` ignored | none | no |
| A49 | checks | none: no such property in `F`, `W`, `R`; a search for `check` finds only prose (`SPEC.md:172-231`, `F:89`) | local x-sf only | Table B | local | Table B | `fy:45-76` |
| A50 | limits (workers, attempts, minutes, diff) | none: no match for `limit`, `attempt` or `timeout` in `SPEC.md` or `schemas/` | local x-sf only | Table B | local | Table B | `fy:32-34`, implementer, spiker |
| A51 | merge, account, permissions, guidance, protected paths, curator | none: no property for them in the schemas; `merge` appears only as list or harness merging (`SPEC.md:88,202`); `permission` is only about shared components, hooks and spawning (`SPEC.md:105,171`, `W:36`) | local x-sf only | Table B | local | Table B | Table B |

### Table B: every `x-sf` key

Schema: `packages/definition/schemas/x-sf.schema.json` (`x:` lines). Placements (`documents.ts:26-37`): factory, `workerDefaults`, stage, gate, list edge, worker, runner, task. `x-sf` anywhere else in a parsed resource is an error (`:72-73`). An absent `x-sf` is checked as `{}` (`:79-80`), so required keys are enforced. The key is not read on suites, scorers, automations or webhooks, and is refused there.

| # | Key | Placement | Loader | Run-time reader | Root use | Exact native field | Partial analogue and gap |
|---|---|---|---|---|---|---|---|
| B1 | `id` (`x:10`) | factory | required, pattern | `sf/start.ts:269,305,320`, `sf/order.ts:30`, `sf/move.ts:75` | `fy:27` | none | `name` is a display name, not a stable id |
| B2 | `account` (`x:11`) | factory | required; `account.ts:16-29` at start | `sf/start.ts:117,134,250`, `agents/launch.ts:39,50`; pi runs do not use it (`sf/pi.ts:63-83`) | `fy:28` | none | `harness.auth` says where one harness gets credentials, not which login or directory trees |
| B3 | `merge.policy` (`x:16`) | factory | default `manual` (`load.ts:76`); under `manual` every edge into a merge stage accepts only gate answers (`blueprint.ts:31,83-84`), and work cannot start there (`:144`), so a reachable merge stage needs a gate | `sf/wake.ts:52` (foreman gets `merge`) | `fy:30` auto | none | a gate could ask before a merge, but gates do not run |
| B4 | `merge.target` (`x:17`) | factory | default `main`; must be the default branch (`load.ts:55-60`) | `sf/start.ts:197-201`, `sf/merge.ts:62,113`, `sf/checks.ts:90` | `fy:31` | none | none |
| B5 | `limits.workers` (`x:24`) | factory | default 3 (`load.ts:77`) | `sf/wake.ts:149`, `sf/db.ts:1671-1672`; not `sf start`; counted per project database. User config's `maxWorkers` has no reader | `fy:33` | none | `instanceShape` sizes one sandbox, not concurrency |
| B6 | `limits.attempts` (`x:25`) | factory | default 3 (`load.ts:77`, `blueprint.ts:30`) | `sf/wake.ts:148`, `sf/db.ts:1667`, `sf/merge.ts:187`; not `sf start` | `fy:34` | none | none |
| B7 | `protectedPaths` (`x:28`) | factory | default `[]` | foreman merges only (`sf/merge.ts:123-126`) | `fy:35-43` | none | none |
| B8 | `curator.mustAsk` (`x:33`) | factory | default `public_name`, `breaking` (`load.ts:79`) | `sf/curator-pi.ts:42,48` | default | none | none |
| B9 | `curator.publicNames` (`x:38`) | factory | each must compile (`load.ts:61-68`) | `sf/curator-pi.ts:43` | unused | none | none |
| B10 | `checks.<name>` (`x:103-109`) | factory | a name with ` -- ` may not have `runFiles` (`x:106`); `setup-<n>` reserved (`blueprint.ts:133`) | `sf/start.ts:185-187` | install, typecheck, test | none | hooks run commands on agent events, give no exit-code proof |
| B11 | `…run` (`x:115`) | factory, task | required | `sf/checks.ts:188`, `sf/merge.ts:86` | 3 | none | `setupCommands` is setup, not a verdict, and is not run |
| B12 | `…timeoutMinutes` (`x:116`) | factory, task | default 15 (`benchmarks.ts:10`) | `sf/checks.ts:241` | 3 | none | none |
| B13 | `…required` (`x:117`) | factory, task | default true; a required check must be on some stage (`blueprint.ts:130-136`) | **load-time only**: nothing reads it at run time, and a full merge runs non-required checks too (`sf/merge.ts:66-71`) | unused | none | none |
| B14 | `…workerDefault` (`x:118`) | factory, task | kept only if declared | `sf/check.ts:18`, `sf/attempt.ts:157`, `sf/merge.ts:63` | install `false` | none | none |
| B15 | `…runFiles.run` (`x:123`) | factory, task | required with `runFiles` | `sf/checks.ts:139,188` | test | none | none |
| B16 | `…runFiles.files` (`x:123`) | factory, task | required with `runFiles` | `sf/checks.ts:74,91` | test | none | none |
| B17 | `guidance` (`x:48`) | worker, `workerDefaults` | unique; files read at load, inside the repository (`guidance.ts:10-29`); a worker's list replaces the default (`roles.ts:104,133`) | `agents/claude-code.ts:118`, `sf/lead-pi.ts:56`, `sf/curator-pi.ts:47`; **not the foreman** (`sf/pi.ts:34-45`) | `fy:24`; curator, lead | none | skills and the worker body hold text inside `.factory/`, not repository files |
| B18 | `limits.minutes` (`x:53`) | worker, `workerDefaults` | default 60; merged by key (`roles.ts:136`) | `sf/attempt.ts:56`, `agents/claude-code.ts:100`, `sf/start.ts:277,329`; pi runs have fixed limits (`sf/pi.ts:12`) | implementer 30, spiker 120 | none | none |
| B19 | `limits.diffLines` (`x:54`) | worker, `workerDefaults` | merged by key | `sf/attempt.ts:189` | implementer 400 | none | none |
| B20 | `permissions.access` (`x:61`) | worker, `workerDefaults` | default `read`; merged by key (`roles.ts:105-112`) | `agents/claude-code.ts:26-27,44,53,62,121` | 4 workers | none | `computerUse` and `networkPolicy` limit a sandbox, not tools |
| B21 | `permissions.unlisted` (`x:62`) | worker, `workerDefaults` | default `deny` | `agents/claude-code.ts:26-34` | 4 workers | none | `hooks.onAsk` covers only a hook's unanswered question |
| B22 | `permissions.allow` (`x:63`) | worker, `workerDefaults` | default `[]`; lists replace | `agents/claude-code.ts:47` | 4 workers | none | a strict hook can deny, not grant |
| B23 | `permissions.deny` (`x:64`) | worker, `workerDefaults` | default `[]` | `agents/claude-code.ts:58`, `sf/curator-pi.ts:34,41` | curator, spiker | none | hooks, as above |
| B24 | `action` (`x:73`) | stage | default `work`; a merge stage has no checks or gate (`blueprint.ts:69-72`) | **none** outside the loader | `fy:130` | none | the stage's `prompt` is prose only |
| B25 | `checks` (`x:74`) | stage | unique, declared (`blueprint.ts:54-56`) | unioned by role, not by stage (`sf/start.ts:317`, `sf/wake.ts:38`); a review runs none, an implementer only `typecheck` (`sf/start.ts:185-195`) | `fy:97,107` | none | stage `outputs` is prose |
| B26 | `attempts` (`x:75`) | stage | default is `limits.attempts` (`blueprint.ts:123`) | **none**: inert | unused | none | none |
| B27 | `openOn` (`x:83`) | gate | required; reserved and clashing words refused (`blueprint.ts:99-107`) | **none** | unused | none | gate `when` is prose |
| B28 | `answers` (`x:84`) | gate | required; each must lead to an edge (`blueprint.ts:108-110`) | **none** | unused | none | gate `outputs` is prose vocabulary |
| B29 | `outcomes` (`x:91`) | list edge | required; `needs_input`, `failed` reserved | `sf/review.ts:21` only | `fy:120,124` | none | edge `when` is prose that the scope's worker judges |
| B30 | `machine` (`x:96`) | runner | **not required**; only value `local` | **none** | `mac.yaml:8` | none | `platform` describes the machine's OS, not that it is this one |
| B31 | `checks` (`x:101`) | task | same definitions as B10-B16 | `hiddenChecks` (`benchmarks.ts:80`); **no reader** | unused | none | `successCriteria` is prose |

The two leads are confirmed: a check's `required` acts only at load, and `runner.x-sf.machine` is neither required nor read.

### Cross-reference for completeness

Upstream `SPEC.md` headings to rows:

| Heading (line) | Rows |
|---|---|
| Title (1), §1 Versioning (9) | A2 |
| §2 Layout (16), Resource Identity (43) | A1 |
| §3 File Formats (50), YAML (52), Markdown (55) | A1, A28 |
| §4 Inheritance (75), Field override rules (82) | A7, A9, A11, A18, A20 |
| Skills Precedence (97) | A21 |
| 4.1 Shared Components (101), Warp hosted (107) | A31, A40, A41 |
| Hosting your own (118), Export manifest (122) | A43 |
| Import files (132), References and overrides (144), Materialization (159) | A42, A12 |
| Hook sources (165) | A22 |
| §5 (179), 5.1 Factory (181) | A3, A5-A8, A19, A23 |
| 5.2 Workers (190), Extending a shared worker (200) | A28-A31 |
| 5.3 Blueprint (208), Extending a shared blueprint (227) | A32-A40 |
| 5.4 Automations (245) | A44 |
| 5.5 Runners (252) | A13-A17 |
| 5.6 Webhooks (258) | A45 |
| 5.7 Scorers (264) | A46 |
| 5.8 Benchmarks (271) | A47, A48 |

Upstream schemas to rows: `factory` A2-A8, A19, A23-A26, A32-A41; `common` A9-A13, A18, A20, A22, A23, A27, A29; `worker` A28-A31; `runner` A13-A17, A41; `settings` A43; `import` A42; `component-exports` A43; `automation` A44; `webhook` A45; `scorer` A46; `benchmark-suite` A47; `benchmark-task` A48. A49-A51 record absences.

Nested upstream properties and `common` definitions to rows:

| Names | Row |
|---|---|
| `owner`, `codeForge`, `deferred`; `codeForge` def | A5, A6, A27 |
| `type`, `model`, `reasoningLevel`; `harnessCommon`, `harnessDefault`, `harnessOverride`, `modelDefault`, `modelOverride`, `modelXorHarness*` | A9, A10 |
| `auth`, `source`, `secretName`; `harnessAuth` | A11 |
| `runnerRef` | A13 |
| `os`, `arch`, `linux`, `dockerImage`, `registryCredentialSecretName`, `mac`, `version` | A14 |
| `vcpus`, `memoryGb` | A16 |
| `secretName`, `secrets`, `uniqueSecrets` | A18, A19 |
| `command`, `args`, `env`, `url`, `headers`; `mcpServerEntry` | A20 |
| `format`, `path`, `repository`, `strict`, `onAsk`, `allowDeferred`; `hookSource` | A22 |
| `allowedHosts`, `deniedHosts`; `networkPolicy` | A23 |
| `gcp`, `projectNumber`, `serviceAccountEmail`, `workloadIdentityFederationPoolId`, `workloadIdentityFederationProviderId`, `aws`, `roleArn` | A24 |
| `requiredRepos` | A27 |
| `workerRole` | A29 |
| `promptParam` | A31, A40 |
| `nonEmptyString`, `nullableNonEmptyString`, `clearableString`, `optionalText` | value types |
| `sharedPlainName`, `sharedComponentName`, `sharedImportRef`, `sharedSettingsImportRef`, `sharedSourceRef`, `sharedSettingsSourceRef`, `sharedComponentExtends`, `sharedBlueprintRef`, `sharedWorkerRef`, `sharedWorkerName` | A31, A40-A43 |
| `source`, `repo`, `ref`, `bundles`, `include`, `exclude`; selectors `blueprints`, `workers`, `settings`, `runners`, `automations`, `scorers`, `routers`, `skills` | A42, A43 |
| `triggers`, `provider`, `event`, `filter`, `schedule`, `name`, `cron` | A44 |
| `authMode`, `signatureScheme`, `secretName`, `deliveryIdHeader`, `enabled` | A45 |
| `labels`, `value`, `score`, `passingScore`, `samplingRate`, `output`; `taskScopeMode` | A46, A47 |
| `tasks`, `configurations`, `correctnessScorer`, `scopeMode`, `worker`, `stage` | A47 |
| `title`, `prompt`, `successCriteria`, `tags`, `startingRepoRefs` | A48 |

`x-sf` definitions to rows: `factory` B1-B10; `checks`, `check` B10-B16, B31; `worker` B17-B23; `stage` B24-B26; `gate` B27, B28; `edge` B29; `runner` B30; `task` B31. `text`, `texts`, `words` and `count` are value types with no key. Object keys `merge`, `limits`, `curator`, `permissions` and `runFiles` are covered by their children.

### Rerun

The absence claims ("no reader") rest on these searches, run in bash from the repository root (zsh does not expand the glob held in `$S`). Each shows matches only in `packages/definition` and `packages/contracts`, except where a row names a reader.

```sh
S='packages/*/src'
grep -rnE '\.prompt\b|\.inputs\b|\.outputs\b|\.gates?\b|openOn|\.answers\b' $S   # sf matches are the curator's own prompt and answers
grep -rnE '\.to\b|\.when\b|\bstage\.' $S
grep -rnE '\.action\b|setupCommands|\.suites\b|hiddenChecks|\.machine\b|instanceShape' $S
grep -rnE '\.required\b' $S                  # sf/merge.ts:72 and sf/curator.ts:45 are other things, not the check's flag
grep -rnE 'definition\.(start|name)\b|stage\.attempts|maxWorkers|\.problems\b' $S
```

Upstream absences, in a clone at B:

```sh
git grep -n -i -w -E '(check|limit|permission|merge|account|attempt|timeout|protect|guidance|machine|curator)[a-z]*' 131a6e04ef01c287967a0470a55a9cf48b05b907 -- SPEC.md schemas
```

### Not verified

- Nothing was run through the loader, so no status was observed as behavior. In particular, the rejection of duplicate YAML keys (`SPEC.md:53`) rests on the `yaml` library's default and was not checked.
- Readers were found by text search and by reading the callers. A reader that reaches a field by a computed name would be missed.
- What the agents and pi do with the flags they receive.
- Code outside `packages/*/src`, such as programs that read `sf roster` or `sf outbox`.
- Whether each departure from ADR 0004 or the plan is intended.
- Upstream cross-file rules not listed in `SPEC.md` or a schema description.

## Step 3: review, feature branch, tester-fixer and test line

Static inspection. No loader, `sf` command or test was run for this evidence, and no existing test was read as proof. API credit spent: none. Citations are as in step 2; a bare `db.ts`, `merge.ts`, `review.ts`, `test-line.ts`, `attempt.ts`, `start.ts`, `wake.ts`, `reconcile.ts` or `curate.ts` is in `packages/sf/src/`. ADRs are in `docs/adr/`. ADRs 0049 and 0050 are `proposed`; 0004, 0029, 0036, 0048 and 0051 are `accepted`.

**The native graph, for all four.** A blueprint is a graph of stages in a scope that a worker drives (`SPEC.md:208-219`). An edge list carries prose `when` conditions, "evaluated in order" by that worker (`SPEC.md:223`, `F:471-504`). Stages may be disconnected and entered by automations (`SPEC.md:224`, `:248`). A search of `SPEC.md` and `schemas/` for join, parallel, queue, serial, retry, loop, attempt and merge finds no orchestration field: only the hits of the helper's last section.

### Review

**Shipped.**

- The review stage is the first stage whose role has kind `review` and whose edges hold both `approve` and `changes_requested` (`review.ts:16-23`). Edge targets and `when` are not read.
- A reviewer gets the goal, the plan, the whole diff and no check (`start.ts:185,219-226`). It may report `approve`, `changes_requested`, `needs_input` or `failed` (`review.ts:6-14`). Either verdict passes the task, unless the worktree has uncommitted changes or `HEAD` moved (`review.ts:94-103`, `attempt.ts:210-216`).
- A merge needs the latest completed review to be `approve` with no attempt after it (`db.ts:1254-1265`), and its stored identity to equal `changeId` after the rebase (`merge.ts:128-134`). The identity is `edits:` plus a SHA-256 over each file's header and its removed and added lines, in the diff from the target (`review.ts:28-69`). It leaves out unchanged lines and positions; a text file's blob IDs are dropped, a binary file's are kept. An approval stored under the earlier `git patch-id` identity does not match and needs a new review (`review.ts:32`).
- The third `changes_requested` since the owner's last input blocks the order with the findings (`db.ts:1598-1627`). The limit is the constant 3 (`db.ts:1607`). It is separate from `limits.attempts`, which bounds the attempts of one task.
- The foreman's instructions, not the edges, send findings back to the implementer or spiker (`.factory/workers/foreman/worker.md:36-40`). Code adds the findings to the fixing task's brief (`wake.ts:98-101`).

**Against ADR 0049.** The rejection limit and the identity match it. Three things differ:

| ADR 0049 | Code |
|---|---|
| "The runtime does not enforce it yet" (`0049-*.md:17`) | enforced, `db.ts:1254-1283` and `merge.ts:128-134` |
| a stale **or missing** approval is a `merge_failed` event (`:29`) | only a stale identity is (`merge.ts:131-132`). A missing review, a rejection or a later attempt is a refusal with no event (`merge.ts:175-176`) |
| the latest review approved and the identity matches (`:25`) | also refuses after any later attempt (`db.ts:1258-1264`), which is stricter |

**Intent, and a roadmap that lags.** The edits-only identity is shipped (commit `3aa6228`, `review.ts:34-69`) and ADR 0049 records it (`0049-*.md:27`, commit `a2c9c5e`). The roadmap item `review-survives-rebase` (`docs/roadmap/roadmap.json:486-494`) still has stage `next` and still describes `patch-id`. It is stale, not a description of the code.

**Graph.** `implement -> review`; `review -> implement` when changes are requested; `review -> merge` when approved. That is `.factory/factory.yaml:116-124`, with `x-sf.outcomes` on each edge.

**Native semantics and gaps.** The stages, the back edge and the prose conditions are native. A gate is not an equivalent: it waits for a person's response (`F:505-530`), not a model's verdict. The spec has no machine-readable outcome, no approval tied to a change, no rework limit and no merge action.

**Verdict: native with `x-sf`** for the graph and outcome matching. The change-bound approval and the limit of 3 are **outside the spec**: the graph shape switches them on, and no setting declares them.

### Feature-branch landing

**Shipped.** A curator feature becomes one work order for each slice, with `after` as its waits (`curate.ts:146-168`, `db.ts:795`). An order may wait for several (`db.ts:144-148`), and the lead may add waits (`0037-*.md:42`). A wait ends only when the other order has merged (`db.ts:820-836`). Each order has its own branch `sf/<slug>` (`db.ts:383`, `start.ts:196-197`) and lands by itself on the one target. So the "join" only holds back a start: no step joins branches, and `main` holds part of a feature until the last slice lands. A blocked slice holds its dependents. The state `cancelled` exists (`db.ts:18`), and a search found no code that sets it.

`x-sf.merge.target` must be the default branch (`packages/definition/src/load.ts:55-60`, ADR 0023). A feature draft is a proposal by the curator, not an execution of a feature branch.

**Intent.** Roadmap item `feature-line` (`roadmap.json:476-485`, 3 of 6 done): slices land on a feature's branch, and the line runs the full suite once for the feature. It needs an ADR that supersedes parts of 0023, 0030, 0032 and 0048. `0050-*.md:19` already names "a landing only on a branch".

**Graph.** For each slice, `plan -> implement -> review -> land-on-feature-branch`; then, once all slices are in, `test-feature -> land-on-main`.

**Native semantics and gaps.** The per-slice chain is native. The second half is not: the spec has no object that groups several work items, no join of their runs, and no branch or target field for a landing (`repositories` names an owner and a repository, `F:60-94`). Nested scopes compose stages inside one run (`SPEC.md:213`, `:216-219`), and this loader refuses them (step 2, A39). `x-sf.merge.target` is one fixed name for the factory, so it cannot name a branch for each feature.

**Verdict: outside spec.** An `x-sf` key could switch the policy on; the feature, its branch and its join stay runtime state.

### Tester-fixer

**Shipped: none.** No source file under `packages/*/src` mentions a tester or a fixer. The nearest loop is failure-triggered: a merge whose check or rebase fails records `merge_failed` (`merge.ts:178-189`), at most `limits.attempts` times since the owner's last input (`db.ts:1301-1317`). The foreman then adds an ordinary implementer task (`foreman/worker.md:27-32`), which runs only the typecheck (`start.ts:189-190`, ADR 0051), so it cannot rerun the failed test. It then needs a new review and a new merge. A spike goes to the spiker, which may run tests (ADR 0036), outside the line.

**Intent.** The tester-fixer "always runs for a feature and runs for a standalone order only when the line fails" (`roadmap.json:482`). `0050-*.md:15,19`: its runs will share the line and do not yet.

**Graph, failure-triggered, one order.** `merge -> tester-fixer` when the landing's checks fail; `tester-fixer -> review`; `review -> merge`.

**Native semantics and gaps.** A `tester-fixer` stage with its own worker, `x-sf.checks` and a conditional edge is valid syntax. Missing behaviour: the runtime reads no edge of the merge stage, so the foreman's instructions would have to route it; no role kind means tester-fixer; and a worker's `sf check` runs only picked and named test files, never the full suite (ADR 0048), and takes no turn in the line.

**Graph, always for a feature.** `all slices landed -> tester-fixer -> review -> land feature`.

**Native semantics and gaps.** The stage itself is native, and an automation may enter it directly with a runtime-defined `provider` and `event` (`SPEC.md:247-249`, `schemas/automation.schema.json:161-182`). This runtime only warns about automations (step 2, A44). The spec cannot say "when all these work items are done", or give the stage their shared branch.

**Verdict: failure-triggered: native with `x-sf`. Always-for-feature: outside spec.**

### Per-project test line

**Shipped.** A table in the project's database (`db.ts:217-225`). `sf merge` and the foreman's merge take a ticket when they ask (`db.ts:1340-1341`), and `merge.ts:164` waits until the ticket is first and the repository lock is free (`test-line.ts:69-85`). The sequence number only grows, so different orders of a project are served first in, first out. The turn covers the whole landing: rebase, checks, fast-forward and retries.

**Coverage.** `takeTurn` has one caller, `merge.ts:164`. So a worker's `sf check`, the spiker's runs and the install at a worktree stay outside. This matches `0050-*.md:19`, and not yet the roadmap's "Only that line runs tests in a project" (`roadmap.json:481`).

**Recovery.** A dead runner's ticket stays until its check's process group has ended. A group led by the recorded process is killed; one without that proof is waited for, with no time limit (`test-line.ts:19-47`, `db.ts:1194-1202`). Each waiting merge sweeps as it polls (`test-line.ts:77-81`). The dead merge itself is started again only when something reconciles: a wake, `sf start`, `sf reconcile` or `sf roster` (`wake.ts:181`, `start.ts:310`, `packages/sf/src/main.ts:43-51`, `reconcile.ts:21-25`), since there is no daemon (ADR 0025). The new one joins at the back (`db.ts:1372-1373`). A merge that died waiting is restarted any number of times. One that died while `checking`, after its turn came, is restarted once, and any later death of that merge, waiting or checking, blocks the order (`db.ts:1364-1371`; ADR `0040-*.md:18`).

**Intent.** `0050-*.md:19`: tester-fixer runs will share the line.

**Graph.** None: it is a resource that the `merge` stages of different runs wait for, not an edge in one run.

**Native semantics and gaps.** The spec has no queue, concurrency or lock field. `runner.instanceShape` sizes one sandbox (`R:28-49`), and `x-sf.limits.workers` counts workers, not test runs. No setting turns the line off or widens it.

**Verdict: outside spec.** It is runtime behaviour, and needs no declaration.

### Rerun

```sh
grep -rn 'takeTurn' packages/*/src              # test-line.ts, and merge.ts as the only caller
grep -rniE 'tester|fixer' packages/*/src        # no output, exit 1
grep -rn 'cancelled' packages/sf/src            # the schema, the type and two refusals; no write
grep -rn 'reconcile(' packages/sf/src           # the callers
```

After step 3 added a section to the helper, its default and pinned runs were compared again (same output apart from the date), and the output block of step 1 was replaced with the new pinned run. The standing factory check, separate from this evidence, was bare `sf check`: `typecheck passed`, `test passed: no files to run`.

## Recommendations

Ranked. Each is one work order. None comes from a change in the spec.

1. **Show loader warnings, and add one for `gates`.** Gain: a factory is told that a declared human pause will not happen (step 2, results 2 and 5). Files: `packages/definition/src/unsupported.ts`, `packages/sf/src/start.ts`, `packages/sf/src/main.ts`, and tests, including `packages/definition/test/load.test.ts:20`, which expects no problems from an example that declares a gate. Do not refuse gates on their own: under `merge.policy: manual`, the default (`load.ts:76`), ADR `0007-*.md:23` and `blueprint.ts:83-84,144` let work reach a merge stage only through a gate answer, as the example fixture does (`packages/definition/test/fixtures/example/.factory/factory.yaml:20,66-82`). Refusing them would also mean changing that rule and the fixture. This factory declares no gate. ADR: yes, to record that ADR 0007's gates are not active.
2. **Run `setupCommands` in a new worktree, as ADR 0004 says, or refuse them.** Gain: a declared setup no longer does nothing (step 2, result 3). Files: `packages/sf/src/start.ts`, tests; or `packages/definition/src/unsupported.ts` and `.factory/runners/mac.yaml`, a protected path. ADR: none to run them; one that supersedes that row of 0004 to refuse them.
3. **Build the feature branch with the policy in `x-sf`.** Gain: `main` never holds part of a feature, and one full suite proves it. Files: `packages/definition` (`load.ts`, `schemas/x-sf.schema.json`), `packages/sf/src` (`curate.ts`, `db.ts`, `start.ts`, `merge.ts`). Say what a blocked or cancelled slice does to the feature. ADR: yes, superseding parts of 0023, 0030, 0032 and 0048, as the roadmap says.
4. **Build the tester-fixer as a stage, after 3.** Gain: a break found at landing goes to a worker that can rerun it. Files: `.factory/factory.yaml` and `.factory/workers/` (protected), `packages/sf/src` (`start.ts`, `check.ts`, `test-line.ts`, `foreman.ts`). Its test runs take a turn in the line. ADR: yes, for who may run the full suite and for the line's new users (0048, 0050).
5. **Bring ADR 0049 and the roadmap in line with the shipped review gate.** Gain: no one reads that the gate is off or that the identity is still to be built, and the two stricter or different behaviours are either recorded or changed (step 3, the table under Review). The identity itself needs no work. Say that the gate is enforced (`0049-*.md:17`), that a missing review, a rejection or a later attempt refuses the merge without a `merge_failed` event (`:29`), and that a later attempt voids an approval (`:25`). Files: `docs/adr/0049-*.md`, `docs/roadmap/roadmap.json` (`review-survives-rebase`). This records the code as it is; wanting line 29's event instead is a change to `packages/sf/src/merge.ts`, `db.ts` and their tests. Ranked last: it changes no behaviour. ADR: amend 0049 while it is `proposed`; a new one if it has been accepted.

## Not verified, step 3

- Nothing was run: each behaviour is read from the code, including FIFO order, recovery and the refusals.
- The existing tests were not read, so whether they cover the three differences from ADR 0049 is unknown.
- That no code sets `cancelled` or calls the line otherwise rests on text search.
- Whether the foreman model follows its instructions.
- Whether the roadmap's "done" items are complete beyond the code cited here.
- The graphs that are not shipped were not loaded, so their validity against the schema and the loader was not checked.
