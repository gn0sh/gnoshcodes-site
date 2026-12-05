import { test } from "node:test";
import assert from "node:assert/strict";
import { deskModule } from "./fixtures/desk.mjs";
import { FakeUploadServer, fakeBlob, toBase64 } from "./fixtures/upload-server.mjs";

const u = await deskModule("js/upload.js");
const MB = 1048576;
const CHUNK = 4194304;
const noSleep = async () => {};

test("chunk plan: 25 MB model is 7 chunks of 4 MiB, the last smaller", () => {
  const size = 26214400;
  const plan = u.planChunks(size, CHUNK);
  assert.equal(plan.length, 7);
  assert.ok(plan.slice(0, 6).every((c) => c.length === CHUNK));
  assert.equal(plan[6].length, size - 6 * CHUNK);
  assert.equal(plan.reduce((a, c) => a + c.length, 0), size);
  plan.forEach((c, i) => assert.equal(c.offset, i * CHUNK));
});

test("chunk plan edge cases", () => {
  assert.deepEqual(u.planChunks(CHUNK, CHUNK), [{ offset: 0, length: CHUNK }]);
  assert.deepEqual(u.planChunks(CHUNK + 1, CHUNK), [{ offset: 0, length: CHUNK }, { offset: CHUNK, length: 1 }]);
  assert.deepEqual(u.planChunks(1, CHUNK), [{ offset: 0, length: 1 }]);
  assert.deepEqual(u.planChunks(0, CHUNK), []);
  assert.equal(u.planChunks(2 * MB).length, 1, "default chunk size is 4 MiB");
});

test("resumeOffset trusts only chunk boundaries inside the file", () => {
  assert.equal(u.resumeOffset(CHUNK, 3 * CHUNK, CHUNK), CHUNK);
  assert.equal(u.resumeOffset(3 * CHUNK, 3 * CHUNK, CHUNK), 3 * CHUNK);
  assert.equal(u.resumeOffset(10, 3 * CHUNK, CHUNK), null);
  assert.equal(u.resumeOffset(-CHUNK, 3 * CHUNK, CHUNK), null);
  assert.equal(u.resumeOffset(4 * CHUNK, 3 * CHUNK, CHUNK), null);
  assert.equal(u.resumeOffset("4194304", 3 * CHUNK, CHUNK), null);
});

test("model file check before upload: extension and 25 MB", () => {
  for (const n of ["clip.stl", "CLIP.STL", "a.3mf", "b.step", "c.stp"]) assert.equal(u.checkModelFile(n, 100), null, n);
  for (const n of ["clip.obj", "clip.stl.exe", "clip", "clip.gcode"]) assert.equal(u.checkModelFile(n, 100), "FILE_TYPE", n);
  assert.equal(u.checkModelFile("a.stl", 26214400), null);
  assert.equal(u.checkModelFile("a.stl", 26214401), "FILE_TOO_BIG");
  assert.equal(u.checkModelFile("a.stl", 0), "FILE_EMPTY");
});

test("25 MB upload: start + 7 chunks with the exact bytes, progress to 100%", async () => {
  const srv = new FakeUploadServer();
  const blob = fakeBlob(26214400);
  const seen = [];
  const res = await u.uploadFile({
    blob, name: "clip.stl", role: "model", session: "s1", callImpl: srv.call, toBase64, sleep: noSleep,
    onProgress: (sent, size) => seen.push(sent / size),
  });
  assert.equal(res.ok, true);
  assert.equal(srv.count("upload.start"), 1);
  assert.equal(srv.count("upload.chunk"), 7);
  assert.ok(srv.upload(res.uploadId).bytes.equals(blob.bytes), "server got the same bytes");
  assert.equal(seen.at(-1), 1);
  assert.deepEqual(srv.calls[0].fields, { session: "s1", role: "model", name: "clip.stl", size: 26214400 });
});

test("UPLOAD_OFFSET after a lost answer: continue from expectedOffset, no duplicate bytes", async () => {
  const srv = new FakeUploadServer();
  srv.loseAnswerOnce = 2; // 2nd chunk lands but the answer is lost (api.js gave up: NETWORK)
  const blob = fakeBlob(3 * CHUNK + 5);
  let res = await u.uploadFile({ blob, name: "a.stl", role: "model", session: "s", callImpl: srv.call, toBase64, sleep: noSleep });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "NETWORK");
  assert.equal(res.resume.offset, CHUNK, "resume point is the chunk we never heard back about");
  res = await u.uploadFile({ blob, name: "a.stl", role: "model", session: "s", callImpl: srv.call, toBase64, sleep: noSleep, resume: res.resume });
  assert.equal(res.ok, true);
  assert.equal(srv.count("upload.start"), 1, "same upload resumed");
  assert.ok(srv.lastError("UPLOAD_OFFSET"), "server said UPLOAD_OFFSET");
  assert.ok(srv.upload(res.uploadId).bytes.equals(blob.bytes));
});

test("BUSY on a chunk: waits and resends the same chunk", async () => {
  const srv = new FakeUploadServer();
  srv.busyTimes = 2;
  const waits = [];
  const res = await u.uploadFile({
    blob: fakeBlob(CHUNK + 1), name: "a.3mf", role: "model", session: "s", callImpl: srv.call, toBase64,
    sleep: async (ms) => waits.push(ms),
  });
  assert.equal(res.ok, true);
  assert.deepEqual(waits, [3000, 3000]);
});

test("BUSY that never clears gives up with BUSY", async () => {
  const srv = new FakeUploadServer();
  srv.busyTimes = 99;
  const res = await u.uploadFile({ blob: fakeBlob(10), name: "a.stl", role: "model", session: "s", callImpl: srv.call, toBase64, sleep: noSleep });
  assert.equal(res.error.code, "BUSY");
  assert.equal(srv.count("upload.chunk"), 1 + u.BUSY_RETRIES);
});

test("UPLOAD_FAILED restarts from upload.start (at most twice)", async () => {
  const srv = new FakeUploadServer();
  srv.failAtChunk = [2];
  const blob = fakeBlob(2 * CHUNK);
  const res = await u.uploadFile({ blob, name: "a.stl", role: "model", session: "s", callImpl: srv.call, toBase64, sleep: noSleep });
  assert.equal(res.ok, true);
  assert.equal(srv.count("upload.start"), 2);
  assert.ok(srv.upload(res.uploadId).bytes.equals(blob.bytes));

  const srv2 = new FakeUploadServer();
  srv2.failAtChunk = [1, 2, 3, 4];
  const r2 = await u.uploadFile({ blob: fakeBlob(10), name: "a.stl", role: "model", session: "s", callImpl: srv2.call, toBase64, sleep: noSleep });
  assert.equal(r2.error.code, "UPLOAD_FAILED");
  assert.equal(srv2.count("upload.start"), 3);
});

test("errors from upload.start come back untouched (RATE_LIMITED day while storage is paused, FILE_TYPE, session)", async () => {
  for (const e of [{ code: "RATE_LIMITED", scope: "day" }, { code: "FILE_TYPE" }, { code: "SESSION_EXPIRED" }]) {
    const srv = new FakeUploadServer();
    srv.startError = e;
    const res = await u.uploadFile({ blob: fakeBlob(10), name: "a.stl", role: "model", session: "s", callImpl: srv.call, toBase64, sleep: noSleep });
    assert.equal(res.error.code, e.code);
    assert.equal(srv.count("upload.chunk"), 0);
  }
});

test("upload.chunk RATE_LIMITED day: stops, no resume, no restart, no further chunk or start", async () => {
  const srv = new FakeUploadServer();
  const inner = srv.call;
  let chunks = 0;
  const callImpl = async (action, fields) => {
    if (action === "upload.chunk" && ++chunks === 2) {
      srv.calls.push({ action, fields: { ...fields, data: "…" } });
      return { ok: false, error: { code: "RATE_LIMITED", message: "x", scope: "day" } };
    }
    return inner(action, fields);
  };
  const res = await u.uploadFile({ blob: fakeBlob(3 * CHUNK), name: "a.stl", role: "model", session: "s", callImpl, toBase64, sleep: noSleep });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "RATE_LIMITED");
  assert.equal(res.resume, undefined, "no resume point");
  assert.equal(srv.count("upload.start"), 1, "no restart");
  assert.equal(srv.count("upload.chunk"), 2, "no chunk after the refusal");
});

test("file error words", () => {
  assert.match(u.fileErrorText({ code: "RATE_LIMITED", scope: "day" }, "model"), /can't take files today.*link/);
  assert.match(u.fileErrorText({ code: "RATE_LIMITED", scope: "whatever" }, "photo"), /can't take files today/);
  assert.match(u.fileErrorText({ code: "PHOTO_DECODE" }, "photo"), /HEIC/);
  assert.match(u.fileErrorText({ code: "FILE_TOO_BIG" }, "model"), /25 MB/);
  assert.match(u.fileErrorText({ code: "FILE_TYPE" }, "model"), /STL, 3MF or STEP/);
});
