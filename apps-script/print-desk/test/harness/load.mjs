// Loads src/*.gs (in build order) into a fresh vm context wired to in-memory Google service mocks.
// Usage:
//   const h = createHarness({ props: { PRINT_DESK_PIN: 'test-pin-000000' } });
//   const res = h.call({ v: 1, action: 'health' });   // doPost round trip, parsed JSON
//   h.clock.advanceMinutes(5); h.fn('tick')();
// The context exposes only ECMAScript built-ins plus the mocks, like Apps Script V8: no Buffer, process,
// require, URL, TextEncoder, setTimeout or fetch. src/ that reaches for them fails here first.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { listSources } from '../../build.mjs';
import { createClock, FAKE_DATE_SOURCE } from './clock.mjs';
import { createUtilities } from './utilities.mjs';
import { createSpreadsheetApp } from './spreadsheet.mjs';
import {
  createProperties,
  createCache,
  createLock,
  createMail,
  createContentService,
  createScriptApp,
  createSession,
  createHtmlService,
  createConsole,
} from './services.mjs';
import { createDrive, createUrlFetch } from './drive.mjs';
import { createClaude } from './claude.mjs';

export const TEST_PIN = 'test-pin-000000';
export const OWNER_EMAIL = 'owner@example.com';

export function createHarness(opts = {}) {
  const clock = createClock(opts.now);
  const lock = createLock();
  const props = createProperties(opts.props ?? {}, { lockState: lock.state });
  const cache = createCache({ clock });
  const mail = createMail({ clock, lockState: lock.state, quota: opts.mailQuota ?? 100 });
  const script = createScriptApp({ token: 'test-oauth-token' });
  const sheets = createSpreadsheetApp({ name: 'Print Desk inbox', timeZone: opts.sheetTimeZone, readSkewMs: opts.sheetReadSkewMs });
  const drive = createDrive({ clock, token: script.token, ownerEmail: OWNER_EMAIL });
  const claude = createClaude({ clock });
  const urlFetch = createUrlFetch({ drive, claude });
  const out = createConsole();
  const Utilities = createUtilities({ clock });
  const session = createSession({ ownerEmail: OWNER_EMAIL, timeZone: 'America/Chicago', activeEmail: opts.activeUser ?? '' });
  const html = createHtmlService();

  const sandbox = {
    __clock: clock,
    SpreadsheetApp: sheets.app,
    PropertiesService: props.service,
    CacheService: cache.service,
    LockService: lock.service,
    Utilities,
    MailApp: mail.service,
    UrlFetchApp: urlFetch.service,
    ContentService: createContentService(),
    ScriptApp: script.service,
    Session: session.service,
    HtmlService: html.service,
    Logger: out.Logger,
    console: out.console,
  };
  const context = vm.createContext(sandbox, { name: 'apps-script' });
  vm.runInContext(FAKE_DATE_SOURCE, context);
  const sources = opts.sources ?? listSources().map((s) => ({ name: s.name, code: readFileSync(s.path, 'utf8') }));
  for (const s of sources) vm.runInContext(s.code, context, { filename: `src/${s.name}` });

  const run = (code) => vm.runInContext(code, context);
  const fn = (name) => {
    const f = context[name];
    if (typeof f !== 'function') throw new Error(`harness: src/ defines no function ${name}`);
    return f;
  };

  function locate(sheetName, col) {
    const sheet = sheets.ss.getSheetByName(sheetName);
    if (!sheet) throw new Error(`harness: no tab ${sheetName}`);
    if (typeof col === 'number') return { sheet, colNumber: col };
    const headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0].map(String);
    const i = headers.indexOf(col);
    if (i < 0) throw new Error(`harness: no header ${col} in ${sheetName}`);
    return { sheet, colNumber: i + 1 };
  }

  /** Fires every installable on-edit trigger with an edit event (F11). `user` null = Apps Script withheld it. */
  function fireEdit(range, { value, oldValue, user }) {
    const e = {
      authMode: 'FULL',
      range,
      source: sheets.ss,
      user: { getEmail: () => (user === null ? '' : user) },
    };
    if (value !== undefined) e.value = value;
    if (oldValue !== undefined) e.oldValue = oldValue;
    for (const t of script.state.triggers) {
      if (t.spec.type !== 'onEdit') continue;
      e.triggerUid = t.getUniqueId();
      fn(t.getHandlerFunction())(e);
    }
    return e;
  }

  function wrapResponse(output) {
    if (!output || typeof output.getContent !== 'function') throw new Error('harness: handler did not return a TextOutput');
    return { mime: output.getMimeType(), body: JSON.parse(output.getContent()) };
  }

  return {
    context,
    run,
    fn,
    clock,
    props,
    cache,
    lock,
    mail,
    script,
    ss: sheets.ss,
    ui: sheets.ui,
    html: html.state,
    /** Who is at the keyboard for menu items and the PIN dialog ('' = anonymous, as in the web app). */
    setActiveUser(email) {
      session.state.activeEmail = email;
    },
    drive,
    claude,
    urlFetch,
    console: out.lines,
    /** POSTs a request object (or a raw string body) through doPost; returns the parsed JSON envelope. */
    call(body) {
      return this.post(body).body;
    },
    post(body) {
      const contents = typeof body === 'string' ? body : JSON.stringify(body);
      const e = {
        postData: { contents, length: contents.length, type: 'text/plain', name: 'postData' },
        contentLength: contents.length,
        parameter: {},
        parameters: {},
        queryString: '',
      };
      return wrapResponse(fn('doPost')(e));
    },
    get(parameter = {}) {
      return wrapResponse(fn('doGet')({ parameter, parameters: {}, queryString: '' })).body;
    },
    sheet(name) {
      return sheets.ss.getSheetByName(name);
    },
    /**
     * Brian typing into a cell in the Sheets UI: the value is stored like typed input, then every installable
     * on-edit trigger fires with an edit event (F11). `col` may be a header name from row 1.
     */
    uiEdit(sheetName, row, col, value, { user = OWNER_EMAIL } = {}) {
      const { sheet, colNumber } = locate(sheetName, col);
      const range = sheet.getRange(row, colNumber);
      const oldValue = range.getValue();
      range.setValue(value);
      return fireEdit(range, {
        value: typeof value === 'string' ? value : String(value),
        oldValue: oldValue === '' ? undefined : String(oldValue),
        user,
      });
    },
    /**
     * A multi-cell UI edit (paste, fill, sort): writes `values` (2-D) at row/col, then fires the on-edit triggers once
     * for the whole range, like Sheets does (no `value`/`oldValue` on multi-cell edits).
     */
    uiEditRange(sheetName, row, col, values, { user = OWNER_EMAIL } = {}) {
      const { sheet, colNumber } = locate(sheetName, col);
      const range = sheet.getRange(row, colNumber, values.length, values[0].length);
      range.setValues(values);
      return fireEdit(range, { user });
    },
    /** The Lead's connector writing through the Sheets API: same cell write, and no trigger fires (F11). */
    apiWrite(sheetName, row, col, value) {
      const { sheet, colNumber } = locate(sheetName, col);
      sheet.getRange(row, colNumber).setValue(value);
    },
    /** Appends a row through the Sheets API (Lead-style), values keyed by header; no trigger fires. */
    apiAppend(sheetName, record) {
      const sheet = sheets.ss.getSheetByName(sheetName);
      const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
      const row = headers.map((h) => (h in record ? record[h] : ''));
      sheet.appendRow(row);
      return sheet.getLastRow();
    },
    /** Every row of a tab as header-keyed objects. */
    rows(name) {
      const s = sheets.ss.getSheetByName(name);
      return s ? s.records() : [];
    },
    /**
     * All mock state as one string, for "never contains the PIN / session / key / URI" greps.
     * Script Properties are excluded unless asked for: they legitimately hold the PIN and secrets.
     * Drive's own request log is excluded too (upload URIs belong there); Drive file metadata is included.
     */
    dumpState({ includeProperties = false } = {}) {
      return JSON.stringify({
        properties: includeProperties ? Object.fromEntries(props.store) : undefined,
        cache: [...cache.store.entries()],
        sheets: sheets.ss.snapshot(),
        mail: mail.state.sent,
        driveFiles: [...drive.files.values()].map((f) => ({ ...f, bytes: f.bytes.length })),
        console: out.lines,
        triggers: script.state.triggers.map((t) => t.spec),
      });
    },
  };
}
