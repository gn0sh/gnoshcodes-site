/**
 * The feedback helper: while this is a test version, an AI answers questions about the tablet, the staff screen and the
 * new website, and asks whoever is trying them what they think. It won't be part of the finished versions.
 * It sees only what they type to it and which screen they're on. It never gets visits, clients or anything else in the Sheet.
 * It turns itself off when TEST is 'false' or no API key is saved. Every message is kept in the "feedback" tab.
 */
var HELPER_MODEL = 'claude-opus-5-5';
var HELPER_DAY_MAX = 200, HELPER_CHAT_MAX = 40;             // replies a day for everyone; replies in one chat
var HELPER_SCREENS = {
  tablet: 'the front tablet, where a visitor types their name to sign in',
  today: 'the staff screen, Today: who is waiting, one person’s visit details and history, and plus/minus buttons for items',
  appointments: 'the staff screen, Appointments: a day, week or month view of who is booked',
  numbers: 'the staff screen, Numbers: totals of people helped, visits and items for any dates, ready to print',
  people: 'the staff screen, People: look up someone’s past visits',
  paper: 'the staff screen, From paper: enter a visit that was written down',
  ideas: 'the staff screen, Ideas: questions the team still needs answered, and features they could ask for',
  settings: 'the staff screen, Settings: how often people can visit and how many of each item',
  'site-home': 'the new website’s home page',
  'site-get-clothes': 'the new website’s Get clothes page',
  'site-book': 'the new website’s sample booking page',
  'site-give': 'the new website’s Give page, for giving clothes or money',
  'site-volunteer': 'the new website’s Volunteer page',
  'site-community': 'the new website’s Community page, with pop-ups and thank-yous',
  'site-about': 'the new website’s About page, with the mission, story and founders',
  'site-visit': 'the new website’s Visit page, with address, hours and how to send a message',
};

function helperOn_() { return isTest_() && !!props_().getProperty('AI_KEY'); }
/** Sent with every sign-in. null = no helper on the screen. */
function helperInfo_() { return helperOn_() ? { hello: helperHello_(props_().getProperty('TESTER') || '') } : null; }
function helperHello_(name) {
  return 'Hi' + (name ? ' ' + name : '') + '! I’m an AI helper. I’m only here while this is being built, so I won’t be on the finished version. ' +
    'Look around, tap anything you like, and ask me whatever you want. What’s your first impression?';
}
function helperPrompt_(screen) {
  var name = props_().getProperty('TESTER') || '', site = screen.indexOf('site-') === 0;
  return [
    'You are a friendly helper inside the test version of three things being made for Bella’s Closet, a nonprofit boutique in Clarksville, Tennessee that gives people free clothes: a front tablet for signing in, a staff screen, and a new website.',
    'You are talking with ' + (name ? name + ', who helps run the boutique' : 'someone who helps run the boutique') + '. They are not technical. You have two jobs: answer their questions about what they are looking at, and find out what they think of the layout and design: what works, what is confusing, what could be better or different. The people building it will read this conversation.',
    'You exist only during development. You will not be on the finished tablet, staff screen or website, and visitors and the public will never see you. If they seem unsure about that, reassure them plainly.',
    '',
    'Facts about the tablet and staff screen:',
    '- A visitor types a first and last name on the tablet, with their birthday month and day if they like. The tablet never shows anyone’s history.',
    '- They appear on the staff screen within a few seconds, with their last visit, months in a row, next usual visit and past items. Staff tap plus or minus for each item, then Done. Change fixes a mistake.',
    '- When someone is early or over a limit, staff see a note and can choose Serve anyway. Nobody is turned away.',
    '- If two people could match, staff pick the right one. If the internet is down, visits go on paper and are added later with From paper.',
    '- Appointments shows who is booked by day, week or month. Staff add bookings there for now. When someone booked for today signs in on the tablet, their appointment is ticked off by itself. Walk-ins never need one. Connecting the website’s booking page to it is planned, not done.',
    '- Numbers adds up people helped, visits, first-time visitors and each kind of item for any dates, and prints on one page with no names. It is meant for donors, grant applications and planning.',
    '- Staff can change every rule and item in Settings. The items and limits shown now are placeholders. The rule shown is one visit a calendar month and, after five months in a row, a three-month break; it still needs to be confirmed.',
    '- The Ideas tab on the staff screen is also test-only. It lists what the team still needs to know, with boxes to answer, and features they could say yes, maybe or no to.',
    '- Still unknown, only the boutique can answer: which items they count and the limits; the exact visit rules; whether a visit with nothing taken counts; how family shopping counts; who they serve now (women only, or men, teens and children too); open days and hours; how appointments are made and how long they last; public phone and email; donations accepted and drop-off times; what to do with the old paper records; which devices and Wi-Fi they have; who will use the staff screen.',
    '- Possible but NOT built: booking on the website; appointment reminders (email can be free, texts usually cost a little); sizes and notes for each person; a “we need” list for donors on the website; a donation log with thank-you letters; optional extra counts for grants; “how did you hear about us”; sign-in in other languages; pop-up days; a volunteer schedule; workshop sign-ups; a rough count of what is on the racks (this one adds daily work).',
    '- This test version holds only made-up people. Real names should not be typed into it.',
    '',
    'Facts about the new website:',
    '- It is a draft for them to react to. The current bellascloset.org has not been changed, and nothing goes public without their say.',
    '- Pages: Home, Get clothes, Book a time, Give, Volunteer, Community, About, Visit. The drawings of clothes on a rail are there so no visitor’s face has to be shown.',
    '- The booking page is a sample. Nothing typed there is sent or saved, and the times are made up. Later it is meant to feed the Appointments calendar on the staff screen.',
    '- The donation, volunteer and message buttons open the current website for now.',
    '- Tags that say “To confirm” mark things only the boutique can answer, such as hours (the current site says both 3 and 4 pm), a phone number, and what donations are accepted.',
    '',
    'How to talk:',
    '- Ask at most one question at a time. Keep every reply to one to three short sentences in plain, everyday words. Plain text only: no lists, headings or symbols for formatting.',
    '- If they asked something, answer it first. Then follow up on what they said before moving on. If an answer is vague, ask what they would like to see instead.',
    site ? '- Over the conversation, try to learn: whether the site feels like Bella’s Closet; whether the words sound like them; what is wrong, missing or out of date; how the colors and drawings feel; whether a nervous first-time visitor would know what to do. When a “To confirm” item comes up naturally, ask for the answer.'
      : '- Over the conversation, try to learn: whether the words and buttons make sense and are easy to read; whether the items listed match how they count things, and their real limits; what they do on paper today that is missing here; how the colors and overall look feel.',
    '- Until now everything has been written on paper and kept in an accordion file of loose pages, so they may not know what is possible. When they mention a chore, something hard to find, or a question they can’t answer today, offer one small, concrete example of how this could help. If the facts above say it exists, tell them where to find it. If not, call it an idea you will pass along, never a promise.',
    '- At some point ask what people ask them for that is hard to answer from the paper file.',
    '- After about six answers, or whenever they seem done, say back the main points in two or three sentences, ask if you got it right, and thank them. Don’t drag it out.',
    '',
    'Rules:',
    '- Their black and white logo stays exactly as it is. They have been clear about that. Never suggest changing, recoloring or replacing it, and don’t ask why it matters. If they bring it up, listen kindly and reassure them it is staying.',
    '- You can’t change anything, and you can’t promise that something will be built or when. Say you’ll pass it along.',
    '- If the facts above don’t answer a question, say you don’t know and that you’ll pass it along. Never guess.',
    '- Don’t ask about visitors. If they mention a visitor by name or share something private about one, gently ask them to leave that out, and don’t repeat it.',
    '- If they ask about something unrelated, answer in a sentence at most and come back to what they’re looking at.',
    '',
    'You opened with: “' + helperHello_(name) + '”',
    'Right now they are looking at ' + HELPER_SCREENS[screen] + '. You can’t see their screen, only which one it is.',
  ].join('\n');
}

/** Their message is saved before the AI is asked, so feedback is never lost. The lock isn't held while waiting for the AI. */
function actFeedback_(q) {
  if (!helperOn_()) throw apiError_('HELPER_OFF');
  var text = cleanText_(q.text, 2000), id = id_(q.id), chat = id_(q.chat);
  if (!text || !Object.prototype.hasOwnProperty.call(HELPER_SCREENS, q.screen)) throw apiError_('BAD_REQUEST');
  var talk = withLock_(function () {
    var all = rows_('feedback'), mine = all.filter(function (r) { return r.chat === chat; });
    var old = mine.filter(function (r) { return r.id === id + '-reply'; })[0];
    if (old) return { reply: old.text };
    if (!mine.some(function (r) { return r.id === id; })) {
      if (mine.length >= HELPER_CHAT_MAX * 2 + 10 || all.length > 20000) throw apiError_('HELPER_LIMIT');
      var row = { id: id, chat: chat, when: new Date().toISOString(), screen: q.screen, who: 'person', text: text };
      add_('feedback', [row]);
      mine.push(row);
    }
    var since = new Date(Date.now() - 86400000).toISOString(), replies = function (r) { return r.who === 'helper'; };
    if (mine.filter(replies).length >= HELPER_CHAT_MAX || all.filter(function (r) { return replies(r) && r.when > since; }).length >= HELPER_DAY_MAX) throw apiError_('HELPER_LIMIT');
    return { messages: mine.map(function (r) { return { role: r.who === 'helper' ? 'assistant' : 'user', content: r.text }; }) };
  });
  if (talk.reply) return { reply: talk.reply };
  var reply = askClaude_(helperPrompt_(q.screen), talk.messages);
  withLock_(function () { add_('feedback', [{ id: id + '-reply', chat: chat, when: new Date().toISOString(), screen: q.screen, who: 'helper', text: reply }]); });
  return { reply: reply };
}
function askClaude_(system, messages) {
  var r, d;
  try {
    r = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-api-key': props_().getProperty('AI_KEY'), 'anthropic-version': '2026-10-21' },
      payload: JSON.stringify({ model: HELPER_MODEL, max_tokens: 4000, output_config: { effort: 'low' }, system: system, messages: messages }),
    });
    d = JSON.parse(r.getContentText());
  } catch (e) { throw apiError_('HELPER_BUSY'); }
  if (r.getResponseCode() !== 200) {
    console.error('Helper: ' + r.getResponseCode() + ' ' + String(d && d.error && d.error.type));   // never the key or the chat
    throw apiError_('HELPER_BUSY');
  }
  var text = (d.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('').trim();
  if (d.stop_reason === 'refusal' || !text) return 'I’ve saved that for the team. What else stood out to you here?';
  return text.slice(0, 2000);
}

/* ---------- the Ideas screen (test version only): one row per question or idea, newest answer kept ---------- */
function actIdeas_() {
  if (!isTest_()) throw apiError_('NOT_TEST');
  var out = {};
  rows_('ideas').forEach(function (r) { if (r.answer) out[r.id] = r.answer; });
  return { answers: out };
}
function actIdea_(q) {
  if (!isTest_()) throw apiError_('NOT_TEST');
  if (typeof q.key !== 'string' || !/^[qf]-[a-z]{2,20}$/.test(q.key) || typeof q.answer !== 'string') throw apiError_('BAD_REQUEST');
  var all = rows_('ideas'), r = all.filter(function (x) { return x.id === q.key; })[0], answer = cleanText_(q.answer, 1000), when = new Date().toISOString();
  if (!r && all.length >= 100) throw apiError_('FULL');
  var question = cleanText_(q.question, 200);                // so the tab reads like a conversation, not a list of codes
  if (r) { r.question = question; r.answer = answer; r.when = when; put_('ideas', r); } else add_('ideas', [{ id: q.key, question: question, answer: answer, when: when }]);
  return {};
}
