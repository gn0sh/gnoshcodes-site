#!/usr/bin/env node
// A stand-in for clasp 3.4.1, used by test/setup-script.test.mjs through PD_CLASP (and installed by fake-npm.mjs).
// It records each call to the JSON-lines log in FAKE_CLASP_LOG and answers like clasp does with --json.
//   FAKE_FAIL_AT=<command>   that command fails (exit 1) with an error that contains the fake tokens
//   FAKE_FAIL_MSG=<text>     with FAKE_FAIL_AT: fail with this text instead
//   FAKE_VARY_TOKENS=1       each login writes its own tokens (suffix -2, -3, ...)
//   FAKE_HANG_AT=<command>   that command never finishes (for the interrupt test)
//   FAKE_API_OFF_FILE=<file> holds a number N: the next N create-script calls fail with Google's API-off error
// Like real clasp 3.4.1, push refuses a project path that isn't its own real path (symlinked folders).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const FAKE_ACCESS = "ya29.FAKE-access-token-0123456789abcdef";
export const FAKE_REFRESH = "1//FAKE-refresh-token-0123456789abcdef";
export const FAKE_SCRIPT_ID = "1FakeScriptId_abcdefghijklmnopqrstuvwxyz";
export const FAKE_PARENT_ID = "1FakeSheetId_abcdefghijklmnopqrstuvwxyz";
export const FAKE_DEPLOYMENT_ID = "AKfycbFakeDeploymentId_0123456789";

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  const opt = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
  const auth = opt("-A");
  const proj = opt("-P");
  const known = ["login", "create-script", "push", "create-deployment"];
  const cmd = argv.find((a) => known.includes(a)) ?? (argv.includes("--version") ? "--version" : "?");
  const entry = { cmd, argv, cwd: process.cwd(), pid: process.pid, authExists: auth ? fs.existsSync(auth) : null };
  const realpathMismatch = proj && fs.realpathSync(proj) !== path.resolve(proj);
  if (cmd === "push" && !realpathMismatch) {
    const cfg = JSON.parse(fs.readFileSync(path.join(proj, ".clasp.json"), "utf8"));
    const dir = path.join(proj, cfg.rootDir);
    entry.pushed = fs.readdirSync(dir).sort();
    entry.pushedSha = Object.fromEntries(entry.pushed.map((f) =>
      [f, crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex")]));
  }
  fs.appendFileSync(process.env.FAKE_CLASP_LOG, JSON.stringify(entry) + "\n");

  const takeOne = (file) => {
    if (!file || !fs.existsSync(file)) return false;
    const n = Number(fs.readFileSync(file, "utf8"));
    if (!(n > 0)) return false;
    fs.writeFileSync(file, String(n - 1));
    return true;
  };
  const fail = (msg) => { console.error(msg); process.exit(1); };

  if (process.env.FAKE_HANG_AT === cmd) {
    // FAKE_TERM_OK=1: when stopped, act as if the command finished fine just then (a push that completed).
    process.on("SIGTERM", () => {
      if (process.env.FAKE_TERM_OK === "1") { console.log("Pushed 2 files."); process.exit(0); }
      process.exit(143);
    });
    setInterval(() => {}, 1000);
  } else {
    if (cmd === "push" && realpathMismatch) fail(`Security Error: srcDir "src" escapes project root.\n  Project root: ${proj}`);
    if (process.env.FAKE_FAIL_AT === cmd) {
      if (process.env.FAKE_FAIL_MSG) fail(process.env.FAKE_FAIL_MSG);
      fail(`GaxiosError: request failed. Authorization: Bearer ${FAKE_ACCESS} refresh_token=${FAKE_REFRESH} raw ${FAKE_ACCESS}`);
    }
    if (cmd !== "login" && cmd !== "--version" && !entry.authExists) fail("Error: not logged in");
    switch (cmd) {
      case "--version":
        console.log("3.4.1");
        break;
      case "login": {
        // FAKE_VARY_TOKENS=1: each login gets its own tokens (suffix -2, -3, ... from the second login on).
        const n = fs.readFileSync(process.env.FAKE_CLASP_LOG, "utf8").split("\n").filter((l) => l.includes('"cmd":"login"')).length;
        const sfx = process.env.FAKE_VARY_TOKENS === "1" && n > 1 ? `-${n}` : "";
        const access = FAKE_ACCESS + sfx;
        const refresh = FAKE_REFRESH + sfx;
        fs.writeFileSync(auth, JSON.stringify({ tokens: { default: {
          type: "authorized_user", client_id: "fake-client", access_token: access, refresh_token: refresh } } }));
        console.log(`debug: got ${access}`);
        console.error(`debug: refresh ${refresh}`);
        console.log("You are logged in as test@example.com.");
        break;
      }
      case "create-script": {
        if (takeOne(process.env.FAKE_API_OFF_FILE)) {
          fail("User has not enabled the Apps Script API. Enable it by visiting https://script.google.com/home/usersettings then retry.");
        }
        if (fs.existsSync(path.join(process.cwd(), ".clasp.json"))) fail("Project file already exists.");
        const rootDir = opt("--rootDir");
        fs.writeFileSync(path.join(process.cwd(), ".clasp.json"),
          JSON.stringify({ scriptId: FAKE_SCRIPT_ID, rootDir, parentId: FAKE_PARENT_ID, scriptExtensions: [".js", ".gs"] }));
        fs.mkdirSync(path.join(process.cwd(), rootDir), { recursive: true });
        fs.writeFileSync(path.join(process.cwd(), rootDir, "Code.js"), "function myFunction() {}\n");
        fs.writeFileSync(path.join(process.cwd(), rootDir, "appsscript.json"), "{}\n");
        console.log(JSON.stringify({ scriptId: FAKE_SCRIPT_ID, parentId: FAKE_PARENT_ID,
          files: [`${rootDir}/appsscript.json`, `${rootDir}/Code.js`] }, null, 2));
        break;
      }
      case "push":
        console.log("Pushed 2 files.");
        break;
      case "create-deployment":
        console.log(JSON.stringify({ deploymentId: opt("-i") ?? FAKE_DEPLOYMENT_ID, versionNumber: 3, description: opt("-d") }, null, 2));
        break;
      default:
        fail(`fake clasp: unknown call ${argv.join(" ")}`);
    }
  }
}
