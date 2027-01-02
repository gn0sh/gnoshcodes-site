import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { deskModule, DESK_DIR } from "./fixtures/desk.mjs";

const form = await deskModule("js/form.js");
const html = await readFile(DESK_DIR + "/index.html", "utf8");

test("server VALIDATION fields map to page fields in page order, unknown ones kept", () => {
  const list = form.collectErrors({ email: "invalid", zzz: "required", kind: "required", title: "too_long" });
  assert.deepEqual(list.map((e) => e.field), ["kind", "title", "email", "zzz"]);
  assert.equal(list[0].target, "f-kind-0");
  assert.equal(list[1].target, "f-title");
  assert.equal(list[3].known, false);
  assert.ok(list.every((e) => e.message.length > 0));
});

test("every summary target and error holder exists in index.html", () => {
  const fields = ["kind", "title", "modelLink", "model", "photos", "colors", "colorNote", "quantity", "size", "needBy", "notes", "name", "email"];
  const list = form.collectErrors(Object.fromEntries(fields.map((f) => [f, "invalid"])));
  for (const e of list) {
    assert.match(html, new RegExp(`id="${e.target}"`), e.target);
    assert.match(html, new RegExp(`id="e-${e.field}"`), "e-" + e.field);
  }
});

test("every form control has a label (for=id) and every error holder is referenced by aria-describedby", () => {
  const ids = [...html.matchAll(/<(?:input|textarea|select)[^>]*\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length >= 12);
  for (const id of ids) assert.match(html, new RegExp(`<label[^>]*for="${id}"`), "label for " + id);
  for (const m of html.matchAll(/id="(e-[^"]+)"/g)) assert.match(html, new RegExp(`aria-describedby="[^"]*\\b${m[1]}\\b`), m[1]);
});

test("form has all AC-4 fields, including the model file and photos, and the honeypot", () => {
  for (const name of ["modelFile", "photoFiles", "kind", "title", "modelLink", "colors", "colorNote", "quantity", "size", "needBy", "notes", "name", "email", "website"]) {
    assert.match(html, new RegExp(`name="${name}"`), name);
  }
  assert.equal((html.match(/name="kind"/g) || []).length, 5); // the four the server knows, and stickers or vinyl
});

test("non-field submit errors have plain words", () => {
  assert.match(form.formErrorText({ code: "BOT_CHECK" }), /try again in a moment/);
  assert.match(form.formErrorText({ code: "RATE_LIMITED", scope: "day" }), /desk is busy today/);
  assert.match(form.formErrorText({ code: "RATE_LIMITED", scope: "email" }), /You already sent a request today with this email/);
  assert.match(form.formErrorText({ code: "RATE_LIMITED", scope: "something-new" }), /desk is busy today/);
  assert.match(form.formErrorText({ code: "INTERNAL", ref: "x1" }), /ref x1/);
  assert.match(form.formErrorText({ code: "WHATEVER" }), /went wrong/);
});

test("client fill timer holds a submit until 15 s after the PIN", () => {
  assert.equal(form.minFillWait(1000, 1000), 15000);
  assert.equal(form.minFillWait(1000, 11000), 5000);
  assert.equal(form.minFillWait(1000, 20000), 0);
  assert.equal(form.minFillWait(undefined, 5), 0);
});

test("privacy line below the form reads exactly as AC-4", () => {
  const text =
    "We keep your name, email, request and files to handle your print. Brian and his AI assistant can see them. " +
    "If you ask for AI ideas, Claude, an AI service from Anthropic, reads your description too. " +
    "Files are deleted 60 days after your ticket closes, and your name, email and messages a year after. " +
    "To have them deleted sooner, say so in a reply on your ticket page.";
  assert.ok(html.includes(`<p id="privacy" class="privacy">${text}</p>`));
  assert.ok(html.indexOf('id="privacy"') > html.indexOf("</form>", html.indexOf('id="request-form"')));
});
