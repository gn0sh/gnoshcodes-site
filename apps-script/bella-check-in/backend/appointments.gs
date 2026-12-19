/**
 * Appointments. Staff add them for now; bookings from the website can later be written to the same tab.
 * Walk-ins never need one. Nothing here ever blocks a booking: double bookings and early visits are only pointed out.
 */
var APPT_STATUS = ['booked', 'arrived', 'cancelled', 'missed'];
function cleanTime_(t) { return typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : ''; }

/** Appointments between two days, with a heads-up when the visit would be earlier than usual for that person. */
function actAppts_(q) {
  if (!isDate_(q.from) || !isDate_(q.to) || q.to < q.from || q.to > addDays_(q.from, 45)) throw apiError_('BAD_REQUEST');
  var s = settings_(), visits = rows_('visits');
  return {
    rev: props_().getProperty('REV') || '0',
    list: rows_('appointments').filter(function (a) { return a.date >= q.from && a.date <= q.to && a.status !== 'cancelled'; })
      .sort(function (a, b) { return a.date + a.time < b.date + b.time ? -1 : 1; })
      .map(function (a) {
        var e = a.person && a.status === 'booked' ? eligibility_(counted_(visits, a.person, s, a.visit), a.date, s) : null;
        return { id: a.id, date: a.date, time: a.time, first: a.first, last: a.last, phone: a.phone, note: a.note, status: a.status, client: a.person, early: e && !e.ok ? e.next : null };
      }),
  };
}
/** Adds an appointment, or changes one that hasn't happened yet. q.client = someone on file, or blank. */
function actApptSave_(q) {
  var id = id_(q.id), today = today_(), all = rows_('appointments'), old = all.filter(function (a) { return a.id === id; })[0];
  if (old && old.status !== 'booked') throw apiError_('APPT_DONE');
  if (!isDate_(q.date) || !cleanTime_(q.time) || q.date > addDays_(today, 400) || (q.date < today && !(old && old.date === q.date))) throw apiError_('BAD_WHEN');
  if (!old && all.filter(function (a) { return a.date === q.date && a.status !== 'cancelled'; }).length >= 100) throw apiError_('FULL');
  var p = q.client ? byId_(rows_('people'), id_(q.client)) : null;
  var a = old || { id: id, status: 'booked', source: 'staff', made: new Date().toISOString() };
  a.person = p ? p.id : '';
  a.first = p ? p.first : cleanText_(q.first, 40);
  a.last = p ? p.last : cleanText_(q.last, 40);
  a.phone = cleanText_(q.phone, 20);
  a.note = cleanText_(q.note, 200);
  a.date = q.date;
  a.time = q.time;
  if (!a.first || !a.last) throw apiError_('BAD_NAME');
  if (old) put_('appointments', a); else add_('appointments', [a]);
  return {};
}
/** 'arrived' puts them on today's waiting list without the tablet. */
function actApptStatus_(q) {
  var a = byId_(rows_('appointments'), id_(q.id)), today = today_();
  if (APPT_STATUS.indexOf(q.to) < 0) throw apiError_('BAD_REQUEST');
  if (a.status === q.to) return {};
  if (a.status === 'arrived') throw apiError_('APPT_DONE');
  if (q.to === 'arrived') {
    if (a.date !== today) throw apiError_('BAD_REQUEST');
    a.visit = Utilities.getUuid();
    add_('visits', [{ id: a.visit, person: a.person, name: a.first + ' ' + a.last, date: today, status: 'waiting', arrived: new Date().toISOString(), source: 'appointment', first: a.first, last: a.last, bday: '' }]);
  }
  if (q.to === 'missed' && a.date > today) throw apiError_('BAD_REQUEST');
  a.status = q.to;
  put_('appointments', a);
  return {};
}
/** Someone signed in on the tablet: if that name is expected today, tick the appointment off. The tablet isn't told. */
function linkAppt_(visit) {
  var a = rows_('appointments').filter(function (x) {
    return x.date === visit.date && x.status === 'booked' && norm_(x.first) === norm_(visit.first) && norm_(x.last) === norm_(visit.last);
  }).sort(function (x, y) { return x.time < y.time ? -1 : 1; })[0];
  if (!a) return;
  a.status = 'arrived';
  a.visit = visit.id;
  put_('appointments', a);
}
/** Made-up appointments around today, on the days the shop is open. */
function demoAppts_(today, people, s) {
  var out = [], used = {};
  function day(n) {                                          // the nth open day, counting today
    for (var i = 0, d = today, k = 0; i < 60; i++, d = addDays_(d, 1)) {
      if (s.hours.days.indexOf(new Date(d + 'T12:00:00Z').getUTCDay()) >= 0 && k++ === n) return d;
    }
    return today;
  }
  function mk(d, time, first, last, note) {
    var p = people.filter(function (x) { return x.first === first && x.last === last && !used[x.id]; })[0];
    if (p) used[p.id] = true;
    out.push({ id: Utilities.getUuid(), person: p ? p.id : '', first: first, last: last, phone: '', date: d, time: time, status: 'booked', note: note || '', source: 'demo', made: new Date().toISOString() });
  }
  mk(today, '10:00', 'Rosa', 'Sample');
  mk(today, '13:00', 'Nora', 'Invented', 'Job interview on Friday');
  mk(day(1), '09:00', 'Grace', 'Testerly');
  mk(day(1), '11:00', 'Opal', 'Notreal', 'Needs a coat');
  mk(day(2), '10:00', 'Marie', 'Pretend');
  mk(day(4), '14:00', 'Dana', 'Example');
  mk(day(7), '09:00', 'Ivy', 'Fictional');
  return out;
}
