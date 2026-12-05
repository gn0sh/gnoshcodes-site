// Router (§6): envelope parsing, BAD_REQUEST cases, INTERNAL mapping, always-JSON answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness } from './harness/load.mjs';

const MESSAGES = JSON.parse(createHarness().run('JSON.stringify(ERROR_MESSAGES)'));

test('malformed envelopes are BAD_REQUEST', () => {
  const h = createHarness();
  for (const body of ['', '{not json', 'null', '[]', '"x"', '{"v":1}', '{"v":2,"action":"health"}', '{"v":"1","action":"health"}', '{"v":1,"action":"nope"}', '{"v":1,"action":"toString"}']) {
    const res = h.call(body);
    assert.deepEqual(res, { ok: false, error: { code: 'BAD_REQUEST', message: MESSAGES.BAD_REQUEST } }, body);
  }
});

test('a body over 6,000,000 characters is BAD_REQUEST without parsing', () => {
  const h = createHarness();
  const body = JSON.stringify({ v: 1, action: 'health', pad: 'x'.repeat(6000000) });
  assert.equal(h.call(body).error.code, 'BAD_REQUEST');
});

test('doPost without postData is BAD_REQUEST', () => {
  const h = createHarness();
  const out = h.fn('doPost')({ parameter: {} });
  assert.equal(JSON.parse(out.getContent()).error.code, 'BAD_REQUEST');
});

test('an unexpected exception is INTERNAL with a ref, and the ref is logged', () => {
  const h = createHarness();
  h.props.state.failAll = true;
  const res = h.call({ v: 1, action: 'gate.unlock', pin: 'test-pin-000000', hp: '' });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'INTERNAL');
  assert.match(res.error.ref, /^[0-9a-f]{8}$/);
  assert.ok(h.dumpState().includes(res.error.ref), 'ref appears in the log');
});

test('errorEnvelope_ never lets extras override code or message', () => {
  const h = createHarness();
  const env = JSON.parse(h.run("JSON.stringify(errorEnvelope_('RATE_LIMITED', {scope: 'day', code: 'X', message: 'Y'}))"));
  assert.deepEqual(env, { ok: false, error: { scope: 'day', code: 'RATE_LIMITED', message: MESSAGES.RATE_LIMITED } });
});

test('GET answers JSON', () => {
  const h = createHarness();
  const res = h.get();
  assert.equal(typeof res.ok, 'boolean');
});

test('util: constant-time compare, hex, base64url, randomHex', () => {
  const h = createHarness();
  assert.equal(h.run("constantTimeEqual_('abc', 'abc')"), true);
  assert.equal(h.run("constantTimeEqual_('abc', 'abd')"), false);
  assert.equal(h.run("constantTimeEqual_('abc', 'abcd')"), false);
  assert.equal(h.run("constantTimeEqual_('', '')"), true);
  assert.equal(h.run('bytesToHex_([-1, 0, 15, 16, 127, -128])'), 'ff000f107f80');
  assert.equal(h.run('base64UrlNoPad_([-1, -2, -3, -4])'), '__79_A');
  const a = h.run('randomHex_(32)');
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, h.run('randomHex_(32)'));
  assert.match(h.run('randomHex_()'), /^[0-9a-f]{64}$/);
  assert.equal(h.run("isoUtc_(new Date(Date.UTC(2026, 11, 3, 18, 0, 0, 999)))"), '2026-12-03T18:00:00Z');
});

test('withScriptLock_ throws BUSY when the lock is taken and always releases', () => {
  const h = createHarness();
  assert.equal(h.run('withScriptLock_(function () { return 7; })'), 7);
  assert.equal(h.lock.state.held, false);
  assert.throws(() => h.run("withScriptLock_(function () { throw new Error('boom'); })"), /boom/);
  assert.equal(h.lock.state.held, false);
  h.lock.state.forceBusy = true;
  assert.equal(h.run("(function(){ try { withScriptLock_(function(){}); } catch (e) { return e.deskCode; } })()"), 'BUSY');
});
