// Helpers for the contract test: loading examples, reading §6 from the architecture doc, shape matching,
// placeholder substitution, and the registry of `given` fixtures.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_PIN } from './harness/load.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = join(HERE, '..');
export const ARCH_DOC = join(PKG_ROOT, '..', '..', 'docs', 'architecture', 'print-desk.md');

export function loadExamples() {
  return JSON.parse(readFileSync(join(PKG_ROOT, 'contract', 'examples.json'), 'utf8')).examples;
}

/** Returns the text of one "## N." section of the architecture doc (up to the next "## "). */
export function archSection(number) {
  const doc = readFileSync(ARCH_DOC, 'utf8');
  const start = doc.indexOf(`\n## ${number}. `);
  if (start < 0) throw new Error(`architecture doc has no section ${number}`);
  const end = doc.indexOf('\n## ', start + 1);
  return doc.slice(start, end < 0 ? undefined : end);
}

/**
 * §6.1 parsed: [{ action, errors: [codes], scopes: {RATE_LIMITED: [...]}, sessionWildcard }].
 * Each action block starts with **`name`** and its error list is the "errors" lines of its code block.
 */
export function contractActions() {
  const s = archSection(6);
  const sub = s.slice(s.indexOf('### 6.1'), s.indexOf('### 6.2'));
  const blocks = sub.split(/\n\*\*`/).slice(1);
  return blocks.map((block) => {
    const action = block.slice(0, block.indexOf('`'));
    const code = /```([\s\S]*?)```/.exec(block);
    const errorsText = code ? code[1].slice(code[1].indexOf('errors')) : '';
    const hasErrors = code && code[1].includes('errors');
    const errors = new Set();
    let sessionWildcard = false;
    const scopes = {};
    if (hasErrors) {
      for (const m of errorsText.matchAll(/\b([A-Z][A-Z_]{2,})(\*)?/g)) {
        if (m[2]) sessionWildcard = true;
        else if (!m[1].endsWith('_')) errors.add(m[1]);
      }
      if (/SESSION_\*/.test(errorsText)) sessionWildcard = true;
      const rl = /RATE_LIMITED\{scope:([^}]*)\}/.exec(errorsText);
      if (rl) scopes.RATE_LIMITED = [...rl[1].matchAll(/"(\w+)"/g)].map((x) => x[1]);
    }
    return { action, errors: [...errors], sessionWildcard, scopes };
  });
}

/** §6.2 error codes, in table order. */
export function contractErrorCodes() {
  const s = archSection(6);
  const sub = s.slice(s.indexOf('### 6.2'), s.indexOf('### 6.3'));
  const codes = [];
  for (const line of sub.split('\n')) {
    if (!line.startsWith('| `')) continue;
    const cell = line.split('|')[1];
    for (const m of cell.matchAll(/`([A-Z_]+)`/g)) codes.push(m[1]);
  }
  return codes;
}

const ALWAYS_EXACT = ['ok', 'error.code', 'error.message', 'error.scope'];

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function at(obj, path) {
  return path.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);
}

/** Returns a list of mismatch descriptions (empty when the actual response honours the example). */
export function matchResponse(expected, actual, exact = []) {
  const problems = [];
  const walk = (e, a, path) => {
    const te = typeOf(e);
    const ta = typeOf(a);
    if (te !== ta) {
      problems.push(`${path || '(root)'}: expected ${te}, got ${ta}`);
      return;
    }
    if (te === 'object') {
      const ek = Object.keys(e).sort();
      const ak = Object.keys(a).sort();
      for (const k of ek) if (!ak.includes(k)) problems.push(`${path}${path ? '.' : ''}${k}: missing`);
      for (const k of ak) if (!ek.includes(k)) problems.push(`${path}${path ? '.' : ''}${k}: unexpected`);
      for (const k of ek) if (ak.includes(k)) walk(e[k], a[k], `${path}${path ? '.' : ''}${k}`);
    } else if (te === 'array' && e.length && a.length) {
      for (const item of a) walk(e[0], item, `${path}[]`);
    }
  };
  walk(expected, actual, '');
  for (const p of [...ALWAYS_EXACT, ...exact]) {
    const ev = at(expected, p);
    if (ev === undefined) continue;
    if (JSON.stringify(ev) !== JSON.stringify(at(actual, p))) {
      problems.push(`${p}: expected ${JSON.stringify(ev)}, got ${JSON.stringify(at(actual, p))}`);
    }
  }
  return problems;
}

/** Replaces "{{name}}" strings (whole values) in a request with fixture variables. */
export function fillPlaceholders(value, vars) {
  const missing = [];
  const fill = (v) => {
    if (typeof v === 'string') {
      const m = /^\{\{(\w+)\}\}$/.exec(v);
      if (!m) return v;
      if (!(m[1] in vars)) {
        missing.push(m[1]);
        return v;
      }
      return vars[m[1]];
    }
    if (Array.isArray(v)) return v.map(fill);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
    return v;
  };
  return { value: fill(value), missing };
}

/** The request body most fixtures submit (a new print by link, so it needs no upload). */
export const BASE_REQUEST = {
  kind: 'new print',
  title: 'Dishwasher rack clip',
  modelLink: 'https://www.printables.com/model/1',
  colors: ['white'],
  colorNote: '',
  quantity: 2,
  size: 'as designed',
  needBy: '2026-12-20',
  notes: 'The old clip snapped at the hinge.',
  name: 'Pat',
  email: 'pat@example.com',
};

/** A fresh session through gate.unlock (the real code path). */
export function unlock(h) {
  const res = h.call({ v: 1, action: 'gate.unlock', pin: TEST_PIN, hp: '' });
  if (!res.ok) throw new Error(`fixture: gate.unlock failed: ${JSON.stringify(res)}`);
  return res.data.session;
}

export function sidOf(h, session) {
  return h.run(`verifySession_(${JSON.stringify(session)}).sid`);
}

/** Creates a ticket through submit (after the 15 s fill time) and returns {ticket, key, row, session, url}. */
export function makeTicket(h, request = {}, { files = false } = {}) {
  const session = unlock(h);
  h.clock.advanceSeconds(20);
  const uploads = [];
  if (files) {
    const sid = sidOf(h, session);
    uploads.push(seedUpload(h, { sid, role: 'model', name: 'clip.stl' }));
    uploads.push(seedUpload(h, { sid, role: 'photo', name: 'photo.jpg', size: 400000 }));
  }
  const body = { ...BASE_REQUEST, ...(files ? { modelLink: '' } : {}), ...request };
  const res = h.call({ v: 1, action: 'submit', session, hp: '', request: body, uploads });
  if (!res.ok) throw new Error(`fixture: submit failed: ${JSON.stringify(res)}`);
  const ticket = res.data.ticket;
  const key = res.data.url.slice(res.data.url.indexOf('#') + 1).split('.')[1];
  return { ticket, key, row: ticketRow(h, ticket), session, url: res.data.url };
}

export function ticketRow(h, n) {
  const i = h.rows('tickets').findIndex((r) => Number(r.ticket) === n);
  if (i < 0) throw new Error(`fixture: no ticket ${n}`);
  return i + 2;
}

/** Brian's signature on ready_note / filament_cost as onOwnerEdit (B7) writes it, computed by src/ itself. */
export function signOwnerText(h, n) {
  h.apiWrite('tickets', ticketRow(h, n), 'sys_owner_sig', h.run(`sig_(ownerSigParts_(loadTicket_(${n})))`));
}

/** Appends a desk-side message row; `signed` adds the approval signature onOwnerEdit (B7) would write. */
export function addDeskMessage(h, n, body, { signed = true, author = 'desk', pickedUp = true, id } = {}) {
  const sig = signed ? h.run(`sig_(deskSigParts_({ ticket: ${n}, body: ${JSON.stringify(body)} }))`) : '';
  return h.apiAppend('messages', {
    ticket: n,
    author,
    body,
    created_at: pickedUp ? new Date(h.clock.now()) : '',
    sys_msg_id: pickedUp ? id ?? 'd41d8cd98f00b204e9800998ecf8427e' : '',
    sys_approved_sig: sig,
  });
}

/** Seeds an `uploads` row (and a staging file for finished rows); task B4 writes these for real. */
export function seedUpload(h, { sid, role = 'model', status = 'complete', ticket = '', name = 'clip.stl', size = 1234567, received } = {}) {
  const uploadId = h.run('randomHex_(32)');
  const staging = h.props.api.getProperty('STAGING_FOLDER_ID');
  const done = status !== 'open';
  const mime = role === 'model' ? 'model/stl' : 'image/jpeg';
  const fileId = done ? h.drive.seedFile({ name, parents: [staging], mimeType: mime }, Buffer.alloc(8)) : '';
  h.apiAppend('uploads', {
    upload_id: uploadId,
    session_id: sid ?? '',
    ticket,
    role,
    file_name: name,
    mime,
    size_declared: size,
    bytes_received: received ?? (done ? size : 0),
    status,
    drive_file_id: fileId,
    created_at: new Date(h.clock.now()),
  });
  return uploadId;
}

export function setDayCounters(h, values) {
  const day = h.run('todayLocal_()');
  h.props.api.setProperty('DAY_COUNTERS', JSON.stringify({ day, tickets: 0, uploadBytes: 0, replies: 0, ownerMails: 0, ...values }));
}

/** Builds a ticket in a given state: real submit + reply, then Sheet edits standing in for tick and Brian. */
function ticketFixture(state) {
  return (h, vars) => {
    const made = makeTicket(h, state.request, { files: !!state.files });
    Object.assign(vars, { ticket: made.ticket, key: made.key, ticketRow: made.row });
    const n = made.ticket;
    const set = (col, value) => h.apiWrite('tickets', made.row, col, value);
    if (state.files === 'purged') {
      h.rows('uploads').forEach((u, i) => {
        if (Number(u.ticket) === n) h.apiWrite('uploads', i + 2, 'status', 'purged');
      });
    }
    if (state.messages) {
      h.clock.advanceMinutes(10);
      const reply = h.call({
        v: 1, action: 'ticket.reply', ticket: n, key: made.key, body: 'White is fine, thanks!',
        clientMsgId: '3f2b8c1e-6a4d-4e2f-9b7a-1c0d2e3f4a5b', hp: '',
      });
      if (!reply.ok) throw new Error(`fixture: reply failed: ${JSON.stringify(reply)}`);
      h.clock.advanceMinutes(60);
      addDeskMessage(h, n, 'Printing it in PETG today.');
    }
    if (state.status) {
      set('status', state.status);
      set('sys_status_notified', state.status);
      set('sys_status_changed_at', new Date(h.clock.now()));
    }
    if (state.closedDaysAgo !== undefined) set('sys_closed_at', new Date(h.clock.now() - state.closedDaysAgo * 86400000));
    if (state.purged) set('sys_files_purged_at', new Date(h.clock.now()));
    if (state.owner) {
      set('ready_note', 'On the porch shelf, any time after 5 pm.');
      set('filament_cost', '$1.40 (45 g PETG)');
      signOwnerText(h, n);
    }
  };
}

/**
 * The `given` fixtures. Each takes (h, vars) and prepares the harness, adding request variables.
 * Fixtures land with the backend task that makes them meaningful (B3: gate and sessions, B4: uploads,
 * B5: tickets, B6: replies). An example whose fixture isn't here yet is reported as a todo.
 */
export const GIVENS = {
  'properties-broken': (h) => {
    h.props.state.failAll = true;
  },
  'lock-busy': (h) => {
    h.lock.state.forceBusy = true;
  },
  // B3: gate and sessions.
  'gate-locked': (h) => {
    h.props.api.setProperty('GATE_LOCKED_UNTIL', String(h.clock.now() + 60 * 60 * 1000));
  },
  'gate-closed': (h) => {
    h.props.api.setProperty('DESK_OPEN', 'false');
  },
  'pin-weak': (h) => {
    h.props.api.setProperty('PRINT_DESK_PIN', '123456');
  },
  session: (h, vars) => {
    vars.session = unlock(h);
    vars.sid = sidOf(h, vars.session);
    h.clock.advanceSeconds(20);
  },
  'session-too-fast': (h, vars) => {
    vars.session = unlock(h);
    vars.sid = sidOf(h, vars.session);
  },
  'session-expired': (h, vars) => {
    if (!vars.session) {
      vars.session = unlock(h);
      vars.sid = sidOf(h, vars.session);
    }
    h.clock.advanceSeconds(7200 + 60);
  },
  // B5: submit.
  'session-used': (h, vars) => {
    GIVENS.session(h, vars);
    const res = h.call({ v: 1, action: 'submit', session: vars.session, hp: '', request: BASE_REQUEST, uploads: [] });
    if (!res.ok) throw new Error(`fixture: submit failed: ${JSON.stringify(res)}`);
    vars.ticket = res.data.ticket;
  },
  'upload-complete:model': (h, vars) => {
    vars.uploadId = seedUpload(h, { sid: vars.sid, role: 'model', status: 'complete' });
  },
  'upload-mid:model': (h, vars) => {
    vars.uploadId = seedUpload(h, { sid: vars.sid, role: 'model', status: 'open', size: 10485760, received: 4194304 });
  },
  'mail-quota-low': (h) => {
    h.mail.state.quota = 5;
  },
  'day-tickets-full': (h) => setDayCounters(h, { tickets: 15 }),
  'email-ticket-today': (h) => {
    makeTicket(h, { email: 'PAT@example.com', title: 'An earlier request' });
  },
  // B6: ticket page and replies.
  'ticket:printing': ticketFixture({ status: 'printing', files: 'complete', messages: true }),
  'ticket:ready': ticketFixture({ status: 'ready', files: 'complete', messages: true, owner: true }),
  'ticket:new-link-only': ticketFixture({ request: { kind: 'reprint', needBy: '' } }),
  'ticket:purged-reopened': ticketFixture({ status: 'reviewing', files: 'purged', messages: true, purged: true }),
  'ticket:closed-60-days': ticketFixture({ status: 'done', closedDaysAgo: 60 }),
  'nonce-blanked': (h, vars) => {
    h.apiWrite('tickets', vars.ticketRow, 'sys_link_nonce', '');
  },
  'ticket-replies-full': (h, vars) => {
    const have = h.rows('messages').filter((m) => Number(m.ticket) === vars.ticket && m.author === 'requester').length;
    for (let i = have; i < 10; i += 1) {
      const res = h.call({
        v: 1, action: 'ticket.reply', ticket: vars.ticket, key: vars.key, body: `Reply ${i}`,
        clientMsgId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, hp: '',
      });
      if (!res.ok) throw new Error(`fixture: reply ${i} failed: ${JSON.stringify(res)}`);
    }
  },
  'day-replies-full': (h) => setDayCounters(h, { replies: 100 }),
};

/** Base state for every replay: setup() has run (B2) and Brian has set the fake PIN. */
export function baseFixture(h) {
  if (typeof h.context.setup === 'function') h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
}

export const RAW_PLACEHOLDERS = {
  '{{oversize}}': () => JSON.stringify({ v: 1, action: 'health', pad: 'x'.repeat(6000001) }),
};
