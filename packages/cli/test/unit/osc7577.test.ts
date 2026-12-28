import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { clear, report, withoutToken } from "../../src/osc7577.ts";

const TOKEN = "dummy-token-replace-me";
const TIME = 1795543200;
const PID = 74877;

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: TIME * 1000 });
});

const framed = (body: string, mac: string) => `\x1b]7577;${body}:mac=${mac}\x1b\\`;
const run = (argv: string[], cwd?: string) => report(TOKEN, { pid: PID, argv, cwd });
const fields = (sequence: string | undefined) => {
  assert.ok(sequence);
  return Object.fromEntries(sequence.slice("\x1b]7577;".length, -"\x1b\\".length).split(":").map((field) => {
    const at = field.indexOf("=");
    return [field.slice(0, at), field.slice(at + 1)];
  }));
};
const decode = (value: string) => Buffer.from(value, "base64").toString("utf8");
const assertReported = (argv: string[], cwd?: string) => assert.ok(fields(run(argv, cwd)).argv);
const assertCleared = (argv: string[], cwd?: string) => assert.equal(run(argv, cwd), clear(TOKEN, PID));

test("builds the clear sequence", () => {
  assert.equal(clear(TOKEN, PID), framed(
    "pid=74877:time=1795543200:clear=1",
    "c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93",
  ));
});

test("builds report sequences", () => {
  assert.equal(run(["nvim", "-S", "/home/user/.local/state/nvim/sessions/8f2c1d.vim"]), framed(
    "pid=74877:time=1795543200:argv=bnZpbQ==,LVM=,L2hvbWUvdXNlci8ubG9jYWwvc3RhdGUvbnZpbS9zZXNzaW9ucy84ZjJjMWQudmlt",
    "9dbb99bfb856749a87563839d7ce9062818d78cf25909db93f309e0cd3b1909b",
  ));
  assert.equal(run(["lazygit"], "/home/user/src/project"), framed(
    "pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==",
    "35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1",
  ));
  assert.equal(report(TOKEN, { pid: 90412, argv: ["resume-wrap", "ssh", "devbox"] }), framed(
    "pid=90412:time=1795543200:argv=cmVzdW1lLXdyYXA=,c3No,ZGV2Ym94",
    "e76149d0ba54a83570ffab0583867dacdfa23928ba9d18604f0badea88b62b65",
  ));
});

test("encodes arguments and cwd as UTF-8", () => {
  const { argv, cwd } = fields(run(["nvim", "héllo 世界 🎉"], "/tmp/ünï 🎉"));
  assert.deepEqual(argv!.split(",").map(decode), ["nvim", "héllo 世界 🎉"]);
  assert.equal(decode(cwd!), "/tmp/ünï 🎉");
});

test("samples the time in whole seconds at each build", () => {
  mock.timers.setTime(1795543200999);
  assert.equal(fields(run(["nvim"])).time, "1795543200");
  assert.equal(fields(clear(TOKEN, PID)).time, "1795543200");
  mock.timers.setTime(1795543201000);
  assert.equal(fields(run(["nvim"])).time, "1795543201");
  assert.equal(fields(clear(TOKEN, PID)).time, "1795543201");
});

test("clears for an argv that cannot be reported", () => {
  for (const argv of [[], [""], ["-x"], ["./x"], ["a/b"], ["\ud800"], ["nvim", "\udc00"]]) assertCleared(argv);
  assertReported(["/usr/bin/nvim"]);
  assertReported(["nvim", "", "-S", "a/b"]);
});

test("clears for a cwd that cannot be reported", () => {
  for (const cwd of ["", "src/project", "/\ud800"]) assertCleared(["nvim"], cwd);
});

test("clears for control characters only", () => {
  for (const control of ["\u0000", "\u001f", "\u007f", "\u0080", "\u009f"]) {
    assertCleared(["nvim", `a${control}`]);
    assertCleared(["nvim"], `/a${control}`);
  }
  for (const other of ["\u0020", "\u00a0"]) assertReported(["nvim", `a${other}`], `/a${other}`);
});

test("allows at most 64 arguments", () => {
  const argv = Array<string>(64).fill("a");
  assertReported(argv);
  assertCleared([...argv, "a"]);
});

test("allows at most 2048 bytes", () => {
  const sequence = run(["a", "b", "c", "x".repeat(1443)]);
  assert.ok(fields(sequence).argv);
  assert.equal(Buffer.byteLength(sequence!), 2048);
  // One more byte: the added argument takes five with its comma, and the shorter last one saves four.
  assertCleared(["a", "b", "c", "d", "x".repeat(1440)]);
});

test("builds nothing without a token", () => {
  for (const token of [undefined, ""]) {
    assert.equal(report(token, { pid: PID, argv: ["nvim"] }), undefined);
    assert.equal(clear(token, PID), undefined);
  }
});

test("rejects an invalid pid without naming the token", () => {
  const rejected = (error: unknown) => error instanceof RangeError && !error.message.includes(TOKEN);
  for (const pid of [0, -1, 1.5, NaN]) {
    assert.throws(() => clear(TOKEN, pid), rejected);
    assert.throws(() => report(TOKEN, { pid, argv: ["nvim"] }), rejected);
    assert.throws(() => report(TOKEN, { pid, argv: [] }), rejected);
  }
});

test("removes only the token from a copy of the environment", () => {
  const env = { OSC7577_TOKEN: TOKEN, OSC7577_TOKEN_FILE: "f", osc7577_token: "l", PATH: "/bin" };
  const original = { ...env };
  assert.deepEqual(withoutToken(env), { OSC7577_TOKEN_FILE: "f", osc7577_token: "l", PATH: "/bin" });
  assert.deepEqual(env, original);
});
