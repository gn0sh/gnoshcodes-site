import { test } from "node:test";
import assert from "node:assert/strict";
import { deskModule } from "./fixtures/desk.mjs";
import { fakeDoc } from "./fixtures/fake-dom.mjs";
import { FakeUploadServer, fakeBlob, toBase64 } from "./fixtures/upload-server.mjs";

const sub = await deskModule("js/submit.js");
const up = await deskModule("js/upload.js");

const req = { kind: "fix", title: "Clip", modelLink: "", colors: ["any"], colorNote: "", quantity: 1, size: "", needBy: "", notes: "", name: "Pat", email: "pat@example.com" };
const T0 = 1_000_000;
const session = (id = "s1") => ({ session: id, unlockedAt: T0 });
const uploadImpl = (o) => up.uploadFile({ ...o, toBase64, sleep: async () => {} });

function run(srv, files, extra = {}) {
  const waits = [];
  const p = sub.sendRequest({
    req, session: session(), hp: "", files, callImpl: srv.call, uploadImpl,
    sleep: async (ms) => waits.push(ms), now: () => T0 + 20000, ...extra,
  });
  return p.then((r) => ({ r, waits }));
}

test("uploads every file, then submits their ids with the request", async () => {
  const srv = new FakeUploadServer();
  const files = [{ role: "model", blob: fakeBlob(5000), name: "a.stl" }, { role: "photo", blob: fakeBlob(300), name: "p.jpg" }];
  const { r } = await run(srv, files);
  assert.equal(r.ok, true);
  assert.equal(r.data.ticket, 1101);
  const s = srv.calls.find((c) => c.action === "submit").fields;
  assert.deepEqual(s.uploads, files.map((f) => f.uploadId));
  assert.deepEqual(s.request, req);
  assert.equal(s.hp, "");
});

test("replay-safe: Send again after a lost answer gets the same ticket, files not re-uploaded", async () => {
  const srv = new FakeUploadServer();
  const files = [{ role: "model", blob: fakeBlob(100), name: "a.stl" }];
  const first = await run(srv, files);
  // pretend the answer was lost: the page shows an error and the person presses Send again
  const second = await run(srv, files);
  assert.equal(second.r.data.ticket, first.r.data.ticket);
  assert.equal(second.r.data.replayed, true);
  assert.equal(srv.count("upload.start"), 1);
});

test("waits out the 15 s minimum fill time before submit", async () => {
  const srv = new FakeUploadServer();
  const { r, waits } = await run(srv, [], { now: () => T0 + 4000 });
  assert.equal(r.ok, true);
  assert.deepEqual(waits, [11000]);
  assert.deepEqual((await run(new FakeUploadServer(), [])).waits, []);
});

test("UPLOAD_INCOMPLETE: re-uploads the listed files once, then submits", async () => {
  const srv = new FakeUploadServer();
  const files = [{ role: "photo", blob: fakeBlob(100), name: "p.jpg" }];
  srv.submitErrors.push({ ok: false, error: { code: "UPLOAD_INCOMPLETE", message: "", uploadIds: ["x"] } });
  // an id we don't hold: nothing to resend, the second submit goes through
  const { r } = await run(srv, files);
  assert.equal(r.ok, true);
  const srv2 = new FakeUploadServer();
  const files2 = [{ role: "photo", blob: fakeBlob(100), name: "p.jpg" }];
  srv2.submitErrors.push({ ok: false, error: { code: "UPLOAD_INCOMPLETE", message: "", uploadIds: ["00000000000000000000000000000001"] } });
  const r2 = await run(srv2, files2);
  assert.equal(r2.r.ok, true);
  assert.equal(srv2.count("upload.start"), 2, "listed file sent again");
});

test("a new session (after re-PIN) uploads the files again under it", async () => {
  const srv = new FakeUploadServer();
  const files = [{ role: "model", blob: fakeBlob(100), name: "a.stl" }];
  srv.submitErrors.push({ ok: false, error: { code: "SESSION_EXPIRED", message: "" } });
  const { r } = await run(srv, files);
  assert.equal(r.error.code, "SESSION_EXPIRED");
  const r2 = await sub.sendRequest({ req, session: session("s2"), files, callImpl: srv.call, uploadImpl, sleep: async () => {}, now: () => T0 + 20000 });
  assert.equal(r2.ok, true);
  assert.equal(srv.count("upload.start"), 2);
  assert.equal(srv.upload(files[0].uploadId).session, "s2");
});

test("a file that can't be uploaded stops before submit, with words on that file", async () => {
  const srv = new FakeUploadServer();
  srv.startError = { code: "RATE_LIMITED", scope: "day" };
  const files = [{ role: "model", blob: fakeBlob(100), name: "a.stl" }];
  const { r } = await run(srv, files);
  assert.equal(r.error.code, "FILES");
  assert.equal(r.error.file, files[0]);
  assert.match(files[0].error, /can't take files today/);
  assert.equal(srv.count("submit"), 0);
});

test("chunk RATE_LIMITED day: day words on the file, nothing more sent, retry sends nothing, form state kept", async () => {
  const srv = new FakeUploadServer();
  let chunks = 0;
  const callImpl = async (action, fields) => {
    if (action === "upload.chunk" && ++chunks === 2) {
      srv.calls.push({ action, fields: { ...fields, data: "…" } });
      return { ok: false, error: { code: "RATE_LIMITED", message: "x", scope: "day" } };
    }
    return srv.call(action, fields);
  };
  const blob = fakeBlob(3 * 4194304);
  const files = [{ role: "model", blob, name: "a.stl" }, { role: "photo", blob: fakeBlob(300), name: "p.jpg" }];
  const { r } = await run(srv, files, { callImpl });
  assert.equal(r.error.code, "FILES");
  assert.match(files[0].error, /can't take files today/);
  assert.equal(files[0].resume, null);
  assert.equal(files[0].blob, blob, "file kept");
  const before = srv.calls.length;
  const { r: r2 } = await run(srv, files, { callImpl });
  assert.equal(r2.error.code, "FILES");
  assert.match(r2.error.message, /can't take files today/);
  assert.equal(srv.calls.length, before, "no start, chunk or submit on retry");
  assert.equal(srv.count("upload.start"), 1);
  assert.equal(srv.count("submit"), 0);
});

test("session errors during upload go back to the page (it re-asks the PIN)", async () => {
  const srv = new FakeUploadServer();
  srv.startError = { code: "SESSION_INVALID" };
  const { r } = await run(srv, [{ role: "photo", blob: fakeBlob(1), name: "p.jpg" }]);
  assert.equal(r.error.code, "SESSION_INVALID");
});

test("RATE_LIMITED scope words: email vs day vs unknown", () => {
  assert.match(sub.submitErrorText({ code: "RATE_LIMITED", scope: "email" }), /You already sent a request today with this email/);
  assert.match(sub.submitErrorText({ code: "RATE_LIMITED", scope: "day" }), /busy today/);
  assert.match(sub.submitErrorText({ code: "RATE_LIMITED", scope: "new-thing" }), /busy today/);
});

const LOC = { href: "https://gnoshcodes.com/desk-x/index.html" };

test("success screen: number, link, copy button, emailed / not emailed, keep private (AC-9)", () => {
  const data = { ticket: 1101, url: "https://gnoshcodes.com/desk-x/ticket.html#1101.AbCdEfGhIjKlMnOpQrSt_-", emailed: true };
  const root = sub.renderSuccess(data, "pat@example.com", fakeDoc, LOC);
  const text = root.textContent;
  assert.match(text, /ticket #1101/);
  assert.match(text, /emailed this link to pat@example\.com/);
  assert.match(text, /Keep this link private: anyone with it can see your ticket\./);
  assert.equal(root.findAll((n) => n.getAttribute("id") === "ticket-link")[0].value, data.url);
  assert.equal(root.findAll((n) => n.getAttribute("id") === "copy-link").length, 1);
  assert.equal(root.byTag("a")[0].getAttribute("href"), data.url);
  const notEmailed = sub.renderSuccess({ ...data, emailed: false }, "pat@example.com", fakeDoc, LOC).textContent;
  assert.match(notEmailed, /couldn't email you the link just now/);
});

test("success screen never links a URL that is not this page's own ticket.html", () => {
  const f = "#1101.AbCdEfGhIjKlMnOpQrSt_-";
  for (const url of [
    `http://gnoshcodes.com/desk-x/ticket.html${f}`,
    `https://evil.example/desk-x/ticket.html${f}`,
    `https://gnoshcodes.com:8443/desk-x/ticket.html${f}`,
    `https://gnoshcodes.com/desk-x/other.html${f}`,
    `https://gnoshcodes.com/ticket.html${f}`,
    `javascript:alert(1)//${f}`,
    "https://gnoshcodes.com/desk-x/ticket.html",
  ]) {
    assert.equal(sub.safeTicketUrl(url, LOC), null, url);
    assert.equal(sub.renderSuccess({ ticket: 1, url, emailed: true }, "e", fakeDoc, LOC).byTag("a").length, 0);
  }
  assert.equal(sub.safeTicketUrl("https://gnoshcodes.com/desk-x/ticket.html" + f, LOC), "https://gnoshcodes.com/desk-x/ticket.html" + f);
  const dev = { href: "http://localhost:8787/desk-x/index.html" };
  assert.ok(sub.safeTicketUrl("http://localhost:8787/desk-x/ticket.html" + f, dev));
  assert.equal(sub.safeTicketUrl("http://localhost:9999/desk-x/ticket.html" + f, dev), null);
  assert.equal(sub.safeTicketUrl("https://gnoshcodes.com/desk-x/ticket.html" + f, undefined), null);
});

test("replayed success names 'the address on your request', not the newly typed email", () => {
  const data = { ticket: 1101, url: "https://gnoshcodes.com/desk-x/ticket.html#1101.AbCdEfGhIjKlMnOpQrSt_-", emailed: true, replayed: true };
  const t = sub.renderSuccess(data, "typo@example.com", fakeDoc, LOC).textContent;
  assert.match(t, /emailed this link to the address on your request\./);
  assert.doesNotMatch(t, /typo@example\.com/);
  const m = new Map();
  const st = { setItem: (k, v) => m.set(k, v), getItem: (k) => m.get(k) ?? null };
  sub.saveDone(data, "typo@example.com", "s1", st);
  assert.equal(sub.loadDone(st).replayed, true);
});

test("done record round-trips through session storage", () => {
  const m = new Map();
  const st = { setItem: (k, v) => m.set(k, v), getItem: (k) => m.get(k) ?? null };
  sub.saveDone({ ticket: 1101, url: "https://x/t#1", emailed: false }, "pat@example.com", "s1", st);
  assert.deepEqual(sub.loadDone(st), { ticket: 1101, url: "https://x/t#1", emailed: false, replayed: false, email: "pat@example.com", session: "s1" });
  m.set(sub.DONE_KEY, "{bad");
  assert.equal(sub.loadDone(st), null);
});
