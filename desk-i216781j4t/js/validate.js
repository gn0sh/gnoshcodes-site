// Client-side mirror of the server's field rules (architecture §5.3, §6.3). The server is the authority;
// this only spares people a round trip. Pure functions, no DOM.

export const KINDS = ["new print", "reprint", "fix", "other"];
export const KIND_LABELS = { "new print": "A new 3D print", reprint: "Another copy of something", fix: "Something broke or needs fixing", other: "Just a question" };

// Stickers and vinyl. The server knows only the four kinds above, so these requests travel as "other", with the
// craft at the front of the title and what it sticks to at the top of the notes. Nothing changes on the server.
export const CUT_KIND = "cut";
export const CUT_LABEL = "Stickers or vinyl";
export const CRAFTS = { sticker: "Sticker", vinyl: "Vinyl decal", ironon: "Iron-on", unsure: "Sticker or vinyl" };
const CRAFT_TITLE_RE = new RegExp("^(" + Object.values(CRAFTS).join("|") + "): ");

// Turns what the form holds into what the server takes. Other kinds pass through untouched.
export function forServer(raw) {
  const { craft, surface, ...rest } = raw || {};
  if (rest.kind !== CUT_KIND) return rest;
  const title = clean(rest.title), goesOn = clean(surface), notes = clean(rest.notes);
  return {
    ...rest,
    kind: "other",
    title: title ? (Object.hasOwn(CRAFTS, craft) ? CRAFTS[craft] : CRAFTS.unsure) + ": " + title : "",
    notes: goesOn ? "Goes on: " + goesOn + (notes ? "\n" + notes : "") : notes,
  };
}

// The words for a ticket's kind, which for stickers and vinyl come from the title.
export function kindLabel(kind, title) {
  if (kind === "other" && CRAFT_TITLE_RE.test(String(title || ""))) return CUT_LABEL;
  return Object.hasOwn(KIND_LABELS, kind) ? KIND_LABELS[kind] : String(kind === null || kind === undefined ? "" : kind);
}

export const STATUS_PATH = ["new", "reviewing", "queued", "printing", "ready", "done"];
export const STATUS_SIDE = ["waiting", "cancelled"];

// Starter palette (§5.3) until Brian lists his filaments. Hex values live only here.
export const PALETTE = [
  ["black", "#1a1a1a"],
  ["white", "#f7f7f2"],
  ["gray", "#8a8d91"],
  ["silver", "#c4c8cc"],
  ["red", "#c62828"],
  ["orange", "#e8702a"],
  ["yellow", "#f2c230"],
  ["green", "#2e7d32"],
  ["blue", "#1e5bb8"],
  ["purple", "#6a3d9a"],
  ["pink", "#e88bb3"],
  ["brown", "#7a4b2a"],
  ["gold", "#c9a227"],
  ["clear", "transparent"],
];
export const PALETTE_NAMES = PALETTE.map((p) => p[0]);

export const LIMITS = {
  title: 120,
  modelLink: 500,
  colorNote: 200,
  size: 100,
  notes: 2000,
  name: 80,
  email: 254,
  colorsMax: 6,
  quantityMin: 1,
  quantityMax: 20,
  needByDays: 365,
  reply: 2000,
  maxModels: 1,
  maxPhotos: 3,
};

export const REASONS = ["required", "too_long", "invalid", "out_of_range"];

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
// Control characters other than \n (C0, DEL, C1).
const CONTROL_RE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g;
// Unicode format characters (zero-width, bidi controls, ...), stripped per §6.3 (security review S1).
const FORMAT_RE = /\p{Cf}/gu;

// §6.3: NFC-normalized, control characters except \n and format characters (\p{Cf}) removed, trimmed.
export function clean(value) {
  if (value === null || value === undefined) return "";
  return String(value).normalize("NFC").replace(CONTROL_RE, "").replace(FORMAT_RE, "").trim();
}

export function isHttpsUrl(s) {
  try {
    return new URL(s).protocol === "https:";
  } catch {
    return false;
  }
}

function parseDate(s) {
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return t;
}

// Today as yyyy-mm-dd in the script's time zone (America/Chicago), which is the server's yardstick.
export function todayInChicago(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addDays(ymd, days) {
  const t = parseDate(ymd);
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}

// Turns raw form values into the request the server expects (§6.1 submit), cleaned per §6.3.
export function normalizeRequest(raw) {
  const r = raw || {};
  let colors = Array.isArray(r.colors) ? r.colors.map(clean).filter(Boolean) : [];
  const q = clean(r.quantity);
  return {
    kind: clean(r.kind),
    title: clean(r.title),
    modelLink: clean(r.modelLink),
    colors,
    colorNote: clean(r.colorNote),
    quantity: q === "" ? null : Number(q),
    size: clean(r.size),
    needBy: clean(r.needBy),
    notes: clean(r.notes),
    name: clean(r.name),
    email: clean(r.email),
  };
}

// Returns { ok, fields } where fields maps a request field name to a §6.2 reason code.
// ctx: { today: "yyyy-mm-dd", modelUploads: number, photoUploads: number, ideas: true when AI ideas are asked for }
export function validateRequest(req, ctx = {}) {
  const f = {};
  const today = ctx.today || todayInChicago();
  const models = ctx.modelUploads || 0;
  const photos = ctx.photoUploads || 0;

  if (!req.kind) f.kind = "required";
  else if (!KINDS.includes(req.kind)) f.kind = "invalid";

  if (!req.title) f.title = "required";
  else if (req.title.length > LIMITS.title) f.title = "too_long";

  if (req.modelLink) {
    if (req.modelLink.length > LIMITS.modelLink) f.modelLink = "too_long";
    else if (!isHttpsUrl(req.modelLink)) f.modelLink = "invalid";
  }

  const c = req.colors || [];
  if (c.length === 0) f.colors = "required";
  else if (c.includes("any")) {
    if (c.length !== 1) f.colors = "invalid";
  } else if (c.length > LIMITS.colorsMax) f.colors = "out_of_range";
  else if (!c.every((x) => PALETTE_NAMES.includes(x)) || new Set(c).size !== c.length) f.colors = "invalid";

  if (req.colorNote.length > LIMITS.colorNote) f.colorNote = "too_long";
  if (req.size.length > LIMITS.size) f.size = "too_long";

  if (req.quantity === null || req.quantity === undefined || Number.isNaN(req.quantity)) {
    f.quantity = req.quantity === null || req.quantity === undefined ? "required" : "invalid";
  } else if (!Number.isInteger(req.quantity)) f.quantity = "invalid";
  else if (req.quantity < LIMITS.quantityMin || req.quantity > LIMITS.quantityMax) f.quantity = "out_of_range";

  if (req.needBy) {
    if (parseDate(req.needBy) === null) f.needBy = "invalid";
    else if (req.needBy < today || req.needBy > addDays(today, LIMITS.needByDays)) f.needBy = "out_of_range";
  }

  if (req.notes.length > LIMITS.notes) f.notes = "too_long";
  else if (ctx.ideas && !req.notes) f.notes = "required"; // the description takes the place of the model (§18.1)

  if (!req.name) f.name = "required";
  else if (req.name.length > LIMITS.name) f.name = "too_long";

  if (!req.email) f.email = "required";
  else if (req.email.length > LIMITS.email) f.email = "too_long";
  else if (/[\r\n]/.test(req.email) || !EMAIL_RE.test(req.email)) f.email = "invalid";

  if (req.kind === "new print" && !req.modelLink && models < 1 && !f.modelLink && !ctx.ideas) f.modelLink = "required";
  if (models > LIMITS.maxModels) f.model = "out_of_range";
  if (photos > LIMITS.maxPhotos) f.photos = "out_of_range";

  return { ok: Object.keys(f).length === 0, fields: f };
}

export function validateReply(body) {
  const b = clean(body);
  if (!b) return { ok: false, reason: "required", body: b };
  if (b.length > LIMITS.reply) return { ok: false, reason: "too_long", body: b };
  return { ok: true, body: b };
}

// Words shown next to a field for each reason code. Unknown fields or reasons fall back to generic text.
const FIELD_TEXT = {
  kind: { required: "Choose what kind of request this is.", invalid: "Choose one of the kinds listed." },
  title: { required: "Give your request a short title.", too_long: "Keep the title to 120 characters or fewer." },
  modelLink: {
    required: "A new print needs a link to the model or a model file.",
    too_long: "Keep the link to 500 characters or fewer.",
    invalid: "Use a full link that starts with https://",
  },
  colors: {
    required: "Pick at least one color, or Any color.",
    invalid: "Pick colors from the list, or Any color on its own.",
    out_of_range: "Pick at most 6 colors.",
  },
  colorNote: { too_long: "Keep the color note to 200 characters or fewer." },
  quantity: {
    required: "Enter how many you need (1 to 20).",
    invalid: "Enter a whole number from 1 to 20.",
    out_of_range: "Enter a number from 1 to 20.",
  },
  size: { too_long: "Keep the size to 100 characters or fewer." },
  needBy: {
    invalid: "Enter a real date.",
    out_of_range: "Pick a date from today to one year from now.",
  },
  notes: { required: "Describe what you want, so there is something to draw.", too_long: "Keep the notes to 2,000 characters or fewer." },
  name: { required: "Enter your name.", too_long: "Keep your name to 80 characters or fewer." },
  email: {
    required: "Enter your email so we can send you the ticket link.",
    too_long: "That email is too long.",
    invalid: "Enter an email like name@example.com",
  },
};
const GENERIC = {
  required: "This is needed.",
  too_long: "This is too long.",
  invalid: "This doesn't look right.",
  out_of_range: "This is outside the allowed range.",
};

export function messageFor(field, reason) {
  const t = FIELD_TEXT[field];
  return (t && t[reason]) || GENERIC[reason] || GENERIC.invalid;
}
