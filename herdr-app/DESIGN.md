# Churn Studio: layout guide

What a screen of Studio looks like. Why it is built as it is, and what it is built on, is in the
[design record](mods/churn-studio/DESIGN.md).

Sources: [`tokens.json`](../churn-studio-brand/tokens.json), the mockups in `churn-studio-brand/`,
`mods/churn-studio/controls.js` and `ui.js`, and `test/studio-ui.test.js`. Where the tokens and the code differ, this
guide states both, and **the code wins**: match the screen that exists.

## Text

| Size | Role |
|---|---|
| 44 | the headline figure of the Costs page, only |
| 26 | "Welcome to Churn Studio" on the first run; "No landed order" on the Costs page |
| 20, 22 | a count on a station or summary card |
| 18 | the title of a page or a dialog |
| 16 | the title of the command guide |
| 15 | the title of an empty state |
| 13.5 | the heading of a group of orders |
| 13 | body: rows, fields, dialog buttons. The default of `text()` |
| 12.5 | buttons in a dialog or a window, panel fields, small prose |
| 12 | labels, pills, chips, toolbar buttons, notes |
| 11, 11.5 | section headings, counts, dropdown buttons |
| 10, 10.5 | the smallest badges |

| Role | `tokens.json` | Code |
|---|---|---|
| title | 18 | 18 |
| section | 14 | 15 for an empty state, 13.5 for a group, 11 for a section of a side panel |
| body | 13 | 13 |
| label | 12 | 12 |
| terminal | 12.5 | the terminal's own; Studio draws no terminal text |

A `.text_size()` must be one of 10, 10.5, 11, 11.5, 12, 12.5, 12.8, 13, 13.5, 14, 15, 18, 26 or 44. `studio-ui.test.js`
fails on any other. It does not read the size that `text()` is given.

The interface font is Geist: ask for a weight (`font_medium`, `font_semibold`, `font_bold`) and name no family.
Monospace is `MONO` from `ui.js` (JetBrains Mono).

## Colors

View code takes every color from `theme()`, never as hex. The one literal allowed is `#00000000`, for none.
`test/check-layout.mjs` fails on a new one. A see-through version of a theme color is `tint(color, alpha)`.

| Token | Theme role | Use |
|---|---|---|
| `window` | `canvas` | behind the pages |
| `bars` | `chrome` | the bar, the sidebar |
| `card` | `surface`, `popover` | cards; dialogs and popovers |
| `raised` | `raised` | secondary buttons, chips |
| `hover` | `hover` | under the pointer |
| `selected` | `selected` | what is chosen or switched on |
| `border` | `border` | lines and card edges |
| `border_strong` | `input` | edges of fields, buttons and dialogs |
| `text` | `foreground` | text |
| `text_muted` | `muted`, `dim` | secondary text |
| `accent` | `accent`, `solid` | the primary action, focus, links |
| `on_accent` | `accent_foreground`, `solid_foreground` | on the accent |
| `terminal` | `background` | terminals, fields |
| `needs_you` | `blocked` | what waits for the owner |
| `working` | `working` | what runs |
| `done` | `done` | what passed |
| `waiting` | `idle`, `unknown` | what waits |
| `failed` | `ansi1` | what failed |

The values of the dark tokens are those of `themes/churn-studio.json`. `tokens.json` also has a light set; no Studio
theme carries it, so light colors are those of the theme that the owner chose.

A state never rests on color alone: it has a mark or a word too.

## Spacing, radii and rows

| | `tokens.json` | Code (wins) |
|---|---|---|
| Spacing | 4, 8, 12, 16, 24, 32 | 4, 8, 12 and 16 for most; 24 for the sides of a dialog or empty state; small controls also use 2, 5, 6, 7, 9 and 10 |
| Control radius | 6 | 6 to 8 by size (below); 9 for a large field |
| Card radius | 10 | 10 |
| Popover radius | 12 | 12; 8 for a dropdown's list |
| Dialog radius | 13 | 12 (`sheet()`) |
| List row | 40 | 36 in the switcher and New Work |
| Table row | 38 | 37, plus its line |
| Sidebar row | 30 | 30 |

## Controls

Build every control with `controls.js` (`C`) or the helpers of `ui.js`. Do not draw your own. `controls.js` is a copy
of another project's file and stays identical to it: add to the element that it returns.

| Control | Height, radius, text |
|---|---|
| `C.button` in a dialog | 32, 8, 12.5 |
| `C.button` in a window | 28, 7, 12.5 |
| `C.button` in a panel | 24, 6, 12 |
| `raisedButton` | 28, 7, 12 |
| `accentButton` | 26, 7, 12 |
| `dialogButton` | that of `C.button`, with text 13 |
| `C.tool` | 24, 6, 12 |
| `C.icon` (box, icon) | panel 24/14, row 20/12, sidebar 26/15, status 22/14, close 26/14 |
| `C.field` | dialog 36, form 30, panel 26 |
| `C.filter`, `C.picker` | 28, 36 |
| `C.dropdown` | 24, 6, 11.5; `dropdown` of `ui.js` draws it at 31, 8, 13 |
| `C.segmented` | 20 high inside in a panel |
| `C.toggle`, `C.checkbox` | 36 by 20; a 16 square in a row of 24 |
| `pill`, `badge`, `chip` | 22, 20, 22 |

States:

- **Primary** is the one main action of a place. **Red** is only for what cannot be undone.
- **On** has the `selected` background.
- **Disabled** (`off`) is at 40 % opacity, has no hover and no click, and Tab does not stop there. A disabled primary
  button has the colors of a secondary one.
- **Running** (`spin`) shows a spinner where the icon was; `still` does nothing and does not look disabled.
- **Focus** shows as an accent border. A control is a tab stop only in a dialog or a popup; in a panel Tab goes
  through `tabbed()`.
- A button that is only an icon has a tooltip that says what it does.

## Wording and icons

- Write as the mockups do: short, plain sentences, in sentence case ("Needs you", "Onboard a repository"). "New Work"
  is the name of a thing. No words in all capitals in a label; `C.heading` sets its own.
- Every failure says what to do next.
- Ages read "Just now", "4 min ago", "3 h ago", "2 d ago" (`ago()`).
- Icons are Lucide, drawn at 1.75 stroke with round caps, from `mods/churn-studio/icons/`, through `icon()` or
  `path()`. `loader` is Herdr's spinner. An icon that no view names, or a name with no file, fails the test.
- No character stands in for an icon (`× ✕ ▸ ▾ ✓ □ ● ↗ ⚠` and the like). The kept exceptions are listed in the test.

## Widths

The factory panel picks its form from its own width. The thresholds and what changes at each are in the design
record, under "Widths". Check a change to the panel at 440, 500, 860 and 1500, and in a window 900 and 3440 wide.
Cut text with `truncate` and let prose wrap.

## Screens and mockups

The names are those of the files of `sh herdr-app/test/shots.sh`.

| Screen | Mockup in `churn-studio-brand/` |
|---|---|
| `both` | `01 Window shell both.png` |
| `tabs-terminals-only` | `01 Window shell terminals only.png` |
| `factory-overview` | `02 Factory overview.png` |
| `pipeline-test-selected` | `03 Pipeline Test selected.png` |
| `work-list`, `work-list-both` | `04 Work list.png` |
| `order-expanded` | `05 Order, expanded.png` |
| `needs-you` | `06 Needs you.png` |
| `new-work` | `07 New Work.png` |
| `project-switcher` | `08 Project switcher.png` |
| `onboarding` | `09 Onboarding.png` |
| `empty-not-installed`, `empty-no-projects`, `empty-nothing-needs-you`, `empty-unreadable`, `empty-stale`, `empty-no-terminals` | `10 Empty states.png` |
| `first-run`, `first-run-no-churn` | `10 First run.png` |
| `menu-and-commands` | `11 Menu and command guide.png` |
| `narrow-900` | `12 Narrow window, 900 px.png` |
| `wide` | `Wide frame, 3440 x 1330.png` |

No mockup: `action-form`, `action-merge`, `sidebar-menu`, `tabs-menu`, `not-onboarded` and the `costs` screens. Build
those from the rules above.

A mockup is a picture of the intent, not of the data. Where it draws what Churn cannot know, such as records on
another machine, the screen says what is true.

## The check

A plan that changes screens names each one with its mockup, in one block:

````
```screens
factory-overview = churn-studio-brand/02 Factory overview.png
```
````

`node herdr-app/test/check-layout.mjs screens <plan>` prints it. After the screenshots are in an evidence folder as
`<screen>.png`, `record <plan> <folder>` writes the folder's `manifest.json`. With no argument the script checks the
color rule and, when `CHURN_EVIDENCE` names the folder and `CHURN_PLAN` the plan, that the evidence is complete and
still matches the committed `herdr-app` and the mockups.

## Capture evidence

`sh herdr-app/test/shots.sh --plan <plan> <evidence dir>` takes the plan's screens and records them. It runs a Herdr
of its own, as `shots.sh` does for all screens. It refuses a screen that it cannot take, and uncommitted changes under
`herdr-app`. A run that fails leaves no `manifest.json`, so run it again.

The automated test (`packages/cli/test/integration/studio-layout-evidence.test.ts`) uses a stand-in for the app. Its PNGs prove the
path from plan to manifest, not the look.

### Native smoke procedure

Run it at the landing of a change to the capture, and record its output apart from the test results, labelled
**native**.

Needed: macOS with a desktop session, and `herdr-app`, `hc`, `node`, `git` and `rsync` on `PATH`. No Herdr version is
pinned; record the output of `herdr-app --version`. Quit your own Herdr first, so that nothing else writes its home.
From the repository root, with `herdr-app` committed:

````sh
mkdir -p /tmp/studio-smoke
cat >/tmp/studio-smoke/plan.md <<'EOF'
```screens
factory-overview = churn-studio-brand/02 Factory overview.png
```
EOF
touch /tmp/studio-smoke/before
sh herdr-app/test/shots.sh --plan /tmp/studio-smoke/plan.md /tmp/studio-smoke/evidence
find "${HERDR_APP_HOME:-$HOME/.config/herdr-app}" -newer /tmp/studio-smoke/before
````

Look for:

- The run prints `ok      factory-overview.png` and `recorded 1 screens`.
- `evidence/factory-overview.png` shows the factory panel of Studio with the made-up orders, with no terminals, error
  or Herdr welcome over it.
- `evidence/manifest.json` has one item, `factory-overview`, with its mockup, and `source` is the output of
  `git rev-parse HEAD:herdr-app`.
- `find` prints nothing: your own Herdr home did not change.
