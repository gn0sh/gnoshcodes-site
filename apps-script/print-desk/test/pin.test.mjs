// Owner PIN from the Sheet menu (§12.2, §12.3): setupDesk, changeDeskPin, the PIN dialog and saveDeskPin.
// Fake PINs only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHarness, TEST_PIN, OWNER_EMAIL } from './harness/load.mjs';

const NEW_PIN = 'test-pin-424242';

/** Set up, with the owner at the keyboard (as when Brian clicks a menu item in his Sheet). */
function fresh(opts = {}) {
  const h = createHarness({ activeUser: OWNER_EMAIL, ...opts });
  h.fn('setup')();
  return h;
}

/** saveDeskPin as the dialog calls it; the result copied out of the vm realm. */
const save = (h, pin, again = pin) => JSON.parse(JSON.stringify(h.fn('saveDeskPin')(pin, again)));
const unlock = (h, pin) => h.call({ v: 1, action: 'gate.unlock', pin, hp: '' });
const pinProp = (h) => h.props.store.get('PRINT_DESK_PIN');

test('the owner sets the PIN: stored, gate opens with it, PIN_SET logged, plain-words answer', () => {
  const h = fresh();
  assert.equal(unlock(h, NEW_PIN).error.code, 'GATE_CLOSED', 'no PIN yet');
  const res = save(h, NEW_PIN);
  assert.deepEqual(res, { ok: true, message: 'PIN saved. The desk is open.' });
  assert.equal(pinProp(h), NEW_PIN);
  assert.equal(unlock(h, NEW_PIN).ok, true);
  const last = h.rows('log').at(-1);
  assert.deepEqual([last.level, last.action, last.code, last.detail], ['info', 'gate', 'PIN_SET', '']);
  assert.equal(h.lock.state.held, false, 'lock released');
  assert.ok(h.lock.state.acquisitions > 0, 'written under the script lock');
});

test('owner match is case-insensitive', () => {
  const h = fresh();
  h.setActiveUser(OWNER_EMAIL.toUpperCase());
  assert.equal(save(h, NEW_PIN).ok, true);
  assert.equal(pinProp(h), NEW_PIN);
});

test('changing the PIN replaces it and the old one stops working', () => {
  const h = fresh({ props: { PRINT_DESK_PIN: TEST_PIN } });
  assert.equal(save(h, NEW_PIN).ok, true);
  assert.equal(unlock(h, TEST_PIN).error.code, 'PIN_WRONG');
  assert.equal(unlock(h, NEW_PIN).ok, true);
});

test('refused for an empty active user (the anonymous web app) and for anyone but OWNER_EMAIL; nothing changes', () => {
  for (const who of ['', 'someone@example.com', 'owner@example.com.evil.test']) {
    const h = fresh({ props: { PRINT_DESK_PIN: TEST_PIN, GATE_FAILS: '[1,2]' } });
    h.setActiveUser(who);
    const logBefore = h.rows('log').length;
    const res = save(h, NEW_PIN);
    assert.equal(res.ok, false, who);
    assert.match(res.message, /Only the owner/);
    assert.equal(pinProp(h), TEST_PIN, `property untouched (${who})`);
    assert.equal(h.props.store.get('GATE_FAILS'), '[1,2]');
    assert.equal(h.rows('log').length, logBefore, 'nothing logged');
  }
});

test('refused before setup (no OWNER_EMAIL yet)', () => {
  const h = createHarness({ activeUser: OWNER_EMAIL });
  const res = save(h, NEW_PIN);
  assert.deepEqual(res, { ok: false, message: 'Run Print desk > Set up the desk first.' });
  assert.equal(pinProp(h), undefined);
});

test('saveDeskPin is not a web app action: doPost refuses it and ACTIONS does not list it', () => {
  const h = fresh();
  assert.equal(h.run("ACTIONS.indexOf('saveDeskPin')"), -1);
  for (const action of ['saveDeskPin', 'pin.set']) {
    assert.equal(h.call({ v: 1, action, pin: NEW_PIN, again: NEW_PIN }).error.code, 'BAD_REQUEST');
  }
  assert.equal(pinProp(h), undefined);
});

test('mismatch, missing, short, weak, too long and non-strings are refused in plain words; nothing stored', () => {
  const cases = [
    [NEW_PIN, 'test-pin-424243', /don't match/],
    ['', '', /both boxes/],
    ['   ', '   ', /both boxes/],
    [NEW_PIN, '', /both boxes/],
    ['k7m2p', 'k7m2p', /too short/],
    ['123456', '123456', /too easy/],
    ['password', 'password', /too easy/],
    ['121212', '121212', /too easy/],
    ['abcdefgh', 'abcdefgh', /too easy/],
    ['Print Desk', 'print desk', /don't match/],
    ['PRINT DESK', 'PRINT DESK', /too easy/],
    ['t'.repeat(10) + 'x'.repeat(55), 't'.repeat(10) + 'x'.repeat(55), /too long/],
    [123456789, 123456789, /both boxes/],
    [null, null, /both boxes/],
    [undefined, NEW_PIN, /both boxes/],
  ];
  const h = fresh({ props: { GATE_FAILS: '[1]' } });
  const logBefore = h.rows('log').length;
  for (const [a, b, re] of cases) {
    const res = save(h, a, b);
    assert.equal(res.ok, false, String(a));
    assert.match(res.message, re, String(a));
    assert.equal(pinProp(h), undefined, String(a));
  }
  assert.equal(h.props.store.get('GATE_FAILS'), '[1]', 'fails untouched on refusal');
  assert.equal(h.rows('log').length, logBefore, 'refusals log nothing');
  // Exactly 64 characters is accepted.
  const max = 'test-pin-' + 'q7'.repeat(27) + 'z';
  assert.equal(max.length, 64);
  assert.equal(save(h, max).ok, true);
});

test('whitespace is trimmed and both fields are NFC-normalised before comparing and storing', () => {
  const h = fresh();
  const composed = 'test-café-000000';
  const decomposed = 'test-café-000000';
  assert.notEqual(composed, decomposed);
  assert.equal(save(h, '  ' + decomposed + '\t', composed).ok, true);
  assert.equal(pinProp(h), composed);
  assert.equal(unlock(h, decomposed).ok, true);
  // Length counts after trimming: "  k7m2p  " is 5 characters.
  assert.match(save(h, '  k7m2p  ').message, /too short/);
  assert.equal(pinProp(h), composed);
});

test('saving clears GATE_FAILS and GATE_LOCKED_UNTIL (and nothing else but the PIN)', () => {
  const h = fresh({ props: { PRINT_DESK_PIN: TEST_PIN } });
  for (let i = 0; i < 5; i += 1) unlock(h, 'test-pin-999999');
  assert.equal(unlock(h, TEST_PIN).error.code, 'GATE_LOCKED');
  assert.ok(h.props.store.get('GATE_LOCKED_UNTIL'));
  const before = Object.fromEntries(h.props.store);
  assert.equal(save(h, NEW_PIN).ok, true);
  const after = Object.fromEntries(h.props.store);
  assert.equal(after.GATE_FAILS, undefined);
  assert.equal(after.GATE_LOCKED_UNTIL, undefined);
  const strip = (o) => {
    const c = { ...o };
    for (const k of ['PRINT_DESK_PIN', 'GATE_FAILS', 'GATE_LOCKED_UNTIL', 'DAY_COUNTERS']) delete c[k];
    return c;
  };
  assert.deepEqual(strip(after), strip(before));
  assert.equal(unlock(h, NEW_PIN).ok, true, 'unlocked with the new PIN');
});

test('DESK_OPEN=false: the PIN is saved and the answer says the desk stays closed', () => {
  const h = fresh({ props: { DESK_OPEN: 'false' } });
  const res = save(h, NEW_PIN);
  assert.equal(res.ok, true);
  assert.match(res.message, /^PIN saved\. The desk stays closed because DESK_OPEN/);
  assert.equal(pinProp(h), NEW_PIN);
  assert.equal(unlock(h, NEW_PIN).error.code, 'GATE_CLOSED');
});

test('BUSY lock: refused in plain words, nothing stored', () => {
  const h = fresh();
  h.lock.state.forceBusy = true;
  assert.deepEqual(save(h, NEW_PIN), { ok: false, message: 'The desk is busy. Please try again in a moment.' });
  h.lock.state.forceBusy = false;
  assert.equal(pinProp(h), undefined);
});

test('the PIN never appears in logs, events, console output, mail, dialogs or answers (nor its length or hash)', () => {
  const h = fresh();
  const answers = [];
  const tries = [
    [NEW_PIN, NEW_PIN + 'x'],
    [NEW_PIN, NEW_PIN],
    [NEW_PIN, NEW_PIN],
  ];
  for (const [a, b] of tries) answers.push(save(h, a, b));
  h.setActiveUser('someone@example.com');
  answers.push(save(h, NEW_PIN));
  h.setActiveUser(OWNER_EMAIL);
  h.fn('changeDeskPin')();
  h.fn('setupDesk')();
  h.fn('tick')();
  const hash = createHash('sha256').update(NEW_PIN).digest('hex');
  const everything = h.dumpState() + JSON.stringify(answers) + JSON.stringify(h.ui.dialogs) + JSON.stringify(h.ui.alerts);
  for (const needle of [NEW_PIN, NEW_PIN + 'x', hash, hash.toUpperCase()]) {
    assert.ok(!everything.includes(needle), 'leaked: ' + needle.slice(0, 6));
  }
  const pinRows = h.rows('log').filter((r) => r.code === 'PIN_SET');
  assert.equal(pinRows.length, 2);
  for (const r of pinRows) assert.equal(r.detail, '', 'no value, length or hash in the event');
  assert.ok(!h.console.some((l) => /PIN_SET.*\d/.test(l.text)), 'console carries no length');
});

test('setupDesk runs setup, then shows the PIN dialog', () => {
  const h = createHarness({ activeUser: OWNER_EMAIL });
  h.run(
    'var calls = []; var realSetup = setup; setup = function () { calls.push("setup:" + SpreadsheetApp.getUi().dialogs.length); return realSetup(); };',
  );
  h.fn('setupDesk')();
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(calls)')), ['setup:0'], 'setup ran first, before any dialog');
  assert.ok(h.sheet('tickets'), 'setup did its work');
  assert.equal(h.ui.dialogs.length, 1);
  assert.equal(h.ui.dialogs[0].title, 'Print desk PIN');
  assert.match(h.ui.dialogs[0].html, /The Sheet is set up\./);
  assert.match(h.ui.dialogs[0].html, /No PIN is set yet/);
  assert.equal(pinProp(h), undefined, 'setup never touches the PIN');
});

test('setupDesk with a usable PIN says so and offers to change it; a weak one says the desk stays closed', () => {
  const h = fresh({ props: { PRINT_DESK_PIN: TEST_PIN } });
  h.fn('setupDesk')();
  const html = h.ui.dialogs.at(-1).html;
  assert.match(html, /The Sheet was already set up\./);
  assert.match(html, /already set and works\. To change it/);
  assert.equal(pinProp(h), TEST_PIN);

  h.props.api.setProperty('PRINT_DESK_PIN', '123456');
  h.fn('changeDeskPin')();
  assert.match(h.ui.dialogs.at(-1).html, /too short or too easy, so the desk stays closed/);
});

test('setupDesk stops before the dialog when setup fails (e.g. a scope left unticked)', () => {
  const h = createHarness({ activeUser: OWNER_EMAIL });
  h.script.state.missingScopes = true;
  assert.throws(() => h.fn('setupDesk')(), /Authorization is required/);
  assert.equal(h.ui.dialogs.length, 0);
});

test('a non-owner opening the menu gets an alert, not the dialog', () => {
  const h = fresh();
  h.setActiveUser('someone@example.com');
  h.fn('changeDeskPin')();
  assert.equal(h.ui.dialogs.length, 0);
  assert.match(h.ui.alerts.at(-1).join(' '), /Only the owner/);
});

test('dialog page: two password inputs, rules in plain words, calls saveDeskPin, no external URLs, clears fields', () => {
  const h = fresh();
  h.fn('changeDeskPin')();
  const { html } = h.ui.dialogs[0];
  const inputs = [...html.matchAll(/<input\b[^>]*>/g)].map((m) => m[0]);
  assert.equal(inputs.length, 2);
  for (const i of inputs) {
    assert.match(i, /type="password"/);
    assert.match(i, /maxlength="64"/);
    assert.match(i, /autocomplete="new-password"/);
  }
  assert.match(html, /<label for="pin">/);
  assert.match(html, /<label for="again">/);
  assert.match(html, /8 or more characters, or a short phrase of 2-3 words/);
  assert.match(html, /Under 6 characters/);
  assert.match(html, /google\.script\.run[\s\S]*\.saveDeskPin\(pin\.value, again\.value\)/);
  assert.match(html, /withFailureHandler/);
  assert.match(html, /pin\.value = ""; again\.value = ""/, 'fields cleared on any result');
  assert.match(html, /msg\.textContent = /, 'answer shown as text, never as HTML');
  assert.ok(!/innerHTML|document\.write|eval\(/.test(html));
  assert.ok(!/https?:\/\/|\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(html), 'no external URL');
  assert.ok(!/<(link|img|iframe)\b|\bsrc=|@import|url\(/i.test(html), 'no external resource');
  assert.ok(!html.includes(TEST_PIN));
});

test('dialog text is HTML-escaped', () => {
  const h = fresh();
  const html = h.run('pinDialogHtml_(\'<b>"x" & \\\'y\\\'</b>\', "unset")');
  assert.ok(html.includes('<p>&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;</p>'));
  assert.ok(!html.includes('<b>"x"'));
});
