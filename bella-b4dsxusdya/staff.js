// The staff screen. It shows the usual limits as advice; the person at the desk always decides.
'use strict';
const POLL_MS = 4000;
const api = makeApi('staff', sessionStorage);
const VIEWS = { today: 'Today', appointments: 'Appointments', people: 'People', paper: 'From paper', numbers: 'Numbers', settings: 'Settings', ideas: 'Ideas' };
let board = null, view = 'today', open = null, pollTimer = null, polling = false, session = 0;
const drafts = new Map();                                    // what has been tapped so far, kept per visit

const fullName = (p) => p.first + ' ' + p.last;
const total = (c) => Object.values(c).reduce((a, n) => a + n, 0);
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const clock = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const itemName = (id) => board.settings.items.find((k) => k.id === id)?.name || 'Other';
const itemText = (items) => Object.entries(items).map(([k, n]) => itemName(k) + ' ' + n).join(', ') || 'Nothing taken';
function draft(id, start) {
  if (!drafts.has(id)) drafts.set(id, { client: null, items: {}, reason: '', force: false, ...start });
  return drafts.get(id);
}
let toastTimer;
function toast(text) { $('toast').textContent = text; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 5000); }

/* ---------- talking to the Sheet ---------- */
async function send(action, data) {
  try { const d = await api.call(action, data); $('offline').hidden = true; return d; } catch (e) {
    if (e.code === OFFLINE) $('offline').hidden = false;
    if (e.code === 'SIGN_IN') start();
    throw e;
  }
}
async function refresh(force) {
  const mine = session;
  if (polling && !force) return;
  polling = true;
  try {
    const d = await send('board', force || !board ? {} : { rev: board.rev, day: board.day });
    if (mine === session && !d.same) { board = d; $('test').hidden = !d.test; onBoard(); }
  } catch (e) { if (mine === session && !board && e.code !== 'SIGN_IN') $('main').replaceChildren(h('p', { class: 'empty' }, e.message)); } finally { polling = false; }
}
function poll() {
  clearTimeout(pollTimer);
  const mine = session;
  pollTimer = setTimeout(async () => { if (!document.hidden) await refresh(); if (mine === session && api.signedIn) poll(); }, POLL_MS);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && api.signedIn) refresh(); });

/** Runs a button's work once, shows a problem in plain words, and gives the button back. */
async function busy(btn, msg, work) {
  if (btn.disabled) return;
  btn.disabled = true;
  if (msg) msg.textContent = '';
  try { await work(); } catch (e) { if (msg) msg.textContent = e.message; else toast(e.message); } finally { btn.disabled = false; }
}

/* ---------- frame ---------- */
function start() {
  session++;
  clearTimeout(pollTimer);
  board = null; open = null; view = 'today'; Object.assign(cal, { day: null, list: [], rev: null, form: null }); drafts.clear(); polling = false;
  $('bar').hidden = !api.signedIn;
  $('offline').hidden = true;
  feedbackHelper(api, () => view);
  if (!api.signedIn) {
    $('main').replaceChildren(codeScreen(api, 'Check-in desk', 'Type the staff code to open this screen.', start));
    $('code').focus();
    return;
  }
  $('main').replaceChildren(h('p', { class: 'empty' }, 'Opening…'));
  refresh(true);
  poll();
}
$('lock').addEventListener('click', () => { api.signOut(); start(); });
function go(v) { view = v; open = null; draw(); window.scrollTo(0, 0); }
function drawNav() {
  $('nav').replaceChildren(...Object.entries(VIEWS).filter(([k]) => k !== 'ideas' || board.test).map(([k, name]) => h('button', { 'aria-current': view === k ? 'page' : null, onclick: () => go(k) },
    name, k === 'today' && board.waiting.length > 0 && h('span', { class: 'count' }, String(board.waiting.length)))));
}
function draw() {
  drawNav();
  if (view === 'today') drawToday();
  if (view === 'appointments') drawAppointments();
  if (view === 'ideas') drawIdeas();
  if (view === 'numbers') drawNumbers();
  if (view === 'people') drawPeople();
  if (view === 'paper') drawPaper();
  if (view === 'settings') drawSettings();
}
/** New information arrived. Only the Today list redraws, so typing elsewhere is never interrupted. */
function onBoard() {
  if (!$('nav').childElementCount || !$('view')) return draw();
  drawNav();
  if (view === 'appointments' && cal.rev !== board.rev) loadCal();      // the open form is left alone
  if (view !== 'today') return;
  drawList();
  if (open && !board.waiting.some((v) => v.id === open)) { open = null; drawPanel(); } else if (!open) drawPanel();
}

/* ---------- today ---------- */
function drawToday() {
  $('main').replaceChildren(h('div', { id: 'view', class: 'split' }, h('section', { id: 'list', 'aria-label': 'Today' }), h('section', { id: 'panel', 'aria-label': 'Visit' })));
  drawList();
  drawPanel();
}
function badge(v) {
  if (!v.client) return v.maybe.length ? h('span', { class: 'tag ask' }, 'Check who this is') : h('span', { class: 'tag new' }, 'New');
  return v.client.now.ok ? h('span', { class: 'tag ok' }, 'Ready') : h('span', { class: 'tag note' }, 'See note');
}
function drawList() {
  const w = board.waiting;
  $('list').replaceChildren(
    h('h1', {}, niceDate(board.day)),
    h('h2', {}, 'Waiting'),
    w.length ? h('ul', { class: 'rows' }, w.map((v) => h('li', {}, h('button', { class: 'row', 'data-visit': v.id, 'aria-pressed': String(open === v.id), onclick: () => choose(v.id) },
      h('span', { class: 'who' }, fullName(v), h('small', {}, (v.appt ? niceTime(v.appt.time) + ' appointment, ' : '') + 'signed in ' + clock(v.arrived))), badge(v))))) : h('p', { class: 'empty' }, 'Nobody is waiting. New sign-ins show up here by themselves.'),
    ...expected(),
    h('h2', {}, 'Finished today', board.done.length > 0 && ' (' + board.done.length + ')'),
    board.done.length ? h('ul', { class: 'rows' }, board.done.map((v) => h('li', { class: 'row done' },
      h('span', { class: 'who' }, v.name, h('small', {}, itemText(v.items)), v.reason && h('small', {}, v.reason)),
      h('button', { onclick: (e) => busy(e.currentTarget, null, () => change(v)), 'aria-label': 'Change the visit for ' + v.name }, 'Change')))) : h('p', { class: 'empty' }, 'No finished visits yet.'));
}
function choose(id) {
  open = id;
  drawList(); drawPanel();
  if (matchMedia('(max-width: 859px)').matches) $('panel').scrollIntoView();
}
async function change(v) {
  await send('status', { visit: v.id, to: 'waiting' });
  drafts.set(v.id, { client: null, items: { ...v.items }, reason: v.reason.replace(/^Served anyway(: )?/, ''), force: false });
  await refresh(true);
  choose(v.id);
}
function drawPanel() {
  const v = board.waiting.find((x) => x.id === open);
  if (!v) return $('panel').replaceChildren(h('p', { class: 'empty' }, board.waiting.length ? 'Tap a name to start.' : ''));
  const d = draft(v.id);
  const again = () => { if (open === v.id) drawPanel(); };
  const known = v.client || v.maybe.find((c) => c.id === d.client) || (d.other && d.other.id === d.client ? d.other : null);
  if (!known && d.client !== 'new' && (v.maybe.length || d.searching)) return $('panel').replaceChildren(whoIs(v, d, again));
  const isNew = !known;
  $('panel').replaceChildren(
    h('div', { class: 'top' }, h('div', {}, h('h1', {}, known ? fullName(known) : fullName(v)), h('p', { class: 'soft' }, birthday(known ? known.bday || v.bday : v.bday) || 'No birthday given')),
      !v.client && h('button', { onclick: () => { d.client = null; d.searching = true; again(); } }, 'Someone else?')),
    v.appt?.note && h('p', { class: 'advice' }, h('strong', {}, 'From their appointment'), v.appt.note),
    isNew ? h('p', { class: 'advice ok' }, h('strong', {}, 'First visit'), 'A record will be made when you press Done.') : advice(known.now),
    known && facts(known),
    itemEditor(d, {
      ok: isNew || known.now.ok, again,
      save: async (extra) => {
        await send('finish', { visit: v.id, client: known ? known.id : 'new', items: d.items, ...extra });
        drafts.delete(v.id); open = null;
        toast(fullName(v) + ' is all set.');
        await refresh(true);
      },
      also: h('button', { onclick: (e) => busy(e.currentTarget, null, async () => {
        await send('status', { visit: v.id, to: 'left' });
        drafts.delete(v.id); open = null;
        await refresh(true);
      }) }, 'Left without shopping'),
    }),
    known && history(known));
}
function whoIs(v, d, again) {
  const pick = (c) => { d.client = c === 'new' ? 'new' : c.id; d.other = c === 'new' ? null : c; d.force = false; again(); };
  return h('div', {}, h('h1', {}, fullName(v)), h('p', { class: 'soft' }, birthday(v.bday) || 'No birthday given'),
    v.maybe.length > 0 && h('h2', {}, 'Is this one of these people?'),
    v.maybe.length > 0 && peopleRows(v.maybe, pick),
    h('button', { class: 'wide', onclick: () => pick('new') }, 'No, this is someone new'),
    h('h2', {}, 'Or look them up'), finder(pick));
}
function advice(n) {
  if (n.ok) return h('p', { class: 'advice ok' }, h('strong', {}, 'Ready to shop'), n.last ? 'Last visit was ' + niceDate(n.last, true) + '.' : 'No earlier visits.');
  const when = niceDate(n.next, true), s = board.settings;
  const why = n.why === 'rest' ? 'Visited ' + s.streak.max + ' months in a row, so the usual break runs until ' + when + '.'
    : 'Last visit was ' + niceDate(n.last, true) + '. The next usual visit is ' + when + '.';
  return h('p', { class: 'advice note' }, h('strong', {}, 'Outside the usual schedule'), why + ' You can still serve them today.');
}
function facts(c) {
  const s = board.settings.streak, f = (k, v) => h('div', {}, h('dt', {}, k), h('dd', {}, v));
  return h('dl', { class: 'facts' }, f('Last visit', c.now.last ? niceDate(c.now.last) : 'None yet'),
    s.on && f('Months in a row', c.now.streak + ' of ' + s.max), f('If they shop today, next visit', c.after ? niceDate(c.after, true) : 'Any time'));
}
function history(c) {
  return h('div', {}, h('h2', {}, 'Past visits'), c.history.length ? h('ul', { class: 'past' }, c.history.map((v) => h('li', {}, h('strong', {}, niceDate(v.date, true)), ' ', itemText(v.items), v.reason && h('small', {}, v.reason))))
    : h('p', { class: 'soft' }, 'None yet.'));
}

/* ---------- items ---------- */
function itemEditor(d, o) {
  const s = board.settings, box = h('div', {}), msg = h('p', { class: 'problem', role: 'alert' });
  const reason = h('input', { id: 'reason', maxlength: 200, autocomplete: 'off', value: d.reason, oninput: () => { d.reason = reason.value; } });
  const ask = h('div', { class: 'field' }, h('label', { for: 'reason' }, 'Note ', h('span', { class: 'soft' }, '(optional)')), reason);
  const save = h('button', { class: 'main' });
  const sum = h('p', { class: 'sum', 'aria-live': 'polite' });
  const unusual = () => !o.ok || d.force || s.items.some((k) => k.limit !== null && (d.items[k.id] || 0) > k.limit) || (s.totalLimit !== null && total(d.items) > s.totalLimit);
  const update = () => {
    const n = total(d.items);
    sum.textContent = plural(n, 'item', 'items') + (s.totalLimit !== null ? ' of ' + s.totalLimit : '');
    sum.classList.toggle('over', s.totalLimit !== null && n > s.totalLimit);
    ask.hidden = !unusual();
    save.textContent = unusual() ? 'Serve anyway' : 'Done';
  };
  for (const k of s.items) {
    const num = h('output', {}), less = h('button', { 'aria-label': 'One less: ' + k.name }, '−'), more = h('button', { 'aria-label': 'One more: ' + k.name }, '+');
    const row = h('div', { class: 'item', 'data-item': k.id }, h('span', { class: 'who' }, k.name, h('small', {}, k.limit === null ? 'No limit' : 'Up to ' + k.limit)), less, num, more);
    const paint = () => {
      const n = d.items[k.id] || 0;
      num.textContent = n; less.disabled = n === 0; more.disabled = n >= 99;
      row.classList.toggle('over', k.limit !== null && n > k.limit);
    };
    const step = (by) => { d.items[k.id] = (d.items[k.id] || 0) + by; if (!d.items[k.id]) delete d.items[k.id]; paint(); update(); };
    less.addEventListener('click', () => step(-1));
    more.addEventListener('click', () => step(1));
    paint();
    box.append(row);
  }
  save.addEventListener('click', () => busy(save, msg, async () => {
    try { await o.save(unusual() ? { anyway: true, reason: d.reason } : {}); } catch (e) {
      if (e.code === 'NEEDS_REASON') { d.force = true; update(); }
      throw e;
    }
  }));
  update();
  return h('div', {}, h('h2', {}, 'What are they taking?'), box, sum, ask, msg, h('div', { class: 'actions' }, save, o.also));
}

/* ---------- people ---------- */
function peopleRows(list, pick) {
  return h('ul', { class: 'rows' }, list.map((c) => h('li', {}, h('button', { class: 'row', onclick: () => pick(c) },
    h('span', { class: 'who' }, fullName(c), h('small', {}, [birthday(c.bday) || 'No birthday on file', c.now.last ? 'last visit ' + niceDate(c.now.last, true) : 'no visits yet'].join(', ')))))));
}
function finder(pick) {
  const out = h('div', { 'aria-live': 'polite' });
  let wait, turn = 0;
  const box = h('input', { id: 'find', type: 'search', autocomplete: 'off', spellcheck: 'false', oninput: () => {
    clearTimeout(wait);
    const mine = ++turn;
    wait = setTimeout(async () => {
      if (!box.value.trim()) return out.replaceChildren();
      try {
        const r = await send('search', { q: box.value });
        if (mine !== turn) return;
        out.replaceChildren(r.clients.length ? peopleRows(r.clients, pick) : h('p', { class: 'empty' }, 'Nobody by that name.'), ...(r.more ? [h('p', { class: 'soft' }, 'Showing the first 25. Type more of the name.')] : []));
      } catch (e) { if (mine === turn) out.replaceChildren(h('p', { class: 'problem' }, e.message)); }
    }, 300);
  } });
  return h('div', {}, h('div', { class: 'field' }, h('label', { for: 'find' }, 'First or last name'), box), out);
}
function drawPeople() {
  const one = h('section', { id: 'panel', 'aria-label': 'Person' });
  $('main').replaceChildren(h('div', { id: 'view', class: 'split' }, h('section', {}, h('h1', {}, 'Find a person'),
    h('p', { class: 'soft' }, plural(board.clients, 'person', 'people') + ' on file'),
    finder((c) => {
      one.replaceChildren(h('div', { class: 'top' }, h('div', {}, h('h1', {}, fullName(c)), h('p', { class: 'soft' }, birthday(c.bday) || 'No birthday on file')),
        h('button', { onclick: () => { view = 'paper'; draw(); pickPaper(c); } }, 'Add a visit')), advice(c.now), facts(c), history(c));
      if (matchMedia('(max-width: 859px)').matches) one.scrollIntoView();
    })), one));
}

/* ---------- from paper ---------- */
let pickPaper = () => {};
function drawPaper() {
  const id = newId(), d = { items: {}, reason: '', force: false }, area = h('section', { id: 'panel', 'aria-label': 'Visit' });
  const date = h('input', { id: 'date', type: 'date', value: board.day, max: board.day });
  const finish = (who, name) => itemEditor(d, {
    ok: true,
    save: async (extra) => {
      const p = who();
      await send('finish', { id, date: date.value, items: d.items, ...p, ...extra });
      toast('Saved the visit for ' + name() + '.');
      await refresh(true);
      go('paper');
    },
  });
  const reset = () => { d.force = false; };
  pickPaper = (c) => { reset(); area.replaceChildren(h('h1', {}, fullName(c)), h('p', { class: 'soft' }, birthday(c.bday) || 'No birthday on file'), finish(() => ({ client: c.id }), () => fullName(c)), history(c)); };
  const someoneNew = () => {
    reset();
    const t = (i, label) => { const el = h('input', { id: i, maxlength: 40, autocomplete: 'off', autocapitalize: 'words', spellcheck: 'false' }); return [el, h('div', { class: 'field' }, h('label', { for: i }, label), el)]; };
    const [first, a] = t('new-first', 'First name'), [last, b] = t('new-last', 'Last name'), bd = birthdayPicker('new');
    area.replaceChildren(h('h1', {}, 'Someone new'), h('div', { class: 'pair' }, a, b),
      h('fieldset', {}, h('legend', {}, 'Birthday ', h('span', { class: 'soft' }, '(optional)')), h('div', { class: 'pair' },
        h('div', {}, h('label', { for: 'new-month', class: 'hide' }, 'Birthday month'), bd.month), h('div', {}, h('label', { for: 'new-day', class: 'hide' }, 'Birthday day'), bd.day))),
      finish(() => {
        if (!first.value.trim() || !last.value.trim()) throw new Error('Please add the first and last name.');
        if (bd.half) throw new Error('Please pick both the month and the day, or leave both blank.');
        return { client: 'new', first: first.value, last: last.value, bday: bd.value };
      }, () => fullName({ first: first.value.trim(), last: last.value.trim() })));
    first.focus();
  };
  $('main').replaceChildren(h('div', { id: 'view', class: 'split' }, h('section', {}, h('h1', {}, 'Add from paper'),
    h('p', { class: 'soft' }, 'For a visit that was written down, or when the tablet isn’t working.'),
    h('div', { class: 'field' }, h('label', { for: 'date' }, 'Date of the visit'), date),
    h('h2', {}, 'Who was it?'), finder((c) => pickPaper(c)), h('button', { class: 'wide', onclick: someoneNew }, 'Someone new')), area));
}

/* ---------- settings ---------- */
function drawSettings() {
  const s = JSON.parse(JSON.stringify(board.settings)), msg = h('p', { class: 'problem', role: 'alert' });
  const num = (id, value, set, blank) => h('input', { id, class: 'num', type: 'number', inputmode: 'numeric', min: 0, value: value ?? '', placeholder: blank || null,
    oninput: (e) => set(e.target.value === '' && blank ? null : e.target.value) });
  const row = (id, label, el) => h('div', { class: 'set' }, h('label', { for: id }, label), el);
  const check = (id, label, value, set) => h('label', { class: 'check' }, h('input', { id, type: 'checkbox', checked: value, onchange: (e) => set(e.target.checked) }), label);
  const items = h('div', {});
  const paint = () => items.replaceChildren(...s.items.map((k, i) => h('div', { class: 'set' },
    h('input', { value: k.name, maxlength: 40, 'aria-label': 'Item name', oninput: (e) => { k.name = e.target.value; } }),
    h('input', { class: 'num', type: 'number', inputmode: 'numeric', min: 0, value: k.limit ?? '', placeholder: 'No limit', 'aria-label': 'Limit for ' + (k.name || 'this item'), oninput: (e) => { k.limit = e.target.value === '' ? null : e.target.value; } }),
    h('button', { 'aria-label': 'Remove ' + (k.name || 'this item'), disabled: s.items.length === 1, onclick: () => { s.items.splice(i, 1); paint(); } }, 'Remove'))));
  paint();
  const mode = h('select', { id: 'mode', onchange: () => { s.spacing.mode = mode.value; days.hidden = mode.value !== 'days'; } }, h('option', { value: 'month' }, 'Once each calendar month'), h('option', { value: 'days' }, 'After a number of days'));
  mode.value = s.spacing.mode;
  const days = row('days', 'Days between visits', num('days', s.spacing.days, (v) => { s.spacing.days = v; }));
  days.hidden = s.spacing.mode !== 'days';
  const save = h('button', { class: 'main', onclick: () => busy(save, msg, async () => { await send('settings', { settings: s }); toast('Settings saved.'); await refresh(true); go('settings'); }) }, 'Save settings');
  $('main').replaceChildren(h('div', { id: 'view', class: 'narrow' }, h('h1', {}, 'Settings'),
    !s.confirmed && h('p', { class: 'advice note' }, h('strong', {}, 'These are example numbers'), 'Change them to match how the shop works, then save.'),
    h('h2', {}, 'How often'), row('mode', 'A usual visit', mode), days,
    check('streak', 'Take a break after several months in a row', s.streak.on, (v) => { s.streak.on = v; }),
    row('max', 'Months in a row', num('max', s.streak.max, (v) => { s.streak.max = v; })), row('rest', 'Months off', num('rest', s.streak.rest, (v) => { s.streak.rest = v; })),
    check('empty', 'Count a visit even when nothing was taken', s.emptyCounts, (v) => { s.emptyCounts = v; }),
    h('h2', {}, 'Open for appointments'),
    h('div', { class: 'days' }, DAYS.map((d, i) => check('day-' + i, d, s.hours.days.includes(i), (v) => { s.hours.days = v ? [...s.hours.days, i] : s.hours.days.filter((x) => x !== i); }))),
    row('open', 'From', h('input', { id: 'open', class: 'num', type: 'time', value: s.hours.open, oninput: (e) => { s.hours.open = e.target.value; } })),
    row('close', 'Until', h('input', { id: 'close', class: 'num', type: 'time', value: s.hours.close, oninput: (e) => { s.hours.close = e.target.value; } })),
    row('minutes', 'Minutes for each appointment', num('minutes', s.hours.minutes, (v) => { s.hours.minutes = v; })),
    h('h2', {}, 'Items per visit'), items,
    h('button', { onclick: () => { s.items.push({ id: 'k' + newId().slice(0, 10), name: '', limit: null }); paint(); items.lastElementChild.firstElementChild.focus(); } }, 'Add an item'),
    row('total', 'Limit for everything together', num('total', s.totalLimit, (v) => { s.totalLimit = v; }, 'No limit')),
    msg, h('div', { class: 'actions' }, save),
    board.test && h('div', { class: 'demo' }, h('h2', {}, 'Test version'), h('p', { class: 'soft' }, 'Clears everything here and brings back the made-up people.'), demoButton())));
}
function demoButton() {
  let sure = false;
  const b = h('button', { onclick: () => {
    if (!sure) { sure = true; b.textContent = 'Tap again to clear everything'; setTimeout(() => { sure = false; b.textContent = 'Start over'; }, 5000); return; }
    busy(b, null, async () => { await send('demo'); drafts.clear(); await refresh(true); toast('Started over with made-up people.'); go('today'); });
  } }, 'Start over');
  return b;
}
$('logo').replaceWith(logo());
start();
