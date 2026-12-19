// The Appointments screen: day, week and month. Loaded before staff.js and uses its helpers.
'use strict';
const cal = { mode: 'week', day: null, list: [], rev: null, form: null, turn: 0 };
const utc = (d) => new Date(d + 'T12:00:00Z');
const plusDays = (d, n) => { const t = utc(d); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const weekday = (d) => utc(d).getUTCDay();
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const niceTime = (t) => { const hr = Number(t.slice(0, 2)); return (hr % 12 || 12) + ':' + t.slice(3) + (hr < 12 ? ' am' : ' pm'); };
const minutesOf = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const timeAt = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

function calRange() {
  const d = cal.day;
  if (cal.mode === 'day') return [d, d];
  if (cal.mode === 'week') { const a = plusDays(d, -weekday(d)); return [a, plusDays(a, 6)]; }
  const first = d.slice(0, 8) + '01', a = plusDays(first, -weekday(first)), last = plusDays(plusDays(first, 31).slice(0, 8) + '01', -1);
  return [a, plusDays(last, 6 - weekday(last))];
}
function calTitle() {
  const [a, b] = calRange();
  if (cal.mode === 'day') return DAYS[weekday(a)] + ', ' + niceDate(a);
  if (cal.mode === 'week') return niceDate(a) + ' to ' + niceDate(b);
  return MONTHS[Number(cal.day.slice(5, 7)) - 1] + ' ' + cal.day.slice(0, 4);
}
function move(by) {
  if (cal.mode === 'month') { const m = plusDays(cal.day.slice(0, 8) + '01', by > 0 ? 31 : -1); cal.day = m.slice(0, 8) + '01'; } else cal.day = plusDays(cal.day, by * (cal.mode === 'week' ? 7 : 1));
  cal.list = [];
  drawCal(); loadCal();
}
async function loadCal() {
  const [from, to] = calRange(), mine = ++cal.turn;
  try {
    const d = await send('appts', { from, to });
    if (mine !== cal.turn || view !== 'appointments') return;
    cal.list = d.list; cal.rev = d.rev; cal.problem = '';
  } catch (e) { if (mine !== cal.turn || view !== 'appointments') return; cal.problem = e.message; }
  drawCal();
}
function drawAppointments() {
  cal.day = cal.day || board.day;
  cal.form = null;
  $('main').replaceChildren(h('div', { id: 'view', class: 'split calendar' }, h('section', { id: 'cal', 'aria-label': 'Appointments' }), h('section', { id: 'panel', 'aria-label': 'Appointment' })));
  drawCal(); drawForm(); loadCal();
}
function drawCal() {
  const pick = (m) => h('button', { 'aria-pressed': String(cal.mode === m), onclick: () => { cal.mode = m; cal.list = []; drawCal(); loadCal(); } }, m[0].toUpperCase() + m.slice(1));
  $('cal').replaceChildren(
    h('div', { class: 'calbar' }, h('div', { class: 'modes', role: 'group', 'aria-label': 'Show' }, ['day', 'week', 'month'].map(pick)),
      h('div', { class: 'modes' }, h('button', { 'aria-label': 'Earlier', onclick: () => move(-1) }, '‹'),
        h('button', { onclick: () => { cal.day = board.day; cal.list = []; drawCal(); loadCal(); } }, 'Today'), h('button', { 'aria-label': 'Later', onclick: () => move(1) }, '›'))),
    h('h1', { 'aria-live': 'polite' }, calTitle()),
    cal.problem && h('p', { class: 'problem' }, cal.problem),
    cal.mode === 'day' ? dayView(cal.day) : cal.mode === 'week' ? weekView() : monthView());
}
const on = (d) => cal.list.filter((a) => a.date === d);
function apptButton(a) {
  return h('button', { class: 'appt ' + a.status, 'data-appt': a.id, 'aria-pressed': String(cal.form?.id === a.id), onclick: () => openForm(a) },
    h('strong', {}, niceTime(a.time)), ' ' + fullName(a),
    a.status !== 'booked' && h('small', {}, a.status === 'arrived' ? 'Arrived' : 'Didn’t come'),
    a.note && h('small', {}, a.note), a.early && h('small', { class: 'early' }, 'Earlier than usual'));
}
function dayView(d) {
  const s = board.settings.hours, open = s.days.includes(weekday(d)), list = on(d), rows = [], step = s.minutes;
  const add = (t) => h('button', { class: 'free', 'aria-label': 'Add an appointment at ' + niceTime(t), onclick: () => openForm({ date: d, time: t }) }, 'Add');
  if (!open) return h('div', {}, h('p', { class: 'soft' }, 'The shop is usually closed on ' + DAYS[weekday(d)] + 's.'), list.length ? list.map(apptButton) : null, d >= board.day && h('button', { onclick: () => openForm({ date: d, time: s.open }) }, 'Add an appointment'));
  const start = minutesOf(s.open), end = minutesOf(s.close);
  const before = list.filter((a) => minutesOf(a.time) < start), after = list.filter((a) => minutesOf(a.time) >= end);
  const row = (label, items, t) => h('div', { class: 'slot' }, h('span', { class: 'when' }, label), h('div', { class: 'what' }, items.map(apptButton), t && d >= board.day && add(t)));
  if (before.length) rows.push(row('Early', before));
  for (let m = start; m < end; m += step) rows.push(row(niceTime(timeAt(m)), list.filter((a) => minutesOf(a.time) >= m && minutesOf(a.time) < m + step), timeAt(m)));
  if (after.length) rows.push(row('Later', after));
  return h('div', {}, rows);
}
function weekView() {
  const [a] = calRange(), s = board.settings.hours;
  const days = Array.from({ length: 7 }, (_, i) => plusDays(a, i)).filter((d) => s.days.includes(weekday(d)) || on(d).length);
  return h('div', { class: 'week' }, days.map((d) => h('div', { class: d === board.day ? 'day now' : 'day' },
    h('h2', {}, h('button', { class: 'link', onclick: () => { cal.day = d; cal.mode = 'day'; drawCal(); loadCal(); } }, DAYS[weekday(d)] + ' ' + Number(d.slice(8)))),
    on(d).length ? on(d).map(apptButton) : h('p', { class: 'soft' }, 'Nothing booked'),
    d >= board.day && h('button', { class: 'free', 'aria-label': 'Add an appointment on ' + DAYS[weekday(d)], onclick: () => openForm({ date: d, time: s.open }) }, 'Add'))));
}
function monthView() {
  const [a, b] = calRange(), month = cal.day.slice(0, 7), cells = [];
  for (let d = a; d <= b; d = plusDays(d, 1)) {
    const n = on(d), day = d;
    cells.push(h('button', { class: 'cell' + (d.slice(0, 7) !== month ? ' out' : '') + (d === board.day ? ' now' : '') + (board.settings.hours.days.includes(weekday(d)) ? '' : ' shut'),
      'data-day': d, 'aria-label': DAYS[weekday(d)] + ', ' + niceDate(d) + ', ' + plural(n.length, 'appointment', 'appointments'), onclick: () => { cal.day = day; cal.mode = 'day'; drawCal(); loadCal(); } },
      h('span', { class: 'num' }, String(Number(d.slice(8)))), n.length > 0 && h('span', { class: 'count' }, String(n.length)),
      h('span', { class: 'names' }, n.slice(0, 3).map((x) => h('small', {}, niceTime(x.time).replace(':00', '') + ' ' + x.first)), n.length > 3 && h('small', {}, (n.length - 3) + ' more'))));
  }
  return h('div', { class: 'month' }, DAYS.map((d) => h('span', { class: 'dow', 'aria-hidden': 'true' }, d.slice(0, 3))), cells);
}

/* ---------- one appointment ---------- */
function openForm(a) {
  cal.form = { isNew: !a.id, id: newId(), first: '', last: '', phone: '', note: '', client: '', status: 'booked', ...a };
  drawCal(); drawForm();
  if (matchMedia('(max-width: 859px)').matches) $('panel').scrollIntoView();
}
function closeForm() { cal.form = null; if (view === 'appointments') { drawForm(); drawCal(); } }
function drawForm() {
  const f = cal.form;
  if (!f) return $('panel').replaceChildren(h('h1', {}, 'Appointments'), h('p', { class: 'soft' }, 'Tap one to change it, or add a new one. Walk-ins don’t need an appointment.'),
    h('button', { class: 'main', onclick: () => openForm({ date: cal.day < board.day ? board.day : cal.day, time: board.settings.hours.open }) }, 'New appointment'));
  if (f.status !== 'booked') return $('panel').replaceChildren(h('h1', {}, fullName(f)), h('p', {}, niceDate(f.date, true) + ' at ' + niceTime(f.time)),
    h('p', { class: 'advice ok' }, h('strong', {}, f.status === 'arrived' ? 'Arrived' : 'Didn’t come'), f.note || ''),
    h('div', { class: 'actions' }, f.status === 'missed' && h('button', { onclick: (e) => busy(e.currentTarget, null, () => setAppt(f, 'booked', 'Put back.')) }, 'Put it back'), h('button', { onclick: closeForm }, 'Close')));
  const msg = h('p', { class: 'problem', role: 'alert' }), who = h('div', {}), heads = h('div', {});
  const text = (id, label, key, max, type) => { const i = h('input', { id, type: type || 'text', maxlength: max, autocomplete: 'off', spellcheck: 'false', value: f[key], oninput: () => { f[key] = i.value; } }); return h('div', { class: 'field' }, h('label', { for: id }, label), i); };
  const date = h('input', { id: 'a-date', type: 'date', min: f.date < board.day ? f.date : board.day, value: f.date, oninput: () => { f.date = date.value; warn(); } });
  const time = h('input', { id: 'a-time', type: 'time', step: 900, value: f.time, oninput: () => { f.time = time.value; warn(); } });
  const warn = () => {
    const same = cal.list.find((a) => a.id !== f.id && a.date === f.date && a.time === f.time && a.status === 'booked');
    const shut = f.date && !board.settings.hours.days.includes(weekday(f.date));
    heads.replaceChildren(...[
      same && 'Already booked then: ' + fullName(same) + '. You can still save this.',
      shut && 'The shop is usually closed on ' + DAYS[weekday(f.date)] + 's.',
      f.next && f.date && f.date < f.next && 'Their next usual visit is ' + niceDate(f.next, true) + '. You can still book them.',
    ].filter(Boolean).map((t) => h('p', { class: 'advice note' }, t)));
  };
  const drawWho = () => who.replaceChildren(f.client
    ? h('div', { class: 'top' }, h('div', {}, h('h2', {}, fullName(f)), h('p', { class: 'soft' }, 'On file')), h('button', { onclick: () => { f.client = ''; f.next = null; drawWho(); warn(); msg.textContent = ''; } }, 'Change'))
    : h('div', {}, h('div', { class: 'pair' }, text('a-first', 'First name', 'first', 40), text('a-last', 'Last name', 'last', 40)),
      h('details', {}, h('summary', {}, 'Look up someone on file'), finder((c) => { Object.assign(f, { client: c.id, first: c.first, last: c.last, phone: f.phone || c.phone, next: c.now.ok ? null : c.now.next }); msg.textContent = ''; drawWho(); warn(); }))));
  const save = h('button', { class: 'main', onclick: () => busy(save, msg, async () => {
    if (!f.client && (!f.first.trim() || !f.last.trim())) throw new Error('Please add the first and last name.');
    if (!f.date || !f.time) throw new Error('Please pick a day and a time.');
    await send('apptSave', { id: f.id, client: f.client, first: f.first, last: f.last, phone: f.phone, note: f.note, date: f.date, time: f.time });
    toast('Saved: ' + fullName(f) + ', ' + niceDate(f.date) + ' at ' + niceTime(f.time) + '.');
    cal.day = f.date; closeForm(); await loadCal();
  }) }, f.isNew ? 'Save appointment' : 'Save changes');
  let sure = false;
  const cancel = h('button', { onclick: () => {
    if (!sure) { sure = true; cancel.textContent = 'Tap again to cancel it'; setTimeout(() => { sure = false; cancel.textContent = 'Cancel appointment'; }, 5000); return; }
    busy(cancel, msg, () => setAppt(f, 'cancelled', 'Appointment cancelled.'));
  } }, 'Cancel appointment');
  drawWho(); warn();
  $('panel').replaceChildren(h('div', { class: 'top' }, h('h1', {}, f.isNew ? 'New appointment' : 'Appointment'), h('button', { onclick: closeForm }, 'Close')),
    who, h('div', { class: 'pair' }, h('div', { class: 'field' }, h('label', { for: 'a-date' }, 'Day'), date), h('div', { class: 'field' }, h('label', { for: 'a-time' }, 'Time'), time)),
    text('a-phone', 'Phone (optional)', 'phone', 20, 'tel'), text('a-note', 'Note (optional)', 'note', 200), heads, msg,
    h('div', { class: 'actions' }, save,
      !f.isNew && f.date === board.day && h('button', { onclick: (e) => busy(e.currentTarget, msg, async () => { await setAppt(f, 'arrived', fullName(f) + ' is on the waiting list.'); go('today'); }) }, 'They’re here'),
      !f.isNew && f.date <= board.day && h('button', { onclick: (e) => busy(e.currentTarget, msg, () => setAppt(f, 'missed', 'Marked as didn’t come.')) }, 'Didn’t come'),
      !f.isNew && cancel));
}
async function setAppt(f, to, said) {
  await send('apptStatus', { id: f.id, to });
  toast(said);
  closeForm();
  await refresh(true);
  if (view === 'appointments') await loadCal();
}
/** The short list on the Today screen. */
function expected() {
  const list = board.appts || [];
  return [h('h2', {}, 'Expected today', list.length > 0 && ' (' + list.length + ')'),
    list.length ? h('ul', { class: 'rows' }, list.map((a) => h('li', { class: 'row' }, h('span', { class: 'who' }, niceTime(a.time) + '  ' + fullName(a), a.note && h('small', {}, a.note)),
      h('button', { 'aria-label': fullName(a) + ' is here', onclick: (e) => busy(e.currentTarget, null, async () => { await send('apptStatus', { id: a.id, to: 'arrived' }); await refresh(true); }) }, 'They’re here'))))
      : h('p', { class: 'empty' }, 'No more appointments today.')];
}
