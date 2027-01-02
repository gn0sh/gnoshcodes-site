// The gate, after the security review of 2027-01-02 (S3, S4, S5). Each of these got through, or took seconds, before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness } from './harness/load.mjs';
import { PROOF_FIXTURES, loadProofs } from './harness/claude.mjs';

const h = createHarness();
const check = (svg, kind = 'flat') => [...h.fn('proofCheck')(svg, kind).bad];
const flat = (s) => `<svg viewBox="0 0 76 76">${s}</svg>`;
const CUT = '<rect id="cut" x="1" y="1" width="74" height="74" fill="#ffffff"/>';
const word = (attrs, text = 'Hi') => flat(`<text font-family="Desk Round" ${attrs}>${text}</text>`);

test('S3: only the four spaces XML knows count as spaces', () => {
  for (const [name, ws] of Object.entries({ 'non-breaking': '\u00a0', 'line separator': '\u2028', 'vertical tab': '\v', 'form feed': '\f', BOM: '\ufeff', ideographic: '\u3000' })) {
    assert.ok(check(`<svg viewBox="0 0 76 76" d=${ws}"x onload=alert(1) y"></svg>`).length, `${name} after =`);
    assert.ok(check(`<svg${ws}viewBox="0 0 76 76"></svg>`).length, `${name} before a setting`);
    assert.ok(check(flat('<path d="M0 0"/>') + ws).length, `${name} after the drawing`);
    assert.ok(check(flat(`${ws}<path d="M0 0"/>`)).length, `${name} between tags`);
  }
  assert.deepEqual(check('<svg\tviewBox =\r\n"0 0 76 76" >\n <path\td = "M0 0" />\r\n</svg>\n'), []);
});

test("S3: characters XML doesn't allow are refused, typed or as a code; ordinary ones are fine", () => {
  for (const bad of ['\u0001', '\u0000', '\u001f', '\ud800', '\udc00', '\ufffe', '\uffff', '&#0;', '&#1;', '&#31;', '&#11;', '&#xD800;', '&#xdfff;', '&#55296;', '&#65535;', '&#xFFFE;', '&#x0;']) {
    assert.ok(check(word('x="9" y="9" font-size="8"', `a${bad}b`)).length, JSON.stringify(bad));
  }
  assert.deepEqual(check(word('x="9" y="9" font-size="8"', 'Caf\u00e9 \u{1F600} &amp; &#39;tea&#39; &#8212; &#x41;\u00a0ok &#9;')), []);
});

test('S4: the cut line is a real shape, and nothing moves it', () => {
  const wrap = (s) => `<svg viewBox="0 0 76 76">${s}</svg>`;
  for (const [name, s] of Object.entries({
    'on itself': CUT.replace('<rect ', '<rect transform="scale(0.5)" '),
    'around it': `<g transform="scale(0)">${CUT}</g>`,
    'further out': `<g transform="translate(900 0)"><g fill="#ffffff">${CUT}</g></g>`,
    'on the sheet': null,
    'on words': '<text id="cut" x="9" y="9" font-size="9">a</text>',
    'on a group': `<g id="cut"><path d="M0 0h9v9z"/></g>`,
    'an empty path': '<path id="cut" d=""/>',
    'a path without numbers': '<path id="cut" d="Mz"/>',
  })) {
    const svg = s === null ? `<svg viewBox="0 0 76 76" transform="scale(2)">${CUT}</svg>` : wrap(s);
    assert.ok(check(svg, 'sticker').includes('the cut line'), name);
  }
  assert.deepEqual(check(wrap(`${CUT}<g transform="rotate(9)"><path d="M0 0h9v9z" fill="#cc5500"/></g>`), 'sticker'), [], 'other things may turn');
  assert.deepEqual(check(wrap(`<g transform="rotate(9)"><path d="M0 0h9v9z" fill="#cc5500"/></g>${CUT}`), 'sticker'), [], 'a closed group is over');
});

test('S4: words off the sheet or too small to read are refused where that is simple to tell', () => {
  assert.ok(check(word('x="-500" y="9" font-size="8"')).includes('words off the sheet'));
  assert.ok(check(word('x="9" y="400" font-size="8"')).includes('words off the sheet'));
  assert.ok(check(word('x="9" y="9" font-size="0.001"')).includes('words too small'));
  assert.ok(check(flat('<g font-size="0.5"><text x="9" y="9">Hi</text></g>')).includes('words too small'));
  assert.ok(check(flat('<text x="9" y="9" font-size="8">a<tspan x="900">b</tspan></text>')).includes('words off the sheet'));
  assert.deepEqual(check(word('x="9" y="9" font-size="8"')), []);
  assert.deepEqual(check(flat('<g transform="translate(38 38) scale(20)"><text x="-1" y="0" font-size="0.4">Hi</text></g>')), [], 'inside a transform it can not be told, and the digest shows the words');
});

test('S5: mending leaves an oversized text alone, at once', () => {
  const long = '<path stroke-width="' + '1'.repeat(160000);
  const t0 = Date.now();
  assert.equal(h.fn('proofMend')(long, 'sticker'), long);
  assert.ok(Date.now() - t0 < 200, `${Date.now() - t0} ms`);
});

test('all 15 real drawings still pass', () => {
  let n = 0;
  for (const [name, kind] of Object.entries(PROOF_FIXTURES)) {
    for (const p of loadProofs(name)) {
      assert.deepEqual(check(h.fn('proofMend')(p.svg, kind), kind), [], `${name}: ${p.name}`);
      n += 1;
    }
  }
  assert.equal(n, 15);
});
