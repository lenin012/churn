// The parsed form of `.factory/`, after defaults are applied. Only features v0.1 runs appear here.

export type FactoryId = string; // x-churn.id: ^[a-z][a-z0-9]{0,7}$
export type DefinitionHash = string; // sha256 hex of the canonical JSON of FactoryDefinition

export interface FactoryDefinition {
  id: FactoryId;
  name: string;
  account: string; // name in user config
  repository: { owner: string; name: string };
  merge: { policy: "manual" | "auto"; target: string };
  limits: { workers: number; attempts: number };
  protectedPaths: string[]; // gitignore-style patterns; a change to one is marked at the gate
  generatedPaths?: string[]; // gitignore-style patterns; a first review lists these files, not their patches. Absent when not declared
  curator: CuratorRules;
  checks: Record<string, CheckSpec>;
  commandCheckInMinutes?: number;
  layeredChecks?: { enabled: boolean; fullEveryMerges?: number }; // when enabled, every check has a level and fullEveryMerges is set
  roles: Record<string, Role>;
  foreman: string; // key in roles
  start: string; // first stage
  stages: Record<string, Stage>;
  suites: Record<string, BenchSuite>;
  lanes?: Record<string, Lane>; // named blueprints beside the implicit one; absent when none is declared
  adrNumbering?: AdrNumbering; // absent when not declared
}

/** Where the project keeps its ADRs. `filenamePattern` has one capture group, the decimal number. */
export interface AdrNumbering {
  directory: string;
  filenamePattern: string;
}

export interface Lane {
  goal: string;
  start: string;
  stages: Record<string, Stage>;
  checks: Record<string, CheckSpec>; // effective: the factory-wide checks first, then the lane's additions
}

/** A kind of decision that a draft may rest on. */
export type DecisionKind = "public_name" | "breaking" | "behavior" | "placement" | "internal";

export interface CuratorRules {
  mustAsk: DecisionKind[]; // the curator may not guess these
  publicNames: string[]; // regular expressions; a match in a draft is a public name
}

export interface CheckSpec {
  run: string; // shell line, run in the worktree
  timeoutMinutes: number;
  required: boolean;
  workerDefault?: boolean;
  level?: "station" | "merge" | "full"; // the earliest gate that runs the whole check
  runFiles?: {
    run: string; // shell command; each file is added after it as one literal argument
    // Of the files it takes. A git glob from the repository root: "*" and "?" stop at "/", "**/" spans directories,
    // and a directory takes everything under it.
    files: string;
  };
  inheritEnv?: string[]; // names of variables the check also inherits; never their values
}

export interface Role {
  name: string; // directory name under workers/
  // "curator", "lead" and "driver" come from the folder name, not from `workerRole`.
  kind: "foreman" | "curator" | "lead" | "driver" | "triage" | "spec" | "implement" | "review" | "verify" | "custom";
  instructions: string; // Markdown body of worker.md
  harness: { type: string; model: string; effort?: string };
  subagentModel?: string; // the role's sub-agent model; absent when not declared
  alternateHarness?: Role["harness"]; // what the owner may switch the role to; absent when not declared
  promptCacheTtl?: "5m" | "1h"; // the requested prompt cache lifetime; absent when neither declared nor inherited
  guidance: { path: string; text: string }[]; // repository files put before the instructions
  secrets: string[]; // each is also the variable the agent gets
  permissions: Permissions;
  limits: Limits;
  mcpServers: Record<string, McpServer>;
  skills: SkillRef[]; // worker-scoped skills first; a name appears once
  setupCommands: string[]; // from the role's runner
  hooks: HookSource[]; // in the order their commands are declared to the agent
}

/** An attempt over a limit fails. */
export interface Limits {
  minutes: number;
  diffLines?: number;
}

export interface Permissions {
  access: "read" | "write";
  unlisted: "deny" | "auto" | "ask";
  allow: string[];
  deny: string[];
}

export type McpServer =
  | { command: string; args?: string[]; env?: Record<string, string> }
  | { url: string; headers?: Record<string, string> };

/** `events` is the "hooks" object of the folder's hooks.json, so an applied definition is self-contained. */
export interface HookSource {
  format: "claude-code";
  path: string; // folder, relative to the repository root
  events: Record<string, unknown[]>;
}

/** `files` maps a path inside the skill to its text, so an applied definition is self-contained. */
export interface SkillRef {
  name: string;
  files: Record<string, string>;
}

export interface Stage {
  name: string;
  action: "work" | "merge";
  role: string;
  prompt: string; // file prompts are already read in
  inputs?: string;
  outputs?: string;
  checks: string[]; // keys in FactoryDefinition.checks, in run order
  attempts: number;
  gate?: Gate; // v0.1: at most one per stage
  to: Edge[]; // a plain `to: x` is one edge with outcomes ["done"]
}

export interface Gate {
  name: string;
  openOn: string[]; // worker outcomes that open it
  prompt: string;
  answers: string[];
}

export interface Edge {
  to: string; // stage name or "end"
  outcomes: string[];
  when?: string;
}

export interface BenchSuite {
  slug: string;
  name: string;
  stage: string;
  configurations: { name: string; overrides: Record<string, Role["harness"]> }[];
  tasks: BenchTask[];
}

export interface BenchTask {
  slug: string;
  title: string;
  prompt: string;
  successCriteria: string;
  baseCommit: string;
  hiddenChecks: Record<string, CheckSpec>;
}

export interface Problem {
  level: "error" | "warning";
  file: string; // relative to .factory/
  path: string; // JSON pointer inside the file, "" for the whole file
  message: string;
}

export type LoadResult =
  | { ok: true; definition: FactoryDefinition; hash: DefinitionHash; problems: Problem[] }
  | { ok: false; problems: Problem[] };

export interface Change {
  kind: "add" | "change" | "remove";
  path: string; // e.g. "roles.implementer.harness.model"
  before?: unknown;
  after?: unknown;
}

/** `secretEnv` maps a variable to a name in UserConfig.secrets. */
export interface Account {
  env: Record<string, string>;
  secretEnv: Record<string, string>;
  piSignInDir?: string;
  /** The models of the pi roles, as `anthropic/<id>`, which a work installation's starter names. */
  piModels?: { default: string; curator?: string; foreman?: string; lead?: string };
  /** Inherited variables that this account's sessions do not get: names, or prefixes that end in `*`. */
  dropEnv?: string[];
  /** MCP servers of this account's Claude Code workers, by name. `tools` are those that need no other allow rule. */
  mcpServers?: Record<string, McpServer & { tools: string[] }>;
}

/** Whose work an installation does. */
export type Side = "work" | "personal";

/** The checkout that holds a project's factory, and the commit of it that the owner approved. */
export interface ProjectHome {
  path: string;
  commit: string; // full sha
}

/** What the owner adds to one project's driver session (ADR 0156). `skills` are absolute folders. */
export interface DriverResources {
  mcpServers?: Account["mcpServers"];
  skills?: string[];
}

// ~/.config/churn/config.yaml
export interface UserConfig {
  side?: Side;
  factories: { path: string; home?: ProjectHome; driver?: DriverResources }[]; // path is the code checkout
  accounts: Record<string, Account>;
  trees: { path: string; accounts: string[] }[]; // the longest matching path applies; outside all, any account, or none with a side
  secrets: Record<string, { env: string } | { command: string[] }>;
  maxWorkers: number; // across all factories; default 3
  allowance: { claude: { slowPercent: number; holdPercent: number } }; // percent of the allowance used; defaults 80 and 95
  /** What the owner adds to a driver session (ADR 0072). */
  driver?: { model?: string; codexModel?: string; settings?: Record<string, unknown>; env?: Record<string, string> };
  /** The models of the owner console (ADR 0076), as `<provider>/<id>`. */
  console?: { defaultModel?: string; allowedModels?: string[] };
  /** A price card that replaces the bundled one in reports (ADR 0101). */
  reporting?: { priceCardPath: string };
}
