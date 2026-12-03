// Chunked uploads (architecture §6.1 upload.start / upload.chunk, §8). One file at a time, chunks in order.
import { call } from "./api.js";

export const MODEL_MAX_BYTES = 26214400;
export const MODEL_EXTENSIONS = [".stl", ".3mf", ".step", ".stp"];
export const DEFAULT_CHUNK = 4194304;
// After api.js's own BUSY retry, a chunk that is still BUSY (an earlier send of it is in flight) waits and tries
// again this many times before giving up.
export const BUSY_RETRIES = 5;
export const BUSY_WAIT_MS = 3000;
// UPLOAD_FAILED / UPLOAD_NOT_FOUND restart the file from upload.start, at most this many times.
export const MAX_RESTARTS = 2;

export function extensionOf(name) {
  const m = /\.[^./\\]+$/.exec(String(name || ""));
  return m ? m[0].toLowerCase() : "";
}

// Client-side check before any call (§8.2, §8.3). Returns null or a code: FILE_TYPE, FILE_TOO_BIG, FILE_EMPTY.
export function checkModelFile(name, size) {
  if (!MODEL_EXTENSIONS.includes(extensionOf(name))) return "FILE_TYPE";
  if (!(size > 0)) return "FILE_EMPTY";
  if (size > MODEL_MAX_BYTES) return "FILE_TOO_BIG";
  return null;
}

// [{offset, length}] covering [0, size); every chunk but the last is exactly chunkSize (§6.1 upload.chunk).
export function planChunks(size, chunkSize = DEFAULT_CHUNK) {
  if (!(size > 0) || !(chunkSize > 0)) return [];
  const out = [];
  for (let offset = 0; offset < size; offset += chunkSize) out.push({ offset, length: Math.min(chunkSize, size - offset) });
  return out;
}

// Next offset to send after the server says UPLOAD_OFFSET. Only an offset on a chunk boundary inside the file
// (or the end) is trusted; anything else means start the file over.
export function resumeOffset(expected, size, chunkSize) {
  if (!Number.isInteger(expected) || expected < 0 || expected > size) return null;
  if (expected !== size && expected % chunkSize !== 0) return null;
  return expected;
}

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

// Base64 of a Blob slice, without the data: prefix.
export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve(s.slice(s.indexOf(",") + 1));
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

// Uploads one file. Resolves to { ok: true, uploadId } or { ok: false, error } (a §6 error, or NETWORK).
// opts: { blob, name, role, session, onProgress(bytesSent, size), callImpl, toBase64, sleep, resume: {uploadId, offset} }
// On failure the result carries `resume` so a later try can continue the same upload.
export async function uploadFile(opts) {
  const callImpl = opts.callImpl || call;
  const toBase64 = opts.toBase64 || blobToBase64;
  const sleep = opts.sleep || sleepDefault;
  const { blob, name, role, session } = opts;
  const size = blob.size;
  const progress = opts.onProgress || (() => {});
  let restarts = 0;
  let uploadId = opts.resume && opts.resume.uploadId;
  let offset = (opts.resume && opts.resume.offset) || 0;
  let chunkSize = (opts.resume && opts.resume.chunkSize) || DEFAULT_CHUNK;

  for (;;) {
    if (!uploadId) {
      const start = await callImpl("upload.start", { session, role, name, size });
      if (!start.ok) return { ok: false, error: start.error };
      uploadId = start.data.uploadId;
      chunkSize = start.data.chunkSize > 0 ? start.data.chunkSize : DEFAULT_CHUNK;
      offset = 0;
    }
    progress(offset, size);

    let restart = false;
    let busyLeft = BUSY_RETRIES;
    while (offset < size) {
      const len = Math.min(chunkSize, size - offset);
      const data = await toBase64(blob.slice(offset, offset + len));
      const res = await callImpl("upload.chunk", { session, uploadId, offset, data });
      if (res.ok) {
        const got = res.data.received;
        offset = Number.isInteger(got) && got > offset && got <= size ? got : offset + len;
        busyLeft = BUSY_RETRIES;
        progress(offset, size);
        if (res.data.complete) offset = size;
        continue;
      }
      const code = res.error.code;
      if (code === "UPLOAD_OFFSET") {
        const next = resumeOffset(res.error.expectedOffset, size, chunkSize);
        if (next === null) {
          restart = true;
          break;
        }
        offset = next;
        progress(offset, size);
        continue;
      }
      if (code === "BUSY" && busyLeft-- > 0) {
        await sleep(BUSY_WAIT_MS);
        continue;
      }
      if (code === "UPLOAD_FAILED" || code === "UPLOAD_NOT_FOUND") {
        restart = true;
        break;
      }
      // The day's upload bytes are used up (§6.1, §8.1.1): the server has failed this upload. Stop for today: no
      // resume point (a resume would be refused) and no restart from upload.start.
      if (code === "RATE_LIMITED") return { ok: false, error: res.error, dayLimited: true };
      return { ok: false, error: res.error, resume: { uploadId, offset, chunkSize } };
    }
    if (!restart) return { ok: true, uploadId };
    if (restarts++ >= MAX_RESTARTS) {
      return { ok: false, error: { code: "UPLOAD_FAILED", message: "The upload didn't finish." } };
    }
    uploadId = null;
  }
}

// Words for a file that couldn't be added or uploaded (§6.2, task F4).
export function fileErrorText(error, role) {
  const what = role === "photo" ? "photo" : "model file";
  switch (error && error.code) {
    case "FILE_TYPE":
      return role === "photo"
        ? "This photo isn't a type we can take."
        : "Model files must be STL, 3MF or STEP (.stl, .3mf, .step, .stp).";
    case "FILE_TOO_BIG":
      return role === "photo" ? "This photo is too big." : "Model files can be up to 25 MB.";
    case "FILE_EMPTY":
      return `This ${what} is empty.`;
    case "PHOTO_DECODE":
      return "We couldn't read this photo. If it's a HEIC photo from an iPhone, try Safari, or share it as a JPEG.";
    case "PHOTO_TOO_BIG":
      return "This photo is still too big after shrinking. Try a smaller one.";
    case "RATE_LIMITED":
      return error.scope === "session"
        ? "That's as many files as one request can take."
        : "The desk can't take files today. You can still send your request with a link to the model.";
    case "UPLOAD_FAILED":
    case "UPLOAD_NOT_FOUND":
      return `The ${what} didn't finish uploading. Please try again.`;
    case "NETWORK":
      return `The ${what} upload was cut off. Check your connection and send again; it picks up where it stopped.`;
    case "INTERNAL":
      return `Something went wrong with this ${what}${error.ref ? ` (ref ${error.ref})` : ""}. Please try again.`;
    default:
      return `Something went wrong with this ${what}. Please try again.`;
  }
}
