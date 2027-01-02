/**
 * The owner's side of AI ideas, from the Sheet menu (§18.6), on the pattern of the PIN dialog (pin.gs). Two boxes:
 * - "Print desk > AI ideas: key, and who can use them": the box calls saveAiKey(key) or setAiIdeas(who) through google.script.run.
 *   Saving a key opens nothing to visitors; that is its own button.
 * - "Print desk > AI ideas: draw me a test": the box calls makeTestTicket(which), which makes a real ticket for the owner.
 * saveAiKey is the only code that writes AI_KEY. All of it is for OWNER_EMAIL only. The functions are public because google.script.run can only
 * call public functions; none is a doPost action. In the anonymous web app the active user is empty, so they refuse there. The key is never
 * logged, returned, printed or put in the Sheet.
 */

const AI_KEY_MAX = 300;

const AI_KEY_MESSAGES = {
  NOT_OWNER: 'Only the owner of this desk can change this. Open the Sheet signed in as the owner.',
  MISSING: 'Please paste the key.',
  ODD: "That doesn't look like a key: it should be one long line without spaces. Nothing was saved.",
  BUSY: 'The desk is busy. Please try again in a moment.',
  NO_KEY: 'There is no key yet. Paste one first.',
  CHOOSE: 'Please use one of the buttons. Nothing was changed.',
};

/** First line of the key box, by proofsMode_(). */
const AI_IDEAS_NOW = {
  none: 'Right now: off. No key is saved, and visitors see nothing about ideas.',
  test: 'Right now: only you. Visitors see nothing about ideas. To try it, close this box and click Print desk > AI ideas: draw me a test.',
  everyone: 'Right now: open to everyone. The form offers AI ideas to anyone who has the PIN.',
  off: 'Right now: off. Your key is kept, but nothing is drawn, not even a test.',
};

const AI_KEY_SAVED = {
  test: 'Key saved. Only you can use it so far. Next: close this box and click Print desk > AI ideas: draw me a test.',
  everyone: 'Key saved. AI ideas stay open to everyone.',
  off: 'Key saved. AI ideas are still off. Choose below who can use them.',
};

/** The ready-made requests of "draw me a test": one of each kind, and in the first the letters that most often go wrong. */
const PROOF_TESTS = {
  sticker: {
    button: "A sticker that says Mom's Café & Books",
    kind: 'other',
    title: "Sticker: Mom's Café & Books",
    size: 'about 3 inches wide',
    notes: 'Goes on: a laptop\nA round coffee shop sticker: a steaming cup on a small stack of books. It says "Mom\'s Café & Books".',
  },
  vinyl: {
    button: 'A vinyl decal of a kayak',
    kind: 'other',
    title: 'Vinyl decal: Kayak on a lake',
    size: 'about 5 inches wide',
    notes: 'Goes on: a car window\nOne person in a kayak, two waves below and a few pine trees behind. One color, no words.',
  },
  print: {
    button: 'A sketch of a 3D printed octopus key hook',
    kind: 'new print',
    title: 'Octopus key hook',
    size: 'about 6 inches wide',
    notes: 'A wall hook for keys in the shape of a friendly octopus. Four of its arms curl up to hold the keys.',
  },
};

/** deskOwnerCheck_ (pin.gs) decides; only the words differ. */
function aiKeyOwnerCheck_() {
  const no = deskOwnerCheck_();
  return no === PIN_MESSAGES.NOT_OWNER ? AI_KEY_MESSAGES.NOT_OWNER : no;
}

// ---------------------------------------------------------------------------------------------- the key, and who can use it

/** "Print desk > AI ideas: key, and who can use them". */
function changeAiKey() {
  const ui = SpreadsheetApp.getUi();
  const owner = aiKeyOwnerCheck_();
  if (owner) {
    ui.alert('Print desk', owner, ui.ButtonSet.OK);
    return;
  }
  const html = HtmlService.createHtmlOutput(aiKeyDialogHtml_(proofsMode_()))
    .setWidth(480)
    .setHeight(520);
  ui.showModalDialog(html, 'AI ideas: key, and who can use them');
}

/**
 * Called by the box. Returns {ok, message, state}; neither text contains the key. Saving also adds the proof columns and tab. Who can use
 * ideas stays as it was, which after the first key is nobody but the owner.
 */
function saveAiKey(key) {
  const owner = aiKeyOwnerCheck_();
  if (owner) return { ok: false, message: owner };
  const k = typeof key === 'string' ? key.trim() : '';
  if (!k) return { ok: false, message: AI_KEY_MESSAGES.MISSING };
  if (k.length < 20 || k.length > AI_KEY_MAX || !/^[\x21-\x7E]+$/.test(k)) return { ok: false, message: AI_KEY_MESSAGES.ODD };
  const changes = [];
  try {
    withScriptLock_(function () {
      ensureProofs_(SpreadsheetApp.getActiveSpreadsheet(), changes);
      setProp_(PROP.AI_KEY, k);
    });
  } catch (err) {
    if (isDeskError_(err) && err.deskCode === 'BUSY') return { ok: false, message: AI_KEY_MESSAGES.BUSY };
    throw err;
  }
  logEvent_({ level: 'info', action: 'proofs', code: 'AI_KEY_SET', detail: changes.join('; ') });
  const who = proofsMode_();
  return { ok: true, message: AI_KEY_SAVED[who], state: AI_IDEAS_NOW[who] };
}

/** Called by the box: 'test' (only the owner), 'everyone' or 'off'. Off keeps the key, and sets still being drawn go to Brian on the next tick. */
function setAiIdeas(who) {
  const owner = aiKeyOwnerCheck_();
  if (owner) return { ok: false, message: owner };
  if (['test', 'everyone', 'off'].indexOf(who) < 0) return { ok: false, message: AI_KEY_MESSAGES.CHOOSE };
  if (proofsMode_() === 'none') return { ok: false, message: AI_KEY_MESSAGES.NO_KEY };
  setProp_(PROP.PROOFS_OPEN, who);
  logEvent_({ level: 'info', action: 'proofs', code: 'PROOFS_' + who.toUpperCase() });
  const message = {
    test: 'Done. Only you can use AI ideas now. Drawings that visitors already asked for are still finished.',
    everyone:
      'Done. AI ideas are open to everyone who has the PIN. At most ' + proofSetLimit_('LIMIT_PROOF_SETS_PER_DAY') + ' sets of drawings a day and ' +
      proofSetLimit_('LIMIT_PROOF_SETS_PER_MONTH') + ' a month.',
    off: 'Done. AI ideas are off. Drawings that were still on their way come to you instead.',
  }[who];
  return { ok: true, message: message, state: AI_IDEAS_NOW[who] };
}

// ---------------------------------------------------------------------------------------------- draw me a test

/** "Print desk > AI ideas: draw me a test". */
function drawTestIdeas() {
  const ui = SpreadsheetApp.getUi();
  const no = aiKeyOwnerCheck_() || testBlocked_();
  if (no) {
    ui.alert('AI ideas', no, ui.ButtonSet.OK);
    return;
  }
  ui.showModalDialog(HtmlService.createHtmlOutput(testDialogHtml_()).setWidth(480).setHeight(430), 'AI ideas: draw me a test');
}

/** Why no test can be drawn right now, in plain words, or ''. */
function testBlocked_() {
  const box = 'Print desk > AI ideas: key, and who can use them';
  const who = proofsMode_();
  if (who === 'none') return 'There is no key yet. Click ' + box + ', and save a key first.';
  if (who === 'off') return 'AI ideas are switched off. Click ' + box + ', then the button "Only me, for tests".';
  if (!deskOpenSetting_()) return 'The desk is closed, so nothing would be drawn. Set DESK_OPEN in Script properties to true first.';
  if (!proofsReady_()) return 'Part of the Sheet is missing. Click Print desk > Set up the desk, then try again.';
  const full = proofSetsFull_();
  if (full === 'month') return 'All ' + proofSetLimit_('LIMIT_PROOF_SETS_PER_MONTH') + ' sets of drawings for this month are used up.';
  if (full) return 'All ' + proofSetLimit_('LIMIT_PROOF_SETS_PER_DAY') + ' sets of drawings for today are used up. Try again tomorrow.';
  return '';
}

/**
 * Called by the box: a real ticket for OWNER_EMAIL from one of PROOF_TESTS, made and worked on like any other. It skips only the rule of one
 * ticket per address a day, and counts toward the day's tickets and sets. Returns {ok, message}.
 */
function makeTestTicket(which) {
  const owner = aiKeyOwnerCheck_();
  if (owner) return { ok: false, message: owner };
  if (typeof which !== 'string' || !Object.prototype.hasOwnProperty.call(PROOF_TESTS, which)) return { ok: false, message: AI_KEY_MESSAGES.CHOOSE };
  const no = testBlocked_();
  if (no) return { ok: false, message: no };
  const test = PROOF_TESTS[which];
  const r = cleanRequest_({
    kind: test.kind, title: test.title, size: test.size, notes: test.notes, colors: ['any'], quantity: 1, name: 'My own test', email: getProp_(PROP.OWNER_EMAIL),
  });
  let made;
  try {
    made = withScriptLock_(function () {
      return newTicket_(r, OWN_TEST_SID + randomHex_(32), [], true, true);
    });
  } catch (err) {
    if (isDeskError_(err) && err.deskCode === 'BUSY') return { ok: false, message: AI_KEY_MESSAGES.BUSY };
    if (isDeskError_(err) && err.deskCode === 'RATE_LIMITED') return { ok: false, message: 'The desk has had all the requests it takes today. Try again tomorrow.' };
    throw err;
  }
  finishTicket_(made, r.title, []);
  return {
    ok: true,
    message:
      'Done: test ticket #' + made.n + '. You get two emails: one now, with a link to its page, and one when the three drawings are ready. ' +
      'That usually takes less than an hour, at most a day.',
  };
}

// ---------------------------------------------------------------------------------------------- the boxes

function aiKeyDialogHtml_(who) {
  return aiBoxHtml_([
    '<p id="state">' + escapeHtml_(AI_IDEAS_NOW[who]) + '</p>',
    '<form id="f" autocomplete="off" novalidate>',
    '<label for="key">The key</label>',
    '<input id="key" name="key" type="password" maxlength="' + AI_KEY_MAX + '" autocomplete="off" spellcheck="false" required>',
    '<ul>',
    '<li>Make it in the Claude Console, in a workspace just for the desk, with a monthly limit.</li>',
    '<li>Paste it only here. Never in a chat, a cell or an email.</li>',
    '</ul>',
    '<div><button id="save" class="main" type="submit">Save key</button></div>',
    '</form>',
    '<div id="who"' + (who === 'none' ? ' hidden' : '') + '>',
    '<h2>Who can use AI ideas?</h2>',
    '<div><button type="button" data-run="setAiIdeas" data-value="test">Only me, for tests</button>',
    '<button type="button" data-run="setAiIdeas" data-value="everyone">Open to everyone</button>',
    '<button type="button" data-run="setAiIdeas" data-value="off">Switch off</button></div>',
    '</div>',
  ]);
}

function testDialogHtml_() {
  const left = proofSetLimit_('LIMIT_PROOF_SETS_PER_DAY') - (Number(dayCounters_().proofSets) || 0);
  return aiBoxHtml_(
    [
      '<p>This makes a real ticket for you, and the AI draws three ideas for it. Visitors never see it.</p>',
      '<p>Each test uses one set of drawings. Left for today: ' + left + '.</p>',
      '<h2>What should it draw?</h2>',
    ].concat(
      Object.keys(PROOF_TESTS).map(function (k) {
        return '<p><button type="button" data-run="makeTestTicket" data-value="' + k + '">' + escapeHtml_(PROOF_TESTS[k].button) + '</button></p>';
      }),
    ),
  );
}

/** Both boxes: no external resources, inline CSS and JS, every server text escaped. A button with data-run calls that function with data-value. */
function aiBoxHtml_(parts) {
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_top">',
    '<style>',
    'body{font:14px/1.45 Arial,sans-serif;margin:0;padding:4px 2px;color:#202124}',
    'p{margin:0 0 10px}ul{margin:10px 0 12px;padding-left:20px}h2{font-size:15px;margin:18px 0 8px}',
    '#state{font-weight:bold}label{display:block;font-weight:bold;margin:14px 0 4px}',
    'input{box-sizing:border-box;width:100%;padding:8px;font-size:15px;border:1px solid #80868b;border-radius:4px}',
    'input:focus{outline:2px solid #1a73e8;outline-offset:1px}',
    'button{font-size:14px;padding:8px 16px;margin:0 8px 8px 0;border-radius:4px;cursor:pointer;background:#fff;color:#1a73e8;border:1px solid #dadce0}',
    '.main{background:#1a73e8;color:#fff;border-color:#1a73e8}button[disabled]{opacity:.6;cursor:default}',
    '#msg{min-height:1.4em;margin:12px 0;font-weight:bold}#msg.ok{color:#137333}#msg.bad{color:#c5221f}',
    '</style></head><body>',
  ]
    .concat(parts, [
      '<p id="msg" role="status" aria-live="polite"></p>',
      '<div><button id="close" type="button">Close</button></div>',
      '<script>',
      '(function () {',
      '  var get = function (id) { return document.getElementById(id); };',
      '  var f = get("f"), key = get("key"), msg = get("msg"), busy = false;',
      '  var buttons = Array.prototype.filter.call(document.querySelectorAll("button"), function (b) { return b.id !== "close"; });',
      '  function lock(on) { busy = on; buttons.forEach(function (b) { b.disabled = on; }); }',
      '  function show(r) {',
      '    if (key) key.value = "";',
      '    lock(false);',
      '    msg.textContent = String((r && r.message) || ""); msg.className = r && r.ok ? "ok" : "bad";',
      '    if (r && r.state) { get("state").textContent = r.state; get("who").hidden = false; }',
      '  }',
      '  function run(name, value) {',
      '    if (busy) return;',
      '    lock(true); msg.textContent = "Working..."; msg.className = "";',
      '    google.script.run',
      '      .withSuccessHandler(show)',
      '      .withFailureHandler(function () { show({ ok: false, message: "Something went wrong. Please look at the Sheet before you try again." }); })[name](value);',
      '  }',
      '  buttons.forEach(function (b) {',
      '    if (b.getAttribute("data-run")) b.addEventListener("click", function () { run(b.getAttribute("data-run"), b.getAttribute("data-value")); });',
      '  });',
      '  if (f) f.addEventListener("submit", function (ev) { ev.preventDefault(); run("saveAiKey", key.value); });',
      '  get("close").addEventListener("click", function () { google.script.host.close(); });',
      '  if (key) key.focus();',
      '})();',
      '</script></body></html>',
    ])
    .join('\n');
}
