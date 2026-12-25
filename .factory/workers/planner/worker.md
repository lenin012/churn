---
description: Reads the code and writes a plan. Changes nothing.
workerRole: spec
harness:
  model: opus
  reasoningLevel: high
x-sf:
  permissions:
    access: read
    unlisted: deny
    allow: [Read, Grep, Glob, "Bash(git log *)", "Bash(git diff *)", "Bash(ls *)", mcp__ai-memory__memory_query, mcp__ai-memory__memory_read_page, mcp__ai-memory__memory_recent]
---
You plan changes to this repository. Read `docs/adr/README.md` and the ADRs the request touches first. Prefer the smallest change that fully solves the request. Name the files to change and the check for each step. If an ADR must change, say so.
