import { test } from "node:test";
import assert from "node:assert/strict";
import { deskModule } from "./fixtures/desk.mjs";
import { unlockOk } from "./fixtures/contract.mjs";

const gate = await deskModule("js/gate.js");

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    map: m,
  };
}

test("session is stored in the given (session) storage and read back while valid", () => {
  const storage = memStorage();
  const now = Date.parse("2026-12-03T16:00:00Z");
  gate.saveSession(unlockOk.data, { storage, now });
  assert.ok(storage.map.has(gate.SESSION_KEY));
  const rec = gate.loadSession({ storage, now: now + 1000 });
  assert.equal(rec.session, unlockOk.data.session);
  assert.equal(rec.unlockedAt, now);
  assert.equal(rec.chunkSize, 4194304);
});

test("an expired (or about to expire) session is dropped", () => {
  const storage = memStorage();
  gate.saveSession(unlockOk.data, { storage, now: 0 });
  const exp = Date.parse(unlockOk.data.expiresAt);
  assert.equal(gate.loadSession({ storage, now: exp - 30 * 1000 }), null);
  assert.equal(storage.map.has(gate.SESSION_KEY), false);
});

test("garbage in storage reads as no session", () => {
  const storage = memStorage();
  storage.setItem(gate.SESSION_KEY, "{not json");
  gate.clearSession({ storage });
  storage.setItem(gate.SESSION_KEY, "{not json");
  assert.equal(gate.loadSession({ storage, now: 0 }), null);
});

test("gate source never touches localStorage or cookies", async () => {
  const { readFile } = await import("node:fs/promises");
  const { DESK_DIR } = await import("./fixtures/desk.mjs");
  for (const f of ["js/gate.js", "js/form.js", "js/api.js", "js/ticket.js"]) {
    const src = await readFile(DESK_DIR + "/" + f, "utf8");
    assert.doesNotMatch(src, /localStorage|document\.cookie/, f);
  }
});

test("gate messages per §6.2", () => {
  const now = new Date("2026-12-03T16:00:00Z");
  assert.match(gate.gateMessage({ code: "PIN_WRONG" }, now).text, /didn't work/);
  assert.match(gate.gateMessage({ code: "GATE_CLOSED" }, now).text, /closed/);
  const locked = gate.gateMessage({ code: "GATE_LOCKED", retryAfter: "2026-12-03T17:00:00Z" }, now);
  assert.match(locked.text, /Try again after \d{1,2}:\d{2}/);
  assert.equal(locked.lockedUntil, Date.parse("2026-12-03T17:00:00Z"));
  const lockedNoTime = gate.gateMessage({ code: "GATE_LOCKED" }, now);
  assert.match(lockedNoTime.text, /in an hour/);
  assert.equal(lockedNoTime.lockedUntil, now.getTime() + 3600000);
  assert.equal(gate.gateMessage({ code: "PIN_WRONG" }, now).lockedUntil, undefined);
  assert.match(gate.gateMessage({ code: "INTERNAL", ref: "r42" }, now).text, /ref r42/);
  assert.match(gate.gateMessage({ code: "NETWORK", message: "We couldn't reach" }, now).text, /couldn't reach/);
});

test("storage cleared elsewhere → no session (no stale in-memory copy)", () => {
  const storage = memStorage();
  gate.saveSession(unlockOk.data, { storage, now: 0 });
  storage.map.clear();
  assert.equal(gate.loadSession({ storage, now: 1000 }), null);
});

test("storage that refuses writes falls back to memory for this page view", () => {
  const storage = memStorage();
  storage.setItem = () => {
    throw new Error("QuotaExceeded");
  };
  gate.saveSession(unlockOk.data, { storage, now: 0 });
  assert.equal(gate.loadSession({ storage, now: 1000 }).session, unlockOk.data.session);
  gate.clearSession({ storage });
  assert.equal(gate.loadSession({ storage, now: 1000 }), null);
});

test("all three session error codes trigger a re-ask", () => {
  for (const c of ["SESSION_INVALID", "SESSION_EXPIRED", "SESSION_USED"]) assert.ok(gate.SESSION_CODES.has(c));
});
