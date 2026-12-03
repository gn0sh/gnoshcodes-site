// Helpers for the contract test: loading examples, reading §6 from the architecture doc, shape matching,
// placeholder substitution, and the registry of `given` fixtures.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_PIN } from './harness/load.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = join(HERE, '..');
export const ARCH_DOC = join(PKG_ROOT, '..', '..', 'docs', 'architecture', 'print-desk.md');

export function loadExamples() {
  return JSON.parse(readFileSync(join(PKG_ROOT, 'contract', 'examples.json'), 'utf8')).examples;
}

/** Returns the text of one "## N." section of the architecture doc (up to the next "## "). */
export function archSection(number) {
  const doc = readFileSync(ARCH_DOC, 'utf8');
  const start = doc.indexOf(`\n## ${number}. `);
  if (start < 0) throw new Error(`architecture doc has no section ${number}`);
  const end = doc.indexOf('\n## ', start + 1);
  return doc.slice(start, end < 0 ? undefined : end);
}

/**
 * §6.1 parsed: [{ action, errors: [codes], scopes: {RATE_LIMITED: [...]}, sessionWildcard }].
 * Each action block starts with **`name`** and its error list is the "errors" lines of its code block.
 */
export function contractActions() {
  const s = archSection(6);
  const sub = s.slice(s.indexOf('### 6.1'), s.indexOf('### 6.2'));
  const blocks = sub.split(/\n\*\*`/).slice(1);
  return blocks.map((block) => {
    const action = block.slice(0, block.indexOf('`'));
    const code = /```([\s\S]*?)```/.exec(block);
    const errorsText = code ? code[1].slice(code[1].indexOf('errors')) : '';
    const hasErrors = code && code[1].includes('errors');
    const errors = new Set();
    let sessionWildcard = false;
    const scopes = {};
    if (hasErrors) {
      for (const m of errorsText.matchAll(/\b([A-Z][A-Z_]{2,})(\*)?/g)) {
        if (m[2]) sessionWildcard = true;
        else if (!m[1].endsWith('_')) errors.add(m[1]);
      }
      if (/SESSION_\*/.test(errorsText)) sessionWildcard = true;
      const rl = /RATE_LIMITED\{scope:([^}]*)\}/.exec(errorsText);
      if (rl) scopes.RATE_LIMITED = [...rl[1].matchAll(/"(\w+)"/g)].map((x) => x[1]);
    }
    return { action, errors: [...errors], sessionWildcard, scopes };
  });
}

/** §6.2 error codes, in table order. */
export function contractErrorCodes() {
  const s = archSection(6);
  const sub = s.slice(s.indexOf('### 6.2'), s.indexOf('### 6.3'));
  const codes = [];
  for (const line of sub.split('\n')) {
    if (!line.startsWith('| `')) continue;
    const cell = line.split('|')[1];
    for (const m of cell.matchAll(/`([A-Z_]+)`/g)) codes.push(m[1]);
  }
  return codes;
}

const ALWAYS_EXACT = ['ok', 'error.code', 'error.message', 'error.scope'];

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function at(obj, path) {
  return path.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);
}

/** Returns a list of mismatch descriptions (empty when the actual response honours the example). */
export function matchResponse(expected, actual, exact = []) {
  const problems = [];
  const walk = (e, a, path) => {
    const te = typeOf(e);
    const ta = typeOf(a);
    if (te !== ta) {
      problems.push(`${path || '(root)'}: expected ${te}, got ${ta}`);
      return;
    }
    if (te === 'object') {
      const ek = Object.keys(e).sort();
      const ak = Object.keys(a).sort();
      for (const k of ek) if (!ak.includes(k)) problems.push(`${path}${path ? '.' : ''}${k}: missing`);
      for (const k of ak) if (!ek.includes(k)) problems.push(`${path}${path ? '.' : ''}${k}: unexpected`);
      for (const k of ek) if (ak.includes(k)) walk(e[k], a[k], `${path}${path ? '.' : ''}${k}`);
    } else if (te === 'array' && e.length && a.length) {
      for (const item of a) walk(e[0], item, `${path}[]`);
    }
  };
  walk(expected, actual, '');
  for (const p of [...ALWAYS_EXACT, ...exact]) {
    const ev = at(expected, p);
    if (ev === undefined) continue;
    if (JSON.stringify(ev) !== JSON.stringify(at(actual, p))) {
      problems.push(`${p}: expected ${JSON.stringify(ev)}, got ${JSON.stringify(at(actual, p))}`);
    }
  }
  return problems;
}

/** Replaces "{{name}}" strings (whole values) in a request with fixture variables. */
export function fillPlaceholders(value, vars) {
  const missing = [];
  const fill = (v) => {
    if (typeof v === 'string') {
      const m = /^\{\{(\w+)\}\}$/.exec(v);
      if (!m) return v;
      if (!(m[1] in vars)) {
        missing.push(m[1]);
        return v;
      }
      return vars[m[1]];
    }
    if (Array.isArray(v)) return v.map(fill);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
    return v;
  };
  return { value: fill(value), missing };
}

/**
 * The `given` fixtures. Each takes (h, vars) and prepares the harness, adding request variables.
 * Fixtures land with the backend task that makes them meaningful (B3: gate and sessions, B4: uploads,
 * B5: tickets, B6: replies). An example whose fixture isn't here yet is reported as a todo.
 */
export const GIVENS = {
  'properties-broken': (h) => {
    h.props.state.failAll = true;
  },
  'lock-busy': (h) => {
    h.lock.state.forceBusy = true;
  },
};

/** Base state for every replay: setup() has run (B2) and Brian has set the fake PIN. */
export function baseFixture(h) {
  if (typeof h.context.setup === 'function') h.fn('setup')();
  h.props.api.setProperty('PRINT_DESK_PIN', TEST_PIN);
}

export const RAW_PLACEHOLDERS = {
  '{{oversize}}': () => JSON.stringify({ v: 1, action: 'health', pad: 'x'.repeat(6000001) }),
};
