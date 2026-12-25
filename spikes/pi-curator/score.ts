// Which paths of a real change a finished outline run names.
import { readdirSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { parseArgs } from "node:util";
import { waves, type Feature, type WorkOrder } from "./schema.ts";

const { values } = parseArgs({ options: { run: { type: "string" }, gold: { type: "string" } } });
const { run, gold } = values;
if (!run || !gold) throw new Error("--run and --gold are required");

const read = (file: string) => JSON.parse(readFileSync(join(run, file), "utf8"));
const last = readdirSync(run).filter((name) => /^summary-\d+\.json$/.test(name)).length;
const { result } = read(`summary-${last}.json`);
const feature: Feature | undefined = result === "feature" ? read("feature.json") : undefined;
const order: WorkOrder | undefined = result === "order" ? read("order.json") : undefined;

const files = (feature?.slices.map(({ touches, adds }) => [...touches, ...adds]) ??
  (order ? [[...order.scope.change, ...order.scope.add]] : [])).map((paths) => new Set(paths.map((path) => normalize(path))));
const named = new Set(files.flatMap((paths) => [...paths]));
const real = new Set(readFileSync(gold, "utf8").split("\n").map((line) => line.trim()).filter(Boolean));

console.log(
  JSON.stringify({
    result,
    slices: feature?.slices.length ?? null,
    largestSlice: feature ? Math.max(...files.map((paths) => paths.size)) : null,
    waves: feature ? waves(feature) : null,
    named: [...real].filter((path) => named.has(path)),
    missed: [...real].filter((path) => !named.has(path)),
    extra: [...named].filter((path) => !real.has(path)),
  }),
);
