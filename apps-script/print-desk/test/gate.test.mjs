// Gate, lockout and sessions (B3, §7; AC-1, AC-2, AC-3, AC-7; S1 findings 2, 5, 7).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN, OWNER_EMAIL } from './harness/load.mjs';
import { setDayCounters } from './contract-lib.mjs';

const WRONG = 'test-pin-999999';

function fresh(opts = {}) {
  const h = createHarness(opts);
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  return h;
}

const unlock = (h, pin = TEST_PIN, hp = '') => h.call({ v: 1, action: 'gate.unlock', pin, hp });
const verify = (h, token) =>
  h.run(`(function () { try { return verifySession_(${JSON.stringify(token)}); } catch (e) { return e.deskCode || String(e); } })()`);

function lockGate(h) {
  for (let i = 0; i < 5; i += 1) assert.equal(unlock(h, WRONG).error.code, 'PIN_WRONG');
}

test('health is liveness only: same answer open, locked, closed or weak (S1 finding 5)', () => {
  const h = fresh();
  const expected = { ok: true, data: { service: 'print-desk', v: 1 } };
  assert.deepEqual(h.call({ v: 1, action: 'health' }), expected);
  assert.deepEqual(h.get(), expected);
  lockGate(h);
  assert.deepEqual(h.call({ v: 1, action: 'health' }), expected);
  h.props.api.setProperty('DESK_OPEN', 'false');
  assert.deepEqual(h.get(), expected);
  h.props.api.setProperty('PRINT_DESK_PIN', '123456');
  assert.deepEqual(h.get(), expected);
  h.props.api.deleteProperty('PRINT_DESK_PIN');
  assert.deepEqual(h.get(), expected);
});

test('right PIN: a 2-hour session with the §6.1 shape', () => {
  const h = fresh();
  const res = unlock(h);
  assert.equal(res.ok, true);
  assert.match(res.data.session, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  assert.equal(res.data.expiresAt, '2026-12-03T17:00:00Z');
  assert.equal(res.data.chunkSize, 4194304);
  assert.deepEqual(res.data.limits, { modelMaxBytes: 26214400, photoMaxBytes: 2621440, maxPhotos: 3, noteMax: 2000 });
  const s = verify(h, res.data.session);
  assert.match(s.sid, /^[0-9a-f]{32}$/);
  assert.equal(s.exp - s.iat, 7200);
  assert.notEqual(unlock(h).data.session, res.data.session, 'each unlock is a new session');
});

test('the PIN is compared after trim and NFC', () => {
  const h = fresh();
  h.props.api.setProperty('PRINT_DESK_PIN', 'café au lait 7');
  assert.equal(unlock(h, '  café au lait 7 ').ok, true);
  assert.equal(unlock(h, 'cafe au lait 7').error.code, 'PIN_WRONG');
});

test('AC-2: 4 wrong PINs are fine, the 5th locks for 1 hour, even the right PIN is refused, then it opens', () => {
  const h = fresh();
  for (let i = 0; i < 4; i += 1) {
    assert.equal(unlock(h, WRONG).error.code, 'PIN_WRONG');
    h.clock.advanceMinutes(1);
  }
  assert.equal(unlock(h).ok, true, 'right PIN after 4 fails works and clears them');
  assert.equal(h.props.api.getProperty('GATE_FAILS'), null);
  lockGate(h);
  const lockedAt = h.clock.now();
  assert.equal(Number(h.props.api.getProperty('GATE_LOCKED_UNTIL')), lockedAt + 3600000, 'lock lives in Script Properties');
  const res = unlock(h);
  assert.equal(res.error.code, 'GATE_LOCKED');
  assert.equal(res.error.retryAfter, new Date(lockedAt + 3600000).toISOString().replace('.000Z', 'Z'));
  h.clock.advanceMinutes(59);
  assert.equal(unlock(h).error.code, 'GATE_LOCKED');
  h.clock.advanceMinutes(1);
  assert.equal(unlock(h).ok, true);
  assert.equal(h.props.api.getProperty('GATE_LOCKED_UNTIL'), null);
});

test('wrong PINs older than 15 minutes drop out of the window', () => {
  const h = fresh();
  for (let i = 0; i < 4; i += 1) unlock(h, WRONG);
  h.clock.advanceMinutes(16);
  assert.equal(unlock(h, WRONG).error.code, 'PIN_WRONG');
  assert.equal(unlock(h).ok, true, 'not locked: only 1 fail in the window');
});

test('unlockGate() ends a lockout', () => {
  const h = fresh();
  lockGate(h);
  h.fn('unlockGate')();
  assert.equal(unlock(h).ok, true);
});

test('AC-7: a filled honeypot is BOT_CHECK and never counts as a wrong PIN', () => {
  const h = fresh();
  for (let i = 0; i < 8; i += 1) assert.equal(unlock(h, WRONG, 'https://spam.example').error.code, 'BOT_CHECK');
  assert.equal(h.props.api.getProperty('GATE_FAILS'), null);
  assert.equal(unlock(h).ok, true);
});

test('GATE_CLOSED: PIN unset, short, or DESK_OPEN=false; no fail is counted', () => {
  const h = fresh();
  h.props.api.deleteProperty('PRINT_DESK_PIN');
  assert.equal(unlock(h).error.code, 'GATE_CLOSED');
  h.props.api.setProperty('PRINT_DESK_PIN', 'k7m2p');
  assert.equal(unlock(h, 'k7m2p').error.code, 'GATE_CLOSED');
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  // Fail closed (M1 review CR#3): anything but unset, blank or `true` closes the desk.
  for (const v of ['false', ' FALSE ', 'flase', 'no', '0', 'off', 'closed', 'yes', '1', 'truee']) {
    h.props.api.setProperty('DESK_OPEN', v);
    assert.equal(unlock(h).error.code, 'GATE_CLOSED', v);
  }
  for (const v of ['true', ' TRUE ', '', '  ']) {
    h.props.api.setProperty('DESK_OPEN', v);
    assert.equal(unlock(h).ok, true, JSON.stringify(v));
  }
  h.props.api.deleteProperty('DESK_OPEN');
  assert.equal(unlock(h).ok, true);
  assert.equal(h.props.api.getProperty('GATE_FAILS'), null);
});

test('weak PINs keep the desk closed (S1 finding 7); strong ones open it', () => {
  const h = fresh();
  const weak = [
    '123456', '654321', '111111', '121212', 'abcdef', 'password', 'aaaaaaaa', '987654', '123123',
    '1234567890', '0987654321', 'qwerty', 'letmein', '112233', ' PassWord ', 'ZYXWVU', 'abcabc',
  ];
  for (const pin of weak) {
    h.props.api.setProperty('PRINT_DESK_PIN', pin);
    assert.equal(unlock(h, pin).error.code, 'GATE_CLOSED', pin);
    assert.equal(h.run(`isWeakPin_(${JSON.stringify(pin)})`), true, pin);
  }
  for (const pin of [TEST_PIN, 'k7m2p9x4', 'blue heron 42', '135792', 'abcdeg']) {
    h.props.api.setProperty('PRINT_DESK_PIN', pin);
    assert.equal(unlock(h, pin).ok, true, pin);
  }
});

test('the PIN check uses the constant-time compare over SHA-256 hashes, never the raw PIN', () => {
  const h = fresh();
  h.run(`var __calls = []; var __ct = constantTimeEqual_;
    constantTimeEqual_ = function (a, b) { __calls.push([String(a), String(b)]); return __ct(a, b); };`);
  unlock(h, WRONG);
  const calls = JSON.parse(h.run('JSON.stringify(__calls)'));
  assert.equal(calls.length, 1);
  for (const side of calls[0]) assert.match(side, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(calls).includes(TEST_PIN) && !JSON.stringify(calls).includes(WRONG));
  h.run('__calls = []');
  const token = unlock(h).data.session;
  h.run('__calls = []');
  verify(h, token);
  assert.equal(JSON.parse(h.run('JSON.stringify(__calls)')).length, 1, 'session signature compared in constant time');
});

test('sessions keep working while the gate is locked (S1 finding 5)', () => {
  const h = fresh();
  const token = unlock(h).data.session;
  lockGate(h);
  assert.equal(unlock(h).error.code, 'GATE_LOCKED');
  assert.match(verify(h, token).sid, /^[0-9a-f]{32}$/);
});

test('session errors: tampering and other secrets are SESSION_INVALID; PIN change and closing end sessions; expiry', () => {
  const h = fresh();
  const token = unlock(h).data.session;
  const [v, payload, sig] = token.split('.');
  const flipped = sig.slice(0, -2) + (sig.at(-2) === 'A' ? 'B' : 'A') + sig.at(-1);
  for (const bad of [
    '', 'nonsense', 'v2.' + payload + '.' + sig, `v1.${payload}.${flipped}`,
    `v1.${payload}x.${sig}`, `v1.${payload}`, 42, null, 'stub:SESSION_INVALID',
  ]) {
    assert.equal(verify(h, bad), 'SESSION_INVALID', String(bad));
  }
  assert.equal(v, 'v1');
  // A token signed by another deployment's secret.
  const other = fresh();
  assert.equal(verify(h, unlock(other).data.session), 'SESSION_INVALID');
  // Expiry: valid until exp, then SESSION_EXPIRED.
  h.clock.advanceSeconds(7199);
  assert.match(verify(h, token).sid, /^[0-9a-f]{32}$/);
  h.clock.advanceSeconds(1);
  assert.equal(verify(h, token), 'SESSION_EXPIRED');
  // PIN change ends every session.
  const t2 = unlock(h).data.session;
  h.props.api.setProperty('PRINT_DESK_PIN', 'a new pin phrase');
  assert.equal(verify(h, t2), 'SESSION_INVALID');
  // Closing the desk (rollback) ends them too.
  const t3 = unlock(h, 'a new pin phrase').data.session;
  h.props.api.setProperty('DESK_OPEN', 'false');
  assert.equal(verify(h, t3), 'SESSION_INVALID');
});

test('BUSY when the script lock is taken; malformed pin is BAD_REQUEST', () => {
  const h = fresh();
  h.lock.state.forceBusy = true;
  assert.equal(unlock(h).error.code, 'BUSY');
  h.lock.state.forceBusy = false;
  assert.equal(unlock(h, 42).error.code, 'BAD_REQUEST');
  assert.equal(unlock(h, 'x'.repeat(65)).error.code, 'BAD_REQUEST');
  assert.equal(h.call({ v: 1, action: 'gate.unlock', hp: '' }).error.code, 'BAD_REQUEST');
});

test('lockout email: at most one per 24 h (3 locks -> 1 email), to the owner, without the PIN', () => {
  const h = fresh();
  for (let i = 0; i < 3; i += 1) {
    lockGate(h);
    h.clock.advanceMinutes(61);
  }
  assert.equal(h.mail.state.sent.length, 1);
  const m = h.mail.state.sent[0];
  assert.equal(m.to, OWNER_EMAIL);
  assert.equal(m.subject, 'Print desk: the PIN gate is locked');
  assert.equal(m.lockHeld, false, 'sent after the script lock is released');
  assert.ok(!m.body.includes(TEST_PIN) && !m.body.includes(WRONG));
  assert.match(m.body, /Unlock the gate/);
  assert.match(m.body, /choose\nPrint desk > Set or change the PIN\. Use 8\+ characters or a short phrase\. Changing it signs everyone out\./);
  assert.ok(!/Project Settings|Script properties|PRINT_DESK_PIN/.test(m.body), 'no editor path, no property name');
  const outbox = h.rows('outbox');
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].kind, 'lockout');
  assert.equal(outbox[0].status, 'sent');
  assert.equal(h.rows('log').filter((r) => r.code === 'GATE_LOCK').length, 3, 'every lock is logged');
  h.clock.advanceDays(1);
  lockGate(h);
  assert.equal(h.mail.state.sent.length, 2, 'a lock 24 h later emails again');
});

test('lockout email respects the owner-mail budget (15/day) and then stays queued', () => {
  const h = fresh();
  setDayCounters(h, { ownerMails: 15 });
  lockGate(h);
  assert.equal(h.mail.state.sent.length, 0);
  assert.equal(h.rows('outbox')[0].status, 'pending');
});

test('no PIN, wrong PIN or session token in any mock state but Script Properties (AC-3)', () => {
  const h = fresh();
  const token = unlock(h).data.session;
  lockGate(h);
  h.props.state.failAll = true;
  unlock(h, WRONG);
  h.props.state.failAll = false;
  const state = h.dumpState();
  for (const secret of [TEST_PIN, WRONG, token, token.split('.')[2]]) assert.ok(!state.includes(secret), secret);
  assert.ok(h.dumpState({ includeProperties: true }).includes(TEST_PIN), 'the dump does see Properties when asked');
});

test('DAY_COUNTERS start from zero on a new day (script time zone)', () => {
  const h = fresh();
  setDayCounters(h, { tickets: 15, replies: 7 });
  assert.equal(h.run('dayCounters_().tickets'), 15);
  h.clock.set(Date.UTC(2026, 11, 4, 5, 59)); // 23:59 Chicago, still Dec 3
  assert.equal(h.run('dayCounters_().tickets'), 15);
  h.clock.set(Date.UTC(2026, 11, 4, 6, 0)); // 00:00 Chicago, Dec 4
  assert.equal(h.run('dayCounters_().tickets'), 0);
  h.props.api.setProperty('DAY_COUNTERS', '{broken');
  assert.equal(h.run('dayCounters_().replies'), 0);
});
