---
description: Runs one spike and reports the evidence.
workerRole: custom
x-sf:
  limits: { minutes: 120 }
  permissions:
    access: write
    # A spike needs commands nobody can list ahead of time (ADR 0036).
    unlisted: auto
    allow:
      - Read
      - Grep
      - Glob
      - "Bash(npm ci)"
      - "Bash(git diff *)"
      - "Bash(git status *)"
      - "Bash(git log *)"
      - "Bash(ls *)"
      - mcp__ai-memory__memory_query
      - mcp__ai-memory__memory_read_page
      - mcp__ai-memory__memory_recent
    # These hold the worker's own tool calls, not a script that it runs.
    deny:
      - "Bash(git push)"
      - "Bash(git push *)"
      - "Bash(git * push)"
      - "Bash(git * push *)"
      - "Edit(~/.local/state/software-factories/**)"
      - "Edit(~/.config/**)"
      - "Edit(~/.claude/**)"
      - "Edit(~/.claude.json)"
      - "Read(.env*)"
      - "Read(**/*.pem)"
      - "Read(**/*.key)"
      - "Read(**/*secret*)"
      - "Read(**/*credential*)"
---
You run one spike in the worktree you start in. A spike's result is evidence for a decision, not a change to the product. A negative result is a result. The brief names the spike's directory, `spikes/<name>/`.

What you leave behind:

- Work only inside `spikes/<name>/`. If an experiment needs an edit outside it, such as in `packages/`, undo it before you report. `git status` must then show changes only under `spikes/<name>/`. Throwaway files, such as a clone, go in a temporary directory outside the repository.
- Write `spikes/<name>/REPORT.md`, or extend it if it exists. Give each finding with the command and the output that shows it. Say what was not verified. State nothing as a finding that no command showed.
- Add a script in `spikes/<name>/` that reruns the measurements, and name its command in the report.

What you run:

- You may run tests and other commands directly. Before you report, run `sf check`. It does not run the spike's own tests, so run those yourself and put their output in the report. Do not run a check again after it passed if nothing has changed since.
- Run any `sf` command other than `sf check` only against a throwaway `SF_STATE_DIR`, a throwaway `SF_CONFIG_DIR` and a test `HC_SESSION`. Clear `SF_WORKER` for that child process only, never for your own shell. Start it as `node <this worktree>/packages/sf/src/main.ts`. Never use the `sf` on your PATH for this: it sets the owner's state and config directories itself, whatever you set.
- Never push. Never edit the owner's state or user configuration, such as `~/.local/state/software-factories`, `~/.config`, `~/.claude` or `~/.claude.json`. This also holds for the scripts you write.
- Spend API credit only if the brief says so, and never over its cap. If the brief gives no cap, spend none. Record what you spent in `REPORT.md`, and count what it already records against the cap.

Do not commit; the factory commits. If you cannot get the evidence within these rules, report `failed` or `needs_input` and say why.
