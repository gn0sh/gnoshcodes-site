// Stickers and vinyl (Jan 2027): they travel as "other", so the server needs no change.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const site = new URL("../../../", import.meta.url);
const desk = new URL(readdirSync(site).find((n) => n.startsWith("desk-")) + "/", site);
const v = await import(new URL("js/validate.js", desk));
const f = await import(new URL("js/form.js", desk));
const html = readFileSync(new URL("index.html", desk), "utf8");
const server = readFileSync(new URL("../src/00_config.gs", import.meta.url), "utf8");

const base = { kind: "cut", craft: "vinyl", surface: " mug ", title: " Snail ", modelLink: "", colors: ["blue"], colorNote: "", quantity: "2", size: "2 inches", needBy: "", notes: "Say hi", name: "Ann", email: "ann@example.com" };
const ready = (raw) => v.normalizeRequest(v.forServer(raw));

test("a sticker request becomes one the server already takes, with no model file", () => {
  const req = ready(base);
  assert.deepEqual([req.kind, req.title, req.notes], ["other", "Vinyl decal: Snail", "Goes on: mug\nSay hi"]);
  assert.equal("craft" in req || "surface" in req, false);
  assert.deepEqual(v.validateRequest(req, { today: "2027-01-02" }), { ok: true, fields: {} });
  const kinds = /const KINDS = \[([^\]]*)\]/.exec(server)[1];
  assert.ok(kinds.includes("'other'") && !kinds.includes("'cut'"));
});

test("an empty title is still asked for, and too much text is still caught", () => {
  assert.equal(v.validateRequest(ready({ ...base, title: "  " })).fields.title, "required");
  assert.equal(v.validateRequest(ready({ ...base, title: "x".repeat(120) })).fields.title, "too_long");
  assert.equal(v.validateRequest(ready({ ...base, notes: "x".repeat(2000) })).fields.notes, "too_long");
});

test("odd or missing choices fall back, and other kinds pass through untouched", () => {
  assert.equal(ready({ ...base, craft: "constructor" }).title, "Sticker or vinyl: Snail");
  assert.equal(ready({ ...base, craft: "", surface: "", notes: "" }).notes, "");
  const print = ready({ ...base, kind: "new print" });
  assert.deepEqual([print.kind, print.title, print.notes], ["new print", "Snail", "Say hi"]);
  assert.equal(v.validateRequest(print).fields.modelLink, "required");
});

test("a ticket says what it is", () => {
  for (const c of Object.values(v.CRAFTS)) assert.equal(v.kindLabel("other", c + ": Snail"), "Stickers or vinyl");
  assert.equal(v.kindLabel("other", "Can you print this?"), "Just a question");
  assert.equal(v.kindLabel("new print", "Sticker: Snail"), "A new 3D print");
  assert.equal(v.kindLabel("toString", ""), "toString");
});

test("the page has every choice, and its first words match the ones it goes back to", () => {
  assert.match(html, /name="kind" value="cut"/);
  for (const c of Object.keys(v.CRAFTS)) assert.match(html, new RegExp(`name="craft" value="${c}"`));
  assert.match(html, /<div id="g-cut" hidden>/);
  for (const [id, [first]] of Object.entries(f.WORDS)) {
    const text = new RegExp(`id="${id}"[^>]*>([^<]*)<`).exec(html);
    assert.ok(text, id);
    assert.equal(text[1], first, id);
  }
});
