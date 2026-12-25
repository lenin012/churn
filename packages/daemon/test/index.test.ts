import test from "node:test";

test("every export loads", async () => {
  await import("@sf/daemon");
  await import("@sf/daemon/runtime");
  await import("@sf/daemon/server");
  await import("@sf/daemon/main");
  await import("@sf/daemon/bench");
});
