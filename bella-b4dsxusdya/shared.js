// Shared by the tablet and the staff screen. Text is only ever added as text, never as HTML.
'use strict';

/** h('button', {class: 'x', onclick: fn}, 'text', child, ...) makes an element. */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
const $ = (id) => document.getElementById(id);

function newId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const OFFLINE = 'OFFLINE';
function makeApi(role, store) {
  const key = 'checkin-' + role;
  const api = {
    get signedIn() { return !!store.getItem(key); },
    get helper() { return JSON.parse(store.getItem(key + '-helper') || 'null'); },
    signOut() { store.removeItem(key); },
    async call(action, data) {
      const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 20000);
      let res;
      try {
        // text/plain keeps this a "simple" request, which is the only kind Google's web apps accept.
        const r = await fetch(window.CHECKIN_API, {
          method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, signal: stop.signal,
          credentials: 'omit', referrerPolicy: 'no-referrer',
          body: JSON.stringify({ ...data, action, token: store.getItem(key) || undefined }),
        });
        res = await r.json();
      } catch (e) {
        throw Object.assign(new Error('No connection right now.'), { code: OFFLINE });
      } finally { clearTimeout(timer); }
      if (!res.ok) {
        if (res.error.code === 'SIGN_IN') api.signOut();
        throw Object.assign(new Error(res.error.message), { code: res.error.code });
      }
      return res.data;
    },
    async login(code) {
      const d = await api.call('login', { role, code });
      store.setItem(key, d.token);
      store.setItem(key + '-helper', JSON.stringify(d.helper || null));
      return d;
    },
  };
  return api;
}

/** The code screen, the same on both. */
function codeScreen(api, title, hint, done) {
  const box = h('input', { id: 'code', type: 'password', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', required: true });
  const msg = h('p', { class: 'problem', role: 'alert' });
  const go = h('button', { class: 'main', type: 'submit' }, 'Open');
  return h('form', {
    class: 'code', onsubmit: async (e) => {
      e.preventDefault();
      go.disabled = true; msg.textContent = '';
      try { const d = await api.login(box.value); done(d); } catch (x) { msg.textContent = x.message; box.select(); }
      go.disabled = false;
    },
  }, logo(), h('h1', {}, title), h('p', { class: 'soft' }, hint), h('label', { for: 'code' }, 'Code'), box, msg, go);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function birthday(md) { return md ? MONTHS[Number(md.slice(0, 2)) - 1] + ' ' + Number(md.slice(3)) : ''; }
function niceDate(d, year) {
  return new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', ...(year ? { year: 'numeric' } : {}) });
}
/** Two pickers, month and day. .value is 'MM-DD' or ''. */
function birthdayPicker(prefix, start) {
  const days = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const m = h('select', { id: prefix + '-month' }, h('option', { value: '' }, 'Month'), MONTHS.map((n, i) => h('option', { value: String(i + 1).padStart(2, '0') }, n)));
  const d = h('select', { id: prefix + '-day' });
  const fill = () => {
    const keep = d.value, n = m.value ? days[Number(m.value) - 1] : 31;
    d.replaceChildren(h('option', { value: '' }, 'Day'), ...Array.from({ length: n }, (_, i) => h('option', { value: String(i + 1).padStart(2, '0') }, String(i + 1))));
    d.value = Number(keep) <= n ? keep : '';
  };
  m.addEventListener('change', fill);
  fill();
  if (start) { m.value = start.slice(0, 2); fill(); d.value = start.slice(3); }
  return { month: m, day: d, get value() { return m.value && d.value ? m.value + '-' + d.value : ''; }, get half() { return !m.value !== !d.value; } };
}
