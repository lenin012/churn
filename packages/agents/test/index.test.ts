import test from "node:test";

test("loads", async () => {
  await import("../src/index.ts");
});
