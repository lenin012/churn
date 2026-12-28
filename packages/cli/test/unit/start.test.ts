import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { terminalName } from "../../src/start.ts";

const long = "a-very-long-work-order-slug-that-goes-on";
const hashOf = (order: string) => createHash("sha256").update(order).digest("hex").slice(0, 6);
const hash = hashOf(long);

test("a short slug is unchanged in the terminal name", () => {
  assert.equal(terminalName("first", "implementer"), "first-implementer");
});

test("a long slug is cut and the role is whole", () => {
  assert.equal(terminalName(long, "implementer"), `a-very-long-w-${hash}-implementer`);
  // Here the cut falls just after a hyphen, which goes too.
  assert.equal(terminalName(long, "x".repeat(12)), `a-very-long-${hash}-${"x".repeat(12)}`);
});

test("two roles on the same long slug have different names", () => {
  assert.notEqual(terminalName(long, "implementer"), terminalName(long, "reviewer"));
});

test("a slug is cut only when it does not fit", () => {
  assert.equal(terminalName("a".repeat(20), "implementer"), `${"a".repeat(20)}-implementer`);
  const over = "a".repeat(21);
  assert.equal(terminalName(over, "implementer"), `${"a".repeat(13)}-${hashOf(over)}-implementer`);
});

test("two long slugs that start alike have different names", () => {
  const one = terminalName(`${"a".repeat(30)}-one`, "implementer");
  const two = terminalName(`${"a".repeat(30)}-two`, "implementer");
  assert.notEqual(one, two);
  assert.ok(one.length <= 32 && two.length <= 32);
});

test("with a state directory every slug ends in a hash of both", () => {
  const suffix = (state: string, order: string) => hashOf(`${state}\0${order}`);
  assert.equal(terminalName("first", "implementer", "/one"), `first-${suffix("/one", "first")}-implementer`);
  assert.equal(terminalName(long, "implementer", "/one"), `a-very-long-w-${suffix("/one", long)}-implementer`);
  assert.notEqual(terminalName("first", "implementer", "/one"), terminalName("first", "implementer", "/two"));
  assert.ok(terminalName("a".repeat(20), "implementer", "/one").length <= 32);
});

test("a role that leaves no room for a slug stands alone", () => {
  assert.equal(terminalName(long, "x".repeat(31)), "x".repeat(31));
});
