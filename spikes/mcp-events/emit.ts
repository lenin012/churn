import { parseArgs } from "node:util";
import { openOutbox } from "./outbox.ts";

const { values } = parseArgs({ options: { dir: { type: "string" }, name: { type: "string" }, data: { type: "string" } } });
if (!values.dir || !values.name || !values.data) throw new Error("usage: node emit.ts --dir <dir> --name <event> --data <json>");
const outbox = openOutbox(values.dir);
console.log(outbox.append(values.name, JSON.parse(values.data)));
outbox.close();
