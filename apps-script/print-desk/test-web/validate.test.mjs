import { test } from "node:test";
import assert from "node:assert/strict";
import { deskModule } from "./fixtures/desk.mjs";

const v = await deskModule("js/validate.js");
const TODAY = "2026-12-03";

const good = () => ({
  kind: "new print",
  title: "Dishwasher rack clip",
  modelLink: "https://www.printables.com/model/1",
  colors: ["white"],
  colorNote: "",
  quantity: "2",
  size: "as designed",
  needBy: "2026-12-20",
  notes: "",
  name: "Pat",
  email: "pat@example.com",
});
const check = (over = {}, ctx = {}) =>
  v.validateRequest(v.normalizeRequest(Object.assign(good(), over)), Object.assign({ today: TODAY }, ctx));

test("a complete request passes", () => {
  assert.deepEqual(check(), { ok: true, fields: {} });
});

test("normalizeRequest cleans per §6.3: NFC, control chars except \\n, trim, quantity as number", () => {
  const r = v.normalizeRequest(Object.assign(good(), { title: "  Café\u0007 ", notes: "a\r\nb\tc\u0085", quantity: " 3 " }));
  assert.equal(r.title, "Café");
  assert.equal(r.notes, "a\nbc");
  assert.equal(r.quantity, 3);
});

test("Unicode format characters (\\p{Cf}) are stripped: zero-width and bidi controls", () => {
  const r = v.normalizeRequest(Object.assign(good(), { title: "a\u200Bb\u202Ec\u2066d\uFEFF", name: "\u200DPat" }));
  assert.equal(r.title, "abcd");
  assert.equal(r.name, "Pat");
  assert.equal(check({ title: "\u200B\u200B" }).fields.title, "required");
});

test("required fields: kind, title, name, email", () => {
  const r = check({ kind: "", title: "  ", name: "", email: "" });
  assert.equal(r.fields.kind, "required");
  assert.equal(r.fields.title, "required");
  assert.equal(r.fields.name, "required");
  assert.equal(r.fields.email, "required");
});

test("kind must be one of the four", () => {
  assert.equal(check({ kind: "repair" }).fields.kind, "invalid");
  for (const k of v.KINDS) assert.equal(check({ kind: k }).fields.kind, undefined);
});

test("length limits match §6.3 exactly (limit ok, limit+1 too_long)", () => {
  const cases = { title: 120, colorNote: 200, size: 100, notes: 2000, name: 80 };
  for (const [f, n] of Object.entries(cases)) {
    assert.equal(check({ [f]: "x".repeat(n) }).fields[f], undefined, f + " at limit");
    assert.equal(check({ [f]: "x".repeat(n + 1) }).fields[f], "too_long", f + " over limit");
  }
  const link = "https://e.com/" + "a".repeat(500 - 14);
  assert.equal(link.length, 500);
  assert.equal(check({ modelLink: link }).fields.modelLink, undefined);
  assert.equal(check({ modelLink: link + "a" }).fields.modelLink, "too_long");
});

test("modelLink must be https", () => {
  assert.equal(check({ modelLink: "http://e.com/x" }).fields.modelLink, "invalid");
  assert.equal(check({ modelLink: "javascript:alert(1)" }).fields.modelLink, "invalid");
  assert.equal(check({ modelLink: "not a url" }).fields.modelLink, "invalid");
});

test("new print needs a model link or a model upload; other kinds don't", () => {
  assert.equal(check({ modelLink: "" }).fields.modelLink, "required");
  assert.equal(check({ modelLink: "" }, { modelUploads: 1 }).ok, true);
  assert.equal(check({ kind: "fix", modelLink: "" }).ok, true);
});

test("at most 1 model and 3 photos", () => {
  assert.equal(check({}, { modelUploads: 2 }).fields.model, "out_of_range");
  assert.equal(check({}, { photoUploads: 3 }).ok, true);
  assert.equal(check({}, { photoUploads: 4 }).fields.photos, "out_of_range");
});

test("colors: 1-6 from the palette, or exactly any", () => {
  assert.equal(check({ colors: [] }).fields.colors, "required");
  assert.equal(check({ colors: ["any"] }).ok, true);
  assert.equal(check({ colors: ["any", "red"] }).fields.colors, "invalid");
  assert.equal(check({ colors: ["chartreuse"] }).fields.colors, "invalid");
  assert.equal(check({ colors: ["red", "red"] }).fields.colors, "invalid");
  assert.equal(check({ colors: v.PALETTE_NAMES.slice(0, 6) }).ok, true);
  assert.equal(check({ colors: v.PALETTE_NAMES.slice(0, 7) }).fields.colors, "out_of_range");
});

test("palette matches §5.3", () => {
  assert.deepEqual(
    v.PALETTE_NAMES,
    "black white gray silver red orange yellow green blue purple pink brown gold clear".split(" "),
  );
});

test("quantity: integer 1-20", () => {
  assert.equal(check({ quantity: "" }).fields.quantity, "required");
  assert.equal(check({ quantity: "abc" }).fields.quantity, "invalid");
  assert.equal(check({ quantity: "1.5" }).fields.quantity, "invalid");
  assert.equal(check({ quantity: "0" }).fields.quantity, "out_of_range");
  assert.equal(check({ quantity: "21" }).fields.quantity, "out_of_range");
  assert.equal(check({ quantity: "1" }).ok, true);
  assert.equal(check({ quantity: "20" }).ok, true);
});

test("needBy: optional, real date, today to today+365", () => {
  assert.equal(check({ needBy: "" }).ok, true);
  assert.equal(check({ needBy: TODAY }).ok, true);
  assert.equal(check({ needBy: "2026-12-02" }).fields.needBy, "out_of_range");
  assert.equal(check({ needBy: "2027-12-03" }).ok, true);
  assert.equal(check({ needBy: "2027-12-04" }).fields.needBy, "out_of_range");
  assert.equal(check({ needBy: "2027-02-30" }).fields.needBy, "invalid");
  assert.equal(check({ needBy: "12/20/2026" }).fields.needBy, "invalid");
});

test("email: pattern, length, no CR/LF", () => {
  assert.equal(check({ email: "pat@example" }).fields.email, "invalid");
  assert.equal(check({ email: "pat @example.com" }).fields.email, "invalid");
  assert.equal(check({ email: "pat@example.com\nbcc@x.com" }).fields.email, "invalid");
  // §6.3 after S1: ASCII local part and domain, TLD of 2+ letters
  assert.equal(check({ email: "pat.o'neil@example.com" }).fields.email, "invalid");
  assert.equal(check({ email: "påt@example.com" }).fields.email, "invalid");
  assert.equal(check({ email: "pat@exämple.com" }).fields.email, "invalid");
  assert.equal(check({ email: "pat@example.c" }).fields.email, "invalid");
  assert.equal(check({ email: "pat@example.123" }).fields.email, "invalid");
  assert.equal(check({ email: "\"pat\"@example.com" }).fields.email, "invalid");
  for (const ok of ["pat@example.com", "Pat.Smith+print@mail.example.co.uk", "p_a-t%1@ex-ample.org"]) {
    assert.equal(check({ email: ok }).fields.email, undefined, ok);
  }
  const long = "a".repeat(243) + "@example.com";
  assert.equal(long.length, 255);
  assert.equal(check({ email: long }).fields.email, "too_long");
});

test("todayInChicago uses the script time zone", () => {
  // 03:00 UTC on Dec 4 is still Dec 3 in Chicago (UTC-6).
  assert.equal(v.todayInChicago(new Date("2026-12-04T03:00:00Z")), "2026-12-03");
  assert.equal(v.todayInChicago(new Date("2026-12-04T07:00:00Z")), "2026-12-04");
});

test("validateReply: required, ≤ 2000 after cleaning", () => {
  assert.equal(v.validateReply("   ").reason, "required");
  assert.equal(v.validateReply("x".repeat(2000)).ok, true);
  assert.equal(v.validateReply("x".repeat(2001)).reason, "too_long");
});

test("every field/reason pair has words; unknown ones fall back", () => {
  for (const r of v.REASONS) assert.ok(v.messageFor("whatever", r).length > 0);
  assert.match(v.messageFor("email", "invalid"), /name@example\.com/);
  assert.ok(v.messageFor("title", "bogus").length > 0);
});
