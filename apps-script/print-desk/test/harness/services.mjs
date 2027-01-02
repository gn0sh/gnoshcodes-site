// Mocks of the smaller Apps Script services: PropertiesService, CacheService, LockService, MailApp,
// ContentService, ScriptApp, Session, Logger/console.

const PROPERTY_VALUE_MAX = 9 * 1024; // F3: 9 KB per value
const CACHE_VALUE_MAX = 100 * 1024;
const CACHE_TTL_MAX = 21600;

/**
 * Keys whose read-modify-write must happen under the script lock (§7, §10; M1 security #6). Writes to them while
 * the lock mock isn't held are recorded in state.unlockedWrites, so tests can prove the lock discipline.
 */
export const LOCKED_PROPERTY = /^(GATE_FAILS|GATE_LOCKED_UNTIL|GATE_LOCK_MAILED_AT|DAY_COUNTERS|PROOF_MONTH|NEXT_TICKET)$/;

export function createProperties(initial = {}, { lockState = null } = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  // failSetKeys: a RegExp; setProperty on a matching key throws (a full property store, F3).
  const state = { failAll: false, failSetKeys: null, writes: 0, unlockedWrites: [], checkLock: true };
  const guard = () => {
    if (state.failAll) throw new Error('harness: PropertiesService unavailable');
  };
  const noteWrite = (key) => {
    if (state.checkLock && lockState && !lockState.held && LOCKED_PROPERTY.test(String(key))) state.unlockedWrites.push(String(key));
  };
  const api = {
    getProperty(key) {
      guard();
      return store.has(key) ? store.get(key) : null;
    },
    setProperty(key, value) {
      guard();
      const s = String(value);
      if (state.failSetKeys && state.failSetKeys.test(String(key))) throw new Error('harness: property store full');
      if (Buffer.byteLength(s) > PROPERTY_VALUE_MAX) throw new Error('Argument too large: value');
      noteWrite(key);
      store.set(String(key), s);
      state.writes += 1;
      return api;
    },
    setProperties(obj, deleteAllOthers = false) {
      guard();
      if (deleteAllOthers) store.clear();
      for (const [k, v] of Object.entries(obj)) api.setProperty(k, v);
      return api;
    },
    getProperties() {
      guard();
      return Object.fromEntries(store);
    },
    getKeys() {
      guard();
      return [...store.keys()];
    },
    deleteProperty(key) {
      guard();
      if (store.has(key)) noteWrite(key);
      store.delete(key);
      state.writes += 1;
      return api;
    },
    deleteAllProperties() {
      guard();
      store.clear();
      return api;
    },
  };
  const service = {
    getScriptProperties: () => api,
    getUserProperties: () => {
      throw new Error('harness: src/ must use Script Properties only');
    },
    getDocumentProperties: () => {
      throw new Error('harness: src/ must use Script Properties only');
    },
  };
  return { service, api, store, state };
}

export function createCache({ clock }) {
  const store = new Map(); // key -> { value, expiresAt }
  const live = (key) => {
    const e = store.get(key);
    if (!e) return null;
    if (e.expiresAt <= clock.now()) {
      store.delete(key);
      return null;
    }
    return e.value;
  };
  const put = (key, value, ttl = 600) => {
    const s = String(value);
    if (Buffer.byteLength(s) > CACHE_VALUE_MAX) throw new Error('Argument too large: value');
    const seconds = Math.min(Math.max(1, Number(ttl) || 600), CACHE_TTL_MAX);
    store.set(String(key), { value: s, expiresAt: clock.now() + seconds * 1000 });
  };
  const cache = {
    get: (key) => live(key),
    getAll: (keys) => {
      const out = {};
      for (const k of keys) {
        const v = live(k);
        if (v !== null) out[k] = v;
      }
      return out;
    },
    put,
    putAll: (values, ttl) => {
      for (const [k, v] of Object.entries(values)) put(k, v, ttl);
    },
    remove: (key) => {
      store.delete(key);
    },
    removeAll: (keys) => {
      for (const k of keys) store.delete(k);
    },
  };
  return {
    service: {
      getScriptCache: () => cache,
      getUserCache: () => {
        throw new Error('harness: src/ must use the script cache only');
      },
      getDocumentCache: () => {
        throw new Error('harness: src/ must use the script cache only');
      },
    },
    cache,
    store,
    /** Simulates CacheService dropping everything (it may evict at any time). */
    evictAll: () => store.clear(),
  };
}

export function createLock() {
  // busyQueue: per-attempt plan, consumed one entry per tryLock (true = busy), then forceBusy applies.
  const state = { forceBusy: false, busyQueue: [], held: false, acquisitions: 0, failures: 0, maxWaitMs: [] };
  const lock = {
    tryLock(ms) {
      state.maxWaitMs.push(ms);
      const planned = state.busyQueue.length ? state.busyQueue.shift() : null;
      if (planned === true || (planned === null && state.forceBusy)) {
        state.failures += 1;
        return false;
      }
      state.held = true;
      state.acquisitions += 1;
      return true;
    },
    waitLock(ms) {
      if (!lock.tryLock(ms)) throw new Error('Lock timeout: another process was holding the lock for too long.');
    },
    releaseLock() {
      state.held = false;
    },
    hasLock() {
      return state.held;
    },
  };
  return {
    service: {
      getScriptLock: () => lock,
      getUserLock: () => {
        throw new Error('harness: src/ must use the script lock only');
      },
      getDocumentLock: () => {
        throw new Error('harness: src/ must use the script lock only');
      },
    },
    lock,
    state,
  };
}

export function createMail({ clock, lockState, quota = 100 }) {
  const state = { quota, sent: [], throwNext: 0, throwAlways: false, attempts: 0 };
  const normalize = (a, subject, body, options) => {
    if (a && typeof a === 'object') return { ...a };
    return { to: a, subject, body, ...(options ?? {}) };
  };
  const service = {
    getRemainingDailyQuota: () => state.quota,
    sendEmail(a, subject, body, options) {
      state.attempts += 1;
      const msg = normalize(a, subject, body, options);
      if (!msg.to || typeof msg.to !== 'string') throw new Error('Invalid argument: recipient');
      if (state.throwAlways || state.throwNext > 0) {
        if (state.throwNext > 0) state.throwNext -= 1;
        throw new Error('harness: MailApp failure');
      }
      if (/[\r\n]/.test(msg.subject ?? '')) throw new Error('harness: CR/LF in subject');
      const recipients = msg.to.split(',').filter((s) => s.trim()).length;
      if (state.quota < recipients) throw new Error('Service invoked too many times for one day: email.');
      state.quota -= recipients;
      state.sent.push({
        to: msg.to,
        subject: msg.subject ?? '',
        body: msg.body ?? '',
        name: msg.name ?? null,
        replyTo: msg.replyTo ?? null,
        htmlBody: msg.htmlBody ?? null,
        at: clock.now(),
        lockHeld: lockState.held,
      });
    },
  };
  return { service, state };
}

export class FakeTextOutput {
  constructor(content = '') {
    this._content = String(content);
    this._mime = 'text/plain';
  }
  getContent() {
    return this._content;
  }
  setContent(c) {
    this._content = String(c);
    return this;
  }
  append(c) {
    this._content += String(c);
    return this;
  }
  getMimeType() {
    return this._mime;
  }
  setMimeType(m) {
    this._mime = m;
    return this;
  }
}

export function createContentService() {
  return {
    MimeType: Object.freeze({ JSON: 'application/json', TEXT: 'text/plain', JAVASCRIPT: 'application/javascript' }),
    createTextOutput: (content) => new FakeTextOutput(content ?? ''),
  };
}

const VALID_MINUTES = new Set([1, 5, 10, 15, 30]);

export function createScriptApp({ token = 'test-oauth-token' } = {}) {
  // requireAllScopes: every call's AuthMode is recorded; missingScopes = true makes it throw, as Apps Script does
  // when the owner left a scope unticked on the granular consent screen.
  const state = { triggers: [], nextId: 1, tokenCalls: 0, requireAllScopesCalls: [], missingScopes: false };
  const makeTrigger = (handler, spec, eventType = 'CLOCK', source = 'CLOCK') => {
    const id = `trigger-${state.nextId++}`;
    const t = {
      spec,
      getHandlerFunction: () => handler,
      getUniqueId: () => id,
      getEventType: () => eventType,
      getTriggerSource: () => source,
      getTriggerSourceId: () => spec.spreadsheet ?? null,
    };
    state.triggers.push(t);
    return t;
  };
  const clockBuilder = (handler) => {
    const spec = { handler, type: 'clock' };
    const b = {
      everyMinutes(n) {
        if (!VALID_MINUTES.has(n)) throw new Error('Invalid argument: everyMinutes must be 1, 5, 10, 15 or 30');
        spec.everyMinutes = n;
        return b;
      },
      everyHours(n) {
        spec.everyHours = n;
        return b;
      },
      everyDays(n) {
        spec.everyDays = n;
        return b;
      },
      atHour(h) {
        if (!Number.isInteger(h) || h < 0 || h > 23) throw new Error('Invalid argument: atHour');
        spec.atHour = h;
        return b;
      },
      nearMinute(m) {
        spec.nearMinute = m;
        return b;
      },
      inTimezone(tz) {
        spec.timezone = tz;
        return b;
      },
      create() {
        if (state.triggers.length >= 20) throw new Error('This script has too many triggers.');
        return makeTrigger(handler, { ...spec });
      },
    };
    return b;
  };
  const service = {
    EventType: Object.freeze({ CLOCK: 'CLOCK', ON_OPEN: 'ON_OPEN', ON_EDIT: 'ON_EDIT' }),
    TriggerSource: Object.freeze({ CLOCK: 'CLOCK', SPREADSHEETS: 'SPREADSHEETS' }),
    AuthMode: Object.freeze({ NONE: 'NONE', CUSTOM_FUNCTION: 'CUSTOM_FUNCTION', LIMITED: 'LIMITED', FULL: 'FULL' }),
    requireAllScopes: (mode) => {
      state.requireAllScopesCalls.push(mode);
      if (mode !== 'FULL') throw new Error('harness: requireAllScopes expects ScriptApp.AuthMode.FULL');
      if (state.missingScopes) throw new Error('Authorization is required to perform that action.');
    },
    getOAuthToken: () => {
      state.tokenCalls += 1;
      return token;
    },
    newTrigger: (handler) => ({
      timeBased: () => clockBuilder(handler),
      forSpreadsheet: (ss) => ({
        onEdit: () => ({
          create() {
            if (state.triggers.length >= 20) throw new Error('This script has too many triggers.');
            return makeTrigger(handler, { handler, type: 'onEdit', spreadsheet: ss.getId() }, 'ON_EDIT', 'SPREADSHEETS');
          },
        }),
      }),
    }),
    getProjectTriggers: () => state.triggers.slice(),
    deleteTrigger: (t) => {
      state.triggers = state.triggers.filter((x) => x.getUniqueId() !== t.getUniqueId());
    },
  };
  return { service, state, token };
}

/**
 * Session. The active user defaults to '' (anonymous web-app callers: Apps Script returns an empty email);
 * state.activeEmail is the person at the keyboard when a menu item or the PIN dialog runs (h.setActiveUser).
 */
export function createSession({ ownerEmail = 'owner@example.com', timeZone = 'America/Chicago', activeEmail = '' } = {}) {
  const user = { getEmail: () => ownerEmail };
  const state = { activeEmail };
  const service = {
    getEffectiveUser: () => user,
    getActiveUser: () => ({ getEmail: () => state.activeEmail }),
    getScriptTimeZone: () => timeZone,
  };
  return { service, state };
}

/** HtmlService: createHtmlOutput only, enough for a modal dialog page; outputs are recorded in state.outputs. */
export function createHtmlService() {
  const state = { outputs: [] };
  class HtmlOutput {
    constructor(html) {
      this.content = String(html ?? '');
      this.title = '';
      this.width = null;
      this.height = null;
    }
    setTitle(t) {
      this.title = String(t);
      return this;
    }
    getTitle() {
      return this.title;
    }
    setWidth(w) {
      this.width = w;
      return this;
    }
    setHeight(hgt) {
      this.height = hgt;
      return this;
    }
    getContent() {
      return this.content;
    }
  }
  const service = {
    createHtmlOutput: (html) => {
      const out = new HtmlOutput(html);
      state.outputs.push(out);
      return out;
    },
  };
  return { service, state };
}

export function createConsole() {
  const lines = [];
  const rec = (level) => (...args) => {
    lines.push({ level, text: args.map((a) => (typeof a === 'string' ? a : safeJson(a))).join(' ') });
  };
  const con = { log: rec('log'), info: rec('info'), warn: rec('warn'), error: rec('error') };
  const logger = { log: (...args) => (rec('log')(...args), logger) };
  return { console: con, Logger: logger, lines };
}

function safeJson(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
