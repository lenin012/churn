Assess the area or the question that the request names. Read its code, the ADRs that govern it and `docs/ontology.md`.

Use the timings that the request or the repository holds, such as `docs/cli-test-gate-performance.md`. You cannot run `churn timing`: where a measurement is missing, say so, and never invent one. Do not run the test suite.

Report the findings in order of rank. Give each one its file and line, the expected gain, the cost, and one verdict: `fix now`, `follow-up` or `needs an ADR`.
