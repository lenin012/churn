# Churn Studio: design record

Churn Studio is an opt-in Herdr layout (`layouts/churn-studio.json`) for everyday,
task-driven work with a factory. The other layouts do not change.

## Direction

- Intuitive for daily use: start from the task at hand, not from the tool.
- The feature checklist is a starting point, not a ceiling. Inside Studio, look for
  better discoverability, continuity (nothing lost on a switch) and recovery
  (every failure says what to do next).
- Herdr's default layout and shipped blocks are the authority for settings,
  machines, workspaces, tabs, splits, files and changes. Write a custom mod only
  for what Herdr does not already draw.

## Read before writing a mod

The installed Herdr is the reference. Read it first, and never change anything there:

- `~/.config/herdr-app/AGENTS.md`: the model, layouts, commands and mods
- `~/.config/herdr-app/herdr.d.ts`: the `herdr` module
- `~/.config/herdr-app/gpui-kit.d.ts`: elements (large: read the parts you need)
- `~/.config/herdr-app/mods/`: shipped mods
- `~/.config/herdr-app/layouts/main.json`: the default layout

If access is denied, say so here or in the report. Do not work around it.

## Reviewed

- Layouts: `factory-carbon`, `churn-gobbler`, `churn-night-run`, `churn-potion-class`,
  `churn-shadow-scroll`, `churn-shop-floor`.
- Mods: `churn-carbon-bar`, `churn-carbon-desk`, `churn-curate`, `churn-intake`,
  `churn-roster`, `churn-skins`.
- The CLI lifecycle in `docs/ONBOARDING.md`.

Some were read in full and others only searched. This is a code and reference
review. Nothing was observed running.

## Problems found by reading the code

- The desk lists projects only for open workspaces.
- Intake, curator and roster are separate dialogs.
- "Direct" is unexplained.
- Failed requests and home patches are not surfaced by the desk (it keeps only
  running requests; a failed one shows in the curator dialog).
- Drafts are lost on a workspace change.

## Baseline screenshots

Not available: no worker may run herdr-app.

## Herdr API used

From `AGENTS.md` and `herdr.d.ts` as installed; not observed at run time.

- `run(name, args)` returns null. Commands:
  - `space.new {name, folder, argv, machine, focus}`. `machine: ""` means this
    computer. Omitted, it is the focused space's machine for keys and clicks, but
    this computer for scripts, so pass it always.
  - `space.select`, `space.rename`, `space.close`, `tab.new`, `pane.split`,
    `pane.zoom`, `terminal.peek {terminal}`
  - `layout.show`, `layout.hide`, `layout.toggle` and `layout.resize {id}`, and
    `layout.switch {name}`
  - `app.palette`, `app.help`, and `app.settings {section}` with `look`, `machines`,
    `alerts`, `updates`, `privacy`, `keyboard` (macOS)
- `argv` runs in the person's login or interactive shell, which stays open
  afterwards. That arguments pass literally is not stated there: verify it.
- `exec(cmd, args, { cwd, on, timeout })`: 30 s default, 600 s cap, rejects on
  timeout. Without `on` it runs locally.
- `pickFolder({ prompt })` resolves to a local folder or null.
- `machines()` gives `name` (null is this computer) and `layout`: `loading`, `ready`
  or `unavailable`.
- `setShared` persists to `shared.json` in the Herdr home, so it survives restarts.
- `.on_size_change((size, cx) => …)` on a root element, `checking()`.
- `Button.new(id)` from `gpui-base` is an unstyled control.
- Not checked against the installed version (from published docs):
  `cx.write_to_clipboard(text)`; that `Button` handles Enter and Space, and has
  `.disabled()` and `.selected()`. Look them up in `gpui-kit.d.ts` before use.
- Seen in the shipped `sheet-tabs` mod: `Button.new(id)` with `.on_click`, `.tooltip`,
  `.accessibility_label`, `.hover` and `.focus`. Studio uses only these, and shows a
  selected control by its background and its label.

## Views

The mode comes from the `hidden` flags: `sheet` hidden is Factory; otherwise
`factory` hidden is Terminal, else Split. The Sidebar toggle is separate. New
terminal and Open folder show `sheet` first, so the new terminal is seen. Selecting a workspace keeps the view: in
Factory the panel follows it and the terminals stay folded.
Picking a project in the switcher selects its open workspace, or opens one in its folder if it has none, so the
terminals are always those of the project shown.

## Shared keys

`churn.studio.view`, `.summary`, `.open`, `.costs`, `.drafts`, `.onboard`, `.side.narrow`
(the sidebar was folded because the window is narrow), each under the
`churn.studio` prefix.

`churn.studio.view` is `{ project, closed, space, outside }`: `project` is a repository path,
`"all"`, or null while nothing is chosen (only then is one suggested).

The panel follows the selected workspace (`follow` in `main.js`). `space` is the last one it followed, so what
the switcher picks stays until another is selected. The project is the one `suggestProject` gives among the
registered ones. With none, `project` is the folder itself and `outside` is `{ path, git }`: the panel offers to
onboard a Git repository, and says that any other folder has no project. A remote folder is not read: `outside` is
then `{ path, git: false, machine, name }`, `path` is `machine:folder` so that it matches no local project, and the
panel says which machine the workspace is on and offers only "See all projects".

## Projects and targets

`project.js` holds the rules, without Herdr imports. A project is a `repo` path,
never a workspace or a machine. An action locks its target (`lockTarget`), and
before it runs passes the read state to `checkTarget` or `checkOrder`, so older
data is only looked at. `callChurn` errors carry `kind`: `missing`, `refused` or
`unknown`.

It also holds `filter` (a station), `groups` and `open` (which groups and orders
are open), `more` (`{ Completed: true }` once all completed orders show), `listSort` (`newest` or `oldest`,
of the work list) and `sort` (of the "Needs you" page). The text of "Filter orders" is in no shared key: it is
the factory view's own field.

## Work view

- `workList` in `work.js` makes the groups and every count around them. An order under "Needs you" is not
  listed again in another group. A request the curator is working on is listed under "In progress".
- The station filter keeps the open work that is at that station now, as its card counts it, so settled
  orders are hidden. It is one filter: the card, the stations dropdown and the chip all set `filter`.
- A group with no rows is not drawn.
- The sidebar's "Agents" part lists the factory's orders, then every other running agent (`sidebarList` in
  `side-model.js`). An agent whose terminal is an attempt's of a listed order is that order's row.
- Waiting and Completed start folded below `WIDE`, unless a filter is on.
- A copy with no `role` (`mod.open`) is the menu.

## Costs

The Costs page takes the factory panel's place, as "Needs you" does (`costs-view.js`; the numbers are in `costs.js`).
It reads the report of the period and of twice the period, and the difference is the period before. A read is kept for
five minutes. A finished order opens under its row, as on the work list, and only an order of the roster takes a press.
Above it stands why it cost what it did, from the order's timing, which is read once it is opened and then kept.
The overview header shows the cost for each landed order over the last day, and that press opens the page.
By the width of its content: under 560 a role takes two lines; under 700 the headline stacks; from 940 models and waste
stand beside the roles; from 1460 there are two halves, the roles and models in one, the orders and waste in the
other. While the report runs, the same cards stand with placeholders.

## Widths

The factory panel picks its form from its own width; the constants are in `factory-view.js` (`COLUMNS` in `ui.js`).

| Panel | What changes |
|---|---|
| under 500 (`NARROW`, a 900 px window) | rows without station or time, stacked counts, no filter controls (a typed filter does not apply), no path or "Updated" in the header |
| under 700 (`PATH`) | no path in the header of a project, and short words in its cost figure |
| under 520 | an opened order puts its buttons under the reason and its stations in two rows of three |
| under 560 (`TWO_ROWS`) | the stations are two rows of three |
| from 860 (`WIDE`) | full tables with a header; station cards list two ids |
| from 1500 (`COLUMNS`) | counts and stations in one row; Needs you as cards, work in progress as cards with a stage bar, the other groups beside them; an opened order has a column of its own, and one is open at a time |
| over 1950 (`CONTENT`) | the content stays that wide, in the middle |

The window: under 1100 the bar drops its labels; under 1000 it also shows search and the terminal as icons, and the
sidebar folds to its rail. The layout lets the factory panel go down to 440.

Against the wide frame: the sidebar is 231, not 279 (drag it), and the filter controls stay, which it does not draw.

## Without Churn

`churn.studio.summary` is `{ missing: true, at }`, and the bar is the one of the first run.

## Screenshots

`sh herdr-app/test/shots.sh <output folder>` takes every screen, in about five minutes. It starts a Herdr of its own:
home, sockets, session and Churn folders are in a temporary folder that it removes, and it takes nothing from the
caller's Herdr, so it never touches the owner's home or window. The window shows on screen while it runs, up to
3440 x 1330 for `wide.png`. It stages states through `test/churn.sh` and the helper mod `test/poke`; its installed
copy of the mod shows old records after one minute, not two.

A window takes its size from `window.json` in its home at start, so another width means a restart.

## Dialogs and popovers

- New Work and an owner's action are dialogs; the project switcher, the menu and
  the command guide are popovers. Each is an overlay, so a copy of its own.
- Closing a copy drops its pending calls. So an overlay only draws and asks
  (`churn.studio.ask`), and the factory view sends and reports back
  (`churn.studio.result`). If the dialog is closed first, the view shows what
  came of the send.
- The project switcher reads `churn.studio.summary`, which lists the projects.
- For screenshots, since a shell cannot click: `churn.studio.new` (a time) opens
  New Work, and `churn.studio.show` (`{ at, what }`) opens `projects`, `menu`,
  `guide`, `action` (with `id` and `action`) or `side-menu` (with `space` or
  `machine`).

## Dropdowns and dialogs in use

- A dialog keeps its size and the place of its controls while it is open. Lines that appear later have their room
  from the start, and a dialog whose content comes later has a set height.
- A press that closes a dropdown, menu or dialog does nothing else. In the factory view a clear layer takes it
  while a dropdown is open; it does not cover the bar, the sidebar or the terminals.
- A dropdown takes Up, Down, Enter and Escape.

## Owner actions

- The project switcher and New Work are in the bar, except in the first run.
- `churn.studio.open` says whether the factory view shows what needs the owner;
  the bar sets it. `churn.studio.summary` is `{ needs, at, orders, projects }`; the bar reads Churn
  itself only when that is older than 60 s.
- `actions.js` reads again and compares before every write. A request's revision
  comes from the same `driver-floor` read as the text the owner sees.
- The roster does not give the merge policy. A mergeable order needs the owner
  only when `ownerAction.kind` is `merge`.
- Merge, Release and Hand in take a second click, in the dialog. Approve opens a
  terminal.

## Onboarding

- The page (`onboard-view.js`) has five steps; `currentStep` in `onboard.js` says which state is at which.
- Ways in: the empty state and the first run ("Onboard a repository"), "Set up the factory" in the first run's
  bar, the project switcher ("Onboard a repository…", and picking a project that is being onboarded), and "See
  the steps" above the work of such a project. A project is being onboarded while its first order
  (`adapt-the-factory`) is open or blocked, or its patch waits.
- **Only the owner approves the patch, and only in a terminal. Studio never runs `churn home approve`.** "Approve
  in a terminal" opens a terminal in the repository and shows the command; the owner types it and answers its
  question.
- Neither `AGENTS.md` nor `herdr.d.ts` says that `argv` reaches a program literally. So `onboard.js` passes no
  `argv`: the terminal opens in the repository through `folder`, and the owner runs a fixed command that names
  it as `"$PWD"`. To launch directly, first confirm the quoting in Herdr.
- `churn.studio.onboard` is `{ repo, at }`, set when an onboarding terminal opens. It is all Studio knows of the
  start, so the step says "Terminal opened", not "Started".
- The checks are what a read-only `git` says. Churn prints no result of its own checks that a mod could read, and
  knows no test command before the first order. Only the host and path of a remote are shown, never its URL.
- Approval reads the patch again first.

## Empty states and the first run

- `emptyState` in `ui.js` draws them all.
- First run: no workspace, and no registered project in `churn.studio.summary` (`firstRun` in `native.js`). With
  a registered project but no workspace, the factory still shows its work.
- `fitEmpty` (run by the bar's timer) hides `sheet` and `rail` in the first run, and shows the block
  `no-terminals` in place of `main` while there is no workspace. `churn.studio.firstrun` says that it hid them.
- Records are stale when the last read failed and the last good one is 2 minutes old (`STALE_AFTER`); before
  that, the status line says so. Churn is read on this computer only, so there is no "Connect to the machine".
- The install guide is the README's "Set up (once)" on the repository's GitHub page (`INSTALL_GUIDE`).
- `test/churn.sh` stages these states: put `missing`, `broken`, `empty`, `quiet`, `onboarding` or `patch` in
  `$CHURN_STATE_DIR/stand-in`. The last two need a Git repository at `$HOME/code/docs-site` of the Herdr process.
  A fresh `HC_SESSION` has no workspace.

## New Work and the command guide

- One New Work button, in the bar. It asks the factory view through
  `churn.studio.new`.
- The dialog locks the project it was opened for and never follows a selection.
- `churn.studio.drafts` holds one draft per repository, as plain text, saved
  500 ms after a change. A send is saved with its key before it goes out, and
  comes back as unknown after a restart.
- Field changes come from `state.on("change")`, with a timer behind it. Neither
  this nor `cx.write_to_clipboard` was checked in `gpui-kit.d.ts`, so both are
  guarded, and each command also sits in a field where it can be selected.

## Visual pass

Chosen from the screenshots of steps 2 and 5 (`.hc-reports/studio-shots/`):

- The bar shares the tab row: the separate 40 px row pushed the work down.
- The views are Terminals, Factory and Both. No view touches the sidebar, and the
  bar has no Sidebar button: the shipped one is enough.
- The bar names the machine only when the sidebar is hidden, or the machine is
  remote, loading or unavailable.
- Stations are connected dots with bare counts. `!` marks one that needs the
  owner, so it does not rest on color. One row from 560 px.
- Status and errors have a fixed line of two rows under the header, with the
  spinner. A long error may clip there; the Refresh tooltip holds it whole.
- Text is 11, 12, 13 or 15; spacing 4, 8, 12 or 16; one `button` in `native.js`.
- Escape closes the top dialog or popover. In the factory view it closes
  onboarding, then "Needs you".
- Text is also 26 for "Welcome to Churn Studio", as the mockup draws it.

Not seen running, for whoever runs the latest build:

- How `sheet-tabs` behaves beside the bar (`weight` 1, 340 to 520 px), and with
  the sidebar hidden.
- Clipped text at 300 px and at full width, also a long error in the status line.
- Whether a text field passes Escape on, and whether focus rings show.
- The station dots and lines, and `justify_start` on the list rows.

## Rules

- A mod copy starts the first time it shows and stays alive while its block is in
  the layout, hidden or not. It starts fresh after a layout switch, a reload or a
  restart, so anything worth keeping goes in a shared key.
- Shown mode comes from `layout()`, never from a stored copy.
- `factory` has no `max` and no `px`, so it fills the row when `sheet` is hidden.
  Dragging the divider saves a click that may change this: verify it.
- Keep the ids `sidebar`, `tabs`, `sheet`, `main`, `no-terminals`, `panel`, `panel-body`, `files`,
  `changes`, `sheet-left-margin` and `sheet-right-margin`: shipped mods use them.

## Ported from Herdr Power Tools

Power Tools commit `95cf11b`. Its `side-names` mod is a clone of Herdr's
`sheet-side` (0.1.19 in its `mod.json`; its notes name 0.1.21).

| Studio file | From `packages/hide-names/mods/side-names/` |
|---|---|
| `side-view.js` | `main.js` (parts, rail, foot, update dot), `sidebar.js` (folding) |
| `side-spaces.js` | `spaces.js` (machine groups, rows, drag, keeping the shown one in view) |
| `side-menus.js` | `menus.js` (space menu, its git check and keys) |
| `side-orders.js`, `side-model.js` | `agents.js` (plain agent row, marks, ages, agent order); `spaces.js` |

Studio's own: the factory order rows and the badges.

Nothing is taken from `spaces-sidebar` or `mark-agents-unread`: what the mockups
need of them is in `side-names` too.

Left out: hidden names; folders of spaces; containers, stacks, stats and task
lists; colour and letter marks; branch and ahead/behind after a name; worktrees
nested under their checkout (it needs git reads for every space and rewrites the
real space order); pins, helpers, unread marks and agent sections; reconnecting a
rebuilt machine (Settings > Machines does it); key hints in menus.

In the sidebar Tab reaches no control, as in Power Tools.

After a Herdr release, check against the shipped `sheet-side`, `spaces` and
`agents`: the `spaces()`, `agents()` and `machines()` fields; `space.move`
indexes; the `hc machine ls --json` shape and states; the `worktree` and
`machine-add` mods; the icon rail's width and `layout.resize`.

### Tab strip and pane header

Commit `95cf11b`. `tabs-names` and `pane-names` are clones of Herdr's `sheet-tabs` and `sheet-pane` (0.1.19
in their `mod.json`, 0.1.21 in their headers and notes). Ported against herdr-app 0.1.21. They are roles of
`churn-studio` (`tabs`, `pane-head`, `tab-list`), so icons, theme helpers and the licence stay in one mod.

| Studio file | From `packages/hide-names/mods/` |
|---|---|
| `tabs-view.js` | `tabs-names/main.js`, and Files and Changes from `panels.js` |
| `pane-view.js` | `pane-names/main.js` |
| `tabs-model.js` | tab label and drop gap from `tabs-names/main.js`; pane name and folder from `pane-names/main.js` |
| `shortcut.js` | `pane-names/shortcut.js`, unchanged but for `tipWithKey` |
| `icons/zoom.svg`, `icons/unzoom.svg` | `pane-names/` |

Studio's own: the looks, "Shell" for a shell, "ssh · folder" on another machine, the three split and panel
buttons (Files and Changes show beside them while the panel is open), the close button only under the pointer,
and the branch in the folder's tooltip.

Left out: hidden names; holiday pictures; the Editor, Search, Issues and Databases buttons, their key
commands and Toolbar labels; the "List all tabs" button (the overflow counts still list what is out of view);
the tab that joins the sheet and takes a program's colour; the sidebar's rail sync and the
`sheet-left-margin` block (Studio's sidebar does its own folding); the margin for macOS window buttons (the
bar is above the strip); `terminalHistory`.

After a Herdr release, check against the shipped `sheet-tabs` and `sheet-pane`: the `spaces()` tab and
`panes()` fields; `tab.move` indexes; `pane.split`, `pane.zoom` and `pane.close`; `layout.select` on
`panel-body`; the `menu` and `new-menu` mods' props; `program_background`.

## Fonts

herdr-app 0.1.21 bundles one face of Geist, Regular (400). `fonts/` holds Geist Medium, SemiBold and Bold
(OFL, see `NOTICE`), which Herdr loads with the mod. They join the family "Geist", so ask for a weight
(`font_medium`, `font_semibold`, `font_bold`) and name no family: another chosen interface font keeps its own
weights. Their legacy names ("Geist Medium", "Geist SemiBold") do not resolve. A new font file is read only
after Herdr restarts. Because the family is shared, Herdr's own text gets the weights too.

## Capability gaps

- `run()` gives no terminal address or exit code. (`herdr-app do`, a shell command,
  prints the ids it made; it is not used by the plan.)
- Scroll position is assumed not kept across a hide: verify it.
- Reconnect and login stay in the native sidebar and Settings > Machines.
- Herdr's reset for anything broken is `ctrl-alt-shift-escape`.

## Verification map

For whoever may run herdr-app. Nothing below has been run.

| Area | Check |
|---|---|
| No-Churn launch | Studio opens without Churn installed and says what to do |
| Settings and palette | Both open from Studio; layout options apply |
| Shell and splits | New shell, split, zoom and close work |
| Workspaces | Create, select, rename and close |
| Remote machines | Listed with their state; reconnect through native controls |
| Hiding and restoring panes | `sheet` and `factory` hide and return; drafts survive |
