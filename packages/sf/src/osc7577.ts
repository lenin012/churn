/** Program Resume Protocol (OSC 7577), revision 0.6: the sequences that the project driver sends. */
import { createHash } from "node:crypto";

type Command = { pid: number; argv: string[]; cwd?: string };

const MAX_BYTES = 2048;
const MAX_ARGS = 64;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const base64 = (value: string) => Buffer.from(value, "utf8").toString("base64");
const sendable = (value: string) => value.isWellFormed() && !CONTROL.test(value);

function sequence(token: string, pid: number, fields: string[]) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new RangeError(`pid must be a positive safe integer, got ${pid}`);
  const body = [`pid=${pid}`, `time=${Math.floor(Date.now() / 1000)}`, ...fields].join(":");
  const mac = createHash("sha256").update(`${body}:${token}`).digest("hex");
  return `\x1b]7577;${body}:mac=${mac}\x1b\\`;
}

export function clear(token: string | undefined, pid: number): string | undefined {
  if (!token) return undefined;
  return sequence(token, pid, ["clear=1"]);
}

/** A command that the protocol cannot carry gives the clear for its pid, so that no older command stays. */
export function report(token: string | undefined, { pid, argv, cwd }: Command): string | undefined {
  if (!token) return undefined;
  const [program] = argv;
  const reportable = program && argv.length <= MAX_ARGS
    && (program.startsWith("/") || (!program.includes("/") && !program.startsWith("-")))
    && (cwd === undefined || cwd.startsWith("/"))
    && argv.every(sendable) && (cwd === undefined || sendable(cwd));
  if (!reportable) return clear(token, pid);
  const fields = [`argv=${argv.map(base64).join(",")}`, ...(cwd === undefined ? [] : [`cwd=${base64(cwd)}`])];
  const result = sequence(token, pid, fields);
  return Buffer.byteLength(result) > MAX_BYTES ? clear(token, pid) : result;
}

export function withoutToken(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { OSC7577_TOKEN: _, ...rest } = env;
  return rest;
}
