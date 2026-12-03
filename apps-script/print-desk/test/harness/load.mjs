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
  createConsole,
} from './services.mjs';
import { createDrive, createUrlFetch } from './drive.mjs';

export const TEST_PIN = 'test-pin-000000';
export const OWNER_EMAIL = 'owner@example.com';

export function createHarness(opts = {}) {
  const clock = createClock(opts.now);
  const props = createProperties(opts.props ?? {});
  const cache = createCache({ clock });
  const lock = createLock();
  const mail = createMail({ clock, lockState: lock.state, quota: opts.mailQuota ?? 100 });
  const script = createScriptApp({ token: 'test-oauth-token' });
  const sheets = createSpreadsheetApp({ name: 'Print Desk inbox' });
  const drive = createDrive({ clock, token: script.token, ownerEmail: OWNER_EMAIL });
  const urlFetch = createUrlFetch({ drive });
  const out = createConsole();
  const Utilities = createUtilities({ clock });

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
    Session: createSession({ ownerEmail: OWNER_EMAIL, timeZone: 'America/Chicago' }),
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
    drive,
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
