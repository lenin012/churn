// The owner's writes: read again, compare with what was shown, then send. No Herdr imports: `exec` is passed in.
import { attentionOf, sameRecord } from "./attention.js";
import { callChurn, checkOrder, checkTarget, joinProjects, readState } from "./project.js";

// A merge by hand waits its turn and runs its checks; 10 minutes is the most `exec` allows.
const TIMEOUTS = { merge: 600_000 };
// The calls that take `--key`, so that the same call can safely be sent twice.
const KEYED = new Set(["Reply", "Answer", "Retry", "Hand in"]);

export const isKeyed = (action) => KEYED.has(action);
export const newKey = () => `studio-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export async function readProjects(exec) {
  const read = async (args, list) => JSON.parse((await callChurn(exec, args, { timeout: 9000 })).stdout)[list] ?? [];
  const [factories, roster, requests] = await Promise.all([
    read(["factories", "--json"], "factories"),
    read(["roster", "--json"], "repos"),
    read(["curate", "list", "--json"], "requests"),
  ]);
  return joinProjects(factories, roster, requests);
}

// `curate list` has no revision, so what the owner reads and the revision come from this one read.
export async function readRequest(exec, repo, id) {
  const { stdout } = await callChurn(exec, ["driver-floor", "--repo", repo, "--json", "--details"], { timeout: 30_000 });
  const found = JSON.parse(stdout).requests?.find((request) => request.request === id);
  if (!found) throw new Error("The request is no longer open.");
  if (!found.revision) throw new Error("Churn gives no revision for this request, so it cannot be changed safely.");
  return found;
}

// What may be sent: only what the owner picked or typed, never the suggested option. Null: something is missing.
export function answerText(questions, answers) {
  const lines = questions.map((question, i) => {
    const words = [answers[i]?.picked, answers[i]?.words?.trim()].filter(Boolean).join(" ");
    return words && `${i + 1}. ${question.field}: ${words}`;
  });
  return lines.every(Boolean) && lines.length ? lines.join("\n") : null;
}

function callOf({ action, id, target, shown, key }) {
  const guard = () => [id, "--repo", target.repo, "--if-current", shown.revision, "--key", key];
  switch (action) {
    case "Merge":
      return ["merge", id];
    case "Release":
      return ["release", id];
    // `--text-file` is last: `callChurn` puts the file after it.
    case "Reply":
      return ["say", id, "--key", key, "--text-file"];
    case "Answer":
    case "Retry":
      return ["curate", "answer", ...guard(), "--text-file"];
    case "Hand in":
      return ["curate", "hand-in", ...guard()];
    default:
      throw new Error(`Studio cannot send ${action}.`);
  }
}

// An order is as it was shown if it still asks for the same thing.
async function changedRecord(exec, open, projects, now) {
  const { kind, id, action, target, shown } = open;
  if (kind === "request") {
    const current = await readRequest(exec, target.repo, id);
    return current.revision === shown.revision && sameRecord(shown, current) ? null : current;
  }
  const current = checkOrder(target, id, projects, "ready");
  const listed = attentionOf(projects, now).some((item) => item.repo === target.repo && item.id === id &&
    // A Fix item sends a Reply.
    (item.action === action || (action === "Reply" && item.action === "Fix")));
  const same = sameRecord(shown, current) && JSON.stringify(shown.ownerAction) === JSON.stringify(current.ownerAction);
  return listed && same ? null : current;
}

// `open`: { kind, id, action, target, shown, key, attempted }. Never throws: the status says what happened.
export async function sendAction(exec, open, text, now = Date.now()) {
  let args;
  try {
    const projects = await readProjects(exec);
    checkTarget(open.target, projects, readState(projects, null));
    if (open.kind === "order") checkOrder(open.target, open.id, projects, "ready");
    // A repeat with the same key: the first call may have changed the record itself.
    if (!open.attempted) {
      const changed = await changedRecord(exec, open, projects, now);
      if (changed) return { status: "changed", record: changed, projects };
    }
    args = callOf(open);
  } catch (e) {
    return { status: "refused", message: `Nothing was sent. ${e.message ?? e}` };
  }
  try {
    const keyedText = args.at(-1) === "--text-file" ? text : undefined;
    await callChurn(exec, args, { text: keyedText, timeout: TIMEOUTS[args[0]] ?? 60_000 });
    return { status: "sent" };
  } catch (e) {
    return { status: e.kind === "unknown" ? "unknown" : "refused", message: e.message ?? String(e) };
  }
}
