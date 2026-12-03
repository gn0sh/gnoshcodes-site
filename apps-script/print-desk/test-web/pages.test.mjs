// Static checks on the published desk files and the rest of the site (AC-17, AC-19, architecture §13).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { DESK_DIR, DESK_NAME, REPO_ROOT } from "./fixtures/desk.mjs";

// Exactly the §13 CSP (security review S1): no localhost origins, Trusted Types required.
const CSP =
  "default-src 'self'; connect-src https://script.google.com https://script.googleusercontent.com; " +
  "img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; require-trusted-types-for 'script'";

async function walk(dir, skip = () => false) {
  const out = [];
  for (const name of await readdir(dir)) {
    const p = path.join(dir, name);
    if (skip(p, name)) continue;
    if ((await stat(p)).isDirectory()) out.push(...(await walk(p, skip)));
    else out.push(p);
  }
  return out;
}

const deskFiles = await walk(DESK_DIR);
const pages = ["index.html", "ticket.html"];

test("both pages carry noindex, no-referrer and the §13 CSP", async () => {
  for (const p of pages) {
    const html = await readFile(path.join(DESK_DIR, p), "utf8");
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/, p);
    assert.match(html, /<meta name="referrer" content="no-referrer">/, p);
    assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="${CSP}">`), p);
    assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<script"), p + ": CSP before any script");
  }
});

test("frame-buster: config.js is the first script on both pages; desk.css hides the page until it runs", async () => {
  for (const p of pages) {
    const html = await readFile(path.join(DESK_DIR, p), "utf8");
    const first = /<script\b[^>]*\ssrc="([^"]+)"/.exec(html);
    assert.equal(first[1], "js/config.js", p);
  }
  const css = await readFile(path.join(DESK_DIR, "desk.css"), "utf8");
  assert.match(css, /(^|\n)html\{display:none\}/);
  assert.match(css, /html\.unframed\{display:block\}/);
  const cfg = await readFile(path.join(DESK_DIR, "js/config.js"), "utf8");
  assert.match(cfg, /window\.top === window\.self/);
  assert.match(cfg, /classList\.add\("unframed"\)/);
});

test("no inline scripts, inline styles or event-handler attributes (CSP would block them anyway)", async () => {
  for (const p of pages) {
    const html = await readFile(path.join(DESK_DIR, p), "utf8");
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      assert.match(m[1], /\ssrc="/, p + ": script without src");
      assert.equal(m[2].trim(), "", p + ": inline script body");
    }
    assert.doesNotMatch(html, /<style\b|\sstyle="|\son[a-z]+="/i, p);
  }
});

test("no third-party requests: every URL in the desk files is the API host or same-origin", async () => {
  const allowed = /^https:\/\/script\.google(usercontent)?\.com\b|^https:\/\/script\.google\.com\/macros\/s\/REPLACE_WITH_DEPLOYMENT_ID\/exec$/;
  for (const f of deskFiles) {
    const src = await readFile(f, "utf8");
    for (const m of src.matchAll(/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'`)<]*/gi)) {
      const url = m[0];
      if (/^https?:\/\/(localhost|127\.0\.0\.1)/.test(url)) continue;
      // Allowed only in the CSP and config, never as a resource.
      assert.match(url, allowed, `${path.basename(f)}: ${url}`);
    }
    assert.doesNotMatch(src, /fonts\.googleapis|fonts\.gstatic|cdn\.|unpkg|jsdelivr/i, f);
  }
});

test("rendering never uses innerHTML or similar", async () => {
  for (const f of deskFiles.filter((f) => f.endsWith(".js"))) {
    const src = await readFile(f, "utf8");
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/, f);
  }
});

test("no page outside the desk folder links to it or names it; no sitemap", async () => {
  const others = await walk(REPO_ROOT, (p, name) =>
    name === ".git" || name === "node_modules" || name === "apps-script" || name === ".claude" || p === DESK_DIR,
  );
  for (const f of others) {
    if (!/\.(html|css|js|txt|xml|md|json)$/i.test(f)) continue;
    const src = await readFile(f, "utf8");
    assert.ok(!src.includes(DESK_NAME), `${path.relative(REPO_ROOT, f)} names the desk folder`);
  }
  assert.ok(!others.some((f) => /sitemap/i.test(path.basename(f))), "a sitemap exists");
});

test("robots.txt is unchanged from the base commit", () => {
  let changed;
  try {
    changed = execFileSync("git", ["-C", REPO_ROOT, "diff", "--name-only", "73fac266c675f8e852ef21eb95dc992511610ee0", "--", "robots.txt"], {
      encoding: "utf8",
    }).trim();
  } catch {
    return; // not a git checkout (e.g. an export): nothing to compare against
  }
  assert.equal(changed, "");
});

test("no PIN-looking secrets in the desk files", async () => {
  for (const f of deskFiles) {
    const src = await readFile(f, "utf8");
    assert.doesNotMatch(src, /PRINT_DESK_PIN|test-pin-/, f);
  }
});
