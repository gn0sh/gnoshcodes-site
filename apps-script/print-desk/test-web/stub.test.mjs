// The desk's client code against the real dev stub (dev/stub.mjs, task B1) over HTTP, with its 302 redirect, so the
// client and contract/examples.json can't drift apart. Pure Node: real fetch, the page modules, no browser.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { deskModule } from "./fixtures/desk.mjs";
import { fakeDoc } from "./fixtures/fake-dom.mjs";
import { createStub, loadContract } from "../dev/stub.mjs";

const api = await deskModule("js/api.js");
const gate = await deskModule("js/gate.js");
const form = await deskModule("js/form.js");
const upload = await deskModule("js/upload.js");
const submit = await deskModule("js/submit.js");
const ticket = await deskModule("js/ticket.js");

let server, base, url;
before(async () => {
  ({ server } = createStub({ redirect: true }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  url = base + "/exec";
});
after(() => server.close());

const noSleep = async () => {};
const call = (action, fields) => api.call(action, fields, { url, sleep: noSleep });
const force = (id) => fetch(`${base}/__stub/next?id=${encodeURIComponent(id)}`).then((r) => assert.equal(r.status, 200));
const examples = loadContract();
const ex = (id) => examples.find((e) => e.id === id);

test("every example in the contract is a valid envelope for the client", () => {
  for (const e of examples) {
    assert.ok(api.parseEnvelope(JSON.stringify(e.response)), e.id);
  }
});

test("the stub's redirect is followed; health answers without gate state", async () => {
  const r = await call("health", {});
  assert.deepEqual(r, { ok: true, data: { service: "print-desk", v: 1 } });
});

test("gate.unlock ok: the session record keeps what the page needs", async () => {
  const r = await call("gate.unlock", { pin: "test-pin-000000", hp: "" });
  assert.equal(r.ok, true);
  const m = new Map();
  const storage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
  const rec = gate.saveSession(r.data, { storage, now: Date.now() });
  assert.equal(gate.loadSession({ storage }).session, rec.session);
  assert.equal(r.data.chunkSize, 4194304);
  assert.equal(r.data.limits.photoMaxBytes, 2621440);
  assert.equal(r.data.limits.maxPhotos, 3);
});

test("gate errors: PIN_WRONG, GATE_LOCKED (retryAfter → time), GATE_CLOSED (incl. weak PIN), BOT_CHECK, BUSY", async () => {
  const cases = {
    "gate.unlock/PIN_WRONG": /didn't work/,
    "gate.unlock/GATE_LOCKED": /Try again after/,
    "gate.unlock/GATE_CLOSED": /closed right now/,
    "gate.unlock/GATE_CLOSED-weak-pin": /closed right now/,
    "gate.unlock/BOT_CHECK": /try again in a moment/,
  };
  for (const [id, re] of Object.entries(cases)) {
    await force(id);
    const r = await call("gate.unlock", { pin: "x", hp: "" });
    assert.equal(r.error.code, ex(id).response.error.code, id);
    const m = gate.gateMessage(r.error);
    assert.match(m.text, re, id);
    if (id.endsWith("GATE_LOCKED")) assert.equal(m.lockedUntil, Date.parse(ex(id).response.error.retryAfter));
  }
  await force("gate.unlock/BUSY");
  await force("gate.unlock/BUSY");
  assert.equal((await call("gate.unlock", { pin: "x" })).error.code, "BUSY", "BUSY retried once, then shown");
  await force("gate.unlock/BUSY");
  assert.equal((await call("gate.unlock", { pin: "x" })).ok, true, "one BUSY then ok");
});

test("INTERNAL carries ref into the words", async () => {
  await force("*/INTERNAL");
  const r = await call("submit", {});
  assert.equal(r.error.ref, "1a2b3c4d");
  assert.match(form.formErrorText(r.error), /ref 1a2b3c4d/);
});

const fakeBlob = (size) => {
  const b = Buffer.alloc(size, 0x20);
  b.write("solid x\n");
  const mk = (x) => ({ size: x.length, bytes: x, slice: (a, z) => mk(x.subarray(a, z)) });
  return mk(b);
};
const toBase64 = async (blob) => Buffer.from(blob.bytes).toString("base64");

test("25 MB model uploads in 7 chunks against the stub (received/complete)", async () => {
  const seen = [];
  const r = await upload.uploadFile({
    blob: fakeBlob(26214400), name: "clip.stl", role: "model", session: "v1.x.y",
    callImpl: call, toBase64, sleep: noSleep, onProgress: (s, n) => seen.push(s / n),
  });
  assert.equal(r.ok, true);
  assert.match(r.uploadId, /^[0-9a-f]{32}$/);
  assert.equal(seen.at(-1), 1);
  assert.equal(seen.filter((x, i) => i > 0 && x > seen[i - 1]).length, 7);
});

test("UPLOAD_OFFSET {expectedOffset}: a resend of a chunk that landed continues from the server's offset", async () => {
  const blob = fakeBlob(2 * 4194304 + 10);
  const start = await call("upload.start", { session: "v1.x.y", role: "model", name: "a.stl", size: blob.size });
  const first = await call("upload.chunk", { session: "v1.x.y", uploadId: start.data.uploadId, offset: 0, data: await toBase64(blob.slice(0, 4194304)) });
  assert.equal(first.data.received, 4194304);
  // the client thinks chunk 0 was lost and resumes from 0
  const r = await upload.uploadFile({
    blob, name: "a.stl", role: "model", session: "v1.x.y", callImpl: call, toBase64, sleep: noSleep,
    resume: { uploadId: start.data.uploadId, offset: 0, chunkSize: 4194304 },
  });
  assert.equal(r.ok, true);
  assert.equal(r.uploadId, start.data.uploadId);
});

test("upload errors from the contract get file words (RATE_LIMITED day/session, FILE_TYPE, FILE_TOO_BIG)", async () => {
  for (const [id, re] of [
    ["upload.start/RATE_LIMITED-day", /can't take files today.*link/],
    ["upload.start/RATE_LIMITED-session", /as many files as one request/],
    ["upload.start/FILE_TYPE", /STL, 3MF or STEP/],
    ["upload.start/FILE_TOO_BIG", /25 MB/],
  ]) {
    await force(id);
    const r = await upload.uploadFile({ blob: fakeBlob(100), name: "a.stl", role: "model", session: "s", callImpl: call, toBase64, sleep: noSleep });
    assert.equal(r.ok, false, id);
    assert.match(upload.fileErrorText(r.error, "model"), re, id);
  }
});

test("upload.chunk BUSY (chunk in flight) is waited out", async () => {
  const waits = [];
  const blob = fakeBlob(100);
  const start = await call("upload.start", { session: "s", role: "model", name: "a.stl", size: 100 });
  await force("upload.chunk/BUSY");
  await force("upload.chunk/BUSY");
  const r = await upload.uploadFile({
    blob, name: "a.stl", role: "model", session: "s", callImpl: call, toBase64, sleep: async (ms) => waits.push(ms),
    resume: { uploadId: start.data.uploadId, offset: 0, chunkSize: 4194304 },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(waits, [3000]);
});

const req = { kind: "new print", title: "Clip", modelLink: "", colors: ["any"], colorNote: "", quantity: 1, size: "", needBy: "", notes: "", name: "Pat", email: "pat@example.com" };

test("submit flow: upload then submit; the link from the stub renders on the success screen", async () => {
  const files = [{ role: "model", blob: fakeBlob(5000), name: "a.stl" }];
  const r = await submit.sendRequest({
    req, session: { session: "v1.x.y", unlockedAt: 0 }, files, callImpl: call,
    uploadImpl: (o) => upload.uploadFile({ ...o, toBase64, sleep: noSleep }), sleep: noSleep,
  });
  assert.equal(r.ok, true);
  assert.equal(r.data.ticket, 1009);
  assert.ok(submit.safeTicketUrl(r.data.url, new URL(r.data.url)), r.data.url);
  assert.match(r.data.url, /\/ticket\.html#1009\.[A-Za-z0-9_-]{22}$/);
  const root = submit.renderSuccess(r.data, "pat@example.com", fakeDoc, new URL(r.data.url));
  assert.equal(root.byTag("a")[0].getAttribute("href"), r.data.url);
});

test("submit answers from the contract: replayed, not emailed, UPLOAD_INCOMPLETE {uploadIds}, RATE_LIMITED scopes, VALIDATION fields", async () => {
  const s = { session: "v1.x.y", unlockedAt: 0 };
  const run = (files = []) => submit.sendRequest({ req, session: s, files, callImpl: call, uploadImpl: (o) => upload.uploadFile({ ...o, toBase64, sleep: noSleep }), sleep: noSleep });

  await force("submit/ok-replayed");
  assert.equal((await run()).data.replayed, true);
  await force("submit/ok-not-emailed");
  const ne = await run();
  assert.match(submit.renderSuccess(ne.data, "p@x.com", fakeDoc).textContent, /couldn't email you the link/);

  const files = [{ role: "photo", blob: fakeBlob(50), name: "p.jpg" }];
  await run(files); // uploads under this session
  files[0].uploadId = ex("submit/UPLOAD_INCOMPLETE").response.error.uploadIds[0]; // make ours the one named
  const before = files[0].uploadId;
  await force("submit/UPLOAD_INCOMPLETE");
  const ui = await run(files);
  assert.equal(ui.ok, true, "re-uploaded and resubmitted");
  assert.notEqual(files[0].uploadId, before, "the file named in uploadIds was uploaded again");

  await force("submit/RATE_LIMITED-email");
  assert.match(submit.submitErrorText((await run()).error), /You already sent a request today with this email/);
  await force("submit/RATE_LIMITED-day");
  assert.match(submit.submitErrorText((await run()).error), /busy today/);

  await force("submit/VALIDATION");
  const v = await run();
  assert.deepEqual(form.collectErrors(v.error.fields).map((e) => e.field), ["title", "modelLink", "email"]);

  await force("submit/SESSION_EXPIRED");
  assert.ok(gate.SESSION_CODES.has((await run()).error.code));
});

test("ticket.get examples render (ok, ready, new, files removed); filament row only with a cost", async () => {
  const key = "Zq3x9TbR2mWk7NpL4vYc8A";
  for (const n of [1009, 1010, 1011, 1012]) {
    const r = await call("ticket.get", { ticket: n, key });
    assert.equal(r.ok, true, String(n));
    const root = ticket.renderTicket(r.data, fakeDoc);
    const rows = root.findAll((x) => x.hasAttribute("data-filament-row"));
    assert.equal(rows.length, r.data.filamentCost ? 1 : 0, String(n));
    if (rows.length) assert.equal(rows[0].textContent, "for educational purposes only - gnoshcodes doesn't charge for 3D prints");
    if (r.data.status === "ready") assert.equal(root.byClass("ready-banner").length, 1);
    if (r.data.filesRemoved) assert.equal(root.byClass("files-removed").length, 1);
    assert.match(root.textContent, /\*\*\*@/, "email masked");
  }
  for (const id of ["ticket.get/TICKET_NOT_FOUND", "ticket.get/TICKET_NOT_FOUND-closed-60-days", "ticket.get/TICKET_NOT_FOUND-blank-nonce"]) {
    await force(id);
    assert.equal((await call("ticket.get", { ticket: 1009, key })).error.code, "TICKET_NOT_FOUND");
  }
});

test("ticket.reply: echo with our clientMsgId; errors get words (TICKET_CLOSED still handled)", async () => {
  const id = ticket.newMsgId();
  const r = await call("ticket.reply", { ticket: 1009, key: "Zq3x9TbR2mWk7NpL4vYc8A", body: "Thicker please", clientMsgId: id, hp: "" });
  assert.equal(r.data.message.id, id);
  assert.match(ticket.renderMessage(r.data.message, fakeDoc).textContent, /^You.*Thicker please$/s);
  for (const [exid, re] of [
    ["ticket.reply/RATE_LIMITED-ticket", /this ticket/],
    ["ticket.reply/RATE_LIMITED-day", /Too many replies today/],
    ["ticket.reply/BOT_CHECK", /try again in a moment/],
    ["ticket.reply/VALIDATION", /2,000/],
  ]) {
    await force(exid);
    assert.match(ticket.replyErrorText((await call("ticket.reply", { ticket: 1009, key: "k", body: "x", clientMsgId: id, hp: "" })).error), re, exid);
  }
  await force("ticket.reply/TICKET_CLOSED");
  assert.equal((await call("ticket.reply", { ticket: 1009, key: "k", body: "x", clientMsgId: id, hp: "" })).error.code, "TICKET_CLOSED");
});

test("the stub serves the desk pages with 'self' added and nothing else changed in the CSP", async () => {
  for (const p of ["index.html", "ticket.html"]) {
    const desk = (await import("./fixtures/desk.mjs")).DESK_NAME;
    const html = await (await fetch(`${base}/${desk}/${p}`)).text();
    assert.match(html, /connect-src 'self' https:\/\/script\.google\.com https:\/\/script\.googleusercontent\.com; img-src/);
    assert.match(html, /require-trusted-types-for 'script'/);
  }
});
