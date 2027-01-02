// AI ideas on the two pages (§18.1, §18.5): the offer on the form, the pictures, every state's words, and no way around the check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DESK_DIR, deskModule } from "./fixtures/desk.mjs";
import { fakeDoc } from "./fixtures/fake-dom.mjs";
import { ticketPrinting, unlockOk } from "./fixtures/contract.mjs";

const load = (n) => JSON.parse(readFileSync(new URL(`../test/fixtures/proofs/${n}.json`, import.meta.url), "utf8")).proofs;
const t = await deskModule("js/ticket.js");
const pr = await deskModule("js/proofs.js");
const v = await deskModule("js/validate.js");
const sub = await deskModule("js/submit.js");
const gate = await deskModule("js/gate.js");
const fonts = await deskModule("js/fonts.js");
const html = readFileSync(path.join(DESK_DIR, "index.html"), "utf8");

const set = (round, name) => ({ round, ideas: load(name).map((p, i) => ({ id: `${round}.${i + 1}`, name: p.name, note: p.note, size: "76 x 69", svg: p.svg })) });
const model = (over = {}) => ({ state: "waiting", kind: "sticker", round: 1, changesLeft: 3, pick: null, canPick: (over.state || "waiting") === "waiting", closed: false, sets: [set(1, "1-sticker")], ...over });
const draw = (over) => pr.renderProofs(model(over), fakeDoc, fonts);
const acts = (root) => root.findAll((n) => n.getAttribute("data-act")).map((n) => n.getAttribute("data-act"));
const decode = (url) => Buffer.from(url.split("base64,")[1], "base64").toString("utf8");

test("the form offers ideas, hidden until the desk says it can, and says what the AI gets", () => {
  assert.match(html, /<div id="g-ideas" class="field ideas-ask" hidden>/);
  assert.match(html, /id="f-ideas" name="ideas" value="yes" checked aria-describedby="h-ideas"/);
  const hint = /id="h-ideas">([^<]*)</.exec(html)[1];
  // S2: exactly what the service reads (proofs.gs proofRequestText_), what it doesn't get, and no promise about how long it keeps it.
  assert.match(hint, /Claude, an AI service from Anthropic[^]*title, size, colors, color note, description and changes/);
  assert.match(hint, /We don't send it your name, email or photos, so please don't type private details here\./);
  assert.doesNotMatch(hint, /\d+ days/);
  const form = draw().byClass("change")[0].textContent;
  assert.match(form, /please leave out private details/);
  const keep = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, x) => m.set(k, x), removeItem: (k) => m.delete(k) }; };
  const a = keep(), b = keep();
  assert.equal(gate.saveSession(unlockOk.data, { storage: a, now: 0 }).ideas, false);
  assert.equal(gate.saveSession({ ...unlockOk.data, ideas: true }, { storage: b, now: 0 }).ideas, true);
  assert.equal(gate.loadSession({ storage: b, now: 1 }).ideas, true);
});

test("with ideas a new print needs a description instead of a model; without them nothing changed", () => {
  const req = v.normalizeRequest({ kind: "new print", title: "Hook", colors: ["any"], quantity: "1", notes: "", name: "Pat", email: "pat@example.com" });
  assert.deepEqual(v.validateRequest(req, { today: "2027-01-02" }).fields, { modelLink: "required" });
  assert.deepEqual(v.validateRequest(req, { today: "2027-01-02", ideas: true }).fields, { notes: "required" });
  assert.deepEqual(v.validateRequest({ ...req, notes: "An octopus" }, { today: "2027-01-02", ideas: true }).fields, {});
  assert.match(v.messageFor("notes", "required"), /Describe what you want/);
});

test("the sent screen says ideas are coming, also after a reload", () => {
  const data = { ticket: 1101, url: "https://x/t#1", emailed: true };
  const loc = new URL("https://x/desk/index.html");
  assert.doesNotMatch(sub.renderSuccess(data, "p@x.com", fakeDoc, loc).textContent, /drawing three ideas/);
  assert.match(sub.renderSuccess({ ...data, ideas: true }, "p@x.com", fakeDoc, loc).textContent, /drawing three ideas/);
  const m = new Map(), st = { getItem: (k) => m.get(k) ?? null, setItem: (k, x) => m.set(k, x) };
  sub.saveDone({ ...data, ideas: true }, "p@x.com", "s", st);
  assert.equal(sub.loadDone(st).ideas, true);
});

test("every real drawing becomes an image address, with only the fonts it uses built in", () => {
  for (const [name, kind] of [["1-sticker", "sticker"], ["2-vinyl", "flat"], ["3-ironon", "flat"], ["4-print", "sketch"], ["6-change", "sticker"]]) {
    for (const p of load(name)) {
      const url = pr.pictureUrl(p.svg, kind, fonts);
      assert.match(url, /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/, p.name);
      const svg = decode(url);
      assert.match(svg, /^<svg[^>]*\sxmlns=["']http:\/\/www\.w3\.org\/2000\/svg["'][^>]*>/);
      for (const f of Object.keys(fonts.PROOF_FONTS)) assert.equal(svg.includes(`@font-face{font-family:"${f}"`), p.svg.includes(f), `${p.name} ${f}`);
    }
  }
  assert.ok(pr.pictureUrl(load("1-sticker")[0].svg, "sticker", null), "without the fonts it still shows");
  assert.ok(decode(pr.pictureUrl('<svg viewBox="0 0 50 50"><text x="1" y="9" font-family="Desk Round">Café</text></svg>', "flat", fonts)).includes("Café"));
});

test("a drawing that fails the check is never shown and can't be picked", () => {
  const sets = [set(1, "1-sticker")];
  sets[0].ideas[1].svg = sets[0].ideas[1].svg.replace("</svg>", "<script>alert(1)</script></svg>");
  sets[0].ideas[2].svg = "";
  const root = draw({ sets });
  assert.equal(root.byTag("img").length, 1);
  assert.equal(root.byClass("idea-missing").length, 2);
  assert.equal(acts(root).filter((a) => a === "ask-pick").length, 1);
});

test("waiting: three pictures with words for screen readers, rounds left, and a second click before anything is ordered", () => {
  const root = draw();
  const alts = root.byTag("img").map((n) => n.getAttribute("alt"));
  assert.match(alts[1], /^Idea 2: Words On Spines\. /);
  assert.match(root.textContent, /You have 3 rounds of changes left/);
  assert.match(draw({ round: 3, changesLeft: 1 }).textContent, /You have 1 round of changes left/);
  const yes = root.findAll((n) => n.getAttribute("data-act") === "pick");
  assert.equal(yes.length, 3);
  assert.ok(root.byClass("sure").every((n) => n.hidden), 'the "Yes" buttons start hidden');
  assert.deepEqual(root.findAll((n) => n.getAttribute("data-act") === "ask-pick").map((n) => n.getAttribute("aria-label"))[0], "Make this one: Round Shelf Badge");
  const radios = root.findAll((n) => n.getAttribute("name") === "base");
  assert.deepEqual(radios.map((n) => n.getAttribute("value")), ["1.1", "1.2", "1.3"]);
  for (const r of radios) assert.equal(root.findAll((n) => n.getAttribute("for") === r.getAttribute("id")).length, 1, "every choice has its label");
  assert.equal(root.findAll((n) => n.getAttribute("for") === "f-change").length, 1);
});

test("later rounds show the newest first and keep the earlier ones; after round 3 the change button is gone", () => {
  const sets = [set(1, "1-sticker"), set(2, "6-change")];
  const root = draw({ round: 2, changesLeft: 2, sets });
  assert.match(root.byTag("img")[0].getAttribute("alt"), /Mug By The Stack/);
  assert.match(root.byTag("summary")[0].textContent, /Earlier ideas \(3\)/);
  assert.equal(acts(root).filter((a) => a === "ask-pick").length, 6, "an earlier one can still be picked");
  assert.ok(acts(root).includes("open-change"));
  const last = draw({ round: 4, changesLeft: 0, sets });
  assert.ok(!acts(last).includes("open-change"));
  assert.match(last.textContent, /These are the last ideas/);
  assert.ok(acts(last).includes("ask-person"));
});

test("drawing, approved and person: the right words and only the buttons that still mean something", () => {
  const first = draw({ state: "drawing", sets: [] });
  assert.match(first.textContent, /We're drawing three ideas/);
  assert.deepEqual(acts(first), ["ask-person", "person", "not-yet"]);
  assert.match(draw({ state: "drawing", round: 2, changesLeft: 2 }).textContent, /working on your change/);
  const done = draw({ state: "approved", pick: "1.2" });
  assert.equal(done.byTag("img").length, 1);
  assert.match(done.textContent, /in line to be made/);
  assert.deepEqual(acts(done), []);
  const sketch = pr.renderProofs(model({ state: "approved", kind: "sketch", pick: "1.1", sets: [set(1, "4-print")] }), fakeDoc, fonts);
  assert.match(sketch.textContent, /Brian will turn this sketch into a real part/);
  assert.match(pr.renderProofs(model({ kind: "sketch", sets: [set(1, "4-print")] }), fakeDoc, fonts).textContent, /These are sketches/);
  const person = draw({ state: "person" });
  assert.match(person.textContent, /Brian is taking it from here/);
  assert.deepEqual(acts(person), []);
});

test("a ticket without ideas looks exactly as before; odd answers are ignored", () => {
  for (const proofs of [undefined, null, "x", {}, { state: "toString" }]) {
    const root = t.renderTicket({ ...structuredClone(ticketPrinting), proofs }, fakeDoc, fonts);
    assert.equal(root.byClass("proofs").length, 0);
  }
  const root = t.renderTicket({ ...structuredClone(ticketPrinting), proofs: model() }, fakeDoc, fonts);
  assert.equal(root.byClass("proofs").length, 1);
  const text = root.textContent;
  assert.ok(text.indexOf("Your ideas are here") < text.indexOf("Status:"), "the thing to do comes first");
});

test("CR3: a closed ticket has no buttons; a click that did nothing says so", () => {
  for (const state of ["waiting", "drawing", "person"]) {
    const root = draw({ state, closed: true, canPick: false });
    assert.deepEqual(acts(root), [], state);
    assert.match(root.textContent, /This request is closed\./);
  }
  const done = draw({ state: "approved", closed: true, pick: "1.2" });
  assert.match(done.textContent, /This is the one you picked/);
  assert.doesNotMatch(done.textContent, /in line to be made/);
  assert.match(t.notAppliedText(false), /wasn't sent[^]*how it is now\.$/);
  assert.match(t.notAppliedText(true), /Your words are in the reply box/);
  for (const state of ["waiting", "approved"]) assert.equal(draw({ state }).findAll((n) => n.getAttribute("id") === "proofs-error").length, 1, state);
});

test("when a change failed on our side, earlier ideas can still be picked, and nothing else", () => {
  const root = draw({ state: "person", canPick: true, round: 2, changesLeft: 2 });
  assert.match(root.textContent, /We couldn't draw that change, so Brian is taking it from here\. You can still pick any of the ideas below\./);
  assert.equal(acts(root).filter((a) => a === "ask-pick").length, 3);
  assert.ok(!acts(root).includes("open-change") && !acts(root).includes("ask-person"));
});

test("CR8: waiting without pictures says so and still offers Brian", () => {
  const root = draw({ sets: [], canPick: false });
  assert.match(root.textContent, /The pictures can't be shown right now/);
  assert.deepEqual(acts(root), ["ask-person", "person", "not-yet"]);
});

test("CR11: the hidden hint for ideas is not read aloud on an ordinary form", () => {
  assert.match(html, /<textarea id="f-notes"[^>]*aria-describedby="e-notes"/);
});

test("errors from the idea buttons have words", () => {
  const e = (fields) => t.proofErrorText({ code: "VALIDATION", fields });
  assert.match(e({ body: "too_long" }), /1,000 characters/);
  assert.match(e({ body: "required" }), /what should change/);
  assert.match(e({ pick: "invalid" }), /closest/);
  assert.match(e({ clientMsgId: "invalid" }), /Something went wrong/);
  assert.match(t.proofErrorText({ code: "NETWORK", message: "offline" }), /offline/);
});
