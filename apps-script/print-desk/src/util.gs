/**
 * Small shared helpers: typed errors, the script lock, randomness, hashing, encoding, time.
 */

/** An expected, client-facing error. The router turns it into {ok:false, error:{code, message, ...extra}}. */
function deskError_(code, extra) {
  const err = new Error(code);
  err.name = 'DeskError';
  err.deskCode = code;
  err.extra = extra || null;
  return err;
}

function isDeskError_(err) {
  return !!(err && err.name === 'DeskError' && typeof err.deskCode === 'string');
}

/** Runs fn under the script lock; BUSY if the lock isn't free within 10 s (§6.2, §7). */
function withScriptLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LIMITS.lockWaitMs)) throw deskError_('BUSY');
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function bytesToHex_(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] & 255;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

function sha256Bytes_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8);
}

function sha256Hex_(value) {
  return bytesToHex_(sha256Bytes_(value));
}

/**
 * Random hex string (≤ 64 chars): SHA-256 over two Utilities.getUuid() values and the time (§10).
 * Used for secrets, session ids, upload ids, link nonces and INTERNAL refs.
 */
function randomHex_(chars) {
  const n = chars || 64;
  if (n > 64) throw new Error('randomHex_ max is 64 chars');
  return sha256Hex_(Utilities.getUuid() + '|' + Utilities.getUuid() + '|' + Date.now()).slice(0, n);
}

/** base64url without padding (Utilities.base64EncodeWebSafe keeps the '=' padding). */
function base64UrlNoPad_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

/** Constant-time string compare: the time taken doesn't depend on where the strings differ. */
function constantTimeEqual_(a, b) {
  const x = String(a);
  const y = String(b);
  const len = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < len; i += 1) {
    diff |= (i < x.length ? x.charCodeAt(i) : 0) ^ (i < y.length ? y.charCodeAt(i) : 0);
  }
  return diff === 0;
}

/**
 * sig(parts) (§10): lowercase hex of HMAC-SHA256(value = JSON.stringify(parts), key = HMAC_SECRET), the
 * owner-approval and recipient signature. Build parts the same way on both sides: ticket = Number(cell),
 * text = String(cell) exactly as stored (no trim).
 */
function sig_(parts) {
  const secret = getProp_(PROP.HMAC_SECRET);
  if (!secret) throw new Error('HMAC_SECRET missing: run setup');
  return bytesToHex_(Utilities.computeHmacSha256Signature(JSON.stringify(parts), secret));
}

/** True if `signature` is sig_(parts); constant-time. A blank signature never matches. */
function sigMatches_(parts, signature) {
  const s = signature === null || signature === undefined ? '' : String(signature);
  if (!/^[0-9a-f]{64}$/.test(s)) return false;
  return constantTimeEqual_(sig_(parts), s);
}

function isDate_(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime());
}

/**
 * A time as Sheet cell text (TIME_COLUMNS): ISO 8601 UTC with milliseconds, e.g. 2026-12-04T06:53:31.123Z. Text, so
 * no time zone conversion can touch it; milliseconds, so "after the last digest" (LAST_DIGEST_AT, ms) stays exact.
 */
function cellTime_(date) {
  return (date || new Date()).toISOString();
}

/** ISO-8601 UTC with seconds precision, e.g. 2026-12-03T18:00:00Z (the API's timestamp format). */
function isoUtc_(date) {
  return new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}

/** Today in the script time zone as yyyy-mm-dd. */
function todayLocal_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function scriptProps_() {
  return PropertiesService.getScriptProperties();
}

function getProp_(key) {
  return scriptProps_().getProperty(key);
}

function setProp_(key, value) {
  scriptProps_().setProperty(key, String(value));
}

/** Integer Script Property with a default when unset or not a positive integer. */
function intProp_(key, fallback) {
  const raw = getProp_(key);
  const n = raw === null ? NaN : Number(String(raw).trim());
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
