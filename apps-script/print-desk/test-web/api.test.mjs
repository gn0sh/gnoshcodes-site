import { test } from "node:test";
import assert from "node:assert/strict";
import { deskModule } from "./fixtures/desk.mjs";
import { unlockOk, err, TEST_PIN } from "./fixtures/contract.mjs";

const api = await deskModule("js/api.js");
const cfg = await deskModule("js/config.js");
const URL_ = "http://localhost:8787/exec";

// fetch double: answers from a queue; each item is an envelope, "net" (reject), or {status, text}.
function fakeFetch(queue) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const next = queue.shift();
    if (next === "net") throw new TypeError("Failed to fetch");
    if (next && next.status) return { ok: next.status === 200, text: async () => next.text };
    return { ok: true, text: async () => JSON.stringify(next) };
  };
  fn.calls = calls;
  return fn;
}
const noSleep = () => {
  const s = async (ms) => s.waits.push(ms);
  s.waits = [];
  return s;
};

test("request shape: text/plain, follow redirects, no credentials, v:1 envelope", async () => {
  const f = fakeFetch([unlockOk]);
  const res = await api.call("gate.unlock", { pin: TEST_PIN, hp: "" }, { url: URL_, fetch: f, sleep: noSleep() });
  assert.deepEqual(res, unlockOk);
  const { init, body, url } = f.calls[0];
  assert.equal(url, URL_);
  assert.equal(init.method, "POST");
  assert.equal(init.headers["Content-Type"], "text/plain;charset=utf-8");
  assert.equal(init.redirect, "follow");
  assert.equal(init.credentials, "omit");
  assert.deepEqual(body, { v: 1, action: "gate.unlock", pin: TEST_PIN, hp: "" });
});

test("server errors pass through untouched with extra fields", async () => {
  const e = err("GATE_LOCKED", { retryAfter: "2026-12-03T19:00:00Z" });
  const res = await api.call("gate.unlock", { pin: "x" }, { url: URL_, fetch: fakeFetch([e]), sleep: noSleep() });
  assert.deepEqual(res, e);
});

test("BUSY: retried once after 2 s, then returned", async () => {
  const s = noSleep();
  const f = fakeFetch([err("BUSY"), err("BUSY")]);
  const res = await api.call("submit", {}, { url: URL_, fetch: f, sleep: s });
  assert.equal(res.error.code, "BUSY");
  assert.equal(f.calls.length, 2);
  assert.deepEqual(s.waits, [2000]);
  const f2 = fakeFetch([err("BUSY"), { ok: true, data: { ticket: 1101 } }]);
  assert.equal((await api.call("gate.unlock", {}, { url: URL_, fetch: f2, sleep: noSleep() })).ok, true);
});

test("network errors: idempotent actions retry twice (1 s, 3 s), then NETWORK", async () => {
  for (const action of ["ticket.get", "ticket.reply", "submit", "upload.chunk", "health"]) {
    const s = noSleep();
    const f = fakeFetch(["net", "net", "net"]);
    const res = await api.call(action, {}, { url: URL_, fetch: f, sleep: s });
    assert.equal(res.error.code, "NETWORK", action);
    assert.equal(f.calls.length, 3, action);
    assert.deepEqual(s.waits, [1000, 3000], action);
  }
  const f = fakeFetch(["net", { ok: true, data: {} }]);
  assert.equal((await api.call("ticket.get", {}, { url: URL_, fetch: f, sleep: noSleep() })).ok, true);
});

test("network errors: gate.unlock and upload.start are never resent", async () => {
  for (const action of ["gate.unlock", "upload.start"]) {
    const f = fakeFetch(["net", unlockOk]);
    const res = await api.call(action, {}, { url: URL_, fetch: f, sleep: noSleep() });
    assert.equal(res.error.code, "NETWORK");
    assert.equal(f.calls.length, 1, action);
  }
});

test("non-200, non-JSON or non-envelope answers count as network failures", async () => {
  for (const bad of [{ status: 500, text: "oops" }, { status: 200, text: "<html>" }, { status: 200, text: "{\"x\":1}" }]) {
    const res = await api.call("gate.unlock", {}, { url: URL_, fetch: fakeFetch([bad]), sleep: noSleep() });
    assert.equal(res.error.code, "NETWORK");
  }
});

test("placeholder API_URL: no request, NOT_CONFIGURED", async () => {
  const f = fakeFetch([unlockOk]);
  const res = await api.call("health", {}, { url: cfg.API_URL_PLACEHOLDER, fetch: f });
  assert.equal(res.error.code, "NOT_CONFIGURED");
  assert.equal(f.calls.length, 0);
});

test("?api= is honoured only on localhost, and only toward localhost", () => {
  const fb = "https://script.google.com/macros/s/X/exec";
  const loc = (host, search) => ({ hostname: host, search });
  assert.equal(cfg.resolveApiUrl(loc("localhost", "?api=http://localhost:8787/exec"), fb), "http://localhost:8787/exec");
  assert.equal(cfg.resolveApiUrl(loc("127.0.0.1", "?api=http://127.0.0.1:8787/exec"), fb), "http://127.0.0.1:8787/exec");
  assert.equal(cfg.resolveApiUrl(loc("gnoshcodes.com", "?api=http://localhost:8787/exec"), fb), fb);
  assert.equal(cfg.resolveApiUrl(loc("localhost", "?api=https://evil.example/exec"), fb), fb);
  assert.equal(cfg.resolveApiUrl(loc("localhost", "?api=javascript:alert(1)"), fb), fb);
  assert.equal(cfg.resolveApiUrl(loc("localhost", ""), fb), fb);
  assert.equal(cfg.resolveApiUrl(null, fb), fb);
});
