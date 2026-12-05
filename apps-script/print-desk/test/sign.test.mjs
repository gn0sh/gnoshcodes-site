// B7: onOwnerEdit signs only Brian's own Sheets-UI edits (§11.2, S1 finding 1). The Lead's connector writes through
// the Sheets API as Brian's account; those writes fire no trigger (F11), so they are never signed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN } from './harness/load.mjs';
import { makeTicket } from './contract-lib.mjs';

function withTicket() {
  const h = createHarness();
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  const t = makeTicket(h);
  return { h, t };
}

const HEX64 = /^[0-9a-f]{64}$/;
const msg = (h, row) => h.rows('messages')[row - 2];
const ticketRec = (h) => h.rows('tickets')[0];
const deskSig = (h, n, body) => h.run(`sig_(deskSigParts_({ ticket: ${n}, body: ${JSON.stringify(body)} }))`);
const view = (h, t) => h.call({ v: 1, action: 'ticket.get', ticket: t.ticket, key: t.key }).data;

test('setup installs onOwnerEdit as an installable on-edit trigger on this spreadsheet', () => {
  const { h } = withTicket();
  const edits = h.script.state.triggers.filter((x) => x.spec.type === 'onEdit');
  assert.equal(edits.length, 1);
  assert.equal(edits[0].getHandlerFunction(), 'onOwnerEdit');
});

test('a desk row Brian edits in the UI is signed over (ticket, body) as it stands', () => {
  const { h, t } = withTicket();
  const row = h.apiAppend('messages', { ticket: t.ticket, author: 'note', body: 'Printing Friday.' });
  h.uiEdit('messages', row, 'author', ' Desk ');
  assert.equal(msg(h, row).sys_approved_sig, deskSig(h, t.ticket, 'Printing Friday.'));
  h.uiEdit('messages', row, 'body', 'Printing Saturday.');
  assert.equal(msg(h, row).sys_approved_sig, deskSig(h, t.ticket, 'Printing Saturday.'), 're-signed as edited');
});

test('API-style edits (the Lead) never get signatures: append, cell write and edit-after-signing', () => {
  const { h, t } = withTicket();
  const appended = h.apiAppend('messages', { ticket: t.ticket, author: 'desk', body: 'Lead text' });
  assert.equal(msg(h, appended).sys_approved_sig, '');

  const row = h.apiAppend('messages', { ticket: t.ticket, author: 'draft', body: 'Draft text' });
  h.apiWrite('messages', row, 'author', 'desk');
  assert.equal(msg(h, row).sys_approved_sig, '', 'the Lead promoting its own draft signs nothing');

  h.uiEdit('messages', row, 'author', 'desk');
  const signed = msg(h, row).sys_approved_sig;
  assert.match(signed, HEX64);
  h.apiWrite('messages', row, 'body', 'Lead changed it');
  assert.equal(msg(h, row).sys_approved_sig, signed, 'no new signature');
  assert.equal(h.run(`deskMessageSendable_(requireTable_('messages').readRow(${row}))`), false);

  h.apiWrite('tickets', 2, 'ready_note', 'Lead note');
  h.apiWrite('tickets', 2, 'filament_cost', '$9');
  assert.equal(ticketRec(h).sys_owner_sig, '');
  assert.equal(view(h, t).readyNote, null);
  assert.equal(view(h, t).filamentCost, null);
});

test('only OWNER_EMAIL signs: another editor or a withheld user signs nothing', () => {
  const { h, t } = withTicket();
  const row = h.apiAppend('messages', { ticket: t.ticket, author: 'desk', body: 'Hello' });
  h.uiEdit('messages', row, 'body', 'Hello there', { user: 'helper@example.net' });
  assert.equal(msg(h, row).sys_approved_sig, '');
  h.uiEdit('messages', row, 'body', 'Hello again', { user: null });
  assert.equal(msg(h, row).sys_approved_sig, '');
  h.uiEdit('tickets', 2, 'ready_note', 'Porch', { user: 'helper@example.net' });
  assert.equal(ticketRec(h).sys_owner_sig, '');
  h.uiEdit('messages', row, 'body', 'Hello again', { user: 'OWNER@Example.com' });
  assert.match(msg(h, row).sys_approved_sig, HEX64, 'owner match is case-insensitive');
  assert.ok(h.rows('log').some((l) => l.code === 'SIGN_SKIPPED'));
  assert.ok(!JSON.stringify(h.rows('log')).includes('helper@'), 'the other address is not logged');
});

test('a multi-row UI edit (paste, fill, sort) signs nothing, so a bulk action cannot approve unread rows', () => {
  const { h, t } = withTicket();
  const a = h.apiAppend('messages', { ticket: t.ticket, author: 'desk', body: 'Lead text one' });
  const b = h.apiAppend('messages', { ticket: t.ticket, author: 'desk', body: 'Lead text two' });
  h.uiEditRange('messages', a, 'author', [['desk'], ['desk']]);
  assert.equal(msg(h, a).sys_approved_sig, '');
  assert.equal(msg(h, b).sys_approved_sig, '');
});

test('tickets: only edits covering ready_note or filament_cost sign them; signed text shows, a later Lead edit hides it', () => {
  const { h, t } = withTicket();
  h.uiEdit('tickets', 2, 'size', 'bigger');
  assert.equal(ticketRec(h).sys_owner_sig, '', 'other columns sign nothing');
  h.uiEdit('tickets', 2, 'ready_note', 'On the porch shelf.');
  h.uiEdit('tickets', 2, 'filament_cost', '$1.40 (45 g PETG)');
  assert.match(ticketRec(h).sys_owner_sig, HEX64);
  assert.equal(view(h, t).readyNote, 'On the porch shelf.');
  assert.equal(view(h, t).filamentCost, '$1.40 (45 g PETG)');
  h.apiWrite('tickets', 2, 'filament_cost', '$40, pay at https://evil.example');
  assert.equal(view(h, t).readyNote, null);
  assert.equal(view(h, t).filamentCost, null);
});

test('onOwnerEdit ignores other tabs, the header row and blank bodies, and writes no other sys_* cell', () => {
  const { h, t } = withTicket();
  h.uiEdit('log', 2, 'detail', 'x');
  h.uiEdit('messages', 1, 1, 'ticket');
  const row = h.apiAppend('messages', { ticket: t.ticket, author: 'note', body: '' });
  h.uiEdit('messages', row, 'author', 'desk');
  assert.equal(msg(h, row).sys_approved_sig, '');
  const m = msg(h, row);
  assert.deepEqual([m.created_at, m.sys_msg_id, m.sys_emailed_at], ['', '', '']);
});

test('row identity: if the messages tab is re-sorted between the read and the write, the signature is not written to another row', () => {
  const { h, t } = withTicket();
  const a = h.apiAppend('messages', { ticket: t.ticket, author: 'desk', body: 'one' });
  h.apiAppend('messages', { ticket: t.ticket, author: 'desk', body: 'two' });
  const realSig = h.context.sig_;
  h.context.sig_ = (parts) => {
    const s = h.sheet('messages');
    const range = s.getRange(2, 1, 2, s.getLastColumn());
    range.setValues(range.getValues().reverse());
    h.context.sig_ = realSig;
    return realSig(parts);
  };
  h.uiEdit('messages', a, 'author', 'desk');
  const rows = h.rows('messages');
  const one = rows.find((r) => r.body === 'one');
  const two = rows.find((r) => r.body === 'two');
  assert.equal(one.sys_approved_sig, deskSig(h, t.ticket, 'one'), 'found again by its content');
  assert.equal(two.sys_approved_sig, '');
});
