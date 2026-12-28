// What an owner console is bound to at launch (ADR 0075). The launcher and the extension inside Pi both read it, so
// this uses Node built-ins only and is copied with the extension.
import { createHash } from "node:crypto";
import { accessSync, constants, readdirSync, readFileSync, realpathSync } from "node:fs";
import { delimiter, join } from "node:path";

/** The one way the console may reach a model. Model names are `<provider>/<id>`. */
export type Route =
  | { kind: "personal"; model: string; models: string[] }
  | { kind: "work"; model: string; models: string[]; baseUrl: string }
  | { kind: "none"; reason: string };

/** The only tools of the console's assistant (ADR 0077): none writes. `propose_edit` only records a proposal. */
export const TOOLS = ["read", "grep", "find", "ls", "churn_evidence", "propose_edit"];

/** Registered and active only after the owner leaves Read-only (ADR 0078). */
export const DELEGATED_TOOLS = ["delegate"];

export interface Binding {
  /** The canonical main checkout. */
  repo: string;
  factory: string;
  account: string;
  side: "work" | "personal" | null;
  route: Route;
  /** The config directory. */
  config: string;
  /** The top state directory. */
  state: string;
  /** The `churn` executable. */
  churn: string;
  sessions: string;
  snapshot: string;
  /** The checkout's own `factory.yaml`, when it has no project home. */
  factoryFile?: string;
  /** The console's `models.json`, which may not exist, and on a work route the account's before it. */
  models?: string[];
  /** Of everything above that is a file, as it was at launch. */
  fingerprint: string;
}

/** The extension's files in a folder, and the name that the launcher gives a copy of them. */
export function extensionFiles(dir: string) {
  const files = readdirSync(dir).filter((name) => name.endsWith(".ts")).sort()
    .map((name) => [name, readFileSync(join(dir, name), "utf8")] as const);
  return { files, hash: createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 16) };
}

/** The `churn` that a command would run, or nothing. */
function firstChurn(path: string): string | undefined {
  return path.split(delimiter).map((dir) => join(dir || ".", "churn")).find((file) => {
    try {
      accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/** Never reads `auth.json`: a sign-in may be refreshed while the console is open. */
export function fingerprint(binding: Omit<Binding, "fingerprint">, path = process.env.PATH ?? ""): string {
  const hash = createHash("sha256");
  const add = (name: string, value: () => string | Buffer) => {
    let found: string | Buffer;
    try {
      found = value();
    } catch {
      found = "\0missing";
    }
    hash.update(JSON.stringify([name, createHash("sha256").update(found).digest("hex")]));
  };
  const file = (name: string) => add(name, () => readFileSync(name));

  file(join(binding.config, "config.yaml"));
  file(binding.churn);
  // Which release of Churn runs.
  file(join(binding.state, "releases/current.json"));
  const found = firstChurn(path);
  add("churn on PATH", () => found ?? "\0missing");
  if (found !== undefined) file(found);
  add("checkout", () => realpathSync(binding.repo));
  if (binding.factoryFile !== undefined) file(binding.factoryFile);
  for (const models of binding.models ?? []) file(models);
  add("snapshot", () => {
    const names = readdirSync(binding.snapshot).sort();
    for (const name of names) file(join(binding.snapshot, name));
    return JSON.stringify(names);
  });
  return hash.digest("hex");
}
