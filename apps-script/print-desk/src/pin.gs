/**
 * Owner PIN from the Sheet menu (§12.3): setupDesk() runs setup() and then opens the PIN dialog; changeDeskPin()
 * opens the dialog; the dialog calls saveDeskPin(pin, again) through google.script.run.
 * saveDeskPin is the only code that writes PRINT_DESK_PIN, and only for OWNER_EMAIL. It is public because
 * google.script.run can only call public functions; it is not a doPost action (ACTIONS) and never must be. In the
 * anonymous web app the active user is empty, so it refuses there. The PIN is never logged, returned or printed.
 */

const PIN_INPUT_MAX = 64;

const PIN_MESSAGES = {
  NOT_OWNER: 'Only the owner of this desk can set the PIN. Open the Sheet signed in as the owner.',
  NO_SETUP: 'Run Print desk > Set up the desk first.',
  MISSING: 'Please type the PIN in both boxes.',
  TOO_LONG: 'That PIN is too long. Use 64 characters or fewer.',
  MISMATCH: "The two PINs don't match. Please type them again.",
  TOO_SHORT: 'That PIN is too short. Use 8 or more characters, or a phrase of 2-3 words (at least 6 characters).',
  WEAK: 'That PIN is too easy to guess. Use 8 or more characters, or a phrase of 2-3 words.',
  BUSY: 'The desk is busy. Please try again in a moment.',
  SAVED: 'PIN saved. The desk is open.',
  SAVED_CLOSED:
    'PIN saved. The desk stays closed because DESK_OPEN in Script properties is not true; set it to true or delete it to open the desk.',
};

/** "Print desk > Set up the desk": setup() (unchanged, never touches the PIN), then the PIN dialog. */
function setupDesk() {
  const changes = setup();
  showPinDialog_(changes ? 'The Sheet is set up.' : 'The Sheet was already set up.');
}

/** "Print desk > Set or change the PIN". */
function changeDeskPin() {
  showPinDialog_('');
}

/** Called by the dialog. Returns {ok, message}; the message is plain words and never contains the PIN. */
function saveDeskPin(pin, again) {
  const owner = deskOwnerCheck_();
  if (owner) return { ok: false, message: owner };
  if (typeof pin !== 'string' || typeof again !== 'string') return { ok: false, message: PIN_MESSAGES.MISSING };
  if (pin.length > PIN_INPUT_MAX || again.length > PIN_INPUT_MAX) return { ok: false, message: PIN_MESSAGES.TOO_LONG };
  const a = normalizePin_(pin);
  const b = normalizePin_(again);
  if (!a || !b) return { ok: false, message: PIN_MESSAGES.MISSING };
  if (a !== b) return { ok: false, message: PIN_MESSAGES.MISMATCH };
  if (a.length < 6) return { ok: false, message: PIN_MESSAGES.TOO_SHORT };
  if (isWeakPin_(a)) return { ok: false, message: PIN_MESSAGES.WEAK };
  try {
    withScriptLock_(function () {
      const p = scriptProps_();
      p.setProperty(PROP.PIN, a);
      p.deleteProperty(PROP.GATE_FAILS);
      p.deleteProperty(PROP.GATE_LOCKED_UNTIL);
    });
  } catch (err) {
    if (isDeskError_(err) && err.deskCode === 'BUSY') return { ok: false, message: PIN_MESSAGES.BUSY };
    throw err;
  }
  logEvent_({ level: 'info', action: 'gate', code: 'PIN_SET' });
  return { ok: true, message: deskOpenSetting_() ? PIN_MESSAGES.SAVED : PIN_MESSAGES.SAVED_CLOSED };
}

/** Null when the active user is OWNER_EMAIL (case-insensitive, both non-empty); else the refusal message. */
function deskOwnerCheck_() {
  const owner = String(getProp_(PROP.OWNER_EMAIL) || '').trim().toLowerCase();
  if (!owner) return PIN_MESSAGES.NO_SETUP;
  let active = '';
  try {
    active = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  } catch (err) {
    active = '';
  }
  return active && active === owner ? null : PIN_MESSAGES.NOT_OWNER;
}

/** DESK_OPEN as deskPin_ reads it: unset, blank or `true` is open. */
function deskOpenSetting_() {
  const open = getProp_(PROP.DESK_OPEN);
  return open === null || ['', 'true'].indexOf(String(open).trim().toLowerCase()) >= 0;
}

/** 'unset', 'usable' or 'unusable' (too short or weak); ignores DESK_OPEN. Reads the PIN, never returns it. */
function pinState_() {
  const raw = getProp_(PROP.PIN);
  if (raw === null || normalizePin_(raw) === '') return 'unset';
  const pin = normalizePin_(raw);
  return pin.length < 6 || isWeakPin_(pin) ? 'unusable' : 'usable';
}

function escapeHtml_(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showPinDialog_(lead) {
  const ui = SpreadsheetApp.getUi();
  const owner = deskOwnerCheck_();
  if (owner) {
    ui.alert('Print desk', (lead ? lead + '\n\n' : '') + owner, ui.ButtonSet.OK);
    return;
  }
  const html = HtmlService.createHtmlOutput(pinDialogHtml_(lead, pinState_()))
    .setWidth(440)
    .setHeight(460);
  ui.showModalDialog(html, 'Print desk PIN');
}

/** The dialog page: no external resources, inline CSS and JS, every server text escaped. */
function pinDialogHtml_(lead, state) {
  const status = {
    unset: 'No PIN is set yet, so the desk is closed. Choose the PIN people type to open the desk.',
    usable: 'A PIN is already set and works. To change it, type a new one below. To keep it, click Close.',
    unusable: 'The PIN set now is too short or too easy, so the desk stays closed. Choose a new one.',
  }[state];
  const parts = [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_top">',
    '<style>',
    'body{font:14px/1.45 Arial,sans-serif;margin:0;padding:4px 2px;color:#202124}',
    'p{margin:0 0 10px}ul{margin:0 0 12px;padding-left:20px}',
    'label{display:block;font-weight:bold;margin:10px 0 4px}',
    'input{box-sizing:border-box;width:100%;padding:8px;font-size:15px;border:1px solid #80868b;border-radius:4px}',
    'input:focus{outline:2px solid #1a73e8;outline-offset:1px}',
    '.row{margin-top:14px}button{font-size:14px;padding:8px 16px;margin-right:8px;border-radius:4px;cursor:pointer}',
    '#save{background:#1a73e8;color:#fff;border:1px solid #1a73e8}#save[disabled]{opacity:.6;cursor:default}',
    '#close{background:#fff;color:#1a73e8;border:1px solid #dadce0}',
    '#msg{min-height:1.4em;margin-top:12px;font-weight:bold}#msg.ok{color:#137333}#msg.bad{color:#c5221f}',
    '</style></head><body>',
  ];
  if (lead) parts.push('<p>' + escapeHtml_(lead) + '</p>');
  parts.push('<p id="state">' + escapeHtml_(status) + '</p>');
  parts.push(
    '<ul>',
    '<li>Use 8 or more characters, or a short phrase of 2-3 words.</li>',
    '<li>Under 6 characters, or an easy one such as 123456 or password, is refused.</li>',
    '<li>Give it out in person or by text. Never paste it into a chat, the Sheet or an email.</li>',
    '</ul>',
    '<form id="f" autocomplete="off" novalidate>',
    '<label for="pin">PIN</label>',
    '<input id="pin" name="pin" type="password" maxlength="' + PIN_INPUT_MAX + '" autocomplete="new-password" required>',
    '<label for="again">PIN again</label>',
    '<input id="again" name="again" type="password" maxlength="' + PIN_INPUT_MAX + '" autocomplete="new-password" required>',
    '<div class="row"><button id="save" type="submit">Save PIN</button>',
    '<button id="close" type="button">Close</button></div>',
    '</form>',
    '<p id="msg" role="status" aria-live="polite"></p>',
    '<script>',
    '(function () {',
    '  var f = document.getElementById("f"), pin = document.getElementById("pin"), again = document.getElementById("again");',
    '  var save = document.getElementById("save"), msg = document.getElementById("msg");',
    '  function show(text, ok) {',
    '    pin.value = ""; again.value = ""; save.disabled = false;',
    '    msg.textContent = String(text || ""); msg.className = ok ? "ok" : "bad";',
    '    if (!ok) pin.focus();',
    '  }',
    '  f.addEventListener("submit", function (ev) {',
    '    ev.preventDefault();',
    '    if (save.disabled) return;',
    '    save.disabled = true; msg.textContent = "Saving..."; msg.className = "";',
    '    google.script.run',
    '      .withSuccessHandler(function (r) { show(r && r.message, !!(r && r.ok)); })',
    '      .withFailureHandler(function () { show("Something went wrong. The PIN was not saved. Please try again.", false); })',
    '      .saveDeskPin(pin.value, again.value);',
    '  });',
    '  document.getElementById("close").addEventListener("click", function () { google.script.host.close(); });',
    '  pin.focus();',
    '})();',
    '</script></body></html>',
  );
  return parts.join('\n');
}
