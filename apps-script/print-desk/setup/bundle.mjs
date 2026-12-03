#!/usr/bin/env node
// Builds the folder Brian gets: out/print-desk-setup/ with the .cmd, the setup script, Code.gs, appsscript.json and
// clasp-lock/ (the pinned clasp tree),
// plus CHECKSUMS.txt (SHA-256, `sha256sum` format). `npm run setup:bundle`. PD_BUNDLE_OUT overrides the folder (tests).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const OUT = process.env.PD_BUNDLE_OUT ? path.resolve(process.env.PD_BUNDLE_OUT) : path.join(ROOT, "out", "print-desk-setup");

const files = [
  ["Set up Print Desk.cmd", path.join(HERE, "Set up Print Desk.cmd")],
  ["setup-print-desk.mjs", path.join(HERE, "setup-print-desk.mjs")],
  ["Code.gs", path.join(ROOT, "dist", "Code.gs")],
  ["appsscript.json", path.join(ROOT, "appsscript.json")],
  ["clasp-lock/package.json", path.join(HERE, "clasp-lock", "package.json")],
  ["clasp-lock/package-lock.json", path.join(HERE, "clasp-lock", "package-lock.json")],
];

if (path.basename(OUT) !== "print-desk-setup") {
  console.error(`refusing: the output folder must be named print-desk-setup (got ${OUT})`);
  process.exit(1);
}
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, "clasp-lock"), { recursive: true });

const lines = [];
for (const [name, src] of files) {
  let buf = fs.readFileSync(src);
  // cmd.exe needs CRLF; normalise in case the checkout has LF.
  if (name.endsWith(".cmd")) buf = Buffer.from(buf.toString("utf8").replace(/\r?\n/g, "\r\n"), "utf8");
  fs.writeFileSync(path.join(OUT, name), buf);
  lines.push(`${crypto.createHash("sha256").update(buf).digest("hex")}  ${name}`);
}
fs.writeFileSync(path.join(OUT, "CHECKSUMS.txt"), lines.join("\n") + "\n");
console.log(`Bundle written to ${OUT}`);
for (const l of lines) console.log(`  ${l}`);
