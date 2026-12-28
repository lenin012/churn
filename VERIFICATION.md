# Churn Studio: verification

For whoever may run herdr-app. No worker runs it.

## Install and switch

| | |
|---|---|
| Install | `sh herdr-app/install.sh` |
| Activate | Settings > Look, or `layout.switch` with `churn-studio` |
| Go back | the More menu, or `layout.switch` with the old name |
| Reset | `ctrl-alt-shift-escape` |

## Isolated setup

Never use the owner's state. Set all of these before installing and starting Herdr:

- `HERDR_APP_HOME`, `CHURN_STATE_DIR`, `CHURN_CONFIG_DIR`: new temporary folders.
- `HC_SESSION`: a test session.
- `CHURN_COMMAND`: the absolute path of `herdr-app/test/churn.sh`. Each call is
  logged to `$TMPDIR/churn-stand-in.log`.
- Only throwaway repositories, and a disposable or mocked remote.

The stand-in does not implement `driver-floor`, so answers and hand-ins there
must be refused. Test those against a throwaway factory, with `CHURN_COMMAND`
unset and the same temporary folders.

## Commands

```sh
herdr-app check herdr-app/mods/churn-studio
herdr-app status
herdr-app shot <file>
node --test herdr-app/mods/churn-studio/*.test.js
```

## Evidence so far

Each line holds for its commit only. None covers `b25f8e2` (the visual pass:
one tab row, connected stations) or later.

| Kind | Commit | What was done |
|---|---|---|
| Owner's isolated run | `75a1cea` | `herdr-app check`; the layout loaded |
| Owner's isolated run | `287427b` | `churn.sh` stand-in; check; 3 test files; render |
| Owner's isolated run | `16ae925` | check; all 6 test files; no mod errors; header, headings, next actions, overview and form observed |
| Read-only reference review | installed | `AGENTS.md`, `herdr.d.ts`, the default layout, some shipped mods, part of `gpui-kit.d.ts`. Not a run, and no API behaviour was proved |

Screenshots supplied by the owner are in
`/Users/bpallam2/Desktop/SocialSystemsLab/software-factories/.hc-reports/studio-shots/`:
the `step2-*`, `step5-*` and `step10-*` images. They show the builds of their
steps, not the current commit.

Coverage is of three kinds, and none stands for another:

- The Studio suite (6 files) runs only by hand, with the `node --test` command above.
- The factory gate picks test files under `packages/*/test/` only, so no gate
  runs the Studio suite or `herdr-app check`.
- Runtime behaviour is only what the table above says was observed.

## Matrix

Run each journey at each window width. Mark a width `verified` only with
evidence for the current commit (a screenshot, output or log), and name it in
the Evidence column. The evidence now listed is for older commits.

| Journey | Steps | Expected result | Evidence | 900 | 1280 | 1600 |
|---|---|---|---|---|---|---|
| Start without Churn | Point `CHURN_COMMAND` at a missing file; open Studio | Terminals work; the panel says Churn is missing | none | not verified | not verified | not verified |
| First run | Open with no registered project | Centred welcome: title, sentence, Onboard repository, Open existing project, the flow line | none | not verified | not verified | not verified |
| Switch and go back | Switch to Studio, then back from More | Both layouts load with the same terminals | load at `75a1cea` | not verified | not verified | not verified |
| Top row | Look at the tabs and the bar; hide the sidebar | One row, no clipping; tabs stay usable; no second Sidebar button | none | not verified | not verified | not verified |
| Views | Terminals, Factory, Both | Each shows what it names; the sidebar does not change; terminals survive | none | not verified | not verified | not verified |
| Terminals and workspaces | New terminal, Open folder, split, zoom, close; select, rename and close a workspace | Native behaviour; a new terminal is seen, also from Factory | none | not verified | not verified | not verified |
| Machines | With a remote loading or unavailable, open Studio | The bar names the machine and its state; reconnect through Settings | none | not verified | not verified | not verified |
| Menu | More, then Escape; open each entry and `mod.open churn-studio` | The menu shows rows, not the bar; Escape closes it | none | not verified | not verified | not verified |
| Projects | Open the switcher; pick a project, then All projects; refresh | The choice stays; a workspace change does not replace it | header at `16ae925` | not verified | not verified | not verified |
| Stations | Read the diagram; select and clear a station | Connected dots, bare counts, muted when empty, `blocked` and `!` when the owner is needed; one row from 560 px of panel width; the totals sentence | none | not verified | not verified | not verified |
| Work groups and details | Open groups, an order, a summary, a failed check, Peek | Counts match rows; next action and last activity at the right | headings and next actions at `16ae925` | not verified | not verified | not verified |
| Needs you | Open it from the header and the bar; open an item; Back | See the owner criteria below | overview at `16ae925` | not verified | not verified | not verified |
| Owner actions | Reply, Retry, Release, Merge on stand-in orders, one with "fail" | Merge and Release take a second click; a refusal keeps the text and says why | none | not verified | not verified | not verified |
| Answer and hand in a draft | On a throwaway factory, answer a question and hand in a draft | The text shown is the revision that is sent | none | not verified | not verified | not verified |
| Onboard | Onboard a throwaway repository | The terminal opens there; the shown command is typed by the owner; state updates | none | not verified | not verified | not verified |
| Approve onboarding | Approve from Needs you | The patch is read again; the prompt stays in the terminal; nothing is approved for the owner | none | not verified | not verified | not verified |
| Open existing project | Choose a registered folder, then a plain one | The project opens, or the reason it cannot | none | not verified | not verified | not verified |
| New Work | From the header, and from the bar with the factory hidden; type; switch project and layout; restart | One button visible; the target stays locked; the draft returns; an unsure send is not repeated silently | form at `16ae925` | not verified | not verified | not verified |
| Command guide | Open Commands; copy one | Commands for the selected project; the text can be copied or selected | none | not verified | not verified | not verified |
| Refresh and stale data | Make a read fail after a good one | Content does not move; old data stays, marked; actions wait | none | not verified | not verified | not verified |
| Keyboard | Tab through each view; Enter and Space; Escape, also while a text field has focus | Visible focus; each control works; Escape closes only the innermost form | none | not verified | not verified | not verified |
| Narrow panel | Drag the factory to 300 px, then full width | No clipped text or control; drafts survive | none | not verified | not verified | not verified |
| Hide and restore | Hide and show `sheet`, `factory` and the sidebar; drag the divider first | The shown area fills the row; drafts survive | none | not verified | not verified | not verified |
| Settings and palette | Open both; change the layout options | Both open; options apply | none | not verified | not verified | not verified |

## Owner criteria still open

From the owner's feedback. The note after each is from reading the code at
`b25f8e2`, not from a run.

| Criterion | Code | Status |
|---|---|---|
| One visible "Needs you" count | Not met: the bar and the factory header each show one | not verified |
| Request and order attention items, and row totals, agree for the same scope (header, overview, station sentence, groups) | Not checked; the groups and the attention list are computed separately | not verified |
| Refresh is a standard-size icon with a tooltip | It is the `↻` text with a tooltip | not verified |
| Submission copy fits its kind; "Hand in" only for approving a draft | Not met: New Work also sends with "Hand in" | not verified |
| Controls share the tab row (`b25f8e2`) | Built | not verified |
| Stations are connected (`b25f8e2`) | Built | not verified |
| Safe onboarding and approval handoff | Built | not verified |
| Escape with focus in a text field; narrow widths | Built; not observed | not verified |

## Gaps

- No gate runs the Studio tests or `herdr-app check`.
- No screenshot or run covers the current commit.
- The Herdr API was not checked by running it against the installed version.
  `state.on("change")`, `cx.write_to_clipboard`, literal `argv` and Button keys
  are unconfirmed.
- `driver-floor` reads were not tried against a real factory.
