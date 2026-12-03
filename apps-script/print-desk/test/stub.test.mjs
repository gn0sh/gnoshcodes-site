// dev/stub.mjs answers every example in contract/examples.json, over real HTTP with the redirect hop.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createStub } from '../dev/stub.mjs';
import { findDeskName, injectDevCsp, REPO_ROOT } from '../dev/static.mjs';

const DESK = findDeskName();
const PLACEHOLDER_PAGE = 'https://gnoshcodes.com/desk-SLUG/ticket.html';

async function withStub(fn, opts = {}) {
  const { server, examples } = createStub(opts);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, examples);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

const post = (url, body) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    redirect: 'follow',
  });

test('every example is served by id, through a 302 to a one-time GET', async () => {
  await withStub(async (base, examples) => {
    const page = DESK ? `${base}/${DESK}/ticket.html` : PLACEHOLDER_PAGE;
    for (const ex of examples) {
      const body = ex.rawBody ?? ex.request;
      const res = await post(`${base}/exec?example=${encodeURIComponent(ex.id)}`, body === '{{oversize}}' ? '{}' : body);
      assert.equal(res.status, 200, ex.id);
      assert.ok(res.redirected, `${ex.id}: answered through a redirect`);
      assert.equal(res.headers.get('access-control-allow-origin'), '*');
      const expected = JSON.parse(JSON.stringify(ex.response).split(PLACEHOLDER_PAGE).join(page));
      assert.deepEqual(await res.json(), expected, ex.id);
    }
  });
});

test('every example is also reachable without ?example= (magic strings, when, hp, defaults, queue)', async () => {
  await withStub(async (base, examples) => {
    for (const ex of examples) {
      await (await fetch(`${base}/__stub/next?id=${encodeURIComponent(ex.id)}`)).text();
      const res = await post(`${base}/exec`, ex.request ?? {});
      const json = await res.json();
      assert.equal(json.ok, ex.response.ok, ex.id);
      if (!json.ok) assert.equal(json.error.code, ex.response.error.code, ex.id);
    }
    const pick = async (req) => (await (await post(`${base}/exec`, req)).json());
    assert.equal((await pick({ v: 1, action: 'gate.unlock', pin: 'stub:PIN_WRONG', hp: '' })).error.code, 'PIN_WRONG');
    assert.equal((await pick({ v: 1, action: 'gate.unlock', pin: 'test-pin-000000', hp: 'x' })).error.code, 'BOT_CHECK');
    assert.equal((await pick({ v: 1, action: 'upload.start', session: 's', role: 'model', name: 'a.stl', size: 26214401 })).error.code, 'FILE_TOO_BIG');
    assert.equal((await pick({ v: 1, action: 'ticket.get', ticket: 1010, key: 'k' })).data.status, 'ready');
    assert.equal((await pick({ v: 1, action: 'submit', session: 'stub:SESSION_EXPIRED' })).error.code, 'SESSION_EXPIRED');
    assert.equal((await pick({ v: 1, action: 'health', x: 'stub:INTERNAL' })).error.code, 'INTERNAL');
    assert.equal((await pick('{not json')).error.code, 'BAD_REQUEST');
    assert.equal((await pick({ v: 1, action: 'nope' })).error.code, 'BAD_REQUEST');
  });
});

test('dynamic defaults let a whole upload flow run', async () => {
  await withStub(async (base) => {
    const call = async (req) => (await (await post(`${base}/exec`, req)).json());
    const gate = await call({ v: 1, action: 'gate.unlock', pin: 'test-pin-000000', hp: '' });
    assert.ok(Date.parse(gate.data.expiresAt) > Date.now());
    const size = 4194304 + 100;
    const start = await call({ v: 1, action: 'upload.start', session: gate.data.session, role: 'model', name: 'a.stl', size });
    const id = start.data.uploadId;
    const c0 = Buffer.alloc(4194304).toString('base64');
    assert.deepEqual((await call({ v: 1, action: 'upload.chunk', uploadId: id, offset: 0, data: c0 })).data, {
      received: 4194304,
      complete: false,
    });
    const replay = await call({ v: 1, action: 'upload.chunk', uploadId: id, offset: 0, data: c0 });
    assert.equal(replay.error.code, 'UPLOAD_OFFSET');
    assert.equal(replay.error.expectedOffset, 4194304);
    const last = await call({ v: 1, action: 'upload.chunk', uploadId: id, offset: 4194304, data: Buffer.alloc(100).toString('base64') });
    assert.deepEqual(last.data, { received: size, complete: true });
    const reply = await call({ v: 1, action: 'ticket.reply', ticket: 1009, key: 'k', body: 'hi', clientMsgId: 'abc', hp: '' });
    assert.equal(reply.data.message.body, 'hi');
    assert.equal(reply.data.message.id, 'abc');
  });
});

test('GET /exec answers health; OPTIONS preflight is refused like Apps Script', async () => {
  await withStub(async (base) => {
    assert.equal((await (await fetch(`${base}/exec`)).json()).data.service, 'print-desk');
    assert.equal((await fetch(`${base}/exec`, { method: 'OPTIONS' })).status, 405);
  });
});

test('STUB_TICKET_PAGE_URL rewrites the ticket link; --no-redirect answers directly', async () => {
  await withStub(
    async (base) => {
      const res = await post(`${base}/exec?example=submit/ok`, {});
      assert.equal(res.redirected, false);
      assert.match((await res.json()).data.url, /^http:\/\/localhost:9000\/ticket\.html#1009\./);
    },
    { redirect: false, ticketPageUrl: 'http://localhost:9000/ticket.html' },
  );
});

const CONNECT_SRC = /connect-src ([^;"]*)/;

test("dev only: the stub serves the desk pages with 'self' in connect-src; the published files stay exact", { skip: !DESK && 'no desk folder yet' }, async () => {
  await withStub(async (base) => {
    for (const page of ['index.html', 'ticket.html']) {
      const onDisk = readFileSync(join(REPO_ROOT, DESK, page), 'utf8');
      assert.ok(!CONNECT_SRC.exec(onDisk)[1].includes("'self'"), `${page} on disk must not list 'self' (published as is)`);
      const res = await fetch(`${base}/${DESK}/${page}`);
      assert.equal(res.status, 200);
      const served = await res.text();
      assert.ok(CONNECT_SRC.exec(served)[1].startsWith("'self' "), `${page} served by the dev stub gets 'self'`);
      assert.equal(served, injectDevCsp(onDisk));
      assert.equal(served.replace("connect-src 'self' ", 'connect-src '), onDisk, 'nothing else changes');
    }
    assert.equal((await fetch(`${base}/${DESK}/js/api.js`)).headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal((await fetch(`${base}/tokens.css`)).status, 200);
    assert.equal((await fetch(`${base}/${DESK}/%2e%2e/README.md`)).status, 404, 'nothing outside the desk folder');
    assert.equal((await fetch(`${base}/index.html`)).status, 404, 'site pages are not served');
    const home = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(home.headers.get('location'), `/${DESK}/`);
    const submit = await (await post(`${base}/exec?example=submit/ok`, {})).json();
    assert.ok(submit.data.url.startsWith(`${base}/${DESK}/ticket.html#1009.`), 'ticket link points at the local page');
  });
});

test('injectDevCsp is used only by the dev servers', () => {
  const users = [];
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (['.git', 'node_modules', '.claude'].includes(ent.name)) continue;
      const p = join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(m?js|gs|html)$/.test(ent.name) && readFileSync(p, 'utf8').includes('injectDevCsp')) users.push(relative(REPO_ROOT, p));
    }
  };
  walk(REPO_ROOT);
  const allowed = /^apps-script\/print-desk\/(dev\/[a-z]+\.mjs|test\/stub\.test\.mjs)$/;
  assert.deepEqual(users.filter((p) => !allowed.test(p)), []);
  assert.ok(users.includes('apps-script/print-desk/dev/static.mjs'));
});

test("injectDevCsp adds 'self' once and touches nothing else", () => {
  const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src https://a.example; img-src 'self'">`;
  const once = injectDevCsp(html);
  assert.equal(once, html.replace('connect-src https', "connect-src 'self' https"));
  assert.equal(injectDevCsp(once), once);
  assert.equal(injectDevCsp('<p>connect-src x</p>'), '<p>connect-src x</p>');
});
