// Storage and start invariants (B4.1: architecture §8.1.1 I-STORE, I-START, refunds R2/R5, parent check P1;
// M2 security review #1, #2, #3, #4, #5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN } from './harness/load.mjs';
import { CHUNK, unlock, sidOf, asciiStl, startUpload, sendChunk, uploadFile, setDayCounters, seedUpload } from './contract-lib.mjs';

const MIB = 1048576;
const MODEL_MAX = 25 * MIB;
const CAP = 100 * MIB;
const SLACK = 40 * MIB;

function fresh(opts) {
  const h = createHarness(opts);
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  return h;
}

function ready(opts) {
  const h = fresh(opts);
  const session = unlock(h);
  h.clock.advanceSeconds(20);
  return { h, session, sid: sidOf(h, session) };
}

const start = (h, session, req) => h.call({ v: 1, action: 'upload.start', session, ...req });
const row = (h, id) => h.rows('uploads').find((u) => u.upload_id === id);
const rowIndex = (h, id) => h.rows('uploads').findIndex((u) => u.upload_id === id) + 2;
const counters = (h) => JSON.parse(h.props.api.getProperty('DAY_COUNTERS') ?? '{}');
const dayBytes = (h) => counters(h).uploadBytes ?? 0;
const puts = (h) => h.drive.requests.filter((r) => r.method === 'PUT');
const putBytes = (h) => puts(h).reduce((sum, r) => sum + r.bytes, 0);
const sessionStarts = (h) => h.drive.requests.filter((r) => r.method === 'POST' && r.url.includes('uploadType=resumable'));
const driveKept = (h) => [...h.drive.sessions.values()].reduce((sum, s) => sum + s.received, 0);
const logCodes = (h) => h.rows('log').map((l) => l.code);

test('I-STORE probe: 12 sessions each start a 25 MiB upload before any bytes; interleaved chunks never pass cap + 40 MiB', () => {
  const h = fresh();
  const bytes = asciiStl(MODEL_MAX);
  const ups = [];
  for (let i = 0; i < 12; i += 1) ups.push({ session: unlock(h) });
  h.clock.advanceSeconds(20);
  for (const u of ups) u.id = startUpload(h, u.session, { size: MODEL_MAX });
  assert.equal(dayBytes(h), 0, 'declared sizes reserve nothing');
  assert.equal(counters(h).uploadStarts, 12);

  const limited = [];
  for (let offset = 0; offset < MODEL_MAX; offset += CHUNK) {
    for (const u of ups) {
      if (u.done) continue;
      const res = sendChunk(h, u.session, u.id, offset, bytes.subarray(offset, offset + CHUNK));
      if (!res.ok) {
        assert.equal(res.error.code, 'RATE_LIMITED', JSON.stringify(res.error));
        assert.equal(res.error.scope, 'day');
        assert.equal(row(h, u.id).status, 'failed', 'the chunk that would cross fails its upload');
        assert.equal(h.props.api.getProperty(`UPLOAD_URI_${u.id}`), null);
        limited.push(u.id);
        u.done = true;
      } else if (res.data.complete) u.done = true;
      assert.ok(dayBytes(h) <= CAP + SLACK, `reserved ${dayBytes(h)} > cap + slack`);
      assert.ok(putBytes(h) <= dayBytes(h), 'every byte sent to Drive was reserved first');
    }
  }
  assert.ok(putBytes(h) <= CAP + SLACK, `Drive was sent ${putBytes(h)} bytes`);
  assert.ok(driveKept(h) <= CAP + SLACK, `Drive kept ${driveKept(h)} bytes`);
  assert.equal(dayBytes(h), 140 * MIB, 'filled exactly to cap + slack (35 full chunks)');
  assert.equal(puts(h).length, 35);
  assert.equal(limited.length, 12, 'interleaved worst case: every upload is stopped before it completes');
  // A failed upload can't be resumed.
  const u0 = ups[0];
  assert.equal(sendChunk(h, u0.session, u0.id, 0, bytes.subarray(0, CHUNK)).error.code, 'UPLOAD_NOT_FOUND');
  assert.deepEqual(h.props.state.unlockedWrites, [], 'DAY_COUNTERS only written under the lock');
  for (const u of ups) assert.equal(h.cache.cache.get(`inflight:${u.id}`), null, 'mutex released');
});

test('R1: lock busy at reserve -> BUSY, nothing sent to Drive, nothing counted; the upload stays open and resumes', () => {
  const { h, session } = ready();
  const bytes = asciiStl(5000000);
  const id = startUpload(h, session, { size: bytes.length });
  h.lock.state.busyQueue = [false, true]; // mutex acquired; reserve finds the lock busy
  const res = sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK));
  assert.equal(res.error.code, 'BUSY');
  assert.equal(puts(h).length, 0, 'the fake Drive got nothing');
  assert.equal(dayBytes(h), 0);
  assert.equal(row(h, id).status, 'open');
  assert.equal(h.cache.cache.get(`inflight:${id}`), null, 'mutex released');
  assert.equal(sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK)).ok, true);
  assert.equal(dayBytes(h), CHUNK);
});

test('R1: a counter write that throws (property store full) -> no PUT, no fetch; upload.start fetches nothing either', () => {
  const { h, session } = ready();
  const bytes = asciiStl(5000000);
  const id = startUpload(h, session, { size: bytes.length });
  h.props.state.failSetKeys = /^DAY_COUNTERS$/;
  const res = sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK));
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'INTERNAL');
  assert.equal(puts(h).length, 0, 'no PUT without a durable reservation');
  assert.equal(row(h, id).status, 'open');
  assert.equal(h.cache.cache.get(`inflight:${id}`), null);

  const before = sessionStarts(h).length;
  assert.equal(start(h, session, { role: 'photo', name: 'p.jpg', size: 10 }).error.code, 'INTERNAL');
  assert.equal(sessionStarts(h).length, before, 'start not counted -> not fetched');
  h.props.state.failSetKeys = null;
  assert.equal(sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK)).ok, true);
});

test('R1: refusal at the cap -> RATE_LIMITED{day}, upload failed, URI dropped, a warn log; below the line it passes', () => {
  const { h, session } = ready();
  const bytes = asciiStl(5000000);
  const id = startUpload(h, session, { size: bytes.length });
  setDayCounters(h, { uploadBytes: CAP + SLACK - CHUNK });
  assert.equal(sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK)).ok, true, 'exactly cap + slack is allowed');
  assert.equal(dayBytes(h), CAP + SLACK);
  const res = sendChunk(h, session, id, CHUNK, bytes.subarray(CHUNK));
  assert.equal(res.error.code, 'RATE_LIMITED');
  assert.equal(res.error.scope, 'day');
  assert.equal(puts(h).length, 1);
  assert.equal(dayBytes(h), CAP + SLACK, 'a refusal reserves nothing');
  assert.equal(row(h, id).status, 'failed');
  assert.equal(h.props.api.getProperty(`UPLOAD_URI_${id}`), null);
  const log = h.rows('log').find((l) => l.code === 'RATE_LIMITED');
  assert.equal(log.level, 'warn');
  // The cap is read at each check: Brian raising it lets another upload's chunks through the same day.
  h.props.api.setProperty('LIMIT_UPLOAD_MB_PER_DAY', '200');
  const other = startUpload(h, session, { size: 1000 });
  assert.equal(sendChunk(h, session, other, 0, asciiStl(1000)).ok, true);
  assert.equal(dayBytes(h), CAP + SLACK + 1000);
});

test('R2: a 308 partial refunds exactly the bytes Drive did not keep (also a rewind); 200/201 never refunds', () => {
  const { h, session } = ready();
  const bytes = asciiStl(3 * CHUNK + 1000);
  const id = startUpload(h, session, { size: bytes.length });
  assert.equal(sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK)).ok, true);
  assert.equal(dayBytes(h), CHUNK);
  // Drive keeps only 256 KiB of the second chunk.
  h.drive.failNext({ method: 'PUT', status: 308, headers: { Range: `bytes=0-${CHUNK + 262143}` }, body: '' });
  assert.deepEqual(sendChunk(h, session, id, CHUNK, bytes.subarray(CHUNK, 2 * CHUNK)).data, { received: CHUNK + 262144, complete: false });
  assert.equal(dayBytes(h), CHUNK + 262144, 'reserved 4 MiB, refunded 4 MiB - 256 KiB');
  // Drive rewinds below the chunk's offset: the whole chunk is refunded, earlier chunks stay counted.
  const id2 = startUpload(h, session, { size: bytes.length });
  assert.equal(sendChunk(h, session, id2, 0, bytes.subarray(0, CHUNK)).ok, true);
  const mid = dayBytes(h);
  h.drive.failNext({ method: 'PUT', status: 308, headers: { Range: 'bytes=0-262143' }, body: '' });
  assert.deepEqual(sendChunk(h, session, id2, CHUNK, bytes.subarray(CHUNK, 2 * CHUNK)).data, { received: 262144, complete: false });
  assert.equal(dayBytes(h), mid, 'whole chunk refunded, never below what was kept before');
  // Unreadable Range -> failed, no refund.
  const id3 = startUpload(h, session, { size: bytes.length });
  h.drive.failNext({ method: 'PUT', status: 308, headers: { Range: 'bytes 0-12' }, body: '' });
  const before = dayBytes(h);
  assert.equal(sendChunk(h, session, id3, 0, bytes.subarray(0, CHUNK)).error.code, 'UPLOAD_FAILED');
  assert.equal(dayBytes(h), before + CHUNK, 'Drive may hold them: stays counted');
});

test('R2: lock busy at finish -> counter unchanged (overcount), UPLOAD_REFUND_SKIPPED logged, mutex released', () => {
  const { h, session } = ready();
  const bytes = asciiStl(5000000);
  const id = startUpload(h, session, { size: bytes.length });
  h.drive.failNext({ method: 'PUT', status: 308, headers: { Range: 'bytes=0-262143' }, body: '' });
  h.lock.state.busyQueue = [false, false, true]; // mutex, reserve, then finish finds the lock busy
  assert.deepEqual(sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK)).data, { received: 262144, complete: false });
  assert.equal(dayBytes(h), CHUNK, 'nothing refunded');
  const log = h.rows('log').find((l) => l.code === 'UPLOAD_REFUND_SKIPPED');
  assert.equal(log.level, 'warn');
  assert.equal(h.cache.cache.get(`inflight:${id}`), null);
  // Nothing to refund (a full chunk accepted) -> finish takes no lock and logs nothing.
  const id2 = startUpload(h, session, { size: bytes.length });
  const acq = h.lock.state.acquisitions;
  assert.equal(sendChunk(h, session, id2, 0, bytes.subarray(0, CHUNK)).ok, true);
  assert.equal(h.lock.state.acquisitions - acq, 2, 'mutex + reserve only');
  assert.equal(logCodes(h).filter((c) => c === 'UPLOAD_REFUND_SKIPPED').length, 1);
});

test('R2: a refund after local midnight is skipped (the reserved day is gone; the new day starts at 0)', () => {
  // 23:58 in Chicago (UTC-6) on 2026-12-03.
  const { h, session } = ready({ now: Date.UTC(2026, 11, 4, 5, 58, 0) });
  const bytes = asciiStl(5000000);
  const id = startUpload(h, session, { size: bytes.length });
  h.drive.failNext({
    method: 'PUT', status: 308, headers: { Range: 'bytes=0-262143' }, body: '',
    before: () => h.clock.advanceMinutes(3),
  });
  assert.equal(sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK)).ok, true);
  const c = counters(h);
  assert.equal(c.day, '2026-12-03');
  assert.equal(c.uploadBytes, CHUNK, 'yesterday stays as reserved');
  assert.equal(h.run('dayCounters_().uploadBytes'), 0, 'today was not debited');
  assert.equal(h.run('dayCounters_().day'), '2026-12-04');
});

test('bumpDayCounter_ takes negative steps and clamps at 0; a fresh day has uploadStarts 0', () => {
  const h = fresh();
  assert.equal(h.run('dayCounters_().uploadStarts'), 0);
  setDayCounters(h, { uploadBytes: 100 });
  assert.equal(h.run("bumpDayCounter_('uploadBytes', -30)"), 70);
  assert.equal(h.run("bumpDayCounter_('uploadBytes', -500)"), 0);
  assert.equal(dayBytes(h), 0);
  h.props.api.setProperty('DAY_COUNTERS', JSON.stringify({ day: h.run('todayLocal_()'), uploadStarts: -4, uploadBytes: 'x' }));
  assert.equal(h.run('dayCounters_().uploadStarts'), 0, 'a hand-edited negative reads as 0');
});

test('I-START: the 81st start of the day -> RATE_LIMITED{day} before any fetch, across many sessions; never given back', () => {
  const h = fresh();
  const sessions = [];
  for (let i = 0; i < 11; i += 1) sessions.push(unlock(h));
  h.clock.advanceSeconds(20);
  // A refused start (session cap) and a start Drive refuses: the first isn't counted, the second is.
  h.drive.failNext({ method: 'POST', urlIncludes: 'uploadType=resumable', status: 500 });
  assert.equal(start(h, sessions[0], { role: 'photo', name: 'p.jpg', size: 10 }).error.code, 'UPLOAD_FAILED');
  assert.equal(counters(h).uploadStarts, 1, 'counted before the fetch, kept after Drive refused');
  for (let n = 1; n < 80; n += 1) startUpload(h, sessions[Math.floor(n / 8)], { role: 'photo', name: 'p.jpg', size: 10 });
  assert.equal(counters(h).uploadStarts, 80);
  assert.equal(sessionStarts(h).length, 80);
  const res = start(h, sessions[10], { role: 'photo', name: 'p.jpg', size: 10 });
  assert.equal(res.error.code, 'RATE_LIMITED');
  assert.equal(res.error.scope, 'day');
  assert.equal(sessionStarts(h).length, 80, 'refused before any fetch');
  assert.equal(counters(h).uploadStarts, 80, 'a refused start is not counted');
  assert.equal(h.rows('uploads').length, 79, 'one row per start Drive accepted');
  assert.deepEqual(h.props.state.unlockedWrites, []);
});

test('I-START: LIMIT_UPLOAD_STARTS_PER_DAY is read, and values above 200 are read as 200', () => {
  const { h, session } = ready();
  h.props.api.setProperty('LIMIT_UPLOAD_STARTS_PER_DAY', '5');
  setDayCounters(h, { uploadStarts: 5 });
  assert.equal(start(h, session, { role: 'photo', name: 'p.jpg', size: 10 }).error.scope, 'day');
  h.props.api.setProperty('LIMIT_UPLOAD_STARTS_PER_DAY', '100000');
  setDayCounters(h, { uploadStarts: 200 });
  assert.equal(start(h, session, { role: 'photo', name: 'p.jpg', size: 10 }).error.scope, 'day');
  setDayCounters(h, { uploadStarts: 199 });
  assert.equal(start(h, session, { role: 'photo', name: 'p.jpg', size: 10 }).ok, true);
  assert.equal(counters(h).uploadStarts, 200);
  h.props.api.setProperty('LIMIT_UPLOAD_STARTS_PER_DAY', 'lots');
  setDayCounters(h, { uploadStarts: 80 });
  assert.equal(start(h, session, { role: 'photo', name: 'p.jpg', size: 10 }).error.scope, 'day', 'unreadable -> default 80');
});

test('I-START: 100 live UPLOAD_URI_* keys -> RATE_LIMITED{day} with nothing fetched; 99 lets one through', () => {
  const { h, session } = ready();
  for (let i = 0; i < 100; i += 1) h.props.api.setProperty(`UPLOAD_URI_${String(i).padStart(32, '0')}`, 'https://www.googleapis.com/upload/drive/v3/files?upload_id=x');
  const before = h.urlFetch.state.calls.length;
  const res = start(h, session, { role: 'photo', name: 'p.jpg', size: 10 });
  assert.equal(res.error.code, 'RATE_LIMITED');
  assert.equal(res.error.scope, 'day');
  assert.equal(h.urlFetch.state.calls.length, before);
  assert.equal(counters(h).uploadStarts ?? 0, 0);
  h.props.api.deleteProperty(`UPLOAD_URI_${'0'.repeat(32)}`);
  assert.equal(start(h, session, { role: 'photo', name: 'p.jpg', size: 10 }).ok, true);
  assert.equal(h.props.api.getKeys().filter((k) => k.startsWith('UPLOAD_URI_')).length, 100);
});

test('R5: a failed upload gives its declared bytes back to the session, so an honest restart is not refused', () => {
  const { h, session, sid } = ready();
  const bytes = asciiStl(MODEL_MAX);
  const id = startUpload(h, session, { size: MODEL_MAX });
  h.drive.failNext({ method: 'PUT', status: 503 });
  assert.equal(sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK)).error.code, 'UPLOAD_FAILED');
  assert.deepEqual(JSON.parse(h.cache.cache.get(`sess:${sid}`)), { starts: 1, bytes: 0 }, 'starts are never given back');
  const again = startUpload(h, session, { size: MODEL_MAX });
  for (let offset = 0; offset < MODEL_MAX; offset += CHUNK) {
    assert.equal(sendChunk(h, session, again, offset, bytes.subarray(offset, offset + CHUNK)).ok, true);
  }
  assert.equal(row(h, again).status, 'complete');
  // FILE_TYPE at offset 0 and an R1 refusal refund too.
  const bad = startUpload(h, session, { role: 'model', name: 'x.stl', size: 10 * MIB });
  assert.equal(sendChunk(h, session, bad, 0, Buffer.alloc(CHUNK, 0)).error.code, 'FILE_TYPE');
  assert.equal(JSON.parse(h.cache.cache.get(`sess:${sid}`)).bytes, MODEL_MAX);
  const capped = startUpload(h, session, { size: 10 * MIB });
  setDayCounters(h, { uploadBytes: CAP + SLACK });
  assert.equal(sendChunk(h, session, capped, 0, bytes.subarray(0, CHUNK)).error.scope, 'day');
  assert.deepEqual(JSON.parse(h.cache.cache.get(`sess:${sid}`)), { starts: 4, bytes: MODEL_MAX });
});

test('R5: lock busy at finish -> session refund skipped and logged; the restart then meets the session cap (rare, soft)', () => {
  const { h, session } = ready();
  const id = startUpload(h, session, { size: MODEL_MAX });
  h.drive.failNext({ method: 'PUT', status: 503 });
  h.lock.state.busyQueue = [false, false, true];
  assert.equal(sendChunk(h, session, id, 0, asciiStl(CHUNK)).error.code, 'UPLOAD_FAILED');
  assert.ok(logCodes(h).includes('UPLOAD_REFUND_SKIPPED'));
  assert.equal(start(h, session, { role: 'model', name: 'a.stl', size: MODEL_MAX }).error.scope, 'session');
});

test('P1: attach moves only files whose parent is _staging; already-moved -> attached; elsewhere -> PARENT_MISMATCH, no Drive write', () => {
  const { h, sid } = ready();
  const staging = h.props.api.getProperty('STAGING_FOLDER_ID');
  const root = h.props.api.getProperty('ROOT_FOLDER_ID');
  const folder = h.drive.seedFile({ name: '1009 - clip', parents: [root], mimeType: 'application/vnd.google-apps.folder' });
  const elsewhere = h.drive.seedFile({ name: 'Brian tax return.pdf', parents: [root], mimeType: 'application/pdf' }, Buffer.alloc(8));
  const outside = seedUpload(h, { sid, ticket: 1009, name: 'a.stl' });
  const moved = seedUpload(h, { sid, ticket: 1009, role: 'photo', name: 'p.jpg' });
  const trashed = seedUpload(h, { sid, ticket: 1009, role: 'photo', name: 'q.jpg' });
  const fine = seedUpload(h, { sid, ticket: 1009, role: 'photo', name: 'r.jpg' });
  // The Lead (or anyone with the Sheet) points a row at a file outside staging.
  h.apiWrite('uploads', rowIndex(h, outside), 'drive_file_id', elsewhere);
  // An earlier move landed but its row write didn't.
  h.drive.files.get(row(h, moved).drive_file_id).parents = [folder];
  h.drive.files.get(row(h, trashed).drive_file_id).trashed = true;

  assert.equal(h.run(`attachUploads_(1009, ${JSON.stringify(folder)})`), false);
  const patches = h.drive.requests.filter((r) => r.method === 'PATCH' || r.method === 'DELETE');
  assert.deepEqual(patches.map((r) => r.url.split('?')[0].split('/').pop()), [row(h, fine).drive_file_id], 'only the staging file moved');
  assert.deepEqual(h.drive.view(elsewhere).parents, [root], 'the outside file is untouched');
  assert.equal(h.drive.view(elsewhere).name, 'Brian tax return.pdf');
  assert.deepEqual(
    [outside, moved, trashed, fine].map((id) => row(h, id).status),
    ['complete', 'attached', 'complete', 'attached'],
  );
  const mism = h.rows('log').filter((l) => l.code === 'PARENT_MISMATCH');
  assert.equal(mism.length, 2);
  assert.ok(mism.every((l) => l.level === 'warn' && l.ticket === 1009));
  assert.deepEqual(h.drive.view(row(h, fine).drive_file_id).parents, [folder]);
  assert.ok(!staging || h.drive.view(row(h, fine).drive_file_id).parents.indexOf(staging) === -1);
});

test('P1: a Drive error on the parent check is ATTACH_FAILED (retried by tick), not a move', () => {
  const { h, session } = ready();
  const id = uploadFile(h, session, { bytes: asciiStl(1000) });
  h.apiWrite('uploads', rowIndex(h, id), 'ticket', 1009);
  const root = h.props.api.getProperty('ROOT_FOLDER_ID');
  const folder = h.drive.seedFile({ name: '1009', parents: [root], mimeType: 'application/vnd.google-apps.folder' });
  h.drive.failNext({ method: 'GET', urlIncludes: 'parents', status: 503 });
  assert.equal(h.run(`attachUploads_(1009, ${JSON.stringify(folder)})`), false);
  assert.ok(!h.drive.requests.some((r) => r.method === 'PATCH'));
  assert.equal(row(h, id).status, 'complete');
  assert.ok(logCodes(h).includes('ATTACH_FAILED'));
  assert.equal(h.run(`attachUploads_(1009, ${JSON.stringify(folder)})`), true);
  assert.equal(row(h, id).status, 'attached');
});
