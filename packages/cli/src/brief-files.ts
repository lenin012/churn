// The files of a run folder that a brief names in place of pasting them (ADR 0151). They are held in memory until the
// brief that names them is about to be written.
import { mkdirSync, realpathSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const EXTENSIONS = { plan: "md", report: "md", patch: "patch", log: "log" };

export type BriefFiles = ReturnType<typeof briefFiles>;

export function briefFiles(runDir: string) {
  // The real path, as the launch's `Read` rules name it. The run folder itself may not be made yet.
  const attempts = dirname(runDir);
  mkdirSync(attempts, { recursive: true, mode: 0o700 });
  const dir = join(realpathSync(attempts), basename(runDir), "references");
  const held: { kind: keyof typeof EXTENSIONS; path: string; content: string | Buffer }[] = [];
  return {
    /** The path that the file will have. */
    add(kind: keyof typeof EXTENSIONS, name: string, content: string | Buffer): string {
      const number = String(held.length + 1).padStart(2, "0");
      const path = join(dir, `${number}-${name.replace(/[^A-Za-z0-9_-]/g, "-")}.${EXTENSIONS[kind]}`);
      held.push({ kind, path, content });
      return path;
    },
    paths: () => held.map(({ path }) => path),
    /** The count and bytes of each kind of file, or nothing where there is none. */
    moved(): string {
      return Object.keys(EXTENSIONS).flatMap((kind) => {
        const of = held.filter((file) => file.kind === kind);
        if (!of.length) return [];
        const bytes = of.reduce((sum, { content }) => sum + Buffer.byteLength(content), 0);
        const name = of.length === 1 ? kind : `${kind}${kind === "patch" ? "es" : "s"}`;
        return [`${of.length} ${name} (${bytes} bytes)`];
      }).join(", ");
    },
    async write(): Promise<void> {
      // A killed wake may have left one.
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { mode: 0o700 });
      for (const { path, content } of held) await writeFile(path, content, { mode: 0o600 });
    },
  };
}
