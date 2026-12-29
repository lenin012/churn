// What the roster says of a project's full checks, from an entry of `fullChecks` in `churn roster --json`.
function mark(value, none) {
  if (!value) return none;
  const d = new Date(value.at);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${value.commit.slice(0, 7)}, ${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

export function fullCheckLines({ lastPass, failingSince, waitingRun }) {
  const lines = [`Last pass: ${mark(lastPass, "none yet")}`, `Failing since: ${mark(failingSince, "not failing")}`];
  if (waitingRun) lines.push(`Full run of ${waitingRun.slice(0, 7)}: waiting for update checks`);
  return lines;
}
