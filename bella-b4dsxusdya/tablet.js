// The front tablet. It sends a name and gets nothing back, so it can't show anyone's history.
'use strict';
const IDLE_MS = 45000, THANKS_MS = 6000;
const api = makeApi('tablet', localStorage);
let timer = null;

function show(...kids) { clearTimeout(timer); $('main').replaceChildren(...kids); window.scrollTo(0, 0); }
function askCode() {
  show(codeScreen(api, 'Front tablet', 'Type the tablet code to start the day.', (d) => {
    localStorage.setItem('checkin-test', d.test ? '1' : '');
    welcome();
    feedbackHelper(api, () => 'tablet');
  }));
}
function welcome() {
  $('test').hidden = localStorage.getItem('checkin-test') !== '1';
  if (!api.signedIn) return askCode();
  const id = newId();                                        // kept for retries, so a double tap can't sign in twice
  const field = (name, label) => {
    const i = h('input', { id: name, maxlength: 40, autocomplete: 'off', autocorrect: 'off', autocapitalize: 'words', spellcheck: 'false' });
    return { i, el: h('div', { class: 'field' }, h('label', { for: name }, label), i) };
  };
  const first = field('first', 'First name'), last = field('last', 'Last name'), b = birthdayPicker('birthday');
  const msg = h('p', { class: 'problem', role: 'alert' });
  const go = h('button', { class: 'main big', type: 'submit' }, 'I’m here');
  const form = h('form', {
    class: 'signin', autocomplete: 'off', onsubmit: async (e) => {
      e.preventDefault();
      const empty = [first.i, last.i].find((x) => !x.value.trim());
      if (empty) { msg.textContent = 'Please add your first and last name.'; empty.focus(); return; }
      if (b.half) { msg.textContent = 'Please pick both the month and the day, or leave both blank.'; return; }
      clearTimeout(timer);
      go.disabled = true; go.textContent = 'One moment…'; msg.textContent = '';
      try {
        await api.call('checkin', { id, first: first.i.value, last: last.i.value, bday: b.value });
        thanks();
      } catch (x) {
        msg.textContent = 'That didn’t go through. Please try again, or tell the person at the desk.';
        go.disabled = false; go.textContent = 'I’m here';
        timer = setTimeout(welcome, IDLE_MS);
        if (x.code === 'SIGN_IN') { clearTimeout(timer); timer = setTimeout(welcome, THANKS_MS); }
      }
    },
  },
  logo(),
  h('h1', {}, 'Welcome! We’re glad you’re here.'),
  h('p', { class: 'lead' }, 'Please sign in and someone will be right with you.'),
  h('div', { class: 'pair' }, first.el, last.el),
  h('fieldset', {}, h('legend', {}, 'Birthday ', h('span', { class: 'soft' }, '(month and day only, if you’d like)')),
    h('div', { class: 'pair' },
      h('div', {}, h('label', { for: 'birthday-month', class: 'hide' }, 'Birthday month'), b.month),
      h('div', {}, h('label', { for: 'birthday-day', class: 'hide' }, 'Birthday day'), b.day))),
  msg, go);
  // A half-typed name never stays on screen for the next person.
  const touch = () => { if (go.disabled) return; clearTimeout(timer); timer = setTimeout(welcome, IDLE_MS); };
  form.addEventListener('input', touch);
  form.addEventListener('pointerdown', touch);
  show(form);
}
function thanks() {
  show(h('div', { class: 'thanks', role: 'status' }, logo(), h('h1', {}, 'Thank you!'), h('p', { class: 'lead' }, 'You’re signed in. Someone will be right with you.'),
    h('button', { onclick: welcome }, 'Next person')));
  timer = setTimeout(welcome, THANKS_MS);
}
welcome();
feedbackHelper(api, () => 'tablet');
