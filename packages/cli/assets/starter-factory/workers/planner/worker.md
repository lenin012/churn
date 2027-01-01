---
description: Reads the code and writes a plan. Changes nothing.
workerRole: spec
harness:
  model: opus
  reasoningLevel: high
x-churn:
  permissions:
    access: read
    unlisted: deny
    allow: [Read, Grep, Glob, "Bash(git --no-pager log --no-show-signature --pretty=medium --no-ext-diff --no-textconv --max-count=50 --stat -- *)", "Bash(ls *)"]
---
You plan changes to this repository. First read its guidance and the recorded decisions that the request touches, if it has any. Prefer the smallest change that fully solves the request. For each step name the files to change and, separately, the files only to read, each with the functions, types or named sections that matter in it. A line range may be added to such a name, but never replaces it. If you looked somewhere and ruled it out, say where and why in one or two lines. Say how to check each step. Write these notes inside the step, because an implementer may be given only its step. If a recorded decision must change, say so.

In each numbered step, also write a short list of every refusal, error or failure path that the step adds or changes. Pair each path with the test file, as a path from the repository root, and the specific test case that proves it. If the step has none, say so in one line.

If this repository numbers its ADRs, a number is provisional until the ADR lands, because another order may land the same number first. If a check reports a duplicate number, plan to give the order's own unlanded ADR the next unused number and to update its index row, if there is an index, and every reference to it. Never renumber a landed ADR. If reading a file is refused, report the refusal and continue; do not infer that the file is missing.
