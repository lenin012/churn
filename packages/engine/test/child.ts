import { join } from "node:path";
import { control, createFake, isBlocked, open, step, until } from "./fake.ts";

// Runs the golden path over the files in SF_DIR, and kills itself where SF_KILL says.
const dir = process.env.SF_DIR!;
const [where, what = "1"] = (process.env.SF_KILL ?? "").split(":");
const die = () => process.kill(process.pid, "SIGKILL");
let entries = 0;

const fake = createFake({
	file: join(dir, "effects.json"),
	hook: (when, effect) => {
		if (where === when && what === effect) die();
	},
});
const engine = await open(
	fake,
	{
		beforePhase: (phase) => {
			if (phase === where && ++entries === Number(what)) die();
		},
	},
	join(dir, "sf.sqlite"),
);
await engine.execute("create", { type: "work.create", factory: "sf", title: "Add a thing", body: "" }, "owner");
await until(async () => {
	const item = (await engine.item("sf-1"))!;
	if (item.status === "done") return true;
	if (process.env.SF_STEER && item.status === "running" && fake.state.started["run sf-1/plan/1#1"]) {
		await engine.execute("steer", { type: "item.control", item: item.id, control: { type: "steer", text: "hi" } }, "owner");
		// Report nothing until the message is settled, so that it meets a working worker.
		if (!Object.keys(fake.state.journal).some((key) => /^message:.*:(sent|unconfirmed)$/.test(key))) return false;
	}
	if (isBlocked(item)) await control(engine, item.id, { type: "resume" });
	else await step(engine, fake, item);
	return false;
}, "done");
await engine.close();
