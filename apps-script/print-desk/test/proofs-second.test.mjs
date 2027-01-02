// One test per finding of the second opinion (T1 to T11) of 2027-01-02. Each failed before its fix. T5's mending is in
// proof-check-review.test.mjs, T10 in test-e2e/proofs.e2e.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN, OWNER_EMAIL } from './harness/load.mjs';
import { FAKE_AI_KEY, PROOF_FIXTURES, loadProofs } from './harness/claude.mjs';
import { makeTicket, unlock, setDayCounters, BASE_REQUEST } from './contract-lib.mjs';

const STICKER = { kind: 'other', title: 'Sticker: Library cat', modelLink: '', size: '3 inches', colors: ['any'], notes: 'A cat.', ideas: true };
/** A desk with a fake key. who: 'test' is where saving the key leaves it, 'everyone' is after the owner opened ideas. */
function desk({ key = true, who = 'everyone' } = {}) {
  const h = createHarness({ activeUser: OWNER_EMAIL });
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  if (key) h.fn('saveAiKey')(FAKE_AI_KEY);
  if (key && who !== 'test') h.fn('setAiIdeas')(who);
  h.setActiveUser('');
  return h;
}
const tick = (h, minutes = 5) => {
  h.clock.advanceMinutes(minutes);
  h.fn('tick')();
};
let uuid = 0;
const newId = () => `00000000-0000-4000-a000-${String((uuid += 1)).padStart(12, '0')}`;
const get = (h, t) => h.call({ v: 1, action: 'ticket.get', ticket: t.ticket, key: t.key });
const act = (h, t, action, extra = {}) => h.call({ v: 1, action, ticket: t.ticket, key: t.key, clientMsgId: newId(), hp: '', ...extra });
const row = (h, t) => h.rows('tickets').find((r) => Number(r.ticket) === t.ticket);
const logs = (h, code) => h.rows('log').filter((l) => l.code === code);
const day = (h) => JSON.parse(h.props.api.getProperty('DAY_COUNTERS')).proofSets || 0;
const month = (h) => JSON.parse(h.props.api.getProperty('PROOF_MONTH') || '{}').sets || 0;
const ideaFiles = (h) => [...h.drive.files.values()].filter((f) => /idea/.test(f.name));
const digests = (h) => h.mail.state.sent.filter((m) => m.subject === 'Print desk digest').map((m) => m.body);
/** Claude answers GETs (all, or only the results) with this status from now on. */
function getsAnswer(h, status, only = /./) {
  const real = h.claude.request;
  h.claude.request = (m, url, ...a) => (m === 'GET' && only.test(url) ? { status, headers: {}, body: '{"type":"error","error":{"type":"api_error"}}' } : real(m, url, ...a));
  return () => {
    h.claude.request = real;
  };
}
/** Runs fn as the owner with the Sheet open (the menu and its boxes). */
function asOwner(h, fn) {
  h.setActiveUser(OWNER_EMAIL);
  try {
    return fn();
  } finally {
    h.setActiveUser('');
  }
}
const testTicket = (h, which) => {
  const r = asOwner(h, () => h.fn('makeTestTicket')(which));
  assert.equal(r.ok, true, r.message);
  const n = Number(/#(\d+)/.exec(r.message)[1]);
  const mail = h.mail.state.sent.filter((m) => m.subject === `Print desk #${n}`)[0];
  return { ticket: n, key: /#\d+\.([\w-]+)/.exec(mail.body)[1], message: r.message };
};

// ---------------------------------------------------------------------------------------------- T1, T7: telling, once

test('T1: a set that can not be collected is logged once with its code; a clear no is a failed try', () => {
  for (const [status, only] of [[500, /./], [302, /\/results$/], [429, /./], [0, /./]]) {
    const h = desk();
    const t = makeTicket(h, STICKER);
    tick(h);
    const back = getsAnswer(h, status, only);
    if (!status) h.claude.request = () => { throw new Error('no answer'); };
    for (let i = 0; i < 24; i += 1) tick(h, 60);
    assert.equal(row(h, t).proof_state, 'drawing', `${status}: still waiting after a day`);
    const told = logs(h, 'PROOF_COLLECT_FAILED');
    assert.equal(told.length, 1, `${status}: one line, not one a run`);
    assert.equal(Number(told[0].ticket), t.ticket);
    assert.match(told[0].detail, new RegExp(`HTTP ${status}\\b`));
    back();
    tick(h);
    assert.equal(row(h, t).proof_state, 'waiting', `${status}: and the set is still there afterwards`);
  }
  for (const [status, only] of [[400, /./], [410, /\/results$/], [404, /\/results$/]]) {
    const h = desk();
    const t = makeTicket(h, STICKER);
    tick(h);
    const back = getsAnswer(h, status, only);
    tick(h);
    assert.match(logs(h, 'PROOF_FAILED')[0].detail, new RegExp(String(status)));
    back();
    tick(h);
    tick(h);
    assert.equal(row(h, t).proof_state, 'waiting', `${status}: the second try worked`);
    assert.equal(h.claude.requests.length, 2);
  }
});

test('T7: a spell of 429 is one log line, and after some hours Brian hears to check the key and the credits', () => {
  const h = desk();
  const t = makeTicket(h, STICKER);
  const real = h.claude.request;
  const busy = (m, ...a) => (m === 'POST' ? { status: 429, headers: {}, body: '{"type":"error","error":{"type":"rate_limit_error"}}' } : real(m, ...a));
  h.claude.request = busy;
  for (let i = 0; i < 36; i += 1) tick(h); // three hours
  assert.equal(row(h, t).proof_state, 'drawing');
  assert.equal(logs(h, 'PROOF_ASK_FAILED').length, 1);
  assert.equal(day(h), 0, 'none of them counted');
  for (let i = 0; i < 24; i += 1) tick(h); // five
  assert.equal(row(h, t).proof_state, 'needs brian');
  assert.match(row(h, t).proof_why, /HTTP 429\)\. Check the AI key and the credits\./);
  assert.equal(logs(h, 'PROOF_ASK_FAILED').length, 1);

  // A spell ends with the first yes: a new one later starts counting again.
  h.claude.request = real;
  const b = makeTicket(h, { ...STICKER, email: 'sam@example.com' });
  tick(h);
  tick(h);
  assert.equal(row(h, b).proof_state, 'waiting');
  h.claude.request = busy;
  const c = makeTicket(h, { ...STICKER, email: 'kim@example.com' });
  tick(h);
  tick(h);
  assert.equal(row(h, c).proof_state, 'drawing');
  assert.equal(logs(h, 'PROOF_ASK_FAILED').length, 2);

  // 529 is Claude being overloaded, not the key: also one line, but no alarm.
  const o = desk();
  const u = makeTicket(o, STICKER);
  o.claude.request = () => ({ status: 529, headers: {}, body: '{}' });
  for (let i = 0; i < 12 * 8; i += 1) tick(o);
  assert.equal(row(o, u).proof_state, 'drawing');
  assert.equal(logs(o, 'PROOF_ASK_FAILED').length, 1);
});

// ---------------------------------------------------------------------------------------------- T2, T3, T6: files

test('T2: with a tab that can not be used no file is written, and the ticket is left alone for an hour', () => {
  for (const breakIt of [(h) => (h.sheet('proofs').name = 'proofs (old)'), (h) => h.sheet('proofs')._set(1, 5, 'notes'), (h) => h.sheet('uploads')._set(1, 1, 'uploads')]) {
    const h = desk();
    const t = makeTicket(h, STICKER);
    tick(h);
    breakIt(h);
    for (let i = 0; i < 12; i += 1) tick(h);
    assert.equal(ideaFiles(h).length, 0, 'not one file');
    assert.equal(logs(h, 'PROOF_ERROR').length, 1, 'one try in the hour');
    tick(h);
    assert.equal(logs(h, 'PROOF_ERROR').length, 2, 'then again');
    assert.equal(row(h, t).proof_state, 'drawing');
  }
  // One ticket in trouble doesn't hold up the next.
  const h = desk();
  const bad = makeTicket(h, STICKER);
  const good = makeTicket(h, { ...STICKER, email: 'sam@example.com' });
  tick(h);
  h.run(`(function () { const real = proofFolder_; proofFolder_ = function (t, n) { if (n === ${bad.ticket}) throw new Error('x'); return real.apply(null, arguments); }; })()`);
  for (let i = 0; i < 6; i += 1) tick(h);
  assert.equal(logs(h, 'PROOF_ERROR').length, 1);
  assert.equal(row(h, good).proof_state, 'waiting');
});

test('T3: accents, curly quotes and dashes survive the way back from Drive', () => {
  const h = desk();
  const svg = loadProofs('1-sticker')[0].svg.replace('</svg>', '<text x="9" y="70" font-family="Desk Round" font-size="4" fill="#000000">Mom’s Café – Übergröße</text></svg>');
  h.claude.next({ proofs: [1, 2, 3].map(() => ({ name: 'a', note: 'b', svg })) });
  const t = makeTicket(h, STICKER);
  tick(h);
  tick(h);
  h.cache.evictAll();
  assert.match(get(h, t).data.proofs.sets[0].ideas[0].svg, /Mom’s Café – Übergröße/);
  act(h, t, 'proof.pick', { pick: '1.1' });
  h.cache.evictAll();
  tick(h, 61);
  assert.match(digests(h).at(-1), /Mom’s Café – Übergröße/);
});

test('T6: the saved and the approved file say what they are and how big: xmlns, and width and height in mm', () => {
  const h = desk();
  const bare = '<svg viewBox="0 0 76.2 50.8"><rect id="cut" x="1" y="1" width="74" height="48" fill="#ffffff"/></svg>';
  const own = "<svg width='300' viewBox='0 0 60 40' height=\"200px\" xmlns='http://www.w3.org/2000/svg'><rect id='cut' x='1' y='1' width='58' height='38' fill='#ffffff'/></svg>";
  h.claude.next({ proofs: [bare, own, loadProofs('1-sticker')[0].svg].map((svg) => ({ name: 'a', note: 'b', svg })) });
  const t = makeTicket(h, STICKER);
  tick(h);
  tick(h);
  act(h, t, 'proof.pick', { pick: '1.1' });
  const text = (name) => h.drive.files.get([...h.drive.files].find(([, f]) => f.name === name)[0]).bytes.toString('utf8');
  const NS = 'xmlns="http://www.w3.org/2000/svg"';
  assert.ok(text('APPROVED idea 1-1.svg').startsWith(`<svg ${NS} width="76.2mm" height="50.8mm" viewBox="0 0 76.2 50.8"><rect id="cut" x="1" y="1" width="74"`));
  assert.ok(text('idea 1-2.svg').startsWith(`<svg ${NS} width="60mm" height="40mm" viewBox='0 0 60 40'>`), 'its own numbers give way');
  for (const f of ideaFiles(h)) assert.equal(f.bytes.toString('utf8').match(/<svg[^>]*>/)[0].match(/\b(xmlns|width|height)=/g).length, 3);
  // Every real drawing still passes the gate once it is a file, and keeps everything else as it was.
  for (const [name, kind] of Object.entries(PROOF_FIXTURES)) {
    for (const p of loadProofs(name)) {
      const out = h.run(`(function (svg, kind) { const s = proofMend(svg, kind); const c = proofCheck(s, kind); const f = proofFile_(s, c.size); const d = proofCheck(f, kind); return { bad: d.bad, size: d.size === c.size, rest: s.slice(s.indexOf('>')) === f.slice(f.indexOf('>')) }; })(${JSON.stringify(p.svg)}, ${JSON.stringify(kind)})`);
      assert.deepEqual({ ...out, bad: [...out.bad] }, { bad: [], size: true, rest: true }, p.name);
    }
  }
});

// ---------------------------------------------------------------------------------------------- T4: a safe first day

test('T4: saving the key opens nothing to visitors; opening is its own choice, and the box says how things stand', () => {
  const h = desk({ key: false });
  const box = () => asOwner(h, () => (h.fn('changeAiKey')(), h.html.outputs.at(-1).getContent()));
  const offered = () => h.call({ v: 1, action: 'gate.unlock', pin: TEST_PIN, hp: '' }).data.ideas === true;
  assert.match(box(), /Right now: off\. No key is saved/);
  const saved = asOwner(h, () => h.fn('saveAiKey')(FAKE_AI_KEY));
  assert.match(saved.message, /^Key saved\..*Print desk > AI ideas: draw me a test/);
  assert.match(saved.state, /^Right now: only you/);
  assert.equal(offered(), false);
  const v = makeTicket(h, STICKER);
  assert.equal(row(h, v).proof_state, '', 'a visitor gets an ordinary ticket');
  assert.match(box(), /Right now: only you/);

  const open = asOwner(h, () => h.fn('setAiIdeas')('everyone'));
  assert.match(open.message, /open to everyone/i);
  assert.equal(offered(), true);
  assert.match(box(), /Right now: open to everyone/);
  assert.match(asOwner(h, () => h.fn('saveAiKey')(FAKE_AI_KEY)).state, /open to everyone/, 'a new key changes nothing else');

  // Back to only you: what was started goes on, new visitors see nothing.
  const going = makeTicket(h, { ...STICKER, email: 'sam@example.com' });
  asOwner(h, () => h.fn('setAiIdeas')('test'));
  assert.equal(offered(), false);
  tick(h);
  tick(h);
  assert.equal(row(h, going).proof_state, 'waiting');
  assert.equal(act(h, going, 'proof.change', { pick: '1.1', body: 'bluer' }).data.proofs.state, 'drawing');

  assert.match(asOwner(h, () => h.fn('setAiIdeas')('off')).state, /^Right now: off\. Your key is kept/);
  tick(h);
  assert.match(row(h, going).proof_why, /switched off/);
  for (const odd of ['true', 'yes', 'on', 'evryone', '1']) {
    h.props.api.setProperty('PROOFS_OPEN', odd);
    assert.equal(h.run('proofsMode_()'), 'off', `${odd}: a word we don't know is off`);
  }
  for (const bad of [true, false, '', 'maybe', null, undefined, { a: 1 }]) assert.equal(asOwner(h, () => h.fn('setAiIdeas')(bad)).ok, false);
  assert.equal(h.fn('setAiIdeas')('everyone').ok, false, 'only the owner');
});

test('T4: "draw me a test" makes a real ticket for the owner, three kinds on one day, and goes the whole way', () => {
  const h = desk({ who: 'test' });
  asOwner(h, () => h.fn('drawTestIdeas')());
  const page = h.html.outputs.at(-1).getContent();
  for (const w of ['sticker', 'vinyl', 'print']) assert.ok(page.includes(`data-run="makeTestTicket" data-value="${w}"`), w);
  const made = ['sticker', 'vinyl', 'print'].map((w) => testTicket(h, w));
  assert.match(made[0].message, /two emails/i);
  tick(h);
  tick(h);
  const sent = h.claude.requests.map((r) => r.requests[0].params.messages[0].content);
  assert.match(sent[0], /Kind: Sticker\n[\s\S]*Mom's Café & Books/);
  assert.match(sent[1], /Kind: Vinyl decal\n/);
  assert.match(sent[2], /Kind: 3D print\n/);
  assert.ok(!JSON.stringify(h.claude.requests).includes(OWNER_EMAIL));
  for (const t of made) {
    const r = row(h, t);
    assert.deepEqual([r.requester_email, r.proof_state, r.status], [OWNER_EMAIL, 'waiting', 'new']);
    assert.equal(get(h, t).data.proofs.sets[0].ideas.length, 3);
    assert.equal(h.mail.state.sent.filter((m) => m.to === OWNER_EMAIL && m.subject === `Print desk #${t.ticket}`).length, 2, 'one now, one when they are ready');
  }
  assert.equal(day(h), 3, 'they count');
  assert.equal(JSON.parse(h.props.api.getProperty('DAY_COUNTERS')).tickets, 3);
  assert.equal(act(h, made[0], 'proof.pick', { pick: '1.2' }).data.proofs.state, 'approved');
  assert.equal(h.props.state.unlockedWrites.length, 0);

  // The one-a-day rule still holds on the form, also for the owner's address; the tests don't use it up.
  asOwner(h, () => h.fn('setAiIdeas')('everyone'));
  const send = () => {
    const session = unlock(h);
    h.clock.advanceSeconds(20);
    return h.call({ v: 1, action: 'submit', session, hp: '', request: { ...BASE_REQUEST, ...STICKER, email: OWNER_EMAIL } });
  };
  assert.equal(send().ok, true);
  assert.equal(send().error.scope, 'email');
});

test('T4: the test says in plain words why it can not run, and nobody else can run it', () => {
  const h = desk({ key: false });
  const ask = (w = 'sticker') => asOwner(h, () => h.fn('makeTestTicket')(w));
  const before = h.rows('tickets').length;
  assert.match(ask().message, /no key yet/i);
  asOwner(h, () => h.fn('drawTestIdeas')());
  assert.match(h.ui.alerts.at(-1)[1], /no key yet/i);
  asOwner(h, () => h.fn('saveAiKey')(FAKE_AI_KEY));
  assert.equal(ask('boat').ok, false);
  assert.equal(ask('constructor').ok, false);
  assert.equal(h.fn('makeTestTicket')('sticker').ok, false, 'nobody signed in');
  h.setActiveUser('someone@example.com');
  assert.equal(h.fn('makeTestTicket')('sticker').ok, false);
  h.setActiveUser('');
  assert.equal(h.call({ v: 1, action: 'makeTestTicket', which: 'sticker' }).error.code, 'BAD_REQUEST');
  asOwner(h, () => h.fn('setAiIdeas')('off'));
  assert.match(ask().message, /switched off/);
  asOwner(h, () => h.fn('setAiIdeas')('test'));
  h.props.api.setProperty('DESK_OPEN', 'false');
  assert.match(ask().message, /desk is closed/);
  h.props.api.deleteProperty('DESK_OPEN');
  setDayCounters(h, { proofSets: 12 });
  assert.match(ask().message, /12 sets .*today/);
  setDayCounters(h, { proofSets: 0, tickets: 15 });
  assert.match(ask().message, /today/);
  setDayCounters(h, { proofSets: 0, tickets: 0 });
  h.sheet('proofs').name = 'old';
  assert.match(ask().message, /Set up the desk/);
  assert.equal(h.rows('tickets').length, before);
  h.sheet('old').name = 'proofs';
  assert.equal(ask().ok, true);
});

// ---------------------------------------------------------------------------------------------- T5: fewer sets thrown away

test('T5: the prompt names every setting the gate allows, and the usual slips', () => {
  const h = desk();
  makeTicket(h, STICKER);
  tick(h);
  const { system } = h.claude.requests[0].requests[0].params;
  const line = system.split('\n').find((l) => l.startsWith('- Allowed settings: '));
  for (const k of h.run('PROOF_ATTRS.join(" ")').split(' ')) assert.match(line, new RegExp(`[ "]${k}[",.;]`), k);
  for (const slip of ['<?xml', 'version', 'class', 'stroke-dasharray', 'font-style', 'opacity', 'preserveAspectRatio', '#fff', 'sans-serif', '&amp;', 'three decimals in the viewBox', 'stroke-width of 0']) assert.ok(system.includes(slip), slip);
  assert.ok(!/\{settings\}/.test(system));
});

// ---------------------------------------------------------------------------------------------- T8: the digest

test('T8: a new ticket that is with the AI says so; an ordinary one does not', () => {
  const h = desk();
  const a = makeTicket(h, STICKER);
  const b = makeTicket(h, { kind: 'reprint', title: 'Plain', email: 'sam@example.com' });
  tick(h);
  const d = digests(h)[0];
  const part = (t) => new RegExp(`- #${t.ticket} [^]*?(?=\\n- #|\\n\\n)`).exec(d)[0];
  assert.match(part(a), /\n {4}AI ideas: nothing for you yet\./);
  assert.doesNotMatch(part(b), /AI ideas/);
});

test('T8: ideas nobody looked at for a week, or whose email failed for good, are one line under Needs you', () => {
  const needs = (h) => digests(h).filter((b) => /NEEDS YOU/.test(b));
  const h = desk();
  const t = makeTicket(h, STICKER);
  for (let i = 0; i < 6 * 24; i += 1) tick(h, 60);
  assert.equal(needs(h).length, 0);
  for (let i = 0; i < 20 * 24; i += 1) tick(h, 60);
  assert.equal(needs(h).length, 1, 'once');
  assert.match(needs(h)[0], new RegExp(`- #${t.ticket}: The ideas have waited a week for an answer\\.`));
  assert.equal(row(h, t).proof_state, 'waiting', 'nothing else changes');

  const g = desk();
  const u = makeTicket(g, STICKER);
  tick(g);
  g.run("(function () { const real = MailApp.sendEmail; MailApp.sendEmail = function (o) { if (/^Three ideas/.test(o.body)) throw new Error('x'); return real.call(MailApp, o); }; })()");
  for (let i = 0; i < 30; i += 1) tick(g);
  assert.equal(needs(g).length, 1);
  assert.match(needs(g)[0], new RegExp(`- #${u.ticket}: Three ideas are ready, but the email about them could not be sent\\.`));
  for (let i = 0; i < 10 * 24; i += 1) tick(g, 60);
  assert.equal(needs(g).length, 1, 'still one');
});

// ---------------------------------------------------------------------------------------------- T9: what it costs

test('T9: every set that came back logs its output tokens, good or not', () => {
  const h = desk();
  h.claude.next({ stop: 'max_tokens' });
  const t = makeTicket(h, STICKER);
  for (let i = 0; i < 4; i += 1) tick(h);
  assert.equal(row(h, t).proof_state, 'waiting');
  assert.deepEqual(logs(h, 'PROOF_TOKENS').map((l) => [Number(l.ticket), l.detail]), [[t.ticket, 'set 1: 9000 output tokens'], [t.ticket, 'set 1: 9000 output tokens']]);
  act(h, t, 'proof.change', { pick: '1.1', body: 'x' });
  tick(h);
  tick(h);
  assert.equal(logs(h, 'PROOF_TOKENS').at(-1).detail, 'set 2: 9000 output tokens');
});

test('T9: 120 sets a month by default, counted beside the day, back to zero with the new month; over it goes to Brian', () => {
  const h = desk();
  assert.equal(h.run("proofSetLimit_('LIMIT_PROOF_SETS_PER_MONTH')"), 120);
  const first = makeTicket(h, STICKER);
  h.claude.next({ http: 429 });
  tick(h);
  assert.deepEqual([day(h), month(h)], [0, 0], 'given back with the day');
  tick(h);
  assert.deepEqual([day(h), month(h)], [1, 1]);
  tick(h);
  const now = JSON.parse(h.props.api.getProperty('PROOF_MONTH'));
  h.props.store.set('PROOF_MONTH', JSON.stringify({ ...now, sets: 120 }));
  const b = makeTicket(h, { ...STICKER, email: 'sam@example.com' });
  tick(h);
  assert.equal(h.claude.requests.length, 1);
  assert.match(row(h, b).proof_why, /This month's 120 sets of AI ideas are used up\./);
  assert.match(asOwner(h, () => h.fn('makeTestTicket')('sticker')).message, /120 sets .*month/);
  assert.equal(act(h, first, 'proof.pick', { pick: '1.1' }).data.proofs.state, 'approved', 'what is there can still be picked');
  while (h.run('todayLocal_().slice(0, 7)') === now.month) h.clock.advanceMinutes(1440);
  const c = makeTicket(h, { ...STICKER, email: 'kim@example.com', needBy: '' });
  tick(h);
  tick(h);
  assert.equal(row(h, c).proof_state, 'waiting');
  assert.equal(month(h), 1);
  h.props.api.setProperty('LIMIT_PROOF_SETS_PER_MONTH', '0');
  assert.equal(h.run("proofSetLimit_('LIMIT_PROOF_SETS_PER_MONTH')"), 0, 'and 0 means none');
  assert.equal(h.props.state.unlockedWrites.length, 0);
});

// ---------------------------------------------------------------------------------------------- T11: the right answer on the right ticket

test("T11: an answer carries its ticket and round, and another ticket's answer is not taken", () => {
  const h = desk();
  const a = makeTicket(h, STICKER);
  const b = makeTicket(h, { ...STICKER, title: 'Vinyl decal: Kayak', email: 'sam@example.com' });
  tick(h);
  const ids = h.claude.requests.map((r) => r.requests[0].custom_id);
  assert.deepEqual(ids, [`ticket-${a.ticket}-set-1`, `ticket-${b.ticket}-set-1`]);
  for (const id of ids) assert.match(id, /^[a-zA-Z0-9_-]{1,64}$/);
  for (const r of h.claude.requests) assert.ok(!JSON.stringify(r.requests[0].params).includes(String(a.ticket)), 'not in what Claude reads');
  // The two batch ids swapped in the Sheet: neither ticket gets the other's pictures.
  const [x, y] = [row(h, a).sys_proof_batch, row(h, b).sys_proof_batch];
  h.apiWrite('tickets', a.row, 'sys_proof_batch', y);
  h.apiWrite('tickets', b.row, 'sys_proof_batch', x);
  tick(h);
  assert.equal(h.rows('proofs').length, 0);
  assert.equal(logs(h, 'PROOF_FAILED').length, 2);
  // And the answer of an earlier round is not taken for this one.
  tick(h);
  tick(h);
  act(h, a, 'proof.change', { pick: '1.1', body: 'x' });
  tick(h);
  h.apiWrite('tickets', a.row, 'sys_proof_batch', h.claude.batches.keys().next().value);
  tick(h);
  assert.equal(h.rows('proofs').filter((r) => Number(r.round) === 2).length, 0);
});
