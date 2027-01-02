// contract/proof-examples.json (§18.3) against the real code: every example is what src/ answers, so the page is built on the truth.
// UPDATE_PROOF_EXAMPLES=1 rewrites the file from the real answers (drawings shortened, times and keys fixed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHarness, TEST_PIN, OWNER_EMAIL } from './harness/load.mjs';
import { FAKE_AI_KEY } from './harness/claude.mjs';
import { makeTicket, matchResponse, PKG_ROOT } from './contract-lib.mjs';

const FILE = join(PKG_ROOT, 'contract', 'proof-examples.json');
const KEY = 'AbCdEfGhIjKlMnOpQrSt_-';
const AT = '2027-01-02T18:00:00Z';
const ID = '3f2b8c1e-6a4d-4e2f-9b7a-1c0d2e3f4a5b';
const STICKER = { kind: 'other', title: 'Sticker: Library cat', modelLink: '', size: 'about 3 inches', colors: ['any'], notes: 'A sleepy orange cat on library books.', ideas: true };
const PRINT = { kind: 'new print', title: 'Key hook', modelLink: '', size: '6 inches', colors: ['blue'], notes: 'An octopus wall hook for keys.', ideas: true };

function desk() {
  const h = createHarness({ activeUser: OWNER_EMAIL });
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  h.fn('saveAiKey')(FAKE_AI_KEY);
  h.fn('setAiIdeas')('everyone');
  h.setActiveUser('');
  return h;
}
const tick = (h) => {
  h.clock.advanceMinutes(5);
  h.fn('tick')();
};
const ask = (h, t, action, extra = {}) => h.call({ v: 1, action, ticket: t.ticket, key: t.key, ...extra });
const shown = (request) => {
  const h = desk();
  const t = makeTicket(h, request);
  tick(h);
  tick(h);
  return { h, t };
};
const act = { clientMsgId: ID, hp: '' };

/** id -> what the real code answers, plus how the stub chooses it. */
function build() {
  const out = [];
  const add = (action, name, request, response, stub) => out.push({ id: `${action}/${name}`, action, request, response, stub });
  const ticket = (n) => ({ ticket: n, key: KEY });

  let h = desk();
  add('gate.unlock', 'OK-ideas', { pin: TEST_PIN, hp: '' }, h.call({ v: 1, action: 'gate.unlock', pin: TEST_PIN, hp: '' }), {});
  const session = h.call({ v: 1, action: 'gate.unlock', pin: TEST_PIN, hp: '' }).data.session;
  h.clock.advanceSeconds(20);
  const request = { ...STICKER, quantity: 1, colorNote: '', needBy: '', name: 'Pat', email: 'pat@example.com' };
  add('submit', 'OK-ideas', { request }, h.call({ v: 1, action: 'submit', session, hp: '', request, uploads: [] }), {});

  h = desk();
  let t = makeTicket(h, STICKER);
  add('ticket.get', 'OK-ideas-drawing', ticket(2101), ask(h, t, 'ticket.get'), { when: { ticket: 2101 } });
  ({ h, t } = shown(STICKER));
  add('ticket.get', 'OK-ideas-waiting', ticket(2102), ask(h, t, 'ticket.get'), { when: { ticket: 2102 } });
  add('proof.pick', 'VALIDATION', { ...ticket(2102), ...act }, ask(h, t, 'proof.pick', act), {});
  add('proof.change', 'VALIDATION', { ...ticket(2102), ...act, pick: '1.1', body: '' }, ask(h, t, 'proof.change', { ...act, pick: '1.1', body: '' }), {});
  add('proof.change', 'OK', { ...ticket(2102), ...act, pick: '1.2', body: 'Gray cat, please' }, ask(h, t, 'proof.change', { ...act, pick: '1.2', body: 'Gray cat, please' }), { default: true });
  tick(h);
  tick(h);
  add('ticket.get', 'OK-ideas-round-2', ticket(2106), ask(h, t, 'ticket.get'), { when: { ticket: 2106 } });
  ({ h, t } = shown(STICKER));
  add('proof.pick', 'OK', { ...ticket(2102), ...act, pick: '1.2' }, ask(h, t, 'proof.pick', { ...act, pick: '1.2' }), { default: true });
  add('ticket.get', 'OK-ideas-approved', ticket(2103), ask(h, t, 'ticket.get'), { when: { ticket: 2103 } });
  ({ h, t } = shown(STICKER));
  add('proof.person', 'OK', { ...ticket(2102), ...act }, ask(h, t, 'proof.person', act), { default: true });
  add('ticket.get', 'OK-ideas-person', ticket(2104), ask(h, t, 'ticket.get'), { when: { ticket: 2104 } });
  ({ h, t } = shown(PRINT));
  add('ticket.get', 'OK-ideas-sketch', ticket(2105), ask(h, t, 'ticket.get'), { when: { ticket: 2105 } });
  add('proof.pick', 'TICKET_NOT_FOUND', { ticket: 1101, key: 'B'.repeat(22), ...act, pick: '1.1' }, ask(h, { ticket: t.ticket, key: 'B'.repeat(22) }, 'proof.pick', { ...act, pick: '1.1' }), {});
  return out;
}

/** The same answer with short drawings and fixed times, keys and numbers, so the file is small and stable. */
function tidy(ex) {
  const small = (kind) => (kind === 'sticker' ? '<svg viewBox="0 0 76 76"><circle id="cut" cx="38" cy="38" r="37" fill="#ffffff"/><circle cx="38" cy="38" r="33" fill="#e8702a"/></svg>' : '<svg viewBox="0 0 150 150"><circle cx="75" cy="75" r="60" fill="#1e5bb8"/></svg>');
  const walk = (v, k) => {
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([a, b]) => [a, a === 'svg' ? small(v.size === undefined ? 'sticker' : ex.id.includes('sketch') ? 'sketch' : 'sticker') : walk(b, a)]));
    if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v)) return AT;
    if (k === 'session') return 'v1.eyJzaWQiOiJmYWtlIn0.ZmFrZS1zaWc';
    if (k === 'url') return `https://gnoshcodes.com/desk-SLUG/ticket.html#1101.${KEY}`;
    return v;
  };
  const response = walk(ex.response);
  const request = { v: 1, action: ex.action, ...ex.request };
  if (ex.request.ticket && response.data) response.data.ticket = ex.request.ticket;
  return { id: ex.id, action: ex.action, request, response, stub: ex.stub };
}

test('every example for AI ideas is what the real code answers', () => {
  const real = build();
  if (process.env.UPDATE_PROOF_EXAMPLES === '1') {
    writeFileSync(FILE, JSON.stringify({ notes: 'AI ideas (architecture §18.3). Only a desk whose owner saved a key answers these. Made by test/proof-contract.test.mjs.', examples: real.map(tidy) }, null, 2) + '\n');
  }
  const examples = JSON.parse(readFileSync(FILE, 'utf8')).examples;
  assert.deepEqual(examples.map((e) => e.id), real.map((e) => e.id));
  examples.forEach((ex, i) => {
    assert.deepEqual(matchResponse(ex.response, real[i].response, ['data.proofs.state', 'data.proofs.pick', 'data.proofs.changesLeft', 'data.status']), [], ex.id);
    if (!ex.response.ok) assert.deepEqual(ex.response.error, real[i].response.error, ex.id);
  });
});
