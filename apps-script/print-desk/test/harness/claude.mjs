// A pretend Claude: the Message Batches endpoints proofs.gs uses (POST /v1/messages/batches, GET /{id}, GET /{id}/results as JSON lines),
// with the field names from the API reference. No network. Tests and the dev server decide what it answers:
//   claude.next(answer)   queues the answer for the next batch; without one it draws from the fixtures, by the kind in the request.
// An answer is {proofs:[...]} or {flag:'...'} (wrapped as a finished message), or
//   {stop:'refusal'|'max_tokens'|'schema_enforcement_failed'}, {result:'errored'|'expired'|'canceled'}, {text:'not json'}, {http:529} (the POST fails).
// claude.hold = true keeps batches "in_progress" until it is set to false. claude.requests holds every batch body for inspection.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'proofs');
export const FAKE_AI_KEY = 'fake-ai-key-for-tests-only-000000000000';
export const AI_HOST = 'api.anthropic.com';

/** The drawings from the design test on made-up requests: fixture name -> the kind the gate uses. */
export const PROOF_FIXTURES = { '1-sticker': 'sticker', '2-vinyl': 'flat', '3-ironon': 'flat', '4-print': 'sketch', '6-change': 'sticker' };
const KIND_WORD = { sticker: 'sticker', flat: 'vinyl', sketch: 'sketch' };

export function loadProofs(name) {
  return JSON.parse(readFileSync(join(DIR, name + '.json'), 'utf8')).proofs;
}

export function createClaude({ clock, key = FAKE_AI_KEY } = {}) {
  const queue = [];
  const batches = new Map();
  const requests = [];
  const calls = [];
  let nextId = 1;
  const json = (status, body) => ({ status, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const fail = (status, type, message) => json(status, { type: 'error', error: { type, message } });

  function pickFixture(text) {
    const change = /<change>/.test(text);
    if (/^Kind: 3D print/m.test(text)) return '4-print';
    if (/^Kind: Vinyl/m.test(text)) return '2-vinyl';
    if (/^Kind: Iron-on/m.test(text)) return '3-ironon';
    return change ? '6-change' : '1-sticker';
  }

  function message(params, answer) {
    const done = (stop, text) => ({
      type: 'succeeded',
      message: {
        id: 'msg_fake',
        type: 'message',
        role: 'assistant',
        model: params.model,
        stop_reason: stop,
        stop_details: stop === 'refusal' ? { type: 'refusal', category: null, explanation: null } : null,
        content: [{ type: 'thinking', thinking: '', signature: 'fake' }].concat(text === null ? [] : [{ type: 'text', text }]),
        usage: { input_tokens: 1200, output_tokens: 9000 },
      },
    });
    if (answer.result) {
      return answer.result === 'errored'
        ? { type: 'errored', error: { type: 'error', error: { type: 'invalid_request_error', message: 'fake' } } }
        : { type: answer.result };
    }
    if (answer.stop) return done(answer.stop, answer.stop === 'max_tokens' ? '{"flag":null,"kind":"sti' : null);
    if (answer.text !== undefined) return done('end_turn', answer.text);
    const fixture = answer.fixture || pickFixture(params.messages[0].content);
    const body = {
      flag: answer.flag ?? null,
      kind: answer.kind ?? KIND_WORD[PROOF_FIXTURES[fixture]],
      proofs: answer.flag ? [] : answer.proofs ?? loadProofs(fixture),
    };
    return done('end_turn', JSON.stringify(body));
  }

  const claude = {
    requests,
    calls,
    batches,
    hold: false,
    down: false,
    next: (answer) => queue.push(answer),
    request(method, url, headers, payload) {
      const path = new URL(url).pathname;
      calls.push({ method, path });
      if (claude.down) throw new Error('harness: Claude unreachable');
      if (headers['x-api-key'] !== key) return fail(401, 'authentication_error', 'invalid x-api-key');
      if (headers['anthropic-version'] !== '2026-10-21') return fail(400, 'invalid_request_error', 'anthropic-version');
      if (method === 'POST' && path === '/v1/messages/batches') {
        const answer = queue.length ? queue.shift() : {};
        if (answer.http) return fail(answer.http, answer.http === 400 ? 'invalid_request_error' : 'overloaded_error', 'fake');
        const body = JSON.parse(payload.toString('utf8'));
        requests.push(body);
        const id = 'msgbatch_fake' + String(nextId++).padStart(4, '0');
        const results = body.requests.map((r) => JSON.stringify({ custom_id: r.custom_id, result: message(r.params, answer) })).join('\n') + '\n';
        batches.set(id, { results, at: clock ? clock.now() : Date.now() });
        return json(200, { id, type: 'message_batch', processing_status: 'in_progress', results_url: null });
      }
      const m = /^\/v1\/messages\/batches\/([\w-]+)(\/results)?$/.exec(path);
      const b = m && batches.get(m[1]);
      if (method !== 'GET' || !b) return fail(404, 'not_found_error', 'no such batch');
      if (m[2]) return claude.hold ? fail(404, 'not_found_error', 'no results yet') : { status: 200, headers: { 'Content-Type': 'application/x-jsonl' }, body: b.results };
      return json(200, {
        id: m[1],
        type: 'message_batch',
        processing_status: claude.hold ? 'in_progress' : 'ended',
        results_url: claude.hold ? null : `https://${AI_HOST}/v1/messages/batches/${m[1]}/results`,
      });
    },
  };
  return claude;
}
