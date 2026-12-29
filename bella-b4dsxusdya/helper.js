// The feedback helper in the corner. Test version only: the server decides whether it appears at all.
'use strict';

/** where() returns the screen's name, such as 'tablet', 'today' or 'site-home'. */
function feedbackHelper(api, where) {
  const info = api.signedIn && api.helper;
  $('helper')?.remove();
  if (!info) return;
  // The conversation stays with this browser tab, so it carries on from page to page of the website.
  const KEY = 'helper-' + where().split('-')[0].replace(/^(today|appointments|people|paper|numbers|ideas|settings)$/, 'staff');
  const saved = JSON.parse(sessionStorage.getItem(KEY) || 'null') || { chat: newId(), lines: [['them', info.hello]], open: false, seen: false, pending: null };
  const keep = () => sessionStorage.setItem(KEY, JSON.stringify(saved));
  const log = h('div', { class: 'chat', role: 'log', 'aria-live': 'polite' });
  const box = h('textarea', { id: 'say', rows: 2, maxlength: 2000, placeholder: 'Type here…' });
  const sendBtn = h('button', { class: 'send', type: 'submit' }, 'Send');
  const bottom = () => { log.scrollTop = log.scrollHeight; };
  const draw = (who, text) => { const p = h('p', { class: who }, text); log.append(p); bottom(); return p; };
  const say = (who, text) => { saved.lines.push([who, text]); keep(); return draw(who, text); };
  const retry = (text) => { const p = draw('them', text); p.append(' ', h('button', { type: 'button', onclick: () => { p.remove(); deliver(); } }, 'Try again')); bottom(); };
  async function deliver() {
    sendBtn.disabled = true;
    const wait = draw('them waiting', 'Thinking…');
    try {
      const r = await api.call('feedback', { chat: saved.chat, ...saved.pending });
      saved.pending = null;
      wait.remove(); say('them', r.reply);
    } catch (e) {
      wait.remove();
      if (e.code === 'OFFLINE') retry('I couldn’t connect just now.');
      else if (e.code === 'HELPER_BUSY' || e.code === 'BUSY') retry(e.message);
      else { saved.pending = null; say('them', e.message); }
    }
    sendBtn.disabled = false;
    bottom();
  }
  const form = h('form', { onsubmit: (e) => {
    e.preventDefault();
    const text = box.value.trim();
    if (!text || sendBtn.disabled) return;
    saved.pending = { id: newId(), text, screen: where() };
    say('me', text);
    box.value = '';
    deliver();
  } }, h('label', { for: 'say', class: 'hide' }, 'Your message'), box, sendBtn);
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });

  const panel = h('section', { class: 'panel', 'aria-label': 'Feedback helper' },
    h('div', { class: 'head' }, h('strong', {}, 'Questions? Ideas?'), h('button', { type: 'button', onclick: () => { toggle(false); opener.focus(); } }, 'Close')),
    h('p', { class: 'about' }, 'An AI helper, here only while this is being built. It won’t be on the finished version. What you type goes to Claude, an AI service, and to the team, so please leave out visitors’ names.'), log, form);
  const opener = h('button', { class: 'opener', type: 'button', onclick: () => { toggle(true); box.focus(); } }, 'Questions? Ideas?');
  function toggle(open) { panel.hidden = !open; opener.hidden = open; saved.open = open; saved.seen = true; keep(); if (open) bottom(); }
  panel.hidden = !saved.open; opener.hidden = saved.open;
  document.body.append(h('aside', { id: 'helper' }, panel, opener));
  saved.lines.forEach(([who, text]) => draw(who, text));
  if (saved.pending) retry('Your last message may not have gone through.');
  // Speaks up once by itself, after a little time to look around, unless the person is busy typing.
  setTimeout(function nudge() {
    if (!panel.isConnected || saved.seen) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) { setTimeout(nudge, 5000); return; }
    toggle(true);
  }, 20000);
}

/** The boutique's own logo, untouched. Shows the name in type until the file is there. */
function logo() {
  return h('img', { class: 'logo', src: new URL('logo.png', document.querySelector('script[src$="helper.js"]').src).href, alt: 'Bella’s Closet', onerror: (e) => e.target.replaceWith(h('span', { class: 'brand' }, 'Bella’s Closet')) });
}
