// AI ideas in a real browser against dev/server.mjs (architecture §18): the whole way, and what the code review found on the pages.
// Run: npm run test:e2e   (like desk.e2e.mjs; PW_CHROMIUM=/path/to/chrome, and PW_MODULE=/path/to/playwright-core when `playwright` isn't
// installed here). Fake PIN, fake key, pretend Claude; nothing leaves this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createDevServer } from '../dev/server.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PW_MODULE || 'playwright');
const PIN = 'test-pin-000000';
let port = 8861;

async function withDesk(run, { ideas = true } = {}) {
  port += 1;
  const { server, desk, base } = createDevServer({ port, tickSeconds: 0, ideas });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    const trouble = [];
    page.on('pageerror', (e) => trouble.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && trouble.push(m.text()));
    const post = (p, body) => fetch(base + p, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
    const d = {
      ctx,
      page,
      post,
      text: (s, p = page) => p.textContent(s),
      tick: async (n = 1) => {
        for (let i = 0; i < n; i += 1) {
          await post('/__dev/clock?minutes=5');
          await post('/__dev/tick');
        }
      },
      unlock: async () => {
        await page.goto(`${base}/${desk}/?api=${encodeURIComponent(base + '/exec')}`);
        await page.evaluate(() => sessionStorage.clear());
        await page.reload();
        await page.fill('#pin', PIN);
        await page.click('#unlock');
        await page.waitForSelector('#request:not([hidden])');
      },
      open: async (url, p = page) => {
        await p.goto('about:blank');
        await p.goto(url);
        await p.waitForSelector('#ticket-view:not([hidden])');
      },
      fill: async (kind, title, notes, email) => {
        await page.check(kind, { force: true });
        await page.fill('#f-title', title);
        await page.fill('#f-notes', notes);
        await page.fill('#f-name', 'Pat');
        await page.fill('#f-email', email);
      },
      sent: async () => {
        await page.waitForSelector('#done:not([hidden])', { timeout: 30000 });
        return page.inputValue('#ticket-link');
      },
      close: async (url) => {
        const n = Number(/#(\d+)\./.exec(url)[1]);
        const rows = await (await fetch(base + '/__dev/rows/tickets')).json();
        await post('/__dev/edit', { tab: 'tickets', row: rows.findIndex((r) => Number(r.ticket) === n) + 2, col: 'status', value: 'cancelled' });
      },
      change: async (p, words) => {
        await p.click('#change-open');
        await p.check('#f-base-0', { force: true });
        await p.fill('#f-change', words);
        await p.click('#send-change');
      },
    };
    d.ticket = async (email) => {
      await d.unlock();
      await d.fill('#f-kind-4', 'Library cat', 'A sleepy orange cat', email);
      await post('/__dev/clock?minutes=2');
      await page.click('#send');
      const url = await d.sent();
      await d.tick(2);
      await d.open(url);
      await page.waitForSelector('#proofs img');
      return url;
    };
    await run(d);
    assert.deepEqual(trouble, [], 'no page errors, nothing blocked');
  } finally {
    await browser.close();
    server.close();
    server.closeAllConnections?.();
  }
}

test('ideas: pictures load, a change round, approval', { timeout: 90000 }, () =>
  withDesk(async (d) => {
    await d.ticket('pat@example.com');
    await d.page.waitForFunction(() => [...document.querySelectorAll('#proofs img')].every((i) => i.complete && i.naturalWidth > 0));
    await d.change(d.page, 'Gray cat, a cup of tea');
    await d.page.waitForFunction(() => /working on your change/.test(document.querySelector('#proofs').textContent));
    assert.match(await d.text('#status'), /Sent/);
    await d.tick(2);
    await d.page.click('#refresh');
    await d.page.waitForFunction(() => /2 rounds of changes left/.test(document.querySelector('#proofs').textContent));
    await d.page.click('[data-act="ask-pick"]');
    await d.page.click('.sure:not([hidden]) [data-act="pick"]');
    await d.page.waitForFunction(() => /in line to be made/.test(document.querySelector('#proofs').textContent));
  }));

test('CR2: a session that ran out on a described 3D print asks for the PIN, then sends it with ideas', { timeout: 90000 }, () =>
  withDesk(async (d) => {
    await d.unlock();
    await d.fill('#f-kind-0', 'Key hook', 'An octopus wall hook for keys', 'pat@example.com');
    await d.page.evaluate(() => {
      const s = JSON.parse(sessionStorage.getItem('printDesk.session'));
      s.expiresAt = new Date(Date.now() - 1000).toISOString();
      sessionStorage.setItem('printDesk.session', JSON.stringify(s));
    });
    await d.page.click('#send');
    await d.page.waitForSelector('#gate:not([hidden])', { timeout: 3000 });
    assert.equal(await d.page.locator('#error-summary').isVisible(), false);
    await d.page.fill('#pin', PIN);
    await d.page.click('#unlock');
    await d.post('/__dev/clock?minutes=2');
    await d.sent();
    assert.match(await d.text('#done'), /drawing three ideas/);
  }));

test('CR3: closed meanwhile, or another tab was faster: no false "sent", and the words are kept', { timeout: 90000 }, () =>
  withDesk(async (d) => {
    const a = await d.ticket('a@example.com');
    await d.close(a);
    await d.change(d.page, 'Make the cat gray please');
    await d.page.waitForSelector('#proofs-error:not([hidden])');
    assert.match(await d.text('#proofs-error'), /wasn't sent/);
    assert.doesNotMatch(await d.text('#status'), /Sent|with Brian/);
    assert.equal(await d.page.inputValue('#f-reply'), 'Make the cat gray please');
    assert.equal(await d.page.locator('#proofs button').count(), 0);

    const b = await d.ticket('b@example.com');
    const two = await d.ctx.newPage();
    await d.open(b, two);
    await d.page.click('[data-act="ask-pick"]');
    await d.page.click('.sure:not([hidden]) [data-act="pick"]');
    await d.page.waitForFunction(() => /You picked one/.test(document.querySelector('#proofs-h').textContent));
    await d.change(two, 'Redder please');
    await two.waitForSelector('#proofs-error:not([hidden])');
    assert.match(await d.text('#proofs-h', two), /You picked one/);
    assert.equal(await two.inputValue('#f-reply'), 'Redder please');
  }));

test('CR11: the Notes box reads the ideas hint aloud only while ideas are on', { timeout: 90000 }, () =>
  withDesk(async (d) => {
    await d.unlock();
    const described = () => d.page.getAttribute('#f-notes', 'aria-describedby');
    await d.page.check('#f-kind-3', { force: true });
    assert.equal(await described(), 'e-notes');
    await d.page.check('#f-kind-0', { force: true });
    assert.equal(await described(), 'h-notes e-notes');
    await d.page.uncheck('#f-ideas', { force: true });
    assert.equal(await described(), 'e-notes');
  }));

test('T10: a form page still in the cache from before, with the new scripts, works as it did', { timeout: 90000 }, () =>
  withDesk(async (d) => {
    await d.ctx.route(/\/desk-[^/]*\/(\?|$)/, async (route) => {
      const res = await route.fetch();
      const now = await res.text();
      const before = now
        .replace(/<div id="g-ideas"[^]*?<\/div>[^]*?<\/div>/, '')
        .replace(/<span id="l-notes">Notes<\/span> <span id="r-notes"[^]*?<\/span>/, 'Notes')
        .replace(/<p class="hint" id="h-notes"[^]*?<\/p>/, '');
      assert.ok(now !== before && !/ideas-ask|[lrh]-notes"/.test(before.replace(/e-notes/g, '')), 'the page without the new parts');
      await route.fulfill({ response: res, body: before });
    });
    await d.unlock();
    await d.fill('#f-kind-4', 'Name labels', 'Twelve of them', 'pat@example.com');
    await d.page.check('#f-kind-0', { force: true });
    await d.page.check('#f-kind-4', { force: true });
    await d.post('/__dev/clock?minutes=2');
    await d.page.click('#send');
    await d.sent();
    assert.doesNotMatch(await d.text('#done'), /three ideas/);
  }));
