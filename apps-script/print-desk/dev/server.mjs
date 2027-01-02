#!/usr/bin/env node
// Local Print Desk backend: the REAL src/*.gs running in the test harness (in-memory Sheet, Drive, mail, clock that
// follows the wall clock), behind http://localhost:8787/exec, with the desk pages served from the same origin.
// `npm run dev`, then open the URL it prints. Nothing here talks to Google; nothing leaves this machine.
//
// - PIN: a FAKE one from the DEV_PIN environment variable (default `test-pin-000000`). Never use the real PIN here.
// - POST /exec answers through a 302 to a one-time GET, like Apps Script (pages must fetch with redirect:"follow").
//   GET /exec answers health. OPTIONS gets 405 (Apps Script can't answer a CORS preflight).
// - Ticket links point at this server's ticket page with ?api= set, so they open locally.
// - The `tick` trigger runs every 60 s (DEV_TICK_SECONDS; 0 = off). `daily` runs only when asked.
// - Dev-only endpoints (this server only; there is nothing like them in Apps Script):
//     GET  /__dev/mail               emails "sent" so far (to, subject, body)
//     GET  /__dev/rows/<tab>         a Sheet tab as JSON (tickets, messages, uploads, outbox, log)
//     POST /__dev/edit               {"tab","row","col","value"}: Brian typing in the Sheets UI (fires onOwnerEdit);
//                                    add "lead":true for a Sheets-API write like the Lead's (fires nothing)
//     POST /__dev/tick | /__dev/daily   run a trigger now
//     POST /__dev/clock?minutes=N    move the desk's clock forward (e.g. past the 15 s fill time or 60-day purge)
// - AI ideas (§18): off like a desk without a key. DEV_IDEAS=1 saves a FAKE key and answers with the pretend Claude of the tests
//   (test/harness/claude.mjs: drawings from test/fixtures/proofs). Never use a real key here. Then also:
//     POST /__dev/ai                 what it answers next: {"flag":"..."}, {"stop":"refusal"}, {"stop":"max_tokens"}, {"http":529}, {"fixture":"2-vinyl"};
//                                    or {"hold":true|false} to keep a drawing "in progress"
//     POST /__dev/ideas?on=0|1       the owner's off switch
// The desk pages get 'self' added to their CSP connect-src when served here (dev only, dev/static.mjs); the files
// on disk stay exactly as published.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { listSources } from '../build.mjs';
import { createHarness, TEST_PIN, OWNER_EMAIL } from '../test/harness/load.mjs';
import { FAKE_AI_KEY } from '../test/harness/claude.mjs';
import { findDeskName, serveDesk } from './static.mjs';

const MAX_BODY = 6_000_000;
const TABS = new Set(['tickets', 'messages', 'uploads', 'outbox', 'log', 'proofs']);

/** src/ with TICKET_PAGE_URL pointed at this server's own ticket page (the only source change). */
function devSources(pageUrl) {
  return listSources().map((s) => {
    let code = readFileSync(s.path, 'utf8');
    if (s.name === '00_config.gs') {
      const re = /const TICKET_PAGE_URL = '[^']*';/;
      if (!re.test(code)) throw new Error('dev server: TICKET_PAGE_URL not found in 00_config.gs');
      code = code.replace(re, `const TICKET_PAGE_URL = ${JSON.stringify(pageUrl)};`);
    }
    return { name: s.name, code };
  });
}

export function createDevServer({ port = 8787, pin = process.env.DEV_PIN || TEST_PIN, tickSeconds, ideas = process.env.DEV_IDEAS === '1', log = () => {} } = {}) {
  const desk = findDeskName();
  const base = `http://localhost:${port}`;
  const pageFor = (origin) => `${origin}/${desk ?? 'desk-SLUG'}/ticket.html?api=${origin}/exec`;
  const bakedPage = pageFor(base);
  let offsetMs = 0;
  const h = createHarness({ now: Date.now(), sources: devSources(bakedPage) });
  const sync = () => h.clock.set(Date.now() + offsetMs);
  sync();
  h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', pin);
  if (ideas) {
    h.setActiveUser(OWNER_EMAIL);
    h.fn('saveAiKey')(FAKE_AI_KEY);
    h.fn('setAiIdeas')('everyone');
    h.setActiveUser('');
  }

  const results = new Map();
  const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
  const sendJson = (res, obj, status = 200) => {
    res.writeHead(status, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  const sendText = (res, status, text) => {
    res.writeHead(status, { ...cors, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(text);
  };
  const readBody = (req) =>
    new Promise((resolve) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size <= MAX_BODY * 2) chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
  /** Ticket links name the origin the browser used (localhost vs 127.0.0.1), so the page shows them as links. */
  const localize = (obj, host) => {
    const origin = host ? `http://${host}` : base;
    if (origin === base) return obj;
    return JSON.parse(JSON.stringify(obj).split(bakedPage).join(pageFor(origin)));
  };
  const run = (name) => {
    sync();
    h.fn(name)();
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, base);
    try {
      if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/' && !url.search && desk) {
        res.writeHead(302, { Location: `/${desk}/?api=${encodeURIComponent(`http://${req.headers.host || `localhost:${port}`}/exec`)}` });
        res.end();
        return;
      }
      if (serveDesk(req, res, url)) return;
      if (req.method === 'OPTIONS') return sendText(res, 405, 'No CORS preflight: send Content-Type text/plain (like Apps Script).');

      if (url.pathname === '/exec' && req.method === 'GET') {
        sync();
        return sendJson(res, h.get({}));
      }
      if (url.pathname === '/exec' && req.method === 'POST') {
        const body = await readBody(req);
        sync();
        // A body cut off at 2 x the limit is no longer JSON, so doPost answers BAD_REQUEST like for any oversize body.
        const out = localize(h.post(body).body, req.headers.host);
        const action = (() => {
          try {
            return JSON.parse(body).action;
          } catch {
            return '?';
          }
        })();
        log(`POST /exec ${action} -> ${out.ok ? 'ok' : out.error.code}`);
        const key = randomBytes(12).toString('hex');
        results.set(key, out);
        res.writeHead(302, { ...cors, Location: `/__result/${key}` });
        res.end();
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/__result/')) {
        const key = url.pathname.slice('/__result/'.length);
        const out = results.get(key);
        if (!out) return sendText(res, 404, 'expired');
        results.delete(key);
        return sendJson(res, out);
      }

      if (url.pathname === '/__dev/mail' && req.method === 'GET') {
        return sendJson(res, h.mail.state.sent.map(({ to, subject, body, at }) => ({ to, subject, body, at: new Date(at).toISOString() })));
      }
      if (url.pathname.startsWith('/__dev/rows/') && req.method === 'GET') {
        const tab = url.pathname.slice('/__dev/rows/'.length);
        if (!TABS.has(tab)) return sendText(res, 404, 'unknown tab');
        return sendJson(res, h.rows(tab));
      }
      if (url.pathname === '/__dev/edit' && req.method === 'POST') {
        const e = JSON.parse(await readBody(req));
        if (!TABS.has(e.tab) || !Number.isInteger(e.row) || e.row < 2) return sendText(res, 400, 'need tab, row >= 2, col, value');
        sync();
        if (e.lead) h.apiWrite(e.tab, e.row, e.col, e.value);
        else h.uiEdit(e.tab, e.row, e.col, e.value);
        return sendJson(res, { ok: true });
      }
      if ((url.pathname === '/__dev/tick' || url.pathname === '/__dev/daily') && req.method === 'POST') {
        run(url.pathname === '/__dev/tick' ? 'tick' : 'daily');
        return sendJson(res, { ok: true });
      }
      if (url.pathname === '/__dev/ai' && req.method === 'POST') {
        const a = JSON.parse(await readBody(req));
        if ('hold' in a) h.claude.hold = a.hold === true;
        else h.claude.next(a);
        return sendJson(res, { ok: true });
      }
      if (url.pathname === '/__dev/ideas' && req.method === 'POST') {
        h.props.api.setProperty('PROOFS_OPEN', url.searchParams.get('on') === '1' ? 'everyone' : 'off');
        return sendJson(res, { ok: true });
      }
      if (url.pathname === '/__dev/clock' && req.method === 'POST') {
        const minutes = Number(url.searchParams.get('minutes'));
        if (!Number.isFinite(minutes) || minutes < 0) return sendText(res, 400, 'minutes must be a number >= 0');
        offsetMs += minutes * 60000;
        sync();
        return sendJson(res, { ok: true, now: new Date(h.clock.now()).toISOString() });
      }
      sendText(res, 404, 'Print Desk dev server: POST /exec, pages at /');
    } catch (err) {
      log(`dev server error: ${err && err.message}`);
      sendText(res, 500, 'dev server error');
    }
  });

  const every = tickSeconds ?? Number(process.env.DEV_TICK_SECONDS ?? 60);
  let timer = null;
  server.on('listening', () => {
    if (every > 0) {
      timer = setInterval(() => {
        try {
          run('tick');
        } catch (err) {
          log(`tick failed: ${err && err.message}`);
        }
      }, every * 1000);
      timer.unref();
    }
  });
  server.on('close', () => timer && clearInterval(timer));
  return { server, harness: h, desk, base };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 8787;
  const { server, desk } = createDevServer({ port, log: (line) => console.log(line) });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Print Desk dev server (real src/, fake Google): http://localhost:${port}/`);
    console.log(desk ? `Desk pages: http://localhost:${port}/${desk}/?api=http://localhost:${port}/exec` : 'No desk-<slug>/ folder found; API only.');
    console.log(process.env.DEV_PIN ? 'PIN: the DEV_PIN you set (a fake one, never the real PIN).' : `Fake PIN: ${TEST_PIN} (set DEV_PIN to change it).`);
    console.log('Emails: GET /__dev/mail. Sheet: GET /__dev/rows/tickets. Brian edits: POST /__dev/edit.');
  });
}
