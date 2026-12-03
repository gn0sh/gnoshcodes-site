// Contract tests (§15): contract/examples.json covers every action and error code in §6, and every
// example replays against src/ in the harness. Examples whose action or fixture hasn't landed yet are
// reported as todo, so they turn into real checks automatically as B3-B6 land.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness } from './harness/load.mjs';
import {
  loadExamples,
  contractActions,
  contractErrorCodes,
  matchResponse,
  fillPlaceholders,
  GIVENS,
  baseFixture,
  RAW_PLACEHOLDERS,
} from './contract-lib.mjs';

const examples = loadExamples();
const actions = contractActions();
const codes = contractErrorCodes();
const messages = JSON.parse(createHarness().run('JSON.stringify(ERROR_MESSAGES)'));
const configActions = JSON.parse(createHarness().run('JSON.stringify(ACTIONS)'));

test('the architecture doc parses: 7 actions, 20 error codes', () => {
  assert.deepEqual(
    actions.map((a) => a.action),
    ['health', 'gate.unlock', 'upload.start', 'upload.chunk', 'submit', 'ticket.get', 'ticket.reply'],
  );
  assert.equal(codes.length, 20);
  assert.deepEqual(configActions, actions.map((a) => a.action), 'ACTIONS in 00_config.gs matches §6.1');
});

test('ERROR_MESSAGES has a message for exactly the §6.2 codes', () => {
  assert.deepEqual(Object.keys(messages).sort(), [...codes].sort());
});

test('examples are well formed', () => {
  const ids = new Set();
  for (const ex of examples) {
    assert.ok(!ids.has(ex.id), `duplicate id ${ex.id}`);
    ids.add(ex.id);
    assert.ok(ex.action === '*' || configActions.includes(ex.action), `${ex.id}: unknown action`);
    assert.ok(ex.id.startsWith(`${ex.action}/`), `${ex.id}: id must start with "<action>/"`);
    assert.ok(('request' in ex) !== ('rawBody' in ex), `${ex.id}: exactly one of request / rawBody`);
    if (ex.request && ex.action !== '*') assert.equal(ex.request.action, ex.action, `${ex.id}: request.action`);
    const r = ex.response;
    assert.equal(typeof r.ok, 'boolean', `${ex.id}: response.ok`);
    if (r.ok) {
      assert.ok(r.data && typeof r.data === 'object', `${ex.id}: data`);
      assert.ok(!('error' in r), `${ex.id}: ok response has no error`);
    } else {
      assert.ok(codes.includes(r.error.code), `${ex.id}: ${r.error.code} not in §6.2`);
      assert.equal(r.error.message, messages[r.error.code], `${ex.id}: message must equal ERROR_MESSAGES`);
      assert.ok(ex.id.split('/')[1].startsWith(r.error.code), `${ex.id}: id names its error code`);
    }
    assert.ok(Array.isArray(ex.given) && Array.isArray(ex.exact), `${ex.id}: given/exact arrays`);
    assert.ok(!JSON.stringify(ex).match(/"pin":"(?!test-pin-000000|stub:)/), `${ex.id}: only the fake PIN`);
  }
});

test('every action has an ok example and one stub default', () => {
  for (const { action } of actions) {
    const mine = examples.filter((e) => e.action === action);
    assert.ok(mine.some((e) => e.response.ok), `${action}: no ok example`);
    assert.equal(mine.filter((e) => e.stub?.default).length, 1, `${action}: exactly one stub default`);
  }
});

test('every error code listed per action in §6.1 has an example for that action', () => {
  for (const a of actions) {
    const mine = examples.filter((e) => e.action === a.action && !e.response.ok);
    const got = new Set(mine.map((e) => e.response.error.code));
    for (const code of a.errors) assert.ok(got.has(code), `${a.action}: no example for ${code}`);
    if (a.sessionWildcard) {
      assert.ok([...got].some((c) => c.startsWith('SESSION_')), `${a.action}: no SESSION_* example`);
    }
    for (const scope of a.scopes.RATE_LIMITED ?? []) {
      assert.ok(
        mine.some((e) => e.response.error.code === 'RATE_LIMITED' && e.response.error.scope === scope),
        `${a.action}: no RATE_LIMITED example with scope ${scope}`,
      );
    }
  }
});

test('every §6.2 error code appears in at least one example', () => {
  const used = new Set(examples.filter((e) => !e.response.ok).map((e) => e.response.error.code));
  for (const code of codes) assert.ok(used.has(code), `no example for ${code}`);
});

test('matchResponse catches shape and exact-value drift', () => {
  const exp = { ok: true, data: { a: 1, b: [{ c: 'x' }], d: null } };
  assert.deepEqual(matchResponse(exp, { ok: true, data: { a: 2, b: [{ c: 'y' }], d: null } }), []);
  assert.equal(matchResponse(exp, { ok: true, data: { a: '1', b: [], d: null } }).length, 1);
  assert.equal(matchResponse(exp, { ok: true, data: { a: 1, b: [], d: null, e: 1 } }).length, 1);
  assert.equal(matchResponse(exp, { ok: true, data: { a: 1, b: [], d: null } }, ['data.a']).length, 0);
  assert.equal(matchResponse(exp, { ok: true, data: { a: 3, b: [], d: null } }, ['data.a']).length, 1);
  const e2 = { ok: false, error: { code: 'X', message: 'm', scope: 'day' } };
  assert.equal(matchResponse(e2, { ok: false, error: { code: 'X', message: 'm', scope: 'ticket' } }).length, 1);
});

for (const ex of examples) {
  const handlerReady = (h) => ex.action === '*' || h.run(`actionHandler_(${JSON.stringify(ex.action)}) !== null`);
  const probe = createHarness();
  const missingGivens = ex.given.filter((g) => !(g in GIVENS));
  let todo = false;
  if (ex.replay === false) {
    test(`replay ${ex.id}`, { skip: 'replay:false (not produced by the v1 backend)' }, () => {});
    continue;
  }
  if (!handlerReady(probe)) todo = `action ${ex.action} not implemented yet`;
  else if (missingGivens.length) todo = `fixture(s) not written yet: ${missingGivens.join(', ')}`;

  if (todo) {
    test(`replay ${ex.id}`, { todo }, () => {});
    continue;
  }
  test(`replay ${ex.id}`, () => {
    const h = createHarness();
    baseFixture(h);
    const vars = {};
    for (const g of ex.given) GIVENS[g](h, vars);
    let body;
    if ('rawBody' in ex) {
      body = RAW_PLACEHOLDERS[ex.rawBody] ? RAW_PLACEHOLDERS[ex.rawBody]() : ex.rawBody;
    } else {
      const { value, missing } = fillPlaceholders(ex.request, vars);
      assert.deepEqual(missing, [], `placeholders without a fixture value: ${missing.join(', ')}`);
      body = value;
    }
    const { mime, body: res } = h.post(body);
    assert.equal(mime, 'application/json');
    const problems = matchResponse(ex.response, res, ex.exact);
    assert.deepEqual(problems, [], `${ex.id}: ${JSON.stringify(res)}`);
  });
}
