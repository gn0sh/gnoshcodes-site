// The Ideas screen, TEST VERSION ONLY: what the team still needs to know, and things this could do. Loaded before staff.js.
'use strict';
const QUESTIONS = [
  ['items', 'Which items do you count, and what’s the limit for each?', 'The ones on the screen now are our guesses.'],
  ['often', 'How often can someone come?', 'We set it to once a month, with a three-month break after five months in a row. Is that right?'],
  ['empty', 'If someone looks but takes nothing, does it count as their visit?', 'Right now it doesn’t.'],
  ['family', 'When someone shops for their children or family, whose visit is it?', 'It could count for one person, or each person could have their own.'],
  ['who', 'Who do you serve today?', 'Your website says women. Recent news stories mention men, teens and children too.'],
  ['hours', 'Which days and hours are you open?', 'Your website says until 3 on one page and until 4 on another.'],
  ['booking', 'How do people make appointments now, and how long is each one?', 'We guessed one hour.'],
  ['contact', 'What phone number and email should the website show?', 'Right now there isn’t one on it.'],
  ['donations', 'What donations do you take, and when can people drop them off?', 'Include anything you can’t take, too.'],
  ['records', 'What should happen to the records in your accordion file?', 'You could start fresh, add people as they come in, or add the last few months first.'],
  ['devices', 'What do you have at the shop: a tablet, a computer, Wi-Fi?', 'This needs a tablet for the front, something for staff, and internet.'],
  ['staff', 'Who will use the staff screen?', 'Everyone can share one code, or each person could have their own.'],
];
const FEATURES = [
  ['online', 'Booking on the website', 'People pick an open time online and it lands in your Appointments by itself.'],
  ['remind', 'Appointment reminders', 'A message the day before, so fewer people forget. Email can be free. Text messages usually cost a little.'],
  ['sizes', 'Sizes and notes for each person', 'Remember someone’s sizes and what they’re looking for, so you can set things aside.'],
  ['needs', 'A “we need” list', 'Type “winter coats, size 2X” once and it shows on your website for donors.'],
  ['donors', 'Donation log and thank-yous', 'Write down who gave what, then print a thank-you letter.'],
  ['grants', 'Extra counts for grants', 'Optional questions, such as zip code or military family. Always fine to skip, and reported only as totals.'],
  ['heard', 'How did you hear about us?', 'One optional question at sign-in, so you know what’s working.'],
  ['language', 'Sign-in in other languages', 'For example, a Spanish button on the front tablet.'],
  ['popup', 'Pop-up days', 'Take the tablet with the trailer and keep those visits together. It would need a phone’s internet.'],
  ['volunteers', 'Volunteer schedule', 'See who is helping on which day.'],
  ['workshops', 'Workshop sign-ups', 'A list for résumé, interview and finance workshops.'],
  ['stock', 'What’s on the racks', 'Keep a rough count of what you have. This is the one that adds daily work, so it may not be worth it.'],
];
const CHOICES = ['Yes please', 'Maybe', 'No thanks'];
let ideaAnswers = {};

function drawIdeas() {
  const body = h('div', {}, h('p', { class: 'empty' }, 'Opening…'));
  $('main').replaceChildren(h('div', { id: 'view', class: 'wide' }, h('h1', {}, 'Ideas'),
    h('p', { class: 'lead' }, 'This page is only here while we’re building. Answer whatever you like, in any order, and skip the rest. Everything saves for the team.'), body));
  send('ideas', {}).then((d) => { ideaAnswers = d.answers; if (view === 'ideas') body.replaceChildren(...ideaParts()); }).catch((e) => body.replaceChildren(h('p', { class: 'problem' }, e.message)));
}
function ideaParts() {
  const left = h('p', { class: 'soft', 'aria-live': 'polite' });
  const count = () => { const n = QUESTIONS.filter(([k]) => !ideaAnswers['q-' + k]).length; left.textContent = n ? n + ' of ' + QUESTIONS.length + ' still open' : 'All answered. Thank you!'; };
  count();
  return [h('h2', { class: 'span' }, 'What we still need from you'), left,
    h('div', { class: 'ideas' }, QUESTIONS.map(([k, q, why]) => answerBox('q-' + k, q, why, count))),
    h('h2', { class: 'span' }, 'Things it could do'), h('p', { class: 'soft' }, 'None of these are built yet. They’re all possible, and you don’t need any of them.'),
    h('div', { class: 'ideas' }, FEATURES.map(([k, name, what]) => choice('f-' + k, name, what))),
    h('h2', { class: 'span' }, 'Anything else?'), h('div', { class: 'ideas' }, answerBox('q-other', 'What takes too long, or is hard to find in the paper file?', 'Or anything you’ve ever wished it could do.', count))];
}
function answerBox(key, q, why, after) {
  const id = 'i-' + key, note = h('span', { class: 'soft', role: 'status' }, ideaAnswers[key] ? 'Saved' : '');
  const box = h('textarea', { id, rows: 2, maxlength: 1000, oninput: () => { save.hidden = false; note.textContent = ''; } }, ideaAnswers[key] || '');
  const save = h('button', { hidden: true, onclick: () => busy(save, null, async () => {
    const sent = box.value;
    await send('idea', { key, question: q, answer: sent });
    ideaAnswers[key] = sent.trim();
    if (box.value === sent) save.hidden = true;
    note.textContent = 'Saved'; after();
  }) }, 'Save');
  return h('div', { class: 'idea' }, h('label', { for: id }, q), h('p', { class: 'soft' }, why), box, h('div', { class: 'under' }, save, note));
}
function choice(key, name, what) {
  const group = h('div', { class: 'modes wrapping', role: 'group', 'aria-label': name });
  const paint = () => group.replaceChildren(...CHOICES.map((c) => h('button', { 'aria-pressed': String(ideaAnswers[key] === c), onclick: async () => {
    const was = ideaAnswers[key];
    ideaAnswers[key] = was === c ? '' : c;
    paint(); [...group.children].find((b) => b.textContent === c).focus();
    try { await send('idea', { key, question: name, answer: ideaAnswers[key] }); } catch (e) { ideaAnswers[key] = was; paint(); toast(e.message); }
  } }, c)));
  paint();
  return h('div', { class: 'idea' }, h('strong', {}, name), h('p', { class: 'soft' }, what), group);
}
