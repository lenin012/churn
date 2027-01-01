// The files of a run folder that a brief names in place of pasting them (ADR 0151). They are held in memory until the
// brief that names them is about to be written.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const EXTENSIONS = { plan: "md", report: "md", patch: "patch", log: "log" };

export type BriefFiles = ReturnType<typeof briefFiles>;

export function briefFiles(runDir: string) {
  const dir = join(resolve(runDir), "references");
  const held: { path: string; content: string | Buffer }[] = [];
  return {
    /** The path that the file will have. */
    add(kind: keyof typeof EXTENSIONS, name: string, content: string | Buffer): string {
      const number = String(held.length + 1).padStart(2, "0");
      const path = join(dir, `${number}-${name.replace(/[^A-Za-z0-9_-]/g, "-")}.${EXTENSIONS[kind]}`);
      held.push({ path, content });
      return path;
    },
    paths: () => held.map(({ path }) => path),
    async write(): Promise<void> {
      // A killed wake may have left one.
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { mode: 0o700 });
      for (const { path, content } of held) await writeFile(path, content, { mode: 0o600 });
    },
  };
}
