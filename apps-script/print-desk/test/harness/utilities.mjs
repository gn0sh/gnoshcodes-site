// Mock of Apps Script's Utilities service, backed by node:crypto.
// Fidelity points that matter for src/:
// - byte arrays are SIGNED (-128..127) plain arrays, as Apps Script returns Java byte[];
// - base64EncodeWebSafe keeps '=' padding (strip it yourself for the 22-char link key);
// - base64Decode / base64DecodeWebSafe throw on malformed input instead of silently skipping characters;
// - sleep() advances the controllable clock instead of blocking.
import { createHash, createHmac, randomUUID } from 'node:crypto';

export const DigestAlgorithm = Object.freeze({
  MD2: 'MD2',
  MD5: 'MD5',
  SHA_1: 'SHA_1',
  SHA_256: 'SHA_256',
  SHA_384: 'SHA_384',
  SHA_512: 'SHA_512',
});
export const MacAlgorithm = Object.freeze({
  HMAC_MD5: 'HMAC_MD5',
  HMAC_SHA_1: 'HMAC_SHA_1',
  HMAC_SHA_256: 'HMAC_SHA_256',
  HMAC_SHA_384: 'HMAC_SHA_384',
  HMAC_SHA_512: 'HMAC_SHA_512',
});
export const Charset = Object.freeze({ US_ASCII: 'US_ASCII', UTF_8: 'UTF_8' });

const NODE_DIGEST = { MD5: 'md5', SHA_1: 'sha1', SHA_256: 'sha256', SHA_384: 'sha384', SHA_512: 'sha512' };
const NODE_MAC = {
  HMAC_MD5: 'md5',
  HMAC_SHA_1: 'sha1',
  HMAC_SHA_256: 'sha256',
  HMAC_SHA_384: 'sha384',
  HMAC_SHA_512: 'sha512',
};

export function toSigned(buf) {
  return Array.from(buf, (b) => (b > 127 ? b - 256 : b));
}

/** Converts a string, signed byte array or FakeBlob into a Buffer, like Apps Script's overloads. */
export function toBuffer(value, charset) {
  if (value instanceof FakeBlob) return Buffer.from(value._bytes);
  if (typeof value === 'string') {
    return Buffer.from(value, charset === Charset.US_ASCII ? 'latin1' : 'utf8');
  }
  if (Array.isArray(value)) {
    for (const b of value) {
      if (!Number.isInteger(b) || b < -128 || b > 127) {
        throw new Error(`harness: byte array element ${b} is not a signed byte (-128..127)`);
      }
    }
    return Buffer.from(value.map((b) => b & 255));
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.from(value);
  throw new Error(`harness: cannot convert ${Object.prototype.toString.call(value)} to bytes`);
}

const STD_B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const WEB_B64 = /^[A-Za-z0-9_-]*={0,2}$/;

function strictDecode(text, webSafe) {
  if (typeof text !== 'string') throw new Error('Could not decode string.');
  const re = webSafe ? WEB_B64 : STD_B64;
  if (!re.test(text) || text.length % 4 === 1) throw new Error('Could not decode string.');
  return Buffer.from(text, webSafe ? 'base64url' : 'base64');
}

export class FakeBlob {
  constructor(bytes, contentType = null, name = null) {
    this._bytes = Buffer.from(bytes);
    this._type = contentType;
    this._name = name;
  }
  getBytes() {
    return toSigned(this._bytes);
  }
  getDataAsString(charset) {
    return this._bytes.toString(charset === Charset.US_ASCII ? 'latin1' : 'utf8');
  }
  getContentType() {
    return this._type;
  }
  setContentType(t) {
    this._type = t;
    return this;
  }
  getName() {
    return this._name;
  }
  setName(n) {
    this._name = n;
    return this;
  }
  setBytes(bytes) {
    this._bytes = toBuffer(bytes);
    return this;
  }
  copyBlob() {
    return new FakeBlob(this._bytes, this._type, this._name);
  }
  getBlob() {
    return this;
  }
}

const TZ_PARTS_CACHE = new Map();
function partsIn(ms, timeZone) {
  let fmt = TZ_PARTS_CACHE.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    TZ_PARTS_CACHE.set(timeZone, fmt);
  }
  const out = {};
  for (const p of fmt.formatToParts(new Date(ms))) out[p.type] = p.value;
  // Offset in minutes: local wall clock minus UTC.
  const wall = Date.UTC(+out.year, +out.month - 1, +out.day, +out.hour, +out.minute, +out.second);
  out.offsetMinutes = Math.round((wall - Math.floor(ms / 1000) * 1000) / 60000);
  out.ms = String(((ms % 1000) + 1000) % 1000).padStart(3, '0');
  return out;
}

function offsetString(minutes, colon) {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return sign + hh + (colon ? ':' : '') + mm;
}

/** Subset of java.text.SimpleDateFormat used by Utilities.formatDate. */
export function formatDate(date, timeZone, pattern) {
  const ms = typeof date === 'number' ? date : date.getTime();
  if (Number.isNaN(ms)) throw new Error('Invalid argument: date');
  const p = partsIn(ms, timeZone);
  let out = '';
  for (let i = 0; i < pattern.length; ) {
    const ch = pattern[i];
    if (ch === "'") {
      const end = pattern.indexOf("'", i + 1);
      if (end === -1) throw new Error(`harness formatDate: unterminated quote in ${pattern}`);
      out += end === i + 1 ? "'" : pattern.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (!/[A-Za-z]/.test(ch)) {
      out += ch;
      i += 1;
      continue;
    }
    let j = i;
    while (j < pattern.length && pattern[j] === ch) j += 1;
    const n = j - i;
    const token = ch.repeat(n);
    switch (token) {
      case 'yyyy':
        out += p.year;
        break;
      case 'yy':
        out += p.year.slice(-2);
        break;
      case 'MM':
        out += p.month;
        break;
      case 'dd':
        out += p.day;
        break;
      case 'HH':
        out += p.hour;
        break;
      case 'mm':
        out += p.minute;
        break;
      case 'ss':
        out += p.second;
        break;
      case 'SSS':
        out += p.ms;
        break;
      case 'EEE':
        out += p.weekday;
        break;
      case 'Z':
        out += offsetString(p.offsetMinutes, false);
        break;
      case 'XXX':
        out += p.offsetMinutes === 0 ? 'Z' : offsetString(p.offsetMinutes, true);
        break;
      default:
        throw new Error(`harness formatDate: unsupported token ${token} (add it to utilities.mjs)`);
    }
    i = j;
  }
  return out;
}

export function createUtilities({ clock }) {
  const digest = (alg, value, charset) => {
    const name = NODE_DIGEST[alg];
    if (!name) throw new Error(`harness: unsupported digest ${alg}`);
    return toSigned(createHash(name).update(toBuffer(value, charset)).digest());
  };
  const hmac = (alg, value, key, charset) => {
    const name = NODE_MAC[alg];
    if (!name) throw new Error(`harness: unsupported mac ${alg}`);
    return toSigned(createHmac(name, toBuffer(key, charset)).update(toBuffer(value, charset)).digest());
  };
  return {
    DigestAlgorithm,
    MacAlgorithm,
    Charset,
    computeDigest: digest,
    computeHmacSignature: hmac,
    computeHmacSha256Signature: (value, key, charset) => hmac(MacAlgorithm.HMAC_SHA_256, value, key, charset),
    base64Encode: (data, charset) => toBuffer(data, charset).toString('base64'),
    base64EncodeWebSafe: (data, charset) =>
      toBuffer(data, charset).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    base64Decode: (text) => toSigned(strictDecode(text, false)),
    base64DecodeWebSafe: (text) => toSigned(strictDecode(text, true)),
    getUuid: () => randomUUID(),
    formatDate,
    newBlob: (data, contentType, name) => new FakeBlob(toBuffer(data ?? []), contentType ?? null, name ?? null),
    sleep: (ms) => clock.advance(ms),
  };
}
