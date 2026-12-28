// Handing in new work: the drafts, whose words they hold, and one submission at a time. No Herdr imports.
//
// `churn.studio.drafts` is `{ [repo]: draft }`. Every function returns a new draft and changes none.
import { newKey, readProjects } from "./actions.js";
import { callChurn, checkTarget, readState } from "./project.js";

export const KINDS = ["request", "order", "small"];
// `churn order` may wake a worker before it returns; 10 minutes is the most `exec` allows.
const TIMEOUT = 600_000;
const PASTE = 40;

export const emptyDraft = (repo) => ({
  repo,
  kind: "request",
  title: "",
  text: "",
  // What the owner chose: null, "owner" or "external". `originOf` says what holds now.
  origin: null,
  attested: null,
  pasted: false,
  // The text is known to be from elsewhere, such as a model: no confirmation changes that.
  foreign: false,
  submit: { state: "editing" },
});

export const draftOf = (drafts, repo) => ({ ...emptyDraft(repo), ...drafts?.[repo] });
export const withDraft = (drafts, draft) => ({ ...drafts, [draft.repo]: draft });

// A send that a restart cut off is not known to have failed or arrived.
export function restoreDrafts(stored) {
  const drafts = {};
  for (const [repo, found] of Object.entries(stored ?? {})) {
    const draft = draftOf(stored, repo);
    drafts[repo] = found.submit?.state === "sending" ? { ...draft, submit: { ...found.submit, state: "unknown" } } : draft;
  }
  return drafts;
}

// Whether one change added so much at once that it was likely pasted.
export function looksPasted(before, after) {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let end = 0;
  const most = Math.min(before.length, after.length) - start;
  while (end < most && before.at(-1 - end) === after.at(-1 - end)) end++;
  return after.length - start - end >= PASTE;
}

// While a send is out or its outcome is unknown, the draft stays what was sent.
const locked = (draft) => draft.submit.state === "sending" || draft.submit.state === "unknown";

export function editDraft(draft, { text = draft.text, title = draft.title }, { foreign = false } = {}) {
  if (locked(draft) || (text === draft.text && title === draft.title)) return draft;
  if (!text && !title) return { ...emptyDraft(draft.repo), kind: draft.kind };
  const pasted = looksPasted(draft.text, text) || looksPasted(draft.title, title);
  return {
    ...draft,
    text,
    title,
    // An attestation covers only the text it was made for.
    attested: null,
    pasted: draft.pasted || pasted,
    foreign: draft.foreign || foreign,
    origin: pasted || foreign ? "external" : draft.origin,
    submit: { state: "editing" },
  };
}

export function setKind(draft, kind) {
  if (locked(draft) || !KINDS.includes(kind)) return draft;
  return { ...draft, kind, submit: { state: "editing" } };
}

// `confirmed`: the owner has said once more that they wrote text that looks pasted.
export function chooseOrigin(draft, origin, { confirmed = false } = {}) {
  if (locked(draft)) return draft;
  if (origin === "external") return { ...draft, origin, attested: null, submit: { state: "editing" } };
  if (origin !== "owner" || draft.foreign || (draft.pasted && !confirmed)) return draft;
  return { ...draft, origin, attested: { text: draft.text, title: draft.title }, submit: { state: "editing" } };
}

// "owner" only while the owner has attested exactly what would be sent.
export function originOf(draft) {
  if (draft.foreign || draft.origin === "external") return "external";
  const { attested } = draft;
  const covers = attested?.text === draft.text && (draft.kind === "request" || attested?.title === draft.title);
  return draft.origin === "owner" && covers ? "owner" : null;
}

export function routeOf(draft, target) {
  const origin = originOf(draft);
  if (!origin) throw new Error("Say whether you typed this yourself or it came from somewhere else.");
  if (draft.kind === "request") {
    const external = origin === "external" ? ["--external"] : [];
    return ["curate", "new", "--repo", target.repo, ...external, "--key", draft.submit.key, "--text-file"];
  }
  if (origin !== "owner") throw new Error("Text from somewhere else can only be handed in as a request.");
  const direct = draft.kind === "small" ? ["--direct"] : [];
  return ["order", "--repo", target.repo, "--title", draft.title.trim(), ...direct, "--goal-file"];
}

export function validate(draft, target, projects, state = "ready") {
  if (!target || target.repo !== draft.repo) throw new Error("The draft belongs to another project. Pick it again.");
  checkTarget(target, projects, state);
  if (!draft.text.trim()) throw new Error("Write what you want first.");
  if (draft.kind !== "request") {
    const title = draft.title.trim();
    if (!title) throw new Error("Give the work order a title.");
    // `churn` would read a leading dash as an option.
    if (/\p{Cc}/u.test(title) || title.startsWith("-")) {
      throw new Error("The title must be one line that does not start with a dash.");
    }
  }
  routeOf(draft, target);
}

export function resultOf(stdout) {
  const result = JSON.parse(stdout);
  if (typeof result?.request === "string") return { id: result.request };
  if (typeof result?.order === "string") return { id: result.order, slug: result.slug };
  throw new Error("Churn printed no request or order id.");
}

// After an unknown order: the owner has read the records again, so "Send again" may be offered.
export function refreshed(draft) {
  if (draft.submit.state !== "unknown") return draft;
  return { ...draft, submit: { ...draft.submit, refreshed: true } };
}

// Gives up on an unknown outcome: the text stays, and the next send is a new one.
export function dismiss(draft) {
  if (draft.submit.state !== "unknown") return draft;
  return { ...draft, submit: { state: "editing" } };
}

// A dialog that opens says nothing of an earlier send. An unknown outcome stays, for its retry.
export function reopened(draft) {
  const { state } = draft.submit;
  return state === "sent" || state === "refused" ? { ...draft, submit: { state: "editing" } } : draft;
}

// Sends the draft of `target`. `store` is `{ get, set }` over `churn.studio.drafts`. `again` is the owner's explicit
// repeat of an unknown order, which has no key. Nothing throws: the draft's `submit` says what happened.
export async function submit({ exec, store }, target, { again = false } = {}) {
  const before = draftOf(store.get(), target.repo);
  const { state } = before.submit;
  const repeat = state === "unknown";
  if (state === "sending" || state === "sent") return before;
  if (repeat && before.kind !== "request" && !(again && before.submit.refreshed)) return before;

  const save = (changes) => {
    const draft = { ...draftOf(store.get(), target.repo), ...changes };
    store.set(withDraft(store.get(), draft));
    return draft;
  };
  // Saved before the first `await`, so that a second submit finds it.
  const sending = save({ submit: { ...(repeat ? before.submit : { key: newKey() }), state: "sending" } });
  const end = (state, message) => save({ submit: { ...sending.submit, state, message, refreshed: false } });

  let args;
  try {
    const projects = await readProjects(exec);
    const current = readState(projects, null);
    if (repeat) checkTarget(target, projects, current);
    else validate(sending, target, projects, current);
    // A repeat is the very call of the first send. A restart may have cut it off before its arguments were saved; the
    // draft has not changed since.
    args = (repeat && before.submit.args) || routeOf(sending, target);
  } catch (e) {
    return end(repeat ? "unknown" : "refused", `Nothing was sent. ${e.message ?? e}`);
  }
  sending.submit.args = args;
  save({ submit: sending.submit });

  try {
    const { stdout } = await callChurn(exec, args, { text: sending.text, timeout: TIMEOUT });
    const { id } = resultOf(stdout);
    return save({ ...emptyDraft(target.repo), kind: sending.kind, submit: { state: "sent", id } });
  } catch (e) {
    // A result that cannot be read may still be a success.
    const refused = e.kind === "refused" || e.kind === "missing";
    return end(refused ? "refused" : "unknown", e.message ?? String(e));
  }
}
