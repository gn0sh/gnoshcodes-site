// Tests for setup/setup-print-desk.mjs (Brian's one-click clasp setup) and setup/bundle.mjs.
// clasp is replaced by test/setup-fixtures/fake-clasp.mjs (PD_CLASP) and npm by fake-npm.mjs (PD_NPM_CLI);
// nothing here reaches Google or the npm registry.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  FAKE_ACCESS, FAKE_REFRESH, FAKE_SCRIPT_ID, FAKE_PARENT_ID, FAKE_DEPLOYMENT_ID,
} from "./setup-fixtures/fake-clasp.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = path.join(ROOT, "setup", "setup-print-desk.mjs");
const BUNDLE = path.join(ROOT, "setup", "bundle.mjs");
const FAKE = path.join(ROOT, "test", "setup-fixtures", "fake-clasp.mjs");
const FAKE_NPM = path.join(ROOT, "test", "setup-fixtures", "fake-npm.mjs");
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const CODE_SHA = sha(path.join(ROOT, "dist", "Code.gs"));
const MANIFEST_SHA = sha(path.join(ROOT, "appsscript.json"));
const LOCK_SHA = sha(path.join(ROOT, "setup", "clasp-lock", "package-lock.json"));
const LOCK_HASH8 = crypto.createHash("sha256").update(Buffer.concat([
  fs.readFileSync(path.join(ROOT, "setup", "clasp-lock", "package.json")), Buffer.from("\0"),
  fs.readFileSync(path.join(ROOT, "setup", "clasp-lock", "package-lock.json"))])).digest("hex").slice(0, 8);

const TEMP_ROOTS = [];
after(() => { for (const r of TEMP_ROOTS) fs.rmSync(r, { recursive: true, force: true }); });

function ctx() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pd-setup-test-")));
  TEMP_ROOTS.push(root);
  const tmp = path.join(root, "tmp");
  fs.mkdirSync(tmp);
  return { root, tmp, stateDir: path.join(root, "state"), resultFile: path.join(root, "cleanup", "result.json"),
    log: path.join(root, "clasp.log"), npmLog: path.join(root, "npm.log"), cache: path.join(root, "cache") };
}
function envFor(c, extra = {}) {
  const e = { ...process.env, PD_CLASP: FAKE, PD_STATE_DIR: c.stateDir, PD_RESULT_FILE: c.resultFile,
    PD_SKIP_REVOKE: "1", PD_NO_BROWSER: "1", PD_SKIP_API_PREFLIGHT: "1", PD_SKIP_SCOPE_CHECK: "1", FAKE_CLASP_LOG: c.log,
    FAKE_NPM_LOG: c.npmLog, PD_CLASP_CACHE: c.cache, TMPDIR: c.tmp, TEMP: c.tmp, TMP: c.tmp, ...extra };
  for (const [k, v] of Object.entries(e)) if (v === undefined) delete e[k];
  return e;
}
function run(c, { args = [], input = "\n", env = {} } = {}) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: "utf8", env: envFor(c, env), timeout: 60000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
/**
 * Runs the script like a person at the keyboard: presses Enter only after each "press Enter" prompt has appeared
 * (the script throws away typeahead). `onOut(out, child)` may act on output (e.g. send a signal).
 */
function runInteractive(c, { args = [], env = {}, enters = 99, onOut } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: envFor(c, env) });
    let out = "";
    let err = "";
    let pressed = 0;
    child.stdout.on("data", (d) => {
      out += d;
      const prompts = (out.match(/press Enter/gi) || []).length;
      while (pressed < prompts && pressed < enters) { pressed += 1; child.stdin.write("\n"); }
      if (onOut) onOut(out, child);
    });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code, signal) => resolve({ code, signal, out, err, pressed }));
  });
}
const calls = (c) => (fs.existsSync(c.log) ? fs.readFileSync(c.log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const npmCalls = (c) => (fs.existsSync(c.npmLog) ? fs.readFileSync(c.npmLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const optOf = (argv, flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
function assertNoTokens(...texts) {
  for (const t of texts) {
    assert.ok(!t.includes(FAKE_ACCESS), "access token leaked");
    assert.ok(!t.includes(FAKE_REFRESH), "refresh token leaked");
    assert.ok(!t.includes("FAKE-access-token") && !t.includes("FAKE-refresh-token"), "token fragment leaked");
  }
}
async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try { return await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}
const readBody = (req) => new Promise((r) => { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => r(b)); });

test("fresh run creates the Sheet script, pushes exactly the two files and deploys", () => {
  const c = ctx();
  const r = run(c);
  assert.equal(r.code, 0, r.out + r.err);
  const cs = calls(c);
  assert.deepEqual(cs.map((x) => x.cmd), ["login", "create-script", "push", "create-deployment"]);

  const create = cs[1];
  assert.equal(create.cwd, c.stateDir);
  const tail = create.argv.slice(create.argv.indexOf("--json"));
  assert.deepEqual(tail, ["--json", "create-script", "--type", "sheets", "--title", "Print Desk inbox", "--rootDir", "src"]);
  assert.equal(optOf(create.argv, "-P"), c.stateDir);

  const push = cs[2];
  assert.ok(push.argv.includes("push") && push.argv.includes("-f"));
  assert.deepEqual(push.pushed, ["Code.gs", "appsscript.json"]);
  assert.deepEqual(push.pushedSha, { "Code.gs": CODE_SHA, "appsscript.json": MANIFEST_SHA });

  const dep = cs[3];
  assert.equal(optOf(dep.argv, "-d"), "Print Desk");
  assert.ok(!dep.argv.includes("-i"));
  assert.ok(dep.argv.includes("--json"));

  const d = readJson(path.join(c.stateDir, "deployment.json"));
  assert.equal(d.deploymentId, FAKE_DEPLOYMENT_ID);
  assert.equal(d.execUrl, `https://script.google.com/macros/s/${FAKE_DEPLOYMENT_ID}/exec`);
  assert.equal(d.scriptId, FAKE_SCRIPT_ID);
  assert.equal(d.sheetUrl, `https://docs.google.com/spreadsheets/d/${FAKE_PARENT_ID}/edit`);
  assert.equal(d.codeSha256, CODE_SHA);
  assert.ok(!Number.isNaN(Date.parse(d.at)));

  const res = readJson(c.resultFile);
  assert.equal(res.ok, true);
  assert.equal(res.mode, "new");
  for (const k of ["deploymentId", "execUrl", "scriptId", "sheetUrl", "codeSha256"]) assert.equal(res[k], d[k], k);
  assert.ok(!("error" in res));
  assert.equal(res.revoked, "skipped");
  assert.equal(res.authFolderDeleted, true);

  assert.match(r.out, /Step 1 of 8: /);
  assert.match(r.out, /Step 8 of 8: /);
  assert.match(r.out, /Press Enter to go on, or close this window to stop\./);
  assert.match(r.out, /create a new Google Sheet called "Print Desk inbox"/);
  assert.match(r.out, /Your browser opens\. Pick your Google account\. If Google shows boxes to tick, tick EVERY box/);
  assert.match(r.out, /type your PIN twice and click Save/);
  assert.ok(r.out.includes(d.sheetUrl), "prints the Sheet address when the browser is stubbed");
  assert.ok(!/myaccount\.google\.com/.test(r.out));
  assertNoTokens(r.out, r.err, fs.readFileSync(c.resultFile, "utf8"));
});

test("update with unchanged code reuses the deployment id (-i), skips create-script, nothing else to do", () => {
  const c = ctx();
  assert.equal(run(c).code, 0);
  fs.rmSync(c.log);
  const r = run(c);
  assert.equal(r.code, 0, r.out + r.err);
  const cs = calls(c);
  assert.deepEqual(cs.map((x) => x.cmd), ["login", "push", "create-deployment"]);
  assert.equal(optOf(cs[2].argv, "-i"), FAKE_DEPLOYMENT_ID);
  assert.deepEqual(cs[1].pushed, ["Code.gs", "appsscript.json"]);
  assert.match(r.out, /update your existing Print Desk \(same web address\)/);
  assert.match(r.out, /Step 7 of 7: /);
  assert.match(r.out, /Done\. Your Print Desk is updated; nothing else to do\./);
  assert.match(r.out, /Authorization required/);
  const res = readJson(c.resultFile);
  assert.equal(res.mode, "update");
  assert.equal(res.codeChanged, false);
  assert.equal(res.scopesChanged, false);
  assert.equal(res.execUrl, `https://script.google.com/macros/s/${FAKE_DEPLOYMENT_ID}/exec`);
});

test("update with changed code tells him to re-run Set up the desk and Close the PIN window", () => {
  const c = ctx();
  assert.equal(run(c).code, 0);
  const dFile = path.join(c.stateDir, "deployment.json");
  fs.writeFileSync(dFile, JSON.stringify({ ...readJson(dFile), codeSha256: "0".repeat(64) }));
  const r = run(c);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /click Print desk > Set up the desk\. When the PIN window opens, click Close \(your PIN stays the same\)\./);
  assert.ok(!/type your PIN twice/.test(r.out));
  assert.ok(!/nothing else to do/.test(r.out));
  assert.equal(readJson(c.resultFile).codeChanged, true);
  assert.equal(readJson(dFile).codeSha256, CODE_SHA);
});

test("update whose saved scopes differ also asks for Allow", () => {
  const c = ctx();
  assert.equal(run(c).code, 0);
  const dFile = path.join(c.stateDir, "deployment.json");
  fs.writeFileSync(dFile, JSON.stringify({ ...readJson(dFile), oauthScopes: ["https://www.googleapis.com/auth/old"] }));
  const r = run(c);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Set up the desk\. Google asks for permission: click Allow/);
  assert.match(r.out, /click Close/);
  assert.equal(readJson(c.resultFile).scopesChanged, true);
});

test("finish mode: .clasp.json without deployment.json pushes and makes a new deployment", () => {
  const c = ctx();
  fs.mkdirSync(c.stateDir);
  fs.writeFileSync(path.join(c.stateDir, ".clasp.json"),
    JSON.stringify({ scriptId: FAKE_SCRIPT_ID, parentId: FAKE_PARENT_ID, rootDir: "elsewhere" }));
  const r = run(c);
  assert.equal(r.code, 0, r.out + r.err);
  const cs = calls(c);
  assert.deepEqual(cs.map((x) => x.cmd), ["login", "push", "create-deployment"]);
  assert.ok(!cs[2].argv.includes("-i"));
  assert.deepEqual(cs[1].pushed, ["Code.gs", "appsscript.json"]);
  assert.equal(readJson(path.join(c.stateDir, ".clasp.json")).rootDir, "src");
  assert.match(r.out, /a script \(1FakeScriptId_\w+\) that isn't published yet/);
  assert.match(r.out, /Step 7 of 7: /);
  assert.match(r.out, /type your PIN twice and click Save/);
  const res = readJson(c.resultFile);
  assert.equal(res.mode, "finish");
  assert.equal(res.ok, true);
});

test("a symlinked state folder is resolved to its real path before clasp sees it", () => {
  const c = ctx();
  const real = path.join(c.root, "real-state");
  fs.mkdirSync(real);
  fs.symlinkSync(real, c.stateDir, "dir");
  const r = run(c);
  assert.equal(r.code, 0, r.out + r.err);
  for (const x of calls(c).slice(1)) {
    assert.equal(optOf(x.argv, "-P"), real, x.cmd);
    assert.equal(x.cwd, real, x.cmd);
  }
  assert.ok(fs.existsSync(path.join(real, "deployment.json")));
});

test("API setting off at create-script: opens the settings page, waits for Enter, retries and succeeds", async () => {
  const c = ctx();
  const off = path.join(c.root, "api-off");
  fs.writeFileSync(off, "1");
  const r = await runInteractive(c, { env: { FAKE_API_OFF_FILE: off } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.pressed, 2);
  assert.equal(calls(c).filter((x) => x.cmd === "create-script").length, 2);
  assert.ok(r.out.includes("https://script.google.com/home/usersettings"));
  assert.match(r.out, /Turn on Google Apps Script API, then come back and press Enter\./);
  assert.equal(readJson(c.resultFile).ok, true);
});

test("typeahead is discarded: an Enter sent before the API prompt doesn't answer it", async () => {
  const c = ctx();
  const off = path.join(c.root, "api-off");
  fs.writeFileSync(off, "1");
  // Two Enters at once: the second arrives before the API prompt and must be thrown away, so stdin then ends.
  const r = run(c, { input: "\n\n", env: { FAKE_API_OFF_FILE: off } });
  assert.equal(r.code, 1);
  assert.equal(calls(c).filter((x) => x.cmd === "create-script").length, 1);
  assert.equal(readJson(c.resultFile).step, "api-setting");
});

test("API setting still off after three asks: fails with a clear result", async () => {
  const c = ctx();
  const off = path.join(c.root, "api-off");
  fs.writeFileSync(off, "9");
  const r = await runInteractive(c, { env: { FAKE_API_OFF_FILE: off } });
  assert.equal(r.code, 1);
  assert.equal(calls(c).filter((x) => x.cmd === "create-script").length, 4);
  const res = readJson(c.resultFile);
  assert.equal(res.ok, false);
  assert.equal(res.step, "create-script");
});

test("API pre-check: a 403 'has not enabled' answer asks before anything is created", async () => {
  const c = ctx();
  let hits = 0;
  const seenAuth = [];
  await withServer((req, res) => {
    hits += 1;
    seenAuth.push(req.headers.authorization);
    if (hits === 1) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: 403, message: "User has not enabled the Apps Script API. Enable it by visiting https://script.google.com/home/usersettings then retry." } }));
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: 404, message: "Requested entity was not found." } }));
    }
  }, async (base) => {
    const r = await runInteractive(c, { env: { PD_SKIP_API_PREFLIGHT: undefined, PD_SCRIPT_API_BASE: base } });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(hits, 2);
    assert.equal(seenAuth[0], `Bearer ${FAKE_ACCESS}`);
    assert.equal(calls(c).filter((x) => x.cmd === "create-script").length, 1, "create-script only after the setting is on");
    assert.match(r.out, /Turn on Google Apps Script API/);
    assertNoTokens(r.out, r.err);
  });
});

// ---------- granted-permission (scope) check after sign-in ----------
const S = (n) => `https://www.googleapis.com/auth/${n}`;
const ALL_SCOPES = ["script.deployments", "script.projects", "script.webapp.deploy", "drive.metadata.readonly", "drive.file",
  "service.management", "logging.read", "userinfo.email", "userinfo.profile", "cloud-platform"].map(S).join(" ");
const PARTIAL_SCOPES = ["script.deployments", "script.webapp.deploy", "drive.file", "userinfo.email"].map(S).join(" ");
/** One local server for tokeninfo (answers from `grants`, one per call, last one repeats) and revoke. */
function scopeServer(grants, seen) {
  return async (req, res) => {
    const body = await readBody(req);
    if (req.url.startsWith("/revoke")) { seen.revokes.push(body); res.writeHead(200); res.end("{}"); return; }
    seen.tokeninfo.push({ url: req.url, method: req.method, body, at: seen.revokes.length });
    const g = grants[Math.min(seen.tokeninfo.length - 1, grants.length - 1)];
    if (g === 500) { res.writeHead(500); res.end("oops"); return; }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ azp: "x", aud: "x", scope: g, expires_in: "3599" }));
  };
}
const scopeEnv = (base) => ({ PD_SKIP_SCOPE_CHECK: undefined, PD_TOKENINFO_URL: `${base}/tokeninfo`,
  PD_SKIP_REVOKE: undefined, PD_REVOKE_URL: `${base}/revoke` });

test("scope check: full grant goes straight on; the token is sent in a POST body, never in the URL", async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  await withServer(scopeServer([ALL_SCOPES], seen), async (base) => {
    const r = await runInteractive(c, { env: scopeEnv(base) });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(seen.tokeninfo.length, 1);
    assert.equal(seen.tokeninfo[0].method, "POST");
    assert.equal(seen.tokeninfo[0].url, "/tokeninfo");
    assert.equal(seen.tokeninfo[0].body, new URLSearchParams({ access_token: FAKE_ACCESS }).toString());
    assert.deepEqual(calls(c).map((x) => x.cmd), ["login", "create-script", "push", "create-deployment"]);
    const res = readJson(c.resultFile);
    assert.equal(res.ok, true);
    assert.equal(res.scopeCheck, "ok");
    assert.ok(!("missingScopes" in res) && !("signIns" in res));
    assert.equal(res.revoked, true);
    assertNoTokens(r.out, r.err, JSON.stringify(res));
  });
});

test("scope check: a box left unticked signs out, explains, signs in again, then updates (Dec 5 failure)", async () => {
  const c = ctx();
  assert.equal(run(c).code, 0); // an existing desk: this is an update run like Brian's
  fs.rmSync(c.log);
  const seen = { tokeninfo: [], revokes: [] };
  await withServer(scopeServer([PARTIAL_SCOPES, ALL_SCOPES], seen), async (base) => {
    const r = await runInteractive(c, { env: scopeEnv(base) });
    assert.equal(r.code, 0, r.out + r.err);
    assert.deepEqual(calls(c).map((x) => x.cmd), ["login", "login", "push", "create-deployment"],
      "nothing is pushed until the second sign-in holds every permission");
    assert.equal(seen.tokeninfo[1].at, 1, "the partial grant was revoked before the second sign-in was checked");
    assert.equal(seen.revokes.length, 2, "both sign-ins revoked");
    assert.match(r.out, /Most likely a box was left unticked/);
    assert.match(r.out, /Missing: script\.projects\)/);
    assert.match(r.out, /Nothing was changed\. This computer was signed out again\./);
    assert.match(r.out, /make sure EVERY box on that page is\n\s*ticked/);
    assert.match(r.out, /All permissions granted this time\./);
    const res = readJson(c.resultFile);
    assert.equal(res.ok, true);
    assert.equal(res.mode, "update");
    assert.equal(res.scopeCheck, "ok");
    assert.equal(res.signIns, 2);
    assert.ok(!("missingScopes" in res));
    assert.equal(res.revoked, true);
    assert.equal(res.authFolderDeleted, true);
    assert.ok(!("earlierRevokeUnconfirmed" in res));
    assert.deepEqual(fs.readdirSync(c.tmp), []);
    assertNoTokens(r.out, r.err, JSON.stringify(res));
  });
});

test("scope check: three partial grants stop before any change, signed out, with a clear result", async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  await withServer(scopeServer([PARTIAL_SCOPES], seen), async (base) => {
    const r = await runInteractive(c, { env: scopeEnv(base) });
    assert.equal(r.code, 1, r.out + r.err);
    assert.deepEqual(calls(c).map((x) => x.cmd), ["login", "login", "login"]);
    assert.equal(seen.revokes.length, 3);
    const res = readJson(c.resultFile);
    assert.equal(res.ok, false);
    assert.equal(res.step, "scopes");
    assert.deepEqual(res.missingScopes, ["script.projects"]);
    assert.match(res.error, /after 3 sign-ins\. Nothing was changed\./);
    assert.equal(res.signIns, 3);
    assert.equal((r.out.match(/Next: your browser opens/g) || []).length, 2, "no 'next' promise after the last try");
    assert.ok(!fs.existsSync(path.join(c.stateDir, ".clasp.json")));
    assert.deepEqual(fs.readdirSync(c.tmp), []);
    assertNoTokens(r.out, r.err, JSON.stringify(res));
  });
});

test("scope check: a new desk also needs drive.file", async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  const noDrive = ALL_SCOPES.split(" ").filter((x) => x !== S("drive.file")).join(" ");
  await withServer(scopeServer([noDrive, ALL_SCOPES], seen), async (base) => {
    const r = await runInteractive(c, { env: scopeEnv(base) });
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /Missing: drive\.file\)/);
    assert.deepEqual(calls(c).map((x) => x.cmd), ["login", "login", "create-script", "push", "create-deployment"]);
  });
});

test("scope check: closing the window at the re-sign-in prompt stops with nothing changed", async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  await withServer(scopeServer([PARTIAL_SCOPES], seen), async (base) => {
    const r = await runInteractive(c, { env: scopeEnv(base), enters: 1,
      onOut: (out, child) => { if (/open Google's page again/.test(out)) child.stdin.end(); } });
    assert.equal(r.code, 1, r.out + r.err);
    assert.deepEqual(calls(c).map((x) => x.cmd), ["login"]);
    const res = readJson(c.resultFile);
    assert.equal(res.step, "scopes");
    assert.match(res.error, /Stopped before signing in again/);
    assert.equal(seen.revokes.length, 1);
  });
});

test("scope check: a re-check that can't be read doesn't claim all permissions were granted", async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  await withServer(scopeServer([PARTIAL_SCOPES, 500], seen), async (base) => {
    const r = await runInteractive(c, { env: scopeEnv(base) });
    assert.equal(r.code, 0, r.out + r.err);
    assert.doesNotMatch(r.out, /All permissions granted/);
    const res = readJson(c.resultFile);
    assert.equal(res.scopeCheck, "not-checked");
    assert.equal(res.signIns, 2);
    assert.deepEqual(res.missingScopes, ["script.projects"]);
  });
});

test("scope check: an unconfirmed sign-out between tries isn't called 'signed out' and needs no manual step", async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  const inner = scopeServer([PARTIAL_SCOPES, ALL_SCOPES], seen);
  await withServer(async (req, res) => {
    // Every revoke of the first (partial) sign-in fails; the final one succeeds.
    if (req.url.startsWith("/revoke") && seen.tokeninfo.length < 2) { await readBody(req); res.writeHead(400); res.end("{}"); return; }
    return inner(req, res);
  }, async (base) => {
    const r = await runInteractive(c, { env: scopeEnv(base) });
    assert.equal(r.code, 0, r.out + r.err);
    assert.doesNotMatch(r.out, /signed out again/);
    assert.doesNotMatch(r.out, /myaccount\.google\.com/);
    const res = readJson(c.resultFile);
    assert.ok(!("earlierRevokeUnconfirmed" in res), "the earlier grant was revoked on retry at the end");
    assert.equal(res.revoked, true);
  });
});

test("scope check: three partial grants whose sign-outs all fail tell Brian to remove clasp", async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  await withServer(async (req, res) => {
    if (req.url.startsWith("/revoke")) { await readBody(req); res.writeHead(400); res.end("{}"); return; }
    return scopeServer([PARTIAL_SCOPES], seen)(req, res);
  }, async (base) => {
    const r = await runInteractive(c, { env: scopeEnv(base) });
    assert.equal(r.code, 1, r.out + r.err);
    assert.equal((r.out.match(/remove clasp at https:\/\/myaccount\.google\.com\/permissions/g) || []).length, 1);
    const res = readJson(c.resultFile);
    assert.equal(res.earlierRevokeUnconfirmed, true);
    assertNoTokens(r.out, r.err, JSON.stringify(res));
  });
});

test("scope check: an earlier grant whose revoke failed is retried on its own at the end (distinct tokens)", async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  const inner = scopeServer([PARTIAL_SCOPES, ALL_SCOPES], seen);
  await withServer(async (req, res) => {
    if (req.url.startsWith("/revoke") && seen.tokeninfo.length < 2) { await readBody(req); res.writeHead(400); res.end("{}"); return; }
    return inner(req, res);
  }, async (base) => {
    const r = await runInteractive(c, { env: { ...scopeEnv(base), FAKE_VARY_TOKENS: "1" } });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(seen.tokeninfo[1].body, new URLSearchParams({ access_token: `${FAKE_ACCESS}-2` }).toString());
    const tok = (b) => new URLSearchParams(b).get("token");
    assert.ok(seen.revokes.map(tok).includes(FAKE_REFRESH), "first grant retried");
    assert.ok(seen.revokes.map(tok).includes(`${FAKE_REFRESH}-2`), "second grant revoked");
    const res = readJson(c.resultFile);
    assert.ok(!("earlierRevokeUnconfirmed" in res));
    assert.doesNotMatch(r.out, /myaccount\.google\.com/);
    assertNoTokens(r.out, r.err, JSON.stringify(res));
  });
});

test("scope check: an earlier token Google calls invalid_token (already revoked) counts as signed out", async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  const revoked = new Set();
  await withServer(async (req, res) => {
    if (req.url.startsWith("/revoke")) {
      const b = await readBody(req);
      seen.revokes.push(b);
      // A blip on the first sign-in's revoke; afterwards one revoke ends the whole grant (both tokens).
      if (seen.tokeninfo.length < 2) { res.writeHead(503); res.end("{}"); return; }
      if (revoked.size) { res.writeHead(400); res.end('{"error":"invalid_token"}'); return; }
      revoked.add(b); res.writeHead(200); res.end("{}"); return;
    }
    return scopeServer([PARTIAL_SCOPES, ALL_SCOPES], seen)(req, res);
  }, async (base) => {
    const r = await runInteractive(c, { env: { ...scopeEnv(base), FAKE_VARY_TOKENS: "1" } });
    assert.equal(r.code, 0, r.out + r.err);
    assert.doesNotMatch(r.out, /myaccount\.google\.com/);
    const res = readJson(c.resultFile);
    assert.equal(res.revoked, true);
    assert.ok(!("earlierRevokeUnconfirmed" in res));
  });
});

test("scope check: Ctrl+C while every revoke hangs still exits in time with a result file and the warning", { skip: process.platform === "win32" }, async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  await withServer(async (req, res) => {
    if (req.url.startsWith("/revoke")) { seen.revokes.push(await readBody(req)); return; } // never answers
    return scopeServer([PARTIAL_SCOPES, ALL_SCOPES], seen)(req, res);
  }, async (base) => {
    let sentAt = 0;
    const r = await runInteractive(c, { env: { ...scopeEnv(base), FAKE_VARY_TOKENS: "1", FAKE_HANG_AT: "push" },
      onOut: (out, child) => { if (!sentAt && /Uploading the Print Desk code/.test(out)) { sentAt = Date.now(); child.kill("SIGINT"); } } });
    const took = Date.now() - sentAt;
    assert.equal(r.code, 130, r.out + r.err);
    assert.ok(took < 3500, `exited after ${took} ms`);
    const res = readJson(c.resultFile);
    assert.equal(res.interrupted, true);
    assert.equal(res.earlierRevokeUnconfirmed, true);
    assert.match(r.out, /remove clasp at https:\/\/myaccount\.google\.com\/permissions/);
    assertNoTokens(r.out, r.err, JSON.stringify(res));
  });
});

test("scope check: Ctrl+C after an unconfirmed earlier sign-out tells Brian to remove clasp", { skip: process.platform === "win32" }, async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  await withServer(async (req, res) => {
    if (req.url.startsWith("/revoke")) { await readBody(req); res.writeHead(400); res.end("{}"); return; }
    return scopeServer([PARTIAL_SCOPES], seen)(req, res);
  }, async (base) => {
    let sent = false;
    const r = await runInteractive(c, { env: scopeEnv(base), enters: 1,
      onOut: (out, child) => { if (!sent && /open Google's page again, or close/.test(out)) { sent = true; child.kill("SIGINT"); } } });
    assert.equal(r.code, 130, r.out + r.err);
    assert.match(r.out, /remove clasp at https:\/\/myaccount\.google\.com\/permissions/);
    assert.equal(readJson(c.resultFile).earlierRevokeUnconfirmed, true);
  });
});

test("scope check: Ctrl+C at the re-sign-in prompt stops cleanly with no temp sign-in left", { skip: process.platform === "win32" }, async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  await withServer(scopeServer([PARTIAL_SCOPES], seen), async (base) => {
    let sent = false;
    const r = await runInteractive(c, { env: scopeEnv(base), enters: 1,
      onOut: (out, child) => { if (!sent && /open Google's page again, or close/.test(out)) { sent = true; child.kill("SIGINT"); } } });
    assert.equal(r.code, 130, r.out + r.err);
    assert.deepEqual(calls(c).map((x) => x.cmd), ["login"]);
    const res = readJson(c.resultFile);
    assert.equal(res.ok, false);
    assert.equal(res.interrupted, true);
    assert.deepEqual(fs.readdirSync(c.tmp).filter((d) => d.startsWith("print-desk-auth-")), []);
    assertNoTokens(r.out, r.err, JSON.stringify(res));
  });
});

test("scope check: if Google's answer can't be read, the run goes on as before", async () => {
  const c = ctx();
  const seen = { tokeninfo: [], revokes: [] };
  await withServer(scopeServer([500], seen), async (base) => {
    const r = await runInteractive(c, { env: scopeEnv(base) });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(readJson(c.resultFile).scopeCheck, "not-checked");
    assert.deepEqual(calls(c).map((x) => x.cmd), ["login", "create-script", "push", "create-deployment"]);
  });
});

test("a push refused for missing scopes says to tick every box", () => {
  const c = ctx();
  const r = run(c, { env: { FAKE_FAIL_AT: "push", FAKE_FAIL_MSG: "GaxiosError: Request had insufficient authentication scopes." } });
  assert.equal(r.code, 1);
  const res = readJson(c.resultFile);
  assert.equal(res.step, "push");
  assert.match(res.error, /a box left unticked .*tick every box/s);
});

test("clasp failure writes ok:false with the step, exits 1, redacts tokens and removes the temp auth folder", () => {
  const c = ctx();
  const r = run(c, { env: { FAKE_FAIL_AT: "push" } });
  assert.equal(r.code, 1);
  const res = readJson(c.resultFile);
  assert.equal(res.ok, false);
  assert.equal(res.step, "push");
  assert.match(res.error, /GaxiosError/);
  assert.match(res.error, /\[redacted\]/);
  assertNoTokens(r.out, r.err, JSON.stringify(res));
  assert.deepEqual(fs.readdirSync(c.tmp), [], "temp auth folder removed");
  assert.ok(!fs.existsSync(path.join(c.stateDir, "deployment.json")));
});

test("failed login: stops at the login step, creates nothing, leaves no temp folder", () => {
  const c = ctx();
  const r = run(c, { env: { FAKE_FAIL_AT: "login" } });
  assert.equal(r.code, 1);
  assert.deepEqual(calls(c).map((x) => x.cmd), ["login"]);
  const res = readJson(c.resultFile);
  assert.equal(res.ok, false);
  assert.equal(res.step, "login");
  assert.equal(res.revoked, null, "no token was ever written");
  assert.deepEqual(fs.readdirSync(c.tmp), []);
  assertNoTokens(r.out, r.err, JSON.stringify(res));
});

test("revoke: posts the refresh token once and records revoked:true", async () => {
  const c = ctx();
  const bodies = [];
  await withServer(async (req, res) => {
    bodies.push(await readBody(req));
    res.writeHead(200);
    res.end("{}");
  }, async (base) => {
    const r = await runInteractive(c, { env: { PD_SKIP_REVOKE: undefined, PD_REVOKE_URL: `${base}/revoke` } });
    assert.equal(r.code, 0, r.out + r.err);
    assert.deepEqual(bodies, [new URLSearchParams({ token: FAKE_REFRESH }).toString()]);
    assert.equal(readJson(c.resultFile).revoked, true);
    assert.ok(!/myaccount\.google\.com/.test(r.out));
    assertNoTokens(r.out, r.err);
  });
});

test("revoke refused: records revoked:false and prints the permissions-page line", async () => {
  const c = ctx();
  let hits = 0;
  await withServer((req, res) => { hits += 1; res.writeHead(400); res.end('{"error":"invalid_token"}'); }, async (base) => {
    const r = await runInteractive(c, { env: { PD_SKIP_REVOKE: undefined, PD_REVOKE_URL: `${base}/revoke` } });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(hits, 2, "tries the refresh token, then the access token");
    const res = readJson(c.resultFile);
    assert.equal(res.ok, true);
    assert.equal(res.revoked, false);
    assert.match(r.out, /remove clasp at https:\/\/myaccount\.google\.com\/permissions/);
    assertNoTokens(r.out, r.err, JSON.stringify(res));
  });
});

test("interrupt mid-run: kills clasp, deletes the temp sign-in, records the step", { skip: process.platform === "win32" }, async () => {
  const c = ctx();
  let sent = false;
  const r = await runInteractive(c, {
    env: { FAKE_HANG_AT: "push" },
    onOut: (out, child) => {
      if (!sent && /Uploading the Print Desk code/.test(out)) {
        sent = true;
        // Give the fake clasp a moment to start, then stop the setup like a closed window.
        setTimeout(() => child.kill("SIGTERM"), 300);
      }
    },
  });
  assert.equal(r.code, 130, r.out + r.err);
  assert.deepEqual(fs.readdirSync(c.tmp), [], "temp auth folder removed");
  const pushPid = calls(c).find((x) => x.cmd === "push").pid;
  await new Promise((res) => setTimeout(res, 200));
  // Dead means gone, or a zombie nobody reaped yet (its parent, the setup, has exited; containers may lack an init).
  const alive = () => {
    try { process.kill(pushPid, 0); } catch { return false; }
    try { return fs.readFileSync(`/proc/${pushPid}/stat`, "utf8").split(") ")[1][0] !== "Z"; } catch { return true; }
  };
  assert.equal(alive(), false, "clasp child was killed");
  const res = readJson(c.resultFile);
  assert.equal(res.ok, false);
  assert.equal(res.step, "interrupted");
});

test("the -A auth file lives in a fresh temp folder that is gone afterwards; no token leaks anywhere", () => {
  const c = ctx();
  const r = run(c);
  assert.equal(r.code, 0, r.out + r.err);
  const cs = calls(c);
  const authPaths = new Set(cs.map((x) => optOf(x.argv, "-A")));
  assert.equal(authPaths.size, 1);
  const [authFile] = authPaths;
  assert.equal(path.basename(authFile), ".clasprc.json");
  assert.ok(path.dirname(authFile).startsWith(c.tmp + path.sep), `${authFile} not under ${c.tmp}`);
  assert.ok(cs.slice(1).every((x) => x.authExists), "later calls saw the auth file");
  assert.ok(!fs.existsSync(path.dirname(authFile)), "temp auth folder deleted");
  assert.deepEqual(fs.readdirSync(c.tmp), []);
  assert.ok(cs.every((x) => x.argv.includes("-A")), "every clasp call names the temp auth file, never ~/.clasprc.json");
  const stateTexts = fs.readdirSync(c.stateDir, { recursive: true })
    .map((f) => path.join(c.stateDir, f)).filter((p) => fs.statSync(p).isFile()).map((p) => fs.readFileSync(p, "utf8"));
  assert.ok(stateTexts.length >= 4);
  assertNoTokens(r.out, r.err, fs.readFileSync(c.resultFile, "utf8"), ...stateTexts);
});

test("--check with a test clasp looks around, prints checksums and writes nothing", () => {
  const c = ctx();
  const r = run(c, { args: ["--check"], input: "" });
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(calls(c).map((x) => x.cmd), ["--version"]);
  assert.match(r.out, /clasp 3\.4\.1 \(OK\)/);
  assert.ok(r.out.includes(CODE_SHA));
  assert.ok(r.out.includes(`setup-print-desk.mjs SHA-256 ${sha(SCRIPT)}`));
  assert.match(r.out, /Check passed/);
  assert.ok(!fs.existsSync(c.stateDir), "state folder not created");
  assert.ok(!fs.existsSync(c.resultFile), "no result file");
  assert.deepEqual(fs.readdirSync(c.tmp), []);
});

test("--check runs npm ci --ignore-scripts --prefer-offline every time, in place, in a folder named by the lock hash", () => {
  const c = ctx();
  const env = { PD_CLASP: undefined, PD_NPM_CLI: FAKE_NPM };
  const installDir = path.join(c.cache, `clasp-3.4.1-${LOCK_HASH8}`);
  // Leftovers from older layouts and other lock hashes are removed; unrelated folders stay.
  for (const d of ["clasp-3.4.1", "clasp-3.4.1.new-1234", "clasp-3.4.1-deadbeef", "unrelated"]) fs.mkdirSync(path.join(c.cache, d), { recursive: true });
  const r1 = run(c, { args: ["--check"], input: "", env });
  assert.equal(r1.code, 0, r1.out + r1.err);
  assert.ok(r1.out.includes(`clasp lock file      SHA-256 ${LOCK_SHA}`));
  assert.match(r1.out, /clasp ready in .*npm ci checked it against clasp-lock/);
  assert.match(r1.out, /clasp 3\.4\.1 \(OK\)/);
  const n1 = npmCalls(c);
  assert.equal(n1.length, 1);
  for (const a of ["ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"]) assert.ok(n1[0].argv.includes(a), a);
  assert.equal(n1[0].cwd, installDir, "installs in place; nothing is renamed");
  assert.deepEqual(fs.readdirSync(c.cache).sort(), [`clasp-3.4.1-${LOCK_HASH8}`, "unrelated"]);
  assert.ok(!fs.existsSync(c.stateDir));

  // A tampered tree is not trusted: the next run runs npm ci again, which replaces it.
  const bin = path.join(installDir, "node_modules", "@google", "clasp", "build", "src", "index.js");
  fs.writeFileSync(bin, "console.log('tampered');\n");
  fs.writeFileSync(path.join(installDir, ".npmrc"), "registry=http://127.0.0.1:9/\n");
  const r2 = run(c, { args: ["--check"], input: "", env });
  assert.equal(r2.code, 0, r2.out + r2.err);
  assert.equal(npmCalls(c).length, 2, "npm ci on every run");
  assert.equal(sha(bin), sha(FAKE), "tampered file replaced");
  assert.ok(!fs.existsSync(path.join(installDir, ".npmrc")), "a planted .npmrc in the install folder is removed");
});

test("a failed locked install fails the run at clasp-install, before sign-in", () => {
  const c = ctx();
  const r = run(c, { env: { PD_CLASP: undefined, PD_NPM_CLI: FAKE_NPM, FAKE_NPM_FAIL: "1" } });
  assert.equal(r.code, 1);
  assert.deepEqual(calls(c), []);
  assert.equal(readJson(c.resultFile).step, "clasp-install");
});

// ---- secrets/token invariant: deleted first, revoked from memory, leftovers swept, Brian told ----

function plantLeftover(c, name, { pid } = {}) {
  const d = path.join(c.tmp, `print-desk-auth-${name}`);
  fs.mkdirSync(d);
  const refresh = `1//LEFTOVER-refresh-${name}-0123456789`;
  fs.writeFileSync(path.join(d, ".clasprc.json"), JSON.stringify({ tokens: { default: {
    access_token: `ya29.LEFTOVER-access-${name}-0123456789`, refresh_token: refresh } } }));
  if (pid) fs.writeFileSync(path.join(d, "owner.json"), JSON.stringify({ pid }));
  return { dir: d, refresh };
}

test("startup: a sign-in folder left by an earlier run is deleted, then its token revoked, with one line", async () => {
  const c = ctx();
  const old = plantLeftover(c, "OLD1");
  const live = plantLeftover(c, "LIVE", { pid: process.pid }); // the test runner is alive: still in use
  const seen = [];
  await withServer(async (req, res) => {
    const body = new URLSearchParams(await readBody(req));
    seen.push({ token: body.get("token"), oldExists: fs.existsSync(old.dir) });
    res.writeHead(200); res.end("{}");
  }, async (base) => {
    const r = await runInteractive(c, { env: { PD_SKIP_REVOKE: undefined, PD_REVOKE_URL: `${base}/revoke` } });
    assert.equal(r.code, 0, r.out + r.err);
    assert.ok(!fs.existsSync(old.dir), "leftover deleted");
    assert.ok(fs.existsSync(live.dir), "a folder whose run is alive is left alone");
    assert.deepEqual(seen[0], { token: old.refresh, oldExists: false }, "deleted before the revoke");
    assert.ok(!seen.some((s) => s.token.includes("LIVE")));
    assert.match(r.out, /Found 1 sign-in folder\(s\) left by an earlier run: deleted them and signed them out\./);
    assert.ok(!r.out.includes("LEFTOVER-"), "leftover tokens never printed");
    assert.equal(readJson(c.resultFile).leftoverAuthFolders, 1);
  });
  fs.rmSync(live.dir, { recursive: true, force: true });
});

test("startup: a leftover whose revoke fails tells Brian to remove clasp", async () => {
  const c = ctx();
  plantLeftover(c, "OLD2");
  await withServer((req, res) => { res.writeHead(400); res.end("{}"); }, async (base) => {
    const r = await runInteractive(c, { env: { PD_SKIP_REVOKE: undefined, PD_REVOKE_URL: `${base}/revoke` } });
    assert.match(r.out, /signing them out was not confirmed/);
    assert.match(r.out, /To finish: remove clasp at https:\/\/myaccount\.google\.com\/permissions/);
    assert.equal(readJson(c.resultFile).leftoverRevokeUnconfirmed, 1);
  });
});

test("--check only reports leftover sign-in folders: no delete, no revoke", async () => {
  const c = ctx();
  const old = plantLeftover(c, "OLD3");
  let hits = 0;
  await withServer((req, res) => { hits += 1; res.writeHead(200); res.end("{}"); }, async (base) => {
    const r = await runInteractive(c, { args: ["--check"], env: { PD_SKIP_REVOKE: undefined, PD_REVOKE_URL: `${base}/revoke` } });
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /Found 1 sign-in folder\(s\) left by an earlier run; the next setup run signs them out and deletes them\./);
    assert.ok(fs.existsSync(old.dir));
    assert.equal(hits, 0);
  });
});

test("success path: the auth folder is gone before the revoke request is sent", async () => {
  const c = ctx();
  const seen = [];
  await withServer(async (req, res) => {
    await readBody(req);
    seen.push(fs.readdirSync(c.tmp).filter((n) => n.startsWith("print-desk-auth-")).length);
    res.writeHead(200); res.end("{}");
  }, async (base) => {
    const r = await runInteractive(c, { env: { PD_SKIP_REVOKE: undefined, PD_REVOKE_URL: `${base}/revoke` } });
    assert.equal(r.code, 0, r.out + r.err);
    assert.deepEqual(seen, [0]);
    assert.equal(readJson(c.resultFile).revoked, true);
  });
});

test("interrupt: deletes the folder first, revokes from memory, exits within 3 s even if the revoke hangs, starts no new clasp", { skip: process.platform === "win32" }, async () => {
  const c = ctx();
  const seen = [];
  let sentAt = 0;
  await withServer(async (req) => {
    await readBody(req);
    seen.push(fs.readdirSync(c.tmp).filter((n) => n.startsWith("print-desk-auth-")).length);
    // never answer: the revoke can't be confirmed
  }, async (base) => {
    const r = await runInteractive(c, {
      // push "finishes fine" at the moment it is stopped, so without the guard the run would go on to deploy.
      env: { PD_SKIP_REVOKE: undefined, PD_REVOKE_URL: `${base}/revoke`, FAKE_HANG_AT: "push", FAKE_TERM_OK: "1" },
      onOut: (out, child) => {
        if (!sentAt && /Uploading the Print Desk code/.test(out)) {
          sentAt = -1;
          setTimeout(() => { sentAt = Date.now(); child.kill("SIGTERM"); }, 300);
        }
      },
    });
    const took = Date.now() - sentAt;
    assert.equal(r.code, 130, r.out + r.err);
    assert.ok(took < 3000, `exited after ${took} ms`);
    assert.ok(seen.length >= 1 && seen.every((n) => n === 0), "auth folder deleted before any revoke request");
    assert.deepEqual(calls(c).map((x) => x.cmd), ["login", "create-script", "push"], "no clasp started after the signal");
    assert.deepEqual(fs.readdirSync(c.tmp), []);
    assert.match(r.out, /Couldn't confirm this computer is signed out of Google\. To finish: remove clasp at https:\/\/myaccount\.google\.com\/permissions/);
    const res = readJson(c.resultFile);
    assert.equal(res.ok, false);
    assert.equal(res.step, "interrupted");
    assert.equal(res.revoked, false);
    assert.equal(res.authFolderDeleted, true);
    assertNoTokens(r.out, r.err, JSON.stringify(res));
  });
});

test("interrupt after a successful deploy keeps ok:true and the web address, and records the revoke status", { skip: process.platform === "win32" }, async () => {
  const c = ctx();
  let sent = false;
  await withServer(async (req) => { await readBody(req); /* hang: still revoking when stopped */ }, async (base) => {
    const r = await runInteractive(c, {
      env: { PD_SKIP_REVOKE: undefined, PD_REVOKE_URL: `${base}/revoke` },
      onOut: (out, child) => {
        if (!sent && /Signing this computer out of Google and finishing/.test(out)) {
          sent = true;
          setTimeout(() => child.kill("SIGTERM"), 300);
        }
      },
    });
    assert.equal(r.code, 130, r.out + r.err);
    const res = readJson(c.resultFile);
    assert.equal(res.ok, true);
    assert.equal(res.interrupted, true);
    assert.equal(res.execUrl, `https://script.google.com/macros/s/${FAKE_DEPLOYMENT_ID}/exec`);
    assert.equal(res.revoked, false);
    assert.ok(!("step" in res));
    assert.match(r.out, /remove clasp at https:\/\/myaccount\.google\.com\/permissions/);
    assert.deepEqual(fs.readdirSync(c.tmp), []);
  });
});

test("closing stdin at the first prompt stops before any change", () => {
  const c = ctx();
  const r = run(c, { input: "" });
  assert.equal(r.code, 1);
  assert.match(r.out, /Stopped\. Nothing was changed\./);
  assert.deepEqual(calls(c), []);
  assert.ok(!fs.existsSync(c.stateDir));
  assert.ok(!fs.existsSync(c.resultFile));
});

test("the .cmd works from %TEMP%, refuses the current folder for programs and checks the .mjs is next to it", () => {
  const cmd = fs.readFileSync(path.join(ROOT, "setup", "Set up Print Desk.cmd"), "utf8");
  assert.ok(!/[^\r]\n/.test(cmd), "CRLF line endings in the working tree");
  const lines = cmd.split("\r\n");
  const idx = (re) => lines.findIndex((l) => re.test(l));
  assert.ok(idx(/^set "NoDefaultCurrentDirectoryInExePath=1"$/) >= 0);
  assert.ok(idx(/^cd \/d "%TEMP%"$/) >= 0);
  assert.ok(idx(/^cd \/d "%TEMP%"$/) < idx(/where \$PATH:node\.exe/), "leaves the download folder before looking for node");
  assert.ok(!/where node\b/.test(cmd), "where searches PATH only, never the current folder");
  assert.ok(idx(/^set "SETUP_JS=%~dp0setup-print-desk\.mjs"$/) >= 0);
  assert.ok(idx(/^if exist "%SETUP_JS%" goto findnode$/) >= 0);
  assert.match(cmd, /Keep all the Print Desk setup files together in one folder/);
  assert.match(cmd, /\r\n"%NODE_EXE%" "%SETUP_JS%" %\*\r\n/);
});

test("bundle.mjs copies the files and the clasp lock (CRLF .cmd) and writes CHECKSUMS.txt", () => {
  const bundleRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pd-bundle-test-"));
  TEMP_ROOTS.push(bundleRoot);
  const out = path.join(bundleRoot, "print-desk-setup");
  const r = spawnSync(process.execPath, [BUNDLE], { encoding: "utf8", env: { ...process.env, PD_BUNDLE_OUT: out } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(out, { recursive: true }).map((f) => f.split(path.sep).join("/")).sort(),
    ["CHECKSUMS.txt", "Code.gs", "Set up Print Desk.cmd", "appsscript.json", "clasp-lock",
      "clasp-lock/package-lock.json", "clasp-lock/package.json", "setup-print-desk.mjs"].sort());
  const cmd = fs.readFileSync(path.join(out, "Set up Print Desk.cmd"), "utf8");
  assert.ok(cmd.startsWith("@echo off\r\n"));
  assert.ok(!/[^\r]\n/.test(cmd), "every line ends in CRLF");
  const sums = fs.readFileSync(path.join(out, "CHECKSUMS.txt"), "utf8").trim().split("\n");
  assert.equal(sums.length, 6);
  for (const line of sums) {
    const [hex, name] = line.split("  ");
    assert.equal(hex, sha(path.join(out, name)), name);
  }
  assert.equal(sha(path.join(out, "Code.gs")), CODE_SHA);
  assert.equal(sha(path.join(out, "clasp-lock", "package-lock.json")), LOCK_SHA);
  // The bundled copy finds its payload and lock next to itself.
  const c = ctx();
  const chk = spawnSync(process.execPath, [path.join(out, "setup-print-desk.mjs"), "--check"],
    { encoding: "utf8", env: envFor(c, { PD_CLASP: undefined, PD_NPM_CLI: FAKE_NPM }), input: "" });
  assert.equal(chk.status, 0, chk.stdout + chk.stderr);
  assert.match(chk.stdout, /from next to this file/);
  assert.ok(chk.stdout.includes(LOCK_SHA));
});
