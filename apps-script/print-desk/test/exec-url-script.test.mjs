// Self-check for scripts/set-desk-exec-url.sh: only the validator (--check), which touches no files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../../scripts/set-desk-exec-url.sh", import.meta.url));
const check = (u) => spawnSync("bash", [SCRIPT, "--check", u], { encoding: "utf8" }).status;

test("set-desk-exec-url --check accepts a real-shaped /exec URL", () => {
  assert.equal(check("https://script.google.com/macros/s/AKfycbx-_AbC123/exec"), 0);
});

test("set-desk-exec-url --check refuses anything else", () => {
  for (const bad of [
    "",
    "http://script.google.com/macros/s/AKfy/exec",
    "https://script.google.com/macros/s/AKfy/dev",
    "https://script.google.com/macros/s//exec",
    "https://script.google.com/macros/s/AKfy/exec?x=1",
    "https://script.google.com/macros/s/AKfy/exec/",
    "https://script.google.com/macros/s/AK fy/exec",
    "https://script.google.com/macros/s/AKfy/exec\nhttps://evil.example",
    "https://evil.example/macros/s/AKfy/exec",
    "https://script.google.com.evil.example/macros/s/AKfy/exec",
    "https://script.googleusercontent.com/macros/s/AKfy/exec",
    "https://script.google.com/a/macros/example.com/s/AKfy/exec",
  ]) assert.equal(check(bad), 1, JSON.stringify(bad));
});
