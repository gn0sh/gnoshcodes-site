// B8: the daily trigger (§11, §11.1, §8.1.1 P1/P2). AC-18; S1 findings 4 and 10; M2 security #4.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN, OWNER_EMAIL } from './harness/load.mjs';
import { makeTicket, unlock, uploadFile, startUpload, asciiStl, sidOf, seedUpload, setDayCounters, BASE_REQUEST } from './contract-lib.mjs';

const DAY = 24 * 60 * 60 * 1000;
const GB = 1024 ** 3;

function fresh() {
  const h = createHarness();
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  return h;
}

const daily = (h) => h.fn('daily')();
const tick = (h) => h.fn('tick')();
const logCodes = (h) => h.rows('log').map((l) => l.code);
const view = (h, t) => h.call({ v: 1, action: 'ticket.get', ticket: t.ticket, key: t.key });

/** A ticket with a model and a photo attached to its folder, closed (done) through tick. */
function closedTicketWithFiles() {
  const h = fresh();
  const t = makeTicket(h, {}, { files: true });
  h.uiEdit('tickets', t.row, 'status', 'done');
  tick(h);
  const folder = h.rows('tickets')[0].sys_folder_id;
  return { h, t, folder };
}

// ---------------------------------------------------------------------------------------------- purge

test('AC-18: at day 59 nothing is purged; at day 60 the folder is trashed (not deleted) and the rows marked', () => {
  const { h, t, folder } = closedTicketWithFiles();
  const fileIds = h.rows('uploads').map((u) => u.drive_file_id);
  assert.equal(h.rows('uploads').every((u) => u.status === 'attached'), true);
  h.clock.advanceDays(59);
  daily(h);
  assert.equal(h.drive.view(folder).trashed, false);
  assert.equal(h.rows('tickets')[0].sys_files_purged_at, '');
  assert.equal(view(h, t).ok, true, 'link still works at day 59');

  h.clock.advanceDays(1);
  daily(h);
  assert.equal(h.drive.view(folder).trashed, true, 'trashed');
  assert.ok(h.drive.requests.some((r) => r.method === 'PATCH' && r.url.includes(`/files/${folder}?`)));
  assert.ok(!h.drive.requests.some((r) => r.method === 'DELETE' && (r.url.includes(folder) || fileIds.some((id) => r.url.includes(id)))));
  assert.ok(fileIds.every((id) => h.drive.view(id)), 'files still exist (in the trashed folder), recoverable');
  assert.notEqual(h.rows('tickets')[0].sys_files_purged_at, '');
  assert.ok(h.rows('uploads').every((u) => u.status === 'purged'));
  assert.equal(view(h, t).error.code, 'TICKET_NOT_FOUND', 'closed 60 days: link not found');

  daily(h);
  assert.equal(h.drive.requests.filter((r) => r.method === 'PATCH' && r.url.includes(`/files/${folder}?`)).length, 1, 'once');
});

test('reopening after the purge clears sys_closed_at; the link works again with filesRemoved', () => {
  const { h, t } = closedTicketWithFiles();
  h.clock.advanceDays(61);
  daily(h);
  h.uiEdit('tickets', t.row, 'status', 'reviewing');
  tick(h);
  assert.equal(h.rows('tickets')[0].sys_closed_at, '');
  const res = view(h, t);
  assert.equal(res.ok, true);
  assert.equal(res.data.filesRemoved, true);
  assert.deepEqual(res.data.files, []);
});

test('open tickets are never purged, however old', () => {
  const h = fresh();
  makeTicket(h, {}, { files: true });
  h.clock.advanceDays(400);
  daily(h);
  assert.equal(h.rows('tickets')[0].sys_files_purged_at, '');
  assert.ok(h.rows('uploads').every((u) => u.status === 'attached'));
});

test('P1: a sys_folder_id edited to point outside the desk root (or at the root) is never trashed', () => {
  for (const target of ['outside', 'root', 'staging']) {
    const { h, folder } = closedTicketWithFiles();
    const id =
      target === 'outside'
        ? h.drive.seedFile({ name: 'Brian taxes', mimeType: 'application/vnd.google-apps.folder', parents: [] })
        : h.props.api.getProperty(target === 'root' ? 'ROOT_FOLDER_ID' : 'STAGING_FOLDER_ID');
    h.apiWrite('tickets', 2, 'sys_folder_id', id);
    h.clock.advanceDays(60);
    daily(h);
    assert.equal(h.drive.view(id).trashed, false, target);
    assert.equal(h.drive.view(folder).trashed, false, target);
    assert.equal(h.rows('tickets')[0].sys_files_purged_at, '', target);
    assert.ok(logCodes(h).includes('PARENT_MISMATCH'), target);
  }
});

test('a folder already gone or trashed by Brian counts as purged', () => {
  const { h, folder } = closedTicketWithFiles();
  h.drive.files.get(folder).trashed = true;
  h.clock.advanceDays(60);
  daily(h);
  assert.notEqual(h.rows('tickets')[0].sys_files_purged_at, '');
  assert.ok(!h.drive.requests.some((r) => r.method === 'PATCH' && r.url.includes(`/files/${folder}?`)));
});

test('a Drive failure while trashing leaves the ticket for the next run', () => {
  const { h, folder } = closedTicketWithFiles();
  h.clock.advanceDays(60);
  h.drive.failNext({ method: 'PATCH', urlIncludes: folder, status: 500 });
  daily(h);
  assert.equal(h.rows('tickets')[0].sys_files_purged_at, '');
  assert.ok(logCodes(h).includes('PURGE_FAILED'));
  daily(h);
  assert.notEqual(h.rows('tickets')[0].sys_files_purged_at, '');
});

// ---------------------------------------------------------------------------------------------- staging P2

test('P2: staging deletes come from Drive\'s listing; a Sheet drive_file_id pointing elsewhere is never deleted', () => {
  const h = fresh();
  const session = unlock(h);
  const stale = uploadFile(h, session, { bytes: asciiStl(1000) });
  const row = h.rows('uploads').findIndex((u) => u.upload_id === stale) + 2;
  const realFile = h.rows('uploads')[row - 2].drive_file_id;
  const victim = h.drive.seedFile({ name: 'Brian photo', mimeType: 'image/jpeg', parents: [] });
  h.apiWrite('uploads', row, 'drive_file_id', victim); // someone edits the cell
  h.clock.advanceDays(1);
  daily(h);
  assert.ok(h.drive.view(victim), 'the id from the Sheet is not touched');
  assert.equal(h.drive.view(realFile), null, 'the real staging file, found by listing, is hard-deleted');
  assert.ok(h.drive.requests.some((r) => r.method === 'DELETE' && r.url.includes(realFile)));
  assert.ok(!h.drive.requests.some((r) => r.method === 'DELETE' && r.url.includes(victim)));
  assert.equal(h.rows('uploads')[row - 2].status, 'purged');
});

test('M3 review N6: driveListChildren_ follows nextPageToken, and the staging sweep sees every page', () => {
  const h = fresh();
  const staging = h.props.api.getProperty('STAGING_FOLDER_ID');
  const seeded = [];
  for (let i = 0; i < 5; i += 1) seeded.push(h.drive.seedFile({ name: `stray-${i}.stl`, mimeType: 'model/stl', parents: [staging] }, 'solid x'));
  h.drive.listing.pageMax = 2;
  const listed = JSON.parse(h.run(`JSON.stringify(driveListChildren_(${JSON.stringify(staging)}))`));
  assert.deepEqual(listed.map((f) => f.id).sort(), seeded.slice().sort(), 'all 5 files over 3 pages, none twice');
  const lists = h.drive.requests.filter((r) => r.method === 'GET' && decodeURIComponent(r.url.replace(/\+/g, ' ')).includes('in parents'));
  assert.equal(lists.length, 3);
  assert.ok(decodeURIComponent(lists[1].url).includes('pageToken=page-2'));

  h.clock.advanceDays(1);
  daily(h);
  for (const id of seeded) assert.equal(h.drive.view(id), null, `${id} on a later page is swept too`);
});

test('P2: a staging file younger than 24 h, or claimed by a ticket with its move pending, stays', () => {
  const h = fresh();
  const session = unlock(h);
  h.clock.advanceSeconds(20);
  const young = uploadFile(h, session, { bytes: asciiStl(1000) });
  const youngFile = h.rows('uploads').find((u) => u.upload_id === young).drive_file_id;
  h.drive.failNext({ method: 'PATCH', status: 500 });
  const res = h.call({ v: 1, action: 'submit', session, hp: '', request: { ...{ kind: 'new print', title: 'T', colors: ['white'], quantity: 1, name: 'Pat', email: 'pat@example.com' } }, uploads: [young] });
  assert.equal(res.ok, true);
  assert.equal(h.rows('uploads')[0].status, 'complete');
  h.clock.advanceDays(2);
  h.drive.failNext({ method: 'PATCH', status: 500, times: 50 }); // the move keeps failing
  daily(h);
  assert.ok(h.drive.view(youngFile), 'claimed file kept for tick to move');
  const s2 = unlock(h);
  const fresh2 = uploadFile(h, s2, { bytes: asciiStl(1000) });
  const fresh2File = h.rows('uploads').find((u) => u.upload_id === fresh2).drive_file_id;
  h.clock.advanceMinutes(23 * 60);
  daily(h);
  assert.ok(h.drive.view(fresh2File), 'younger than 24 h');
});

test('P2: stale rows -> purged with URI dropped; orphan URI keys dropped; live ones kept; purged rows deleted after 7 days', () => {
  const h = fresh();
  const session = unlock(h);
  const open = startUpload(h, session, { size: 5000000 });
  h.props.api.setProperty('UPLOAD_URI_' + 'f'.repeat(32), 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=X');
  h.clock.advanceMinutes(60);
  const live = startUpload(h, unlock(h), { size: 5000000 });
  daily(h);
  assert.equal(h.props.api.getProperty('UPLOAD_URI_' + 'f'.repeat(32)), null, 'no row: orphan');
  assert.ok(h.props.api.getProperty('UPLOAD_URI_' + live), 'open and young: kept');
  assert.ok(h.props.api.getProperty('UPLOAD_URI_' + open), 'open and young: kept');
  h.clock.advanceDays(1);
  daily(h);
  assert.equal(h.props.api.getProperty('UPLOAD_URI_' + open), null);
  assert.deepEqual(h.rows('uploads').map((u) => u.status), ['purged', 'purged']);
  h.clock.advanceDays(5);
  daily(h);
  assert.equal(h.rows('uploads').length, 2, 'kept for 7 days from created_at');
  h.clock.advanceDays(1);
  daily(h);
  assert.equal(h.rows('uploads').length, 0, 'unattached purged rows deleted');
  assert.ok(logCodes(h).includes('TRIMMED'));
});

test('attached and ticket-claimed upload rows are never deleted by the 7-day rule', () => {
  const { h } = closedTicketWithFiles();
  h.clock.advanceDays(70);
  daily(h);
  daily(h);
  assert.equal(h.rows('uploads').length, 2);
  assert.ok(h.rows('uploads').every((u) => u.status === 'purged' && u.ticket === 1101));
});

// ---------------------------------------------------------------------------------------------- trims

test('log is trimmed to the newest 5,000 rows; outbox to the last 90 days', () => {
  const h = fresh();
  makeTicket(h);
  const logSheet = h.sheet('log');
  const base = h.clock.now() - 10 * DAY;
  for (let i = 0; i < 5100; i += 1) logSheet.appendRow([new Date(base + i * 1000), 'info', 'test', '', 'FILLER', String(i)]);
  const keepId = h.rows('outbox')[0].id;
  h.clock.advanceDays(91);
  makeTicket(h, { email: 'sam@example.com', needBy: '' });
  daily(h);
  const log = h.rows('log');
  assert.ok(log.length <= 5000 + 10, `log ${log.length} rows`);
  assert.ok(!log.some((l) => l.code === 'FILLER' && Number(l.detail) < 100), 'oldest went first');
  const outbox = h.rows('outbox');
  assert.ok(!outbox.some((o) => o.id === keepId), 'created email row from 91 days ago trimmed');
  assert.equal(outbox.length, 1);
});

// ---------------------------------------------------------------------------------------------- sharing

test('sharing check: owner only is quiet; any other permission logs SHARING and emails the owner', () => {
  const h = fresh();
  daily(h);
  assert.ok(!logCodes(h).includes('SHARING'));
  const root = h.props.api.getProperty('ROOT_FOLDER_ID');
  h.drive.files.get(root).permissions.push({ id: 'anyone', type: 'anyone', role: 'reader' });
  daily(h);
  assert.ok(logCodes(h).includes('SHARING'));
  const mail = h.mail.state.sent.filter((m) => m.subject === 'Print desk: the files folder is shared');
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, OWNER_EMAIL);
  assert.ok(!JSON.stringify(h.rows('log')).includes('anyone@'));
});

test('M3 review N4: while a sharing alert waits (owner-mail budget spent), nights add no second one', () => {
  const h = fresh();
  const root = h.props.api.getProperty('ROOT_FOLDER_ID');
  h.drive.files.get(root).permissions.push({ id: 'anyone', type: 'anyone', role: 'reader' });
  setDayCounters(h, { ownerMails: 15 });
  daily(h);
  daily(h);
  const rows = () => h.rows('outbox').filter((o) => o.kind === 'sharing');
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].status, 'pending');
  assert.equal(logCodes(h).filter((c) => c === 'SHARING').length, 2, 'still logged each run');
  h.clock.advanceDays(1);
  daily(h);
  assert.equal(rows().length, 1, 'the waiting alert is sent, not a new one');
  assert.equal(rows()[0].status, 'sent');
  assert.equal(h.mail.state.sent.filter((m) => m.subject === 'Print desk: the files folder is shared').length, 1);
  h.clock.advanceDays(1);
  daily(h);
  assert.equal(rows().length, 2, 'still shared the next night: a new alert once the last one went out');
});

// ---------------------------------------------------------------------------------------------- storage

test('storage: below 2 GB free pauses uploads and emails once; between 2 and 2.5 GB stays paused; 2.5 GB clears', () => {
  const h = fresh();
  h.drive.storage.otherUsage = 15 * GB - 1.5 * GB;
  daily(h);
  assert.equal(h.props.api.getProperty('UPLOADS_PAUSED'), 'low-storage');
  const session = unlock(h);
  const res = h.call({ v: 1, action: 'upload.start', session, role: 'model', name: 'a.stl', size: 1000 });
  assert.deepEqual([res.ok, res.error?.code, res.error?.scope], [false, 'RATE_LIMITED', 'day']);
  daily(h);
  assert.equal(h.mail.state.sent.filter((m) => m.subject.startsWith('Print desk: Google storage is low')).length, 1, 'one alert');
  h.drive.storage.otherUsage = 15 * GB - 2.2 * GB;
  daily(h);
  assert.equal(h.props.api.getProperty('UPLOADS_PAUSED'), 'low-storage', 'hysteresis');
  h.drive.storage.otherUsage = 15 * GB - 2.5 * GB;
  daily(h);
  assert.equal(h.props.api.getProperty('UPLOADS_PAUSED'), null);
  assert.ok(logCodes(h).includes('UPLOADS_RESUMED'));
  assert.ok(h.rows('log').some((l) => l.code === 'STORAGE' && /^free MB \d+$/.test(l.detail)), 'logs a value (R1 check)');
});

test('storage: an about failure or no limit leaves the flag as it is', () => {
  const h = fresh();
  h.props.api.setProperty('UPLOADS_PAUSED', 'low-storage');
  h.drive.failNext({ method: 'GET', urlIncludes: '/about', status: 500 });
  daily(h);
  assert.equal(h.props.api.getProperty('UPLOADS_PAUSED'), 'low-storage');
  h.drive.storage.limit = null;
  daily(h);
  assert.equal(h.props.api.getProperty('UPLOADS_PAUSED'), 'low-storage');
  assert.equal(logCodes(h).filter((c) => c === 'STORAGE_UNKNOWN').length, 2);
  h.props.api.deleteProperty('UPLOADS_PAUSED');
  daily(h);
  assert.equal(h.props.api.getProperty('UPLOADS_PAUSED'), null, 'unknown never pauses either');
});

// ---------------------------------------------------------------------------------------------- B10 reminder, steps

test('B10 reminder: a ticket closed 300+ days logs RETENTION_B10_DUE', () => {
  const { h } = closedTicketWithFiles();
  h.clock.advanceDays(299);
  daily(h);
  assert.ok(!logCodes(h).includes('RETENTION_B10_DUE'));
  h.clock.advanceDays(1);
  daily(h);
  assert.ok(logCodes(h).includes('RETENTION_B10_DUE'));
});

test('one failing step does not stop the others', () => {
  const h = fresh();
  h.drive.storage.otherUsage = 14 * GB;
  h.props.api.getKeys = () => {
    throw new Error('harness: store unavailable');
  };
  daily(h);
  assert.ok(h.rows('log').some((l) => l.code === 'DAILY_ERROR' && l.detail === 'staging'));
  assert.equal(h.props.api.getProperty('UPLOADS_PAUSED'), 'low-storage', 'storage still ran');
});

test('daily never logs the requester address, link keys or file ids', () => {
  const { h, t } = closedTicketWithFiles();
  h.clock.advanceDays(61);
  daily(h);
  const logs = JSON.stringify({ log: h.rows('log'), console: h.console });
  for (const s of ['pat@example.com', t.key, TEST_PIN, ...h.rows('uploads').map((u) => u.drive_file_id)]) assert.ok(!logs.includes(s));
});

test('P1 in tick: a sys_folder_id edited to a folder outside the desk root gets no file moves (PARENT_MISMATCH, digest)', () => {
  const h = fresh();
  const session = unlock(h);
  h.clock.advanceSeconds(20);
  const sid = sidOf(h, session);
  const ids = [seedUpload(h, { sid, role: 'model', name: 'clip.stl' })];
  h.drive.failNext({ method: 'PATCH', status: 500 });
  h.call({ v: 1, action: 'submit', session, hp: '', request: { ...BASE_REQUEST, modelLink: '' }, uploads: ids });
  const outside = h.drive.seedFile({ name: 'Brian stuff', mimeType: 'application/vnd.google-apps.folder', parents: [] });
  h.apiWrite('tickets', 2, 'sys_folder_id', outside);
  const fileId = h.rows('uploads')[0].drive_file_id;
  tick(h);
  assert.equal(h.rows('uploads')[0].status, 'complete');
  assert.ok(!h.drive.view(fileId).parents.includes(outside));
  assert.ok(logCodes(h).includes('PARENT_MISMATCH'));
  h.clock.advanceMinutes(61);
  tick(h);
  const digestsNow = () => h.mail.state.sent.filter((m) => m.subject === 'Print desk digest');
  assert.ok(digestsNow().at(-1).body.includes("Ticket #1101: 1 file has not moved into its folder"));
  // Still stuck for a day: listed once, and the move (with its PARENT_MISMATCH log) is retried at most every 5 h.
  for (let i = 0; i < 24 * 12; i += 1) {
    h.clock.advanceMinutes(5);
    tick(h);
  }
  assert.equal(digestsNow().filter((m) => m.body.includes('not moved into its folder')).length, 1, 'listed once');
  const mismatchLogs = h.rows('log').filter((l) => l.code === 'PARENT_MISMATCH').length;
  assert.ok(mismatchLogs <= 6, `logged ${mismatchLogs} times in ~25 h`);
  assert.equal(h.rows('uploads')[0].status, 'complete');
});
