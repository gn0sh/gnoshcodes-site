// Stand-ins for the Google services, so the real backend files run and can be tested on this PC.
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const B = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'backend');
const signed = (buf) => [...buf].map((x) => (x > 127 ? x - 256 : x)); // Apps Script bytes are signed

export function load({ now, ai } = {}) {
  const props = new Map(), tabs = new Map(), clock = { now: now ? +new Date(now) : null, reads: 0 };
  const sheet = (name) => {
    const d = tabs.get(name);
    if (!d) return null;
    return {
      getLastRow() { let i = d.length; while (i && !(d[i - 1] || []).some(Boolean)) i--; return i; },
      setFrozenRows() {},
      getRange(r, c, h, w) {
        const R = {
          setNumberFormat: () => R,
          setFontWeight: () => R,
          getDisplayValues() { clock.reads++; return Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => String(d[r - 1 + i]?.[c - 1 + j] ?? ''))); },
          setValues(v) {
            if (v.length !== h || v.some((x) => x.length !== w)) throw Error('wrong size');
            v.forEach((row, i) => {
              const t = (d[r - 1 + i] ??= []);
              row.forEach((x, j) => { if (/^[=+]/.test(String(x))) throw Error('a formula was written'); t[c - 1 + j] = String(x).replace(/^'/, ''); });
            });
            return R;
          },
          clearContent() { for (let i = 0; i < h; i++) d[r - 1 + i] = []; return R; },
        };
        return R;
      },
    };
  };
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(clock.now ?? Date.now()); }
    static now() { return clock.now ?? Date.now(); }
  }
  const ctx = vm.createContext({
    console, Date: FakeDate,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, String(v)), deleteProperty: (k) => props.delete(k) }) },
    UrlFetchApp: { fetch(url, o) { const r = ai(url, o); return { getResponseCode: () => r.code ?? 200, getContentText: () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) }; } },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: { flush() {}, getActiveSpreadsheet: () => ({ getSheetByName: sheet, insertSheet: (n) => { tabs.set(n, []); return sheet(n); } }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(), DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 },
      computeDigest: (_, s) => signed(crypto.createHash('sha256').update(s).digest()),
      computeHmacSha256Signature: (t, k) => signed(crypto.createHmac('sha256', k).update(t).digest()),
      formatDate: (d, zone) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d),
    },
  });
  for (const f of ['rules.gs', 'app.gs', 'appointments.gs', 'helper.gs', 'setup.gs']) vm.runInContext(fs.readFileSync(path.join(B, f), 'utf8'), ctx, { filename: f });
  ctx.prepare_();
  const post = (body) => ctx.doPost({ postData: { contents: body } }).text;
  return { ctx, props, tabs, clock, post, call: (q) => JSON.parse(post(JSON.stringify(q))) };
}
