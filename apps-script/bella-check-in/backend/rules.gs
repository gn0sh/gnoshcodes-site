/** Visit rules. Plain functions, no Google calls, so they can be tested anywhere. Dates are 'YYYY-MM-DD' text. */
var DEFAULT_SETTINGS = {
  confirmed: false,
  spacing: { mode: 'month', days: 30 },        // 'month' = once per calendar month; 'days' = wait this many days
  streak: { on: true, max: 5, rest: 3 },       // after 5 months in a row, 3 full months off
  emptyCounts: false,                          // does a visit with nothing taken count?
  totalLimit: null,
  hours: { days: [3, 4, 5], open: '09:00', close: '15:00', minutes: 60 },   // Wednesday to Friday; to confirm
  items: [
    { id: 'tops', name: 'Tops', limit: 5 },
    { id: 'bottoms', name: 'Pants and skirts', limit: 5 },
    { id: 'dress', name: 'Dresses', limit: 2 },
    { id: 'jacket', name: 'Jackets and coats', limit: 1 },
    { id: 'shoes', name: 'Shoes (pairs)', limit: 2 },
    { id: 'bag', name: 'Bags and accessories', limit: 3 },
    { id: 'kids', name: 'Children’s clothes', limit: 5 },
  ],
};

function monthIndex_(d) { return Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1; }
function monthStart_(i) { return Math.floor(i / 12) + '-' + ('0' + (i % 12 + 1)).slice(-2) + '-01'; }
function addDays_(d, n) {
  var t = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)) + n));
  return t.toISOString().slice(0, 10);
}
function isDate_(d) { return typeof d === 'string' && /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(d) && addDays_(d, 0) === d; }

/** dates: every visit that counts. Says whether today is fine, when the next visit opens, and how long the run is. */
function eligibility_(dates, today, s) {
  var list = dates.filter(function (d) { return d <= today; }).sort();
  var out = { ok: true, why: '', next: null, last: null, visits: list.length, streak: 0 };
  if (!list.length) return out;
  out.last = list[list.length - 1];
  var count = 0, prev = null, rest = null, seen = {};
  list.forEach(function (d) {
    var m = monthIndex_(d);
    if (seen[m]) return;
    seen[m] = true;
    if (rest !== null && m < rest) return;                 // served during a break: it never makes the break longer
    if (rest !== null) { prev = null; rest = null; }
    count = prev !== null && m === prev + 1 ? count + 1 : 1;
    prev = m;
    if (s.streak.on && count >= s.streak.max) rest = m + s.streak.rest + 1;
  });
  var now = monthIndex_(today);
  if (rest !== null) out.streak = now < rest ? count : 0;
  else out.streak = now <= prev + 1 ? count : 0;
  var days = s.spacing.mode === 'days';
  var next = days ? addDays_(out.last, s.spacing.days) : monthStart_(monthIndex_(out.last) + 1);
  var why = days ? 'days' : 'month';
  if (rest !== null && monthStart_(rest) > next) { next = monthStart_(rest); why = 'rest'; }
  out.next = next;
  if (today < next) { out.ok = false; out.why = why; }
  return out;
}

function cleanItems_(items, s) {
  var out = {};
  s.items.forEach(function (k) {
    var n = Number(items && items[k.id]);
    if (Number.isInteger(n) && n > 0) out[k.id] = Math.min(n, 99);
  });
  return out;
}
function sumItems_(items) { return Object.keys(items).reduce(function (a, k) { return a + items[k]; }, 0); }
function overLimits_(items, s) {
  var out = [];
  s.items.forEach(function (k) {
    if (k.limit !== null && (items[k.id] || 0) > k.limit) out.push(k.name + ': ' + (items[k.id] - k.limit) + ' over');
  });
  if (s.totalLimit !== null && sumItems_(items) > s.totalLimit) out.push('Total: ' + (sumItems_(items) - s.totalLimit) + ' over');
  return out;
}
function wholeNumber_(v, lo, hi) {
  var n = Number(v);
  if (v === '' || v === null || !Number.isInteger(n) || n < lo || n > hi) throw apiError_('BAD_SETTINGS');
  return n;
}
function cleanHours_(x) {
  if (!x) return JSON.parse(JSON.stringify(DEFAULT_SETTINGS.hours));
  var days = Array.isArray(x.days) ? [0, 1, 2, 3, 4, 5, 6].filter(function (d) { return x.days.indexOf(d) >= 0; }) : [];
  var t = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!days.length || !t.test(x.open) || !t.test(x.close) || x.close <= x.open) throw apiError_('BAD_SETTINGS');
  return { days: days, open: x.open, close: x.close, minutes: wholeNumber_(x.minutes, 10, 240) };
}
function cleanSettings_(x) {
  if (!x || !x.spacing || !x.streak || !Array.isArray(x.items) || !x.items.length || x.items.length > 30) throw apiError_('BAD_SETTINGS');
  var ids = {};
  return {
    confirmed: true,
    spacing: { mode: x.spacing.mode === 'days' ? 'days' : 'month', days: wholeNumber_(x.spacing.days, 1, 365) },
    streak: { on: x.streak.on === true, max: wholeNumber_(x.streak.max, 1, 24), rest: wholeNumber_(x.streak.rest, 1, 24) },
    emptyCounts: x.emptyCounts === true,
    totalLimit: x.totalLimit === null ? null : wholeNumber_(x.totalLimit, 0, 999),
    hours: cleanHours_(x.hours),
    items: x.items.map(function (k) {
      var id = String(k.id || ''), name = cleanText_(k.name, 40);
      if (!/^[a-z0-9-]{1,40}$/.test(id) || ids[id] || !name) throw apiError_('BAD_SETTINGS');
      ids[id] = true;
      return { id: id, name: name, limit: k.limit === null ? null : wholeNumber_(k.limit, 0, 99) };
    }),
  };
}

/* ---------- finding the same person ---------- */
function norm_(s) { return String(s || '').normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); }
function near_(a, b) {                                       // the same, or one typo apart
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 3 || Math.abs(a.length - b.length) > 1) return false;
  var i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1)) return true;
  return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
}
/** {sure: id|null, maybe: [ids]}. Sure only when the name AND birthday agree and nobody else fits. */
function matchPeople_(typed, people) {
  var f = norm_(typed.first), l = norm_(typed.last), sure = [], maybe = [];
  people.forEach(function (p) {
    var pf = norm_(p.first), pl = norm_(p.last), bd = !!typed.bday && p.bday === typed.bday, score = 0;
    if (pf === f && pl === l) { if (bd) sure.push(p.id); score = bd ? 6 : p.bday ? 2 : 4; }
    else if (near_(pf, f) && near_(pl, l)) score = bd ? 5 : 1;
    else if (bd && (pf === f || pl === l)) score = 3;
    if (score) maybe.push({ id: p.id, score: score });
  });
  maybe.sort(function (a, b) { return b.score - a.score; });
  return { sure: sure.length === 1 ? sure[0] : null, maybe: maybe.slice(0, 5).map(function (m) { return m.id; }) };
}
