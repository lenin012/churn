import assert from "node:assert/strict";
import { test } from "node:test";
import { terminalName } from "../src/start.ts";

const long = "a-very-long-work-order-slug-that-goes-on";

test("a short slug is unchanged in the terminal name", () => {
  assert.equal(terminalName("first", "implementer"), "first-implementer");
});

test("a long slug is cut and the role is whole", () => {
  assert.equal(terminalName(long, "implementer"), "a-very-long-work-ord-implementer");
  // Here the cut falls just after a hyphen, which goes too.
  assert.equal(terminalName(long, "x".repeat(19)), `a-very-long-${"x".repeat(19)}`);
});

test("two roles on the same long slug have different names", () => {
  assert.notEqual(terminalName(long, "implementer"), terminalName(long, "reviewer"));
});
