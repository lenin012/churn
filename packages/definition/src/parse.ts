import { parseDocument } from "yaml";

export interface Parsed {
  data: Record<string, any>;
  body: string; // Markdown after the frontmatter; "" for a YAML file
}

export function normalizeText(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/** Throws an Error whose message says what is wrong with the YAML. */
export function parseYaml(text: string): Record<string, any> {
  const document = parseDocument(text);
  if (document.errors.length > 0) throw new Error(document.errors[0]!.message);
  const data: unknown = document.toJS() ?? {};
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error("the document must be a mapping");
  return data as Record<string, any>;
}

export function parseFile(path: string, text: string): Parsed {
  const normalized = normalizeText(text);
  if (!path.endsWith(".md")) return { data: parseYaml(normalized), body: "" };
  const match = /^---[ \t]*\n([\s\S]*?\n)??---[ \t]*(?:\n|$)/.exec(normalized);
  if (match === null) throw new Error("the file must start with a frontmatter block fenced by --- lines");
  // The leading newline keeps YAML's line numbers equal to the file's.
  return { data: parseYaml("\n" + (match[1] ?? "")), body: normalized.slice(match[0].length).trim() };
}
