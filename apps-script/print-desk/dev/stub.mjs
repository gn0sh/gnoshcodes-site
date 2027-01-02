#!/usr/bin/env node
// Canned-response stub of the Print Desk API, served from contract/examples.json, so the frontend can
// build against the contract before the backend exists. `npm run stub` -> http://localhost:8787/exec
//
// Also serves the desk pages from the same origin: open http://localhost:8787/ (redirects to the desk folder)
// and add ?api=http://localhost:8787/exec. HTML is served with 'self' added to the CSP's connect-src (dev only,
// see dev/static.mjs); the files on disk stay exactly as published.
//
// Behaves like the real web app where the frontend can tell:
// - POST /exec answers 302 to a one-time GET URL (like script.googleusercontent.com), so the page must use
//   fetch(..., {redirect: "follow"}); pass --no-redirect to answer directly.
// - Every answer is HTTP 200 JSON with Access-Control-Allow-Origin: *. OPTIONS (a CORS preflight) is
//   refused with 405, because Apps Script can't answer one: send Content-Type text/plain.
// - GET /exec answers health.
// Choosing an answer (first match wins; also listed in contract/examples.json "notes"):
//   1. GET /__stub/next?id=<example id> queues a one-shot answer for the next POST
//   2. /exec?example=<example id>
//   3. a request string equal to "stub:<CASE>" -> example <action>/<CASE> (or */<CASE>)
//   4. an example's stub.when fields all equal the request's
//   5. a non-empty hp -> <action>/BOT_CHECK
//   6. the action's stub.default; a few defaults are dynamic (fresh expiresAt, uploadId, chunk progress,
//      reply echo) so a whole flow works.
// Ticket links in answers point at this server's own ticket page (http://<host>/<desk>/ticket.html); set
// STUB_TICKET_PAGE_URL to override. Set PORT to change the port.
import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findDeskName, serveDesk } from './static.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLACEHOLDER_PAGE = 'https://gnoshcodes.com/desk-SLUG/ticket.html';
const MAX_BODY = 6_000_000;

/** §6's examples, then the ones for AI ideas (§18.3): a desk answers those only after the owner saved a key. */
export function loadContract() {
  const read = (name) => JSON.parse(readFileSync(join(ROOT, 'contract', name), 'utf8')).examples;
  return read('examples.json').concat(read('proof-examples.json'));
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, out));
  return out;
}

export function createStub({ redirect = true, ticketPageUrl = process.env.STUB_TICKET_PAGE_URL, log = () => {} } = {}) {
  const examples = loadContract();
  const byId = new Map(examples.map((e) => [e.id, e]));
  const queue = [];
  const results = new Map();
  const uploads = new Map(); // uploadId -> { size, received }

  const desk = findDeskName();
  let pageBase = ticketPageUrl ?? null; // set per request from the Host header when not overridden
  const pageUrl = (text) => (pageBase ? text.split(PLACEHOLDER_PAGE).join(pageBase) : text);
  const answer = (ex) => JSON.parse(pageUrl(JSON.stringify(ex.response)));

  function select(req, forcedId) {
    if (queue.length) return { ex: byId.get(queue.shift()), dynamic: false };
    if (forcedId) return { ex: byId.get(forcedId) ?? null, dynamic: false };
    const action = req.action;
    for (const s of strings(req)) {
      if (!s.startsWith('stub:')) continue;
      const kase = s.slice(5);
      const ex = byId.get(`${action}/${kase}`) ?? byId.get(`*/${kase}`);
      if (ex) return { ex, dynamic: false };
    }
    const mine = examples.filter((e) => e.action === action);
    const when = mine.find(
      (e) => e.stub?.when && Object.entries(e.stub.when).every(([k, v]) => JSON.stringify(req[k]) === JSON.stringify(v)),
    );
    if (when) return { ex: when, dynamic: false };
    if (typeof req.hp === 'string' && req.hp !== '' && byId.has(`${action}/BOT_CHECK`)) {
      return { ex: byId.get(`${action}/BOT_CHECK`), dynamic: false };
    }
    return { ex: mine.find((e) => e.stub?.default) ?? null, dynamic: true };
  }

  function dynamicAnswer(ex, req) {
    const res = answer(ex);
    if (!res.ok) return res;
    if (req.action === 'gate.unlock') {
      res.data.expiresAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 7200 * 1000).toISOString().replace('.000Z', 'Z');
    } else if (req.action === 'upload.start') {
      res.data.uploadId = randomBytes(16).toString('hex');
      uploads.set(res.data.uploadId, { size: Number(req.size) || 0, received: 0 });
    } else if (req.action === 'upload.chunk') {
      const u = uploads.get(req.uploadId);
      if (!u) return answer(byId.get('upload.chunk/UPLOAD_NOT_FOUND'));
      if (req.offset !== u.received) {
        const r = answer(byId.get('upload.chunk/UPLOAD_OFFSET'));
        r.error.expectedOffset = u.received;
        return r;
      }
      const len = Buffer.from(String(req.data ?? ''), 'base64').length;
      u.received += len;
      res.data = { received: u.received, complete: u.received >= u.size };
    } else if (req.action === 'ticket.reply') {
      res.data.message = {
        id: typeof req.clientMsgId === 'string' ? req.clientMsgId : randomUUID(),
        author: 'requester',
        body: String(req.body ?? ''),
        at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      };
    }
    return res;
  }

  function respond(body) {
    let req;
    try {
      req = JSON.parse(body);
    } catch {
      return { id: '*/BAD_REQUEST-json', res: answer(byId.get('*/BAD_REQUEST-json')) };
    }
    if (body.length > MAX_BODY) return { id: '*/BAD_REQUEST-too-large', res: answer(byId.get('*/BAD_REQUEST-too-large')) };
    if (!req || typeof req !== 'object' || req.v !== 1) {
      return { id: '*/BAD_REQUEST-version', res: answer(byId.get('*/BAD_REQUEST-version')) };
    }
    return null;
  }

  function handlePost(body, forcedId) {
    const early = respond(body);
    if (early && !forcedId && !queue.length) return early;
    let req = {};
    try {
      req = JSON.parse(body);
    } catch {
      /* forced answers don't need a valid body */
    }
    const { ex, dynamic } = select(req, forcedId);
    if (!ex) return { id: '*/BAD_REQUEST-action', res: answer(byId.get('*/BAD_REQUEST-action')) };
    return { id: ex.id, res: dynamic ? dynamicAnswer(ex, req) : answer(ex) };
  }

  const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
  function sendJson(res, obj) {
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  }
  function sendText(res, status, text) {
    res.writeHead(status, { ...cors, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(text);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!ticketPageUrl && desk && req.headers.host) pageBase = `http://${req.headers.host}/${desk}/ticket.html`;
    if (serveDesk(req, res, url)) return;
    if (req.method === 'OPTIONS') {
      sendText(res, 405, 'No CORS preflight: send the body as Content-Type text/plain (like Apps Script).');
      return;
    }
    if (req.method === 'GET' && url.pathname === '/__stub/next') {
      const id = url.searchParams.get('id');
      if (!byId.has(id)) return sendText(res, 404, `no example ${id}`);
      queue.push(id);
      return sendText(res, 200, `queued ${id}`);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/__stub/result/')) {
      const key = url.pathname.slice('/__stub/result/'.length);
      const out = results.get(key);
      if (!out) return sendText(res, 404, 'expired');
      results.delete(key);
      return sendJson(res, out);
    }
    if (req.method === 'GET' && url.pathname === '/exec') {
      const ex = byId.get(url.searchParams.get('example') ?? '') ?? examples.find((e) => e.action === 'health' && e.stub?.default);
      log(`GET  /exec -> ${ex.id}`);
      return sendJson(res, answer(ex));
    }
    if (req.method === 'POST' && url.pathname === '/exec') {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size <= MAX_BODY * 2) chunks.push(c);
      });
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const forced = url.searchParams.get('example');
        if (forced && !byId.has(forced)) return sendText(res, 404, `no example ${forced}`);
        const { id, res: out } = handlePost(body, forced);
        log(`POST /exec -> ${id}`);
        if (!redirect) return sendJson(res, out);
        const key = randomBytes(12).toString('hex');
        results.set(key, out);
        res.writeHead(302, { ...cors, Location: `/__stub/result/${key}` });
        res.end();
      });
      return;
    }
    sendText(res, 404, 'Print Desk stub: POST /exec');
  });

  return { server, examples, handlePost };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 8787;
  const { server, examples } = createStub({
    redirect: !process.argv.includes('--no-redirect'),
    log: (line) => console.log(line),
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Print Desk stub: http://localhost:${port}/exec (${examples.length} examples from contract/examples.json)`);
  });
}
