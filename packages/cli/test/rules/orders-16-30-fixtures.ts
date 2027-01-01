// For the rules orders-16 to orders-30: the work order of `lanes-14-25-fixtures.ts`, whose worker can call `churn check`
// and `churn rm` and whose wrapper can end, with uncommitted files, live terminals, and a curator without lanes.
import { factoryYaml } from "./landing-16-30-fixtures.ts";
import { laned } from "./lanes-14-25-fixtures.ts";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import type { TestContext } from "node:test";
import type { FeatureDraft, OrderDraft } from "../../src/draft.ts";

interface Terminal {
  address: string;
  state: "live" | "finished";
  labels: Record<string, string>;
}
/** The terminals that hc has. */
export const terminals: Terminal[] = [];
/** The environment of each agent that a wrapper started. */
export const agents: Record<string, string | undefined>[] = [];

/** An hc that lists and kills `terminals`. */
function hcChild() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
  const calls = createInterface({ input: child.stdin });
  calls.on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    let result: object;
    if (method === "terminal.list") {
      const wanted = Object.entries(params.labels as Record<string, string>);
      result = { terminals: terminals.filter(({ labels }) => wanted.every(([name, value]) => labels[name] === value)) };
    } else if (method === "terminal.kill") {
      result = Object.assign(terminals.find(({ address }) => address === params.terminal)!, { state: "finished" });
    } else throw new Error(`a rules test would have asked hc for ${method}`);
    child.stdout.write(`${JSON.stringify({ id, result })}\n`);
  });
  calls.on("close", () => child.stdout.end());
  return child;
}

// Over the stand-ins of the fixtures below this one, which still refuse all that they do not know.
const { spawn } = childProcess as unknown as { spawn: (...args: any[]) => unknown };
Object.assign(childProcess, {
  spawn(file: string, args: string[], options: any) {
    if (file === "hc") return hcChild();
    if (options.stdio === "inherit") agents.push(options.env);
    return spawn(file, args, options);
  },
});
syncBuiltinESMExports();

const { exitCode, printed } = await import("./project.ts");
const { attempt } = await import("../../src/attempt.ts");
const { check } = await import("../../src/check.ts");

type Factory = Parameters<typeof laned>[1];
type Options = Parameters<typeof laned>[2];

const sha = (text: string) => createHash("sha1").update(text).digest("hex");

/** Runs `run` with these variables in the environment of this process. */
async function withEnv<T>(env: Record<string, string>, run: () => Promise<T>): Promise<T> {
  Object.assign(process.env, env);
  try {
    return await run();
  } finally {
    for (const name of Object.keys(env)) delete process.env[name];
  }
}

/** The work order `t/a`, for whose worker a test acts. */
export function working(t: TestContext, factory: Factory = {}, options: Options = {}) {
  const l = laned(t, factory, options);
  const { git, paths, all } = l;
  terminals.length = agents.length = 0;

  let dirty = false;
  const inMemory = git.git.bind(git);
  git.git = (args, options) => {
    if (dirty && args.includes("write-tree")) return git.at("uncommitted");
    // For the copy of a project home.
    if (args.includes("ls-files") && args.at(-1) === ".churn-home") return "";
    if (args.at(-2) === "--full-tree") {
      return Object.entries(git.files(args.at(-1)!)).map(([path, text]) => `100644 blob ${sha(text)}\t${path}\0`).join("");
    }
    return inMemory(args, options);
  };

  const runDir = (id: string) => paths.attempt(id);
  return {
    ...l,
    /** Leaves these files in the worktree without a commit. */
    uncommitted(files: Record<string, string>) {
      git.commit("uncommitted", files, git.at("HEAD"));
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(git.worktree, path)), { recursive: true });
        writeFileSync(join(git.worktree, path), text);
      }
      dirty = true;
    },
    /** Launches a worker of the role on a task with these checks, and gives the attempt. */
    async launch(role: string, checks: string[]): Promise<string> {
      await l.station(role, checks);
      delete git.on.checking;
      return all("SELECT attempt_id FROM attempts ORDER BY rowid DESC LIMIT 1")[0]!.attempt_id as string;
    },
    /** The worker's `churn check`, with the commands that it ran. */
    async check(id: string, name?: string, files?: string[]) {
      const before = git.ran.length;
      printed.length = 0;
      const code = await withEnv({ CHURN_ATTEMPT: runDir(id), CHURN_CHECK_ENV: "{}" }, () => exitCode(() => check(name, files)));
      return { code, ran: git.ran.slice(before).map((ran) => ran.check), output: printed.join("\n") };
    },
    /** Runs the wrapper, whose agent only reports that it is done. Gives what the end ran and proved. */
    async finish(id: string) {
      const before = git.ran.length;
      // The wrapper listens until its process ends, which here is the process of the tests.
      const sources: [EventEmitter, string][] =
        [[process, "SIGHUP"], [process, "SIGTERM"], [process.stdout, "error"], [process.stderr, "error"]];
      const kept = sources.map(([source, name]) => source.listeners(name));
      await exitCode(() => attempt(runDir(id)));
      sources.forEach(([source, name], i) => {
        for (const added of source.listeners(name)) {
          if (!kept[i]!.includes(added)) source.removeListener(name, added as () => void);
        }
      });
      const [task] = all("SELECT state FROM tasks JOIN attempts USING (task_id) WHERE attempt_id = ?", id);
      return {
        ran: git.ran.slice(before).map((ran) => ran.check),
        task: task!.state,
        proofs: all("SELECT name, passed FROM proofs WHERE attempt_id = ? ORDER BY rowid", id)
          .map(({ name, passed }) => [name, Boolean(passed)]),
      };
    },
    /** The names of the passes that the work order may use again. */
    passes: () => all("SELECT name FROM check_passes ORDER BY rowid").map(({ name }) => name),
    failure: (id: string) => JSON.parse(all("SELECT payload FROM events WHERE event_id = ?", `ended:${id}`)[0]!.payload as string).error as string | undefined,
    inAttempt: <T>(id: string, run: () => Promise<T>) => withEnv({ CHURN_ATTEMPT: runDir(id) }, run),
  };
}

let runs = 0;
/** Runs one `churn` command in this process, to its end. With `worker`, as the agent of a worker does. */
export async function churn(args: string[], { worker = false } = {}) {
  const { argv } = process;
  process.argv = [process.execPath, "churn", ...args];
  printed.length = 0;
  try {
    const run = () => exitCode(() => import(`../../src/main.ts?orders=${++runs}`));
    const code = await (worker ? withEnv({ CHURN_WORKER: "1" }, run) : run());
    return { code, output: printed.join("\n") };
  } finally {
    process.argv = argv;
  }
}

/** A clean draft of one work order. */
export const orderOf = (fields: Partial<OrderDraft> = {}): OrderDraft => ({
  title: "Change the answer", kind: "fix", need: "The answer is wrong.",
  evidence: [{ claim: "The answer is 42.", file: "a.txt", quote: "The answer is 42." }],
  outcome: [{ id: "o1", text: "The answer is 43." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: "a.txt", shows: "43" }],
  scope: { change: ["a.txt"], add: [], leave: [] },
  decisions: { follows: [], needs_adr: null }, assumptions: [], decided: [], ...fields,
});

export const sliceOf = (id: string, fields: Partial<FeatureDraft["slices"][number]> = {}): FeatureDraft["slices"][number] => ({
  id, title: `Slice ${id}`, kind: "feat", change: "Change it.", outcome: "It is changed.",
  proof: { check: "inspect", where: "a.txt", shows: "the change" }, touches: [], adds: [`${id}.txt`], after: [], ...fields,
});

/** A clean draft of a feature. */
export function featureOf(fields: Partial<FeatureDraft> = {}): FeatureDraft {
  const { title, need, evidence, decisions, assumptions, decided } = orderOf();
  return { title, need, evidence, decisions, assumptions, decided, slices: [sliceOf("s1"), sliceOf("s2", { after: ["s1"] })], ...fields };
}

/** A factory with a curator, for which names such as `ERR_NEW` are public, and which has no lanes unless asked. */
export function curating(t: TestContext, { lanes = false } = {}) {
  const l = working(t);
  const { all, repo } = l;
  const declareLanes = (declared: boolean) => {
    const factory = JSON.parse(factoryYaml({}));
    if (!declared) delete factory["x-churn"].lanes;
    factory["x-churn"].curator = { publicNames: ["ERR_[A-Z_]+"] };
    l.declare("factory.yaml", JSON.stringify(factory));
  };
  declareLanes(lanes);
  l.declare("workers/curator/worker.md", "---\ndescription: The curator.\nharness: { type: pi, model: fake/fake }\n---\nDraft it.\n");
  const files = {
    "a.txt": "The answer is 42.\n",
    "docs/adr/0001-old.md": "# Old\n\n- Status: superseded by [0002](0002-new.md)\n",
    "docs/adr/0002-new.md": "# New\n\n- Status: accepted\n",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  return {
    ...l, declareLanes,
    /** A file with this text. */
    text(content: string) {
      const path = join(l.dir, "text.md");
      writeFileSync(path, content);
      return path;
    },
    /** The work orders that were made of a request. */
    made: (requestId: string) =>
      all("SELECT order_id FROM request_orders WHERE request_id = ? ORDER BY rowid", requestId).map((row) => row.order_id as string),
    orders: () => all("SELECT order_id FROM orders").length,
  };
}

/** Why a tool of the curator refused, or "" if it did not. */
export const refusal = (call: Promise<string>) => call.then(() => "", (error: Error) => error.message);
