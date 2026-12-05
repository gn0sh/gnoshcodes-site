// Playwright smoke + axe scans of both desk pages against dev/server.mjs (architecture §15, task F7).
// Run: npm run test:e2e   (needs a Chromium; PW_CHROMIUM=/path/to/chrome overrides the default launch)
// Fake PIN only. Each matrix entry (phone/desktop x light/dark) gets its own in-memory dev server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createDevServer } from '../dev/server.mjs';
import { REPO_ROOT } from '../dev/static.mjs';

const req = createRequire(import.meta.url);
const { chromium } = req('playwright');
const AXE = readFileSync(req.resolve('axe-core/axe.min.js'), 'utf8');
const PIN = 'test-pin-000000';
const MATRIX = [
  { name: 'phone-light', width: 390, height: 844, scheme: 'light', port: 8811 },
  { name: 'phone-dark', width: 390, height: 844, scheme: 'dark', port: 8812 },
  { name: 'desktop-light', width: 1280, height: 900, scheme: 'light', port: 8813 },
  { name: 'desktop-dark', width: 1280, height: 900, scheme: 'dark', port: 8814 },
];

/** Binary STL of about `bytes` bytes (84 + 50n): header, count, n triangles with a ramp so it isn't all zeros. */
function bigStl(bytes = 25 * 1000 * 1000) {
  const n = Math.floor((bytes - 84) / 50);
  const buf = Buffer.alloc(84 + 50 * n);
  buf.write('binary stl for the print desk e2e', 0, 'ascii');
  buf.writeUInt32LE(n, 80);
  for (let i = 0; i < n; i += 1) buf.writeFloatLE(i % 1000, 84 + 50 * i + 12);
  return buf;
}

const results = [];
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
async function axeScan(page, label, ctx) {
  await page.evaluate(AXE); // evaluated over CDP, so the page's CSP doesn't block it
  const r = await page.evaluate((tags) => axe.run(document, { runOnly: { type: 'tag', values: tags } }), AXE_TAGS);
  assert.ok(r.passes.length > 10, `${ctx} ${label}: axe really ran (${r.passes.length} rules passed)`);
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  results.push(`axe ${ctx} / ${label}: ${r.violations.length} violations, ${bad.length} serious/critical`);
  assert.deepEqual(
    bad.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} :: ${n.failureSummary.split('\n')[1]}`) })),
    [],
    `${ctx} ${label}: axe serious/critical`,
  );
}

const post = (base, path) => fetch(base + path, { method: 'POST' });
const postJson = (base, path, body) => fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
const getJson = async (base, path) => (await fetch(base + path)).json();

for (const m of MATRIX) {
  test(`desk e2e: ${m.name}`, { timeout: 180000 }, async () => {
    const { server, desk, base } = createDevServer({ port: m.port, tickSeconds: 0 });
    await new Promise((r) => server.listen(m.port, '127.0.0.1', r));
    const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
    try {
      const context = await browser.newContext({ viewport: { width: m.width, height: m.height }, colorScheme: m.scheme });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(String(e)));
      const api = `${base}/exec`;

      // ---- gate ----
      await page.goto(`${base}/${desk}/?api=${encodeURIComponent(api)}`);
      assert.equal(await page.getAttribute('html', 'data-theme'), m.scheme);
      assert.match(await page.locator('meta[name=robots]').getAttribute('content'), /noindex/);
      await page.waitForSelector('#gate:not([hidden])');
      await axeScan(page, 'gate', m.name);

      await page.fill('#pin', 'definitely-wrong-pin');
      await page.click('#unlock');
      await page.waitForSelector('#gate-msg:not([hidden])');
      assert.match(await page.textContent('#gate-msg'), /\S/);
      assert.equal(await page.locator('#request').isHidden(), true, 'wrong PIN keeps the form closed');
      await axeScan(page, 'gate wrong PIN', m.name);

      await page.fill('#pin', PIN);
      await page.click('#unlock');
      await page.waitForSelector('#request:not([hidden])');
      assert.equal(await page.locator('#gate').isHidden(), true);
      await axeScan(page, 'form', m.name);

      // ---- empty submit shows the error summary ----
      await page.click('#send');
      await page.waitForSelector('#error-summary:not([hidden])');
      await axeScan(page, 'form errors', m.name);

      // ---- full request: ~25 MB STL + a photo ----
      await page.check('#f-kind-0');
      await page.fill('#f-title', 'E2E dishwasher clip');
      await page.setInputFiles('#f-model', { name: 'clip.stl', mimeType: 'model/stl', buffer: bigStl() });
      const jpeg = await page.evaluate(async () => {
        const c = document.createElement('canvas');
        c.width = 640;
        c.height = 480;
        const g = c.getContext('2d');
        g.fillStyle = '#c33';
        g.fillRect(0, 0, 640, 480);
        g.fillStyle = '#fff';
        g.fillRect(100, 100, 300, 200);
        const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
        return Array.from(new Uint8Array(await blob.arrayBuffer()));
      });
      await page.setInputFiles('#f-photos', { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg) });
      await page.fill('#f-notes', 'Clip snapped at the hinge.');
      await page.fill('#f-name', 'Pat Tester');
      await page.fill('#f-email', 'pat@example.com');
      await axeScan(page, 'form filled', m.name);
      await post(base, '/__dev/clock?minutes=2'); // past the 15 s fill-time check
      // keyboard: Enter on Send keeps focus on the button while busy (aria-disabled, not disabled)
      await page.focus('#send');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#send[aria-busy=true]');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'send', 'focus stays on Send while busy');
      assert.equal(await page.getAttribute('#send', 'disabled'), null, 'Send is not natively disabled');
      await page.waitForSelector('#done:not([hidden])', { timeout: 120000 });
      assert.equal(await page.evaluate(() => document.activeElement.id), 'success-h');
      const link = await page.inputValue('#ticket-link');
      assert.match(link, /ticket\.html\?api=.*#\d+\.[\w-]+$/);
      await axeScan(page, 'success', m.name);

      // ---- ticket page ----
      const tp = await context.newPage();
      tp.on('pageerror', (e) => pageErrors.push(String(e)));
      await tp.goto(link);
      await tp.waitForSelector('#ticket-view:not([hidden])');
      const view = await tp.textContent('#ticket-view');
      assert.match(view, /E2E dishwasher clip/);
      assert.match(view, /clip\.stl/);
      assert.match(await tp.locator('meta[name=robots]').getAttribute('content'), /noindex/);
      await axeScan(tp, 'ticket', m.name);

      // ---- desk reply via /__dev/edit + tick ----
      const tickets = await getJson(base, '/__dev/rows/tickets');
      const ticketRow = tickets.length + 1;
      const tno = tickets.at(-1).ticket;
      assert.ok(tno, 'ticket number found');
      const msgRow = (await getJson(base, '/__dev/rows/messages')).length + 2;
      for (const [col, value] of [['ticket', tno], ['author', 'desk'], ['body', 'Hi Pat, the clip is queued for Friday.']]) {
        const r = await postJson(base, '/__dev/edit', { tab: 'messages', row: msgRow, col, value });
        assert.equal(r.status, 200, `edit ${col}`);
      }
      await post(base, '/__dev/tick');
      await tp.focus('#refresh');
      await tp.keyboard.press('Enter');
      await tp.waitForFunction(() => document.querySelector('#ticket-view')?.textContent.includes('the clip is queued for Friday'));
      await tp.waitForFunction(() => document.querySelector('#status')?.textContent === 'Ticket updated.');
      assert.equal(await tp.evaluate(() => document.activeElement.id), 'refresh', 'focus stays on Refresh');
      assert.equal(await tp.getAttribute('#refresh', 'aria-disabled'), null);
      await axeScan(tp, 'ticket with desk reply', m.name);

      // ---- keyboard reply keeps focus on Send reply ----
      await tp.fill('#f-reply', 'Thanks, Friday works.');
      await tp.focus('#send-reply');
      await tp.keyboard.press('Enter');
      await tp.waitForFunction(() => document.querySelector('#status')?.textContent === 'Reply sent.');
      assert.equal(await tp.evaluate(() => document.activeElement.id), 'send-reply', 'focus stays on Send reply');
      assert.equal(await tp.getAttribute('#send-reply', 'aria-disabled'), null);

      // ---- status to printing shows in the stepper ----
      assert.equal((await postJson(base, '/__dev/edit', { tab: 'tickets', row: ticketRow, col: 'status', value: 'printing' })).status, 200);
      await post(base, '/__dev/tick');
      await tp.click('#refresh');
      await tp.waitForFunction(() => /Status: Printing now/.test(document.querySelector('#status-h')?.textContent || ''));
      assert.match(await tp.locator('.stepper [aria-current=step]').textContent(), /Printing now/);
      await axeScan(tp, 'ticket printing', m.name);

      // ---- a wrong ticket link ----
      const bad = await context.newPage();
      await bad.goto(link.replace(/#.*$/, `#9999.${'A'.repeat(22)}`));
      await bad.waitForFunction(() => {
        const t = document.querySelector('#state-text');
        return t && !/Loading/.test(t.textContent);
      });
      await axeScan(bad, 'ticket error', m.name);

      assert.deepEqual(pageErrors, [], 'no uncaught page errors');
    } finally {
      await browser.close();
      await new Promise((r) => server.close(r));
    }
  });
}

test('privacy: desk pages are noindexed; nothing else names the desk folder; no sitemap', async () => {
  const { server, desk, base } = createDevServer({ port: 8815, tickSeconds: 0 });
  await new Promise((r) => server.listen(8815, '127.0.0.1', r));
  try {
    for (const p of ['index.html', 'ticket.html']) {
      const html = await (await fetch(`${base}/${desk}/${p}`)).text();
      assert.match(html, /<meta name="robots" content="noindex, nofollow">/, p);
    }
    const walk = (dir) =>
      readdirSync(dir).flatMap((n) => {
        if (['.git', '.claude', 'node_modules', 'apps-script', 'docs', desk].includes(n)) return [];
        const p = join(dir, n);
        return statSync(p).isDirectory() ? walk(p) : [p];
      });
    const files = walk(REPO_ROOT);
    assert.ok(files.some((f) => f.endsWith('/robots.txt')), 'robots.txt exists');
    assert.equal(files.filter((f) => /sitemap/i.test(f)).length, 0, 'no sitemap file');
    for (const f of files.filter((f) => /\.(html|txt|xml|css|js|json|md|yml|yaml)$/.test(f))) {
      assert.ok(!readFileSync(f, 'utf8').includes(desk), `${f} names the desk folder`);
    }
  } finally {
    await new Promise((r) => server.close(r));
  }
  console.log(results.join('\n'));
});
