// The allowance readings that Codex session files record (ADR 0121), with a fake `codex` for a model.
import { CHURN_STATE_DIR, churn, HOME, makeRepo, PROJECT_STATE_DIR, root, TEST_LIMIT_MS, until, worker } from "../env.ts";
import { codexLaunch, codexWrapper, fake, installFakeCodex } from "../fake-codex.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { statePaths } from "@churn/journal";
import { codexMeter, keepCodexMeter } from "../../src/codex-meter.ts";
import type { AttemptRecord } from "../../src/start.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";

const files = foremanFactory();
files[".factory/workers/sol/worker.md"] = worker("spec", "harness:\n  type: codex\n  model: gpt-6.2-sol\n");
makeRepo(files);
await fakeModel(CHURN_STATE_DIR!, HOME!);
installFakeCodex();
const options = { timeout: TEST_LIMIT_MS };
const top = statePaths(process.env).top;
const meter = join(top, "codex-meter.json");

const resets = Math.floor(Date.now() / 1000) + 3600;
const window = (used_percent: number, window_minutes: number) => ({ used_percent, window_minutes, resets_at: resets });
const recorded = [
  { window: "primary", usedPercent: 23, windowMinutes: 300, resetsAt: new Date(resets * 1000).toISOString() },
  { window: "secondary", usedPercent: 40, windowMinutes: 10080, resetsAt: new Date(resets * 1000).toISOString() },
];
const stored = () => codexMeter(top, "personal")?.map(({ observedAt: _, ...rest }) => rest);
const records = () => writeFileSync(fake("rate_limits"), JSON.stringify({ primary: window(23, 300), secondary: window(40, 10080) }));

function rowOf(slug: string): any {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  try {
    return { ...db.prepare("SELECT * FROM attempts WHERE order_id = ?").get(`t/${slug}`) };
  } finally {
    db.close();
  }
}
const tokensOf = (row: any) => [row.input_tokens, row.cache_read_tokens, row.cache_creation_tokens, row.output_tokens];

async function started(t: TestContext, slug: string) {
  const { runDir } = await codexLaunch("sol", slug);
  const wrapper = codexWrapper(t, runDir);
  await until(() => wrapper.stdout().includes("thread.started"), "the announcement");
  writeFileSync(fake("go"), "");
  return wrapper;
}

test("a session with no reading leaves no file", options, async (t) => {
  const wrapper = await started(t, "unread");
  await wrapper.closed;
  assert.equal(rowOf("unread").result, "reported", wrapper.stderr());
  assert.equal(existsSync(meter), false);
});

test("a settlement keeps the windows of the bound session, and of no other", options, async (t) => {
  records();
  const wrapper = await started(t, "settled");
  await wrapper.closed;
  assert.equal(rowOf("settled").result, "reported", wrapper.stderr());
  // The decoys in the same Codex home hold a full window.
  assert.deepEqual(stored(), recorded);
  assert.equal(statSync(meter).mode & 0o777, 0o600);
  assert.deepEqual(tokensOf(rowOf("settled")), [60, 40, 0, 7]);
});

test("reconcile keeps the same windows of a killed wrapper", options, async (t) => {
  rmSync(meter, { force: true });
  records();
  writeFileSync(fake("hold"), "");
  t.after(() => rmSync(fake("hold"), { force: true }));
  const wrapper = await started(t, "killed");
  // Echoed only once the session is bound.
  await until(() => wrapper.stdout().includes("turn.started"), "the session to be written");
  wrapper.child.kill("SIGKILL");
  await once(wrapper.child, "exit").catch(() => {});
  rmSync(fake("hold"));
  assert.equal(existsSync(meter), false);

  const reconciled = churn(["reconcile"]);
  assert.equal(reconciled.status, 0, reconciled.stderr);
  assert.equal(rowOf("killed").result, "lost");
  assert.deepEqual(stored(), recorded);
  assert.deepEqual(tokensOf(rowOf("killed")), [60, 40, 0, 7]);
});

/** A session file whose one reading has this share of its window used, this many seconds ago. */
function session(name: string, usedPercent: number, age: number) {
  const path = join(root, `${name}.jsonl`);
  const entry = {
    timestamp: new Date(Date.now() - age * 1000).toISOString(),
    type: "event_msg",
    payload: { type: "token_count", rate_limits: { primary: window(usedPercent, 300) } },
  };
  writeFileSync(path, `${JSON.stringify(entry)}\n`);
  return path;
}
const recordOf = (transcriptPath: string, account = "personal", harness = "codex") =>
  ({ harness, account, transcriptPath }) as AttemptRecord;
const usedOf = (account = "personal") => codexMeter(top, account)?.map((row) => row.usedPercent);

test("an older or future reading does not replace a newer one, and only Codex records any", async () => {
  rmSync(meter, { force: true });
  await keepCodexMeter(top, recordOf(session("newer", 50, 10)));
  await keepCodexMeter(top, recordOf(session("older", 90, 100)));
  await keepCodexMeter(top, recordOf(session("future", 99, -600)));
  await keepCodexMeter(top, recordOf(session("claude", 99, 0), "personal", "claude-code"));
  assert.deepEqual(usedOf(), [50]);
});

test("only known fields of valid values are read, and a file that cannot be read fails no caller", async (t) => {
  const row = {
    window: "primary", usedPercent: 10, windowMinutes: 300, resetsAt: new Date().toISOString(),
    observedAt: new Date().toISOString(),
  };
  const rows = [{ ...row, limitId: "x" }, { ...row, usedPercent: -1 }, { ...row, window: "tertiary" }];
  writeFileSync(meter, JSON.stringify({ version: 1, codex: { personal: rows } }));
  assert.deepEqual(codexMeter(top, "personal"), [row]);
  assert.equal(codexMeter(top, "toString"), undefined);
  writeFileSync(meter, "not JSON");
  assert.equal(codexMeter(top, "personal"), undefined);

  rmSync(meter);
  mkdirSync(meter);
  t.after(() => rmSync(meter, { recursive: true }));
  const error = t.mock.method(console, "error", () => {});
  await keepCodexMeter(top, recordOf(session("unkept", 10, 0)));
  assert.equal(error.mock.callCount(), 1);
  assert.equal(codexMeter(top, "personal"), undefined);
});

test("processes that write at once leave one valid file with every newest reading", options, async () => {
  rmSync(meter, { force: true, recursive: true });
  const script = join(root, "keep.mjs");
  writeFileSync(
    script,
    `import { keepCodexMeter } from ${JSON.stringify(new URL("../../src/codex-meter.ts", import.meta.url).href)};
const [top, account, transcriptPath] = process.argv.slice(2);
await keepCodexMeter(top, { harness: "codex", account, transcriptPath });
`,
  );
  const writes = [1, 2, 3, 4, 5, 6].flatMap((n) => [
    ["shared", session(`shared-${n}`, n * 10, 100 - n)],
    [`own-${n}`, session(`own-${n}`, n, 0)],
  ]);
  const ended = writes.map(async ([account, path]) => {
    const child = spawn(process.execPath, [script, top, account!, path!], { stdio: "inherit" });
    const [code] = await once(child, "close");
    assert.equal(code, 0);
  });
  await Promise.all(ended);

  assert.equal(JSON.parse(readFileSync(meter, "utf8")).version, 1);
  assert.deepEqual(usedOf("shared"), [60]);
  for (let n = 1; n <= 6; n++) assert.deepEqual(usedOf(`own-${n}`), [n]);
});
