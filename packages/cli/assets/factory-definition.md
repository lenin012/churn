A factory definition is the `.factory/` folder. With a project home, edit its copy, `.churn-home/.factory/`; otherwise edit the repository's `.factory/`. The loader refuses the whole definition on any error, and also refuses keys that it does not know.

### Files

- `factory.yaml`: `schemaVersion: "0.2.0"`, `name`, `repositories`, `workerDefaults`, `blueprint`, and the runtime's settings under `x-churn`.
- `workers/<role>/worker.md`: the role's name is its folder. The front matter holds `description`, `workerRole` (`foreman`, `spec`, `implement`, `review`, `verify` or `custom`) and what differs from `workerDefaults`. The body is the role's standing instructions. The curator, lead and driver are marked by their folder and have no `workerRole`.
- `stages/<name>.md` or any other file under `.factory/`: a prompt that a stage names as `prompt: { file: stages/<name>.md }`. The path is from `.factory/`. A short prompt can be written inline.
- `runners/<name>.yaml`, and `skills/<name>/SKILL.md` for skills that every role gets.
- `x-churn.generatedPaths` is optional: gitignore-style patterns from the repository root, like `protectedPaths`. A first review lists the matching files in place of their patches. Common lock files and deleted files need no pattern.

### Lanes, stages, edges and roles

- `blueprint` is the route of work without a lane. A lane is `x-churn.lanes.<id>`, with a `goal`, its own `blueprint` and optional `checks`. The id is lower-case letters, digits and hyphens, and starts with a letter.
- A blueprint has `worker`, which is the foreman, `start: { to: <stage> }` and `stages`. There is one entry stage, and `end` must be reachable from it.
- A stage names a role in `worker`, which must exist and is not the curator, lead or driver. It has a `prompt` and `to`, and can have `inputs`, `outputs`, `gates` (at most one) and `x-churn.checks`, `attempts` or `action: merge`. Only a merge stage uses the foreman, and it has no checks and no gate.
- `to` is one stage name, taken on the outcome `done`, or a list of `{ stage, when, x-churn: { outcomes: [...] } }`. Every target is a stage of the same blueprint or `end`. No outcome leads to two edges. `needs_input` and `failed` are reserved.
- A gate has `prompt`, `outputs` and `x-churn: { openOn, answers }`. Each answer has one edge. A word in `openOn` is neither an answer nor the outcome of an edge. With `merge.policy: manual`, only gate answers lead into a merge stage.

### Checks and levels

- Factory-wide checks are `x-churn.checks`. A lane's `checks` add to them, and may not take a factory-wide name. A check has `run`, and can have `timeoutMinutes`, `required`, `workerDefault`, `level`, `runFiles` and `inheritEnv`.
- A stage names only factory-wide checks or those of its lane. A required check that a lane adds is run by one of its stages.
- With `x-churn.layeredChecks.enabled`, each check has a `level`, `station`, `merge` or `full`, and the lane `integration`, built by the role `integration`, stays.
- No check is named `setup-<number>` or `<lane>:<added check>`.
- Change checks by adding them. Do not remove, weaken or rename one that the task does not name: every lane's landing needs the factory-wide ones.

### Roles

- Reuse a role before you add one. A lane declares no roles of its own, so a change to a role changes every lane that uses it.
- Give a role the least access that its work needs, under `x-churn.permissions`: `access: read` unless it edits, `unlisted: deny`, and `allow` with only the tools and commands that it uses. Do not allow a command that runs anything, such as `node *` or `npm *`.

### Validation and effect

- The check `definition`, `churn validate-definition`, loads `.factory/` with the running runtime's loader. It runs at the gate. Put each declaration and the files that it names in the same change.
- With a project home, the workers of an order keep the home commit that the order started on.
- With the factory in the repository, nothing is pinned: the definition is read from the main checkout. Once a change has landed there, the next worker and the next foreman run of every open order use it. A worker that already runs keeps what it started with.
- A change of the definition does not steer the order that makes it: a landing is judged by the definition in force when it lands, and new work gets the new one only after the owner has merged or approved it.
