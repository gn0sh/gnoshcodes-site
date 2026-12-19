/**
 * Boutique check-in: the small program behind the tablet and the staff screen. It lives inside one Google Sheet.
 * Two codes, two jobs: the TABLET code can only add a sign-in. It can't read anything. The STAFF code can do the rest.
 * Every answer is JSON: {ok: true, data} or {ok: false, error: {code, message}}.
 */
var TABS = {
  people: ['id', 'first', 'last', 'bday', 'phone', 'note', 'added'],
  visits: ['id', 'person', 'name', 'date', 'status', 'arrived', 'finished', 'items', 'total', 'reason', 'source', 'first', 'last', 'bday'],
  appointments: ['id', 'person', 'first', 'last', 'phone', 'date', 'time', 'status', 'note', 'visit', 'source', 'made'],
  ideas: ['id', 'question', 'answer', 'when'],
  feedback: ['id', 'chat', 'when', 'screen', 'who', 'text'],
};
var ERRORS = {
  BAD_REQUEST: 'Something in that request didn’t look right.',
  BAD_SETTINGS: 'Please check the numbers and names, then save again.',
  CLOSED: 'This isn’t set up yet. The codes need to be set in the Sheet.',
  WRONG_CODE: 'That code isn’t right.',
  LOCKED: 'Too many wrong codes. Please wait 15 minutes.',
  SIGN_IN: 'Please enter the code again.',
  NOT_FOUND: 'That record isn’t there any more.',
  ALREADY: 'Someone already finished that visit.',
  NEEDS_REASON: 'This visit is outside the usual limits. Choose “Serve anyway” to save it.',
  BUSY: 'Busy for a moment. Please try again.',
  FULL: 'Too many sign-ins today.',
  BAD_RANGE: 'Please pick a first and last day.',
  BAD_WHEN: 'Please pick a day from today on, and a time.',
  BAD_NAME: 'Please add the first and last name.',
  APPT_DONE: 'That appointment is already finished.',
  HELPER_OFF: 'The helper isn’t on right now.',
  HELPER_BUSY: 'I saved what you said, but I couldn’t answer just now.',
  HELPER_LIMIT: 'Thank you! That’s all I can take in for now. The team will read everything you said.',
  NOT_TEST: 'That only works in the test version.',
  INTERNAL: 'Something went wrong. Please try again.',
};
function apiError_(code) { var e = new Error(code); e.api = code; return e; }

function doGet() { return out_({ ok: true, data: { service: 'boutique-check-in' } }); }
function doPost(e) { return out_(handle_(e && e.postData && e.postData.contents)); }
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function handle_(body) {
  try {
    if (typeof body !== 'string' || body.length > 20000) throw apiError_('BAD_REQUEST');
    var q;
    try { q = JSON.parse(body); } catch (x) { throw apiError_('BAD_REQUEST'); }
    if (!q || typeof q.action !== 'string' || !Object.prototype.hasOwnProperty.call(ACTIONS, q.action)) throw apiError_('BAD_REQUEST');
    var a = ACTIONS[q.action];
    if (a.role) checkToken_(q.token, a.role === 'either' ? (/^tablet\./.test(q.token) ? 'tablet' : 'staff') : a.role);
    return { ok: true, data: a.lock ? withLock_(function () { return a.run(q); }) : a.run(q) };
  } catch (err) {
    var code = err && err.api ? err.api : 'INTERNAL';
    if (code === 'INTERNAL') console.error(String(err && err.stack || err).slice(0, 500));
    return { ok: false, error: { code: code, message: ERRORS[code] } };
  }
}
function withLock_(fn) {
  var l = LockService.getScriptLock();
  if (!l.tryLock(10000)) throw apiError_('BUSY');
  try { return fn(); } finally { SpreadsheetApp.flush(); l.releaseLock(); }
}

/* ---------- codes and sign-in ---------- */
function props_() { return PropertiesService.getScriptProperties(); }
function codeFor_(role) { return props_().getProperty(role === 'staff' ? 'CODE_STAFF' : 'CODE_TABLET'); }
function hex_(bytes) { return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); }
function hash_(s) { return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, props_().getProperty('SECRET') + '|' + s, Utilities.Charset.UTF_8)); }
function sign_(text, role) { return hex_(Utilities.computeHmacSha256Signature(text, props_().getProperty('SECRET') + '|' + codeFor_(role))); }
function same_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function actLogin_(q) {
  if ((q.role !== 'tablet' && q.role !== 'staff') || typeof q.code !== 'string' || q.code.length > 64) throw apiError_('BAD_REQUEST');
  var p = props_(), code = codeFor_(q.role);                 // kept as a salted hash, never as typed
  if (!code || !p.getProperty('SECRET')) throw apiError_('CLOSED');
  var now = Date.now(), key = 'FAILS_' + q.role;
  var fails = JSON.parse(p.getProperty(key) || '[]').filter(function (t) { return t > now - 900000; });
  if (fails.length >= 8) throw apiError_('LOCKED');
  if (!same_(hash_(q.code.trim()), code)) {
    fails.push(now);
    p.setProperty(key, JSON.stringify(fails));
    throw apiError_('WRONG_CODE');
  }
  p.deleteProperty(key);
  var body = q.role + '.' + (now + 12 * 3600000);
  return { token: body + '.' + sign_(body, q.role), test: isTest_(), helper: helperInfo_() };
}
function checkToken_(t, role) {
  var m = /^(tablet|staff)\.(\d{13})\.([0-9a-f]{64})$/.exec(typeof t === 'string' ? t : '');
  if (!m || m[1] !== role || !codeFor_(role) || !same_(sign_(m[1] + '.' + m[2], role), m[3]) || Number(m[2]) < Date.now()) throw apiError_('SIGN_IN');
}
function isTest_() { return props_().getProperty('TEST') !== 'false'; }

/* ---------- the Sheet ---------- */
function sheet_(tab) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), s = ss.getSheetByName(tab);
  if (!s) {                                                  // a tab added by a newer version makes itself
    if (!props_().getProperty('SECRET')) throw apiError_('CLOSED');
    s = ss.insertSheet(tab);
    s.getRange(1, 1, 1, TABS[tab].length).setValues([TABS[tab]]).setFontWeight('bold');
    s.setFrozenRows(1);
  }
  return s;
}
function safe_(v) {                                          // typed text can never turn into a formula
  v = v === null || v === undefined ? '' : String(v);
  return /^[=+\-@']/.test(v) ? "'" + v : v;
}
function rows_(tab) {
  var s = sheet_(tab), n = s.getLastRow() - 1, cols = TABS[tab];
  if (n < 1) return [];
  return s.getRange(2, 1, n, cols.length).getDisplayValues().map(function (r, i) {
    var o = { row: i + 2 };
    cols.forEach(function (c, j) { o[c] = r[j]; });
    return o;
  }).filter(function (o) { return o.id; });
}
function write_(tab, row, list) {
  var cols = TABS[tab], r = sheet_(tab).getRange(row, 1, list.length, cols.length);
  r.setNumberFormat('@');
  r.setValues(list.map(function (o) { return cols.map(function (c) { return safe_(o[c]); }); }));
  bump_();
}
function add_(tab, list) { if (list.length) write_(tab, sheet_(tab).getLastRow() + 1, list); }
function put_(tab, o) { write_(tab, o.row, [o]); }
function bump_() { props_().setProperty('REV', String(Date.now()) + Math.floor(Math.random() * 1000)); }
function settings_() {
  var t = props_().getProperty('SETTINGS');
  var d = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  if (!t) return d;
  var s = JSON.parse(t);
  if (!s.hours) s.hours = d.hours;                            // saved before appointments existed
  return s;
}
function today_() { return Utilities.formatDate(new Date(), 'America/Chicago', 'yyyy-MM-dd'); }
function cleanText_(v, max) {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}
function cleanBday_(v) { return typeof v === 'string' && /^\d{2}-\d{2}$/.test(v) && isDate_('2000-' + v) ? v : ''; }
function id_(v) {
  if (typeof v !== 'string' || !/^[a-z0-9-]{8,40}$/i.test(v)) throw apiError_('BAD_REQUEST');
  return v;
}
function byId_(list, id) {
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  throw apiError_('NOT_FOUND');
}
function itemsOf_(v) { try { return JSON.parse(v.items || '{}'); } catch (e) { return {}; } }

/* ---------- what the staff screen shows ---------- */
function counted_(visits, pid, s, skip) {
  return visits.filter(function (v) {
    return v.person === pid && v.status === 'done' && v.id !== skip && (s.emptyCounts || Number(v.total) > 0);
  }).map(function (v) { return v.date; });
}
function card_(p, visits, s, day, skip) {
  var dates = counted_(visits, p.id, s, skip);
  return {
    id: p.id, first: p.first, last: p.last, bday: p.bday, phone: p.phone, note: p.note,
    now: eligibility_(dates, day, s),
    after: eligibility_(dates.concat([day]), day, s).next,
    history: visits.filter(function (v) { return v.person === p.id && v.status === 'done' && v.id !== skip; })
      .sort(function (a, b) { return b.date < a.date ? -1 : b.date > a.date ? 1 : 0; }).slice(0, 12)
      .map(function (v) { return { id: v.id, date: v.date, items: itemsOf_(v), total: Number(v.total) || 0, reason: v.reason }; }),
  };
}
function actBoard_(q) {
  var rev = props_().getProperty('REV') || '0', day = today_();
  if (q.rev === rev && q.day === day) return { same: true };
  var people = rows_('people'), visits = rows_('visits'), s = settings_(), map = {};
  people.forEach(function (p) { map[p.id] = p; });
  var mine = visits.filter(function (v) { return v.date === day; });
  var appts = rows_('appointments').filter(function (a) { return a.date === day; });
  return {
    rev: rev, day: day, settings: s, test: isTest_(), clients: people.length,
    waiting: mine.filter(function (v) { return v.status === 'waiting'; }).map(function (v) {
      var m = v.person && map[v.person] ? { sure: v.person, maybe: [] } : matchPeople_(v, people);
      return {
        id: v.id, first: v.first, last: v.last, bday: v.bday, arrived: v.arrived,
        appt: appts.filter(function (a) { return a.visit === v.id; }).map(function (a) { return { time: a.time, note: a.note }; })[0] || null,
        client: m.sure ? card_(map[m.sure], visits, s, day, v.id) : null,
        maybe: m.sure ? [] : m.maybe.map(function (i) { return card_(map[i], visits, s, day, v.id); }),
      };
    }),
    done: mine.filter(function (v) { return v.status === 'done'; }).map(function (v) {
      return { id: v.id, name: v.name, finished: v.finished, total: Number(v.total) || 0, items: itemsOf_(v), reason: v.reason };
    }).sort(function (a, b) { return a.finished < b.finished ? 1 : -1; }),
    appts: appts.filter(function (a) { return a.status === 'booked'; }).sort(function (a, b) { return a.time < b.time ? -1 : 1; })
      .map(function (a) { return { id: a.id, time: a.time, first: a.first, last: a.last, note: a.note }; }),
  };
}

/* ---------- actions ---------- */
/** The tablet. The answer is always the same, so it never hints whether someone has been here before. */
function actCheckin_(q) {
  var first = cleanText_(q.first, 40), last = cleanText_(q.last, 40), id = id_(q.id), day = today_(), bday = cleanBday_(q.bday);
  if (!first || !last) throw apiError_('BAD_REQUEST');
  var visits = rows_('visits');
  if (visits.some(function (v) { return v.id === id; })) return {};
  var mine = visits.filter(function (v) { return v.date === day; });
  if (mine.length >= 500) throw apiError_('FULL');
  var twice = mine.some(function (v) {
    return v.status === 'waiting' && norm_(v.first) === norm_(first) && norm_(v.last) === norm_(last) && v.bday === bday;
  });
  if (!twice) {
    var v = { id: id, name: first + ' ' + last, date: day, status: 'waiting', arrived: new Date().toISOString(), source: 'tablet', first: first, last: last, bday: bday };
    add_('visits', [v]);
    linkAppt_(v);
  }
  return {};
}
function newPerson_(q) {
  var p = { id: Utilities.getUuid(), first: cleanText_(q.first, 40), last: cleanText_(q.last, 40), bday: cleanBday_(q.bday), phone: cleanText_(q.phone, 20), note: '', added: today_() };
  if (!p.first || !p.last) throw apiError_('BAD_REQUEST');
  add_('people', [p]);
  return p;
}
/** Staff: finish a visit. q.visit = someone who signed in; or q.id + q.date = a visit written on paper. q.client = an id, or 'new'. */
function actFinish_(q) {
  var s = settings_(), visits = rows_('visits'), people = rows_('people'), v = null, day = today_();
  if (q.visit) {
    v = byId_(visits, id_(q.visit));
    if (v.status !== 'waiting') throw apiError_('ALREADY');
    day = v.date;
  } else {
    id_(q.id);
    if (!isDate_(q.date) || q.date > day || q.date < addDays_(day, -400)) throw apiError_('BAD_REQUEST');
    day = q.date;
    if (visits.some(function (x) { return x.id === q.id; })) return {};
  }
  var p = q.client === 'new' ? null : byId_(people, id_(q.client)), items = cleanItems_(q.items, s), over = overLimits_(items, s);
  var ok = !p || eligibility_(counted_(visits, p.id, s, v && v.id), day, s).ok, unusual = !ok || over.length > 0;
  if (unusual && q.anyway !== true) throw apiError_('NEEDS_REASON');
  if (!p) p = newPerson_(v || q);
  else if (v && v.bday && !p.bday) { p.bday = v.bday; put_('people', p); }
  var reason = cleanText_(q.reason, 200);
  var rec = {
    person: p.id, name: p.first + ' ' + p.last, date: day, status: 'done', finished: new Date().toISOString(),
    items: JSON.stringify(items), total: sumItems_(items), reason: unusual ? 'Served anyway' + (reason ? ': ' + reason : '') : '',
  };
  if (v) {
    Object.keys(rec).forEach(function (k) { v[k] = rec[k]; });
    put_('visits', v);
  } else {
    rec.id = q.id; rec.source = 'paper'; rec.first = p.first; rec.last = p.last; rec.bday = p.bday;
    add_('visits', [rec]);
  }
  return { client: p.id };
}
/** 'left' = went home without shopping; 'waiting' = undo, today only. */
function actStatus_(q) {
  var v = byId_(rows_('visits'), id_(q.visit));
  if ((q.to !== 'left' && q.to !== 'waiting') || (q.to === 'waiting' && v.date !== today_())) throw apiError_('BAD_REQUEST');
  if (q.to === 'left' && v.status !== 'waiting') throw apiError_('ALREADY');
  v.status = q.to;
  put_('visits', v);
  return {};
}
function actSearch_(q) {
  var words = cleanText_(q.q, 60).split(' ').map(norm_).filter(Boolean);
  if (!words.length) return { clients: [] };
  var s = settings_(), visits = rows_('visits'), day = today_();
  var hits = rows_('people').filter(function (p) {
    var f = norm_(p.first), l = norm_(p.last);
    return words.every(function (w) { return f.indexOf(w) === 0 || l.indexOf(w) === 0; });
  });
  hits.sort(function (a, b) { return norm_(a.last + a.first) < norm_(b.last + b.first) ? -1 : 1; });
  return { more: hits.length > 25, clients: hits.slice(0, 25).map(function (p) { return card_(p, visits, s, day); }) };
}
function actSettings_(q) {
  var s = cleanSettings_(q.settings);
  props_().setProperty('SETTINGS', JSON.stringify(s));
  bump_();
  return { settings: s };
}
/** Totals for any stretch of time. Never any names. */
function actNumbers_(q) {
  if (!isDate_(q.from) || !isDate_(q.to) || q.to < q.from || q.to > addDays_(q.from, 3660)) throw apiError_('BAD_RANGE');
  var done = rows_('visits').filter(function (v) { return v.status === 'done'; }), first = {}, all = {}, months = {}, items = {}, total = 0, count = 0;
  done.forEach(function (v) { if (!first[v.person] || v.date < first[v.person]) first[v.person] = v.date; });
  done.forEach(function (v) {
    if (v.date < q.from || v.date > q.to) return;
    var m = months[v.date.slice(0, 7)] = months[v.date.slice(0, 7)] || { visits: 0, items: 0, who: {} }, it = itemsOf_(v), n = sumItems_(it);
    count++; total += n; all[v.person] = true;
    m.visits++; m.items += n; m.who[v.person] = true;
    Object.keys(it).forEach(function (k) { items[k] = (items[k] || 0) + it[k]; });
  });
  var who = Object.keys(all);
  return {
    from: q.from, to: q.to, visits: count, total: total, items: items, people: who.length,
    fresh: who.filter(function (p) { return first[p] >= q.from; }).length,
    months: Object.keys(months).sort().map(function (k) { return { month: k, visits: months[k].visits, people: Object.keys(months[k].who).length, items: months[k].items }; }),
  };
}
/** Test version only: throw everything away and start over with made-up people. */
function actDemo_() {
  if (!isTest_()) throw apiError_('NOT_TEST');
  ['people', 'visits', 'appointments'].forEach(function (t) {
    var s = sheet_(t), n = s.getLastRow() - 1;
    if (n > 0) s.getRange(2, 1, n, TABS[t].length).clearContent();
  });
  var d = demo_(today_());
  add_('people', d.people);
  add_('visits', d.visits);
  add_('appointments', demoAppts_(today_(), d.people, settings_()));
  bump_();
  return {};
}
/** Made-up people who show every situation, with dates worked out from today. */
function demo_(today) {
  var m = monthIndex_(today), P = [], V = [];
  function at(back, day) { return monthStart_(m - back).slice(0, 8) + ('0' + day).slice(-2); }
  function mk(first, last, bday, dates) {
    var id = Utilities.getUuid(), kinds = [{ tops: 3, bottoms: 2 }, { tops: 2, shoes: 1 }, { dress: 1, bag: 1 }, { jacket: 1, tops: 2, kids: 3 }, { bottoms: 1, shoes: 1, jacket: 1 }], start = P.length;
    P.push({ id: id, first: first, last: last, bday: bday, added: dates[0] });
    dates.forEach(function (d, i) {
      var it = kinds[(i + start) % 5];
      V.push({ id: Utilities.getUuid(), person: id, name: first + ' ' + last, date: d, status: 'done', items: JSON.stringify(it), total: sumItems_(it), source: 'demo', first: first, last: last, bday: bday });
    });
  }
  mk('Rosa', 'Sample', '03-14', [at(3, 9), at(1, 12)]);
  mk('Dana', 'Example', '07-22', [at(5, 6), at(4, 8), at(3, 5), at(2, 10), at(1, 7)]);
  mk('Grace', 'Testerly', '11-02', [at(4, 4), at(3, 11), at(2, 9), at(1, 3)]);
  mk('Marie', 'Pretend', '', [at(2, 18)]);
  mk('June', 'Madeup', '01-30', [at(0, 1)]);
  mk('June', 'Madeup', '09-12', [at(6, 20)]);
  // a quiet year of other made-up people, so the Numbers page has something to add up
  ['Ada', 'Bea', 'Cleo', 'Della', 'Etta', 'Fern', 'Gwen', 'Hope', 'Iris', 'Joy', 'Kit', 'Lena', 'Mabel', 'Nell', 'Olive', 'Pearl', 'Quinn', 'Ruth', 'Stella', 'Thea'].forEach(function (first, i) {
    var a = 1 + (i * 7) % 11, days = [at(a, 2 + i)];
    if (i % 3 === 0 && a > 3) days.push(at(a - 2, 3 + i));
    if (i % 4 === 0 && a > 5) days.push(at(a - 5, 4 + i));
    mk(first, ['Imaginary', 'Placeholder', 'Makebelieve'][i % 3], '', days);
  });
  return { people: P, visits: V };
}

var ACTIONS = {
  login: { run: actLogin_, lock: true },
  checkin: { role: 'tablet', run: actCheckin_, lock: true },
  board: { role: 'staff', run: actBoard_ },
  search: { role: 'staff', run: actSearch_ },
  numbers: { role: 'staff', run: actNumbers_ },
  finish: { role: 'staff', run: actFinish_, lock: true },
  status: { role: 'staff', run: actStatus_, lock: true },
  settings: { role: 'staff', run: actSettings_, lock: true },
  demo: { role: 'staff', run: actDemo_, lock: true },
  appts: { role: 'staff', run: function (q) { return actAppts_(q); } },
  apptSave: { role: 'staff', run: function (q) { return actApptSave_(q); }, lock: true },
  apptStatus: { role: 'staff', run: function (q) { return actApptStatus_(q); }, lock: true },
  ideas: { role: 'staff', run: function () { return actIdeas_(); } },
  idea: { role: 'staff', run: function (q) { return actIdea_(q); }, lock: true },
  feedback: { role: 'either', run: function (q) { return actFeedback_(q); } },   // in helper.gs, which loads later; takes its own short locks
};
