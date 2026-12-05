// B9: dev/server.mjs runs the real src/ behind HTTP, same-origin with the desk pages, with a fake PIN.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDevServer } from '../dev/server.mjs';
import { REPO_ROOT } from '../dev/static.mjs';

const DEV_PIN = 'dev-fake-pin-424242';

async function withServer(fn) {
  const dev = createDevServer({ port: 0, pin: DEV_PIN, tickSeconds: 0 });
  await new Promise((r) => dev.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${dev.server.address().port}`;
  try {
    await fn(base, dev);
  } finally {
    await new Promise((r) => dev.server.close(r));
  }
}

const api = async (base, body) => {
  const res = await fetch(`${base}/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body),
    redirect: 'follow',
  });
  assert.ok(res.redirected, 'answered through a redirect, like Apps Script');
  return res.json();
};
const post = (base, path, body) => fetch(`${base}${path}`, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json());
const getJson = (base, path) => fetch(`${base}${path}`).then((r) => r.json());

test('a whole request end to end over HTTP: PIN, upload, submit, ticket page, reply, desk reply email', async () => {
  await withServer(async (base, dev) => {
    assert.deepEqual(await getJson(base, '/exec'), { ok: true, data: { service: 'print-desk', v: 1 } });
    assert.equal((await api(base, { v: 1, action: 'gate.unlock', pin: 'test-pin-000000', hp: '' })).error.code, 'PIN_WRONG', 'only DEV_PIN opens');
    const gate = await api(base, { v: 1, action: 'gate.unlock', pin: DEV_PIN, hp: '' });
    assert.equal(gate.ok, true);
    const session = gate.data.session;

    const bytes = Buffer.from('solid clip\n' + 'facet normal 0 0 1\nendfacet\n'.repeat(40));
    const start = await api(base, { v: 1, action: 'upload.start', session, role: 'model', name: 'clip.stl', size: bytes.length });
    assert.equal(start.ok, true);
    const chunk = await api(base, { v: 1, action: 'upload.chunk', session, uploadId: start.data.uploadId, offset: 0, data: bytes.toString('base64') });
    assert.deepEqual(chunk.data, { received: bytes.length, complete: true });

    assert.equal((await api(base, { v: 1, action: 'submit', session, hp: '', request: {}, uploads: [] })).error.code, 'BOT_CHECK', '15 s fill time is real');
    await post(base, '/__dev/clock?minutes=1');
    const submit = await api(base, {
      v: 1,
      action: 'submit',
      session,
      hp: '',
      request: { kind: 'new print', title: 'Clip', modelLink: '', colors: ['white'], quantity: 1, name: 'Pat', email: 'pat@example.com' },
      uploads: [start.data.uploadId],
    });
    assert.equal(submit.ok, true, JSON.stringify(submit));
    const url = new URL(submit.data.url);
    assert.equal(url.origin, base, 'ticket link on the origin the browser used');
    assert.match(url.pathname, /^\/desk-[a-z0-9]{10}\/ticket\.html$/);
    assert.equal(url.searchParams.get('api'), `${base}/exec`);
    const [n, key] = url.hash.slice(1).split('.');

    const view = await api(base, { v: 1, action: 'ticket.get', ticket: Number(n), key });
    assert.equal(view.data.title, 'Clip');
    assert.deepEqual(view.data.files, [{ role: 'model', name: 'clip.stl' }]);
    const reply = await api(base, { v: 1, action: 'ticket.reply', ticket: Number(n), key, body: 'Thanks!', clientMsgId: '3f2b8c1e-6a4d-4e2f-9b7a-1c0d2e3f4a5b', hp: '' });
    assert.equal(reply.ok, true);

    // Brian types a desk reply in the "Sheet" and approves; tick emails it.
    const row = (await getJson(base, '/__dev/rows/messages')).length + 2;
    for (const [col, value] of [['ticket', Number(n)], ['body', 'Printing Friday.'], ['author', 'desk']]) {
      assert.deepEqual(await post(base, '/__dev/edit', { tab: 'messages', row, col, value }), { ok: true });
    }
    await post(base, '/__dev/tick');
    const mail = await getJson(base, '/__dev/mail');
    assert.ok(mail.some((m) => m.to === 'pat@example.com' && m.subject === `Print desk #${n}` && m.body.startsWith('Your print request')));
    const deskMail = mail.find((m) => m.to === 'pat@example.com' && m.body.includes('Printing Friday.'));
    assert.ok(deskMail);
    assert.ok(deskMail.body.includes(`/ticket.html?api=`), 'email links open the local ticket page');
    assert.ok(dev.harness.mail.state.sent.length >= 3, 'created + reply + owner digest');
  });
});

test('pages are served same-origin with the dev-only CSP; / redirects to the desk with ?api=', async () => {
  await withServer(async (base, dev) => {
    const first = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(first.status, 302);
    assert.equal(first.headers.get('location'), `/${dev.desk}/?api=${encodeURIComponent(`${base}/exec`)}`);
    const html = await (await fetch(`${base}/${dev.desk}/index.html`)).text();
    assert.match(html, /connect-src 'self'/);
    const onDisk = readFileSync(join(REPO_ROOT, dev.desk, 'index.html'), 'utf8');
    assert.ok(!/connect-src 'self'/.test(onDisk), 'the published file is unchanged');
    assert.equal((await fetch(`${base}/exec`, { method: 'OPTIONS' })).status, 405);
    assert.equal((await fetch(`${base}/__dev/rows/secrets`)).status, 404);
  });
});

test('the dev server never holds a real PIN: it uses DEV_PIN or the fake test PIN', async () => {
  const dev = createDevServer({ port: 0, tickSeconds: 0, pin: undefined });
  assert.equal(dev.harness.props.api.getProperty('PRINT_DESK_PIN'), process.env.DEV_PIN || 'test-pin-000000');
});
