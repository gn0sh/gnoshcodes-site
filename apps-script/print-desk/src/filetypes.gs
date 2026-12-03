/**
 * Upload file types (§8.3, §8.4): allowed extensions per role, the server-chosen MIME, the first-bytes check,
 * file name sanitising, and photo metadata scrubbing.
 * Byte arrays here are Apps Script's signed bytes (-128..127): always read them with `& 255`.
 */

/** Extension (lowercase, no dot) -> {role, mime, magic}. The MIME is set from this, never from the client. */
const FILE_TYPES = {
  stl: { role: 'model', mime: 'model/stl', magic: 'stl' },
  '3mf': { role: 'model', mime: 'model/3mf', magic: 'zip' },
  step: { role: 'model', mime: 'model/step', magic: 'step' },
  stp: { role: 'model', mime: 'model/step', magic: 'step' },
  jpg: { role: 'photo', mime: 'image/jpeg', magic: 'jpeg' },
  jpeg: { role: 'photo', mime: 'image/jpeg', magic: 'jpeg' },
};

const FILE_NAME_MAX = 100;
const ASCII_STL_PROBE = 512;

/** The lowercased extension of a base name ('' if none), e.g. "Clip.STL" -> "stl". */
function fileExtension_(baseName) {
  const s = String(baseName);
  const dot = s.lastIndexOf('.');
  if (dot < 0 || dot === s.length - 1) return '';
  return s.slice(dot + 1).toLowerCase();
}

/** The file type for a role and extension, or null when the extension isn't allowed for that role. */
function fileTypeFor_(role, ext) {
  const t = Object.prototype.hasOwnProperty.call(FILE_TYPES, ext) ? FILE_TYPES[ext] : null;
  return t && t.role === role ? t : null;
}

/** The base name only: everything after the last / or \ (a browser may send a full path). */
function baseFileName_(name) {
  const s = cleanText_(name);
  return s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1).trim();
}

/**
 * §8.4: keep the base name, replace anything outside [A-Za-z0-9 ._()-] with _, collapse repeats, cap at 100
 * chars, and force the lowercased checked extension. Leading dots go too (no hidden files).
 */
function sanitizeFileName_(baseName, ext) {
  const s = String(baseName);
  const dot = s.lastIndexOf('.');
  let stem = (dot > 0 ? s.slice(0, dot) : dot === 0 ? '' : s)
    .replace(/[^A-Za-z0-9 ._()-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/ +/g, ' ')
    .replace(/\.{2,}/g, '.')
    .replace(/^[\s._]+|[\s.]+$/g, '');
  stem = stem.slice(0, FILE_NAME_MAX - ext.length - 1).replace(/[\s.]+$/g, '');
  return (stem || 'file') + '.' + ext;
}

/** True if the first bytes match the type's rule (§8.3). `head` is chunk 0; `size` is the declared size. */
function magicBytesOk_(type, head, size) {
  const b = function (i) {
    return i < head.length ? head[i] & 255 : -1;
  };
  switch (type.magic) {
    case 'jpeg':
      return b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff;
    case 'zip':
      return b(0) === 0x50 && b(1) === 0x4b && b(2) === 0x03 && b(3) === 0x04;
    case 'step':
      return startsWithAscii_(head, skipBomAndSpace_(head), 'ISO-10303-21;');
    case 'stl':
      return binaryStlOk_(head, size) || asciiStlOk_(head);
    default:
      return false;
  }
}

/** Binary STL: size == 84 + 50 × uint32le(bytes 80-83). Checked first, so a binary header starting "solid" passes. */
function binaryStlOk_(head, size) {
  if (head.length < 84) return false;
  const n = ((head[80] & 255) + (head[81] & 255) * 256 + (head[82] & 255) * 65536 + (head[83] & 255) * 16777216);
  return size === 84 + 50 * n;
}

/** ASCII STL: "solid" after optional whitespace, and the first 512 bytes are printable ASCII or whitespace. */
function asciiStlOk_(head) {
  const end = Math.min(head.length, ASCII_STL_PROBE);
  for (let i = 0; i < end; i += 1) {
    const c = head[i] & 255;
    if (!((c >= 0x20 && c <= 0x7e) || (c >= 0x09 && c <= 0x0d))) return false;
  }
  let i = 0;
  while (i < end && isAsciiSpace_(head[i] & 255)) i += 1;
  return startsWithAscii_(head, i, 'solid');
}

function isAsciiSpace_(c) {
  return c === 0x20 || (c >= 0x09 && c <= 0x0d);
}

/** Index after an optional UTF-8 BOM and whitespace. */
function skipBomAndSpace_(head) {
  let i = 0;
  if ((head[0] & 255) === 0xef && (head[1] & 255) === 0xbb && (head[2] & 255) === 0xbf) i = 3;
  while (i < head.length && isAsciiSpace_(head[i] & 255)) i += 1;
  return i;
}

function startsWithAscii_(head, at, text) {
  if (head.length < at + text.length) return false;
  for (let k = 0; k < text.length; k += 1) {
    if ((head[at + k] & 255) !== text.charCodeAt(k)) return false;
  }
  return true;
}

/**
 * Defence in depth for photo privacy (§13 "EXIF stripped from photos"; the browser re-encodes to JPEG, which
 * already drops it). Turns every APP1 (Exif, XMP: where GPS lives) and APP13 (IPTC) segment before the image
 * data into a zero-filled COM segment of the same length, in place. The byte count doesn't change, so the
 * declared size and Drive's X-Upload-Content-Length still hold. A photo is always a single chunk (photo cap
 * 2.5 MB < chunkSize), so the whole file is in `bytes`. Returns the number of segments scrubbed.
 */
function scrubJpegMetadata_(bytes) {
  let scrubbed = 0;
  let i = 2;
  while (i + 4 <= bytes.length) {
    if ((bytes[i] & 255) !== 0xff) break;
    const marker = bytes[i + 1] & 255;
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break; // start of scan / end of image: no more metadata
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2; // markers without a length
      continue;
    }
    const len = (bytes[i + 2] & 255) * 256 + (bytes[i + 3] & 255);
    if (len < 2 || i + 2 + len > bytes.length) break;
    if (marker === 0xe1 || marker === 0xed) {
      bytes[i + 1] = 0xfe - 256; // COM, stored as a signed byte
      for (let k = i + 4; k < i + 2 + len; k += 1) bytes[k] = 0;
      scrubbed += 1;
    }
    i += 2 + len;
  }
  return scrubbed;
}
