# How to write a lane

A lane is a named route of work in `x-churn.lanes.<id>` of `factory.yaml`, with its own blueprint and, if it needs them, its own checks. The id is lower-case letters, digits and hyphens, and starts with a letter.

## Which tree to edit

- A factory in the repository: its `.factory/`.
- A factory in a project home: the home's `.factory/`. A worker on an order for the home edits the copy `.churn-home/.factory/`, never a `.factory/` of the code.

## Examples

Each block goes in `.factory/factory.yaml`; a factory with both has them under one `x-churn.lanes`. Both use the roles `foreman`, `planner`, `implementer` and `reviewer` and the factory-wide check `typecheck`. The first also uses the prompt files `stages/plan.md` and `stages/review.md`. These stand for your project's own. Everything else that an example needs is shown with it.

### Documentation work

```yaml
x-churn:
  lanes:
    docs:
      goal: >-
        Write or repair the user documentation. The owner approves each change. Not for a change of code.
      checks: # added to the factory-wide checks, which this lane runs too
        links:
          run: 'node scripts/check-links.mjs'
          level: station
          timeoutMinutes: 5
      blueprint:
        worker: foreman
        start:
          to: plan
        stages:
          plan:
            worker: planner
            inputs: The request.
            outputs: A numbered plan with the pages to change.
            prompt:
              file: stages/plan.md # .factory/stages/plan.md
            to: write

          write:
            worker: implementer
            inputs: The plan, and any failed check, review findings or directions of the owner.
            outputs: A short summary of what changed and why.
            prompt: Carry out the plan. If this is a later attempt, fix the reported problem first.
            x-churn:
              checks: [typecheck, links] # factory-wide and added checks
            to: review

          review:
            worker: reviewer
            inputs: The plan, the summary and the diff.
            outputs: Findings, each with a file and line.
            prompt:
              file: stages/review.md
            gates: # an owner gate: leave it out if the reviewer's approval is enough
              owner-approval:
                when: The review approved the change.
                prompt: Read the diff and the review. Land this change?
                outputs: "'merge' to land it, or 'revise' with what to change."
                x-churn: { openOn: [approve], answers: [merge, revise] }
            to:
              - stage: write
                when: The review asked for changes, or the owner answered 'revise'.
                x-churn: { outcomes: [changes_requested, revise] }
              - stage: merge
                when: The owner answered 'merge'.
                x-churn: { outcomes: [merge] }

          merge:
            worker: foreman
            prompt: Merge the approved branch into the default branch and remove its worktree.
            x-churn:
              action: merge
            to: end
```

Without a gate, the edges of `review` are `changes_requested` back to `write` and `approve` to `merge`.

### A web UI change

The reviewer and the owner see a screenshot of each changed screen beside its reference before the change lands. A reference is the screen's mockup or, when there is none, a Markdown file of the project that describes the expected screen.

```yaml
x-churn:
  lanes:
    web-ui:
      goal: >-
        Change how a screen of the web app looks. The owner looks at each changed screen before it lands. Not for a
        change that no screen shows.
      blueprint:
        worker: foreman
        start:
          to: plan
        stages:
          plan:
            worker: planner
            inputs: The request.
            outputs: A numbered plan, with one screens block that lists each changed screen.
            prompt:
              file: stages/ui-plan.md
            to: implement

          implement:
            worker: implementer
            inputs: The plan, and any failed check, review findings or directions of the owner.
            outputs: A short summary of what changed and why.
            prompt: >-
              Carry out the plan. If this is a later attempt, fix each finding that is not labelled `note` and follow
              each direction of the owner. Add no screenshot to the change.
            x-churn:
              checks: [typecheck]
            to:
              - stage: render
                when: After any implementation, also a fix or a revision. Render, then review.
                x-churn: { outcomes: [done] }

          render:
            worker: ui-renderer
            inputs: The plan, and the evidence directory.
            outputs: The captured screens, and any that are blank or wrong.
            prompt:
              file: stages/ui-render.md
            to:
              - stage: review
                when: The screens were captured from the current code.
                x-churn: { outcomes: [done] }

          review:
            worker: reviewer
            inputs: The plan, the diff, and each screenshot with its reference.
            outputs: Findings, each with a file and line, or a screen and region.
            prompt:
              file: stages/ui-review.md
            gates:
              owner-look:
                when: The review approved the diff and every screen.
                prompt: >-
                  Compare each screenshot with the file under "mockup". If that is a Markdown file, it describes the
                  expected screen. Land this change?
                outputs: "'merge' to land it, or 'revise' with what to change."
                x-churn: { openOn: [approve], answers: [merge, revise] }
            to:
              - stage: implement
                when: The review asked for changes, or the owner answered 'revise'. Then render, then review.
                x-churn: { outcomes: [changes_requested, revise] }
              - stage: merge
                when: The owner answered 'merge'.
                x-churn: { outcomes: [merge] }

          merge:
            worker: foreman
            prompt: Merge the approved branch into the default branch and remove its worktree.
            x-churn:
              action: merge
            to: end
```

The renderer is a new role, because it needs one command that no other role has. It cannot edit, and `unlisted: deny` refuses every command that is not listed. Do not widen the rule to `node *`, `npm *` or `npx *`: each runs anything. Churn itself adds only `churn check`.

`.factory/workers/ui-renderer/worker.md`:

````markdown
---
description: Captures the planned screens of the web app and looks at them. Changes no code.
workerRole: custom
x-churn:
  limits: { minutes: 30 }
  permissions:
    access: read
    unlisted: deny
    allow:
      - Read
      - Grep
      - Glob
      - "Bash(node scripts/capture-ui.mjs *)"
---
You capture screens of the web app and report what they show. You never edit code, install anything or start the app yourself. `scripts/capture-ui.mjs` is your only command.
````

`.factory/stages/ui-plan.md`:

````markdown
Plan the change. For each step give the files to change and how to check it.

List every changed screen in exactly one block of this form, with one entry for each viewport that matters:

```screens
[
  {
    "name": "settings",
    "route": "/settings",
    "viewport": { "width": 1280, "height": 800 },
    "reference": "design/settings.png"
  },
  {
    "name": "settings-narrow",
    "route": "/settings",
    "viewport": { "width": 390, "height": 844 },
    "reference": "docs/screens/settings-narrow.md"
  }
]
```

- `name` is unique, in lower-case letters, digits and hyphens. It names the screenshot.
- `route` starts with `/` and is where the screen ends up, after any redirect.
- `reference` is a path from the repository root: the mockup or, when there is none, a Markdown file that describes the expected screen by region. If that file does not exist yet, give its whole text in a step of the plan.

If you cannot tell what a screen must look like, end with `needs_input`.
````

`.factory/stages/ui-render.md`:

````markdown
Run exactly this command once, from the root of the worktree, with no prefix, pipe or redirect:

`node scripts/capture-ui.mjs <plan> <evidence directory>`

`<plan>` is the path of the `attempt-result.json` of the stage `plan`, under "Reports of earlier stages". `<evidence directory>` is the path after "Evidence directory:" in this brief. Put each path in place of its name, quoted for the shell.

If it fails, report `failed` with its error. Otherwise open each screenshot that `manifest.json` in the evidence directory lists, and report any that is blank or wrong.
````

`.factory/stages/ui-review.md`:

````markdown
Read the whole diff. Then read `manifest.json` in the evidence directory of this brief, and compare it with the `screens` block of the plan. Open both files of every pair: `file` is in the evidence directory, and `reference` is in the worktree.

- Compare a screenshot with a mockup by region. Compare it with a Markdown reference statement by statement.
- These are required findings: no manifest; a planned screen that is missing or has another reference; a screenshot that is blank, shows another screen, or differs from what its reference or the plan asks for.
- A reference that this change adds or edits must say what the plan says. A change to `scripts/capture-ui.mjs` that the plan does not ask for is a required finding.

Name the screen and the region of each visual finding, and the file and line of any other. Compare every pair again on a repeat review, because the screens were rendered again. Report `approve` only if no required finding remains, else `changes_requested`.
````

**The owner's look.** Only an `approve` opens the gate. The order is then blocked, and its reason lists the same pairs that the reviewer compared, with absolute paths. The line `mockup:` holds the reference, so it can name a Markdown file: read it and check the screenshot against what it says. If the reason says "No evidence was recorded.", do not answer `merge`.

Write the reply in a file and send it with `churn say <order id> --text-file <file>`. Copy the code from the reason. To land the change, the file is exactly:

```text
merge <code>
```

To send it back, the first line is exactly `revise <code>`, and your directions are on the lines below, which are required:

```text
revise <code>
The Save button must stay visible at 390 px.
```

Any other reply approves nothing. After `revise`, and after a review that asks for changes, the work returns to `implement`, and then needs a new render and a new review. The next look has a new code.

**The capture script** belongs to the project. This one uses Playwright, on macOS or Linux; change the part marked as the project's own.

`scripts/capture-ui.mjs`:

````js
// Captures the planned screens. Usage: node scripts/capture-ui.mjs <plan> <evidence directory>
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";

// ---- The project's own ----
const PORT = 4173;
// It must listen on 127.0.0.1 only, and use local stand-ins, a test sign-in and seed data.
const START = ["npm", ["run", "start:capture"]];
const READY_MS = 60_000;
/** Waits for what a screen loads late. */
const settled = (page) => page.waitForLoadState("networkidle");
// ---------------------------

const origin = `http://127.0.0.1:${PORT}`;
const root = realpathSync(process.cwd());
let app;
let browser;

const outside = (path) => {
  const found = relative(root, path);
  return found === ".." || found.startsWith(`..${sep}`) || isAbsolute(found);
};

/** Whether a request stays in the app. */
const local = (url) => url.startsWith("data:") || new URL(url).origin === origin;

function readPlan(file) {
  const summary = String(JSON.parse(readFileSync(file, "utf8")).summary);
  const blocks = [...summary.matchAll(/^[ \t]*```screens[ \t]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*\r?$/gm)];
  if (blocks.length !== 1) throw new Error(`the plan needs one screens block, and has ${blocks.length}`);
  const screens = JSON.parse(blocks[0][1]);
  if (!Array.isArray(screens) || !screens.length) throw new Error("the plan lists no screen");
  const names = new Set();
  for (const screen of screens) {
    const { name, route, viewport, reference } = screen ?? {};
    if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`bad screen name: ${name}`);
    if (names.has(name)) throw new Error(`screen ${name} is planned twice`);
    names.add(name);
    if (typeof route !== "string" || !route.startsWith("/") || !local(new URL(route, origin).href)) {
      throw new Error(`screen ${name}: ${route} is not a route of the app`);
    }
    if (![viewport?.width, viewport?.height].every((size) => Number.isInteger(size) && size > 0)) {
      throw new Error(`screen ${name}: the viewport needs a width and a height`);
    }
    if (typeof reference !== "string" || !reference || isAbsolute(reference)) {
      throw new Error(`screen ${name}: the reference must be a path from the repository root`);
    }
    const path = realpathSync(resolve(root, reference));
    if (outside(path) || !statSync(path).isFile() || !statSync(path).size) {
      throw new Error(`screen ${name}: ${reference} is not a file of the repository, or is empty`);
    }
  }
  return screens;
}

/** Whether anything listens on the app's port. */
const taken = () =>
  new Promise((done) => {
    const socket = connect(PORT, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });

/** Whether the app answers without a server error. */
const answers = async () => {
  const response = await fetch(origin, { redirect: "manual", signal: AbortSignal.timeout(2_000) }).catch(() => undefined);
  return response !== undefined && response.status < 500;
};

async function startApp() {
  if (await taken()) throw new Error(`something else already listens on ${origin}`);
  // No shell, and a group of its own, so that the end reaches every process that the command starts.
  app = spawn(START[0], START[1], {
    detached: true, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, HOST: "127.0.0.1", PORT: `${PORT}` },
  });
  await once(app, "spawn");
  for (const deadline = Date.now() + READY_MS; Date.now() < deadline; await sleep(250)) {
    if (app.exitCode !== null || app.signalCode !== null) throw new Error("the app ended before it was ready");
    if (await answers()) return;
  }
  throw new Error(`the app was not ready after ${READY_MS / 1000} seconds`);
}

async function capture({ name, route, viewport }, dir) {
  const context = await browser.newContext({ viewport, serviceWorkers: "block" });
  try {
    const refused = new Set();
    // This also sees where a redirect leads, which `route` does not.
    context.on("request", (request) => {
      if (!local(request.url())) refused.add(new URL(request.url()).origin);
    });
    await context.route("**/*", (handled) => (local(handled.request().url()) ? handled.continue() : handled.abort()));
    await context.routeWebSocket((url) => url.host !== new URL(origin).host, (socket) => {
      refused.add(socket.url());
      return socket.close();
    });
    const external = () => {
      if (refused.size) throw new Error(`screen ${name} asked for ${[...refused].join(", ")}; serve it from the app`);
    };
    const page = await context.newPage();
    const planned = new URL(route, origin);
    const response = await page.goto(planned.href).catch((error) => {
      external();
      throw error;
    });
    if (!response?.ok()) throw new Error(`screen ${name}: ${planned.href} answered ${response?.status()}`);
    await settled(page);
    const shown = new URL(page.url());
    // For example a sign-in page in place of the screen.
    if (shown.origin !== planned.origin || shown.pathname !== planned.pathname) {
      throw new Error(`screen ${name}: ${planned.pathname} ended at ${shown.href}`);
    }
    await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled" });
    external();
  } finally {
    await context.close();
  }
}

/** Closes the browser and ends the app, however far they came. */
async function stop() {
  await browser?.close().catch(() => {});
  if (!app?.pid) return;
  const signal = (name) => {
    try {
      process.kill(-app.pid, name);
    } catch {
      // Nothing of the group is left.
    }
  };
  const ended = app.exitCode !== null || app.signalCode !== null ? undefined : once(app, "exit");
  signal("SIGTERM");
  await Promise.race([ended, sleep(5_000, undefined, { ref: false })]);
  signal("SIGKILL");
}

// `on`, not `once`: a second signal must not end this process before the app.
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, () => stop().finally(() => process.exit(1)));

try {
  const [plan, evidence, ...rest] = process.argv.slice(2);
  if (!plan || !evidence || rest.length) throw new Error("usage: capture-ui.mjs <plan> <evidence directory>");
  const inside = "the evidence directory must be outside the worktree";
  if (!outside(resolve(evidence))) throw new Error(inside);
  mkdirSync(evidence, { recursive: true });
  const dir = realpathSync(evidence);
  // Again, for a link that leads back into the worktree.
  if (!outside(dir)) throw new Error(inside);
  // A run that fails leaves no manifest, so old evidence never passes for new.
  rmSync(join(dir, "manifest.json"), { force: true });
  const screens = readPlan(plan);
  await startApp();
  browser = await chromium.launch({
    // The handlers above close the browser and also stop the app.
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
    // No other host name resolves, also after a redirect, and no proxy resolves one instead.
    args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--no-proxy-server"],
  });
  for (const screen of screens) await capture(screen, dir);
  const items = screens.map(({ name, reference }) => ({ name, file: `${name}.png`, reference }));
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify({ items }, null, 2)}\n`);
  console.log(`captured ${items.length} screens in ${dir}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await stop();
}
````

**Project setup** is not the renderer's work. Give the renderer no shell and no setup command.

- Land the script, its `start:capture` command and `playwright` as a development dependency in an ordinary order before the lane. An order that defines a lane changes only `.factory/`.
- In setup, install the browser on the machine with `npx playwright install chromium`, and again when the Playwright version changes.
- A new worktree has no `node_modules`. Let the `implementer` run your exact install command, such as `Bash(npm ci)`, or install in a hook of your own `wt` config. The renderer works in the same worktree later.
- Choose the start command, a free port, the test sign-in and the seed data. Use no real account or production data: the screenshots show them.

**Keep it local.** The app must listen on 127.0.0.1 only; the script passes `HOST` and `PORT` but cannot make the app obey them. Serve fonts, scripts and images from the app and turn analytics off. The script blocks the browser's requests and WebSockets to any other origin, and a screen that tries one fails the capture. This is a guard, not a sandbox:

- A redirect is not routed. The script sees it and fails the screen, and no other host name resolves, but the request to an IP address or to another port of 127.0.0.1 may still be sent.
- The app's own process is not limited. Give it local or offline stand-ins for its database, its APIs and its sign-in.
- The script cannot stop the app if it is itself killed with `SIGKILL`.

**Evidence is not committed.** Churn keeps the evidence directory with the order, outside the worktree, and the script refuses one inside it. The references are in the worktree and committed with the change, because the gate reads them there.

## Rules that the loader enforces

- The blueprint's `worker` is the foreman, and `end` can be reached from the start stage.
- Every stage's role exists, and is not the curator, lead or driver. Only a merge stage uses the foreman. A merge stage has no checks and no gate.
- Every edge leads to a stage of the lane or to `end`, and no outcome leads to two edges. `needs_input` and `failed` are reserved.
- A gate has one edge for each answer. A word in `openOn` is neither an answer nor the outcome of an edge. A stage has at most one gate.
- With `merge.policy: manual`, only gate answers lead into a merge stage.
- Every check that a stage names is factory-wide or added by this lane.
- An added check that is required, which is the default, is run by a stage of the lane. Otherwise it needs `required: false`.
- An added check may not take a factory-wide name. No check is named `<lane>:<added check>` or `setup-<number>`.
- A check gets only a short environment, such as `PATH` and `HOME`. An added check names each other variable that its command needs, never its value, in `inheritEnv`.
- With `x-churn.layeredChecks.enabled`, each check has a `level` (`station`, `merge` or `full`), and the lane `integration` must stay, built by the role `integration`.

## Roles

Reuse a role first. A new one is `.factory/workers/<name>/worker.md`, with a `description` and a `workerRole` in its front matter and its instructions below. Add one only when the work needs other permissions, another kind of role or lasting instructions. Otherwise a stage `prompt` is enough. Lanes declare no roles of their own, so a change to a shared role changes every lane that uses it.

## Conventions

- Follow the project's names for lanes, stages, checks and prompt files.
- Say in the `goal` what the lane is for and what it is not for: it is how a lane is chosen.
- Keep the factory-wide checks as they are. Every lane's landing needs them.

## Commit order

Put the declaration and the new roles and prompt files that it names in one step, so that no commit has an invalid definition.

## Approval

In a repository, the change lands with the owner's `churn merge`. With a project home, the owner approves it with `churn home approve <repo>`.

## Removal

Open and blocked orders in a removed lane cannot land until it is back. When you remove the last lane, remove the empty `lanes` map too. Leave role and prompt files alone, because others may use them.
