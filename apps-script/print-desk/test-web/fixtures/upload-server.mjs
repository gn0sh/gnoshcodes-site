// In-memory stand-in for the upload.* and submit actions of §6.1, enough to test the client's chunking,
// resume and replay rules. Not the backend: the real contract checks happen against dev/stub.mjs (task B1).

export const fakeBlob = (size) => {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  const mk = (b) => ({ size: b.length, bytes: b, slice: (a, z) => mk(b.subarray(a, z)) });
  return mk(bytes);
};
export const toBase64 = async (blob) => Buffer.from(blob.bytes).toString("base64");

const fail = (code, extra = {}) => ({ ok: false, error: { code, message: code, ...extra } });

export class FakeUploadServer {
  constructor() {
    this.calls = [];
    this.uploads = new Map();
    this.n = 0;
    this.chunkNo = 0;
    this.busyTimes = 0;
    this.failAtChunk = [];
    this.loseAnswerOnce = 0;
    this.startError = null;
    this.errors = [];
    this.tickets = new Map(); // session → submit data
    this.nextTicket = 1009;
    this.submitErrors = []; // queue of errors to return from submit before succeeding
    this.call = this.call.bind(this);
  }
  count(action) {
    return this.calls.filter((c) => c.action === action).length;
  }
  upload(id) {
    return this.uploads.get(id);
  }
  lastError(code) {
    return this.errors.includes(code);
  }
  async call(action, fields) {
    this.calls.push({ action, fields: action === "upload.chunk" ? { ...fields, data: "…" } : fields });
    const r = this.handle(action, fields);
    if (!r.ok) this.errors.push(r.error.code);
    return r;
  }
  handle(action, f) {
    if (action === "upload.start") {
      if (this.startError) return fail(this.startError.code, this.startError);
      const id = (++this.n).toString(16).padStart(32, "0");
      this.uploads.set(id, { id, session: f.session, size: f.size, bytes: Buffer.alloc(0), status: "open" });
      return { ok: true, data: { uploadId: id, chunkSize: 4194304 } };
    }
    if (action === "upload.chunk") {
      this.chunkNo++;
      if (this.busyTimes > 0) {
        this.busyTimes--;
        return fail("BUSY");
      }
      const up = this.uploads.get(f.uploadId);
      if (!up || up.session !== f.session || up.status === "failed") return fail("UPLOAD_NOT_FOUND");
      if (this.failAtChunk.includes(this.chunkNo)) {
        up.status = "failed";
        return fail("UPLOAD_FAILED");
      }
      if (f.offset !== up.bytes.length) return fail("UPLOAD_OFFSET", { expectedOffset: up.bytes.length });
      const data = Buffer.from(f.data, "base64");
      if (up.bytes.length + data.length > up.size) return fail("FILE_TOO_BIG");
      if (data.length !== 4194304 && f.offset + data.length !== up.size) return fail("BAD_REQUEST");
      up.bytes = Buffer.concat([up.bytes, data]);
      const complete = up.bytes.length === up.size;
      if (complete) up.status = "complete";
      if (this.loseAnswerOnce && this.chunkNo === this.loseAnswerOnce) {
        this.loseAnswerOnce = 0;
        return fail("NETWORK");
      }
      return { ok: true, data: { received: up.bytes.length, complete } };
    }
    if (action === "submit") {
      if (this.tickets.has(f.session)) return { ok: true, data: { ...this.tickets.get(f.session), replayed: true } };
      if (this.submitErrors.length) return this.submitErrors.shift();
      const bad = f.uploads.filter((id) => {
        const up = this.uploads.get(id);
        return !up || up.session !== f.session || up.status !== "complete";
      });
      if (bad.length) return fail("UPLOAD_INCOMPLETE", { uploadIds: bad });
      const t = this.nextTicket++;
      const data = { ticket: t, url: `https://gnoshcodes.com/desk-test/ticket.html#${t}.AbCdEfGhIjKlMnOpQrSt_-`, emailed: true, replayed: false };
      this.tickets.set(f.session, data);
      return { ok: true, data };
    }
    return fail("BAD_REQUEST");
  }
}
