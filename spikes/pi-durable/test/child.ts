// A host process the tests kill with SIGKILL: child.ts <scenario> <db> [json]
import { open, MidPhase, Sleeper, start, untilStatus, WorkItem } from "./fixtures.ts";

const [scenario, file, argument = "{}"] = process.argv.slice(2) as [string, string, string?];
const input = JSON.parse(argument);
const harness = await open(file, input.settings);
harness.resume();
let id: number | undefined;
if (scenario === "work-item") {
	id = await start(harness, WorkItem, { title: "item" });
	await untilStatus(harness, id as never, "sleeping");
} else if (scenario === "sleeper") {
	id = await start(harness, Sleeper, { at: input.at });
	await untilStatus(harness, id as never, "sleeping");
} else if (scenario === "mid-phase") {
	id = await start(harness, MidPhase, input.task);
} else if (scenario !== "resume-only") {
	throw new Error(`unknown scenario ${scenario}`);
}
console.log(JSON.stringify({ id }));
setInterval(() => {}, 1000);
