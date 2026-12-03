// dev/stub.mjs answers every example in contract/examples.json, over real HTTP with the redirect hop.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStub } from '../dev/stub.mjs';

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
    for (const ex of examples) {
      const body = ex.rawBody ?? ex.request;
      const res = await post(`${base}/exec?example=${encodeURIComponent(ex.id)}`, body === '{{oversize}}' ? '{}' : body);
      assert.equal(res.status, 200, ex.id);
      assert.ok(res.redirected, `${ex.id}: answered through a redirect`);
      assert.equal(res.headers.get('access-control-allow-origin'), '*');
      assert.deepEqual(await res.json(), ex.response, ex.id);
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
