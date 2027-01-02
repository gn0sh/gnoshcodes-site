// PIN gate (architecture §6.1 gate.unlock, §7). The session token lives in sessionStorage only: it ends when the
// tab closes and is never kept in longer-lived browser storage or a cookie.
import { call } from "./api.js";

export const SESSION_KEY = "printDesk.session";
// Treat a session as over a minute early, so a call never starts on a token about to expire.
const EXPIRY_MARGIN_MS = 60 * 1000;

export const SESSION_CODES = new Set(["SESSION_INVALID", "SESSION_EXPIRED", "SESSION_USED"]);

// Fallback copy, used only when sessionStorage can't be written (blocked in some private modes, or full).
let memory = null;

function store(storage) {
  if (storage) return storage;
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function saveSession(data, opts = {}) {
  const s = store(opts.storage);
  const now = opts.now || Date.now();
  const rec = {
    session: data.session,
    expiresAt: data.expiresAt,
    chunkSize: data.chunkSize,
    limits: data.limits || null,
    ideas: data.ideas === true, // this desk can draw ideas (§18.3)
    unlockedAt: now,
  };
  memory = rec;
  if (s) {
    try {
      s.setItem(SESSION_KEY, JSON.stringify(rec));
      memory = null; // stored: sessionStorage is the one copy
    } catch {
      /* storage full or blocked: the session still works for this page view */
    }
  }
  return rec;
}

export function loadSession(opts = {}) {
  const s = store(opts.storage);
  const now = opts.now || Date.now();
  let rec = memory;
  if (s && !memory) {
    try {
      const raw = s.getItem(SESSION_KEY);
      rec = raw ? JSON.parse(raw) : null;
    } catch {
      rec = null;
    }
  }
  if (!rec || typeof rec.session !== "string" || !rec.session) return null;
  const exp = Date.parse(rec.expiresAt);
  if (!Number.isFinite(exp) || exp - EXPIRY_MARGIN_MS <= now) {
    clearSession(opts);
    return null;
  }
  return rec;
}

export function clearSession(opts = {}) {
  memory = null;
  const s = store(opts.storage);
  if (s) {
    try {
      s.removeItem(SESSION_KEY);
    } catch {
      /* ignore */
    }
  }
}

export function formatUnlockTime(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (sameDay) return time;
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + ", " + time;
}

// What the gate says for each answer to gate.unlock (§6.2). `lockedUntil` is set only for GATE_LOCKED.
export function gateMessage(error, now = new Date()) {
  const code = error && error.code;
  switch (code) {
    case "PIN_WRONG":
      return { text: "That PIN didn't work. Check it and try again." };
    case "GATE_LOCKED": {
      const when = formatUnlockTime(error.retryAfter, now);
      return {
        text: when
          ? `The desk is locked for a while after too many wrong PINs. Try again after ${when}.`
          : "The desk is locked for a while after too many wrong PINs. Try again in an hour.",
        lockedUntil: Number.isNaN(Date.parse(error.retryAfter)) ? now.getTime() + 3600000 : Date.parse(error.retryAfter),
      };
    }
    case "GATE_CLOSED":
      return { text: "The desk is closed right now. Please try again another day." };
    case "BOT_CHECK":
      return { text: "Please check your PIN and try again in a moment." };
    case "BUSY":
      return { text: "The desk is busy. Please try again in a moment." };
    case "NETWORK":
    case "NOT_CONFIGURED":
      return { text: error.message };
    case "INTERNAL":
      return { text: `Something went wrong${error.ref ? ` (ref ${error.ref})` : ""}. Please try again.` };
    default:
      return { text: "Something went wrong. Please try again." };
  }
}

// Wires the gate UI. els: { section, form, pin, hp, button, message }.
// onUnlock(sessionRecord) runs after every successful unlock (first time and after a re-ask).
export function createGate(els, { onUnlock, callImpl = call } = {}) {
  let lockTimer = null;
  let busy = false;

  function setMessage(text) {
    els.message.textContent = text || "";
    els.message.hidden = !text;
    if (text) els.pin.setAttribute("aria-invalid", "true");
    else els.pin.removeAttribute("aria-invalid");
  }

  function lockUntil(ms) {
    els.button.disabled = true;
    els.pin.setAttribute("aria-disabled", "true");
    clearTimeout(lockTimer);
    lockTimer = setTimeout(() => {
      els.button.disabled = false;
      els.pin.removeAttribute("aria-disabled");
    }, Math.max(0, ms - Date.now()));
  }

  async function submit(ev) {
    ev.preventDefault();
    if (busy || els.button.disabled) return;
    const pin = els.pin.value;
    if (!pin.trim()) {
      setMessage("Enter the PIN you were given.");
      els.pin.focus();
      return;
    }
    busy = true;
    els.button.setAttribute("aria-busy", "true");
    els.button.textContent = "Checking…";
    const res = await callImpl("gate.unlock", { pin, hp: els.hp.value });
    busy = false;
    els.button.removeAttribute("aria-busy");
    els.button.textContent = "Open the desk";
    if (res.ok) {
      els.pin.value = "";
      setMessage("");
      const rec = saveSession(res.data);
      els.section.hidden = true;
      if (onUnlock) onUnlock(rec);
      return;
    }
    const m = gateMessage(res.error);
    setMessage(m.text);
    if (m.lockedUntil) lockUntil(m.lockedUntil);
    els.pin.select();
    els.pin.focus();
  }

  els.form.addEventListener("submit", submit);

  return {
    // Show the gate again (session ended mid-form). The form stays in the page untouched.
    ask(reason) {
      clearSession();
      els.section.hidden = false;
      setMessage("");
      els.intro.textContent = reason || "";
      els.intro.hidden = !reason;
      els.pin.focus();
    },
    setMessage,
  };
}
