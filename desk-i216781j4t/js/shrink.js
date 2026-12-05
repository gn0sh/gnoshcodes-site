// Photo shrinking (spec AC-5, task F4): every photo is re-encoded in the browser as a JPEG of at most 2,000,000
// bytes with a long side of at most 2560 px (stepping down to 1920). Re-encoding also drops EXIF and GPS data.

export const TARGET_BYTES = 2000000;
export const SERVER_MAX_BYTES = 2621440; // photoMaxBytes in gate.unlock limits; the server refuses anything bigger
export const SIDES = [2560, 1920];
export const QUALITIES = [0.85, 0.75, 0.65, 0.5];

// Output size for a long-side cap, keeping the aspect ratio; never upscales.
export function fitWithin(width, height, maxSide) {
  const long = Math.max(width, height);
  if (long <= maxSide) return { width, height };
  const k = maxSide / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

// The attempts in order: each side cap with quality 0.85 → 0.5. Side caps above the image's own size collapse into
// one (no point encoding the same pixels twice at the same quality).
export function shrinkPlan(width, height) {
  const plan = [];
  const seen = new Set();
  for (const side of SIDES) {
    const dims = fitWithin(width, height, side);
    const key = dims.width + "x" + dims.height;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const quality of QUALITIES) plan.push({ ...dims, quality });
  }
  return plan;
}

// Runs the plan with an encoder `encode(width, height, quality) → Promise<Blob-like with .size>`.
// Returns the first result ≤ TARGET_BYTES; if none, the smallest one if the server would still take it;
// else throws an Error with code "PHOTO_TOO_BIG".
export async function runShrink(width, height, encode) {
  let smallest = null;
  for (const step of shrinkPlan(width, height)) {
    const blob = await encode(step.width, step.height, step.quality);
    if (!blob) continue;
    if (blob.size <= TARGET_BYTES) return { blob, ...step };
    if (!smallest || blob.size < smallest.blob.size) smallest = { blob, ...step };
  }
  if (smallest && smallest.blob.size <= SERVER_MAX_BYTES) return smallest;
  const e = new Error("photo too big after shrinking");
  e.code = "PHOTO_TOO_BIG";
  throw e;
}

export function jpegName(name) {
  const base = String(name || "photo").replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "") || "photo";
  return base + ".jpg";
}

// ---- browser glue ----

async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      /* fall through to <img>, which some browsers decode more formats with */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// file → { blob, name, width, height }. Throws Error with code "PHOTO_DECODE" (can't read, e.g. HEIC outside
// Safari) or "PHOTO_TOO_BIG".
export async function shrinkPhoto(file) {
  let src;
  try {
    src = await decode(file);
  } catch {
    const e = new Error("can't decode");
    e.code = "PHOTO_DECODE";
    throw e;
  }
  const w = src.naturalWidth || src.width;
  const h = src.naturalHeight || src.height;
  if (!w || !h) {
    const e = new Error("can't decode");
    e.code = "PHOTO_DECODE";
    throw e;
  }
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const encode = (cw, ch, q) => {
    canvas.width = cw;
    canvas.height = ch;
    ctx.fillStyle = "#ffffff"; // JPEG has no alpha: transparent areas become white, not black
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(src, 0, 0, cw, ch);
    return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", q));
  };
  try {
    const out = await runShrink(w, h, encode);
    return { blob: out.blob, name: jpegName(file.name), width: out.width, height: out.height };
  } finally {
    if (src.close) src.close();
    canvas.width = canvas.height = 0;
  }
}
