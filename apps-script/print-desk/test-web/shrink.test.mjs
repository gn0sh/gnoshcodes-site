import { test } from "node:test";
import assert from "node:assert/strict";
import { deskModule } from "./fixtures/desk.mjs";

const s = await deskModule("js/shrink.js");

test("policy constants match task F4 / AC-5", () => {
  assert.equal(s.TARGET_BYTES, 2000000);
  assert.equal(s.SERVER_MAX_BYTES, 2621440);
  assert.deepEqual(s.SIDES, [2560, 1920]);
  assert.equal(s.QUALITIES[0], 0.85);
  assert.equal(s.QUALITIES.at(-1), 0.5);
  assert.ok(s.QUALITIES.every((q, i, a) => i === 0 || q < a[i - 1]), "quality steps down");
});

test("fitWithin caps the long side, keeps the ratio, never upscales", () => {
  assert.deepEqual(s.fitWithin(4032, 3024, 2560), { width: 2560, height: 1920 });
  assert.deepEqual(s.fitWithin(3024, 4032, 1920), { width: 1440, height: 1920 });
  assert.deepEqual(s.fitWithin(800, 600, 2560), { width: 800, height: 600 });
  assert.deepEqual(s.fitWithin(10000, 1, 2560), { width: 2560, height: 1 });
});

test("plan: 2560 at 0.85→0.5, then 1920 at 0.85→0.5", () => {
  const plan = s.shrinkPlan(4032, 3024);
  assert.equal(plan.length, 8);
  assert.deepEqual(plan[0], { width: 2560, height: 1920, quality: 0.85 });
  assert.deepEqual(plan[3], { width: 2560, height: 1920, quality: 0.5 });
  assert.deepEqual(plan[4], { width: 1920, height: 1440, quality: 0.85 });
  assert.ok(plan.every((p) => Math.max(p.width, p.height) <= 2560));
});

test("plan: a small photo is re-encoded at its own size only (no duplicate steps)", () => {
  const plan = s.shrinkPlan(1200, 900);
  assert.equal(plan.length, 4);
  assert.ok(plan.every((p) => p.width === 1200 && p.height === 900));
});

// Fake encoder: size ∝ pixels × quality.
const encoder = (bytesPerPixelAtQ1) => {
  const calls = [];
  const fn = async (w, h, q) => {
    calls.push([w, h, q]);
    return { size: Math.round(w * h * q * bytesPerPixelAtQ1) };
  };
  fn.calls = calls;
  return fn;
};

test("stops at the first result ≤ 2,000,000 bytes", async () => {
  const enc = encoder(0.4); // 2560x1920 @0.85 ≈ 1.67 MB
  const out = await s.runShrink(4032, 3024, enc);
  assert.equal(enc.calls.length, 1);
  assert.ok(out.blob.size <= 2000000);
  assert.equal(out.width, 2560);
});

test("steps quality down, then size down to 1920", async () => {
  const enc = encoder(1.2); // 2560 needs q ≤ 0.34 (never), 1920x1440 @0.65 ≈ 2.16 MB, @0.5 ≈ 1.66 MB
  const out = await s.runShrink(4032, 3024, enc);
  assert.deepEqual([out.width, out.quality], [1920, 0.5]);
  assert.equal(enc.calls.length, 8);
  assert.ok(out.blob.size <= 2000000);
});

test("nothing under the target: smallest is used if the server takes it, else PHOTO_TOO_BIG", async () => {
  const out = await s.runShrink(4032, 3024, encoder(1.6)); // 1920@0.5 ≈ 2.21 MB ≤ 2.62 MB
  assert.ok(out.blob.size > 2000000 && out.blob.size <= 2621440);
  await assert.rejects(s.runShrink(4032, 3024, encoder(3)), (e) => e.code === "PHOTO_TOO_BIG");
});

test("jpegName keeps the base name and forces .jpg", () => {
  assert.equal(s.jpegName("IMG_1234.HEIC"), "IMG_1234.jpg");
  assert.equal(s.jpegName("C:\\fakepath\\broken clip.png"), "broken clip.jpg");
  assert.equal(s.jpegName(""), "photo.jpg");
});
