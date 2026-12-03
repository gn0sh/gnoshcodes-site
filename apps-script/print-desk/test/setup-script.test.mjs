// Tests for setup/setup-print-desk.mjs (Brian's one-click clasp setup) and setup/bundle.mjs.
// clasp is replaced by test/setup-fixtures/fake-clasp.mjs (PD_CLASP); nothing here reaches Google.
import { test } from "node:test";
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
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const CODE_SHA = sha(path.join(ROOT, "dist", "Code.gs"));
const MANIFEST_SHA = sha(path.join(ROOT, "appsscript.json"));

function ctx() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pd-setup-test-")));
  const tmp = path.join(root, "tmp");
  fs.mkdirSync(tmp);
  return { root, tmp, stateDir: path.join(root, "state"), resultFile: path.join(root, "cleanup", "result.json"),
    log: path.join(root, "clasp.log") };
}
function envFor(c, extra = {}) {
  return { ...process.env, PD_CLASP: FAKE, PD_STATE_DIR: c.stateDir, PD_RESULT_FILE: c.resultFile,
    PD_SKIP_REVOKE: "1", PD_NO_BROWSER: "1", PD_SKIP_API_PREFLIGHT: "1", FAKE_CLASP_LOG: c.log,
    TMPDIR: c.tmp, TEMP: c.tmp, TMP: c.tmp, ...extra };
}
function run(c, { args = [], input = "\n", env = {} } = {}) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: "utf8", env: envFor(c, env), timeout: 60000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
function runAsync(c, { args = [], input = "\n", env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: envFor(c, env) });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}
const calls = (c) => (fs.existsSync(c.log) ? fs.readFileSync(c.log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const optOf = (argv, flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
function assertNoTokens(...texts) {
  for (const t of texts) {
    assert.ok(!t.includes(FAKE_ACCESS), "access token leaked");
    assert.ok(!t.includes(FAKE_REFRESH), "refresh token leaked");
    assert.ok(!t.includes("FAKE-access-token") && !t.includes("FAKE-refresh-token"), "token fragment leaked");
  }
}

test("fresh run creates the Sheet script, pushes exactly the two files and deploys", () => {
  const c = ctx();
  const r = run(c);
  assert.equal(r.code, 0, r.out + r.err);
  const cs = calls(c);
  assert.deepEqual(cs.map((x) => x.cmd), ["login", "create-script", "push", "create-deployment"]);

  const create = cs[1];
  assert.equal(fs.realpathSync(create.cwd), fs.realpathSync(c.stateDir));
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

  assert.match(r.out, /Step 1 of 7: /);
  assert.match(r.out, /Step 7 of 7: /);
  assert.match(r.out, /Press Enter to go on, or close this window to stop\./);
  assert.match(r.out, /create a new Google Sheet called "Print Desk inbox"/);
  assert.match(r.out, /Your browser opens\. Pick your Google account and click Allow\./);
  assert.match(r.out, /click Print desk > Set up the desk/);
  assert.ok(r.out.includes(d.sheetUrl), "prints the Sheet address when the browser is stubbed");
  assertNoTokens(r.out, r.err, fs.readFileSync(c.resultFile, "utf8"));
});

test("second run updates the same deployment with -i and never calls create-script", () => {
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
  assert.match(r.out, /Step 6 of 6: /);
  assert.match(r.out, /Done\. Your Print Desk is updated; nothing else to do\./);
  assert.match(r.out, /Authorization required/);
  const d = readJson(path.join(c.stateDir, "deployment.json"));
  assert.equal(d.execUrl, `https://script.google.com/macros/s/${FAKE_DEPLOYMENT_ID}/exec`);
  assert.equal(readJson(c.resultFile).mode, "update");
  assert.equal(readJson(c.resultFile).scopesChanged, false);
});

test("an update whose saved scopes differ asks for the Set up click again", () => {
  const c = ctx();
  assert.equal(run(c).code, 0);
  const dFile = path.join(c.stateDir, "deployment.json");
  const d = readJson(dFile);
  fs.writeFileSync(dFile, JSON.stringify({ ...d, oauthScopes: ["https://www.googleapis.com/auth/old"] }));
  const r = run(c);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /changed permissions/);
  assert.match(r.out, /click Print desk > Set up the desk/);
  assert.equal(readJson(c.resultFile).scopesChanged, true);
});

test("API setting off: opens the settings page, waits for Enter, then retries and succeeds", () => {
  const c = ctx();
  const off = path.join(c.root, "api-off");
  fs.writeFileSync(off, "1");
  const r = run(c, { input: "\n\n", env: { FAKE_API_OFF_FILE: off } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(calls(c).filter((x) => x.cmd === "create-script").length, 2);
  assert.ok(r.out.includes("https://script.google.com/home/usersettings"));
  assert.match(r.out, /Turn on Google Apps Script API, then come back and press Enter\./);
  assert.equal(readJson(c.resultFile).ok, true);
});

test("API setting still off after three asks: fails with a clear result", () => {
  const c = ctx();
  const off = path.join(c.root, "api-off");
  fs.writeFileSync(off, "9");
  const r = run(c, { input: "\n\n\n\n\n", env: { FAKE_API_OFF_FILE: off } });
  assert.equal(r.code, 1);
  assert.equal(calls(c).filter((x) => x.cmd === "create-script").length, 4);
  const res = readJson(c.resultFile);
  assert.equal(res.ok, false);
  assert.equal(res.step, "create-script");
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

test("--check looks around and runs clasp --version, but writes nothing", () => {
  const c = ctx();
  const r = run(c, { args: ["--check"], input: "" });
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(calls(c).map((x) => x.cmd), ["--version"]);
  assert.match(r.out, /clasp 3\.4\.1 \(OK\)/);
  assert.match(r.out, /SHA-256 [0-9a-f]{64}/);
  assert.ok(r.out.includes(CODE_SHA));
  assert.match(r.out, /Check passed/);
  assert.ok(!fs.existsSync(c.stateDir), "state folder not created");
  assert.ok(!fs.existsSync(c.resultFile), "no result file");
  assert.deepEqual(fs.readdirSync(c.tmp), []);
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

test("API pre-check: a 403 'has not enabled' answer asks before anything is created", async () => {
  const c = ctx();
  let hits = 0;
  const seenAuth = [];
  const server = http.createServer((req, res) => {
    hits += 1;
    seenAuth.push(req.headers.authorization);
    if (hits === 1) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: 403, message: "User has not enabled the Apps Script API. Enable it by visiting https://script.google.com/home/usersettings then retry." } }));
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: 404, message: "Requested entity was not found." } }));
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const r = await runAsync(c, { input: "\n\n", env: { PD_SKIP_API_PREFLIGHT: "", PD_SCRIPT_API_BASE: base } });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(hits, 2);
    assert.equal(seenAuth[0], `Bearer ${FAKE_ACCESS}`);
    assert.equal(calls(c).filter((x) => x.cmd === "create-script").length, 1, "create-script only after the setting is on");
    assert.match(r.out, /Turn on Google Apps Script API/);
    assertNoTokens(r.out, r.err);
  } finally {
    server.close();
  }
});

test("bundle.mjs copies the four files (CRLF .cmd) and writes CHECKSUMS.txt", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pd-bundle-test-")), "print-desk-setup");
  const r = spawnSync(process.execPath, [BUNDLE], { encoding: "utf8", env: { ...process.env, PD_BUNDLE_OUT: out } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(out).sort(),
    ["CHECKSUMS.txt", "Code.gs", "Set up Print Desk.cmd", "appsscript.json", "setup-print-desk.mjs"].sort());
  const cmd = fs.readFileSync(path.join(out, "Set up Print Desk.cmd"), "utf8");
  assert.ok(cmd.startsWith("@echo off\r\n"));
  assert.ok(!/[^\r]\n/.test(cmd), "every line ends in CRLF");
  assert.match(cmd, /"%NODE_EXE%" "%~dp0setup-print-desk\.mjs" %\*/);
  assert.match(cmd, /\r\npause\r\n/);
  const sums = fs.readFileSync(path.join(out, "CHECKSUMS.txt"), "utf8").trim().split("\n");
  assert.equal(sums.length, 4);
  for (const line of sums) {
    const [hex, name] = line.split("  ");
    assert.equal(hex, sha(path.join(out, name)), name);
  }
  assert.equal(sha(path.join(out, "Code.gs")), CODE_SHA);
  // The bundled copy finds its payload next to itself.
  const c = ctx();
  const chk = spawnSync(process.execPath, [path.join(out, "setup-print-desk.mjs"), "--check"], { encoding: "utf8", env: envFor(c), input: "" });
  assert.equal(chk.status, 0, chk.stdout + chk.stderr);
  assert.match(chk.stdout, /from next to this file/);
});
