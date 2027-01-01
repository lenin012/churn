# Evaluating a skill

After the owner selects a release containing skill evaluation with `churn update`, start with a preview from that installation. Use the candidate skill folder and the repository to evaluate:

```sh
churn skill-eval /path/to/skill --repo /path/to/repo
```

Preview starts no workers. It shows the candidate's placement, recipients, delivery and approximate token overhead. A shared skill can be overridden by a role-local skill of the same name; an outside candidate is treated as a local addition to the selected role. Claude Code receives skills as a plugin, Codex receives a file-path listing, and Pi has no skill delivery. The token estimates use UTF-8 bytes divided by four, rounded up: Claude frontmatter is a proxy for always-carried metadata, and the on-read estimate assumes each delivered file is read once. These are not provider token counts.

If a scenario set exists, preview shows every scenario, its resolved commit and checks, and the planned trial and review counts. If none exists, create one yourself or explicitly request a separate generation run:

```sh
churn skill-eval /path/to/skill --repo /path/to/repo --write-scenarios
```

This starts one read-only planner run and no trials or reviews. It requires that neither a shipped nor a saved set exists. The generated set has the requested count, including exactly one control and at least one fits scenario. The command validates it, prints the editable path and a new preview, and ends. Inspect and edit the scenarios before consenting to trials; generation does not consent to them. A present invalid set is an error, not a reason to fall back or regenerate.

When the preview is satisfactory, start the comparison separately:

```sh
churn skill-eval /path/to/skill --repo /path/to/repo --yes
```

This requires a valid set and a selected role that can receive the skill. A write-capable role also needs an eligible cold reviewer. The command prints the plan before launching. Each scenario has two arms, with and without the candidate, and each arm runs once per repeat in a fresh checkout and session. Thus `scenario count × 2 × repeats` gives the trial count; a write-capable trial also has one review opportunity. Launch refusals and incomplete observations can reduce the number actually measured. No work order, proof, test-line turn or merge is created.

The accepted options are:

| Option | Meaning |
| --- | --- |
| `--repo <path>` | Required repository path. |
| `--role <role>` | Role to compare; defaults to `implementer`. |
| `--scenarios <n>` | Positive integer, default `3`; used only when generating. Generation requires at least `2`. |
| `--repeats <n>` | Positive integer, default `2`; repeats per arm per scenario. |
| `--write-scenarios` | Consent to one scenario generation run. |
| `--yes` | Consent to trials using an existing valid set. Cannot be combined with `--write-scenarios`. |
| `--json` | Produce JSON output. During trials the pre-launch plan goes to stderr, leaving the result on stdout parseable. |

## Scenarios

The skill's `evals/` directory takes precedence over saved scenarios. It must contain only regular, non-symlink files named `<id>.json`, without subdirectories or links. Each file contains one scenario object. IDs use lowercase ASCII letters, digits, hyphens and underscores, and start with a letter or digit. For example, `evals/add-check.json` could contain:

```json
{
  "title": "Add a focused check",
  "brief": "Make a small repository-specific change and verify it.",
  "kind": "fits",
  "checks": []
}
```

Every object requires a nonempty one-line `title`, a string `brief`, a `kind` of `fits` or `control`, and a `checks` array. Check names must be declared by the factory; the array may be empty. The set must contain at least one `fits` scenario. A control describes work that does not fit the skill and can help measure carrying cost. Unknown fields are rejected. An optional `startCommit` pins the starting commit. It must be a full lowercase 40- or 64-character commit ID resolving to that commit in the target repository. When omitted, the default-branch head is captured once for the set when it is loaded. Checks are resolved to their declared specifications for the trials.

Saved scenarios are one JSON object keyed by scenario ID, with the same scenario objects as values. They are used only when `evals/` is absent. Generated scenarios are saved with resolved commits, so editing them is necessary to change those pins. The saved path is printed after generation and has the form `<project-state>/skill-eval/scenarios/<key>.json`; the key identifies the canonical repository and candidate folder, so same-named folders do not share a set. The project state root is `$CHURN_STATE_DIR/projects/<factory-id>`, or `~/.local/state/churn/projects/<factory-id>` when `CHURN_STATE_DIR` is unset.

## Checks during a trial

A trial's worker can run `churn check` in its own checkout. It may run only those of the scenario's checks that its role could run in ordinary work:

- An implementer gets the check `typecheck` and, with layered checks, the files of the check `unit`.
- A verifier, and any other role that is not an implementer or a reviewer, gets all of the scenario's checks.
- Reviewers and the scenario planner have none.

A check that needs a turn in the test line is refused, because a trial has none. With layered checks that is a check of level `full`; without them it is every check but `typecheck` for a verifier. Such a call runs nothing.

These results are diagnostics for the worker. They record no proof, and they are separate from the verdicts of the checks that run after the trial.

## Reading the results

The command prints paths to the trial ledger and both assessments. They are stored locally under `<project-state>/skill-eval/trials/<key>/<run-id>.json`, with `.assessment.txt` and `.assessment.json` appended to the ledger path for the human-readable and JSON reports. The ledger retains the plan and recorded observations after disposable checkouts are cleaned up.

The reports compare each scenario and arm using the available observations: planned, ran and unmeasured counts, contributing counts, minimum, median and maximum, and the median difference with the skill minus without it. Outcomes have explicit denominators. Skill use and changed lines are descriptive; unavailable evidence is not proof of non-use. A directional measure is labeled better or worse only when the observed ranges are strictly disjoint; overlapping or touching ranges, missing bounds and descriptive measures receive no measurable difference. Small samples, missing observations and the chosen scenarios limit what can be concluded about future work. A control can describe carrying cost, but the report states when none measured it in both arms.

Where the factory declares a factory-wide check `install`, it runs once in each trial's checkout before the scenario's checks, even if the worker already installed. If it does not pass, no other check runs, and the report shows each as `not run:` with the reason: install failed, timed out, changed tracked files or could not start. Such a check counts as unmeasured, not as failed. Without an `install` check, the scenario's checks run on the checkout as the worker left it ([ADR 0150](adr/0150-install-before-measuring-skill-evaluation-checks.md)).

Usage and trial and reviewer costs are reported separately where available. Dollar values are local API list-price equivalents, not bills; missing usage or prices remain unknown or unpriced. Review findings depend on a valid independent review and do not establish complete correctness.

Each disposable checkout is made in a `.churn-isolated-*` folder beside the repository, where the same account rules apply as for other worktrees. Normally it is removed after its result has been consumed. Under ADR 0141, an interrupted evaluation can leave a throwaway checkout; the recovery diagnostic names the recorded checkout for the owner to remove by hand after the owner process is verified gone. Cleanup failures retain a diagnostic for later investigation.
