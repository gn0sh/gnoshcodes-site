// A tiny DOM stand-in, enough for the render functions. Reading or setting innerHTML/outerHTML throws, so a test
// fails if rendering ever stops using textContent.
class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this._text = "";
    this.hidden = false;
  }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  hasAttribute(k) { return this.attributes.has(k); }
  removeAttribute(k) { this.attributes.delete(k); }
  append(...ns) {
    for (const n of ns) {
      if (!(n instanceof FakeNode)) throw new Error("only nodes may be appended");
      this.children.push(n);
    }
  }
  appendChild(n) { this.append(n); return n; }
  set textContent(v) { this.children = []; this._text = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set innerHTML(_) { throw new Error("innerHTML used"); }
  get innerHTML() { throw new Error("innerHTML used"); }
  set outerHTML(_) { throw new Error("outerHTML used"); }
  insertAdjacentHTML() { throw new Error("insertAdjacentHTML used"); }
  get className() { return this.getAttribute("class") || ""; }
  *walk() { yield this; for (const c of this.children) yield* c.walk(); }
  findAll(pred) { return [...this.walk()].filter(pred); }
  byClass(c) { return this.findAll((n) => n.className.split(" ").includes(c)); }
  byTag(t) { return this.findAll((n) => n.tagName === t.toUpperCase()); }
}
export const fakeDoc = { createElement: (t) => new FakeNode(t) };
