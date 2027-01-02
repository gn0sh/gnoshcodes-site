// The gate for AI drawings (architecture §18.4), run again here before a picture is shown. Shared word for word with the server.

// <proof-check> The same text is in apps-script/print-desk/src/proofs_check.gs and desk-i216781j4t/js/proof-check.js; a test compares them.
const PROOF_TAGS = ['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'text', 'tspan'];
const PROOF_ATTRS = [
  'xmlns', 'viewBox', 'id', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'dx', 'dy', 'width', 'height', 'points',
  'fill', 'fill-rule', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'transform', 'font-family',
  'font-size', 'font-weight', 'text-anchor', 'letter-spacing', 'dominant-baseline',
];
const PROOF_FONTS = ['Desk Tall', 'Desk Round'];
const PROOF_SVG_NS = 'http:/' + '/www.w3.org/2000/svg';
// Per kind: the thinnest line in mm, the most colors, and whether it needs a cut line. flat = vinyl and iron-on, sketch = 3D prints.
const PROOF_RULES = {
  sticker: { thin: 0.4, colors: 9, cut: true },
  flat: { thin: 1.5, colors: 3, cut: false },
  sketch: { thin: 0, colors: 24, cut: false },
};
const PROOF_MAX_CHARS = 14000;

/** Thickens lines that are a little too thin (down to half the limit), so a good drawing isn't thrown away for one hairline. */
function proofMend(svg, kind) {
  const rule = PROOF_RULES[kind];
  if (typeof svg !== 'string' || !rule) return svg;
  return svg.replace(/(\sstroke-width\s*=\s*)(["'])(\d*\.?\d+)\2/g, function (all, head, quote, v) {
    return Number(v) < rule.thin && Number(v) >= rule.thin / 2 ? head + quote + rule.thin + quote : all;
  });
}

/**
 * Every drawing passes here before it is saved and again before it is shown. Only a short list of tags and settings is allowed: no
 * scripts, styles, links, images, references or comments. Returns {bad: [plain reasons], size: 'W x H' in mm, colors, words}.
 */
function proofCheck(svg, kind) {
  const rule = PROOF_RULES[kind];
  if (!rule || typeof svg !== 'string' || svg.length > PROOF_MAX_CHARS) return { bad: ['too long or not a drawing'], size: '', colors: 0, words: '' };
  const bad = [];
  const say = function (text) {
    if (bad.indexOf(text) < 0) bad.push(text);
  };
  const re = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))*)\s*(\/?)>/g;
  const stack = [];
  const colors = [];
  const words = [];
  let box = '';
  let roots = 0;
  let cuts = 0;
  let end = 0;
  let thin = Infinity;
  let m;
  while ((m = re.exec(svg))) {
    const between = svg.slice(end, m.index);
    end = re.lastIndex;
    if (/[<>]/.test(between)) say('something that is not a plain tag');
    if (between.trim()) {
      const inside = stack[stack.length - 1];
      if (inside !== 'text' && inside !== 'tspan') say('loose text');
      else words.push(between.trim());
      if (/&(?!(?:amp|lt|gt|quot|apos|#\d{1,5}|#x[0-9A-Fa-f]{1,5});)/.test(between)) say('a character code');
    }
    const tag = m[2];
    if (PROOF_TAGS.indexOf(tag) < 0) {
      say('tag ' + tag.slice(0, 20));
      continue;
    }
    if (m[1]) {
      if (m[3].trim() || m[4] || stack.pop() !== tag) say('tags do not match');
      continue;
    }
    if (!stack.length) {
      roots += 1;
      if (tag !== 'svg' || roots > 1) say('must be one drawing');
    } else if (tag === 'svg') say('a drawing inside a drawing');
    const seen = [];
    const settings = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let a;
    while ((a = settings.exec(m[3]))) {
      const k = a[1];
      const v = a[2] === undefined ? a[3] : a[2];
      if (seen.indexOf(k) >= 0) say('setting twice: ' + k.slice(0, 20));
      seen.push(k);
      if (PROOF_ATTRS.indexOf(k) < 0) {
        say('setting ' + k.slice(0, 20));
        continue;
      }
      if (k === 'xmlns' ? tag !== 'svg' || v !== PROOF_SVG_NS : /url|script|[:&\\]/i.test(v)) say('value of ' + k);
      if (k === 'viewBox') {
        if (tag !== 'svg' || box) say('value of viewBox');
        box = v;
      }
      if (k === 'fill' || k === 'stroke') {
        if (!/^(?:none|#[0-9A-Fa-f]{6})$/.test(v)) say('a color');
        else if (v !== 'none' && colors.indexOf(v.toLowerCase()) < 0) colors.push(v.toLowerCase());
      }
      if (k === 'font-family' && PROOF_FONTS.indexOf(v) < 0) say('a font');
      if (k === 'stroke-width') {
        if (!/^\d*\.?\d+$/.test(v)) say('value of stroke-width');
        else thin = Math.min(thin, Number(v));
      }
      if (k === 'id') {
        if (v === 'cut') cuts += 1;
        else say('an id');
      }
    }
    if (!m[4]) stack.push(tag);
  }
  if (stack.length || svg.slice(end).trim() || !roots) say('not a complete drawing');
  const size = /^0 0 (\d{1,3}(?:\.\d{1,3})?) (\d{1,3}(?:\.\d{1,3})?)$/.exec(box);
  if (!size) say('no size');
  else if (Number(size[1]) > 400 || Number(size[2]) > 400 || Number(size[1]) < 10 || Number(size[2]) < 10) say('size');
  if (rule.cut ? cuts !== 1 : cuts > 0) say('the cut line');
  if (colors.length > rule.colors) say('too many colors');
  if (thin < rule.thin) say('a line too thin');
  return { bad: bad, size: size ? size[1] + ' x ' + size[2] : '', colors: colors.length, words: words.join(' ') };
}
// </proof-check>

export { proofCheck, proofMend, PROOF_SVG_NS };
