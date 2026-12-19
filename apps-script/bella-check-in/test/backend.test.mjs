import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { load } from '../dev/google.mjs';

const plain = (x) => JSON.parse(JSON.stringify(x));
const { ctx } = load(), S = plain(ctx.DEFAULT_SETTINGS);
const el = (dates, today, over = {}) => ctx.eligibility_(dates, today, { ...S, ...over });
const five = ['2026-07-06', '2026-08-08', '2026-09-05', '2026-10-10', '2026-11-07'];

test('first visit is fine', () => { const e = el([], '2026-12-18'); assert.equal(e.ok, true); assert.equal(e.last, null); });
test('once a calendar month', () => {
  assert.equal(el(['2026-12-01'], '2026-12-18').ok, false);
  assert.equal(el(['2026-12-01'], '2026-12-18').next, '2027-01-01');
  assert.equal(el(['2026-12-31'], '2027-01-01').ok, true);
});
test('waiting a set number of days', () => {
  const s = { spacing: { mode: 'days', days: 30 } };
  assert.equal(el(['2026-12-01'], '2026-12-30', s).next, '2026-12-31');
  assert.equal(el(['2026-12-01'], '2026-12-30', s).ok, false);
  assert.equal(el(['2026-12-01'], '2026-12-31', s).ok, true);
  assert.equal(el(['2028-02-01'], '2028-02-02', s).next, '2028-03-02');
});
test('five in a row, then three full months off', () => {
  const e = el(five, '2026-12-18');
  assert.deepEqual([e.ok, e.why, e.next, e.streak], [false, 'rest', '2027-03-01', 5]);
  assert.equal(el(five, '2027-02-28').ok, false);
  assert.equal(el(five, '2027-03-01').ok, true);
  assert.equal(el(five, '2027-03-01').streak, 0);
});
test('four in a row is fine, and a missed month starts over', () => {
  assert.equal(el(five.slice(1), '2026-12-18').ok, true);
  assert.equal(el(five.slice(1), '2026-12-18').streak, 4);
  assert.equal(el(['2026-06-01', '2026-07-01', '2026-09-01', '2026-10-01', '2026-11-01'], '2026-12-01').ok, true);
});
test('being served during a break never makes it longer', () => {
  assert.equal(el([...five, '2026-12-02'], '2026-12-18').next, '2027-03-01');
  assert.equal(el([...five, '2027-02-10'], '2027-03-01').ok, true);
});
test('after the break the count starts again at 1', () => assert.equal(el([...five, '2027-03-04'], '2027-03-20').streak, 1));
test('a run over New Year', () => assert.equal(el(['2026-10-01', '2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01'], '2027-03-01').next, '2027-06-01'));
test('break rule switched off', () => assert.equal(el(five, '2026-12-18', { streak: { on: false, max: 5, rest: 3 } }).ok, true));
test('two visits in one month count as one month', () => assert.equal(el(['2026-11-01', '2026-11-20'], '2026-12-01').streak, 1));
test('future dates are ignored', () => assert.equal(el(['2027-05-01'], '2026-12-18').ok, true));
test('item limits', () => {
  assert.deepEqual(plain(ctx.overLimits_({ tops: 6 }, S)), ['Tops: 1 over']);
  assert.equal(ctx.overLimits_({ tops: 5 }, S).length, 0);
  assert.equal(ctx.overLimits_({ tops: 2, bag: 2 }, { ...S, totalLimit: 3 }).length, 1);
  assert.deepEqual(plain(ctx.cleanItems_({ tops: 2, nope: 4, bag: -1, shoes: 1.5 }, S)), { tops: 2 });
});
test('matching people', () => {
  const P = [['a', 'Renée', 'O’Neal', '03-14'], ['b', 'June', 'Madeup', '01-30'], ['c', 'June', 'Madeup', '09-12'], ['d', 'Marie', 'Pretend', '']].map(([id, first, last, bday]) => ({ id, first, last, bday }));
  const m = (first, last, bday) => plain(ctx.matchPeople_({ first, last, bday }, P));
  assert.equal(m('June', 'Madeup', '09-12').sure, 'c');
  assert.equal(m('June', 'Madeup', '').sure, null);
  assert.equal(m('June', 'Madeup', '').maybe.length, 2);
  assert.deepEqual(m('Marie', 'Pretend', '05-05'), { sure: null, maybe: ['d'] });
  assert.deepEqual(m('Mraie', 'Pretend', '05-05'), { sure: null, maybe: ['d'] });
  assert.deepEqual(m('Zoe', 'Nobody', '01-01'), { sure: null, maybe: [] });
  assert.equal(m('Renee', "O'Neal", '03-14').sure, 'a');
});

const id = () => crypto.randomUUID(), code = (r) => (r.ok ? 'OK' : r.error.code);
function desk(ai) {
  const g = load({ now: '2026-12-18T17:00:00Z', ai });
  assert.equal(g.ctx.saveCode_('tablet', 'front door 7'), '');
  assert.equal(g.ctx.saveCode_('staff', 'back room 9'), '');
  const login = (role, c) => g.call({ action: 'login', role, code: c });
  const t = login('tablet', 'front door 7').data.token, s = login('staff', 'back room 9').data.token;
  return { ...g, t, s, login, staff: (action, q) => g.call({ action, token: s, ...q }), tab: (action, q) => g.call({ action, token: t, ...q }) };
}
test('closed until the codes are set; weak or equal codes are refused', () => {
  const g = load();
  assert.equal(code(g.call({ action: 'login', role: 'staff', code: 'x' })), 'CLOSED');
  for (const c of ['short', '12345678', 'aaaaaaaaa', 'password1', 'abcabcabc']) assert.notEqual(g.ctx.saveCode_('staff', c), '', c);
  g.ctx.saveCode_('staff', 'back room 9');
  assert.notEqual(g.ctx.saveCode_('tablet', 'back room 9'), '');
});
test('codes are never stored as typed', () => { const d = desk(); assert.ok(![...d.props.values()].some((v) => v.includes('room 9') || v.includes('door 7'))); });
test('the tablet can add a sign-in and read NOTHING', () => {
  const d = desk(); d.staff('demo');
  for (const a of ['board', 'search', 'finish', 'status', 'settings', 'demo']) assert.equal(code(d.tab(a, { q: 'a' })), 'SIGN_IN', a);
  const known = d.tab('checkin', { id: id(), first: 'Rosa', last: 'Sample', bday: '03-14' });
  const unknown = d.tab('checkin', { id: id(), first: 'New', last: 'Person', bday: '' });
  assert.deepEqual(known, { ok: true, data: {} });
  assert.deepEqual(known, unknown);
});
test('missing, altered, old-code and expired sign-ins all fail', () => {
  const d = desk();
  assert.equal(code(d.call({ action: 'board' })), 'SIGN_IN');
  assert.equal(code(d.call({ action: 'board', token: d.s.slice(0, -1) + (d.s.endsWith('0') ? '1' : '0') })), 'SIGN_IN');
  assert.equal(code(d.call({ action: 'board', token: d.t.replace('tablet', 'staff') })), 'SIGN_IN');
  d.ctx.saveCode_('staff', 'another code 3');
  assert.equal(code(d.staff('board')), 'SIGN_IN');
  const e = desk(); e.clock.now += 13 * 3600000;
  assert.equal(code(e.staff('board')), 'SIGN_IN');
});
test('eight wrong codes lock that screen only, for 15 minutes', () => {
  const d = desk();
  for (let i = 0; i < 8; i++) assert.equal(code(d.login('staff', 'nope nope')), 'WRONG_CODE');
  assert.equal(code(d.login('staff', 'back room 9')), 'LOCKED');
  assert.equal(code(d.login('tablet', 'front door 7')), 'OK');
  d.clock.now += 16 * 60000;
  assert.equal(code(d.login('staff', 'back room 9')), 'OK');
});
test('whole visit: sign in, appear, log items, next date, undo', () => {
  const d = desk(); d.staff('demo');
  const v = id(), me = { id: v, first: 'rosa', last: 'sample', bday: '03-14' };
  d.tab('checkin', me); d.tab('checkin', me); d.tab('checkin', { ...me, id: id() });
  let b = d.staff('board').data;
  assert.equal(b.waiting.length, 1, 'signing in twice shows once');
  const w = b.waiting[0];
  assert.deepEqual([w.client.first, w.client.now.ok, w.client.after, w.client.history.length], ['Rosa', true, '2027-01-01', 2]);
  assert.deepEqual(d.staff('board', { rev: b.rev, day: b.day }).data, { same: true });
  assert.equal(code(d.staff('finish', { visit: v, client: w.client.id, items: { tops: 2, shoes: 1 } })), 'OK');
  assert.equal(code(d.staff('finish', { visit: v, client: w.client.id, items: {} })), 'ALREADY');
  b = d.staff('board').data;
  assert.deepEqual([b.waiting.length, b.done[0].total], [0, 3]);
  d.staff('status', { visit: v, to: 'waiting' });
  assert.equal(d.staff('board').data.waiting.length, 1);
  d.staff('status', { visit: v, to: 'left' });
  assert.equal(d.staff('board').data.waiting.length, 0);
});
test('a break and item limits advise, then let staff decide', () => {
  const d = desk(); d.staff('demo');
  const v = id(); d.tab('checkin', { id: v, first: 'Dana', last: 'Example', bday: '07-22' });
  const c = d.staff('board').data.waiting[0].client;
  assert.deepEqual([c.now.ok, c.now.why, c.now.next, c.now.streak], [false, 'rest', '2027-03-01', 5]);
  assert.equal(code(d.staff('finish', { visit: v, client: c.id, items: { tops: 1 } })), 'NEEDS_REASON');
  assert.equal(code(d.staff('finish', { visit: v, client: c.id, items: { tops: 9 }, anyway: true, reason: 'Job interview' })), 'OK');
  assert.equal(d.staff('board').data.done[0].reason, 'Served anyway: Job interview');
});
test('a new person, and a known name with no birthday yet', () => {
  const d = desk(); d.staff('demo');
  const v = id(), w = id();
  d.tab('checkin', { id: v, first: 'Zed', last: 'Brandnew', bday: '05-05' });
  d.tab('checkin', { id: w, first: 'Marie', last: 'Pretend', bday: '06-06' });
  const b = d.staff('board').data.waiting;
  assert.deepEqual([b[0].client, b[0].maybe.length, b[1].client, b[1].maybe[0].first], [null, 0, null, 'Marie']);
  assert.equal(code(d.staff('finish', { visit: v, client: 'new', items: { dress: 1 } })), 'OK');
  assert.equal(code(d.staff('finish', { visit: w, client: b[1].maybe[0].id, items: { tops: 1 } })), 'OK');
  assert.equal(d.staff('search', { q: 'brandnew zed' }).data.clients[0].bday, '05-05');
  assert.equal(d.staff('search', { q: 'pret' }).data.clients[0].bday, '06-06');
});
test('paper entry for an earlier day, saved once', () => {
  const d = desk(); d.staff('demo');
  const find = () => d.staff('search', { q: 'rosa' }).data.clients[0], q = { id: id(), date: '2026-12-10', client: find().id, items: { tops: 1 } };
  assert.equal(code(d.staff('finish', q)), 'OK'); assert.equal(code(d.staff('finish', q)), 'OK');
  assert.deepEqual([find().history.length, find().now.ok], [3, false]);
  assert.equal(code(d.staff('finish', { ...q, id: id(), date: '2027-01-01' })), 'BAD_REQUEST');
  assert.equal(code(d.staff('finish', { id: id(), date: '2026-12-11', client: 'new', first: 'Pat', last: 'Paper', items: { bag: 1 } })), 'OK');
  assert.equal(d.staff('search', { q: 'pat' }).data.clients.length, 1);
});
test('nothing taken does not count, unless the setting says so', () => {
  const d = desk(); d.staff('demo');
  const find = () => d.staff('search', { q: 'rosa' }).data.clients[0];
  d.staff('finish', { id: id(), date: '2026-12-10', client: find().id, items: {} });
  assert.equal(find().now.ok, true);
  assert.equal(code(d.staff('settings', { settings: { ...d.staff('board').data.settings, emptyCounts: true } })), 'OK');
  assert.equal(find().now.ok, false);
});
test('settings are checked', () => {
  const d = desk(), s = d.staff('board').data.settings;
  const bad = [null, { ...s, items: [] }, { ...s, streak: { on: true, max: 0, rest: 3 } }, { ...s, items: [{ id: 'a', name: '', limit: 1 }] },
    { ...s, items: [{ id: 'a', name: 'x', limit: 1 }, { id: 'a', name: 'y', limit: 1 }] }, { ...s, spacing: { mode: 'days', days: 'x' } }];
  for (const settings of bad) assert.equal(code(d.staff('settings', { settings })), 'BAD_SETTINGS');
});
test('typed text never becomes a formula, and junk is refused', () => {
  const d = desk();
  assert.equal(code(d.tab('checkin', { id: id(), first: '=HYPERLINK("x")', last: '+1', bday: '99-99' })), 'OK');
  assert.equal(d.staff('board').data.waiting[0].first, '=HYPERLINK("x")');
  for (const q of [{ action: 'nope' }, { action: 'constructor' }, {}]) assert.equal(code(d.call(q)), 'BAD_REQUEST');
  assert.equal(code(d.tab('checkin', { id: id(), first: 'A', last: '' })), 'BAD_REQUEST');
  assert.equal(code(d.tab('checkin', { id: '../x', first: 'A', last: 'B' })), 'BAD_REQUEST');
  assert.equal(JSON.parse(d.ctx.doPost({}).text).ok, false);
});
test('starting over with made-up people only works in the test version', () => { const d = desk(); d.props.set('TEST', 'false'); assert.equal(code(d.staff('demo')), 'NOT_TEST'); });
test('the day is Clarksville’s, not London’s', () => {
  const d = desk(); d.clock.now = +new Date('2026-12-19T04:30:00Z');
  assert.equal(d.call({ action: 'board', token: d.login('staff', 'back room 9').data.token }).data.day, '2026-12-18');
});

/* ---------- feedback helper ---------- */
function helped(answer = () => ({ body: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Which part?' }] } })) {
  const sent = [], d = desk((url, o) => { sent.push({ url, o, body: JSON.parse(o.payload) }); return answer(sent.length); });
  d.props.set('AI_KEY', 'sk-ant-test-key'); d.props.set('TESTER', 'Alex');
  const chat = id(), say = (text, q) => d.staff('feedback', { id: id(), chat, screen: 'today', text, ...q });
  return { ...d, sent, chat, say };
}
test('helper: off without a key, and off for good once it is not the test version', () => {
  const d = desk(), q = { id: id(), chat: id(), screen: 'today', text: 'hi' };
  assert.equal(d.login('staff', 'back room 9').data.helper, null);
  assert.equal(code(d.staff('feedback', q)), 'HELPER_OFF');
  const e = helped(); e.props.set('TEST', 'false');
  assert.equal(code(e.say('hi')), 'HELPER_OFF');
  assert.equal(e.login('staff', 'back room 9').data.helper, null);
  assert.equal(e.sent.length, 0);
});
test('helper: keeps the conversation, and both screens can use it', () => {
  const d = helped();
  assert.match(d.login('tablet', 'front door 7').data.helper.hello, /^Hi Alex!/);
  assert.equal(d.say('The buttons are small').data.reply, 'Which part?');
  assert.equal(d.say('The plus sign').data.reply, 'Which part?');
  assert.deepEqual(d.sent[1].body.messages.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.equal(code(d.tab('feedback', { id: id(), chat: id(), screen: 'tablet', text: 'Nice' })), 'OK');
  assert.equal(code(d.call({ action: 'feedback', id: id(), chat: id(), screen: 'today', text: 'hi' })), 'SIGN_IN');
  assert.equal(d.tabs.get('feedback').filter((r) => r[0]).length, 7);
});
test('helper: the AI never gets anything from the records, and the key never comes back', () => {
  const d = helped(); d.staff('demo');
  d.tab('checkin', { id: id(), first: 'Rosa', last: 'Sample', bday: '03-14' });
  const answer = JSON.stringify(d.say('Looks nice')), all = JSON.stringify(d.sent[0].body);
  for (const s of ['Rosa', 'Sample', 'Dana', '03-14', 'sk-ant']) assert.ok(!all.includes(s), s);
  assert.ok(!answer.includes('sk-ant') && !JSON.stringify(d.staff('board')).includes('sk-ant') && !JSON.stringify([...d.tabs]).includes('sk-ant'));
  assert.equal(d.sent[0].url, 'https://api.anthropic.com/v1/messages');
  assert.match(d.sent[0].body.system, /black and white logo stays exactly as it is/);
});
test('helper: what she says is kept even when the AI fails, and a retry does not repeat it', () => {
  for (const bad of [() => { throw Error('down'); }, () => ({ code: 529, body: {} }), () => ({ code: 400, body: 'not json' })]) {
    const d = helped((n) => (n === 1 ? bad() : { body: { content: [{ type: 'text', text: 'Thanks' }] } })), q = { id: id() };
    assert.equal(code(d.say('Keep this', q)), 'HELPER_BUSY');
    assert.equal(d.tabs.get('feedback').filter((r) => r[5] === 'Keep this').length, 1);
    assert.equal(d.say('Keep this', q).data.reply, 'Thanks');
    assert.equal(d.say('Keep this', q).data.reply, 'Thanks');
    assert.equal(d.sent.length, 2);
    assert.equal(d.tabs.get('feedback').filter((r) => r[5] === 'Keep this').length, 1);
  }
});
test('helper: a refusal or an empty answer still gets a kind reply', () => {
  const d = helped(() => ({ body: { stop_reason: 'refusal', content: [] } }));
  assert.match(d.say('hi').data.reply, /saved that/);
});
test('helper: it stops after 40 replies in one chat, so it can’t run up a bill', () => {
  const d = helped();
  for (let i = 0; i < 40; i++) assert.equal(code(d.say('m' + i)), 'OK');
  assert.equal(code(d.say('one more')), 'HELPER_LIMIT');
  assert.equal(d.sent.length, 40);
  assert.ok(d.tabs.get('feedback').some((r) => r[5] === 'one more'));
});

/* ---------- appointments ---------- */
const FRI = '2026-12-18';
test('appointments: book, see, move, cancel; the tablet code can do none of it', () => {
  const d = desk(), a = { id: id(), first: 'Nora', last: 'Invented', date: '2026-12-23', time: '10:00', note: 'Coat' }, see = () => d.staff('appts', { from: FRI, to: '2026-12-31' }).data.list;
  for (const x of ['appts', 'apptSave', 'apptStatus']) assert.equal(code(d.tab(x, a)), 'SIGN_IN');
  assert.equal(code(d.staff('apptSave', a)), 'OK'); assert.equal(code(d.staff('apptSave', a)), 'OK');
  assert.equal(see().length, 1, 'saving twice books once');
  d.staff('apptSave', { ...a, date: '2026-12-24', time: '13:30' });
  assert.deepEqual([see()[0].date, see()[0].time, see()[0].note], ['2026-12-24', '13:30', 'Coat']);
  assert.equal(code(d.staff('apptStatus', { id: a.id, to: 'missed' })), 'BAD_REQUEST', 'a future one can’t be missed yet');
  d.staff('apptStatus', { id: a.id, to: 'cancelled' });
  assert.equal(see().length, 0);
  assert.equal(code(d.staff('apptSave', a)), 'APPT_DONE');
});
test('appointments: bad days, times, names and ranges are refused', () => {
  const d = desk(), a = { id: id(), first: 'A', last: 'B', date: '2026-12-23', time: '10:00' };
  for (const x of [{ date: '2026-12-17' }, { date: '2026-02-30' }, { date: '2029-01-01' }, { time: '25:00' }, { time: '' }]) assert.equal(code(d.staff('apptSave', { ...a, ...x })), 'BAD_WHEN');
  assert.equal(code(d.staff('apptSave', { ...a, last: ' ' })), 'BAD_NAME');
  for (const x of [{ from: FRI, to: '2027-12-18' }, { from: FRI, to: FRI.slice(0, 7) }, { from: '2026-12-20', to: FRI }]) assert.equal(code(d.staff('appts', x)), 'BAD_REQUEST');
});
test('appointments: signing in on the tablet ticks it off, and the tablet never learns that', () => {
  const d = desk(); d.staff('demo');
  assert.deepEqual(d.staff('board').data.appts.map((a) => a.first), ['Rosa', 'Nora']);
  const known = d.tab('checkin', { id: id(), first: 'nora', last: 'INVENTED', bday: '' }), walkIn = d.tab('checkin', { id: id(), first: 'Walk', last: 'In', bday: '' });
  assert.deepEqual(known, walkIn);
  const b = d.staff('board').data;
  assert.deepEqual(b.appts.map((a) => a.first), ['Rosa']);
  assert.deepEqual(b.waiting.map((w) => w.appt), [{ time: '13:00', note: 'Job interview on Friday' }, null]);
  assert.equal(d.staff('appts', { from: FRI, to: FRI }).data.list.find((a) => a.first === 'Nora').status, 'arrived');
});
test('appointments: “They’re here” works without the tablet, once, and knows the person', () => {
  const d = desk(); d.staff('demo');
  const a = d.staff('board').data.appts[0];
  d.staff('apptStatus', { id: a.id, to: 'arrived' }); d.staff('apptStatus', { id: a.id, to: 'arrived' });
  const w = d.staff('board').data.waiting;
  assert.deepEqual([w.length, w[0].client.first, w[0].appt.time], [1, 'Rosa', '10:00']);
  assert.equal(code(d.staff('apptStatus', { id: a.id, to: 'cancelled' })), 'APPT_DONE');
});
test('appointments: an early visit is pointed out, never blocked', () => {
  const d = desk(); d.staff('demo');
  const dana = d.staff('search', { q: 'dana' }).data.clients[0], a = { id: id(), client: dana.id, date: '2027-01-06', time: '09:00' };
  assert.equal(code(d.staff('apptSave', a)), 'OK');
  assert.equal(d.staff('appts', { from: '2027-01-06', to: '2027-01-06' }).data.list.find((x) => x.id === a.id).early, '2027-03-01');
});
test('appointments: an older Sheet gets the new tab and opening hours by itself', () => {
  const d = desk(), s = d.staff('board').data.settings, { hours, ...old } = s;
  d.props.set('SETTINGS', JSON.stringify({ ...old, confirmed: true })); d.tabs.delete('appointments');
  assert.deepEqual(d.staff('board').data.settings.hours, hours);
  assert.equal(code(d.staff('apptSave', { id: id(), first: 'A', last: 'B', date: '2026-12-23', time: '10:00' })), 'OK');
  assert.equal(d.tabs.get('appointments')[0][0], 'id');
  for (const h of [{ ...hours, days: [] }, { ...hours, close: '08:00' }, { ...hours, minutes: 0 }]) assert.equal(code(d.staff('settings', { settings: { ...s, hours: h } })), 'BAD_SETTINGS');
});

/* ---------- numbers ---------- */
test('numbers: people counted once, first-timers, items and months, and never a name', () => {
  const d = desk(), see = (from, to) => d.staff('numbers', { from, to }).data;
  const add = (first, date, items, client) => d.staff('finish', { id: id(), date, client: client || 'new', first, last: 'X', items, anyway: true }).data.client;
  const a = add('Zora', '2026-10-05', { tops: 2 }); add('', '2026-11-05', { tops: 1, shoes: 1 }, a); add('Yves', '2026-11-20', { jacket: 1 }); add('Wynn', '2026-12-02', {});
  assert.deepEqual(see('2026-11-01', '2026-11-30'), { from: '2026-11-01', to: '2026-11-30', visits: 2, total: 3, items: { tops: 1, shoes: 1, jacket: 1 }, people: 2, fresh: 1, months: [{ month: '2026-11', visits: 2, people: 2, items: 3 }] });
  const y = see('2026-01-01', '2026-12-31');
  assert.deepEqual([y.visits, y.people, y.fresh, y.total, y.months.length], [4, 3, 3, 5, 3]);
  assert.ok(!/Zora|Yves|Wynn/.test(JSON.stringify(y)));
  assert.equal(code(d.tab('numbers', { from: '2026-01-01', to: '2026-12-31' })), 'SIGN_IN');
  for (const x of [{ from: '2026-12-31', to: '2026-01-01' }, { from: '', to: '' }]) assert.equal(code(d.staff('numbers', x)), 'BAD_RANGE');
});

test('ideas: answers are kept, can be changed, and the page only exists in the test version', () => {
  const d = desk(), see = () => d.staff('ideas').data.answers;
  assert.deepEqual(see(), {});
  d.staff('idea', { key: 'q-hours', answer: '9 to 3' }); d.staff('idea', { key: 'q-hours', answer: '9 to 4' }); d.staff('idea', { key: 'f-remind', answer: 'Yes please' });
  assert.deepEqual(see(), { 'q-hours': '9 to 4', 'f-remind': 'Yes please' });
  d.staff('demo'); assert.equal(see()['q-hours'], '9 to 4', 'starting over keeps her answers');
  for (const x of [{ key: '__proto__', answer: 'x' }, { key: 'q-hours' }, {}]) assert.equal(code(d.staff('idea', x)), 'BAD_REQUEST');
  assert.equal(code(d.tab('ideas')), 'SIGN_IN'); assert.equal(code(d.tab('idea', { key: 'q-hours', answer: 'x' })), 'SIGN_IN');
  d.props.set('TEST', 'false');
  assert.equal(code(d.staff('ideas')), 'NOT_TEST'); assert.equal(code(d.staff('idea', { key: 'q-hours', answer: 'x' })), 'NOT_TEST');
});
