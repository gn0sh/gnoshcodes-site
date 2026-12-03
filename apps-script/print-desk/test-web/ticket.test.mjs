import { test } from "node:test";
import assert from "node:assert/strict";
import { deskModule } from "./fixtures/desk.mjs";
import { fakeDoc } from "./fixtures/fake-dom.mjs";
import { ticketPrinting, KEY } from "./fixtures/contract.mjs";

const t = await deskModule("js/ticket.js");
const render = (over = {}) => t.renderTicket(Object.assign(structuredClone(ticketPrinting), over), fakeDoc);

test("filament row text is exactly the AC-10 string", () => {
  assert.equal(t.FILAMENT_TEXT, "for educational purposes only - gnoshcodes doesn't charge for 3D prints");
  const rows = render().findAll((n) => n.hasAttribute("data-filament-row"));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].textContent, "for educational purposes only - gnoshcodes doesn't charge for 3D prints");
  assert.match(render().textContent, /\$1\.40 \(45 g PETG\)/);
});

test("no filament cost → no filament row", () => {
  for (const v of [null, ""]) {
    const root = render({ filamentCost: v });
    assert.equal(root.findAll((n) => n.hasAttribute("data-filament-row")).length, 0);
    assert.doesNotMatch(root.textContent, /educational purposes/);
  }
});

test("fragment parser follows §10 and rejects everything else", () => {
  assert.deepEqual(t.parseFragment("#1101." + KEY), { ticket: 1101, key: KEY });
  assert.deepEqual(t.parseFragment("1234567." + KEY), { ticket: 1234567, key: KEY });
  for (const bad of ["", "#", "#1101", "#1101." + KEY.slice(1), "#1101." + KEY + "x", "#100." + KEY,
    "#12345678." + KEY, "#1101." + KEY.slice(0, 21) + "=", "#abcd." + KEY, " #1101." + KEY, null, undefined]) {
    assert.equal(t.parseFragment(bad), null, String(bad));
  }
});

test("stepper: main path with done/current/todo; side states show no current step", () => {
  const m = t.stepperModel("printing");
  assert.deepEqual(m.steps.map((s) => s.state), ["done", "done", "done", "current", "todo", "todo"]);
  assert.equal(m.side, null);
  assert.equal(t.stepperModel("done").steps[5].state, "done-current");
  for (const side of ["waiting", "cancelled"]) {
    const s = t.stepperModel(side);
    assert.equal(s.side, side);
    assert.ok(s.steps.every((x) => x.state === "todo"));
  }
  assert.equal(t.stepperModel("weird").status, "reviewing");
});

test("rendered stepper marks the current step for screen readers; side state shown", () => {
  const cur = render().findAll((n) => n.getAttribute("aria-current") === "step");
  assert.equal(cur.length, 1);
  assert.match(cur[0].textContent, /Printing now/);
  assert.match(render({ status: "waiting" }).textContent, /Waiting on you/);
  assert.match(render({ status: "cancelled" }).textContent, /closed/);
});

test("Ready banner only when ready, with the pickup note", () => {
  assert.equal(render().byClass("ready-banner").length, 0);
  const r = render({ status: "ready", readyNote: "Porch box, after 5pm" });
  assert.equal(r.byClass("ready-banner").length, 1);
  assert.equal(r.byClass("ready-note")[0].textContent, "Porch box, after 5pm");
});

test("files listed by name, or 'files removed' after purge; no upload control anywhere", () => {
  const r = render();
  assert.match(r.textContent, /clip\.stl/);
  assert.match(r.textContent, /photo 1\.jpg/);
  assert.equal(r.byTag("input").length, 0);
  const p = render({ files: [], filesRemoved: true });
  assert.equal(p.byClass("files-removed")[0].textContent, "files removed");
});

test("thread: oldest first, only requester and desk, masked email shown, never the full email", () => {
  const r = render({ messages: [...ticketPrinting.messages, { id: "n", author: "note", body: "PRIVATE", at: "2026-12-05T00:00:00Z" }] });
  const msgs = r.byClass("msg");
  assert.equal(msgs.length, 2);
  assert.match(msgs[0].textContent, /^You/);
  assert.match(msgs[1].textContent, /^Print desk/);
  assert.doesNotMatch(r.textContent, /PRIVATE/);
  assert.match(r.textContent, /p\*\*\*@example\.com/);
});

test("hostile text is rendered as text (fake DOM throws on innerHTML)", () => {
  const evil = '<img src=x onerror=alert(1)>';
  const r = render({ title: evil, notes: evil, messages: [{ id: "e", author: "desk", body: evil, at: "x" }] });
  assert.ok(r.textContent.includes(evil));
  assert.equal(r.byTag("img").length, 0);
});

test("links only when https, with noopener noreferrer nofollow", () => {
  const a = render().byTag("a");
  assert.equal(a.length, 1);
  assert.equal(a[0].getAttribute("href"), "https://www.printables.com/model/1");
  assert.equal(a[0].getAttribute("rel"), "noopener noreferrer nofollow");
  for (const bad of ["javascript:alert(1)", "http://x.com", "data:text/html,hi"]) {
    const r = render({ modelLink: bad });
    assert.equal(r.byTag("a").length, 0, bad);
  }
});

test("desk messages are cut at 2,000 characters on the page (backstop; §6 S1 item 6)", () => {
  const r = render({ messages: [{ id: "l", author: "desk", body: "y".repeat(6000), at: "x" }] });
  assert.equal(r.byClass("msg-body")[0].textContent.length, 2001);
});

test("null readyNote and filamentCost: banner without a note, no filament row", () => {
  const r = render({ status: "ready", readyNote: null, filamentCost: null });
  assert.equal(r.byClass("ready-banner").length, 1);
  assert.equal(r.byClass("ready-note").length, 0);
  assert.equal(r.findAll((n) => n.hasAttribute("data-filament-row")).length, 0);
});

test("TICKET_CLOSED is still handled (no longer produced in v1)", async () => {
  const { readFile } = await import("node:fs/promises");
  const { DESK_DIR } = await import("./fixtures/desk.mjs");
  assert.match(await readFile(DESK_DIR + "/js/ticket.js", "utf8"), /code === "TICKET_CLOSED"/);
});

test("reply errors per §6.2", () => {
  assert.match(t.replyErrorText({ code: "RATE_LIMITED", scope: "ticket" }), /this ticket/);
  assert.match(t.replyErrorText({ code: "RATE_LIMITED", scope: "day" }), /Too many replies today/);
  assert.match(t.replyErrorText({ code: "VALIDATION" }), /2,000/);
  assert.equal(t.NOT_FOUND_TEXT, "We couldn't find that ticket. Check the link.");
});

test("clientMsgId is a v4 UUID", () => {
  assert.match(t.newMsgId(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
