// One run of the curator: pi in print mode on a repository, and what it cost.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse, stringify } from "yaml";
import type { CuratorSettings } from "./curator.ts";
import { KINDS, waves, type Feature, type WorkOrder } from "./schema.ts";

const LIMIT_MS = 5 * 60_000;

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

const { values } = parseArgs({
  options: {
    repo: { type: "string" },
    request: { type: "string" },
    out: { type: "string" },
    model: { type: "string", default: "anthropic/claude-haiku-5-5" },
    thinking: { type: "string", default: "off" },
    map: { type: "string", default: "on" },
    cap: { type: "string" },
    budget: { type: "string" },
    answers: { type: "string" },
    search: { type: "string", default: "grep" },
    rules: { type: "string" },
    feature: { type: "string" },
    slice: { type: "string" },
  },
});
const { model, thinking, map, answers, search } = values;
if ((values.feature === undefined) !== (values.slice === undefined)) throw new Error("--feature goes with --slice");
if (!values.repo || !values.out || !(values.request || values.feature)) {
  throw new Error("--repo, --out, and --request or --feature are required");
}
if (map !== "on" && map !== "off") throw new Error("--map is on or off");
if (search !== "grep" && search !== "compact") throw new Error("--search is grep or compact");
const count = (name: "cap" | "budget") => {
  if (values[name] === undefined) return undefined;
  const number = Number(values[name]);
  if (!Number.isInteger(number) || number < 0) throw new Error(`--${name} is a whole number`);
  return number;
};
const cap = count("cap");
const budget = count("budget");
const repo = resolve(values.repo);
const out = resolve(values.out);

const planned: Feature | undefined = values.feature ? JSON.parse(readFileSync(values.feature, "utf8")) : undefined;
const slice = planned?.slices.find(({ id }) => id === values.slice);
if (planned && !slice) throw new Error(`--slice: the feature has no slice ${values.slice}`);
const tools: CuratorSettings["tools"] = planned ? ["propose_order"] : ["propose_order", "propose_feature"];

const sliceRequest = ({ title, need, decided, slices }: Feature) => {
  const at = slices.indexOf(slice!);
  const others = slices.flatMap((other, index) =>
    index === at ? [] : [`- ${other.id}: ${other.title} (${index < at ? "merged before this one" : "comes later"})`],
  );
  return [
    "This work order is one slice of a larger feature.",
    stringify({ feature: title, need, ...(decided.length && { decided }) }),
    `Write the work order for this slice:\n\n${stringify(slice)}`,
    `These are other work orders, not this one's:\n\n${others.join("\n")}`,
  ].join("\n\n");
};

const rulesFile = values.rules === undefined ? null : resolve(values.rules);
const readRules = (path: string) => {
  const { mustAsk, publicNames, size } = parse(readFileSync(path, "utf8")) ?? {};
  const strings = (list: unknown) => Array.isArray(list) && list.every((item) => typeof item === "string");
  if (!strings(mustAsk) || !strings(publicNames)) throw new Error("--rules has the lists mustAsk and publicNames");
  const unknown = mustAsk.find((kind: string) => !Object.hasOwn(KINDS, kind));
  if (unknown !== undefined) throw new Error(`--rules: "${unknown}" is not a kind of ${Object.keys(KINDS).join(", ")}`);
  for (const expression of publicNames) new RegExp(expression);
  if (size !== undefined && !(Number.isInteger(size?.files) && size.files > 0)) {
    throw new Error("--rules: size.files is a whole number above 0");
  }
  return {
    mustAsk: mustAsk as (keyof typeof KINDS)[],
    publicNames: publicNames as string[],
    size: size as { files: number } | undefined,
  };
};
const rules = rulesFile ? readRules(rulesFile) : undefined;
const mustAsk = rules?.mustAsk.length
  ? `In this repository the owner decides the following. Do not guess them.

${rules.mustAsk.map((kind) => `- ${kind}: ${KINDS[kind]}`).join("\n")}

If the work order depends on one of these, call ask_owner about it, with your recommendation as the first option and \`blocks\` set to true. When the owner has answered, write each answer you rely on in \`decided\`, and do not repeat it in \`assumptions\`.`
  : undefined;

mkdirSync(out, { recursive: true, mode: 0o700 });
const n = readdirSync(out).filter((name) => /^run-\d+\.jsonl$/.test(name)).length + 1;
// The session id is fixed, so a second request in the same directory would continue the first.
if (answers ? n === 1 : n > 1) throw new Error(answers ? "--answers needs an --out that has a run" : "--out has a run already");

// pi's own directory: links to the owner's sign-in, which is never read here, and to the programs
// behind grep and find, which pi cannot download when offline. Nothing else of theirs.
const agentDir = join(out, "pi-agent");
mkdirSync(join(agentDir, "bin"), { recursive: true, mode: 0o700 });
for (const file of ["auth.json", "bin/rg", "bin/fd"]) {
  if (!existsSync(join(agentDir, file))) symlinkSync(join(homedir(), ".pi/agent", file), join(agentDir, file));
}
writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ cacheWarming: "off", compaction: { enabled: false } }));

const maps = map === "on" ? ["AGENTS.md", "docs/adr/README.md"].map((file) => join(repo, file)).filter(existsSync) : [];
// Each round's answers are kept, because a public name may come from an earlier round.
if (answers) copyFileSync(answers, join(out, `answers-${n}.txt`));
const answered = readdirSync(out)
  .filter((name) => /^answers-\d+\.txt$/.test(name))
  .map((name) => readFileSync(join(out, name), "utf8"))
  .join("\n");
const prompt = answers
  ? `The owner answered:\n\n${readFileSync(answers, "utf8")}`
  : `Request from the owner:\n\n${planned ? sliceRequest(planned) : readFileSync(values.request!, "utf8")}`;

// The detail step has no feature tool, so its prompt drops the lines about features.
let systemPrompt = here("./prompt.md");
if (planned) {
  const detail = readFileSync(systemPrompt, "utf8")
    .split("\n")
    .filter((line) => !/^- (If one worker|A feature is)/.test(line))
    .join("\n")
    .replace("propose_order, propose_feature or ask_owner", "propose_order or ask_owner");
  systemPrompt = join(out, "prompt.md");
  writeFileSync(systemPrompt, detail);
}
const args = [
  "--mode", "json", "-p",
  "--no-extensions", "-e", here("./curator.ts"),
  "--tools", ["read", search === "compact" ? "search" : "grep", "find", "ls", ...tools, "ask_owner"].join(","),
  "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve",
  "--offline",
  "--system-prompt", systemPrompt,
  // Given even when empty, so that pi does not look for a file to append.
  ...(maps.length ? maps : [""]).flatMap((text) => ["--append-system-prompt", text]),
  ...(mustAsk ? ["--append-system-prompt", mustAsk] : []),
  "--model", model,
  "--thinking", thinking,
  "--agent-dir", agentDir,
  "--session-dir", join(out, "session"),
  "--session-id", "curator",
  prompt,
];
const settings: CuratorSettings = {
  repo,
  out,
  tools,
  cap,
  budget,
  ...(search === "compact" && { search }),
  rg: join(agentDir, "bin/rg"),
  ...rules,
  // What the owner decided for the feature counts as answered for its slices.
  answers: [answered, ...(planned?.decided.map(({ text }) => text) ?? [])].filter(Boolean).join("\n"),
};
const env = {
  ...Object.fromEntries(["HOME", "USER", "TMPDIR", "LANG"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
  // pi needs the Node that runs this.
  PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
  SF_CURATOR: JSON.stringify(settings),
};

const output = join(out, `run-${n}.jsonl`);
const file = openSync(output, "w", 0o600);
const started = Date.now();
const child = spawn("pi", args, { cwd: repo, env, stdio: ["ignore", file, "pipe"], timeout: LIMIT_MS, killSignal: "SIGKILL" });
closeSync(file);
let stderr = "";
child.stderr!.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
const [code, signal] = await once(child, "close");
const seconds = (Date.now() - started) / 1000;

const records = readFileSync(output, "utf8")
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .flatMap((line) => {
    // A killed pi can leave half a line.
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
const messages = records
  .filter((record) => record.type === "message_end" && record.message.role === "assistant")
  .map((record) => record.message);
const toolCalls: Record<string, number> = {};
for (const record of records) {
  if (record.type === "tool_execution_start") toolCalls[record.toolName] = (toolCalls[record.toolName] ?? 0) + 1;
}
const ends = records.filter((record) => record.type === "tool_execution_end");
const toolChars: Record<string, number> = {};
for (const record of ends) {
  for (const part of record.result.content) {
    if (part.type === "text") toolChars[record.toolName] = (toolChars[record.toolName] ?? 0) + part.text.length;
  }
}
const succeeded = (tool: string) => ends.some((record) => record.toolName === tool && !record.isError);
const result = succeeded("propose_order")
  ? "order"
  : succeeded("propose_feature")
    ? "feature"
    : succeeded("ask_owner")
      ? "questions"
      : "none";

const oneLine = (text: string) => text.trim().replace(/\s*\n\s*/g, " ").slice(0, 300);
const last = messages.at(-1);
const complaints = stderr.split("\n").filter((line) => line.trim() && !line.startsWith("Warning:"));
let error: string | undefined;
if (signal) error = `pi was ended by ${signal}; a run has ${LIMIT_MS / 60_000} minutes`;
// In JSON mode pi exits 0 on a model error, so the exit code alone says little.
else if (last?.errorMessage) error = oneLine(last.errorMessage);
else if (code !== 0 || !last) error = oneLine(complaints.join("\n")) || `pi exited ${code} with no answer`;
// A run that a tool ended stops with toolUse.
else if (result === "none" && last.stopReason !== "stop") error = `the model stopped with reason ${last.stopReason}`;

for (const name of ["order", "feature", "questions"]) {
  const json = join(out, `${name}.json`);
  if (existsSync(json)) writeFileSync(join(out, `${name}.yaml`), stringify(JSON.parse(readFileSync(json, "utf8"))));
}

const read = (file: string) => JSON.parse(readFileSync(join(out, file), "utf8"));
const outline = () => {
  const found: Feature = read("feature.json");
  return {
    slices: found.slices.length,
    largestSlice: Math.max(...found.slices.map(({ touches, adds }) => new Set([...touches, ...adds]).size)),
    waves: waves(found),
  };
};
const outside = () => {
  const { scope }: WorkOrder = read("order.json");
  const own = new Set([...slice!.touches, ...slice!.adds]);
  return { outside: [...scope.change, ...scope.add].filter((path) => !own.has(path)) };
};

const sum = (pick: (usage: any) => number) => messages.reduce((total, message) => total + pick(message.usage), 0);
const summary = JSON.stringify({
  model,
  thinking,
  map,
  search,
  cap: cap ?? null,
  budget: budget ?? null,
  rules: rulesFile,
  seconds,
  turns: messages.length,
  toolCalls,
  toolChars,
  rejections: ends.filter((record) => tools.some((tool) => tool === record.toolName) && record.isError)
    .length,
  input: sum((usage) => usage.input),
  output: sum((usage) => usage.output),
  cacheRead: sum((usage) => usage.cacheRead),
  cacheWrite: sum((usage) => usage.cacheWrite),
  cost: sum((usage) => usage.cost.total),
  result,
  ...(result === "feature" && outline()),
  ...(planned && result === "order" && outside()),
  error,
});
writeFileSync(join(out, `summary-${n}.json`), `${summary}\n`);
console.log(summary);
