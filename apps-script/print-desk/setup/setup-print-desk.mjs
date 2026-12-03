#!/usr/bin/env node
// Print Desk one-click setup: creates (or updates), uploads and deploys the Print Desk Apps Script web app
// with Google's clasp tool. Brian double-clicks "Set up Print Desk.cmd", which runs this file.
//
//   node setup-print-desk.mjs           set up or update (asks for Enter once before changing anything)
//   node setup-print-desk.mjs --check   look around and check clasp runs; writes nothing
//
// Node 20+, no npm dependencies. clasp is pinned to @google/clasp@3.4.1 and run with `npx -y`.
// The clasp sign-in lives only in a fresh temp folder; it is revoked and deleted when the run ends.
// This script never asks for, reads or writes the desk PIN.
//
// Environment overrides (for tests and the team; Brian needs none of them):
//   PD_CLASP               path to a clasp stand-in (.js/.mjs runs with this node; anything else is run directly)
//   PD_STATE_DIR           the local project folder (default: OneDrive\Documents\App Development\print-desk-google)
//   PD_RESULT_FILE         the result file for the team (default: OneDrive\Desktop\cleanup\print-desk-setup-result.json)
//   PD_SKIP_REVOKE=1       don't revoke the clasp token at the end (the temp folder is still deleted)
//   PD_NO_BROWSER=1        print web addresses instead of opening them
//   PD_SKIP_API_PREFLIGHT=1  skip the "is the Apps Script API setting on?" pre-check
//   PD_SCRIPT_API_BASE     pre-check base URL; only http://127.0.0.1:<port> is accepted (tests)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const CLASP_PKG = "@google/clasp@3.4.1";
const SHEET_TITLE = "Print Desk inbox";
const DEPLOY_DESC = "Print Desk";
const USER_SETTINGS_URL = "https://script.google.com/home/usersettings";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API_OFF_RE = /has not enabled the Apps Script API/i;
const MAX_API_PROMPTS = 3;
const ID_RE = /^[A-Za-z0-9_-]{10,200}$/;

const HERE = path.dirname(fileURLToPath(import.meta.url));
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
  rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (l) => (waiters.length ? waiters.shift()(l) : queued.push(l)));
  rl.on("close", () => { stdinClosed = true; while (waiters.length) waiters.shift()(null); });
}
function readLine() {
  if (queued.length) return Promise.resolve(queued.shift());
  if (stdinClosed) return Promise.resolve(null);
  return new Promise((r) => waiters.push(r));
}

// ---------- small fs helpers ----------
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n");
  fs.renameSync(tmp, file);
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

// ---------- running clasp ----------
function claspLauncher() {
  if (env.PD_CLASP) {
    return /\.[cm]?js$/i.test(env.PD_CLASP)
      ? { cmd: process.execPath, pre: [path.resolve(env.PD_CLASP)], label: `test clasp (${env.PD_CLASP})` }
      : { cmd: env.PD_CLASP, pre: [], label: `test clasp (${env.PD_CLASP})` };
  }
  const nodeDir = path.dirname(process.execPath);
  const npxCli = [
    path.join(nodeDir, "node_modules", "npm", "bin", "npx-cli.js"), // Windows installer layout
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npx-cli.js"), // Linux/macOS layout
  ].find(isFile);
  if (npxCli) return { cmd: process.execPath, pre: [npxCli, "-y", CLASP_PKG], label: `npx -y ${CLASP_PKG}` };
  return { cmd: isWin ? "npx.cmd" : "npx", pre: ["-y", CLASP_PKG], shell: isWin, label: `npx -y ${CLASP_PKG}` };
}
const winQuote = (a) => (/^[A-Za-z0-9_\-.:\\/@=]+$/.test(a) ? a : `"${String(a).replace(/"/g, '""')}"`);

function runClasp(args, { cwd, stream = false } = {}) {
  const l = claspLauncher();
  const childEnv = { ...env, npm_config_loglevel: "error", npm_config_update_notifier: "false",
    npm_config_fund: "false", npm_config_audit: "false", NO_UPDATE_NOTIFIER: "1" };
  for (const k of ["clasp_config_auth", "clasp_config_project", "clasp_config_ignore"]) delete childEnv[k];
  let cmd = l.cmd;
  let argv = [...l.pre, ...args];
  if (l.shell) { cmd = [cmd, ...argv].map(winQuote).join(" "); argv = []; }
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let child;
    try {
      child = spawn(cmd, argv, { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"], shell: !!l.shell, windowsHide: true });
    } catch (e) {
      resolve({ code: 127, stdout: "", stderr: String(e && e.message) });
      return;
    }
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
      if (stream) for (const b of [so, se]) if (b.rest.trim()) say(`  ${b.rest}`);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}
function parseJsonOut(stdout) {
  const t = stdout.trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { /* fall through */ } }
  return null;
}
const tail = (text, n = 12) => text.split(/\r?\n/).filter((l) => l.trim()).slice(-n).join("\n");

// ---------- browser ----------
function openUrl(url) {
  say(`  ${url}`);
  if (env.PD_NO_BROWSER === "1") return;
  if (!/^https:\/\/(script|docs)\.google\.com\/[A-Za-z0-9_\-/.]+$/.test(url)) return;
  try {
    const opts = { detached: true, stdio: "ignore", windowsHide: true };
    const child = isWin
      ? spawn("cmd.exe", ["/d", "/c", "start", '""', url], { ...opts, windowsVerbatimArguments: true })
      : spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], opts);
    child.on("error", () => {});
    child.unref();
  } catch { /* the address is printed above */ }
}

// ---------- auth temp folder, token revoke ----------
let authDir = null;
const authFileOf = (dir) => path.join(dir, ".clasprc.json");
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
  // Revoke the refresh token first: that ends the whole grant.
  return found.sort((p, q) => (p.k === q.k ? 0 : p.k === "refresh_token" ? -1 : 1)).map((t) => t.x);
}
function registerSecrets() {
  if (authDir) for (const t of readTokens(authFileOf(authDir))) secrets.add(t);
}
async function signOutAndClean() {
  if (!authDir) return;
  const dir = authDir;
  authDir = null;
  try {
    if (env.PD_SKIP_REVOKE !== "1") {
      for (const token of readTokens(authFileOf(dir))) {
        try {
          await fetch(REVOKE_URL, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token }).toString(),
            signal: AbortSignal.timeout(10000),
          });
        } catch { /* ignore: the file is deleted below either way */ }
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
function onSignal() {
  try { if (authDir) fs.rmSync(authDir, { recursive: true, force: true }); } catch { /* best effort */ }
  process.exit(130);
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", ...(isWin ? ["SIGBREAK"] : [])]) process.on(sig, onSignal);

// ---------- Apps Script API setting ----------
function scriptApiBase() {
  const o = env.PD_SCRIPT_API_BASE;
  return o && /^http:\/\/127\.0\.0\.1:\d+$/.test(o) ? o : "https://script.googleapis.com";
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
  const line = await readLine();
  if (line === null) throw new StepError("api-setting", "Stopped while waiting for the Apps Script API setting.");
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
    throw new StepError(stepName, tail(text) || `clasp exited with code ${r.code}`);
  }
}

// ---------- main ----------
async function main() {
  const result = { ok: false, mode: null, claspPackage: CLASP_PKG };
  const resultFile = defaultResultFile();
  let started = false;
  let stage = "look";
  try {
    say("Print Desk setup", "================");
    const stateDir = defaultStateDir();
    const existing = readExisting(stateDir);
    const mode = !existing.scriptId ? "new" : existing.deployment ? "update" : "finish";
    result.mode = mode;
    stepTotal = CHECK_ONLY ? 2 : mode === "new" ? 7 : 6;

    // a. Look around, change nothing.
    step(CHECK_ONLY ? "Checking this computer (check only: nothing is changed)" : "Checking this computer");
    const major = Number(process.versions.node.split(".")[0]);
    if (major < 20) {
      throw new StepError("look", `This needs Node 20 or newer. This computer has Node ${process.version}. ` +
        "Install the LTS version from nodejs.org, then run this again.");
    }
    say(`  Node: ${process.version} (OK)`);
    const payload = findPayload();
    if (!payload) {
      throw new StepError("look", `Can't find Code.gs and appsscript.json next to this file (${HERE}). ` +
        "Keep all four files of the Print Desk setup together in one folder.");
    }
    say(`  Code to upload (from ${payload.where}):`,
      `    Code.gs          ${payload.codeBuf.length} bytes, SHA-256 ${payload.codeSha256}`,
      `    appsscript.json  ${payload.manifestBuf.length} bytes, SHA-256 ${payload.manifestSha256}`);
    say(`  Your Print Desk folder: ${stateDir}`);
    if (existing.broken) {
      throw new StepError("look", `${existing.broken} Rename that folder (for example add "-old" to its name), ` +
        "then run this again to make a fresh Print Desk.");
    }
    if (mode === "new") say("  Found there: no Print Desk yet.");
    else if (mode === "finish") say(`  Found there: a script (${existing.scriptId}) that isn't published yet.`);
    else say(`  Found there: your Print Desk (script ${existing.scriptId}, web address ${existing.deployment.execUrl}).`);
    say(`  Result file for the team: ${resultFile}`);

    if (CHECK_ONLY) {
      step(`Checking that Google's clasp tool runs (${claspLauncher().label} --version)`);
      say("  (The first time, this downloads it. That can take a minute.)");
      const r = await runClasp(["--version"], { cwd: os.tmpdir() });
      const ver = r.stdout.trim().split(/\r?\n/).pop() || "";
      if (r.code !== 0 || !/^\d+\.\d+\.\d+/.test(ver)) {
        say(`  clasp did not run (exit code ${r.code}):`, tail(`${r.stdout}\n${r.stderr}`));
        say("", "Check FAILED. Nothing was changed.");
        return 1;
      }
      say(`  clasp ${ver} (OK)`);
      say("", `Check passed. This run would ${mode === "update" ? "update your existing Print Desk" : "create a new Print Desk"}. Nothing was changed.`);
      return 0;
    }

    say("");
    if (mode === "new") say(`What this does: create a new Google Sheet called "${SHEET_TITLE}" and its script, upload the Print Desk code, and publish it as a web app.`);
    else if (mode === "finish") say("What this does: upload the Print Desk code to the script found above and publish it as a web app.");
    else say("What this does: update your existing Print Desk (same web address) with this code.");
    say("Press Enter to go on, or close this window to stop.");
    initStdin();
    if ((await readLine()) === null) {
      say("Stopped. Nothing was changed.");
      return 1;
    }
    started = true;

    // b. Sign in, into a fresh temp folder only.
    stage = "login";
    step("Signing in to Google");
    say("  Your browser opens. Pick your Google account and click Allow.",
      "  (The first time, this also downloads Google's free clasp tool. That can take a minute.)");
    authDir = fs.mkdtempSync(path.join(os.tmpdir(), "print-desk-auth-"));
    const authFile = authFileOf(authDir);
    fs.mkdirSync(stateDir, { recursive: true });
    const base = ["-A", authFile, "-P", stateDir];
    const login = await runClasp(["-A", authFile, "-P", authDir, "login"], { cwd: authDir, stream: true });
    registerSecrets();
    if (login.code !== 0 || !isFile(authFile)) {
      throw new StepError("login", tail(`${login.stdout}\n${login.stderr}`) || "Sign-in did not finish.");
    }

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
    fs.rmSync(srcDir, { recursive: true, force: true });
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
    writeJsonAtomic(path.join(stateDir, "deployment.json"), deployment);
    Object.assign(result, deployment, { ok: true });
    delete result.step;
    say(`  Web address: ${deployment.execUrl}`);

    // g/h. Sign out, then the final instruction.
    stage = "finish";
    step("Signing this computer out of Google and finishing");
    await signOutAndClean();
    say("  Signed out; the temporary sign-in file is deleted.");
    const prevScopes = existing.deployment?.oauthScopes;
    const scopesChanged = mode === "update" && (!Array.isArray(prevScopes) ||
      JSON.stringify([...prevScopes].sort()) !== JSON.stringify(payload.oauthScopes));
    result.scopesChanged = scopesChanged;
    say("");
    if (mode !== "update" || scopesChanged) {
      if (deployment.sheetUrl) { say("Your Sheet opens now:"); openUrl(deployment.sheetUrl); }
      if (scopesChanged) say("This version asks Google for changed permissions, so one more click:");
      say("In the Sheet that just opened, click Print desk > Set up the desk. Google asks for permission: click Allow " +
        "(if it says the app isn't verified: Advanced > Go to ... ). Then type your PIN twice and click Save. " +
        "If nothing happens after Allow, click Print desk > Set up the desk again.");
    } else {
      say("Done. Your Print Desk is updated; nothing else to do.",
        "(If the Sheet shows 'Authorization required' when you next use the Print desk menu, click Allow.)");
    }
    return 0;
  } catch (e) {
    const stepName = e instanceof StepError ? e.step : stage;
    const message = e instanceof Error ? e.message : String(e);
    result.ok = false;
    result.step = stepName;
    result.error = redact(message).slice(0, 4000);
    say("", `Something went wrong (at: ${stepName}).`, redact(message));
    if (started) say("", "Nothing is lost: you can run this again. The team can see what happened in:", `  ${resultFile}`);
    return 1;
  } finally {
    try { await signOutAndClean(); } catch { /* temp folder removal is best effort here */ }
    if (started && !CHECK_ONLY) {
      try {
        result.at = new Date().toISOString();
        writeJsonAtomic(resultFile, JSON.parse(redact(JSON.stringify(result))));
      } catch (e) {
        say(`(Couldn't write the result file: ${e.message})`);
      }
    }
    if (rl) rl.close();
  }
}

process.exitCode = await main();
