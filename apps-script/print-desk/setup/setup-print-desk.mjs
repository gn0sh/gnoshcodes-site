#!/usr/bin/env node
// Print Desk one-click setup: creates (or updates), uploads and deploys the Print Desk Apps Script web app
// with Google's clasp tool. Brian double-clicks "Set up Print Desk.cmd", which runs this file.
//
//   node setup-print-desk.mjs           set up or update (asks for Enter once before changing anything)
//   node setup-print-desk.mjs --check   look around, install/verify the pinned clasp, run clasp --version.
//                                       Writes nothing except the clasp install cache.
//
// Node 20+, no npm dependencies of its own. clasp 3.4.1 and its whole dependency tree are pinned by
// clasp-lock/package-lock.json (integrity hashes) and installed on every run with
// `npm ci --ignore-scripts --prefer-offline` into %LOCALAPPDATA%\gnoshcodes\clasp-3.4.1-<lock hash8>.
// The clasp sign-in lives only in a fresh temp folder (passed with -A, so ~/.clasprc.json is never used); it is
// deleted and then revoked when the run ends, and leftovers of a crashed run are cleaned at the next start.
// This script never asks for, reads or writes the desk PIN.
//
// Environment overrides (for tests and the team; Brian needs none of them):
//   PD_CLASP               path to a clasp stand-in (.js/.mjs runs with this node; skips the locked install)
//   PD_CLASP_CACHE         folder for clasp installs (default %LOCALAPPDATA%\gnoshcodes; one clasp-3.4.1-<hash8> per lock)
//   PD_NPM_CLI             path to npm-cli.js (default: the npm that ships next to this node)
//   PD_STATE_DIR           the local project folder (default: OneDrive\Documents\App Development\print-desk-google)
//   PD_RESULT_FILE         the result file for the team (default: OneDrive\Desktop\cleanup\print-desk-setup-result.json)
//   PD_SKIP_REVOKE=1       don't revoke the clasp token at the end (the temp folder is still deleted)
//   PD_NO_BROWSER=1        print web addresses instead of opening them
//   PD_SKIP_API_PREFLIGHT=1  skip the "is the Apps Script API setting on?" pre-check
//   PD_SKIP_SCOPE_CHECK=1  skip the "did Google grant every permission?" check after sign-in
//   PD_SCRIPT_API_BASE, PD_REVOKE_URL, PD_TOKENINFO_URL   test endpoints; only http://127.0.0.1:<port> is accepted
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const CLASP_VERSION = "3.4.1";
const CLASP_PKG = `@google/clasp@${CLASP_VERSION}`;
const SHEET_TITLE = "Print Desk inbox";
const DEPLOY_DESC = "Print Desk";
const USER_SETTINGS_URL = "https://script.google.com/home/usersettings";
const PERMISSIONS_URL = "https://myaccount.google.com/permissions";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";
// What push and deploy need from the sign-in (create-script also needs drive.file). Google's consent page can show a
// checkbox per permission; a box left unticked leaves the token without that scope, and clasp then fails mid-run with
// "Request had insufficient authentication scopes" (Dec 5 2026 run). So the run checks the grant before changing anything.
const SCOPE = "https://www.googleapis.com/auth/";
const NEEDED_SCOPES = [`${SCOPE}script.projects`, `${SCOPE}script.deployments`, `${SCOPE}script.webapp.deploy`];
const NEEDED_SCOPES_NEW = [...NEEDED_SCOPES, `${SCOPE}drive.file`];
const MAX_SIGN_INS = 3; // the first sign-in plus two tries after a partial grant
const SCOPES_RE = /insufficient authentication scopes/i;
const API_OFF_RE = /has not enabled the Apps Script API/i;
const MAX_API_PROMPTS = 3;
const ID_RE = /^[A-Za-z0-9_-]{10,200}$/;
const LOCAL_TEST_URL_RE = /^http:\/\/127\.0\.0\.1:\d+(\/[A-Za-z0-9_\-/.]*)?$/;
const RM_OPTS = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }; // OneDrive/antivirus hold files briefly

const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
const LOCK_DIR = path.join(HERE, "clasp-lock");
const env = process.env;
const isWin = process.platform === "win32";
const CHECK_ONLY = process.argv.slice(2).includes("--check");

// ---------- output and redaction ----------
const secrets = new Set();
function redact(text) {
  let s = String(text ?? "");
  for (const v of secrets) if (v && v.length >= 8) s = s.split(v).join("[redacted]");
  return s
    .replace(/ya29\.[A-Za-z0-9_\-.~+/=]+/g, "[redacted]")
    .replace(/\b1\/\/[A-Za-z0-9_\-.~+/=]{8,}/g, "[redacted]")
    .replace(/GOCSPX-[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/\b(Bearer)\s+[A-Za-z0-9_\-.~+/=]+/gi, "$1 [redacted]")
    .replace(/("?(?:access_token|refresh_token|id_token|client_secret)"?\s*[:=]\s*"?)[^"\s&,}]+/gi, "$1[redacted]")
    .replace(/([?&]code=)[^&\s]+/gi, "$1[redacted]");
}
const say = (...lines) => { for (const l of lines) process.stdout.write(redact(l) + "\n"); };

let stepNo = 0;
let stepTotal = 0;
function step(text) {
  stepNo += 1;
  say("", `Step ${stepNo} of ${stepTotal}: ${text}`);
}

class StepError extends Error {
  constructor(step, message) { super(message); this.step = step; }
}

// ---------- stdin (Enter presses) ----------
let rl = null;
const queued = [];
const waiters = [];
let stdinClosed = false;
function initStdin() {
  if (rl) return;
  rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (l) => (waiters.length ? waiters.shift()(l) : queued.push(l)));
  rl.on("close", () => { stdinClosed = true; while (waiters.length) waiters.shift()(null); });
}
/** Waits for Enter. Anything typed before the prompt appeared (typeahead) is thrown away first. */
function waitForEnter() {
  initStdin();
  queued.length = 0;
  if (stdinClosed) return Promise.resolve(null);
  return new Promise((r) => waiters.push(r));
}

// ---------- small fs helpers ----------
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function renameWithRetry(from, to) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(from, to); return; } catch (e) { if (i >= 4) throw e; sleepSync(200); }
  }
}
/** Write via temp file + rename; if OneDrive keeps the rename failing, fall back to a plain write. */
function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(obj, null, 2) + "\n";
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  try {
    renameWithRetry(tmp, file);
  } catch {
    fs.writeFileSync(file, text);
    try { fs.rmSync(tmp, { force: true }); } catch { /* leftover temp file is harmless */ }
  }
}

// ---------- where things are ----------
function oneDriveDir() {
  const home = os.homedir();
  for (const c of [path.join(home, "OneDrive"), env.OneDriveConsumer, env.OneDrive]) if (c && isDir(c)) return c;
  return null;
}
function defaultStateDir() {
  if (env.PD_STATE_DIR) return path.resolve(env.PD_STATE_DIR);
  const od = oneDriveDir();
  return od
    ? path.join(od, "Documents", "App Development", "print-desk-google")
    : path.join(os.homedir(), "Documents", "print-desk-google");
}
function defaultResultFile() {
  if (env.PD_RESULT_FILE) return path.resolve(env.PD_RESULT_FILE);
  const od = oneDriveDir();
  const desktop = od ? path.join(od, "Desktop") : path.join(os.homedir(), "Desktop");
  return path.join(desktop, "cleanup", "print-desk-setup-result.json");
}
/** The folder that holds clasp installs (one sub-folder per lock hash). */
function claspCacheBase() {
  if (env.PD_CLASP_CACHE) return path.resolve(env.PD_CLASP_CACHE);
  const base = isWin
    ? (env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"))
    : (env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"));
  return path.join(base, "gnoshcodes");
}
const claspInstallName = (lock) => `clasp-${CLASP_VERSION}-${lock.hash.slice(0, 8)}`;
function findPayload() {
  const candidates = [
    { where: "next to this file", code: path.join(HERE, "Code.gs"), manifest: path.join(HERE, "appsscript.json") },
    { where: "the repo", code: path.join(HERE, "..", "dist", "Code.gs"), manifest: path.join(HERE, "..", "appsscript.json") },
  ];
  for (const c of candidates) {
    if (!isFile(c.code) || !isFile(c.manifest)) continue;
    const code = fs.readFileSync(c.code);
    const manifest = fs.readFileSync(c.manifest);
    let parsed;
    try { parsed = JSON.parse(manifest.toString("utf8")); } catch {
      throw new StepError("look", `appsscript.json at ${c.manifest} is not valid JSON.`);
    }
    if (code.length === 0) throw new StepError("look", `Code.gs at ${c.code} is empty.`);
    return { ...c, codeBuf: code, manifestBuf: manifest, codeSha256: sha256(code), manifestSha256: sha256(manifest),
      oauthScopes: Array.isArray(parsed.oauthScopes) ? [...parsed.oauthScopes].sort() : [] };
  }
  return null;
}
function readLock() {
  const pkg = path.join(LOCK_DIR, "package.json");
  const lock = path.join(LOCK_DIR, "package-lock.json");
  if (!isFile(pkg) || !isFile(lock)) return null;
  const pkgBuf = fs.readFileSync(pkg);
  const lockBuf = fs.readFileSync(lock);
  const parsed = readJson(lock);
  if (parsed?.packages?.["node_modules/@google/clasp"]?.version !== CLASP_VERSION) return null;
  return { pkgBuf, lockBuf, lockSha256: sha256(lockBuf), hash: sha256(Buffer.concat([pkgBuf, Buffer.from("\0"), lockBuf])) };
}
function readExisting(stateDir) {
  const claspFile = path.join(stateDir, ".clasp.json");
  const out = { claspFileExists: isFile(claspFile), scriptId: null, parentId: null, deployment: null, broken: null };
  if (!out.claspFileExists) return out;
  const cfg = readJson(claspFile);
  if (!cfg || !ID_RE.test(String(cfg.scriptId || ""))) {
    out.broken = `${claspFile} is there but has no script id.`;
    return out;
  }
  out.scriptId = cfg.scriptId;
  out.parentId = ID_RE.test(String(cfg.parentId || "")) ? cfg.parentId : null;
  const dep = readJson(path.join(stateDir, "deployment.json"));
  if (dep && ID_RE.test(String(dep.deploymentId || "")) && dep.scriptId === cfg.scriptId) out.deployment = dep;
  return out;
}

// ---------- child processes (always node by absolute path, never a PATH lookup) ----------
let currentChild = null;
let aborting = false; // set by the signal handler; no new child starts after it
function childEnv() {
  const e = { ...env, npm_config_loglevel: "error", npm_config_update_notifier: "false",
    npm_config_fund: "false", npm_config_audit: "false", NO_UPDATE_NOTIFIER: "1" };
  for (const k of ["clasp_config_auth", "clasp_config_project", "clasp_config_ignore"]) delete e[k];
  return e;
}
function runNode(args, { cwd, stream = false } = {}) {
  // Once the run is being stopped, start nothing new (a child finishing just then must not lead to another).
  if (aborting) return Promise.resolve({ code: 130, stdout: "", stderr: "Stopped." });
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let child;
    try {
      child = spawn(process.execPath, args, { cwd, env: childEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      resolve({ code: 127, stdout: "", stderr: String(e && e.message) });
      return;
    }
    currentChild = child;
    const pipeLines = (buf, chunk) => {
      buf.rest += chunk;
      const parts = buf.rest.split(/\r?\n/);
      buf.rest = parts.pop();
      for (const p of parts) if (p.trim()) say(`  ${p}`);
    };
    const so = { rest: "" };
    const se = { rest: "" };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => { stdout += c; if (stream) pipeLines(so, c); });
    child.stderr.on("data", (c) => { stderr += c; if (stream) pipeLines(se, c); });
    child.on("error", (e) => { stderr += `\n${e.message}`; });
    child.on("close", (code) => {
      if (currentChild === child) currentChild = null;
      if (stream) for (const b of [so, se]) if (b.rest.trim()) say(`  ${b.rest}`);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}
const tail = (text, n = 12) => text.split(/\r?\n/).filter((l) => l.trim()).slice(-n).join("\n");

// ---------- the pinned clasp ----------
function npmCli() {
  if (env.PD_NPM_CLI) return path.resolve(env.PD_NPM_CLI);
  const nodeDir = path.dirname(process.execPath);
  return [
    path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"), // Windows installer layout
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"), // Linux/macOS layout
  ].find(isFile) ?? null;
}
/** The clasp entry file inside an install folder, or null if the folder doesn't hold clasp 3.4.1. */
function claspBin(dir) {
  const pkgDir = path.join(dir, "node_modules", "@google", "clasp");
  const pkg = readJson(path.join(pkgDir, "package.json"));
  if (!pkg || pkg.version !== CLASP_VERSION) return null;
  const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.clasp;
  if (typeof rel !== "string") return null;
  const bin = path.resolve(pkgDir, rel);
  return bin.startsWith(pkgDir + path.sep) && isFile(bin) ? bin : null;
}
let launcher = null;
/**
 * Installs the locked clasp and returns how to run it. npm ci runs on every run (an existing tree is never trusted;
 * npm re-checks every package against the lock's integrity hashes), offline from npm's cache when it can. Each lock
 * hash gets its own folder, used in place (no rename, which OneDrive/antivirus locks can break); folders of other
 * hashes or older layouts are removed first, ignoring failures.
 */
async function ensureClasp() {
  if (launcher) return launcher;
  if (env.PD_CLASP) {
    launcher = { pre: [path.resolve(env.PD_CLASP)], note: `test clasp (${env.PD_CLASP})` };
    return launcher;
  }
  const lock = readLock();
  if (!lock) {
    throw new StepError("clasp-install", `Can't find the clasp-lock folder next to this file (${LOCK_DIR}). ` +
      "Keep all the Print Desk setup files together in one folder.");
  }
  const npm = npmCli();
  if (!npm) throw new StepError("clasp-install", "Node's npm is missing on this computer. Reinstall Node (LTS) from nodejs.org.");
  const base = claspCacheBase();
  const name = claspInstallName(lock);
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  try {
    for (const e of fs.readdirSync(base)) {
      if (e !== name && /^clasp-/.test(e)) { try { fs.rmSync(path.join(base, e), RM_OPTS); } catch { /* next run tries again */ } }
    }
  } catch { /* cleanup is optional */ }
  fs.rmSync(path.join(dir, ".npmrc"), { force: true }); // only the user's own npm settings apply
  fs.writeFileSync(path.join(dir, "package.json"), lock.pkgBuf);
  fs.writeFileSync(path.join(dir, "package-lock.json"), lock.lockBuf);
  // npm ci installs exactly the lock file's tree and checks every package's integrity hash; no install scripts run.
  const r = await runNode([npm, "ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir });
  const bin = r.code === 0 ? claspBin(dir) : null;
  if (!bin) throw new StepError("clasp-install", tail(`${r.stdout}\n${r.stderr}`) || "Installing clasp failed.");
  launcher = { pre: [bin], note: `ready in ${dir} (npm ci checked it against clasp-lock/package-lock.json)` };
  return launcher;
}
async function runClasp(args, opts) {
  const l = await ensureClasp();
  return runNode([...l.pre, ...args], opts);
}
function parseJsonOut(stdout) {
  const t = stdout.trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { /* fall through */ } }
  return null;
}

// ---------- browser ----------
function openUrl(url) {
  say(`  ${url}`);
  if (env.PD_NO_BROWSER === "1") return;
  if (!/^https:\/\/(script|docs)\.google\.com\/[A-Za-z0-9_\-/.]+$/.test(url)) return;
  try {
    const opts = { cwd: os.tmpdir(), detached: true, stdio: "ignore", windowsHide: true };
    const cmdExe = path.join(env.SystemRoot || env.windir || "C:\\Windows", "System32", "cmd.exe");
    const child = isWin
      ? spawn(cmdExe, ["/d", "/c", "start", '""', url], { ...opts, windowsVerbatimArguments: true })
      : spawn(process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", [url], opts);
    child.on("error", () => {});
    child.unref();
  } catch { /* the address is printed above */ }
}

// ---------- run state, result file ----------
const result = { ok: false, mode: null, claspPackage: CLASP_PKG };
const resultFile = defaultResultFile();
let started = false;
function writeResult() {
  if (!started || CHECK_ONLY) return;
  try {
    result.at = new Date().toISOString();
    writeJsonAtomic(resultFile, JSON.parse(redact(JSON.stringify(result))));
  } catch (e) {
    say(`(Couldn't write the result file: ${e.message})`);
  }
}

// ---------- auth temp folder, token revoke ----------
// Invariant (secrets/token family): the clasp token is on disk only while clasp needs it. On every exit path
// (success, error, Ctrl+C, window closed, kill) the auth folder is deleted first and revocation is attempted from
// memory; a folder a past run left behind is revoked and deleted at the next start; Brian is told plainly whenever
// a revoke could not be confirmed.
// Note: revoking ends clasp's whole grant on this Google account, so any other clasp login on the account
// (another PC or tool) also has to sign in again. That is fine for Brian, who uses clasp only through this.
const AUTH_PREFIX = "print-desk-auth-";
const RM_FAST = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }; // about 0.6 s at most
let authDir = null;
let liveTokens = []; // in memory until revoked
let signOutWarned = false;
const authFileOf = (dir) => path.join(dir, ".clasprc.json");
const isRefresh = (t) => t.startsWith("1//");
const refreshFirst = (list) => [...list.filter(isRefresh), ...list.filter((t) => !isRefresh(t))];
function readTokens(file) {
  const found = [];
  const walk = (v) => {
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) {
      if ((k === "refresh_token" || k === "access_token") && typeof x === "string" && x) found.push({ k, x });
      else walk(x);
    }
  };
  walk(readJson(file));
  // Refresh token first: revoking it ends the whole grant (and its access tokens).
  return found.sort((p, q) => (p.k === q.k ? 0 : p.k === "refresh_token" ? -1 : 1)).map((t) => t.x);
}
function keepTokens(tokens) {
  for (const t of tokens) { secrets.add(t); if (!liveTokens.includes(t)) liveTokens.push(t); }
  liveTokens = refreshFirst(liveTokens);
}
const revokeUrl = () => (env.PD_REVOKE_URL && LOCAL_TEST_URL_RE.test(env.PD_REVOKE_URL) ? env.PD_REVOKE_URL : REVOKE_URL);
/** Revokes from memory within one overall deadline: true / false (not confirmed) / "skipped" / null (no token). */
async function revokeTokens(tokens, totalMs) {
  if (!tokens.length) return null;
  if (env.PD_SKIP_REVOKE === "1") return "skipped";
  const signal = AbortSignal.timeout(totalMs);
  for (const token of tokens) {
    try {
      const res = await fetch(revokeUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }).toString(),
        signal,
        redirect: "error", // never forward the token to another host
      });
      if (res.ok) return true;
    } catch { /* next token, or out of time */ }
  }
  return false;
}
/**
 * A partial grant signed out quietly between sign-ins is covered by the final revoke (it ends clasp's whole grant on
 * the account). If the run ends without a confirmed final revoke, say so plainly once.
 */
function warnIfEarlierGrantLive() {
  if (result.earlierRevokeUnconfirmed) warnSignOut();
}
// Tokens of earlier (partial) sign-ins whose quiet revoke wasn't confirmed. Every later non-quiet sign-out retries
// each one on its own (another Google account may have been picked), and Brian is told if any stays unconfirmed.
let pendingEarlier = [];
/**
 * One revoke for an earlier grant. Google answers 400 "invalid_token" for a token that is already revoked (for example
 * by the later sign-in's revoke, which ends the same grant): that token can't be used any more, so it counts as done.
 */
async function revokeEarlierOne(token, ms) {
  try {
    const res = await fetch(revokeUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(ms),
      redirect: "error", // never forward the token to another host
    });
    if (res.ok) return true;
    if (res.status === 400) { try { return (await res.json())?.error === "invalid_token"; } catch { return false; } }
    return false;
  } catch {
    return false;
  }
}
async function retryEarlier(totalMs) {
  if (!pendingEarlier.length || env.PD_SKIP_REVOKE === "1") { pendingEarlier = []; delete result.earlierRevokeUnconfirmed; return; }
  const list = [...pendingEarlier];
  const refresh = list.filter(isRefresh);
  const targets = refresh.length ? refresh : list;
  const failed = [];
  const deadline = Date.now() + totalMs;
  for (const t of targets) {
    const left = deadline - Date.now();
    if (left < 100 || !(await revokeEarlierOne(t, left))) failed.push(t);
  }
  pendingEarlier = pendingEarlier.filter((t) => !list.includes(t) || failed.includes(t));
  if (!pendingEarlier.length) delete result.earlierRevokeUnconfirmed;
}
function warnSignOut(extra = "") {
  if (signOutWarned) return;
  signOutWarned = true;
  say(`Couldn't confirm this computer is signed out of Google. To finish: remove clasp at ${PERMISSIONS_URL}${extra}`);
}
/**
 * Reads the tokens into memory, deletes the auth folder FIRST, then revokes from memory. Records result.revoked
 * (false while the revoke is in flight, so an interrupt mid-revoke reports "not confirmed") and
 * result.authFolderDeleted. Safe to run twice at once (finish + interrupt): a confirmed revoke is never downgraded.
 */
let earlierRetryDone = false; // the finish stage's sign-out already retried earlier grants
async function signOutAndClean({ totalMs = 10000, fast = false, quiet = false, retry = true } = {}) {
  const deadline = Date.now() + totalMs;
  // The current sign-in first, then earlier ones with the time left (one shared deadline, so Ctrl+C finishes in time).
  try { await signOutCurrent(deadline, fast, quiet); } finally {
    if (!quiet && retry) await retryEarlier(Math.max(0, deadline - Date.now()));
  }
}
async function signOutCurrent(deadline, fast, quiet) {
  if (authDir) {
    const dir = authDir;
    authDir = null;
    keepTokens(readTokens(authFileOf(dir)));
    try { fs.rmSync(dir, fast ? RM_FAST : RM_OPTS); } catch { /* checked below */ }
    result.authFolderDeleted = !fs.existsSync(dir);
    if (!result.authFolderDeleted) warnSignOut(` and delete the folder ${dir}`);
  }
  if (!liveTokens.length) {
    if (!("revoked" in result)) result.revoked = null;
    return;
  }
  const tokens = [...liveTokens];
  if (result.revoked !== true) result.revoked = env.PD_SKIP_REVOKE === "1" ? "skipped" : false;
  const r = await revokeTokens(tokens, Math.max(100, deadline - Date.now()));
  // One finished attempt per token (an interrupt meanwhile still retries them: they stay listed until here).
  liveTokens = liveTokens.filter((t) => !tokens.includes(t));
  if (quiet && r === false) for (const t of tokens) if (!pendingEarlier.includes(t)) pendingEarlier.push(t);
  if (r === true || r === "skipped") {
    if (result.revoked !== true) result.revoked = r;
  } else if (result.revoked !== true && !quiet) {
    warnSignOut();
  }
}
/** A folder is still in use when the run that made it is alive (and it is under a day old: pids get reused). */
function authFolderInUse(dir) {
  const pid = Number(readJson(path.join(dir, "owner.json"))?.pid);
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try { if (Date.now() - fs.statSync(dir).mtimeMs > 24 * 3600 * 1000) return false; } catch { return false; }
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}
/** Sign-in folders an earlier run left in the temp folder (crash, kill, power cut). --check only reports them. */
async function sweepLeftoverAuth({ reportOnly }) {
  let dirs = [];
  try {
    dirs = fs.readdirSync(os.tmpdir(), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.isSymbolicLink() && d.name.startsWith(AUTH_PREFIX))
      .map((d) => path.join(os.tmpdir(), d.name))
      .filter((d) => !authFolderInUse(d));
  } catch { return; }
  if (!dirs.length) return;
  result.leftoverAuthFolders = dirs.length;
  if (reportOnly) {
    say(`  Found ${dirs.length} sign-in folder(s) left by an earlier run; the next setup run signs them out and deletes them.`);
    return;
  }
  const tokens = [];
  let allDeleted = true;
  for (const d of dirs) {
    for (const t of readTokens(authFileOf(d))) { secrets.add(t); if (!tokens.includes(t)) tokens.push(t); }
    try { fs.rmSync(d, RM_OPTS); } catch { /* checked below */ }
    if (fs.existsSync(d)) allDeleted = false;
  }
  // Each folder holds its own grant: revoke every refresh token, and access tokens only when no refresh token exists.
  const refresh = tokens.filter(isRefresh);
  const targets = refresh.length ? refresh : tokens;
  let unconfirmed = 0;
  if (env.PD_SKIP_REVOKE !== "1") {
    for (const t of targets) if ((await revokeTokens([t], 5000)) !== true) unconfirmed += 1;
  }
  result.leftoverRevokeUnconfirmed = unconfirmed;
  say(`  Found ${dirs.length} sign-in folder(s) left by an earlier run: ${allDeleted ? "deleted" : "could not delete all of"} them` +
    (env.PD_SKIP_REVOKE === "1" ? "." : unconfirmed ? "; signing them out was not confirmed." : " and signed them out."));
  if (unconfirmed || !allDeleted) {
    say(`  To finish: remove clasp at ${PERMISSIONS_URL}${allDeleted ? "" : ` and delete the ${AUTH_PREFIX}* folders in ${os.tmpdir()}`}`);
  }
}

// ---------- interrupt (Ctrl+C, window closed) ----------
const ABORT_DEADLINE_MS = 2900; // everything below must finish inside this; Windows gives a closing console ~5 s
function onSignal() {
  if (aborting) return;
  aborting = true;
  const t0 = Date.now();
  try { if (currentChild) currentChild.kill(); } catch { /* already gone */ }
  setTimeout(() => process.exit(130), ABORT_DEADLINE_MS);
  const record = () => {
    result.interrupted = true;
    if (result.execUrl) {
      result.ok = true; // the web app is deployed; only the tidy-up was cut short
    } else {
      result.ok = false;
      result.step = "interrupted";
      result.error = "The setup window was closed or stopped before it finished.";
    }
    writeResult();
  };
  (async () => {
    record(); // first, so a hard exit at the deadline still leaves a result file
    try {
      await signOutAndClean({ fast: true, totalMs: Math.max(200, ABORT_DEADLINE_MS - 500 - (Date.now() - t0)) });
    } catch { /* best effort */ }
    warnIfEarlierGrantLive();
    record();
    process.exit(130);
  })();
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", ...(isWin ? ["SIGBREAK"] : [])]) process.on(sig, onSignal);

// ---------- Apps Script API setting ----------
function scriptApiBase() {
  const o = env.PD_SCRIPT_API_BASE;
  return o && LOCAL_TEST_URL_RE.test(o) ? o.replace(/\/$/, "") : "https://script.googleapis.com";
}
/** Best effort: true only when Google clearly says the user setting is off. Anything else lets clasp try. */
async function apiSettingIsOff() {
  if (env.PD_SKIP_API_PREFLIGHT === "1" || !authDir) return false;
  const access = readJson(authFileOf(authDir))?.tokens?.default?.access_token;
  if (typeof access !== "string" || !access) return false;
  try {
    const res = await fetch(`${scriptApiBase()}/v1/projects/print-desk-api-check`, {
      headers: { Authorization: `Bearer ${access}` },
      signal: AbortSignal.timeout(15000),
      redirect: "error", // never forward the token to another host
    });
    const body = await res.text();
    return res.status === 403 && API_OFF_RE.test(body);
  } catch {
    return false;
  }
}
let apiPrompts = 0;
async function askToTurnOnApi() {
  apiPrompts += 1;
  say("", "Google says the setting \"Google Apps Script API\" is off for your account. This page opens:");
  openUrl(USER_SETTINGS_URL);
  say("Turn on Google Apps Script API, then come back and press Enter.",
    "(If you just turned it on, wait a minute first: Google can take a moment to notice.)");
  if ((await waitForEnter()) === null) throw new StepError("api-setting", "Stopped while waiting for the Apps Script API setting.");
}
/** Runs a clasp call; on the API-off error asks Brian to flip the switch and retries (at most 3 asks per run). */
async function claspWithApiRetry(stepName, args, opts) {
  for (;;) {
    const r = await runClasp(args, opts);
    if (r.code === 0) return r;
    const text = `${r.stdout}\n${r.stderr}`;
    if (API_OFF_RE.test(text)) {
      if (apiPrompts >= MAX_API_PROMPTS) {
        throw new StepError(stepName, "The Google Apps Script API setting still looks off after 3 tries.");
      }
      if (stepName === "create-script") {
        say("Google may have left an empty Sheet called \"Print Desk inbox\" from that try. You can delete it later;",
          "the right one opens at the end.");
      }
      await askToTurnOnApi();
      continue;
    }
    if (SCOPES_RE.test(text)) {
      throw new StepError(stepName, "Google refused because the sign-in is missing a permission (most likely a box " +
        "left unticked on Google's page). Run this again and tick every box. " + tail(text, 4));
    }
    throw new StepError(stepName, tail(text) || `clasp exited with code ${r.code}`);
  }
}

// ---------- granted permissions (scopes) ----------
const tokeninfoUrl = () => (env.PD_TOKENINFO_URL && LOCAL_TEST_URL_RE.test(env.PD_TOKENINFO_URL) ? env.PD_TOKENINFO_URL : TOKENINFO_URL);
/**
 * Asks Google which scopes the fresh sign-in really holds. Returns { missing: [...] } (empty when all are there), or
 * null when Google's answer can't be read (then the run goes on, as before this check existed).
 * The token goes in a POST body, never in a URL.
 */
async function missingScopes(needed) {
  if (env.PD_SKIP_SCOPE_CHECK === "1" || !authDir) return null;
  const access = readJson(authFileOf(authDir))?.tokens?.default?.access_token;
  if (typeof access !== "string" || !access) return null;
  try {
    const res = await fetch(tokeninfoUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ access_token: access }).toString(),
      signal: AbortSignal.timeout(15000),
      redirect: "error", // never forward the token to another host
    });
    if (!res.ok) return null;
    const info = await res.json();
    if (typeof info?.scope !== "string") return null;
    const granted = new Set(info.scope.split(/\s+/).filter(Boolean));
    return { missing: needed.filter((s) => !granted.has(s)) };
  } catch {
    return null;
  }
}
const shortScope = (s) => s.startsWith(SCOPE) ? s.slice(SCOPE.length) : s;
function explainMissing(missing, signedOut) {
  say("",
    "Google gave only part of the access this needs. Most likely a box was left unticked on Google's page.",
    `  (Missing: ${missing.map(shortScope).join(", ")})`,
    signedOut ? "Nothing was changed. This computer was signed out again." : "Nothing was changed.");
}

// ---------- main ----------
async function main() {
  let stage = "look";
  try {
    say("Print Desk setup", "================");
    let stateDir = defaultStateDir();
    if (isDir(stateDir)) stateDir = fs.realpathSync.native(stateDir);
    const existing = readExisting(stateDir);
    const mode = !existing.scriptId ? "new" : existing.deployment ? "update" : "finish";
    result.mode = mode;
    stepTotal = CHECK_ONLY ? 2 : mode === "new" ? 8 : 7;

    // a. Look around, change nothing.
    step(CHECK_ONLY ? "Checking this computer (check only)" : "Checking this computer");
    const major = Number(process.versions.node.split(".")[0]);
    if (major < 20) {
      throw new StepError("look", `This needs Node 20 or newer. This computer has Node ${process.version}. ` +
        "Install the LTS version from nodejs.org, then run this again.");
    }
    say(`  Node: ${process.version} (OK)`);
    const payload = findPayload();
    if (!payload) {
      throw new StepError("look", `Can't find Code.gs and appsscript.json next to this file (${HERE}). ` +
        "Keep all the Print Desk setup files together in one folder.");
    }
    const lock = env.PD_CLASP ? null : readLock();
    say(`  Code to upload (from ${payload.where}):`,
      `    Code.gs              ${payload.codeBuf.length} bytes, SHA-256 ${payload.codeSha256}`,
      `    appsscript.json      ${payload.manifestBuf.length} bytes, SHA-256 ${payload.manifestSha256}`,
      "  This setup:",
      `    setup-print-desk.mjs SHA-256 ${sha256(fs.readFileSync(SELF))}`,
      `    clasp lock file      ${lock ? `SHA-256 ${lock.lockSha256} (${CLASP_PKG})` : env.PD_CLASP ? "not used (PD_CLASP)" : "MISSING"}`);
    say(`  Your Print Desk folder: ${stateDir}`);
    if (existing.broken) {
      throw new StepError("look", `${existing.broken} Rename that folder (for example add "-old" to its name), ` +
        "then run this again to make a fresh Print Desk.");
    }
    if (mode === "new") say("  Found there: no Print Desk yet.");
    else if (mode === "finish") say(`  Found there: a script (${existing.scriptId}) that isn't published yet.`);
    else say(`  Found there: your Print Desk (script ${existing.scriptId}, web address ${existing.deployment.execUrl}).`);
    say(`  Result file for the team: ${resultFile}`);
    await sweepLeftoverAuth({ reportOnly: CHECK_ONLY });

    if (CHECK_ONLY) {
      stage = "clasp-install";
      step("Getting Google's clasp tool ready and checking it runs");
      say("  (The first time, this downloads it. That can take a minute.)");
      const l = await ensureClasp();
      say(`  clasp ${l.note}`);
      const r = await runClasp(["--version"], { cwd: os.tmpdir() });
      const ver = r.stdout.trim().split(/\r?\n/).pop() || "";
      if (r.code !== 0 || ver !== CLASP_VERSION) {
        say(`  clasp did not run as expected (exit code ${r.code}):`, tail(`${r.stdout}\n${r.stderr}`));
        say("", "Check FAILED. Your Print Desk was not changed.");
        return 1;
      }
      say(`  clasp ${ver} (OK)`);
      say("", `Check passed. This run would ${mode === "update" ? "update your existing Print Desk" : "create a new Print Desk"}. ` +
        "Your Print Desk was not changed.");
      return 0;
    }

    say("");
    if (mode === "new") say(`What this does: create a new Google Sheet called "${SHEET_TITLE}" and its script, upload the Print Desk code, and publish it as a web app.`);
    else if (mode === "finish") say("What this does: upload the Print Desk code to the script found above and publish it as a web app.");
    else say("What this does: update your existing Print Desk (same web address) with this code.");
    say("Press Enter to go on, or close this window to stop.");
    if ((await waitForEnter()) === null) {
      say("Stopped. Nothing was changed.");
      return 1;
    }
    started = true;

    stage = "clasp-install";
    step("Getting Google's clasp tool ready");
    say("  (The first time, this downloads it. That can take a minute.)");
    say(`  clasp ${(await ensureClasp()).note}`);

    // b. Sign in, into a fresh temp folder only.
    stage = "login";
    step("Signing in to Google");
    say("  Your browser opens. Pick your Google account. If Google shows boxes to tick, tick EVERY box, then click the",
      "  button to go on.");
    fs.mkdirSync(stateDir, { recursive: true });
    // OneDrive folders can be reparse points: clasp compares real paths, so hand it the real one everywhere.
    stateDir = fs.realpathSync.native(stateDir);
    let authFile;
    for (let signIn = 1; ; signIn++) {
      authDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), AUTH_PREFIX)));
      fs.writeFileSync(path.join(authDir, "owner.json"), JSON.stringify({ pid: process.pid }));
      authFile = authFileOf(authDir);
      const login = await runClasp(["-A", authFile, "-P", authDir, "login"], { cwd: authDir, stream: true });
      keepTokens(readTokens(authFile)); // in memory from now on, for redaction and the sign-out
      if (login.code !== 0 || !isFile(authFile)) {
        throw new StepError("login", tail(`${login.stdout}\n${login.stderr}`) || "Sign-in did not finish.");
      }
      // Before anything changes: did Google grant every permission push and deploy need?
      stage = "scopes";
      const check = await missingScopes(mode === "new" ? NEEDED_SCOPES_NEW : NEEDED_SCOPES);
      result.scopeCheck = check ? (check.missing.length ? "missing" : "ok") : "not-checked";
      if (!check || !check.missing.length) {
        if (signIn > 1) result.signIns = signIn; // total sign-ins this run
        break;
      }
      result.missingScopes = check.missing.map(shortScope);
      result.signIns = signIn;
      // Sign this partial grant out completely, so the next sign-in asks for every permission again (clasp doesn't
      // send prompt=consent, so without the revoke Google would only re-ask for what's missing). Quiet: the final
      // sign-out revokes clasp's whole grant on the account, which also covers this one.
      await signOutAndClean({ quiet: true });
      const signedOut = result.revoked === true && result.authFolderDeleted !== false;
      if (result.revoked !== true && result.revoked !== "skipped") result.earlierRevokeUnconfirmed = true;
      if (result.authFolderDeleted === false) result.earlierAuthFolderLeft = true;
      if (!aborting) {
        delete result.revoked; // the next sign-in's own sign-out is recorded fresh
        delete result.authFolderDeleted;
      }
      explainMissing(check.missing, signedOut);
      if (signIn >= MAX_SIGN_INS) {
        throw new StepError("scopes", `Google still left out ${result.missingScopes.join(", ")} after ${MAX_SIGN_INS} sign-ins. ` +
          "Nothing was changed.");
      }
      say("Next: your browser opens Google's page again. Pick your account and make sure EVERY box on that page is",
        "ticked, then click the button to go on.",
        "Press Enter to open Google's page again, or close this window to stop.");
      if ((await waitForEnter()) === null) throw new StepError("scopes", "Stopped before signing in again. Nothing was changed.");
      say("  Your browser opens. Pick your Google account, tick every box, and click the button to go on.");
      stage = "login";
    }
    if (result.signIns && result.scopeCheck === "ok") say("  All permissions granted this time.");
    if (result.scopeCheck === "ok") delete result.missingScopes;
    const base = ["-A", authFile, "-P", stateDir];

    // Pre-check the API setting so a failed create doesn't leave a stray empty Sheet.
    stage = "api-setting";
    step("Checking your Google Apps Script setting");
    while (await apiSettingIsOff()) {
      if (apiPrompts >= MAX_API_PROMPTS) throw new StepError("api-setting", "The Google Apps Script API setting still looks off after 3 tries.");
      await askToTurnOnApi();
    }
    say("  OK");

    // c. Create the Sheet and its bound script.
    let scriptId = existing.scriptId;
    let parentId = existing.parentId;
    if (mode === "new") {
      stage = "create-script";
      step(`Creating the Sheet "${SHEET_TITLE}" and its script`);
      const r = await claspWithApiRetry("create-script",
        [...base, "--json", "create-script", "--type", "sheets", "--title", SHEET_TITLE, "--rootDir", "src"], { cwd: stateDir });
      const out = parseJsonOut(r.stdout);
      if (!out || !ID_RE.test(String(out.scriptId || "")) || !ID_RE.test(String(out.parentId || ""))) {
        throw new StepError("create-script", "clasp did not report the new script's id.");
      }
      scriptId = out.scriptId;
      parentId = out.parentId;
      say("  Created.");
    }
    result.scriptId = scriptId;
    if (parentId) result.sheetUrl = `https://docs.google.com/spreadsheets/d/${parentId}/edit`;

    // d. Replace src/ with exactly the two payload files and push.
    stage = "push";
    step("Uploading the Print Desk code");
    const claspFile = path.join(stateDir, ".clasp.json");
    const cfg = readJson(claspFile) || {};
    if (cfg.rootDir !== "src" || cfg.srcDir) {
      delete cfg.srcDir;
      cfg.rootDir = "src";
      writeJsonAtomic(claspFile, cfg);
    }
    const srcDir = path.join(stateDir, "src");
    if (fs.existsSync(srcDir) && fs.lstatSync(srcDir).isSymbolicLink()) throw new StepError("push", `${srcDir} is a link; refusing to empty it.`);
    fs.rmSync(srcDir, RM_OPTS);
    fs.mkdirSync(srcDir);
    fs.writeFileSync(path.join(srcDir, "Code.gs"), payload.codeBuf);
    fs.writeFileSync(path.join(srcDir, "appsscript.json"), payload.manifestBuf);
    await claspWithApiRetry("push", [...base, "push", "-f"], { cwd: stateDir });
    say("  Uploaded Code.gs and appsscript.json.");

    // e. Deploy (new deployment, or a new version on the same deployment so the address stays).
    stage = "deploy";
    step(mode === "update" ? "Publishing the new version (same web address)" : "Publishing the web app");
    const prevId = mode === "update" ? existing.deployment.deploymentId : null;
    const depArgs = [...base, "--json", "create-deployment", ...(prevId ? ["-i", prevId] : []), "-d", DEPLOY_DESC];
    const dr = await claspWithApiRetry("deploy", depArgs, { cwd: stateDir });
    const dep = parseJsonOut(dr.stdout);
    if (!dep || !ID_RE.test(String(dep.deploymentId || ""))) throw new StepError("deploy", "clasp did not report the deployment id.");
    const deployment = {
      deploymentId: dep.deploymentId,
      execUrl: `https://script.google.com/macros/s/${dep.deploymentId}/exec`,
      scriptId,
      sheetUrl: result.sheetUrl ?? null,
      versionNumber: dep.versionNumber ?? null,
      codeSha256: payload.codeSha256,
      manifestSha256: payload.manifestSha256,
      oauthScopes: payload.oauthScopes,
      at: new Date().toISOString(),
    };
    // Into the result first, so the team still has the new address if writing deployment.json fails.
    Object.assign(result, deployment);
    stage = "save";
    writeJsonAtomic(path.join(stateDir, "deployment.json"), deployment);
    result.ok = true;
    say(`  Web address: ${deployment.execUrl}`);

    // g/h. Sign out, then the final instruction.
    stage = "finish";
    step("Signing this computer out of Google and finishing");
    await signOutAndClean();
    earlierRetryDone = true;
    if (result.revoked !== false && result.authFolderDeleted && !result.earlierAuthFolderLeft) say("  Signed out; the temporary sign-in file is deleted.");
    const prev = existing.deployment;
    const scopesChanged = mode === "update" && (!Array.isArray(prev.oauthScopes) ||
      JSON.stringify([...prev.oauthScopes].sort()) !== JSON.stringify(payload.oauthScopes));
    const codeChanged = mode === "update" && prev.codeSha256 !== payload.codeSha256;
    Object.assign(result, { scopesChanged, codeChanged });
    say("");
    if (mode !== "update") {
      if (deployment.sheetUrl) { say("Your Sheet opens now:"); openUrl(deployment.sheetUrl); }
      say("In the Sheet that just opened, click Print desk > Set up the desk. Google asks for permission: click Allow " +
        "(if it says the app isn't verified: Advanced > Go to ... ). Then type your PIN twice and click Save. " +
        "If nothing happens after Allow, click Print desk > Set up the desk again.");
    } else if (scopesChanged || codeChanged) {
      // setup must re-run after every code change (new tabs, triggers, folders); a second run changes nothing else.
      if (deployment.sheetUrl) { say("Your Sheet opens now:"); openUrl(deployment.sheetUrl); }
      say("Your Print Desk is updated. One more step: in the Sheet that just opened, click Print desk > Set up the desk." +
        (scopesChanged ? " Google asks for permission: click Allow (if it says the app isn't verified: Advanced > Go to ... )." : "") +
        " When the PIN window opens, click Close (your PIN stays the same).");
    } else {
      say("Done. Your Print Desk is updated; nothing else to do.",
        "(If the Sheet shows 'Authorization required' when you next use the Print desk menu, click Allow.)");
    }
    return 0;
  } catch (e) {
    if (aborting) return 130; // the signal handler signs out, records the result and exits
    const stepName = e instanceof StepError ? e.step : stage;
    const message = e instanceof Error ? e.message : String(e);
    if (stage !== "finish") result.ok = false; // a failure while signing out after a good deploy keeps ok:true
    result.step = stepName;
    result.error = redact(message).slice(0, 4000);
    say("", `Something went wrong (at: ${stepName}).`, redact(message));
    if (started) say("", "Nothing is lost: you can run this again. The team can see what happened in:", `  ${resultFile}`);
    return result.ok ? 0 : 1;
  } finally {
    if (!aborting) {
      try { await signOutAndClean({ retry: !earlierRetryDone }); } catch { /* reported inside */ }
      warnIfEarlierGrantLive();
      writeResult();
    }
    if (rl) rl.close();
  }
}

process.exitCode = await main();
