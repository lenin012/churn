// Just enough DOM for Preact to render into, so that tests can see which nodes and listeners it makes.
export class Node {
  childNodes: Node[] = [];
  parentNode: Node | null = null;
  attributes: Record<string, string> = {};
  listeners: Record<string, (event: unknown) => void> = {};
  style = {};
  localName?: string;
  data: string;
  nodeType: number;

  constructor(localName?: string, data = "") {
    this.localName = localName;
    this.data = data;
    this.nodeType = localName ? 1 : 3;
  }
  get ownerDocument() {
    return fakeDocument;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get nextSibling() {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  insertBefore(child: Node, before: Node | null) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(at, 0, child);
  }
  removeChild(child: Node) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
  }
  remove() {
    this.parentNode?.removeChild(this);
  }
  setAttribute(name: string, value: unknown) {
    this.attributes[name] = String(value);
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
  }
  addEventListener(name: string, listener: (event: unknown) => void) {
    this.listeners[name] = listener;
  }
  removeEventListener(name: string) {
    delete this.listeners[name];
  }

  get text(): string {
    return this.localName ? this.childNodes.map((child) => child.text).join("") : this.data;
  }
  all(): Node[] {
    return [this, ...this.childNodes.flatMap((child) => child.all())];
  }
  fire(name: string, event: Record<string, unknown> = {}) {
    this.listeners[name]!.call(this, { type: name, currentTarget: this, preventDefault() {}, ...event });
  }
}

const fakeDocument = {
  createElementNS: (_namespace: string, name: string) => new Node(name),
  createTextNode: (data: string) => new Node(undefined, data),
};

export const container = () => new Node("body") as Node & Element;
