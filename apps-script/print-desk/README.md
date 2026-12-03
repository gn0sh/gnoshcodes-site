# Print Desk backend (Google Apps Script)

Design: `docs/architecture/print-desk.md` (API contract in §6). Brian's setup and PIN steps land here in task B9.
B9 must include the F14 check (architecture §2): if `setup()` stops with `Drive create folder failed: HTTP 403`, the
Drive API isn't enabled for the script; enable it (Services + > Drive API) after a security check of the scopes.

## For developers
Node 20 or newer; no install step (no runtime or dev dependencies yet).

| Command | What it does |
|---|---|
| `npm test` | All backend tests: harness self-test, router, contract replay, stub, `dist/` freshness |
| `npm run test:web` | Frontend unit tests in `test-web/` (`npm run test:all` runs both) |
| `npm run build` | Rebuilds `dist/Code.gs` from `src/*.gs` (commit the result; a test fails if it is stale) |
| `npm run stub` | Canned API on `http://localhost:8787/exec` from `contract/examples.json`, plus the desk pages on the same origin: open `http://localhost:8787/?api=...` (see below) |

- `src/*.gs` are concatenated in file-name order. Top-level constants live only in `00_config.gs`. Helpers end
  with `_` so they stay out of the Apps Script editor's Run menu.
- `test/harness/` loads `src/` into a Node `vm` context with in-memory mocks of every Google service used
  (Sheets, Properties, Cache, Lock, Utilities with signed bytes, Mail, UrlFetch backed by a fake Drive, a
  controllable clock). The context has no Node globals, like Apps Script.
- `contract/examples.json` is shared with the frontend. Each example is replayed against `src/` by
  `test/contract.test.mjs`; examples for actions or fixtures that haven't landed yet show as `todo`.
- The stub picks an answer by `?example=<id>`, `GET /__stub/next?id=<id>`, a request string `stub:<CASE>`
  (for example PIN `stub:PIN_WRONG`), `stub.when` fields, a filled honeypot, or the action's default. It answers
  through a 302 like Apps Script, so pages must fetch with `redirect: "follow"` and `Content-Type: text/plain`.
- Local pages: `http://localhost:8787/` redirects to the desk folder; add `?api=http://localhost:8787/exec`. The
  dev servers add `'self'` to the pages' CSP `connect-src` when serving them (dev only; the files on disk are
  published unchanged, and a test checks both).
- Tests use the fake PIN `test-pin-000000` only. Never put a real PIN anywhere in this repo.
