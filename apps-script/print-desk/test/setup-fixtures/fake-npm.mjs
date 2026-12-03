#!/usr/bin/env node
// A stand-in for npm-cli.js (PD_NPM_CLI) in test/setup-script.test.mjs. `ci` "installs" a clasp 3.4.1 whose entry
// file is a copy of fake-clasp.mjs, after checking the flags and that the lock files are in the working folder.
// Logs each call to FAKE_NPM_LOG. FAKE_NPM_FAIL=1 makes it fail.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify({ argv, cwd: process.cwd() }) + "\n");
if (process.env.FAKE_NPM_FAIL === "1") { console.error("npm error code EINTEGRITY"); process.exit(1); }
const want = ["ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"];
if (!want.every((a) => argv.includes(a))) { console.error(`fake npm: unexpected args ${argv.join(" ")}`); process.exit(1); }
for (const f of ["package.json", "package-lock.json"]) {
  if (!fs.existsSync(f)) { console.error(`fake npm: ${f} missing`); process.exit(1); }
}
// Like real npm ci: the old node_modules is removed first, so nothing already there is trusted.
fs.rmSync(path.join(process.cwd(), "node_modules"), { recursive: true, force: true });
const pkgDir = path.join(process.cwd(), "node_modules", "@google", "clasp");
fs.mkdirSync(path.join(pkgDir, "build", "src"), { recursive: true });
fs.writeFileSync(path.join(pkgDir, "package.json"),
  JSON.stringify({ name: "@google/clasp", version: "3.4.1", type: "module", bin: { clasp: "build/src/index.js" } }));
const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-clasp.mjs");
fs.copyFileSync(fake, path.join(pkgDir, "build", "src", "index.js"));
