// Uploads (B4: §6.1 upload.start / upload.chunk, §8; AC-5, AC-6, AC-8 upload cap; S1 findings 4, 6, 15).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TEST_PIN } from './harness/load.mjs';
import {
  BASE_REQUEST,
  CHUNK,
  unlock,
  sidOf,
  asciiStl,
  jpegBytes,
  startUpload,
  sendChunk,
  uploadFile,
  setDayCounters,
} from './contract-lib.mjs';

const MODEL_MAX = 26214400;

function fresh() {
  const h = createHarness();
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
  return h;
}

function ready() {
  const h = fresh();
  const session = unlock(h);
  h.clock.advanceSeconds(20);
  return { h, session, sid: sidOf(h, session) };
}

const start = (h, session, req) => h.call({ v: 1, action: 'upload.start', session, ...req });
const row = (h, id) => h.rows('uploads').find((u) => u.upload_id === id);
const uriProp = (h, id) => h.props.api.getProperty(`UPLOAD_URI_${id}`);
const dayBytes = (h) => JSON.parse(h.props.api.getProperty('DAY_COUNTERS') ?? '{"uploadBytes":0}').uploadBytes;
const puts = (h) => h.drive.requests.filter((r) => r.method === 'PUT');

function binaryStl(triangles, header = 'solid but actually binary') {
  const b = Buffer.alloc(84 + 50 * triangles);
  b.write(header, 0, 'latin1');
  b.writeUInt32LE(triangles, 80);
  return b;
}

test('DoD: a 25 MB model arrives in 7 chunks; Drive holds the exact bytes; each chunk reserved before its PUT', () => {
  const { h, session } = ready();
  const bytes = asciiStl(MODEL_MAX);
  const id = startUpload(h, session, { role: 'model', name: 'Big Clip.STL', size: MODEL_MAX });
  assert.equal(dayBytes(h), 0, 'upload.start adds nothing to the day counter');
  assert.match(uriProp(h, id), /^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\?.*upload_id=/);
  const answers = [];
  for (let offset = 0; offset < MODEL_MAX; offset += CHUNK) {
    const res = sendChunk(h, session, id, offset, bytes.subarray(offset, offset + CHUNK));
    assert.equal(res.ok, true, JSON.stringify(res));
    answers.push(res.data);
    assert.equal(dayBytes(h), Math.min(offset + CHUNK, MODEL_MAX), 'bytes reserved chunk by chunk');
  }
  assert.equal(answers.length, 7);
  assert.deepEqual(answers[0], { received: CHUNK, complete: false });
  assert.deepEqual(answers[6], { received: MODEL_MAX, complete: true });
  const u = row(h, id);
  assert.equal(u.status, 'complete');
  assert.equal(u.bytes_received, MODEL_MAX);
  assert.equal(u.file_name, 'Big Clip.stl');
  assert.equal(u.mime, 'model/stl');
  assert.ok(h.drive.bytes(u.drive_file_id).equals(bytes));
  const file = h.drive.view(u.drive_file_id);
  assert.deepEqual(file.parents, [h.props.api.getProperty('STAGING_FOLDER_ID')]);
  assert.equal(file.mimeType, 'model/stl');
  assert.equal(uriProp(h, id), null, 'URI property deleted on complete');
  assert.equal(puts(h).length, 7);
  assert.ok(puts(h).every((r) => r.authorization === false), 'no Authorization header on session-URI PUTs');
  const putCalls = h.urlFetch.state.calls.filter((c) => c.method === 'PUT');
  assert.ok(putCalls.every((c) => c.followRedirects === false && c.muted === true));
  assert.equal(h.cache.cache.get(`inflight:${id}`), null, 'mutex released');
});

test('DoD: offset replay (lost response) answers UPLOAD_OFFSET with Drive\'s count; a resent last chunk learns it is done', () => {
  const { h, session } = ready();
  const bytes = asciiStl(5000000);
  const id = startUpload(h, session, { size: bytes.length });
  assert.equal(sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK)).ok, true);
  const again = sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK));
  assert.equal(again.error.code, 'UPLOAD_OFFSET');
  assert.equal(again.error.expectedOffset, CHUNK);
  assert.equal(puts(h).length, 1, 'the replay never reached Drive');
  assert.equal(dayBytes(h), CHUNK, 'and was not counted twice');
  assert.deepEqual(sendChunk(h, session, id, CHUNK, bytes.subarray(CHUNK)).data, { received: 5000000, complete: true });
  const last = sendChunk(h, session, id, CHUNK, bytes.subarray(CHUNK));
  assert.equal(last.error.code, 'UPLOAD_OFFSET');
  assert.equal(last.error.expectedOffset, 5000000);
});

test('DoD: wrong type at offset 0 (a JPEG named .stl) is never forwarded to Drive; the upload is dead', () => {
  const { h, session } = ready();
  const id = startUpload(h, session, { name: 'photo.stl', size: 5000000 });
  const res = sendChunk(h, session, id, 0, jpegBytes(5000000).subarray(0, CHUNK));
  assert.equal(res.error.code, 'FILE_TYPE');
  assert.equal(puts(h).length, 0);
  assert.equal(row(h, id).status, 'failed');
  assert.equal(uriProp(h, id), null);
  assert.equal(dayBytes(h), 0);
  assert.equal(sendChunk(h, session, id, 0, asciiStl(CHUNK)).error.code, 'UPLOAD_NOT_FOUND');
});

test('DoD: Drive reports a different size on completion -> UPLOAD_FAILED, the staging file is hard-deleted', () => {
  const { h, session } = ready();
  const bytes = asciiStl(1000);
  const id = startUpload(h, session, { size: 1000 });
  h.drive.failNext({ method: 'GET', urlIncludes: 'fields=size', status: 200, body: { size: '999' } });
  assert.equal(sendChunk(h, session, id, 0, bytes).error.code, 'UPLOAD_FAILED');
  assert.equal(row(h, id).status, 'failed');
  assert.equal(row(h, id).drive_file_id, '');
  assert.equal(uriProp(h, id), null);
  assert.ok(h.drive.requests.some((r) => r.method === 'DELETE'));
  assert.equal([...h.drive.files.values()].filter((f) => f.mimeType === 'model/stl').length, 0);
});

test('magic bytes (§8.3): each type, incl. a binary STL whose header starts with "solid"', () => {
  const cases = [
    ['model', 'a.stl', binaryStl(3), true],
    ['model', 'b.stl', binaryStl(3).subarray(0, 84 + 50 * 2), false], // count says 3, size says 2: and not ASCII
    ['model', 'c.stl', Buffer.concat([Buffer.from('  \n solid x\n'), asciiStl(500)]), true],
    ['model', 'd.stl', Buffer.from('hello world, not a model at all'), false],
    ['model', 'e.stl', Buffer.concat([Buffer.from('solid x\n'), Buffer.from([0, 1, 2, 3]), asciiStl(600)]), false],
    ['model', 'f.3mf', Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(200)]), true],
    ['model', 'g.3mf', Buffer.concat([Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(200)]), false],
    ['model', 'h.step', Buffer.from('\ufeff\r\n ISO-10303-21;\nHEADER;\n', 'utf8'), true],
    ['model', 'i.stp', Buffer.from('ISO-10303-21;\n'), true],
    ['model', 'j.step', Buffer.from('ISO-10303-22;\n'), false],
    ['photo', 'k.jpg', jpegBytes(5000), true],
    ['photo', 'l.jpeg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xfe]), Buffer.alloc(100)]), false],
    ['photo', 'm.jpg', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(100)]), false],
  ];
  for (const [role, name, bytes, ok] of cases) {
    const { h, session } = ready();
    const id = startUpload(h, session, { role, name, size: bytes.length });
    const res = sendChunk(h, session, id, 0, bytes);
    assert.equal(res.ok, ok, `${name}: ${JSON.stringify(res)}`);
    if (!ok) {
      assert.equal(res.error.code, 'FILE_TYPE', name);
      assert.equal(puts(h).length, 0, `${name}: not forwarded`);
    }
  }
});

test('upload.start: extension must fit the role; server sets the MIME; validation and size errors', () => {
  const { h, session } = ready();
  assert.equal(start(h, session, { role: 'photo', name: 'clip.stl', size: 10 }).error.code, 'FILE_TYPE');
  assert.equal(start(h, session, { role: 'model', name: 'photo.jpg', size: 10 }).error.code, 'FILE_TYPE');
  assert.equal(start(h, session, { role: 'model', name: 'clip', size: 10 }).error.code, 'FILE_TYPE');
  assert.equal(start(h, session, { role: 'model', name: 'clip.stl.exe', size: 10 }).error.code, 'FILE_TYPE');
  assert.equal(start(h, session, { role: 'model', name: 'clip.stl', size: MODEL_MAX + 1 }).error.code, 'FILE_TOO_BIG');
  assert.equal(start(h, session, { role: 'photo', name: 'p.jpg', size: 2621441 }).error.code, 'FILE_TOO_BIG');
  assert.deepEqual(start(h, session, { name: 'a.stl', size: 1 }).error.fields, { role: 'required' });
  assert.deepEqual(start(h, session, { role: 'model', size: 1 }).error.fields, { name: 'required' });
  assert.deepEqual(start(h, session, { role: 'model', name: 'a.stl', size: 0 }).error.fields, { size: 'out_of_range' });
  assert.deepEqual(start(h, session, { role: 'model', name: 'a.stl', size: '10' }).error.fields, { size: 'invalid' });
  assert.deepEqual(start(h, session, { role: 'model', name: 'a.stl', size: 1.5 }).error.fields, { size: 'invalid' });
  assert.deepEqual(start(h, session, { role: 'model', name: `${'a'.repeat(256)}.stl`, size: 1 }).error.fields, { name: 'too_long' });
  const ok = start(h, session, { role: 'model', name: 'Part.3MF', size: 10 });
  assert.equal(row(h, ok.data.uploadId).mime, 'model/3mf');
  assert.equal(row(h, ok.data.uploadId).file_name, 'Part.3mf');
  assert.equal(ok.data.chunkSize, CHUNK);
});

test('file names (§8.4): base name only, unsafe characters replaced, repeats collapsed, 100 chars, lowercased extension', () => {
  const h = fresh();
  const clean = (name) => {
    const base = h.run(`baseFileName_(${JSON.stringify(name)})`);
    return h.run(`sanitizeFileName_(${JSON.stringify(base)}, fileExtension_(${JSON.stringify(base)}))`);
  };
  assert.equal(clean('C:\\Users\\pat\\My clip (v2)!!.STL'), 'My clip (v2)_.stl');
  assert.equal(clean('../../=cmd|calc.stl'), 'cmd_calc.stl');
  assert.equal(clean('/tmp/.hidden.stl'), 'hidden.stl');
  assert.equal(clean('.stl'), 'file.stl');
  assert.equal(clean('Ünïcødé   name\u200b.jpeg'), 'n_c_d_ name.jpeg');
  assert.equal(clean('a...b.stp'), 'a.b.stp');
  const long = clean(`${'x'.repeat(300)}.step`);
  assert.equal(long.length, 100);
  assert.ok(long.endsWith('.step'));
});

test('parallel chunk of the same upload -> BUSY; the mutex is released after success and after errors', () => {
  const { h, session } = ready();
  const bytes = asciiStl(5000000);
  const id = startUpload(h, session, { size: bytes.length });
  h.cache.cache.put(`inflight:${id}`, '1', 120);
  assert.equal(sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK)).error.code, 'BUSY');
  assert.equal(puts(h).length, 0);
  h.cache.cache.remove(`inflight:${id}`);
  assert.equal(sendChunk(h, session, id, 4096, bytes.subarray(0, CHUNK)).error.code, 'UPLOAD_OFFSET');
  assert.equal(h.cache.cache.get(`inflight:${id}`), null);
  assert.equal(sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK)).ok, true);
  assert.equal(h.cache.cache.get(`inflight:${id}`), null);
  // The mutex expires on its own (TTL 120 s) if an execution dies holding it.
  h.cache.cache.put(`inflight:${id}`, '1', 120);
  h.clock.advanceSeconds(121);
  assert.equal(sendChunk(h, session, id, CHUNK, bytes.subarray(CHUNK)).ok, true);
});

test('bytes_received comes from Drive\'s 308 Range header, never the client\'s numbers', () => {
  const { h, session } = ready();
  const bytes = asciiStl(9000000);
  const id = startUpload(h, session, { size: bytes.length });
  h.drive.failNext({ method: 'PUT', status: 308, headers: { range: 'bytes=0-262143' }, body: '' });
  assert.deepEqual(sendChunk(h, session, id, 0, bytes.subarray(0, CHUNK)).data, { received: 262144, complete: false });
  assert.equal(row(h, id).bytes_received, 262144);
  assert.equal(dayBytes(h), 262144, 'only what Drive accepted is counted');
  const next = sendChunk(h, session, id, CHUNK, bytes.subarray(CHUNK, 2 * CHUNK));
  assert.equal(next.error.expectedOffset, 262144);

  const other = startUpload(h, session, { size: bytes.length });
  h.drive.failNext({ method: 'PUT', status: 308, headers: {}, body: '' });
  assert.deepEqual(sendChunk(h, session, other, 0, bytes.subarray(0, CHUNK)).data, { received: 0, complete: false });
  assert.equal(row(h, other).bytes_received, 0);

  const third = startUpload(h, session, { size: bytes.length });
  h.drive.failNext({ method: 'PUT', status: 308, headers: { Range: 'bytes=0-99999999' }, body: '' });
  assert.equal(sendChunk(h, session, third, 0, bytes.subarray(0, CHUNK)).error.code, 'UPLOAD_FAILED');
});

test('a bad session URI is never fetched (property tampered) and Drive handing back a foreign URI fails the start', () => {
  const { h, session } = ready();
  const bytes = asciiStl(1000);
  const id = startUpload(h, session, { size: 1000 });
  h.props.api.setProperty(`UPLOAD_URI_${id}`, 'https://evil.example.com/upload/drive/v3/files?upload_id=x');
  const before = h.urlFetch.state.calls.length;
  assert.equal(sendChunk(h, session, id, 0, bytes).error.code, 'UPLOAD_FAILED');
  assert.equal(h.urlFetch.state.calls.length, before, 'nothing fetched');
  assert.equal(row(h, id).status, 'failed');

  const lookalike = startUpload(h, session, { size: 1000 });
  h.props.api.setProperty(`UPLOAD_URI_${lookalike}`, 'https://www.googleapis.com/upload/drive/v3/files.evil.example?upload_id=x');
  const before2 = h.urlFetch.state.calls.length;
  assert.equal(sendChunk(h, session, lookalike, 0, bytes).error.code, 'UPLOAD_FAILED');
  assert.equal(h.urlFetch.state.calls.length, before2);

  h.drive.failNext({ method: 'POST', urlIncludes: 'uploadType=resumable', status: 200, headers: { Location: 'https://evil.example.com/?upload_id=1' }, body: '' });
  const res = start(h, session, { role: 'model', name: 'a.stl', size: 10 });
  assert.equal(res.error.code, 'UPLOAD_FAILED');
  assert.ok(![...h.props.store.values()].some((v) => v.includes('evil.example.com/?')));
});

test('M2 security delta: a failed upload.start gives the session its declared bytes back; an honest restart works', () => {
  const { h, session, sid } = ready();
  h.drive.failNext({ method: 'POST', urlIncludes: 'uploadType=resumable', status: 503 });
  const failed = start(h, session, { role: 'model', name: 'big.stl', size: MODEL_MAX });
  assert.equal(failed.error.code, 'UPLOAD_FAILED');
  const counts = JSON.parse(h.cache.service.getScriptCache().get(`sess:${sid}`));
  assert.deepEqual(counts, { starts: 1, bytes: 0 }, 'bytes refunded, the start stays counted');
  assert.equal(JSON.parse(h.props.api.getProperty('DAY_COUNTERS')).uploadStarts, 1, 'day start count is not given back');

  // Without the refund, 25 MiB + 25 MiB would pass the 40 MiB session cap and this would be RATE_LIMITED.
  const again = start(h, session, { role: 'model', name: 'big.stl', size: MODEL_MAX });
  assert.ok(again.ok, JSON.stringify(again));
  assert.equal(JSON.parse(h.props.api.getProperty('DAY_COUNTERS')).uploadStarts, 2);
  assert.deepEqual(JSON.parse(h.cache.service.getScriptCache().get(`sess:${sid}`)), { starts: 2, bytes: MODEL_MAX });

  // A thrown fetch error at start refunds too.
  h.drive.failNext({ method: 'POST', urlIncludes: 'uploadType=resumable', throws: 'Address unavailable' });
  const thrown = start(h, session, { role: 'photo', name: 'p.jpg', size: 1000 });
  assert.equal(thrown.ok, false);
  assert.deepEqual(JSON.parse(h.cache.service.getScriptCache().get(`sess:${sid}`)), { starts: 3, bytes: MODEL_MAX });
});

test('Drive errors mid-upload (5xx, expired session 404, network) -> UPLOAD_FAILED, URI dropped, reserved bytes stay counted (R2)', () => {
  for (const fail of [{ status: 503 }, { status: 404 }, { throws: 'Address unavailable' }]) {
    const { h, session } = ready();
    const id = startUpload(h, session, { size: 1000 });
    h.drive.failNext({ method: 'PUT', ...fail });
    assert.equal(sendChunk(h, session, id, 0, asciiStl(1000)).error.code, 'UPLOAD_FAILED');
    assert.equal(row(h, id).status, 'failed');
    assert.equal(uriProp(h, id), null);
    assert.equal(dayBytes(h), 1000, 'reserved before the PUT; Drive may hold them, so no refund (§8.1.1 R2)');
    assert.equal(h.cache.cache.get(`inflight:${id}`), null);
  }
});

test('chunk shape: not chunkSize and not the last -> BAD_REQUEST; past the declared size -> FILE_TOO_BIG; bad base64', () => {
  const { h, session } = ready();
  const id = startUpload(h, session, { size: 5000000 });
  assert.equal(sendChunk(h, session, id, 0, asciiStl(262144)).error.code, 'BAD_REQUEST');
  const small = startUpload(h, session, { size: 1000 });
  assert.equal(sendChunk(h, session, small, 0, asciiStl(1001)).error.code, 'FILE_TOO_BIG');
  assert.equal(h.call({ v: 1, action: 'upload.chunk', session, uploadId: id, offset: 0, data: '%%%' }).error.code, 'BAD_REQUEST');
  assert.equal(h.call({ v: 1, action: 'upload.chunk', session, uploadId: id, offset: -1, data: 'AAAA' }).error.code, 'BAD_REQUEST');
  assert.equal(h.call({ v: 1, action: 'upload.chunk', session, uploadId: id, offset: '0', data: 'AAAA' }).error.code, 'BAD_REQUEST');
  assert.equal(row(h, id).status, 'open', 'shape errors leave the upload usable');
  assert.equal(puts(h).length, 0);
});

test('another session can\'t send chunks to my upload (UPLOAD_NOT_FOUND); after submit the session is used', () => {
  const { h, session } = ready();
  const id = startUpload(h, session, { size: 1000 });
  const other = unlock(h);
  assert.equal(sendChunk(h, other, id, 0, asciiStl(1000)).error.code, 'UPLOAD_NOT_FOUND');
  assert.equal(sendChunk(h, session, id, 0, asciiStl(1000)).ok, true);
  const res = h.call({ v: 1, action: 'submit', session, hp: '', request: { ...BASE_REQUEST, modelLink: '' }, uploads: [id] });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(start(h, session, { role: 'photo', name: 'p.jpg', size: 10 }).error.code, 'SESSION_USED');
  assert.equal(sendChunk(h, session, id, 0, asciiStl(1000)).error.code, 'SESSION_USED');
});

test('day cap (AC-8): checked on start, counted on arrival; an abandoned start never burns it; pause -> RATE_LIMITED day', () => {
  const { h, session } = ready();
  // Abandoned starts declare a lot and send nothing.
  for (let i = 0; i < 3; i += 1) startUpload(h, session, { size: 10 * 1048576 });
  assert.equal(dayBytes(h), 0);
  setDayCounters(h, { uploadBytes: 100 * 1048576 - 5000000 });
  const fits = startUpload(h, session, { size: 5000000 });
  const over = start(h, session, { role: 'model', name: 'a.stl', size: 5000001 });
  assert.equal(over.error.code, 'RATE_LIMITED');
  assert.equal(over.error.scope, 'day');
  // An upload that passed upload.start may finish after the cap fills, while today's reserved total stays
  // ≤ cap + 40 MiB shared by all sessions (§8.1.1 I-STORE; the 12-session probe is in storage.test.mjs).
  setDayCounters(h, { uploadBytes: 100 * 1048576 });
  const bytes = asciiStl(5000000);
  assert.equal(sendChunk(h, session, fits, 0, bytes.subarray(0, CHUNK)).ok, true);
  assert.equal(sendChunk(h, session, fits, CHUNK, bytes.subarray(CHUNK)).ok, true);
  assert.equal(dayBytes(h), 100 * 1048576 + 5000000);
  // Brian can raise the cap.
  h.props.api.setProperty('LIMIT_UPLOAD_MB_PER_DAY', '200');
  assert.equal(start(h, unlock(h), { role: 'model', name: 'a.stl', size: 5000001 }).ok, true);
  const { h: h2, session: s2 } = ready();
  h2.props.api.setProperty('UPLOADS_PAUSED', 'low-storage');
  const paused = start(h2, s2, { role: 'photo', name: 'p.jpg', size: 10 });
  assert.equal(paused.error.code, 'RATE_LIMITED');
  assert.equal(paused.error.scope, 'day');
  h2.props.api.deleteProperty('UPLOADS_PAUSED');
  assert.equal(start(h2, s2, { role: 'photo', name: 'p.jpg', size: 10 }).ok, true);
});

test('per-session caps: 8 starts, 40 MB declared -> RATE_LIMITED session', () => {
  const { h, session } = ready();
  startUpload(h, session, { size: MODEL_MAX });
  const second = start(h, session, { role: 'model', name: 'b.stl', size: 15 * 1048576 + 1 });
  assert.equal(second.error.code, 'RATE_LIMITED');
  assert.equal(second.error.scope, 'session');
  for (let i = 0; i < 7; i += 1) startUpload(h, session, { role: 'photo', name: 'p.jpg', size: 10 });
  assert.equal(start(h, session, { role: 'photo', name: 'p.jpg', size: 10 }).error.scope, 'session');
  // A new session (new PIN entry) has its own counters.
  const fresh2 = unlock(h);
  assert.equal(start(h, fresh2, { role: 'photo', name: 'p.jpg', size: 10 }).ok, true);
});

test('photo metadata: Exif/XMP (APP1) and IPTC (APP13) segments are blanked in place before Drive; size unchanged', () => {
  const { h, session } = ready();
  const exif = Buffer.concat([Buffer.from('Exif\0\0GPSLatitude 36.5297N GPSLongitude 87.3595W'), Buffer.alloc(40, 0x41)]);
  const iptc = Buffer.from('Photoshop 3.0\0 Pat Example, 1 Home St');
  const seg = (marker, payload) => {
    const b = Buffer.alloc(4);
    b[0] = 0xff;
    b[1] = marker;
    b.writeUInt16BE(payload.length + 2, 2);
    return Buffer.concat([b, payload]);
  };
  const app2 = seg(0xe2, Buffer.from('ICC_PROFILE\0keep me'));
  const photo = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    seg(0xe1, exif),
    app2,
    seg(0xed, iptc),
    Buffer.from([0xff, 0xda, 0x00, 0x02]),
    Buffer.from('scan data with Exif text that must stay'),
    Buffer.from([0xff, 0xd9]),
  ]);
  const id = uploadFile(h, session, { role: 'photo', name: 'IMG_0001.JPG', bytes: photo });
  const stored = h.drive.bytes(row(h, id).drive_file_id);
  assert.equal(stored.length, photo.length);
  assert.ok(!stored.includes('GPSLatitude'));
  assert.ok(!stored.includes('Home St'));
  assert.ok(stored.includes('keep me'), 'ICC profile kept');
  assert.ok(stored.includes('scan data with Exif text that must stay'), 'image data untouched');
  assert.equal(stored[2 + 18 + 1], 0xfe, 'APP1 became a COM segment');
  assert.equal(row(h, id).file_name, 'IMG_0001.jpg');
});

test('no upload URI in any Sheet cell, log row, console line, cache entry or email; only in Script Properties', () => {
  const { h, session } = ready();
  const id = startUpload(h, session, { size: 5000000 });
  const uri = uriProp(h, id);
  assert.ok(uri);
  h.drive.failNext({ method: 'PUT', status: 500 });
  sendChunk(h, session, id, 0, asciiStl(5000000).subarray(0, CHUNK));
  const open = startUpload(h, session, { size: 1000 });
  const state = h.dumpState();
  for (const needle of [uri, 'upload_id=', 'FAKESESSION', uriProp(h, open)]) {
    assert.ok(!state.includes(needle), `found ${needle}`);
  }
  assert.ok(!state.includes(TEST_PIN));
  assert.ok(!state.includes(session));
  assert.ok(!h.run('JSON.stringify(SHEET_SCHEMA.uploads)').includes('uri'));
});

test('submit attaches: files moved from _staging into the ticket folder and renamed; a failed move is retried later', () => {
  const { h, session } = ready();
  const ids = [
    uploadFile(h, session, { role: 'photo', name: 'IMG_9.jpg', bytes: jpegBytes(3000) }),
    uploadFile(h, session, { role: 'model', name: 'Clip v2.STL', bytes: asciiStl(1000) }),
    uploadFile(h, session, { role: 'photo', name: 'IMG_10.jpg', bytes: jpegBytes(3000) }),
  ];
  h.drive.failNext({ method: 'PATCH', urlIncludes: 'addParents', status: 500 });
  const res = h.call({ v: 1, action: 'submit', session, hp: '', request: { ...BASE_REQUEST, modelLink: '' }, uploads: ids });
  assert.equal(res.ok, true, JSON.stringify(res));
  const folder = h.rows('tickets')[0].sys_folder_id;
  const staging = h.props.api.getProperty('STAGING_FOLDER_ID');
  assert.deepEqual(ids.map((id) => row(h, id).status), ['complete', 'attached', 'attached']);
  assert.ok(h.rows('log').some((l) => l.code === 'ATTACH_FAILED' && l.ticket === 1009));
  // tick (B7, §11 step 4) retries rows with a ticket and status complete.
  assert.equal(h.run(`attachUploads_(1009, ${JSON.stringify(folder)})`), true);
  assert.deepEqual(ids.map((id) => row(h, id).status), ['attached', 'attached', 'attached']);
  const files = ids.map((id) => h.drive.view(row(h, id).drive_file_id));
  assert.deepEqual(files.map((f) => f.name), ['photo 1.jpg', 'model - Clip v2.stl', 'photo 2.jpg']);
  assert.ok(files.every((f) => f.parents.length === 1 && f.parents[0] === folder && f.parents[0] !== staging));
  assert.equal(h.rows('tickets')[0].files, 'model: Clip v2.stl (0.0 MB); photos: 2');
});

test('staging sweep (daily, B8 P2): unattached uploads older than 24 h are hard-deleted (DELETE, never trash)', () => {
  const { h, session } = ready();
  const id = uploadFile(h, session, { size: 1000, bytes: asciiStl(1000) });
  const open = startUpload(h, session, { size: 5000000 });
  const fileId = row(h, id).drive_file_id;
  const stale = (uid) => h.run(`(function(){ const t = requireTable_('uploads'); const r = t.readRecords().filter(function (u) { return u.upload_id === ${JSON.stringify(uid)}; })[0]; return isStaleStagingUpload_(r, Date.now()); })()`);
  h.clock.advanceMinutes(23 * 60 + 59);
  assert.equal(stale(id), false);
  h.clock.advanceMinutes(1);
  assert.equal(stale(id), true);
  assert.equal(stale(open), true);
  h.fn('daily')();
  assert.equal(h.drive.view(fileId), null, 'gone, not in the trash');
  assert.ok(h.drive.requests.some((r) => r.method === 'DELETE' && r.url.includes(fileId)));
  assert.ok(!h.drive.requests.some((r) => r.method === 'PATCH' && r.url.includes(fileId)));
  assert.deepEqual([row(h, id).status, row(h, open).status], ['purged', 'purged']);
  assert.equal(uriProp(h, open), null);
});
