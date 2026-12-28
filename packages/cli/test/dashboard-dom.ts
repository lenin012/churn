// Runs the shipped dashboard.js in a DOM that has only what the script uses.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

export class Node {
  tag: string;
  className = "";
  hidden = false;
  children: (Node | string)[] = [];
  attributes = new Map<string, string>();
  constructor(tag: string) {
    this.tag = tag;
  }
  get textContent(): string {
    return this.children.map((child) => (typeof child === "string" ? child : child.textContent)).join("");
  }
  set textContent(value: string) {
    this.children = [String(value)];
  }
  set innerHTML(_: string) {
    throw new Error("innerHTML was set");
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  addEventListener() {}
  append(...children: (Node | string)[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: Node[]) {
    this.children = children;
  }
  all(match: (node: Node) => boolean): Node[] {
    return this.children.flatMap((child) =>
      typeof child === "string" ? [] : [...(match(child) ? [child] : []), ...child.all(match)]);
  }
  tags(tag: string) {
    return this.all((node) => node.tag === tag);
  }
  querySelectorAll() {
    return this.all((node) => node.attributes.has("data-age"));
  }
}

/** Runs the script at the time `now` until its first refresh has ended. */
export async function show(snapshot: object, now: number) {
  const floor = new Node("main");
  const stale = new Node("p");
  const clock = { now };
  const next = Promise.withResolvers<() => Promise<void>>();
  runInNewContext(readFileSync(new URL("../assets/dashboard/dashboard.js", import.meta.url), "utf8"), {
    document: {
      body: { dataset: { page: "floor" } },
      hidden: false,
      createElement: (tag: string) => new Node(tag),
      getElementById: (id: string) => (id === "floor" ? floor : stale),
      querySelector: () => ({ querySelectorAll: () => [], querySelector: () => ({ before() {} }) }),
      addEventListener() {},
    },
    Date: class extends Date {
      static now() {
        return clock.now;
      }
    },
    AbortController,
    fetch: async () => ({ ok: true, status: 200, json: async () => structuredClone(snapshot) }),
    setTimeout: next.resolve,
    clearTimeout() {},
  });
  const again = await next.promise;
  assert.equal(stale.textContent, "");
  return { floor, clock, again };
}
