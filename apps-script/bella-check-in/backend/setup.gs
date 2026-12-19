/** The "Check-in" menu in the Sheet. The owner types the codes there; only a scrambled version is kept. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Check-in')
    .addItem('Set up', 'setUpCheckIn')
    .addItem('Set the tablet code', 'setTabletCode')
    .addItem('Set the staff code', 'setStaffCode')
    .addItem('Feedback helper: turn on', 'helperSetup')
    .addItem('Feedback helper: turn off', 'helperOff')
    .addToUi();
}
function prepare_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(TABS).forEach(function (t) {
    var s = ss.getSheetByName(t) || ss.insertSheet(t);
    s.getRange(1, 1, 1, TABS[t].length).setValues([TABS[t]]).setFontWeight('bold');
    s.setFrozenRows(1);
  });
  if (!props_().getProperty('SECRET')) props_().setProperty('SECRET', Utilities.getUuid() + Utilities.getUuid());
}
function setUpCheckIn() {
  prepare_();
  setTabletCode();
  setStaffCode();
  if (isTest_() && !rows_('people').length) actDemo_();
  var ready = codeFor_('tablet') && codeFor_('staff');
  SpreadsheetApp.getUi().alert(ready ? 'All set. Both screens are ready.' : 'Almost there. Both codes need to be set before the screens will open.');
}
function setTabletCode() { askCode_('tablet'); }
function setStaffCode() { askCode_('staff'); }
function askCode_(role) {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Code for the ' + (role === 'staff' ? 'STAFF screen' : 'front TABLET'),
    'Type a code with at least 8 characters. Leave it blank to keep the current one.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK || !r.getResponseText().trim()) return;
  var problem = saveCode_(role, r.getResponseText());
  if (problem) { ui.alert(problem); askCode_(role); }
}
/** Returns '' when saved, or what's wrong in plain words. */
function saveCode_(role, text) {
  var c = text.trim();
  if (c.length < 8 || c.length > 64 || /^(.{1,4})\1+$/.test(c) || /^(0?123456789?0?|password.*|abcdefgh.*|qwerty.*)$/i.test(c)) {
    return 'Please use at least 8 characters that aren’t easy to guess.';
  }
  if (hash_(c) === codeFor_(role === 'staff' ? 'tablet' : 'staff')) return 'The tablet and staff codes must be different.';
  props_().setProperty(role === 'staff' ? 'CODE_STAFF' : 'CODE_TABLET', hash_(c));
  props_().deleteProperty('FAILS_' + role);
  return '';
}

/* ---------- the feedback helper (test version only) ---------- */
function helperSetup() {
  var ui = SpreadsheetApp.getUi();
  var k = ui.prompt('Claude API key', 'Paste the key made for this test. It’s kept in this script’s private settings, not in the Sheet.', ui.ButtonSet.OK_CANCEL);
  if (k.getSelectedButton() !== ui.Button.OK) return;
  var key = k.getResponseText().trim();
  if (!/^sk-ant-[\w-]{20,}$/.test(key)) return ui.alert('That doesn’t look like a Claude API key. Nothing was saved.');
  var n = ui.prompt('Who will be trying it?', 'A first name, so the helper can say hello. You can leave this blank.', ui.ButtonSet.OK_CANCEL);
  props_().setProperty('AI_KEY', key);
  props_().setProperty('TESTER', n.getSelectedButton() === ui.Button.OK ? cleanText_(n.getResponseText(), 30) : '');
  ui.alert('The helper is on. It appears the next time someone types a code.');
}
function helperOff() { props_().deleteProperty('AI_KEY'); SpreadsheetApp.getUi().alert('The helper is off and the key is removed from here.'); }
