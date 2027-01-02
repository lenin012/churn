// Checks the pages of `churn guide` against the usage text of `churn`, in both directions.

/** What only a worker runs, which no page for a driver names. */
export const WORKER_ONLY = ["attempt", "rm"];

export interface UsageCommand {
  name: string;
  options: Set<string>;
  literals: Set<string>;
}

const tokens = (text: string) => text.match(/[[\]]|<[^>]*>|[^\s[\]]+/g) ?? [];
const isWord = (token: string) => /^[a-z][a-z-]*$/.test(token);
/** The words of a literal alternative such as `claude-code|codex`, also written as `<work|personal>`. */
const alternatives = (token: string) => token.replace(/^<|>$/g, "").split("|").filter(isWord);

/** One entry for each command. Its leading bare words name it, so several lines of one command are merged. */
export function usageCommands(usage: string): UsageCommand[] {
  const found = new Map<string, UsageCommand>();
  for (const line of usage.split("\n").filter((line) => line.startsWith("  churn "))) {
    const parts = tokens(line.slice("  churn ".length));
    const rest = parts.findIndex((part) => !isWord(part));
    const name = (rest < 0 ? parts : parts.slice(0, rest)).join(" ");
    const command = found.get(name) ?? { name, options: new Set<string>(), literals: new Set<string>() };
    for (const part of rest < 0 ? [] : parts.slice(rest)) {
      if (part.startsWith("--")) command.options.add(part);
      else if (part.includes("|")) for (const word of alternatives(part)) command.literals.add(word);
    }
    found.set(name, command);
  }
  // The footer is a command too. It is no `  churn ` line, which would read as a form with no name.
  const footer = /^Agent\? Run: churn (\S+)$/m.exec(usage)?.[1];
  if (footer) found.set(footer, { name: footer, options: new Set(), literals: new Set() });
  return [...found.values()];
}

/** The commands that the pages write, each without its leading `churn `. */
export const churnSpans = (text: string) => [...text.matchAll(/`churn ([^`]*)`/g)].map((match) => match[1]!);

export function auditGuide(usage: string, pages: Record<string, string>): { undocumented: string[]; unknown: string[] } {
  // The longest first, so that `release cut` is not read as `release` with an argument.
  const commands = usageCommands(usage).sort((a, b) => b.name.split(" ").length - a.name.split(" ").length);
  const documented = new Set<string>();
  const unknown: string[] = [];
  for (const [topic, text] of Object.entries(pages)) {
    for (const span of churnSpans(text)) {
      const parts = tokens(span);
      const command = commands.find(({ name }) => name.split(" ").every((word, i) => parts[i] === word));
      const wrong = !command || parts.slice(command.name.split(" ").length).some((part) => {
        if (part.startsWith("--")) return !command.options.has(part);
        if (part === "[" || part === "]" || /^<[^|]*>$/.test(part)) return false;
        const words = alternatives(part);
        return !words.length || words.some((word) => !command.literals.has(word));
      });
      if (wrong) unknown.push(`${topic}: churn ${span}`);
      if (command) documented.add(command.name);
    }
  }
  for (const name of WORKER_ONLY) {
    if (!commands.some((command) => command.name === name)) unknown.push(`the exception ${name} is not in usage`);
    if (documented.has(name)) unknown.push(`the exception ${name} is documented`);
  }
  const undocumented = commands.map(({ name }) => name)
    .filter((name) => !documented.has(name) && !WORKER_ONLY.includes(name)).sort();
  return { undocumented, unknown };
}

const OWNER_ONLY = /^(release cut|update|onboard|home (approve|migrate|relink)|driver-grant (issue|revoke)|full-check|restore-usage|restore-landings|console)( |$)/;

/** Whether the driver never runs the command of this span, which may start with `churn `. */
export function ownerOnly(span: string): boolean {
  const command = span.replace(/^churn /, "");
  return OWNER_ONLY.test(command) || /^worker-harness ./.test(command) ||
    /^skill-eval .*--(yes|write-scenarios)\b/.test(command);
}
