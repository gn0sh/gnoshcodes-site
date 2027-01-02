/**
 * The AI key, from the Sheet menu (§18.6), on the pattern of the PIN dialog (pin.gs): "Print desk > AI ideas: key, on or off" opens a
 * box; the box calls saveAiKey(key) or setAiIdeas(on) through google.script.run. saveAiKey is the only code that writes AI_KEY, and only
 * for OWNER_EMAIL. Both are public because google.script.run can only call public functions; neither is a doPost action. In the anonymous
 * web app the active user is empty, so they refuse there. The key is never logged, returned, printed or put in the Sheet.
 */

const AI_KEY_MAX = 300;

const AI_KEY_MESSAGES = {
  NOT_OWNER: 'Only the owner of this desk can change this. Open the Sheet signed in as the owner.',
  MISSING: 'Please paste the key.',
  ODD: "That doesn't look like a key: it should be one long line without spaces. Nothing was saved.",
  BUSY: 'The desk is busy. Please try again in a moment.',
  SAVED: 'Key saved. The form now offers AI ideas.',
  SAVED_OFF: 'Key saved. AI ideas stay off until you turn them on below.',
  NO_KEY: 'There is no key yet. Paste one first.',
  ON: 'AI ideas are on.',
  OFF: 'AI ideas are off. The desk works as it did before.',
};

/** "Print desk > AI ideas: key, on or off". */
function changeAiKey() {
  const ui = SpreadsheetApp.getUi();
  const owner = aiKeyOwnerCheck_();
  if (owner) {
    ui.alert('Print desk', owner, ui.ButtonSet.OK);
    return;
  }
  const html = HtmlService.createHtmlOutput(aiKeyDialogHtml_(aiKeyState_()))
    .setWidth(460)
    .setHeight(430);
  ui.showModalDialog(html, 'AI ideas');
}

/** deskOwnerCheck_ (pin.gs) decides; only the words differ. */
function aiKeyOwnerCheck_() {
  const no = deskOwnerCheck_();
  return no === PIN_MESSAGES.NOT_OWNER ? AI_KEY_MESSAGES.NOT_OWNER : no;
}

/** 'none', 'on' or 'off'. Reads the key, never returns it. */
function aiKeyState_() {
  if (!String(getProp_(PROP.AI_KEY) || '').trim()) return 'none';
  return proofsOpen_() ? 'on' : 'off';
}

/** Called by the dialog. Returns {ok, message}; the message never contains the key. Saving also adds the proof columns and tab. */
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
  return { ok: true, message: proofsOpen_() ? AI_KEY_MESSAGES.SAVED : AI_KEY_MESSAGES.SAVED_OFF };
}

/** The off switch. Off keeps the key, so turning it on again is one click. Tickets still being drawn go to Brian on the next tick. */
function setAiIdeas(on) {
  const owner = aiKeyOwnerCheck_();
  if (owner) return { ok: false, message: owner };
  if (on === true && aiKeyState_() === 'none') return { ok: false, message: AI_KEY_MESSAGES.NO_KEY };
  setProp_(PROP.PROOFS_OPEN, on === true ? 'true' : 'false');
  logEvent_({ level: 'info', action: 'proofs', code: on === true ? 'PROOFS_ON' : 'PROOFS_OFF' });
  return { ok: true, message: on === true ? AI_KEY_MESSAGES.ON : AI_KEY_MESSAGES.OFF };
}

/** The dialog page: no external resources, inline CSS and JS, every server text escaped. */
function aiKeyDialogHtml_(state) {
  const status = {
    none: 'No key is saved yet, so the form offers no ideas. Paste a key to start.',
    on: 'AI ideas are on. To change the key, paste a new one. To keep it, click Close.',
    off: 'A key is saved, but AI ideas are switched off.',
  }[state];
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_top">',
    '<style>',
    'body{font:14px/1.45 Arial,sans-serif;margin:0;padding:4px 2px;color:#202124}',
    'p{margin:0 0 10px}ul{margin:0 0 12px;padding-left:20px}',
    'label{display:block;font-weight:bold;margin:10px 0 4px}',
    'input{box-sizing:border-box;width:100%;padding:8px;font-size:15px;border:1px solid #80868b;border-radius:4px}',
    'input:focus{outline:2px solid #1a73e8;outline-offset:1px}',
    '.row{margin-top:14px}button{font-size:14px;padding:8px 16px;margin-right:8px;border-radius:4px;cursor:pointer;background:#fff;color:#1a73e8;border:1px solid #dadce0}',
    '#save{background:#1a73e8;color:#fff;border-color:#1a73e8}button[disabled]{opacity:.6;cursor:default}',
    '#msg{min-height:1.4em;margin-top:12px;font-weight:bold}#msg.ok{color:#137333}#msg.bad{color:#c5221f}',
    '</style></head><body>',
    '<p id="state">' + escapeHtml_(status) + '</p>',
    '<ul>',
    '<li>Make the key in its own workspace in the Claude Console, and give that workspace a monthly limit.</li>',
    '<li>Paste it only here. Never in a chat, a cell or an email.</li>',
    '</ul>',
    '<form id="f" autocomplete="off" novalidate>',
    '<label for="key">API key</label>',
    '<input id="key" name="key" type="password" maxlength="' + AI_KEY_MAX + '" autocomplete="off" spellcheck="false" required>',
    '<div class="row"><button id="save" type="submit">Save key</button>',
    '<button id="on" type="button">Turn ideas on</button><button id="off" type="button">Turn ideas off</button>',
    '<button id="close" type="button">Close</button></div>',
    '</form>',
    '<p id="msg" role="status" aria-live="polite"></p>',
    '<script>',
    '(function () {',
    '  var f = document.getElementById("f"), key = document.getElementById("key"), msg = document.getElementById("msg");',
    '  var buttons = [document.getElementById("save"), document.getElementById("on"), document.getElementById("off")];',
    '  function busy(on) { buttons.forEach(function (b) { b.disabled = on; }); }',
    '  function show(text, ok) { key.value = ""; busy(false); msg.textContent = String(text || ""); msg.className = ok ? "ok" : "bad"; }',
    '  function run(name, value) {',
    '    busy(true); msg.textContent = "Working..."; msg.className = "";',
    '    google.script.run',
    '      .withSuccessHandler(function (r) { show(r && r.message, !!(r && r.ok)); })',
    '      .withFailureHandler(function () { show("Something went wrong. Nothing was changed. Please try again.", false); })[name](value);',
    '  }',
    '  f.addEventListener("submit", function (ev) { ev.preventDefault(); if (!buttons[0].disabled) run("saveAiKey", key.value); });',
    '  buttons[1].addEventListener("click", function () { run("setAiIdeas", true); });',
    '  buttons[2].addEventListener("click", function () { run("setAiIdeas", false); });',
    '  document.getElementById("close").addEventListener("click", function () { google.script.host.close(); });',
    '  key.focus();',
    '})();',
    '</script></body></html>',
  ].join('\n');
}
