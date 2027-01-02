// Fake Google Drive v3 REST server plus the UrlFetchApp mock that talks to it.
// Covers what §8/§11 use: resumable upload sessions (308 until done, 256 KiB chunk rule, one-week expiry),
// metadata create (folders), get, patch (rename, parents, trash), delete, permissions, and a small paged list query.
// Any other host fails loudly: tests never reach the network.
// Injectable failures: drive.failNext({ method, urlIncludes, status, body, throws, times, before }); `before()` runs
// when the failure is taken (e.g. to move the clock while the request is in flight).
import { FakeBlob, toBuffer, toSigned } from './utilities.mjs';

const CHUNK_UNIT = 256 * 1024;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

function json(status, body, headers = {}) {
  return { status, headers: { 'Content-Type': 'application/json; charset=UTF-8', ...headers }, body: JSON.stringify(body) };
}
function apiError(status, message) {
  return json(status, { error: { code: status, message } });
}

function pickFields(obj, fields) {
  if (!fields) return { kind: 'drive#file', id: obj.id, name: obj.name, mimeType: obj.mimeType };
  const out = {};
  for (const f of fields.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (f in obj) out[f] = obj[f];
  }
  return out;
}

export function createDrive({ clock, token, ownerEmail = 'owner@example.com' }) {
  const files = new Map();
  // Drive storage for `about` (F12): 15 GB account, `otherUsage` stands for Gmail/Photos; limit null = unlimited.
  const storage = { limit: 15 * 1024 ** 3, otherUsage: 0 };
  // files.list paging: pages are min(pageSize, listing.pageMax) long; nextPageToken is opaque to the caller.
  const listing = { pageMax: 1000 };
  const sessions = new Map();
  const failures = [];
  const requests = [];
  let nextId = 1;
  let nextSession = 1;

  const newId = () => `fakeid${String(nextId++).padStart(6, '0')}${'x'.repeat(20)}`;

  function view(f) {
    return {
      kind: 'drive#file',
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      parents: f.parents.slice(),
      trashed: f.trashed,
      size: f.mimeType === FOLDER_MIME ? undefined : String(f.bytes.length),
      createdTime: new Date(f.createdAt).toISOString(),
      webViewLink:
        f.mimeType === FOLDER_MIME
          ? `https://drive.google.com/drive/folders/${f.id}`
          : `https://drive.google.com/file/d/${f.id}/view`,
    };
  }

  function createFile(meta, bytes) {
    const f = {
      id: newId(),
      name: meta.name ?? 'Untitled',
      mimeType: meta.mimeType ?? 'application/octet-stream',
      parents: Array.isArray(meta.parents) ? meta.parents.slice() : [],
      trashed: false,
      bytes: bytes ?? Buffer.alloc(0),
      createdAt: clock.now(),
      permissions: [{ id: 'owner', type: 'user', role: 'owner', emailAddress: ownerEmail }],
    };
    for (const p of f.parents) {
      if (!files.has(p)) throw Object.assign(new Error('parent'), { driveStatus: 404, parent: p });
    }
    files.set(f.id, f);
    return f;
  }

  function takeFailure(method, url) {
    const i = failures.findIndex(
      (f) => (!f.method || f.method === method) && (!f.urlIncludes || url.includes(f.urlIncludes)),
    );
    if (i === -1) return null;
    const f = failures[i];
    f.times -= 1;
    if (f.times <= 0) failures.splice(i, 1);
    return f;
  }

  function handle(method, url, headers, payload) {
    const u = new URL(url);
    const q = u.searchParams;
    const auth = headers.authorization ?? headers.Authorization;
    const sessionPut = method === 'PUT' && url.startsWith(UPLOAD_URL) && q.get('upload_id');
    // The session URI is its own credential (§8.1): chunk PUTs need no token; everything else does.
    if (!sessionPut && auth !== `Bearer ${token}`) return apiError(401, 'Invalid Credentials');
    if (sessionPut && auth !== undefined && auth !== `Bearer ${token}`) return apiError(401, 'Invalid Credentials');

    // Resumable session chunk PUTs.
    if (sessionPut) {
      const s = sessions.get(q.get('upload_id'));
      if (!s || clock.now() - s.createdAt > WEEK_MS) return apiError(404, 'upload session not found or expired');
      if (s.done) return json(200, pickFields(view(files.get(s.fileId)), 'kind,id,name,mimeType'));
      const range = headers['content-range'] ?? headers['Content-Range'];
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range ?? '');
      if (!m) return apiError(400, 'missing or bad Content-Range');
      const [start, end, total] = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (total !== s.total) return apiError(400, 'total does not match X-Upload-Content-Length');
      if (start !== s.received) return apiError(400, `chunk starts at ${start}, expected ${s.received}`);
      if (end - start + 1 !== payload.length) return apiError(400, 'chunk length does not match Content-Range');
      if (end + 1 > total) return apiError(400, 'chunk past the declared size');
      const last = end + 1 === total;
      if (!last && payload.length % CHUNK_UNIT !== 0) return apiError(400, 'chunk is not a multiple of 256 KiB');
      s.parts.push(Buffer.from(payload));
      s.received += payload.length;
      if (!last) return { status: 308, headers: { Range: `bytes=0-${s.received - 1}` }, body: '' };
      const f = createFile(s.meta, Buffer.concat(s.parts));
      s.done = true;
      s.fileId = f.id;
      s.parts = [];
      return json(200, pickFields(view(f), 'kind,id,name,mimeType'));
    }

    // Start a resumable session.
    if (method === 'POST' && url.startsWith(UPLOAD_URL)) {
      if (q.get('uploadType') !== 'resumable') return apiError(400, 'only resumable uploads are faked');
      const total = Number(headers['x-upload-content-length'] ?? headers['X-Upload-Content-Length']);
      if (!Number.isInteger(total) || total < 0) return apiError(400, 'X-Upload-Content-Length required by this design');
      const meta = payload.length ? JSON.parse(payload.toString('utf8')) : {};
      for (const p of meta.parents ?? []) if (!files.has(p)) return apiError(404, `File not found: ${p}`);
      const id = `FAKESESSION${nextSession++}`;
      sessions.set(id, { meta, total, received: 0, parts: [], createdAt: clock.now(), done: false, fileId: null });
      return { status: 200, headers: { Location: `${UPLOAD_URL}?uploadType=resumable&upload_id=${id}` }, body: '' };
    }

    if (method === 'GET' && u.pathname === '/drive/v3/about') {
      if (!/storageQuota/.test(q.get('fields') ?? '')) return apiError(400, 'harness: ask for fields=storageQuota');
      const usage = [...files.values()].reduce((n, f) => n + f.bytes.length, 0) + storage.otherUsage;
      const quota = { usage: String(usage), usageInDriveTrash: String([...files.values()].filter((f) => f.trashed).reduce((n, f) => n + f.bytes.length, 0)) };
      if (storage.limit !== null) quota.limit = String(storage.limit);
      return json(200, { storageQuota: quota });
    }
    if (!url.startsWith(FILES_URL)) return apiError(404, `harness: no fake for ${method} ${u.origin}${u.pathname}`);
    const rest = u.pathname.slice('/drive/v3/files'.length).split('/').filter(Boolean);

    if (rest.length === 0 && method === 'POST') {
      const meta = payload.length ? JSON.parse(payload.toString('utf8')) : {};
      for (const p of meta.parents ?? []) if (!files.has(p)) return apiError(404, `File not found: ${p}`);
      const f = createFile(meta, Buffer.alloc(0));
      return json(200, pickFields(view(f), q.get('fields')));
    }
    if (rest.length === 0 && method === 'GET') {
      // Supports: "'<id>' in parents", "trashed = false|true", "name = '<n>'", joined with "and".
      const clauses = (q.get('q') ?? '').split(/\s+and\s+/i).filter(Boolean);
      let list = [...files.values()];
      for (const c of clauses) {
        let m;
        if ((m = /^'([^']+)' in parents$/.exec(c.trim()))) list = list.filter((f) => f.parents.includes(m[1]));
        else if ((m = /^trashed\s*=\s*(true|false)$/.exec(c.trim()))) list = list.filter((f) => f.trashed === (m[1] === 'true'));
        else if ((m = /^name\s*=\s*'([^']*)'$/.exec(c.trim()))) list = list.filter((f) => f.name === m[1]);
        else return apiError(400, `harness: unsupported q clause ${c}`);
      }
      const inner = /files\(([^)]*)\)/.exec(q.get('fields') ?? '');
      const size = Math.min(Number(q.get('pageSize')) || 100, listing.pageMax);
      const token = q.get('pageToken');
      const start = token ? Number(/^page-(\d+)$/.exec(token)?.[1] ?? NaN) : 0;
      if (!Number.isInteger(start)) return apiError(400, 'Invalid page token');
      const page = list.slice(start, start + size).map((f) => pickFields(view(f), inner ? inner[1] : 'id,name'));
      const more = start + size < list.length && /nextPageToken/.test(q.get('fields') ?? '');
      return json(200, more ? { nextPageToken: `page-${start + size}`, files: page } : { files: page });
    }

    const f = files.get(rest[0]);
    if (!f) return apiError(404, `File not found: ${rest[0]}`);
    if (rest[1] === 'permissions' && method === 'GET') return json(200, { permissions: f.permissions.map((p) => ({ ...p })) });
    if (rest.length !== 1) return apiError(404, 'harness: unsupported path');

    if (method === 'GET') {
      if (q.get('alt') === 'media') return { status: 200, headers: { 'Content-Type': f.mimeType }, body: f.bytes };
      return json(200, pickFields(view(f), q.get('fields')));
    }
    if (method === 'PATCH') {
      const meta = payload.length ? JSON.parse(payload.toString('utf8')) : {};
      const add = (q.get('addParents') ?? '').split(',').filter(Boolean);
      const remove = (q.get('removeParents') ?? '').split(',').filter(Boolean);
      for (const p of add) if (!files.has(p)) return apiError(404, `File not found: ${p}`);
      f.parents = f.parents.filter((p) => !remove.includes(p));
      for (const p of add) if (!f.parents.includes(p)) f.parents.push(p);
      if (typeof meta.name === 'string') f.name = meta.name;
      if (typeof meta.trashed === 'boolean') f.trashed = meta.trashed;
      return json(200, pickFields(view(f), q.get('fields')));
    }
    if (method === 'DELETE') {
      files.delete(f.id);
      return { status: 204, headers: {}, body: '' };
    }
    return apiError(405, 'harness: method not faked');
  }

  const drive = {
    files,
    sessions,
    requests,
    storage,
    listing,
    failNext(spec) {
      failures.push({ times: 1, status: 500, body: { error: { code: 500, message: 'Backend Error' } }, ...spec });
    },
    /** Seeds a file directly (tests). */
    seedFile(meta, bytes) {
      return createFile(meta, bytes ? Buffer.from(bytes) : Buffer.alloc(0)).id;
    },
    view: (id) => (files.has(id) ? view(files.get(id)) : null),
    bytes: (id) => (files.has(id) ? Buffer.from(files.get(id).bytes) : null),
    request(method, url, headers, payload) {
      requests.push({ method, url, at: clock.now(), bytes: payload.length, authorization: 'authorization' in headers });
      const fail = takeFailure(method, url);
      if (fail) {
        if (fail.before) fail.before();
        if (fail.throws) throw new Error(fail.throws);
        return { status: fail.status, headers: fail.headers ?? {}, body: JSON.stringify(fail.body) };
      }
      try {
        return handle(method, url, headers, payload);
      } catch (err) {
        if (err.driveStatus) return apiError(err.driveStatus, err.message);
        throw err;
      }
    },
  };
  return drive;
}

class FakeHttpResponse {
  constructor(res) {
    this._status = res.status;
    this._headers = res.headers ?? {};
    this._body = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body ?? '', 'utf8');
  }
  getResponseCode() {
    return this._status;
  }
  /** Without a charset Apps Script goes by the answer's own header. A file read from Drive names none there; here that means Latin-1, the worst case. */
  getContentText(charset) {
    const type = this._headers['Content-Type'] ?? '';
    const name = charset ?? /charset=([\w-]+)/i.exec(type)?.[1] ?? (/json/i.test(type) ? 'utf-8' : 'latin1');
    return this._body.toString(/^utf-?8$/i.test(name) ? 'utf8' : 'latin1');
  }
  getContent() {
    return toSigned(this._body);
  }
  getHeaders() {
    return { ...this._headers };
  }
  getAllHeaders() {
    return { ...this._headers };
  }
  getBlob() {
    return new FakeBlob(this._body, this._headers['Content-Type'] ?? null);
  }
}

export function createUrlFetch({ drive, claude = null }) {
  const state = { calls: [] };
  function encodePayload(params) {
    const p = params.payload;
    if (p === undefined || p === null) return Buffer.alloc(0);
    if (typeof p === 'string') return Buffer.from(p, 'utf8');
    if (Array.isArray(p) || p instanceof FakeBlob) return toBuffer(p);
    if (typeof p === 'object') {
      return Buffer.from(new URLSearchParams(Object.entries(p).map(([k, v]) => [k, String(v)])).toString());
    }
    throw new Error('harness: unsupported payload type');
  }
  function fetch(url, params = {}) {
    if (typeof url !== 'string') throw new Error('harness: url must be a string');
    const method = String(params.method ?? 'get').toUpperCase();
    const headers = { ...(params.headers ?? {}) };
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
    if (params.contentType) lower['content-type'] = params.contentType;
    const payload = encodePayload(params);
    let host;
    try {
      host = new URL(url).host;
    } catch {
      throw new Error(`Invalid argument: ${url}`);
    }
    if (claude && host === 'api.anthropic.com') {
      // The pretend Claude (claude.mjs). Its calls are kept apart: `calls` stays the Drive log the upload tests count.
      const answer = claude.request(method, url, lower, payload);
      if (answer.status >= 400 && !params.muteHttpExceptions) throw new Error(`Request failed: ${answer.status}`);
      return new FakeHttpResponse(answer);
    }
    if (host !== 'www.googleapis.com') throw new Error(`harness: no network access to ${host}`);
    state.calls.push({ method, url, followRedirects: params.followRedirects, muted: params.muteHttpExceptions });
    const res = drive.request(method, url, lower, payload);
    if (params.followRedirects !== false && res.status === 308) {
      throw new Error('harness: Drive answered 308 but followRedirects was not false (see architecture §8.1)');
    }
    if (res.status >= 400 && !params.muteHttpExceptions) {
      const text = Buffer.isBuffer(res.body) ? res.body.toString('utf8') : String(res.body ?? '');
      throw new Error(`Request failed for https://${host} returned code ${res.status}. Truncated server response: ${text.slice(0, 200)}`);
    }
    return new FakeHttpResponse(res);
  }
  return {
    service: { fetch, fetchAll: (reqs) => reqs.map((r) => fetch(r.url, r)) },
    state,
  };
}
