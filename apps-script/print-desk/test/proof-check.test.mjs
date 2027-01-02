// The gate for AI drawings (§18.4): good drawings pass, every attack is refused, thin lines are mended, and the page uses the same code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHarness } from './harness/load.mjs';
import { PROOF_FIXTURES, loadProofs } from './harness/claude.mjs';
import { findDeskName } from '../dev/static.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE_FILE = join(HERE, '..', '..', '..', findDeskName(), 'js', 'proof-check.js');
const h = createHarness();
const check = (svg, kind = 'sticker') => h.fn('proofCheck')(svg, kind);
const w = (s, extra = '') => `<svg viewBox="0 0 76 76"${extra}><rect id="cut" x="1" y="1" width="74" height="74" fill="#ffffff"/>${s}</svg>`;
const flat = (s) => `<svg viewBox="0 0 76 76">${s}</svg>`;

const ATTACKS = {
  script: w('<script>alert(1)</script>'),
  onload: w('', ' onload="alert(1)"'),
  'on without quotes': w("<path onclick=alert(1) d='M0 0'/>"),
  image: w('<image href="https://x.y/a.png"/>'),
  use: w('<use href="#cut"/>'),
  foreignObject: w('<foreignObject><p>hi</p></foreignObject>'),
  style: w('<style>*{fill:url(https://x.y)}</style>'),
  'style setting': w('<path style="fill:red" d="M0 0"/>'),
  link: w('<a href="javascript:alert(1)"><path d="M0 0"/></a>'),
  'url fill': w('<path d="M0 0" fill="url(#g)"/>'),
  'character code in a setting': w('<text x="1" y="9" font-family="Desk Tall" font-size="&#106;">a</text>'),
  'unknown character code': w('<text x="1" y="9">&xxe;</text>'),
  doctype: '<!DOCTYPE svg [<!ENTITY x "y">]>' + w(''),
  'xml line': '<?xml version="1.0"?>' + w(''),
  comment: w('<!-- hi -->'),
  cdata: w('<text><![CDATA[<script>]]></text>'),
  caps: w('<SCRIPT>1</SCRIPT>'),
  nested: w('<svg viewBox="0 0 1 1"></svg>'),
  two: w('') + w(''),
  unclosed: w('<g>'),
  'wrong close': w('<g></text>'),
  'setting twice': w('<path d="M0 0" d="M1 1"/>'),
  'other font': w('<text font-family="Arial">a</text>'),
  huge: '<svg viewBox="0 0 900 900"><rect id="cut"/></svg>',
  tiny: '<svg viewBox="0 0 5 5"><rect id="cut"/></svg>',
  negative: '<svg viewBox="0 0 -5 76"><rect id="cut"/></svg>',
  'size in the words': '<svg viewBox="0 0 999 999"><text x="1">viewBox="0 0 50 50"</text><rect id="cut"/></svg>',
  'viewBox on a path': w('<path viewBox="0 0 9 9" d="M0 0"/>'),
  'no cut line': flat('<path d="M0 0"/>'),
  'two cut lines': w('<rect id="cut" x="1"/>'),
  'other id': w('<path id="x" d="M0 0"/>'),
  'too long': w(`<path d="${'M0 0 '.repeat(4000)}"/>`),
  'hair line': w('<path d="M0 0" stroke="#000000" stroke-width="0.1"/>'),
  'odd width': w('<path d="M0 0" stroke="#000000" stroke-width="1e9"/>'),
  animate: w('<animate attributeName="x"/>'),
  namespace: w('<path xlink:href="https://x.y" d="M0 0"/>'),
  'other xmlns': w('', ' xmlns="http://evil.example/svg"'),
  slash: w('<path/onload="alert(1)" d="M0 0"/>'),
  'loose text': w('hello'),
  nothing: '',
  'not text': 7,
  null: null,
};

test('every real drawing from the test rounds passes once mended', () => {
  for (const [name, kind] of Object.entries(PROOF_FIXTURES)) {
    const list = loadProofs(name);
    assert.equal(list.length, 3, name);
    for (const p of list) {
      const r = check(h.fn('proofMend')(p.svg, kind), kind);
      assert.deepEqual([...r.bad], [], `${name}: ${p.name}`);
      assert.match(r.size, /^\d+(\.\d+)? x \d+(\.\d+)?$/);
    }
  }
});

test('single quotes, xmlns and ordinary character codes are fine', () => {
  const s = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 76 76'><rect id='cut' x='1' y='1' width='74' height='74' fill='#ffffff'/><text x='9' y='9' font-family='Desk Round' font-size='8'>Salt &amp; Pepper&#39;s</text></svg>`;
  assert.deepEqual([...check(s).bad], []);
});

test('every attack is refused', () => {
  for (const [name, svg] of Object.entries(ATTACKS)) assert.ok(check(svg).bad.length, `got through: ${name}`);
  assert.ok(check(w(''), 'nonsense').bad.length, 'unknown kind');
});

test('kinds have their own limits: vinyl has no cut line, at most 3 colors and 1.5 mm lines', () => {
  assert.deepEqual([...check(flat('<path d="M0 0" fill="#111111"/>'), 'flat').bad], []);
  assert.ok(check(w(''), 'flat').bad.includes('the cut line'));
  const four = ['#111111', '#222222', '#333333', '#444444'].map((c) => `<path d="M0 0" fill="${c}"/>`).join('');
  assert.ok(check(flat(four), 'flat').bad.includes('too many colors'));
  assert.ok(check(flat('<path d="M0 0" stroke="#111111" stroke-width="1"/>'), 'flat').bad.includes('a line too thin'));
});

test('mending thickens a slightly thin line, and only that', () => {
  const line = (x) => w(`<path d="M0 0" stroke="#000000" stroke-width="${x}"/>`);
  const mend = h.fn('proofMend');
  assert.equal(mend(line('0.3'), 'sticker'), line('0.4'));
  assert.equal(mend(line('0.1'), 'sticker'), line('0.1'), 'far too thin stays, and is refused');
  assert.equal(mend(line('2'), 'flat'), line('2'));
  assert.equal(mend(7, 'flat'), 7);
});

test('a long hostile string is answered quickly', () => {
  const t0 = Date.now();
  const nasty = ['<svg ' + 'a="b" '.repeat(2300) + 'x', '<svg' + ' '.repeat(13900), '<'.repeat(13900), '<svg a=' + '"'.repeat(13900)];
  for (const s of nasty) assert.ok(check(s).bad.length);
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
});

test('the page runs the very same check', async () => {
  const block = (file) => /\/\/ <proof-check>[\s\S]*\/\/ <\/proof-check>/.exec(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))[0];
  assert.equal(block(PAGE_FILE), block(join(HERE, '..', 'src', 'proofs_check.gs')));
  const page = await import(pathToFileURL(PAGE_FILE).href);
  for (const svg of Object.values(ATTACKS)) assert.ok(page.proofCheck(svg, 'sticker').bad.length);
});
